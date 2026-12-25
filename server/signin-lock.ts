// Removing a sign-in method is one transaction, not a check followed by a delete (F5C). /unlink-account and
// /passkey/delete-passkey take pg_advisory_xact_lock(hashtext('signin:'||userId)) first, re-check what would remain,
// then delete, all on that connection; two concurrent removals by one account take turns, so the second sees the
// first one's result instead of the method it is itself removing. The key prefix is `signin:`; enrolment uses `enroll:`.
// Better Auth's own last-account rule counts account rows only, so auth.ts turns it off (allowUnlinkingAll) and this is
// the one guard. Refusals keep their provider shapes: 409 owner_invariant, 403 credential_unlink_refused,
// 403 last_sign_in_method, 200 {status:true}.
import type { AuthContext, DBTransactionAdapter } from "better-auth"
import { APIError, BASE_ERROR_CODES } from "@better-auth/core/error"
import { createAuthEndpoint, unlinkAccount } from "better-auth/api"
import { getAdapter } from "better-auth/db/adapter"
import { PASSKEY_ERROR_CODES } from "@better-auth/passkey"
import { decodeAttestationObject, isoBase64URL } from "@simplewebauthn/server/helpers"
import { hasRequestState, runWithRequestState, runWithTransaction } from "@better-auth/core/context"
import { Kysely, PostgresDialect } from "kysely"
import type { PoolClient } from "pg"
import { factorEmail } from "./code-email.ts"
import { actorCtx, pool, readerOf, txReader, type Reader } from "./db.ts"
import { factorAdded } from "./factor-notice.ts"
import { hasFactor } from "./pin.ts"
import { asProviderError } from "./guards.ts"

const one = async <T extends Record<string, any> = Record<string, any>>(c: Reader, sql: string, args: unknown[]) => (await c.query<T>(sql, args)).rows[0]
const unauthorized = () => new APIError("UNAUTHORIZED", { message: "Unauthorized", code: "UNAUTHORIZED" })
// Retryable: another removal by this account holds the lock, or a statement ran out of its time (R-pr87 P3-1). Bounded so
// a stalled removal cannot queue the account's other removals until the pool is exhausted for everyone.
const busy = () => new APIError("SERVICE_UNAVAILABLE", { code: "sign_in_change_busy", message: "Another sign-in change is in progress. Try again in a moment." })
const timedOut = (e: unknown) => { const code = (e as { code?: unknown } | null)?.code; return code === "55P03" || code === "57014" ? busy() : e }

/** Refuse a removal that would leave the account with no way in. Runs inside the deleting transaction, after the
 *  per-user lock, so it sees the other removal's committed effect. A password sign-in cannot be removed with a session
 *  alone (it is what an account gives to enrol its authenticator); a platform owner removes nothing with a session
 *  alone (F2A). With a mail sender configured the email code is always a way in, so the last-method rule does not apply. */
async function keepSignIn(tx: Reader, unlink: boolean, context: { socialProviders?: { id: string }[] }, uid: string, id: string) {
  if (unlink && await one(tx, `select 1 from member m join noov_platform p on p.org_id=m."organizationId" where m."userId"=$1 and exists(select 1 from unnest(string_to_array(m.role,',')) r where r='platform_owner')`, [uid]))
    throw new APIError("CONFLICT", { code: "owner_invariant", message: "owner_invariant" })
  if (unlink && await one(tx, `select 1 from account where id=$1 and "userId"=$2 and "providerId"='credential'`, [id, uid]))
    throw new APIError("FORBIDDEN", { code: "credential_unlink_refused", message: "The password sign-in of this account cannot be removed." })
  if (process.env.AUTH_EMAIL_FROM) return
  // A link is a way in only while its provider is configured (Google/Microsoft by env) or its connection stands
  // (SSO §5: a link to a standing connection is a way in); the password only if set.
  const live = (context.socialProviders ?? []).map((p) => p.id)
  const left = await one<{ ok: boolean }>(tx,
    `select exists(select 1 from account where "userId"=$1 and id<>$2 and ("providerId"=any($4) or exists(select 1 from "ssoProvider" sp where sp."providerId"=account."providerId") or ("providerId"='credential' and password is not null)))
         or exists(select 1 from passkey where "userId"=$1 and id<>$3) ok`, [uid, unlink ? id : "", unlink ? "" : id, live])
  if (!left?.ok) throw new APIError("FORBIDDEN", { code: "last_sign_in_method", message: "This is your only way to sign in. Add another sign-in method first." })
}

/** One physical PostgreSQL transaction on one connection: the advisory lock, the check and the provider's delete are
 *  atomic together, and the session/user rows the owner invariant triggers read are the ones this transaction writes. */
async function transact<A>(context: AuthContext, key: string, f: (tx: Reader, adapter: DBTransactionAdapter) => Promise<A>): Promise<A> {
  const run = async () => {
    let client: PoolClient | undefined, discard = false
    let reader: Reader | undefined, adapter: DBTransactionAdapter | undefined
    try {
      const checkedOut = client = await pool.connect()
      // Kysely manages the transaction, not the checkout. pg's types omit the backend id and pool client class it reads.
      const oneClient = {
        connect: async () => ({
          processID: (checkedOut as unknown as { processID: number }).processID,
          query: (sql: string, values: unknown[]) => checkedOut.query(sql, values),
          release(destroy: boolean) { discard ||= destroy },
        }),
        end: async () => {}, options: pool.options, Client: (pool as unknown as { Client: unknown }).Client,
      } as unknown as typeof pool
      return await runWithTransaction({
        ...context.adapter,
        transaction: (fn) => new Kysely({ dialect: new PostgresDialect({ pool: oneClient }) }).transaction().execute(async (trx) => {
          reader = readerOf(trx)
          adapter = await getAdapter({ ...context.options, database: { db: trx, type: "postgres" } })
          await reader.query(`set local lock_timeout = '5s'`)
          await reader.query(`set local statement_timeout = '10s'`)
          await reader.query(`select pg_advisory_xact_lock(hashtext($1))`, [key])
          // SSO §5: the removal's what-would-remain check is serialized against connection deletions by the fence they
          // hold, taken right after the account's own sign-in lock, so a removal and a deletion started together end
          // one after the other and each check sees what the other committed.
          await reader.query(`select revision from acl_revision where one for update`)
          const txAdapter = adapter
          return txReader.run(reader, () => fn(txAdapter))
        }),
      }, async () => {
        if (!reader || !adapter) throw new Error("sign-in lock requires a database transaction")
        return f(reader, adapter)
      }, { onAfterCommitHookError: () => context.logger.error("Post-commit sign-in method hook failed") })
    } catch (error) {
      throw timedOut(error)
    } finally {
      // An acknowledged commit does not make an open or failed transaction safe to reuse; discard on any uncertainty.
      if (client) client.release(!discard && client.getTransactionStatus() === "I" ? undefined : new Error("sign-in lock connection cleanup was not confirmed"))
    }
  }
  return await hasRequestState() ? run() : runWithRequestState(new WeakMap(), run)
}

/** The provider asks this just before it saves a passkey, inside the transaction below: a registration that started because
 *  the account had no factor must not finish once it has one, nor once the session that asked is past its first ten
 *  minutes. `context` is what guards.ts put into this challenge. */
export const passkeyMayBeSaved = async ({ user, context, ctx }: { user: { id: string }; context?: string | null; ctx?: { context: { session: { session: { id: string } } | null } } }) => {
  const tx = txReader.getStore()
  if (!tx) throw new APIError("FORBIDDEN", { message: "step_up_required", code: "step_up_required" })
  if (context === "proved") return
  const sid = ctx?.context.session?.session.id
  if (await hasFactor(tx, user.id) || !sid
    || !(await tx.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp() and "createdAt">clock_timestamp()-interval '10 minutes'`, [sid, user.id])).rowCount)
    throw new APIError("FORBIDDEN", { message: "step_up_required", code: "step_up_required" })
}

/** We ask browsers for no attestation, so a registration has none, or only the new key's own signature: never a certificate. */
const withoutCertificate = (response: any) => {
  try {
    const attestation = decodeAttestationObject(isoBase64URL.toBuffer(response.response.attestationObject)), format = attestation.get("fmt")
    return format === "none" || (format === "packed" && !attestation.get("attStmt").get("x5c"))
  } catch { return false }
}

/** The provider endpoints, overridden in place: same path, method, body schema, session requirements and response. */
export function signInLock<T extends { endpoints: Record<string, any> }>(passkeys: T): T {
  const stockDelete = passkeys.endpoints.deletePasskey, stockSave = passkeys.endpoints.verifyPasskeyRegistration
  return {
    ...passkeys,
    endpoints: {
      ...passkeys.endpoints,
      verifyPasskeyRegistration: createAuthEndpoint(stockSave.path, stockSave.options, async (ctx) => {
        const uid = ctx.context.session?.user.id
        if (!uid) throw unauthorized()
        // Only signing in makes a session.
        if (ctx.body.createSession || !withoutCertificate(ctx.body.response)) throw new APIError("BAD_REQUEST", { message: "invalid_request", code: "invalid_request" })
        const { saved, notify } = await transact(ctx.context, `signin:${uid}`, async (tx, adapter) => ({
          // The provider's own version first waits its turn in this process, where the limits of `transact` don't count.
          saved: await stockSave({ ...ctx, context: { ...ctx.context, adapter, internalAdapter: { ...ctx.context.internalAdapter,
            consumeVerificationValue: async (challenge: string) => await one(tx, `delete from verification where identifier=$1 and "expiresAt">clock_timestamp() returning value`, [challenge]) ?? null } }, asResponse: false, returnHeaders: false, returnStatus: false }),
          notify: await factorAdded(tx, uid, "passkey"),
        }))
        notify()
        return ctx.json(saved)
      }),
      deletePasskey: createAuthEndpoint(stockDelete.path, stockDelete.options, async (ctx) => {
        const uid = ctx.context.session?.user.id, confirm = actorCtx.getStore()?.removePasskey
        if (!uid || !confirm) throw unauthorized()
        const { id } = ctx.body
        const verify = await confirm(ctx.headers?.get("x-auth-confirm") ?? null).catch((e: unknown) => { throw asProviderError(e) })
        await transact(ctx.context, `signin:${uid}`, async (tx) => {
          await verify(tx).catch((e: unknown) => { throw asProviderError(e) })
          await keepSignIn(tx, false, ctx.context, uid, id)
          // The ownership check above ran before the transaction; this predicate keeps the delete bound to the owner.
          if (!(await tx.query(`delete from passkey where id=$1 and "userId"=$2`, [id, uid])).rowCount)
            throw APIError.from("NOT_FOUND", PASSKEY_ERROR_CODES.PASSKEY_NOT_FOUND)
          // Thrown inside the transaction, so the passkey stays and the proof is not spent.
          if (!await hasFactor(tx, uid)) throw new APIError("CONFLICT", { message: "Add another one first.", code: "last_factor" })
        })
        const { emailFrom, sendMail } = await import("./auth.ts")
        if (emailFrom) void sendMail(ctx.context.session!.user.email, () => factorEmail("passkey-removed"))
        return ctx.json({ status: true })
      }),
      unlinkAccount: createAuthEndpoint(unlinkAccount.path!, unlinkAccount.options, async (ctx) => {
        const uid = ctx.context.session?.user.id
        if (!uid) throw unauthorized()
        const { accountId } = ctx.body
        await transact(ctx.context, `signin:${uid}`, async (tx) => {
          await keepSignIn(tx, true, ctx.context, uid, accountId)
          const accounts = await ctx.context.internalAdapter.findAccounts(uid)
          // Provider writes join the transaction through the current adapter (runWithTransaction).
          if (accounts.length === 1 && !ctx.context.options.account?.accountLinking?.allowUnlinkingAll)
            throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.FAILED_TO_UNLINK_LAST_ACCOUNT)
          if (!accounts.some((a: { id: string }) => a.id === accountId))
            throw APIError.from("BAD_REQUEST", BASE_ERROR_CODES.ACCOUNT_NOT_FOUND)
          await ctx.context.internalAdapter.deleteAccount(accountId)
        })
        return ctx.json({ status: true })
      }),
    },
  }
}
