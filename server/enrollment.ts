// Authenticator enrolment for an account with a live session, on the provider's two routes. main.ts decides the session
// once per request (Origin first, read-only) and passes it here through actorCtx; the bridge hands /two-factor/verify-totp
// to the provider's own endpoint only when there is no live session (sign-in MFA). Each request's checks and the
// provider's model writes run in ONE database transaction: a failure anywhere leaves the factor pending, and for an
// account without a password the mailed code unspent, so the same code can confirm a retry.
import { createHash, timingSafeEqual } from "node:crypto"
import type { AuthContext, DBTransactionAdapter } from "better-auth"
import { APIError, createAuthEndpoint } from "better-auth/api"
import { setSessionCookie } from "better-auth/cookies"
import { symmetricDecrypt } from "better-auth/crypto"
import { parseUserOutput } from "better-auth/db"
import { getAdapter } from "better-auth/db/adapter"
import { twoFactor } from "better-auth/plugins"
import { runWithTransaction } from "@better-auth/core/context"
import { CompiledQuery, Kysely, PostgresDialect } from "kysely"
import type { PoolClient } from "pg"
import { actorCtx, pool, type Reader } from "./db.ts"
import { hasPassword, mailedCode, tick, totpVerified } from "./guards.ts"

const plugin = twoFactor({ issuer: "Noovoleum Auth", allowPasswordless: true })
const { enableTwoFactor, verifyTOTP } = plugin.endpoints
const unauthorized = () => new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "Unauthorized" })
const stale = () => new APIError("CONFLICT", { code: "enrollment_changed", message: "Authenticator setup changed." })
const alreadySetUp = () => new APIError("FORBIDDEN", { code: "totp_already_set_up", message: "This authenticator is already set up." })
const invalidCode = () => new APIError("UNAUTHORIZED", { code: "INVALID_CODE", message: "Invalid code" })
const enrolLimit = () => new APIError("TOO_MANY_REQUESTS", { code: "enroll_totp_limit", message: "Too many wrong authenticator codes. Wait a few minutes, then try again." })
// Retryable: another request holds the account's enrolment, or one of this request's statements ran out of its time.
const busy = () => new APIError("SERVICE_UNAVAILABLE", { code: "enroll_busy", message: "Authenticator setup is already in progress. Try again in a moment." })
/** A statement of the enrolment transaction that ran out of its time: PostgreSQL 55P03 (lock not available), 57014 (cancelled). */
const timedOut = (e: unknown) => { const code = (e as { code?: unknown } | null)?.code; return code === "55P03" || code === "57014" ? busy() : e }
const messages = { required: "Send a code to your email, then enter it here.", failed: "That emailed code isn’t right. Check it and try again.", locked: "Too many wrong tries. Send a new code." }
const enrolRefusal = (why: keyof typeof messages) => new APIError("FORBIDDEN", { code: `enroll_code_${why}`, message: messages[why] })
const live = () => {
  const session = actorCtx.getStore()?.enrollmentSession
  if (!session) throw unauthorized()
  return session
}

/** The checked-out connection as the one client of a pool Kysely may use: it begins, commits and rolls back on it. Its
 *  release does nothing; releasing the real client stays with `locked`. pg keeps two members Kysely reads that its types
 *  leave out (the client's backend id, the pool's client class). */
const alone = (client: PoolClient) => ({
  connect: async () => ({ processID: (client as unknown as { processID: number }).processID, query: (sql: string, values: unknown[]) => client.query(sql, values), release() {} }),
  end: async () => {}, options: pool.options, Client: (pool as unknown as { Client: unknown }).Client,
}) as unknown as typeof pool

/** One pooled connection for one enrolment request. It takes the account's lock before any transaction and without
 *  waiting, runs `work` in one transaction on the same session, and is back in the pool before Better Auth runs the hooks
 *  the commit queued: the provider revokes the ended session's tokens there, on a connection of its own from this pool.
 *  The lock is session-level and ends only here. The release is trusted when the database acknowledges it, or when the
 *  admission had answered "not acquired". After anything else (the admission never answered, the unlock failed or said
 *  the lock was not held) the connection is set aside: pg-pool destroys a client released with an error, so the lock dies
 *  with its session instead of going back to the pool on an idle connection. */
async function locked<A>(key: string, work: (trx: Kysely<any>) => Promise<A>): Promise<A> {
  const client = await pool.connect()
  let held: boolean | undefined // unknown until the admission has answered
  try {
    held = (await client.query(`select pg_try_advisory_lock(hashtext($1)) ok`, [key])).rows[0].ok
    if (!held) throw busy()
    return await new Kysely({ dialect: new PostgresDialect({ pool: alone(client) }) }).transaction().execute(work)
  } catch (e) {
    throw timedOut(e)
  } finally {
    const released = held === false || await client.query(`select pg_advisory_unlock(hashtext($1)) ok`, [key]).then((r) => r.rows[0]?.ok === true, () => false)
    client.release(released ? undefined : new Error("enrolment connection set aside: its account lock was not released"))
  }
}

/** Raw checks and Better Auth's model writes use one physical PostgreSQL transaction, on the connection that carries the
 *  account's lock from admission to release. Its session-delete hooks still prepare logout inside it; the queued part runs
 *  once `transaction` has returned the connection. Do not run the provider's HTTP dispatcher inside it. A request is
 *  admitted before its transaction, without waiting; every wait inside the transaction is bounded. */
function transact<A>(context: AuthContext, f: (tx: Reader, adapter: DBTransactionAdapter) => Promise<A>) {
  const active = live(), key = `enroll:${active.user.id}`
  let reader: Reader | undefined, adapter: DBTransactionAdapter | undefined
  return runWithTransaction({ ...context.adapter, transaction: (fn) => locked(key, async (trx) => {
    reader = { query: async <R>(text: string, values: unknown[] = []) => {
      const result = await trx.executeQuery<R>(CompiledQuery.raw(text, values))
      return { rows: result.rows, rowCount: Number(result.numAffectedRows ?? result.rows.length) }
    } }
    adapter = await getAdapter({ ...context.options, database: { db: trx, type: "postgres" } })
    return fn(adapter)
  }) }, async () => {
    if (!reader || !adapter) throw new Error("enrolment requires a database transaction")
    await reader.query(`set local lock_timeout = '5s'`)
    await reader.query(`set local statement_timeout = '10s'`)
    // ponytail: the existing ACL fence serializes session/user writes and issuance. Take it before their rows, after at
    // most five seconds; revisit the fence granularity if enrolment lock waits show up in production.
    await reader.query(`select revision from acl_revision where one for update`)
    return f(reader, adapter)
  }, { onAfterCommitHookError: () => context.logger.error("Post-commit authenticator enrolment hook failed") })
}

/** Fence the exact token, session and subject from the Origin-checked lookup, without renewing or deleting it. */
async function fresh(tx: Reader, active: ReturnType<typeof live>) {
  const { rows: [s] } = await tx.query<{ expiresAt: Date; twoFactorEnabled: boolean }>(`select s."expiresAt",u."twoFactorEnabled"
    from session s join "user" u on u.id=s."userId"
    where s.id=$1 and s.token=$2 and u.id=$3 and u.email=$4 and s."expiresAt">clock_timestamp()
      and (not coalesce(u.banned,false) or u."banExpires"<=clock_timestamp())`,
  [active.session.id, active.session.token, active.user.id, active.user.email])
  if (!s) throw unauthorized()
  return s
}
const pending = (tx: Reader, id: string) => tx.query<{ id: string; secret: string; backupCodes: string; verified: boolean | null }>(
  `select id,secret,"backupCodes",verified from "twoFactor" where "userId"=$1 for update`, [id])

async function checkEmail(tx: Reader, key: string, active: ReturnType<typeof live>, code: string | null | undefined) {
  const identifier = `noov:step-up-enroll:${active.user.id}:${active.session.id}`
  if (!code || !/^\d{6}$/.test(code)) return enrolRefusal("required")
  const { rows: [row, extra] } = await tx.query<{ id: string; value: string }>(`select id,value from verification where identifier=$1 for update`, [identifier])
  await fresh(tx, active)
  if (!row || extra) return enrolRefusal("required")
  const verdict = await mailedCode(tx, key, row.id, code)
  return verdict === "ok" ? { ...row, identifier } : enrolRefusal(verdict === "locked" ? "locked" : verdict === "gone" ? "required" : "failed")
}

/** Keep the provider's JSON/media validation and HTTP rate limiter, but supply its trusted session for live enrolment. */
const enable = createAuthEndpoint(enableTwoFactor.path, { ...enableTwoFactor.options, use: [] }, async (ctx) => {
  const active = live()
  const result = await transact(ctx.context, async (tx, adapter) => {
    await fresh(tx, active)
    const factors = await pending(tx, active.user.id)
    if (factors.rows.length > 1) throw stale()
    if (!await hasPassword(active.user.id, tx)) {
      const email = await checkEmail(tx, ctx.context.secret, active, ctx.headers?.get("x-auth-enroll-code"))
      if (email instanceof APIError) return email // commit counted misses, no enrolment writes
    }
    await fresh(tx, active)
    const output = await enableTwoFactor({ ...ctx, context: { ...ctx.context, session: active, adapter }, asResponse: false, returnHeaders: false, returnStatus: false })
    await fresh(tx, active)
    return output
  })
  if (result instanceof APIError) throw result
  return ctx.json(result)
})

const confirm = createAuthEndpoint(verifyTOTP.path, { ...verifyTOTP.options, use: [], metadata: { ...verifyTOTP.options.metadata, noStore: true } }, async (ctx) => {
  const active = live(), uid = active.user.id
  const binding = ctx.headers?.get("x-auth-enrollment")
  const result = await transact(ctx.context, async (tx, adapter) => {
    await fresh(tx, active)
    const { rows: [factor, extra] } = await pending(tx, uid)
    if (!factor || extra) throw stale()
    if (factor.verified === true) throw alreadySetUp()
    if (binding != null) {
      if (!/^[a-f0-9]{64}$/.test(binding)) throw stale()
      const codes = await symmetricDecrypt({ key: ctx.context.secretConfig, data: factor.backupCodes })
      if (!timingSafeEqual(createHash("sha256").update(codes).digest(), Buffer.from(binding, "hex"))) throw stale()
    }
    const attempt = `noov:step-up-enroll-totp:${uid}`
    if ((await tx.query(`select 1 from verification where identifier=$1 and "expiresAt">clock_timestamp() and value::int>=5`, [attempt])).rowCount) throw enrolLimit()
    if (!await totpVerified(ctx.context.secretConfig, factor.secret, ctx.body.code)) {
      await fresh(tx, active)
      await tick(tx, attempt, 5, "5 minutes")
      return invalidCode() // commit only the wrong-TOTP count
    }
    if (await hasPassword(uid, tx)) {
      const current = await fresh(tx, active)
      const context = { ...ctx.context, session: active, adapter }
      try {
        const native = await verifyTOTP({ ...ctx, context, asResponse: false, returnHeaders: true, returnStatus: false })
        if (!(await tx.query(`select 1 where $1::timestamptz > clock_timestamp()`, [current.expiresAt])).rowCount) throw unauthorized()
        return native
      } finally {
        // The queued session-delete hook must not use a transaction that already committed.
        context.adapter = ctx.context.adapter
      }
    }
    const email = await checkEmail(tx, ctx.context.secret, active, ctx.headers?.get("x-auth-enroll-code"))
    if (email instanceof APIError) return email // commit counted email misses without modifying the factor
    const current = await fresh(tx, active)
    if ((await tx.query(`delete from verification where id=$1 and identifier=$2 and value=$3 and "expiresAt">clock_timestamp() returning id`,
      [email.id, email.identifier, email.value])).rowCount !== 1) throw enrolRefusal("required")
    if ((await tx.query(`update "twoFactor" set verified=true where id=$1 and verified is not true returning id`, [factor.id])).rowCount !== 1) throw stale()
    // Pinned provider: backup codes are already stored by enable; only the user flag and session rotate at confirm.
    if (current.twoFactorEnabled) return { response: { token: active.session.token, user: parseUserOutput(ctx.context.options, active.user) } }
    const user = await ctx.context.internalAdapter.updateUser(uid, { twoFactorEnabled: true })
    const session = await ctx.context.internalAdapter.createSession(uid, false, active.session)
    if (!user || !session) throw new Error("could not rotate authenticator enrolment session")
    await fresh(tx, active)
    await ctx.context.internalAdapter.deleteSession(active.session.token)
    if ((await tx.query(`select 1 from session where id=$1`, [active.session.id])).rowCount) throw new Error("old enrolment session was not removed")
    return { response: { token: session.token, user: parseUserOutput(ctx.context.options, user) }, rotated: { session, user } }
  })
  if (result instanceof APIError) throw result
  if ("rotated" in result && result.rotated) await setSessionCookie(ctx, result.rotated)
  if ("headers" in result) for (const cookie of result.headers?.getSetCookie() ?? []) ctx.responseHeaders.append("set-cookie", cookie)
  if (binding != null) ctx.setHeader("x-auth-enrollment-confirmed", "true")
  return ctx.json(result.response)
})

export const ENROLMENT_ROUTES = new Set<string>([enable.path, confirm.path])
// The bridge passes null only for a genuine sign-in MFA request without a live-session cookie. Unscoped direct calls
// do not get to treat an already signed-in subject as a sign-in challenge.
export const authenticator = { ...plugin, endpoints: { ...plugin.endpoints, enableTwoFactor: enable,
  verifyTOTP: new Proxy(verifyTOTP, { apply: (original, self, args) =>
    Reflect.apply(actorCtx.getStore()?.enrollmentSession === null ? original : confirm, self, args) }),
} }
