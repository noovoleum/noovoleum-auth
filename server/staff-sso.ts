// The console's side of the staff sign-in connection (contract/designs/staff-sso-settings.md): read it, prepare a change,
// prove the change with a real sign-in, and only then put it in use. staff-connection.ts is what sign-in itself reads.
//
// A change is never written over the connection in use. It is stored as a candidate and the Owner is sent to the new
// settings' own sign-in page, through the same provider object and the same redirect URI a real sign-in uses. What comes
// back has to be that Owner. Every check that decides is made again under the lock that writes.
import { randomUUID } from "node:crypto"
import type { AuthContext } from "better-auth"
import { platformCapability, platformOrgId } from "./acl.ts"
import { writeAudit } from "./audit-write.ts"
import { auth } from "./auth.ts"
import { activeUser, asActor, pool, type Reader } from "./db.ts"
import { issuer as authIssuer, origin, sealSecret } from "./keys.ts"
import { ManifestError } from "./manifest-error.ts"
import { effectiveSsoDomains, normalizeSsoDomains, writeSsoDomains } from "./settings.ts"
import { beginLink, completeOidcConfig, configHash, idpLinkRefusal, isStaffState, linkCount, readLinkState } from "./sso.ts"
import { buildStaffProvider, currentStaff, discoveryUrlOf, environmentConnection, openStaff, ssoProvider, staffProvider, StaffUnreadable, type StaffCurrent, type StaffSealed } from "./staff-connection.ts"

export const STAFF_MANAGE = "auth:sso:manage"
/** The redirect URI of a real staff sign-in, which is the one the test uses. */
export const STAFF_CALLBACK = `${authIssuer}/callback/${ssoProvider}`
const STAFF_KEYS = ["issuer", "clientId", "clientSecret", "domains", "confirm", "method", "code"]
const CURRENT = "current" // the row id in the state of a test that changes nothing
type Provider = AuthContext["socialProviders"][number]
/** The library types its context by our exact options, which its own general type does not accept. */
const authContext = () => auth.$context as unknown as Promise<AuthContext>
type Who = { userId: string; sessionId: string }

const err = (status: number, code: string): never => { throw new ManifestError(status, code) }
const originOf = (url: string) => { try { return new URL(url).origin } catch { return null } }
/** The one way issuers are compared: the case of scheme and host, a default port and a trailing slash make no other issuer.
 *  What is stored, and what an ID token's `iss` has to equal, stays the exact text the server published. */
const canonicalIssuer = (issuer: string) => { try { return new URL(issuer).href.replace(/\/$/, "") } catch { return null } }
const readable = async <A>(read: Promise<A>) => read.catch((e) => e instanceof StaffUnreadable ? err(409, "staff_sso_unreadable") : Promise.reject(e))
/** The same fence as every other authorization change. */
async function locked<A>(f: (c: Reader) => Promise<A>): Promise<A> {
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    const result = await f(c)
    await c.query("commit")
    return result
  } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
}

/** The page's facts. The secret is not among them, only that one is saved. */
export async function staffView(c: Reader, userId: string) {
  const facts = { providerId: ssoProvider, redirectUri: STAFF_CALLBACK, links: await linkCount(c, ssoProvider),
    domains: await effectiveSsoDomains(c), canManage: await platformCapability(userId, STAFF_MANAGE, c) }
  let now: StaffCurrent | null
  try { now = await currentStaff(c) } catch (e) {
    if (!(e instanceof StaffUnreadable)) throw e
    return { ...facts, state: "unreadable" as const }
  }
  return now ? { ...facts, state: "connected" as const, source: now.id ? "saved" as const : "environment" as const, issuer: now.issuer, clientId: now.clientId }
    : { ...facts, state: "none" as const }
}

/** Accounts are linked by subject alone, and another server hands out its own subjects: the same one there can be somebody
 *  else. With no connection to compare to, links still stand for the server they came from, so that is a move too. */
const movesLinkedAccounts = async (c: Reader, issuer: string, now: StaffCurrent | null) =>
  (!now || originOf(now.issuer) !== originOf(issuer)) && await linkCount(c, ssoProvider) > 0

/** Everything about a change that can be decided before a code is spent, discovery included. */
export async function prepareStaff(b: Record<string, unknown>, userId: string): Promise<StaffSealed> {
  if (Object.keys(b).some((k) => !STAFF_KEYS.includes(k))) return err(400, "invalid_request")
  if (b.confirm !== true) return err(400, "confirm_required")
  if (!await platformCapability(userId, STAFF_MANAGE)) return err(403, "forbidden")
  const issuer = typeof b.issuer === "string" ? b.issuer.trim() : "", clientId = typeof b.clientId === "string" ? b.clientId.trim() : ""
  if (!originOf(issuer) || issuer.length > 2048 || /[\s?#]/.test(issuer)) return err(400, "invalid_issuer")
  if (!clientId || clientId.length > 512) return err(400, "invalid_client_id")
  if (b.clientSecret !== undefined && (typeof b.clientSecret !== "string" || b.clientSecret.length > 4096)) return err(400, "invalid_client_secret")
  const domains = normalizeSsoDomains(b.domains)
  if (!domains) return err(400, "invalid_domain")
  const now = await readable(currentStaff())
  if (await movesLinkedAccounts(pool, issuer, now)) return err(409, "issuer_change_linked")
  // An empty secret keeps the saved one, for the server and the client it belongs to only: it is about to be sent to the
  // address that was typed, whose endpoints are all on that server (completeOidcConfig).
  const given = b.clientSecret as string | undefined
  const kept = !given && now && now.clientId === clientId && originOf(now.issuer) === originOf(issuer) ? now.clientSecret : undefined
  const clientSecret = given || kept
  if (!clientSecret) return err(400, "client_secret_required")
  const found = await completeOidcConfig({ discoveryUrl: new URL(discoveryUrlOf(issuer)).href, clientId, clientSecret, strict: true })
  if (!found.ok) return err(400, found.code === "invalid_discovery_url" ? "invalid_issuer" : found.code)
  if (canonicalIssuer(found.config.issuer) !== canonicalIssuer(issuer)) return err(400, "issuer_mismatch")
  return { v: 1, providerId: ssoProvider, oidc: found.config, domains, secretRotated: !!given, base: now?.id ?? null }
}

/** Store the candidate, replacing an earlier one, and return where its test sign-in starts. `verify` spends the step-up
 *  code and checks the capability and the session again, in this transaction. Whether the connection it was prepared
 *  against still stands is decided once, when it is activated. */
export async function storeStaffCandidate(sealed: StaffSealed, who: Who, verify: (c: Reader) => Promise<void>): Promise<string> {
  const id = randomUUID(), config = await sealSecret(JSON.stringify(sealed))
  await locked(async (c) => {
    await verify(c)
    await c.query(`delete from staff_sso where slot='pending'`)
    await c.query(`insert into staff_sso(slot,id,config,user_id,session_id,expires_at) values('pending',$1,$2,$3,$4,clock_timestamp()+interval '10 minutes')`,
      [id, config, who.userId, who.sessionId])
  })
  const context = await authContext()
  return signInUrl(await buildStaffProvider(context, sealed.oidc), context.secret, who, id, configHash(config))
}

/** A test of the connection in use: the same sign-in and the same checks, and nothing is written. */
export async function testCurrentStaff(who: Who): Promise<string> {
  if (!await platformCapability(who.userId, STAFF_MANAGE)) return err(403, "forbidden")
  if (!await readable(currentStaff())) return err(404, "not_found")
  const context = await authContext(), now = await staffProvider(context)
  if (!now?.provider) return err(409, "discovery_failed")
  return signInUrl(now.provider, context.secret, who, CURRENT, String(now.id))
}

async function signInUrl(provider: Provider, secret: string, who: Who, rowId: string, cfgHash: string) {
  const link = beginLink(secret, { providerId: ssoProvider, rowId, ...who, cfgHash }, Date.now(), "staff")
  const { rows: [user] } = await pool.query<{ email: string }>(`select email from "user" where id=$1`, [who.userId])
  return String(await provider.createAuthorizationURL({ state: link.state, codeVerifier: link.verifier, redirectURI: STAFF_CALLBACK, idTokenNonce: link.nonce, loginHint: user?.email }))
}

type Seen = { sub: string; email: string; verified: boolean }
/** Whether what came back is this Owner, under the identity the console already knows them by. `mustBeLinked`: an Owner
 *  without a link has no such identity, so their sign-in says nothing about everyone else's. */
async function refusedIdentity(c: Reader, userId: string, seen: Seen, mustBeLinked = false): Promise<string | null> {
  const { rows: [user] } = await c.query<{ email: string }>(`select email from "user" where id=$1`, [userId])
  if (!seen.verified) return "email_not_verified"
  if (!user || seen.email.toLowerCase() !== user.email.toLowerCase()) return "email_mismatch"
  const { rows } = await c.query<{ userId: string; accountId: string }>(
    `select "userId","accountId" from account where "providerId"=$1 and ("userId"=$2 or "accountId"=$3)`, [ssoProvider, userId, seen.sub])
  if (rows.some((r) => r.accountId === seen.sub && r.userId !== userId)) return "subject_taken"
  const own = rows.filter((r) => r.userId === userId)
  if (!own.length) return mustBeLinked ? "owner_not_linked" : null
  return own.some((r) => r.accountId === seen.sub) ? null : "subject_changed"
}

type Pending = { id: string; config: string; user_id: string; session_id: string; live: boolean }
/** The candidate this state was issued for: the same row, the same bytes, the same person and session, in time. */
const matches = (row: Pending | undefined, id: string, cfgHash: string, who: Who): row is Pending =>
  !!row && row.id === id && configHash(row.config) === cfgHash && row.user_id === who.userId && row.session_id === who.sessionId
const pendingRow = async (c: Reader, lock = false) => (await c.query<Pending>(
  `select id::text,config,user_id,session_id,expires_at>clock_timestamp() live from staff_sso where slot='pending'${lock ? " for update" : ""}`)).rows[0]
const within = <A>(ms: number, work: Promise<A>) => {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms) })]).finally(() => clearTimeout(timer))
}

/** The callback of a test sign-in, told from a real one by our own state. Null: not ours, Better Auth handles it. */
export async function finishStaffTest(request: Request, liveSession: () => Promise<Who | null>): Promise<Response | null> {
  const u = new URL(request.url), raw = u.searchParams.get("state")
  if (request.method !== "GET" || u.pathname !== new URL(STAFF_CALLBACK).pathname || !isStaffState(raw)) return null
  let outcome: string
  try { outcome = await testOutcome(u, raw, liveSession) } catch (e) {
    console.error("staff connection test failed:", e instanceof Error ? e.name : "unknown") // a message can quote the exchange
    outcome = "unavailable"
  }
  return new Response(null, { status: 302, headers: { location: `${origin}/orgs/${await platformOrgId()}/sso?staff=${outcome}`, "cache-control": "no-store" } })
}
async function testOutcome(u: URL, raw: string | null, liveSession: () => Promise<Who | null>): Promise<string> {
  const context = await authContext()
  const state = readLinkState(context.secret, raw, Date.now(), "staff")
  if (!state.ok) return state.code
  const { payload: link, verifier } = state
  if (link.providerId !== ssoProvider) return "invalid_state"
  const who = await liveSession()
  if (!who || !await activeUser(who.userId)) return "unauthorized"
  if (who.userId !== link.userId || who.sessionId !== link.sessionId) return "session_changed"
  if (!await platformCapability(who.userId, STAFF_MANAGE)) return "forbidden"
  if (u.searchParams.has("error")) return idpLinkRefusal(u.searchParams.get("error"))
  const code = u.searchParams.get("code")
  if (!code) return "missing_code"

  let provider: Provider | undefined
  if (link.rowId === CURRENT) {
    const now = await staffProvider(context)
    provider = now?.provider
    if (!provider || String(now!.id) !== link.cfgHash) return "staff_sso_changed"
  } else {
    const row = await pendingRow(pool)
    if (!matches(row, link.rowId, link.cfgHash, who)) return "candidate_changed"
    if (!row.live) return "expired_state"
    provider = await buildStaffProvider(context, (await openStaff(row.config)).oidc)
  }
  // From here to `seen` is what Better Auth's own callback does with a sign-in (oauth2/callback.mjs), on the same provider.
  const iss = u.searchParams.get("iss")
  if (iss && provider.issuer && iss !== provider.issuer) return "id_token_invalid"
  const tokens = await within(10_000, provider.validateAuthorizationCode({ code, codeVerifier: verifier, redirectURI: STAFF_CALLBACK })).catch(() => null)
  if (!tokens) return "token_exchange_failed"
  const info = await within(10_000, provider.getUserInfo({ ...tokens, expectedIdTokenNonce: link.nonce })).catch(() => null)
  const sub = info && String(await provider.accountSubject({ tokens, profile: info.data } as never) || "")
  if (!info || !sub) return "id_token_invalid"
  const seen: Seen = { sub, email: String(info.user.email ?? ""), verified: info.user.emailVerified === true }
  if (link.rowId === CURRENT) return await refusedIdentity(pool, who.userId, seen) ?? "test_ok"

  return asActor({ actor: `user:${who.userId}`, userId: who.userId, op: "sso.staff.activate" }, () => locked(async (c) => {
    if (!(await c.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp()`, [who.sessionId, who.userId])).rowCount) return "unauthorized"
    if (!await platformCapability(who.userId, STAFF_MANAGE, c)) return "forbidden"
    const row = await pendingRow(c, true)
    if (!matches(row, link.rowId, link.cfgHash, who)) return "candidate_changed"
    if (!row.live) return "expired_state"
    const next = await openStaff(row.config), now = await currentStaff(c)
    if ((now?.id ?? null) !== next.base) return "staff_sso_changed"
    if (await movesLinkedAccounts(c, next.oidc.issuer, now)) return "issuer_change_linked"
    // Another application on the same server, told by its issuer or its client ID, may name people differently. While accounts
    // are linked, only an Owner who is linked too can show that it does not.
    const elsewhere = !!now && (now.clientId !== next.oidc.clientId || canonicalIssuer(now.issuer) !== canonicalIssuer(next.oidc.issuer))
      && await linkCount(c, ssoProvider) > 0
    const refused = await refusedIdentity(c, who.userId, seen, elsewhere)
    if (refused) return refused
    const before = await effectiveSsoDomains(c)
    await c.query(`delete from staff_sso where slot='active'`)
    await c.query(`update staff_sso set slot='active',session_id=null,expires_at=null where slot='pending'`)
    if (JSON.stringify(before) !== JSON.stringify(next.domains)) await writeSsoDomains(c, `user:${who.userId}`, next.domains)
    await writeAudit(c, `user:${who.userId}`, "sso.staff.updated", { providerId: ssoProvider, organizationId: await platformOrgId(c),
      issuer: next.oidc.issuer, secretRotated: next.secretRotated, before, after: next.domains })
    return "saved"
  }))
}

/** `cli sso reset`: delete the saved connection and any candidate, so the environment's applies again. */
export const resetStaff = () => locked(async (c) => {
  const { rows } = await c.query<{ slot: string }>(`delete from staff_sso returning slot`)
  if (!rows.length) return "no saved connection: nothing changed"
  await writeAudit(c, "system:cli", "sso.staff.reset", { providerId: ssoProvider, organizationId: await platformOrgId(c) })
  if (!rows.some((r) => r.slot === "active")) return "unfinished change deleted: the connection in use is the same as before"
  return environmentConnection ? "saved connection deleted: the environment's applies" : "saved connection deleted: staff sign-in is off (no environment connection)"
})
