// Server-side gates that Better Auth 1.7.15 does not provide, wired only through hooks/options (no fork).
//   §11.2  app-access guard before any code exists, before code exchange, before every refresh
//   §7.1/§7.3 refresh refused after ban, after the session ended, and when authTime is older than 90 days
//   §3.6 / CONSOLE §0  reserved platform_* roles only in the platform org, only by staff managers
//   §8.0.3 two concurrently valid client secrets (storeClientSecret.verify)
//   CONSOLE §3 an authenticator needs the password or a mailed enrolment code, never a session alone (enrollment.ts); that
//   password stays
import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JWTVerifyOptions } from "jose"
import { symmetricDecrypt, type SecretConfig } from "better-auth/crypto"
import { createOTP } from "@better-auth/utils/otp"
import { base32 } from "@better-auth/utils/base32"
import { APIError, addOAuthServerContext, createAuthMiddleware, getOAuthState, getSessionFromCtx, setShouldSkipSessionRefresh } from "better-auth/api"
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider"
import { restoreMagicOffer } from "./magic-link.ts"
// The exact parser better-call builds every endpoint context with (pinned 1.4.4 via better-auth): our cookie decision
// must agree with the one getSignedCookie/getSession make (review r1 B3).
import { parseCookies } from "better-call"
import { activeUser, asActor, pool, actorCtx, readSnapshot, transaction, type Reader } from "./db.ts"
import { instanceAdmin } from "./instance-admin.ts"
import { chains, ManifestError, orgAccess, orgReach, pathCeiling, PLATFORM_ROLES, roleGuard, type OrgEntry, platformOrgId, platformPermissions, roleTokens, tenantAdmin } from "./acl.ts"
import { writeAudit, type AuditEvent } from "./audit-write.ts"
import { issuer, jwks, origin } from "./keys.ts"
import { MCP_ADMIN_TOOLS, MCP_RESOURCE, MCP_SCOPES } from "./mcp-resource.ts"

const sha = (v: string) => createHash("sha256").update(v).digest("base64url") // = provider defaultHasher (utils:451)
const one = async <T>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows[0] as T | undefined
/** DB json/text-array columns (trusted shape). */
const col = (v: unknown): string[] => (v == null ? [] : Array.isArray(v) ? v.map(String) : typeof v === "string" ? (v.startsWith("[") ? JSON.parse(v) : [v]) : [])
/** Request input: string or repeated param; never JSON-parsed (m2). */
const input = (v: unknown): string[] => (v == null || v === "" ? [] : Array.isArray(v) ? v.map(String) : [String(v)])
/** All `resource` values of a request. better-call collapses repeated form keys (last wins); the provider re-reads the
 *  raw form body (OP extractRepeatedResourceFromForm), so the guard must too, or it would check fewer than get issued. */
async function resources(ctx: { request?: Request; headers?: Headers }, parsed: unknown) {
  const out = input(parsed)
  const r = ctx.request
  if (r && !r.bodyUsed && (r.headers.get("content-type") ?? "").toLowerCase().includes("application/x-www-form-urlencoded")) {
    const text = await r.clone().text().catch(() => "")
    out.push(...new URLSearchParams(text).getAll("resource").filter(Boolean))
  }
  return [...new Set(out)]
}
/** §4.3.1: one application resource per request; the OIDC userinfo audience does not count. */
const USERINFO = `${issuer}/oauth2/userinfo`
const singleResource = (rs: string[]) => {
  if (rs.filter((r) => r !== USERINFO).length > 1) throw invalidTarget("more than one application resource")
}
/** User flows may never target the two machine audiences (M1, §5). */
const MACHINE_AUDIENCES = [`${origin}/v1/apps`, `${origin}/v1/decisions`]
export const MAX_AUTH_AGE_MS = 90 * 24 * 3600 * 1000
/** Rule 18: an agent ends 90 days after the sign-in it was approved in, so that sign-in may be 30 days old at most (seconds). */
const AGENT_SIGN_IN_AGE = 30 * 24 * 3600

// ---- the session and the mailed codes behind step-up and authenticator enrolment ----------------------------------------
/** True when the account signs in with a local password. The provider asks for it to enrol a factor (its
 *  shouldRequirePassword); an account without one needs a mailed enrolment code instead. */
export const hasPassword = async (userId: string, c: Reader = pool) =>
  !!(await c.query(`select 1 from account where "userId"=$1 and "providerId"='credential' and password is not null`, [userId])).rowCount
/** A mailed one-time code against the typed code. The caller's transaction holds the row's lock, or one that covers it
 *  (the engine's ACL lock), until the verdict and the counted try are committed, so guesses sent at once take turns
 *  instead of all reading the same count. The row keeps a keyed hash of the code plus ":" + its wrong tries so far, so a
 *  database reader cannot recover a live code by trying a million of them.
 *  "ok", "miss" (one wrong try recorded, the third locks it), "locked", or "gone" (no live row: replaced, spent, expired). */
export const mailedCode = async (c: Reader, secret: string, id: string, code: string) => {
  const { rows: [row] } = await c.query<{ value: string; live: boolean }>(`select value,"expiresAt">clock_timestamp() live from verification where id=$1`, [id])
  if (!row?.live) return "gone" as const
  const [stored, tries] = row.value.split(":") as [string, string]
  if (Number(tries) >= 3) return "locked" as const
  const digest = createHmac("sha256", secret).update(code).digest("base64url")
  if (stored.length === digest.length && timingSafeEqual(Buffer.from(stored), Buffer.from(digest))) return "ok" as const
  // Counted from the locked row in SQL, and never past three.
  await c.query(`update verification set value=split_part(value,':',1)||':'||(split_part(value,':',2)::int+1) where id=$1 and split_part(value,':',2)::int<3`, [id])
  return "miss" as const
}
/** +1 on a window counter kept in `verification` (the codes' own table and expiry sweep); false once `max` is reached.
 *  A read-modify-write: call it only under a lock that every other caller for that identifier takes too. */
export const tick = async (c: Reader, identifier: string, max: number, window: string) => {
  const { rows: [row] } = await c.query<{ id: string; value: string }>(`select id,value from verification where identifier=$1 and "expiresAt">clock_timestamp()`, [identifier])
  if (!row) {
    await c.query(`delete from verification where identifier=$1`, [identifier])
    await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,'1',clock_timestamp()+$3::interval,now(),now())`, [randomUUID(), identifier, window])
    return true
  }
  if (Number(row.value) >= max) return false
  await c.query(`update verification set value=$2 where id=$1`, [row.id, String(Number(row.value) + 1)])
  return true
}
/** An authenticator code against one stored factor secret, with the plugin's own encryption and verifier settings
 *  (totp/index.mjs: 6 digits, a 30 s period, ±1 period; a `base32:` secret imported from another provider is decoded). */
export const totpVerified = (key: string | SecretConfig, secret: string, code: string) =>
  symmetricDecrypt({ key, data: secret }).then((plain) =>
    createOTP(plain.startsWith("base32:") ? base32.decode(plain.slice(7).toUpperCase()) : plain, { period: 30, digits: 6 }).verify(code))

// ---- client secrets: "<newest hash> [<previous hash>]" ------------------------------------------------------------
export const hashSecret = (secret: string) => sha(secret)
export const verifySecret = (secret: string, stored: string) => {
  const got = Buffer.from(sha(secret))
  return stored.split(" ").some((h) => h.length === got.length && timingSafeEqual(Buffer.from(h), got))
}

// ---- §11.2 app access -----------------------------------------------------------------------------------------------
/** True when the user has >= 1 effective permission for the app behind one of these audiences. */
export const hasAppAccess = async (userId: string, audiences: string[], clientId: unknown) => forMcp(audiences)
  ? audiences.length === 1 && readSnapshot(async (c) => mayUseMcp(userId, await mcpKind(clientId, c), c))
  : audiences.length > 0 && (await orgAccess(userId, audiences)).some((o) => o.permissions.length > 0)

// ---- the MCP endpoint (contract/designs/auth-mcp.md) ----------------------------------------------------------------
export const forMcp = (audiences: string[]) => MCP_RESOURCE !== undefined && audiences.includes(MCP_RESOURCE)
/** "admin" reaches Auth's own tools, "app" the person's apps (contract/designs/mcp-gateway.md). Null for any other client, a
 *  disabled one, and an admin client while the admin tools are off: every check below then refuses it. */
export type McpKind = "admin" | "app"
export const mcpKind = async (clientId: unknown, c: Reader): Promise<McpKind | null> => {
  const { rows: [row] } = await c.query<{ kind: string | null }>(`select metadata->>'noovMcpClient' kind from "oauthClient" where "clientId"=$1 and not coalesce(disabled,false)`, [String(clientId)])
  return row?.kind === "app" || (row?.kind === "admin" && MCP_ADMIN_TOOLS) ? row.kind : null
}
/** The apps that have an MCP address and a client that is on. */
const mcpApps = async (c: Reader) => (await c.query<{ audience: string }>(`select a.audience from acl_app a join "oauthClient" cl on cl."clientId"=a.client_id and not coalesce(cl.disabled,false)
    where a.mcp_url is not null`)).rows.map((r) => r.audience)
/** The person's organization entries in these apps. Nothing for an inactive person. */
async function appEntries(userId: string, c: Reader): Promise<OrgEntry[]> {
  if (!await activeUser(userId, c)) return []
  const audiences = await mcpApps(c)
  return audiences.length ? orgAccess(userId, audiences, c) : []
}
/** Rule 17: the permissions a page may name to this person, held or not. Only for showing: what can be granted is `mcpHeld`. */
export const mcpReach = async (userId: string, kind: McpKind | null, c: Reader): Promise<string[]> => {
  if (kind === "app") return orgReach(userId, await mcpApps(c), c)
  const pid = kind === "admin" ? await platformOrgId(c) : null
  return pid ? pathCeiling([pid], "auth", c) : []
}
/** Rule 17: a scope with two colons or more names a permission. */
const askedIn = (scope: unknown) => {
  const asked: string[] = [], rest: string[] = []
  for (const s of new Set(typeof scope === "string" ? scope.split(" ").filter(Boolean) : [])) (s.split(":").length > 2 ? asked : rest).push(s) // one pass: anyone can send a long list
  return { asked: asked.join(" "), rest }
}
/** As they stand in an address. The signed request has to fit through sign-in, the emailed link and the page. */
const ASKED_MAX = 4096
/** Rule 5: `entries` without what was not granted in that organization. Access the person gets later, in another organization or
 *  for the organizations below, is not part of the grant; an entry that reaches further than granted is cut back. */
export type OrgGrant = Pick<OrgEntry, "id" | "scope" | "permissions">
export const grantedEntries = (entries: OrgEntry[], granted: readonly OrgGrant[]): OrgEntry[] => {
  const out = new Map<string, OrgEntry>()
  for (const e of entries) for (const g of granted) {
    const permissions = g.id === e.id ? e.permissions.filter((p) => g.permissions.includes(p)) : []
    if (!permissions.length) continue
    const scope = e.scope === "subtree" && g.scope === "subtree" ? "subtree" : "org", key = `${e.id} ${scope}`
    out.set(key, { ...e, scope, permissions: [...new Set([...out.get(key)?.permissions ?? [], ...permissions])].sort() })
  }
  return [...out.values()]
}
/** Everything the person holds that a client of this kind could be granted. */
export const mcpHeld = async (userId: string, kind: McpKind | null, c: Reader): Promise<string[]> => kind === "admin" ? platformPermissions(userId, c)
  : kind === "app" ? [...new Set((await appEntries(userId, c)).flatMap((e) => e.permissions))] : []
/** Rule 5: an admin client is for someone who manages apps or organizations for the platform, an app client for anyone who can
 *  open at least one app with an MCP address. Asked when connecting and on every use. */
export const mayUseMcp = async (userId: string, kind: McpKind | null, c: Reader) => {
  const held = await mcpHeld(userId, kind, c)
  return kind === "admin" ? held.some((p) => p === "auth:app:manage" || p === "auth:org:manage") : held.length > 0
}
/** One minute per person and client. Read the client kind under the same ACL lock as the count. */
export const mcpTick = async (c: Reader, t: { userId: string; clientId: string }) =>
  tick(c, `noov:mcp:${t.userId}:${t.clientId}`, await mcpKind(t.clientId, c) === "app" ? 120 : 60, "1 minute")
/** Permissions as the audit log and the ceiling store them: {"auth:app": ["read"]}. */
export const byResource = (permissions: Iterable<string>) => {
  const out: Record<string, string[]> = {}
  for (const p of permissions) (out[p.slice(0, p.lastIndexOf(":"))] ??= []).push(p.slice(p.lastIndexOf(":") + 1))
  return out
}
/** Where a confirmation waits for its code: bound to the person, session, client, redirect, PKCE challenge and what was asked for. */
export const mcpConfirmation = (userId: string, sessionId: string, q: Record<string, unknown>) =>
  `noov:mcp-confirm:${sha(JSON.stringify([userId, sessionId, q.client_id, q.redirect_uri, q.code_challenge, q.noov_asked]))}`
/** What the person granted; what the agent asked for, by name as far as the page could show it, and how many other names. */
export type McpConfirmed = { granted: string[]; asked: string[]; others: number }
/** Rule 6, in the transaction that stores the code: spends the confirmation and makes this code the client's only
 *  connection in this session. The ACL lock orders it against running MCP calls. */
async function useMcpConfirmation(c: Reader, v: any, codeIdentifier: string, browser: string | null) {
  await c.query(`select revision from acl_revision where one for update`)
  const kind = await mcpKind(v.query.client_id, c)
  if (!kind) return false
  const { rows: [confirmed] } = await c.query<{ value: string }>(`delete from verification where identifier=$1 and "expiresAt">clock_timestamp() returning value`, [mcpConfirmation(v.userId, v.sessionId, v.query)])
  if (!confirmed) return false
  const { granted, asked, others } = JSON.parse(confirmed.value) as McpConfirmed
  // Under the lock, which ending a session takes too: a connection without a session must not come out of one that just ended.
  if (!(await c.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp()`, [v.sessionId, v.userId])).rowCount) return false
  // Read here, seconds after the person confirmed and under the lock: what they lost meanwhile does not come back later.
  const orgs: OrgGrant[] = kind === "app" ? (await appEntries(v.userId, c)).map((e) => ({ id: e.id, scope: e.scope, permissions: e.permissions.filter((p) => granted.includes(p)) })).filter((e) => e.permissions.length) : []
  if (kind === "app" && !orgs.length) return false
  if (kind === "admin") {
    const held = await mcpHeld(v.userId, kind, c)
    if (!granted.length || !granted.every((p) => held.includes(p)) || !await mayUseMcp(v.userId, kind, c)) return false
  }
  // Approved again in the same sign-in: this one takes the place of the earlier one.
  const { rows: earlier } = await c.query<{ code: string }>(`delete from mcp_connection where user_id=$1 and client_id=$3 and (session_id=$2 or approved_in=$2) returning code_identifier code`, [v.userId, v.sessionId, v.query.client_id])
  await endTokens(c, v.userId, earlier.map((m) => m.code))
  const { rows: [client] } = await c.query<{ name: string | null }>(`insert into mcp_connection(id,user_id,session_id,approved_in,client_id,code_identifier,permissions,orgs,approved_on) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
    returning (select name from "oauthClient" where "clientId"=client_id) name`, [randomUUID(), v.userId, null, v.sessionId, v.query.client_id, codeIdentifier, granted, JSON.stringify(orgs), browser?.slice(0, 512) || null])
  await asActor({ actor: `user:${v.userId}`, userId: v.userId, op: "mcp.connect", mcp: { client: String(v.query.client_id), name: client?.name ?? null, tool: "connect" } },
    () => writeAudit(c, `user:${v.userId}`, "mcp.connected", { userId: v.userId, permissions: byResource(granted), ...(asked.length && { asked: byResource(asked) }), ...(others && { askedOthers: others }) }))
  return true
}
/** Every refresh token that came from one of these codes. */
export const endTokens = (c: Reader, userId: string, codes: string[]) => c.query(`delete from "oauthRefreshToken" where "userId"=$1 and "authorizationCodeId"=any($2)`, [userId, codes])
/** Rule 18: ends a person's agents, or only those approved in `session`, with their tokens. In a transaction under the access lock. */
export async function endAgents(c: Reader, actor: string, userId: string, session: string | null = null) {
  const { rows } = await c.query<{ client_id: string; code: string; name: string | null }>(`delete from mcp_connection where user_id=$1 and session_id is null and ($2::text is null or approved_in=$2)
    returning client_id,code_identifier code,(select name from "oauthClient" where "clientId"=client_id) name`, [userId, session])
  await endTokens(c, userId, rows.map((m) => m.code))
  for (const m of rows) await asActor({ ...actorCtx.getStore(), actor, op: "mcp.disconnect", mcp: { client: m.client_id, name: m.name, tool: "disconnect" } }, () => writeAudit(c, actor, "mcp.disconnected", { userId }))
}
/** The same around one of the provider's own routes, which deletes the sessions itself: once before, so that a failure on the way leaves
 *  less access and not more, and once after (afterHook), for an agent approved in between. Never after the delete inside the route: the
 *  route's transaction can hold the access lock then, and would wait for this one without PostgreSQL seeing why. */
export async function endAgentsWithSessions(userId: string, session: string | null = null) {
  const store = actorCtx.getStore()
  if (store) store.endAgents = { userId, session }
  await transaction((c) => endAgents(c, `user:${userId}`, userId, session))
}
/** The connection that names the code a token came from; the only one that code or refresh token works for. Legacy app
 *  connections still need their session. Legacy admin connections are never accepted. */
type McpGrant = { permissions: string[]; orgs: OrgGrant[]; kind: McpKind; outlives: boolean }
const mcpGrant = (t: { userId: string; clientId: string }, codeIdentifier: string | null) =>
  one<McpGrant>(`select m.permissions,m.orgs,cl.metadata->>'noovMcpClient' kind,m.session_id is null outlives from mcp_connection m join "oauthClient" cl on cl."clientId"=m.client_id
    where m.user_id=$1 and m.client_id=$2 and m.code_identifier=$3 and (cl.metadata->>'noovMcpClient'='app'
      or (cl.metadata->>'noovMcpClient'='admin' and m.session_id is null and m.approved_in is not null))`, [t.userId, t.clientId, codeIdentifier])
/** What was granted to a connection and its person still holds, for an app client also by organization. */
async function stillHeld(userId: string, kind: McpKind, m: Pick<McpGrant, "permissions" | "orgs">, c: Reader) {
  const entries = kind === "app" ? grantedEntries(await appEntries(userId, c), m.orgs) : []
  const held = kind === "app" ? entries.flatMap((e) => e.permissions) : await mcpHeld(userId, kind, c)
  return { entries, permissions: m.permissions.filter((p) => held.includes(p)) }
}
/** The claim that ties a token to its connection: the code it came from, as stored. It stays the same through every renewal. */
export const MCP_CONNECTION = "noov_connection"
export const mcpCode = (body: Record<string, unknown> | undefined, shown: Record<string, unknown> | undefined) =>
  body?.grant_type === "authorization_code" ? sha(String(body.code ?? "")) : shown?.authorizationCodeId
/** A refresh token of a connection that outlives its session is stored without one, so nothing that ends a session finds it. */
export const outlives = async (row: Record<string, unknown>) => forMcp(col(row.resources))
  && !!(await mcpGrant({ userId: String(row.userId), clientId: String(row.clientId) }, String(row.authorizationCodeId)))?.outlives
/** A spent refresh token was shown again: its app connection is over, also when a renewal at the same moment left a token behind. */
export const endSpent = (row: Record<string, unknown> | undefined) => row && pool.query(`delete from mcp_connection where session_id is null and code_identifier=$1 and user_id=$2`, [row.authorizationCodeId, row.userId])
/** Signing keys for bearer checks before any database work (rule 11): kept a minute; an unknown key ID reloads them at
 *  most every ten seconds, so made-up tokens cannot reach the database. */
let mcpKeys: { at: number; keys: ReturnType<typeof jwks> } | undefined
const signingKeys = async (kid: string | undefined) => {
  const seen = mcpKeys, age = seen ? Date.now() - seen.at : Infinity
  const stale = age > 60_000 || (age > 10_000 && !(await seen!.keys.catch(() => ({ keys: [] as { kid?: string }[] }))).keys.some((k) => (k as { kid?: string }).kid === kid))
  // Everyone who waited for the same load gets here at once: only the first may start another.
  if (stale && mcpKeys === seen) mcpKeys = { at: Date.now(), keys: jwks() }
  return mcpKeys!.keys
}
/** Rule 7, the token itself. Everything that can change after it was issued is read by mcpConnection. Null = not valid;
 *  throws when the keys cannot be read, which says nothing about the token. */
export async function verifyMcpToken(token: string) {
  if (!MCP_RESOURCE) return null
  let kid: string | undefined
  try { kid = decodeProtectedHeader(token).kid } catch { return null }
  const keys = await signingKeys(kid)
  try {
    const { payload: p } = await jwtVerify(token, createLocalJWKSet(keys), { issuer, audience: MCP_RESOURCE, algorithms: ["ES256"], typ: "at+jwt", requiredClaims: ["exp", "iat"] })
    const aud = Array.isArray(p.aud) ? p.aud : [p.aud]
    if (aud.length !== 1 || p.nv !== "1" || unsupportedCritical(p) || !String(p.scope ?? "").split(" ").includes("mcp")) return null
    if (![p.sub, p.azp, p[MCP_CONNECTION]].every((v) => typeof v === "string" && v)) return null
    return { userId: p.sub!, clientId: p.azp as string, code: p[MCP_CONNECTION] as string, exp: p.exp! }
  } catch { return null }
}
/** `code`: only the connection made with this code will do, not one made again since. */
export type McpToken = NonNullable<Awaited<ReturnType<typeof verifyMcpToken>>>
/** Whether the session of connection `m` is still there, for one that has to have it. */
export const mcpInSession = `((m.session_id is null and m.approved_in is not null) or (cl.metadata->>'noovMcpClient'='app' and exists (select 1 from session s where s.id=m.session_id and s."userId"=m.user_id and s."expiresAt">clock_timestamp())))`
/** Whether connection `m` still has a refresh token that works. Without one it is over for good, unless its code is still to be exchanged. */
export const mcpSignedIn = `exists (select 1 from "oauthRefreshToken" t where t."authorizationCodeId"=m.code_identifier and t."userId"=m.user_id
        and t."clientId"=m.client_id and t.revoked is null and (t."expiresAt" is null or t."expiresAt">clock_timestamp())
        and t."authTime">clock_timestamp()-interval '${MAX_AUTH_AGE_MS / 1000} seconds')`
/** Rule 7, live state, read in the caller's transaction after the ACL lock: null when anything ended the connection.
 *  The token may also have expired while the call waited for that lock.
 *  `permissions` is what was granted to it and the person still holds, `entries` the same for an app client by organization;
 *  nothing else may decide what a call can do. */
export async function mcpConnection(c: Reader, t: McpToken) {
  const { rows: [row] } = await c.query<{ name: string | null; permissions: string[]; orgs: OrgGrant[] }>(`select cl.name,m.permissions,m.orgs from mcp_connection m
    join "oauthClient" cl on cl."clientId"=m.client_id and not coalesce(cl.disabled,false)
    join "oauthClientResource" l on l."clientId"=m.client_id and l."resourceId"=$4
    join "oauthResource" r on r.identifier=l."resourceId" and not coalesce(r.disabled,false)
    where m.user_id=$1 and m.code_identifier=$2 and m.client_id=$3 and to_timestamp($5)>clock_timestamp() and ${mcpInSession} and ${mcpSignedIn}`,
  [t.userId, t.code, t.clientId, MCP_RESOURCE, t.exp])
  const kind = row ? await mcpKind(t.clientId, c) : null
  if (!row || !kind || !await mayUseMcp(t.userId, kind, c)) return null // also for a suspended or deleted person
  return { name: row.name, kind, ...await stillHeld(t.userId, kind, row, c) }
}

const invalidGrant = (why: string) => new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: why })
const invalidTarget = (why: string) => new APIError("BAD_REQUEST", { error: "invalid_target", error_description: why })
const badRequest = (why: string) => new APIError("BAD_REQUEST", { error: "invalid_request", error_description: why })
/** For `.catch` around a check: a refusal gives null, and any other error, such as a failed read, stays an error. */
export const nullIfRefused = (e: unknown) => { if (e instanceof APIError) return null; throw e }

/** OIDC-PARITY §2.4 / C9: v1 is bearer-only for every client (the provider would bind and emit `cnf`, which both v1 SDKs
 *  reject). One standalone attempt row per refusal; actor = the session the guard validated, else anonymous. */
async function denyDpop(clientId: unknown, session: { user: { id: string } } | null) {
  // R2: a claimed id is recorded only when it fits the client-id grammar (CONTRACT §2): a target hint, not an authenticated
  // identity. Anything else (NUL, oversize, arrays) is dropped, so the refusal still lands as one row and a 400.
  const id = typeof clientId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(clientId) ? clientId : null
  await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', 'denied.dpop', $1, 'oauth.denied.dpop', $2)`,
    [session ? `user:${session.user.id}` : "anonymous", id])
  return badRequest("dpop_not_supported")
}

// ---- OIDC-PARITY §2.2 / C11: forced re-authentication ---------------------------------------------------------------
/** The fields `noov_mark` binds, in MAC order. Each is a scalar wire string on the direct request. */
const BOUND = ["client_id", "redirect_uri", "state", "code_challenge", "noov_fresh_after", "noov_local", "noov_max_age"] as const
const LOCAL_SIGN_IN = new Set(["/sign-in/email-otp", "/sign-in/magic-link", "/passkey/verify-authentication"])
const LOCAL_VERIFY = new Set(["/two-factor/verify-totp", "/two-factor/verify-otp", "/two-factor/verify-backup-code"])
const noStore = { "cache-control": "no-store" }
/** HMAC under a key label no earlier release used, so neither a caller nor a pre-release signer can mint a valid mark. */
const markOf = (secret: string, q: Record<string, unknown>) =>
  createHmac("sha256", Buffer.from(hkdfSync("sha256", secret, "", "noov-authz-v1", 32)))
    .update(JSON.stringify(BOUND.map((k) => [k, q[k] ?? null]))).digest("base64url")
const markValid = (secret: string, q: Record<string, unknown>) => {
  const got = Buffer.from(typeof q.noov_mark === "string" ? q.noov_mark : ""), want = Buffer.from(markOf(secret, q))
  return got.length === want.length && timingSafeEqual(got, want)
}

/** session.create.before: `local` for email code, passkey authentication, password without enrolled MFA, or a
 *  second-factor verify in the sign-in challenge branch (signed two-factor cookie, no session-token cookie).
 *  Every other creator, including federation and passkey registration, is null. No session lookup. */
export async function sessionAuthMethod(ctx: any, userId: string): Promise<"local" | null> {
  // These handlers reach session creation only after a valid email OTP or successful WebAuthn; auth.ts requires passkey UV.
  if (LOCAL_SIGN_IN.has(ctx?.path)) return "local"
  if (ctx?.path === "/sign-in/email") {
    // CodeRabbit CR1: for an enrolled user the two-factor plugin keeps a password-only session when a valid trust_device
    // cookie is sent (two-factor/index.mjs:247-276). That is not a second factor, so an enrolled user is local only
    // through the verify-* sign-in branch below. ponytail: if a "trust this device" option ever ships in our UI, suppress
    // the plugin's skip for noov_local requests instead.
    const u = await one<{ on: boolean | null }>(`select "twoFactorEnabled" "on" from "user" where id = $1`, [userId])
    return u && !u.on ? "local" : null // r2: a missing row is unknown, never local
  }
  if (!LOCAL_VERIFY.has(ctx?.path) || typeof ctx.getSignedCookie !== "function") return null
  // r1 B3: presence by better-call's own parser (trimmed name, any value, even empty), the one the endpoint context uses.
  const header = ctx.headers?.get?.("cookie") ?? ctx.request?.headers?.get?.("cookie") ?? ""
  if (parseCookies(header).has(ctx.context.authCookies.sessionToken.name)) return null
  return (await ctx.getSignedCookie(ctx.context.createAuthCookie("two_factor").name, ctx.context.secret)) ? "local" : null
}

/** HTTP bridge, before Better Auth parses /oauth2/authorize. The form parser keeps only the last value of a repeated key
 *  (better-call utils.mjs:33) and the guard sees parsed fields, so a repeated bound key is refused here, on the raw query or
 *  a clone of the form body. response_mode other than exactly one `query` (the only mode advertised) is a 400 at Auth. */
export async function authorizeWireCheck(web: Request): Promise<Response | null> {
  const bad = (why: string) => Response.json({ error: "invalid_request", error_description: why }, { status: 400, headers: noStore })
  let p: URLSearchParams
  if (web.method === "POST") {
    // r1 B4: exactly the form media type (parameters ignored). better-call accepts any type whose base merely contains it
    // and tries JSON first (better-call utils.mjs:3-39), so any other body could reach authorize unchecked here.
    if ((web.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() !== "application/x-www-form-urlencoded")
      return bad("unsupported media type")
    try { p = new URLSearchParams(await web.clone().text()) } catch { return bad("unreadable body") }
  } else p = new URL(web.url).searchParams
  const modes = p.getAll("response_mode")
  if (modes.length && (modes.length !== 1 || modes[0] !== "query")) return bad("unsupported response_mode")
  const dup = BOUND.find((k) => p.getAll(k).length > 1)
  if (!dup) return null
  const once = (k: string) => (p.getAll(k).length === 1 ? p.get(k)! : undefined)
  const [id, redirect] = [once("client_id"), once("redirect_uri")]
  const client = id && redirect ? await one<{ redirectUris: unknown; disabled: boolean | null }>(
    `select "redirectUris", disabled from "oauthClient" where "clientId" = $1`, [id]) : undefined
  const trusted = !!client && !client.disabled && redirectMatches(col(client.redirectUris), redirect!)
  const url = new URL(trusted ? redirect! : `${issuer}/error`)
  url.searchParams.set("error", "invalid_request")
  url.searchParams.set("error_description", `duplicate ${dup}`)
  if (trusted) {
    if (once("state") !== undefined) url.searchParams.set("state", once("state")!)
    url.searchParams.set("iss", issuer)
  }
  return web.headers.get("sec-fetch-mode") === "cors" || web.headers.get("accept")?.includes("application/json")
    ? Response.json({ redirect: true, url: url.toString() }, { headers: noStore })
    : new Response(null, { status: 302, headers: { location: url.toString(), ...noStore } })
}

/** Direct authorize request (signed in or not): drop caller noov_* keys, write the freshness requirement and the mark.
 *  Mutates the parsed object in place: it is the one the provider validates and signs (better-call passes it by reference).
 *  r1 B2 / CR2: this is the only max_age decision. The provider never sees a parsed max_age: an unmet requirement becomes
 *  its prompt=login (so every login offer carries noov_local), a met one is enforced through noov_max_age at every
 *  re-entry. auth_time does not depend on it (the ID token takes it from the code's authTime, authorize-*.mjs:1584,8431).
 *  Returns whether the request needs a new local sign-in.
 *  `limit`, in seconds, is Auth's own: a sign-in older than that is made again first, in any way the person can sign in. */
function requireFreshness(q: Record<string, unknown>, secret: string, session: { session: { createdAt: Date | string } } | null, limit?: number) {
  if (BOUND.some((k) => q[k] !== undefined && typeof q[k] !== "string")) throw badRequest("invalid bound parameter")
  // The provider stores the z.url() form; a value that changes under parsing would not be the value signed (§2.2).
  if (typeof q.redirect_uri === "string" && q.redirect_uri.trim().replace(/[\t\n\r]/g, "") !== q.redirect_uri) throw badRequest("invalid redirect_uri")
  for (const k of Object.keys(q)) if (k.startsWith("noov_")) delete q[k]
  const now = Date.now()
  const prompts = promptsOf(q)
  // Same reading as the provider's maxAgeSchema (a number, or Number of the trimmed string; non-negative integer). Anything
  // else stays for the provider to refuse. Form and query values are strings; a number can only come from a caller of ours.
  const raw = typeof q.max_age === "number" ? String(q.max_age) : q.max_age
  const n = typeof raw === "string" && raw.trim() ? Number(raw.trim()) : NaN
  const maxAge = Number.isInteger(n) && n >= 0 ? n : undefined
  // No session, or an age that is not finite, never satisfies (a huge max_age overflows the bound to Infinity, never the
  // age). Inclusive, no margin: the same comparison the provider would make, made once.
  const age = session ? now - new Date(session.session.createdAt).getTime() : NaN
  const unmet = prompts.includes("login") || (maxAge !== undefined && (maxAge === 0 || !(Number.isFinite(age) && age <= maxAge * 1000)))
  if (unmet) {
    q.noov_fresh_after = String(now) // max_age=0 is only a forced local sign-in, never a zero-length age limit (R8-01)
    q.noov_local = "1"
  }
  if (maxAge || limit) q.noov_max_age = String(Math.min(maxAge || Infinity, limit ?? Infinity))
  q.noov_mark = markOf(secret, q)
  if (maxAge !== undefined) delete q.max_age
  // An invalid prompt (non-string, or present with no tokens: r2 N1) is left for the provider's schema to refuse, never repaired here.
  const old = limit !== undefined && age > limit * 1000 // never for someone who is signed out: they sign in anyway
  if ((unmet || old) && !prompts.includes("none") && (q.prompt === undefined || prompts.length)) q.prompt = [...new Set([...prompts, "login"])].join(" ")
  return unmet
}
const promptsOf = (q: Record<string, unknown>) => (typeof q.prompt === "string" ? q.prompt.split(" ").map((p) => p.trim()).filter(Boolean) : [])
/** The provider reads prompt as a token set (utils-*.mjs parsePrompt): `none none` is a silent request too (r2 B2). */
const silent = (q: Record<string, unknown>) => { const s = new Set(promptsOf(q)); return s.size === 1 && s.has("none") }

/** Every re-entry (post-login, consent, continue): a valid mark, then the signed requirement at this decision, against
 *  facts this server wrote (session createdAt + authMethod, read from the row, not from a renewing lookup). */
async function freshEnough(q: Record<string, unknown>, secret: string, sessionId: string) {
  if (!markValid(secret, q)) return false
  const s = await one<{ createdAt: Date; authMethod: string | null }>(`select "createdAt", "authMethod" from session where id = $1`, [sessionId])
  if (!s) return false
  const created = new Date(s.createdAt).getTime(), age = Date.now() - created
  if (q.noov_fresh_after !== undefined && !(created >= Number(q.noov_fresh_after))) return false
  if (q.noov_local !== undefined && (q.noov_local !== "1" || s.authMethod !== "local")) return false
  return !(q.noov_max_age !== undefined && !(Number.isFinite(age) && age <= Number(q.noov_max_age) * 1000))
}

/** C11 "satisfied max_age bound kept to code issuance". The provider builds the code row from the admitted session
 *  (authTime = its createdAt) and the signed query, then the internal adapter calls this seam; a row carrying
 *  noov_max_age is written HERE and the internal-adapter seam reports that row as created. The insert is conditional
 *  on the deadline, evaluated by the database inside the statement, i.e. after any pool or table-lock wait (r3); it
 *  reads the policy fields with JS JSON.parse, so unrelated query text (state, nonce) can never affect it (r4 N3). No row
 *  written becomes login_required plus one attempt row, no code. ponytail: DB clock vs the app-written authTime (NTP skew). */
export async function codeIssuance(data: Record<string, unknown>, ctx: any): Promise<true | void> {
  let v: any
  try { v = JSON.parse(String(data.value)) } catch { return }
  if (v?.type !== "authorization_code") return
  const mcp = forMcp([...col(v.resource), ...input(v.query?.resource)]), aged = v.query?.noov_max_age !== undefined
  if (!mcp && !aged) return
  // Consent can narrow the scopes; without a refresh token the connection could never be checked as live.
  if (mcp && (!v.sessionId || !String(v.query.scope ?? "").split(" ").includes("offline_access"))) return refuseCode(v, ctx, "invalid_scope", "offline_access is required")
  // r3 N2: a serialized non-finite authTime is null, never 0; only finite numbers reach the comparison. The limit is the
  // signed String(n) of a finite integer (requireFreshness), possibly in exponent form; numeric reads both exactly.
  if (!aged || typeof v.authTime === "number" && Number.isFinite(v.authTime) && Number.isFinite(Number(v.query.noov_max_age))) {
    // r5 (R2-B1): the predicate filters the insert (after pool and table-lock waits) and is evaluated again in RETURNING,
    // i.e. after the heap/index write (buffer or extension-lock waits); a late row is rolled back before anyone can see
    // it. ponytail: commit latency after that last check is the remaining gap (WAL flush; no synchronous replicas here).
    const ok = !aged ? `$7::text is null and $8::text is null` : `extract(epoch from clock_timestamp()) * 1000 <= $7::numeric + $8::numeric * 1000`
    // r6 M1/M2: a checked-out client needs its own `error` listener (pg-pool only guards idle and pool.query clients), and a
    // client whose transaction failed is discarded, never returned: its server-side state is unknown (e.g. query_timeout).
    const c = await pool.connect()
    let failed: unknown, unconfirmed = false
    const onError = (e: unknown) => { failed ??= e }
    c.on("error", onError)
    try {
      await c.query("begin")
      unconfirmed = mcp && !await useMcpConfirmation(c, v, String(data.identifier), ctx?.headers?.get("user-agent") ?? null)
      const r = unconfirmed ? { rows: [] } : await c.query(`insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
        select $1, $2, $3, $4, $5, $6 where ${ok} returning ${ok} as ok`,
        [randomUUID(), data.identifier, data.value, data.expiresAt, data.createdAt, data.updatedAt, aged ? String(v.authTime) : null, aged ? String(v.query.noov_max_age) : null])
      if (r.rows[0]?.ok === true) { await c.query("commit"); return true }
      await c.query("rollback")
    } catch (e) {
      failed ??= e
      throw e
    } finally {
      if (failed === undefined) c.off("error", onError) // a discarded client keeps the no-op listener for late socket errors
      c.release(failed instanceof Error ? failed : failed === undefined ? undefined : new Error(String(failed)))
    }
    if (unconfirmed) return refuseCode(v, ctx, "access_denied", "not confirmed")
  }
  return refuseCode(v, ctx, "login_required", "authentication required")
}
async function refuseCode(v: any, ctx: any, error: string, description: string): Promise<never> {
  if (!ctx) throw badRequest(error)
  await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', $3, $1, $4, $2)`,
    [v.userId ? `user:${v.userId}` : "anonymous", String(v.query.client_id), `denied.${error}`, `oauth.denied.${error}`])
  // The redirect_uri is the one the provider validated and signed for this code. Same answer shape as handleRedirect.
  const url = new URL(String(v.query.redirect_uri))
  url.searchParams.set("error", error)
  url.searchParams.set("error_description", description)
  if (v.query.state) url.searchParams.set("state", String(v.query.state))
  url.searchParams.set("iss", issuer)
  if (ctx.request?.headers?.get("sec-fetch-mode") === "cors" || ctx.headers?.get?.("accept")?.includes("application/json"))
    throw new APIError("OK", { redirect: true, url: url.toString() } as never)
  throw new APIError("FOUND", undefined, { location: url.toString() })
}

/** OIDC-PARITY §6 oauth.denied.login_required: one standalone attempt row, then login_required to the validated redirect.
 *  r1 M3: the actor is the decision session (the one whose freshness was judged: on a sign-in or SSO re-entry that is the
 *  new session, not the bridge's pre-request identity), or anonymous on a direct request with none. Callers validated the
 *  client and redirect first, and on resumed state the provider's signature. */
async function loginRequired(ctx: Ctx, redirect: string, q: Record<string, unknown>, userId: string | null, json = false) {
  await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', 'denied.login_required', $1, 'oauth.denied.login_required', $2)`,
    [userId ? `user:${userId}` : "anonymous", String(q.client_id)])
  return redirectError(ctx, redirect, q, "login_required", "authentication required", json)
}

/** Error back to a validated redirect, in the provider's handleRedirect shape (authorize-*.mjs:8075). */
function redirectError(ctx: Ctx, redirect: string, q: Record<string, unknown>, error: string, description: string, forceJson = false) {
  const url = new URL(redirect)
  url.searchParams.set("error", error)
  url.searchParams.set("error_description", description)
  if (q.state) url.searchParams.set("state", String(q.state))
  url.searchParams.set("iss", issuer)
  const json = forceJson || ctx.request?.headers.get("sec-fetch-mode") === "cors" || ctx.headers?.get("accept")?.includes("application/json")
  if (json) return ctx.json({ redirect: true, url: url.toString() })
  throw ctx.redirect(url.toString())
}

// The parts of Better Auth's endpoint context these guards read (its full generic type is not worth spelling out).
type Ctx = {
  path?: string; body?: any; query?: any; method?: string; headers?: Headers; request?: Request
  authorizeSettings?: unknown; json: (b: unknown) => unknown; redirect: (url: string) => Error
  getSignedCookie: (name: string, secret: string) => Promise<string | false | null>
  context: { socialProviders?: { id: string }[]; authCookies: { sessionToken: { name: string } }; secret: string; secretConfig: string | SecretConfig; internalAdapter: { findSession(token: string): Promise<any> } }
}

// ---- OIDC-PARITY §3.2/C5: native loopback redirects -------------------------------------------------------
/** The authority's raw host[:port], without normalizing decimal/hex IPv4 or case. */
const authority = (uri: string) => {
  if (!uri.startsWith("http://")) return undefined
  const rest = uri.slice("http://".length), end = rest.search(/[/?#]/)
  return rest.slice(0, end < 0 ? undefined : end)
}
/** Strip only the port from a literal loopback http redirect; undefined for anything else (including localhost). */
export const stripLoopbackRedirectPort = (uri: string) => {
  const auth = authority(uri)
  if (!auth) return undefined
  const bracket = auth.startsWith("[")
  const host = bracket ? auth.slice(0, auth.indexOf("]") + 1) : auth.split(":", 1)[0]
  if (!host || (bracket ? host !== "[::1]" : host !== "127.0.0.1") || /[@\\\s]/.test(auth)) return undefined
  const after = auth.slice(host.length)
  if (!after) return uri
  if (!/^:\d+$/.test(after) || Number(after.slice(1)) < 1 || Number(after.slice(1)) > 65535) return undefined
  const start = "http://".length, end = start + auth.length
  return `${uri.slice(0, start + host.length)}${uri.slice(end)}`
}
const localhost = (u: URL) => u.hostname.replace(/\.+$/, "").toLowerCase() === "localhost"
/** Registration and authorize both refuse userinfo, fragments, localhost and whitespace/backslash spellings. */
export const cleanRedirect = (uri: unknown) => {
  if (typeof uri !== "string" || !uri || uri.length > 2048 || uri.includes("#") || /[\s\\]/.test(uri)) return undefined
  let u: URL
  try { u = new URL(uri) } catch { return undefined }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || localhost(u)) return undefined
  return uri
}
/** True when a request URI is registered. Exact everywhere; only a literal loopback http port may vary. */
export const redirectMatches = (registered: readonly string[], requested: string) => {
  const clean = cleanRedirect(requested)
  if (!clean) return false
  const stripped = stripLoopbackRedirectPort(clean)
  if (new URL(clean).protocol === "http:" && !stripped) return false
  const want = stripped ?? clean
  return registered.some((uri) => {
    const candidate = cleanRedirect(uri)
    if (!candidate) return false
    return candidate === clean || (stripped !== undefined && stripLoopbackRedirectPort(candidate) === want)
  })
}

/** Client + registered redirect_uri, with RFC 8252 loopback port matching (read-only). Throws the authorize refusal. */
export async function offerRedirect(q: Record<string, unknown>) {
  const client = await one<{ redirectUris: unknown; disabled: boolean | null }>(
    `select "redirectUris", disabled from "oauthClient" where "clientId" = $1`, [q.client_id])
  if (!client || client.disabled) throw badRequest("invalid client")
  const redirect = String(q.redirect_uri ?? "")
  if (!redirectMatches(col(client.redirectUris), redirect)) throw badRequest("invalid redirect_uri")
  return redirect
}
/** One linked, non-machine resource (read-only). Throws the authorize refusal. */
async function offerResources(q: Record<string, unknown>) {
  const requested = input(q.resource) // authorize has no cloneRequest: the provider sees exactly the parsed values
  // §6.2: resource is required; user flows never target a machine audience (M1); one application resource (§4.3.1).
  if (!requested.length) throw invalidTarget("resource is required")
  singleResource(requested)
  if (requested.some((r) => MACHINE_AUDIENCES.includes(r))) throw invalidTarget("machine audience")
  for (const r of requested) {
    if (!(await one(`select 1 from "oauthClientResource" where "clientId" = $1 and "resourceId" = $2`, [q.client_id, r]))) throw badRequest("invalid resource")
  }
  return requested
}
/** Read-only offer eligibility, shared by authorize and the consent page (OIDC-PARITY §2.5, review r1 M1): an enabled
 *  client, a currently registered redirect_uri, and one linked, non-machine resource. Throws the authorize refusal. */
export async function assertOffer(q: Record<string, unknown>) {
  return { redirect: await offerRedirect(q), requested: await offerResources(q) }
}

/**
 * /oauth2/authorize. Consent, continue and post-sign-in all re-enter this route through dispatchAuthEndpoint
 * (oauth-provider authorize-*.mjs:7114, :7219, :7285, :7319), so this one hook sees every code-producing path.
 * It re-validates client + redirect_uri + resource itself first (the provider's routine is not exported), so a denial
 * never redirects anywhere unregistered; anything it cannot validate fails closed with a 400 instead of passing through.
 * Seam order: session/active user -> client/exact redirect -> re-entry freshness -> resource -> app access.
 */
async function authorizeGuard(ctx: Ctx) {
  const direct = ctx.authorizeSettings === undefined // HTTP call; re-entries carry authorizeSettings
  const q = (direct && ctx.method === "POST" ? ctx.body : ctx.query) as Record<string, unknown> | undefined
  const session = await getSessionFromCtx(ctx as never).catch(() => null)
  if (q?.dpop_jkt !== undefined) throw await denyDpop(q.client_id, session) // before sign-in, so it never enters signed state
  // §2.2: the direct request (signed in or not) carries its freshness requirement and mark into every signed redirect.
  const agent = direct && !!q?.client_id && forMcp(input(q.resource)) && await mcpKind(q.client_id, pool) !== null
  const unmet = direct && !!q?.client_id && requireFreshness(q, ctx.context.secret, session, agent ? AGENT_SIGN_IN_AGE : undefined)
  // r1 M3: prompt=none cannot sign in again, so an unmet requirement is refused here, after client/redirect validation.
  if (unmet && silent(q!)) return loginRequired(ctx, await offerRedirect(q!), q!, session?.user.id ?? null)
  // The provider skips the page for a remembered consent; an MCP client always gets it (rule 6). Only on the direct request:
  // Allow takes `consent` off before it re-enters here.
  if (direct && q?.client_id && forMcp(input(q.resource))) {
    if (silent(q)) return redirectError(ctx, await offerRedirect(q), q, "consent_required", "approval is required")
    // Rule 17: the provider refuses a scope the client is not registered for, so the permissions it asks for go on in a
    // parameter of ours. requireFreshness has just dropped every one a client sent, and the provider signs this one.
    const { asked, rest } = askedIn(q.scope)
    if (asked) {
      if (new URLSearchParams([["", asked]]).toString().length - 1 > ASKED_MAX) return redirectError(ctx, await offerRedirect(q), q, "invalid_scope", "too many permissions")
      if (rest.length && !MCP_SCOPES.every((s) => rest.includes(s))) return redirectError(ctx, await offerRedirect(q), q, "invalid_scope", `${MCP_SCOPES.join(" and ")} are required`)
      if (rest.length) q.scope = rest.join(" "); else delete q.scope // the client's own
      q.noov_asked = asked
    }
    if (q.prompt === undefined || promptsOf(q).length) q.prompt = [...new Set([...promptsOf(q), "consent"])].join(" ")
  }
  if (!session || !q?.client_id) return // not signed in: the provider sends the user to sign-in, no code yet
  if (!await activeUser(session.user.id)) throw badRequest("user_banned")
  const redirect = await offerRedirect(q)
  // Re-entries only take verified state (the provider's signed oauth_query or its own server context), so the refusal
  // row is written after the signature check, never for unverified input. The decision session is the dispatch's own
  // (post-login: the session the provider's after-hook just loaded; consent/continue: the request's, not renewed, M1).
  // A positive max_age is held again at the code insert (codeIssuance), after everything the provider still awaits.
  if (!direct && !await freshEnough(q, ctx.context.secret, session.session.id)) return loginRequired(ctx, redirect, q, session.user.id)
  const requested = await offerResources(q)
  if (await hasAppAccess(session.user.id, requested, q.client_id)) return
  // CONSOLE §4.1 oauth.denied.no_app_access (unsampled).
  await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', 'denied.no_app_access', $1, 'authorize', $2)`,
    [`user:${session.user.id}`, String(q.client_id)])
  return redirectError(ctx, redirect, q, "access_denied", "no_app_access")
}

/** CONTRACT §7.2: the provider answers a spent refresh token by deleting everything this person has with the client. A client
 *  without a secret is one program on many computers, so there only the sign-in the token came from ends: all its tokens
 *  carry the code it began with. `row` is the token the provider looked up in this request; whatever does not fit keeps the wide delete.
 *  A failed read is an error and never the wide delete: it would end sign-ins that did nothing wrong. Read once for the
 *  provider's three deletes, so it can only fail before the first. */
const publicClient = new WeakMap<object, boolean>()
export async function oneSignIn(where: { field: string; value: unknown; operator?: string }[], row: Record<string, unknown> | undefined) {
  const is = (field: string) => where.some((w) => w.field === field && (w.operator ?? "eq") === "eq" && w.value === row?.[field])
  if (!row?.authorizationCodeId || !is("clientId") || !is("userId")) return where
  if (!publicClient.has(row)) publicClient.set(row, !!await one(`select 1 from "oauthClient" where "clientId"=$1 and "tokenEndpointAuthMethod"='none' and "clientSecret" is null`, [row.clientId]))
  if (!publicClient.get(row)) return where
  return [...where, { field: "authorizationCodeId", value: row.authorizationCodeId }]
}

/** /oauth2/token: every grant. Code exchange and refresh (including the rotation-replay path, which runs after this
 *  hook) re-check app access against the resource THIS request asks for (M1); client_credentials needs a resource (M5b).
 *  m1 (reviewed, kept): a lookup MISS falls through on purpose. A replayed code has no verification row and the provider
 *  must still see it to revoke the tokens that code issued (OP:2072-2077); a reused refresh token likewise reaches the
 *  provider's family invalidation (OP:2348). Our hash matches the provider's default (no storeTokens/prefix configured);
 *  the P2 code-exchange test asserts hash parity for a fresh code, so a miss can only be an unknown/replayed token. */
async function tokenGuard(ctx: Ctx) {
  const b = (ctx.body ?? {}) as Record<string, unknown>
  if (ctx.headers?.has("dpop")) {
    // No session is validated here, so the attempt is anonymous; the client id is as claimed (not authenticated).
    const basic = /^Basic\s+(\S+)$/i.exec(ctx.headers.get("authorization") ?? "")?.[1]
    throw await denyDpop(b.client_id ?? (basic ? Buffer.from(basic, "base64").toString().split(":", 1)[0] : undefined), null)
  }
  const requested = await resources(ctx, b.resource)
  singleResource(requested)
  const target = (stored: string[]) => {
    const t = requested.length ? requested : stored // equal for single-audience grants (§4.3 rule 1)
    if (!t.length) throw invalidTarget("resource is required")
    if (requested.some((r) => stored.length > 0 && !stored.includes(r))) throw invalidTarget("resource not granted")
    return t
  }
  if (b.grant_type === "client_credentials") {
    if (!requested.length) throw invalidTarget("resource is required")
    return
  }
  if (b.grant_type === "authorization_code") {
    const v = await one<{ value: string }>(`select value from verification where identifier = $1`, [sha(String(b.code ?? ""))])
    if (!v) return // unknown or replayed: the provider refuses it and revokes what a replayed code issued
    const val = JSON.parse(v.value) as { userId: string; sessionId?: string; resource?: unknown; query: { client_id: string; resource?: unknown } }
    // Machine audiences can't get here: authorize refuses them and target() refuses swapping to them.
    const aud = target(col(val.resource).length ? col(val.resource) : input(val.query.resource))
    if (!await activeUser(val.userId)) throw invalidGrant("user_banned")
    if (!val.sessionId || !await one(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">now()`,[val.sessionId,val.userId])) throw invalidGrant("session_ended")
    if (!(await hasAppAccess(val.userId, aud, val.query.client_id))) throw invalidGrant("no_app_access")
    if (forMcp(aud) && !await mcpGrant({ ...val, clientId: val.query.client_id }, sha(String(b.code)))) throw invalidGrant("not_confirmed")
  }
  if (b.grant_type === "refresh_token") {
    const rt = await one<{ userId: string; clientId: string; sessionId: string | null; authTime: Date | null; resources: unknown; authorizationCodeId: string | null }>(
      `select "userId", "clientId", "sessionId", "authTime", resources, "authorizationCodeId" from "oauthRefreshToken" where token = $1`, [sha(String(b.refresh_token ?? ""))])
    if (!rt) return // unknown or replayed: the provider refuses it (with its own reuse grace/window semantics)
    if (!await activeUser(rt.userId)) throw invalidGrant("user_banned")
    // The provider nulls sessionId when the session row is deleted (oauthRefreshToken.sessionId onDelete "set null").
    const s = rt.sessionId ? await one<{ expiresAt: Date }>(`select "expiresAt" from session where id = $1`, [rt.sessionId]) : undefined
    // Rule 18: only a lasting agent connection goes on without its session.
    const grant = forMcp(col(rt.resources)) ? await mcpGrant(rt, rt.authorizationCodeId) : undefined
    if (!grant?.outlives && (!s || s.expiresAt <= new Date())) throw invalidGrant("session_ended")
    if (!rt.authTime || Date.now() - new Date(rt.authTime).getTime() > MAX_AUTH_AGE_MS) throw invalidGrant("max_auth_age")
    const aud = target(col(rt.resources))
    if (!(await hasAppAccess(rt.userId, aud, rt.clientId))) throw invalidGrant("no_app_access")
    if (forMcp(aud)) {
      if (!grant) throw invalidGrant("not_confirmed")
      // hasAppAccess asks for any app. Refused before the token is spent, so an agent whose person has it back a moment later goes on.
      if (grant.outlives && !(await readSnapshot((c) => stillHeld(rt.userId, grant.kind, grant, c))).permissions.length) throw invalidGrant("no_app_access")
      // A client may repeat what it asked for (rule 17); the provider refuses a scope that is not stored with the token.
      const { asked, rest } = askedIn(b.scope)
      if (asked && rest.length) b.scope = rest.join(" "); else if (asked) delete b.scope
      // Without offline_access the provider would stop rotating, and reuse would go unnoticed.
      if (b.scope && !String(b.scope).split(" ").includes("offline_access")) throw badRequest("offline_access is required")
    }
  }
}

// ---- §3.6 reserved platform_* roles, platform org pinned by id (M7) -----------------------------------------------
const ROLE_NAME = /^[a-z][a-z0-9_-]{0,63}$/
const roleList = (r: unknown) => (Array.isArray(r) ? r : [r]).flatMap((x) => roleTokens(String(x ?? "")))
const reserved = (roles: string[]) => roles.some((r) => r.toLowerCase().startsWith("platform_"))
const forbidden = (message: string) => new APIError("FORBIDDEN", { message })

const isPlatformOrg = async (orgId: string | undefined | null) => !!orgId && orgId === (await platformOrgId())

/** Stored member roles are a byte-exact comma-separated canonical-token grammar (server/engine-store.ts member_role_canonical);
 *  readers split on commas without trimming, so this guard intentionally treats whitespace as part of a token rather than repairing it.
 *  Shared write boundary for every role a member/invitation can receive. platform_* roles exist only in the platform org,
 *  and only the platform admin path (system actor: CLI now, /v1/admin later with auth:platform.staff:manage + step-up)
 *  assigns them; native session routes on the platform org are locked anyway (N2: no role-name shortcut). */
export async function assertAssignable(orgId: string | undefined, roles: string[]) {
  if (!reserved(roles)) return
  if (!(await isPlatformOrg(orgId))) throw forbidden("reserved_role: platform_* roles exist only in the platform org")
  if (!actorCtx.getStore()?.system) throw forbidden("reserved_role: assigned through the platform admin path only")
}

/** The org(s) a native /organization/* call may act on. Better Auth picks by endpoint (invitationId for accept/reject/
 *  cancel/get-invitation, else organizationId, else the active org) and ignores the rest; hooks see the raw
 *  body before validation strips it. So every selector present is resolved and ALL count (B1): a platform invitation,
 *  slug or active org anywhere in the body marks the call as touching the platform org. Unresolvable ids resolve to
 *  undefined and the provider 404s them. The active org is left out only when the endpoint will not fall back to it: an empty
 *  selector counts as absent, and a slug selects only on the roster reads (`slugSelects`), never on a write. */
async function targetOrgs(body: Record<string, any>, activeOrg: string | null | undefined, slugSelects = false) {
  const orgs = new Set<string | undefined>()
  if (body.organizationId) orgs.add(String(body.organizationId))
  if (body.organizationSlug) orgs.add((await one<{ id: string }>(`select id from organization where slug = $1`, [String(body.organizationSlug)]))?.id)
  if (body.invitationId != null) orgs.add((await one<{ o: string }>(`select "organizationId" o from invitation where id = $1`, [String(body.invitationId)]))?.o)
  if (body.memberId != null) orgs.add((await one<{ o: string }>(`select "organizationId" o from member where id = $1`, [String(body.memberId)]))?.o)
  if (!body.organizationId && !(slugSelects && body.organizationSlug)) orgs.add(activeOrg ?? undefined)
  return [...orgs].filter((o) => o !== undefined)
}
/** Native org POSTs a session actor may still make on the platform org (B1): everything else goes through the CLI/
 *  /v1/admin adapter, so tenant owner/admin of the platform org can neither rename/delete it nor edit its roles/members. */
const PLATFORM_ORG_SESSION_OK = new Set(["/organization/set-active", "/organization/has-permission"])

type OrgSession = Awaited<ReturnType<typeof getSessionFromCtx>>
/** Native reads that name an org's members and their roles. In the platform org that is who administers Auth, so they are for
 *  holders of a platform role: its plain members are there for app access only (CONTRACT §3.5). */
const PLATFORM_ORG_ROSTER = new Set(["/organization/get-full-organization", "/organization/list-members", "/organization/get-active-member-role"])
/** Who may read the platform organization's member roster: a holder of a platform role who is also an instance admin. */
export const platformRosterReader = (role: string | undefined, admin: boolean) =>
  !!role && roleTokens(role).some((r) => Object.hasOwn(PLATFORM_ROLES, r)) && admin
async function rosterGuard(ctx: Ctx, session: OrgSession) {
  if (!session || !PLATFORM_ORG_ROSTER.has(ctx.path ?? "")) return
  const { organizationId, organizationSlug } = (ctx.query ?? {}) as Record<string, unknown>
  if (!(await Promise.all((await targetOrgs({ organizationId, organizationSlug }, session.session.activeOrganizationId, true)).map(isPlatformOrg))).some(Boolean)) return
  const member = await one<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [await platformOrgId(), session.user.id])
  if (!platformRosterReader(member?.role, await instanceAdmin(session.user.id, pool))) throw forbidden("platform_org: its members are visible to instance admins only")
}

/** Native writes that change an organization, its members or its roles. Better Auth lets a custom role that holds `member:update` or
 *  `invitation:create` hand out `admin`, its own holder included, and never looks at the organization's status. Here they
 *  take an active owner or admin of an active organization, and nobody changes their own role (CONTRACT §3.6). */
const ORG_ADMIN_WRITES = new Set(["update", "invite-member", "cancel-invitation", "remove-member", "update-member-role", "create-role", "update-role", "delete-role"].map((x) => `/organization/${x}`))
async function orgWriteGuard(ctx: Ctx, session: OrgSession) {
  if (!session || actorCtx.getStore()?.system || !ORG_ADMIN_WRITES.has(ctx.path ?? "")) return
  const body = (ctx.body ?? {}) as Record<string, any>
  const org = ctx.path === "/organization/cancel-invitation"
    ? (await one<{ o: string }>(`select "organizationId" o from invitation where id = $1`, [String(body.invitationId ?? "")]))?.o
    : body.organizationId || session.session.activeOrganizationId
  if (!org) return // the provider answers: nothing to act on
  if (!await tenantAdmin(session.user.id, String(org), pool)) throw forbidden("Only an owner or admin of an active organization can do this")
  if (ctx.path === "/organization/update") {
    // The name only: a slug is an instance admin's to change (engine), and the picture has its own checked route.
    if (Object.keys(body.data ?? {}).some((k) => k !== "name")) throw new APIError("BAD_REQUEST", { code: "invalid_field", message: "Only the name can be changed here." })
    checkName(body.data?.name, 100)
  }
  if (ctx.path === "/organization/update-member-role" && await one(`select 1 from member where id = $1 and "userId" = $2`, [String(body.memberId ?? ""), session.user.id]))
    throw forbidden("Nobody changes their own role")
}

async function roleNameGuard(ctx: Ctx, session: OrgSession) {
  const body = (ctx.body ?? {}) as Record<string, any>
  const orgs = await targetOrgs(body, session?.session.activeOrganizationId)
  const touchesPlatform = (await Promise.all(orgs.map(isPlatformOrg))).some(Boolean)
  if (ctx.method !== "GET" && !PLATFORM_ORG_SESSION_OK.has(ctx.path ?? "") && !actorCtx.getStore()?.system && touchesPlatform) {
    throw forbidden("platform_org: managed through the platform admin path only")
  }
  // Role assignment: the explicit selector wins in Better Auth, else the active org.
  const orgId = body.organizationId != null ? String(body.organizationId) : orgs[0]
  if (["/organization/create-role", "/organization/update-role", "/organization/delete-role"].includes(ctx.path ?? "")) {
    // Platform roles are code constants (CONSOLE §0), never organizationRole rows, in ANY org.
    const names = [body.role, body.roleName, body.data?.roleName].filter((n) => n !== undefined).map(String)
    for (const n of names) if (!ROLE_NAME.test(n)) throw new APIError("BAD_REQUEST", { message: "role name outside grammar ^[a-z][a-z0-9_-]{0,63}$" })
    if (reserved(names)) throw forbidden("reserved_role: platform_* roles are defined in code")
  }
  if (ctx.path === "/organization/update-member-role" || ctx.path === "/organization/invite-member") {
    // Raw admission splits without dropping empty segments: "a,", ",a", "a,,b" and ["a",""] are refused here, not at the CHECK.
    const roles = (Array.isArray(body.role) ? body.role : [body.role]).flatMap((x) => String(x ?? "").split(","))
    if (!roles.length || roles.some((role) => !ROLE_NAME.test(role))) throw new APIError("BAD_REQUEST", { message: "role outside canonical comma-token grammar" })
    await assertAssignable(orgId, roles)
  }
}

/** organizationHooks: Better Auth hands these the RESOLVED organization, so they re-check the platform-org lock (B1) after
 *  selector resolution, independent of what the raw body said. */
const lockPlatform = async ({ organization }: { organization?: { id: string } | null }) => {
  if (!actorCtx.getStore()?.system && (await isPlatformOrg(organization?.id))) throw forbidden("platform_org: managed through the platform admin path only")
}
/** Org audit trail for native membership/invitation writes. Never records invitation ids (they grant access). */
const orgAudit = (what: AuditEvent, orgId: string, detail: Record<string, unknown>) =>
  writeAudit(pool, actorCtx.getStore()?.actor || "unknown", what, { ...detail, orgId }, undefined, false) // Better Auth's own transaction wrote the row; its trigger staged the one outbox row (A1c)
type Who = { id: string; email: string }
export const organizationHooks = {
  beforeUpdateOrganization: async ({ member }: { member?: { organizationId: string } }) => lockPlatform({ organization: member ? { id: member.organizationId } : null }),
  beforeRemoveMember: lockPlatform,
  beforeUpdateMemberRole: lockPlatform,
  beforeCreateInvitation: lockPlatform,
  beforeRejectInvitation: lockPlatform,
  beforeCancelInvitation: lockPlatform,
  beforeAddMember: async ({ member, organization }: { member: { role: string }; organization: { id: string } }) => {
    await assertAssignable(organization.id, roleList(member.role))
  },
  beforeAcceptInvitation: async ({ invitation, user, organization }: { invitation: { role: string; inviterId: string }; user: Who; organization: { id: string } }) => {
    await lockPlatform({ organization })
    if (!(await chains([organization.id])).get(organization.id)?.eligible) throw forbidden("This organization is not active")
    // Added by hand since the invitation was sent: accepting would make a second membership row.
    if (await one(`select 1 from member where "organizationId" = $1 and "userId" = $2`, [organization.id, user.id])) throw new APIError("BAD_REQUEST", { message: "Already a member of this organization" })
    await assertAssignable(organization.id, roleList(invitation.role))
  },
  afterAddMember: ({ member, user, organization }: { member: { role: string }; user: Who; organization: { id: string } }) =>
    orgAudit("member.add", organization.id, { userId: user.id, email: user.email, role: member.role }),
  afterAcceptInvitation: ({ member, user, organization }: { member: { role: string }; user: Who; organization: { id: string } }) =>
    orgAudit("member.add", organization.id, { userId: user.id, email: user.email, role: member.role, via: "invitation" }),
  afterRemoveMember: ({ member, user, organization }: { member: { role: string }; user: Who; organization: { id: string } }) =>
    orgAudit("member.remove", organization.id, { userId: user.id, email: user.email, role: member.role }),
  afterUpdateMemberRole: ({ member, previousRole, user, organization }: { member: { role: string }; previousRole: string; user: Who; organization: { id: string } }) =>
    orgAudit("member.role", organization.id, { userId: user.id, email: user.email, previousRole, role: member.role }),
  afterCreateInvitation: ({ invitation, organization }: { invitation: { email: string; role: string }; organization: { id: string } }) =>
    orgAudit("invitation.create", organization.id, { email: invitation.email, role: invitation.role }),
  afterCancelInvitation: ({ invitation, organization }: { invitation: { email: string; role: string }; organization: { id: string } }) =>
    orgAudit("invitation.cancel", organization.id, { email: invitation.email, role: invitation.role }),
}

// v1 implements neither delegation nor proof-of-possession: presence is critical even without nv_crit (§1.3).
const unsupportedCritical = (p: Record<string, unknown>) => "act" in p || "cnf" in p ||
  (p.nv_crit !== undefined && !(Array.isArray(p.nv_crit) && p.nv_crit.length === 0))

// ---- machine tokens (§5, §8.1) ---------------------------------------------------------------------------------------
/** The payload of an access token we signed, or null. Only the token check is caught: a failed read must not look like a bad
 *  token, because a client drops a token it is told is bad. */
async function signedByUs(token: string, options: JWTVerifyOptions, reader: Reader = pool) {
  const keys = createLocalJWKSet(await jwks(reader))
  return jwtVerify(token, keys, { issuer, algorithms: ["ES256"], typ: "at+jwt", ...options }).then((r) => r.payload, () => null)
}
/** Verify a machine access token for one of our own /v1 audiences. Returns its client id, or null. */
export async function verifyMachineToken(token: string, audience: string, scope: string, reader: Reader = pool) {
  const payload = await signedByUs(token, { audience }, reader)
  if (!payload) return null
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  const scopes = String(payload.scope ?? "").split(" ")
  if (unsupportedCritical(payload) || aud.length !== 1 || aud[0] !== audience) return null // R1.7: exactly this audience (m6)
  if (!scopes.includes(scope) || "orgs" in payload || "sid" in payload || !payload.azp || payload.sub !== payload.azp) return null
  const { rows: [c] } = await reader.query<{ disabled: boolean | null }>(`select disabled from "oauthClient" where "clientId" = $1`, [payload.azp])
  if (!c || c.disabled) return null
  return String(payload.azp)
}

/** Client authentication for server-to-server routes (client_secret_basic). Returns the client id, or null. */
export async function verifyClientBasic(authorization: string | undefined) {
  const m = /^Basic\s+(.+)$/i.exec(authorization ?? "")
  if (!m) return null
  const raw = Buffer.from(m[1]!, "base64").toString()
  const i = raw.indexOf(":")
  if (i < 0) return null
  let id: string, secret: string
  try { [id, secret] = [decodeURIComponent(raw.slice(0, i)), decodeURIComponent(raw.slice(i + 1))] } catch { return null } // m11
  const c = await one<{ clientSecret: string | null; disabled: boolean | null }>(`select "clientSecret", disabled from "oauthClient" where "clientId" = $1`, [id])
  return c?.clientSecret && !c.disabled && verifySecret(secret, c.clientSecret) ? id : null
}

/** A user access token we issued (§4.1, §4.3a): signature, issuer, typ, nv, org claim present, exactly one application
 *  audience, no critical claim we do not implement. Returns its payload + application audience, or null. */
export async function verifyUserToken(token: string) {
  const payload = await signedByUs(token, { clockTolerance: 30 })
  if (!payload) return null
  const auds = (Array.isArray(payload.aud) ? payload.aud : [payload.aud]).filter((a): a is string => typeof a === "string" && a !== USERINFO)
  if (payload.nv !== "1" || !Array.isArray(payload.orgs) || auds.length !== 1 || !payload.sub || !payload.azp || unsupportedCritical(payload) || forMcp(auds)) return null
  // A token the MCP gateway made for an app is good at that app's MCP address only, never here.
  if (await one(`select 1 from acl_app_uri where uri=$1 and kind='mcp'`, [auds[0]])) return null
  return { payload: payload as typeof payload & { sub: string; azp: string; sid?: string }, audience: auds[0]! }
}

/** §4.4 / §7.4 server-side evaluation of "permission P on org X" for a user and one application audience, on current data:
 *  an entry for X holding P, or a subtree entry on X's path holding P with X eligible and P within X's effective ceiling. */
export async function evaluate(userId: string, audience: string, org: string, permission: string, tx?: Reader): Promise<boolean> {
  if (!tx) return readSnapshot((c) => evaluate(userId, audience, org, permission, c))
  const entries = await orgAccess(userId, [audience], tx)
  if (entries.some((e) => e.id === org && e.permissions.includes(permission))) return true
  const c = (await chains([org], tx)).get(org)
  if (!c?.eligible) return false
  if (!entries.some((e) => e.scope === "subtree" && c.path.includes(e.id) && e.permissions.includes(permission))) return false
  const app = (await tx.query<{ app: string }>(`select app from acl_app where audience = $1`, [audience])).rows[0]?.app
  return !!app && (await pathCeiling(c.path, app, tx)).includes(permission)
}

// ---- /update-user: the display name --------------------------------------------------------------------------------
const NAME_MAX = 120
/** /update-user: the display name is 1 to 120 characters, trimmed, with no control or bidi characters; `image` is not ours to set. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e]/
function validName(c: Ctx) {
  const body = c.body ?? {}
  if ("image" in body) throw new APIError("BAD_REQUEST", { code: "invalid_field", message: "That field can't be changed here." })
  if (!("name" in body)) return
  checkName(body.name, NAME_MAX)
}
function checkName(name: unknown, max: number) {
  if (typeof name !== "string" || !name.trim() || name !== name.trim() || name.length > max || HIDDEN.test(name))
    throw new APIError("BAD_REQUEST", { code: "invalid_name", message: `Use 1 to ${max} characters for the name.` })
}

// ---- the one hooks.before -----------------------------------------------------------------------------------------
// Better Auth's /organization/leave deletes the membership without calling afterRemoveMember; record it here.
// OIDC-PARITY §6 oauth.consent.denied: a deny writes nothing, so it is one standalone attempt row. Recorded only when the
// provider's endpoint returned normally for an accept:false body: after its signature check, body checks and session
// middleware every refusal throws, so its denial branch is the only normal return (authorize-*.mjs consentEndpoint).
// r1 B1: the returned callback URL is never read; its query text is RP-owned and can carry its own `error`. The actor is
// the session the bridge already validated (actorCtx, read-only lookup), never a second getSession.
const rememberableSocial = (id: unknown): id is "google" | "microsoft" => id === "google" || id === "microsoft"
const failedSignInSubject = (ctx: { body?: unknown }) =>
  typeof (ctx.body as { email?: unknown } | undefined)?.email === "string" ? (ctx.body as { email: string }).email : undefined
/** APPROVALS §8.4: every handled password sign-in failure leaves one `auth.login.failed` evidence row (the address and IP
 *  in the erasable sidecar); the detection worker counts them per account and client IP. The client IP comes only from the
 *  configured ingress header (CLIENT_IP_HEADER, after the APPROVALS §12 ingress check), never from a list a caller could pad. */
async function recordFailedSignIn(ctx: { headers?: Headers; request?: Request }, userId: string | undefined, email: string) {
  const configured = process.env.CLIENT_IP_HEADER?.toLowerCase()
  const header = configured ? ctx.headers?.get(configured) ?? ctx.request?.headers.get(configured) ?? undefined : undefined
  const ip = header && !header.includes(",") && isIP(header.trim()) ? header.trim() : undefined
  await writeAudit(pool, userId ? `user:${userId}` : "unknown", "auth.login.failed", { userId, email, ip })
}

export const afterHook = createAuthMiddleware(async (ctx) => {
  const method = ctx.params?.id ?? ctx.path?.slice("/callback/".length)
  const user = ctx.context.newSession?.user
  if (ctx.path?.startsWith("/callback/") && rememberableSocial(method) && user?.email &&
      (await getOAuthState())?.serverContext?.rememberSignIn === method) {
    const secure = ctx.context.baseURL.startsWith("https:")
    ctx.setCookie(`${secure ? "__Host-" : ""}noov.signin.completed`, JSON.stringify({ email: user.email, method }), {
      path: "/", secure, sameSite: "lax", maxAge: 30 * 24 * 3600,
    })
  }
  const returned = ctx.context.returned
  const uid = actorCtx.getStore()?.userId
  // Rule 18, the second time: see endAgentsWithSessions.
  const ended = actorCtx.getStore()?.endAgents
  if (ended) await transaction((c) => endAgents(c, `user:${ended.userId}`, ended.userId, ended.session))
  // The provider's own refusal (unknown account or wrong password) reaches the after hook; ours for an inactive account
  // is thrown by the before hook below, which never gets here, so it records itself.
  const failedEmail = failedSignInSubject(ctx)
  if (ctx.path === "/sign-in/email" && returned instanceof APIError && returned.body?.code === "INVALID_EMAIL_OR_PASSWORD" && failedEmail !== undefined) {
    const subject = await one<{ id: string }>(`select id from "user" where lower(email)=lower($1)`, [failedEmail])
    await recordFailedSignIn(ctx, subject?.id, failedEmail)
  }
  if (ctx.path === "/oauth2/consent" && ctx.body?.accept === false && uid && returned !== undefined && !(returned instanceof Error)) {
    await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', 'denied.consent', $1, 'oauth.consent.denied', $2)`,
      [`user:${uid}`, new URLSearchParams(String(ctx.body.oauth_query)).get("client_id")])
    return
  }
  const member = ctx.context.returned as { organizationId?: string; userId?: string; role?: string } | undefined
  if (ctx.path !== "/organization/leave" || !member?.organizationId || member instanceof Error) return
  const email = (await pool.query<{ email: string }>(`select email from "user" where id=$1`, [member.userId])).rows[0]?.email
  await orgAudit("member.remove", member.organizationId, { userId: member.userId, email, role: member.role, via: "leave" }) // evidence only: the trigger rows the leave
})

/** The engine's refusal in the provider's own shape. */
export const asProviderError = (e: unknown) => e instanceof ManifestError ? new APIError(e.status as 403, { message: e.code, code: e.code }) : e

export const beforeHook = createAuthMiddleware(async (ctx) => {
  // SSO §5 / §6.3: the plugin's own connection-management routes are refused outright (providersLimit: 0 answers
  // registration with "disabled"; the exact-path ones sit in disabledPaths too, and the parameterized ones are cut
  // here because disabledPaths compares literal paths). Of the SAML routes only the ACS and the SP metadata answer,
  // and only for a SAML connection whose domain is verified: anything else is a plain 404 before the plugin runs —
  // no redirect, no request state consumed. Single logout stays off (§5: not offered). The provider id is the
  // router's own param (ACS) or query (metadata); a missing one is refused like an unknown one.
  if (ctx.path.startsWith("/sso/saml2/sp/acs/") || ctx.path === "/sso/saml2/sp/metadata") {
    const providerId = ctx.path === "/sso/saml2/sp/metadata" ? ctx.query?.providerId : ctx.params?.providerId
    if (typeof providerId !== "string" || !await one(`select 1 from "ssoProvider" where "providerId" = $1 and "samlConfig" is not null and "domainVerified" is true`, [providerId]))
      throw new APIError("NOT_FOUND", { message: "Not Found" })
  } else if (ctx.path.startsWith("/sso/saml2/") || ctx.path.startsWith("/sso/logout/"))
    throw new APIError("NOT_FOUND", { message: "Not Found" })
  const failedEmail = failedSignInSubject(ctx)
  if (ctx.path === "/sign-in/email" && failedEmail !== undefined) {
    const subject = await one<{ id: string }>(`select id from "user" where lower(email)=lower($1)`, [failedEmail])
    if (subject && !await activeUser(subject.id)) {
      await recordFailedSignIn(ctx, subject.id, failedEmail)
      throw new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" })
    }
  }
  if (ctx.path === "/sign-in/magic-link") await restoreMagicOffer(ctx)
  // Rule 18: "Sign out everywhere else" ends every app agent, signing out one device those approved there. Only for a live session.
  const signedIn = actorCtx.getStore()?.userId
  if (signedIn && ctx.path === "/revoke-other-sessions") await endAgentsWithSessions(signedIn)
  if (signedIn && ctx.path === "/revoke-session") {
    const target = await one<{ id: string }>(`select id from session where token=$1 and "userId"=$2`, [String(ctx.body?.token ?? ""), signedIn])
    if (target) await endAgentsWithSessions(signedIn, target.id)
  }
  // The proof decides, not the age of the session: the provider would refuse one over 24 hours old even with a code entered
  // just now. This request's own copy of the setting; every other route keeps the rule.
  if (ctx.path === "/passkey/generate-register-options" || ctx.path === "/passkey/verify-registration")
    ctx.context.sessionConfig = { ...ctx.context.sessionConfig, freshAge: 0 }
  // A passkey confirms critical actions, so a session alone adds none, except the first one right after signing in
  // (engine.ts). Checked on the provider's own route match, and closed for any caller the bridge did not give a session.
  if (ctx.path === "/passkey/generate-register-options") {
    const confirm = actorCtx.getStore()?.confirmPasskey
    if (!confirm) throw new APIError("UNAUTHORIZED", { message: "Unauthorized", code: "UNAUTHORIZED" })
    const how = await confirm(ctx.headers?.get("x-auth-confirm") ?? null).catch((e: unknown) => { throw asProviderError(e) })
    // Always ours, whatever the caller sent: the provider keeps it in the challenge and gives it to passkeyMayBeSaved.
    return { context: { query: { ...ctx.query, context: how } } }
  }
  const c = ctx as unknown as Ctx
  // R1: a signed oauth_query minted before this release can still carry dpop_jkt; consent would store it before the
  // authorize re-entry refuses. Refuse it on every resume path (consent, continue, sign-in) before any provider write.
  // r2 N1: only state that passes the provider's own verifier is refused and logged; anything else falls through to
  // the provider's invalid_signature (no audit row for unverified input). r2 N2: the actor is the session the bridge
  // already validated (actorCtx, read-only lookup), never a second getSession that could renew it.
  const resumed = typeof c.body?.oauth_query === "string" ? new URLSearchParams(c.body.oauth_query) : null
  if (ctx.path === "/sign-in/social" && ctx.headers?.get("x-noov-remember-sign-in") === "1" &&
      rememberableSocial(ctx.body?.provider) && !resumed?.has("noov_local")) {
    await addOAuthServerContext({ rememberSignIn: ctx.body.provider })
  }
  if (resumed?.has("dpop_jkt") && await verifyOAuthQueryParams(c.body.oauth_query, ctx.context.secret)) {
    const uid = actorCtx.getStore()?.userId
    throw await denyDpop(resumed.get("client_id"), uid ? { user: { id: uid } } : null)
  }
  // r1 B2 (consent) / r1 M1 (authorize, continue): no rolling refresh inside an authorization decision. A refreshed session
  // cookie is not an authentication, yet it makes the provider's generic post-login after-hook re-enter authorize with the
  // pending query in the same request (authorize-*.mjs:7197-7219): a Deny can become a code, a login offer can become
  // login_required, and a refused offer is dispatched (and logged) twice. Request state: other routes keep rolling sessions.
  if (ctx.path === "/oauth2/authorize" || ctx.path === "/oauth2/continue" || ctx.path === "/oauth2/consent") await setShouldSkipSessionRefresh(true)
  if (ctx.path === "/oauth2/consent") {
    // r1 M3: the decision applies to the account the page showed (consent-context `binding`). A session switched in
    // another tab is refused before any provider write, with no audit row; the page reloads its facts.
    // r2 M1: enforced only when the header is sent, so native callers that never saw the page keep the provider's
    // body contract (the header is a stale-page check, not an authorization; session + signature still apply).
    const uid = actorCtx.getStore()?.userId
    const shown = c.headers?.get("x-noov-consent-user")
    if (uid && shown != null && shown !== uid)
      throw new APIError("CONFLICT", { error: "account_changed", error_description: "The signed-in account changed. Reload the consent page." })
    // r1 B1: the provider upserts oauthConsent before its authorize re-entry refuses (authorize-*.mjs:233-291), so an Accept
    // is judged here first: verified offer, live session, client/redirect, then the same mark and freshness check, before
    // any write. Unverified input falls through to the provider's invalid_signature. The re-entry and issuance checks stay.
    // Residual: this check and the provider's write are not atomic, so a positive max_age that runs out in the
    // milliseconds between them still stores the consent; the code insert then refuses the code.
    const offer = typeof c.body?.oauth_query === "string" ? c.body.oauth_query : null
    if (c.body?.accept === true && offer && await verifyOAuthQueryParams(offer, ctx.context.secret)) {
      // r2 B3: getSessionFromCtx turns a read error into null and the provider's middleware retries; a verified Accept
      // reaches the handler only after a resolved session passed this check (no session: the provider's own 401 shape).
      const session = await getSessionFromCtx(ctx as never).catch(() => null)
      // r3 N1: the provider's own sessionMiddleware body (session.mjs:292-299), so native callers see no difference.
      // r5: plus the headers the session lookup accumulated (an expired cookie is cleared), which the native path merges
      // in dispatch but a before-hook throw does not carry by itself.
      if (!session) throw new APIError("UNAUTHORIZED", { message: "Unauthorized", code: "UNAUTHORIZED" }, ctx.responseHeaders)
      // Repeated keys stay arrays, as the provider's re-entry reads them (utils-*.mjs searchParamsToQuery), so this check
      // is never weaker than the re-entry's mark check.
      const p = new URLSearchParams(offer), q: Record<string, unknown> = {}
      for (const k of new Set(p.keys())) q[k] = p.getAll(k).length === 1 ? p.get(k) : p.getAll(k)
      const redirect = await offerRedirect(q)
      if (!await freshEnough(q, ctx.context.secret, session.session.id)) return loginRequired(c, redirect, q, session.user.id, true)
    }
  }
  if (ctx.path === "/oauth2/authorize") return authorizeGuard(c)
  if (ctx.path === "/oauth2/token") return tokenGuard(c)
  // Codes are only for sign-in; the other code types' routes are disabled, so never mail one.
  if (ctx.path === "/email-otp/send-verification-otp" && c.body?.type !== "sign-in") throw new APIError("BAD_REQUEST", { message: "Invalid OTP type" })
  if (ctx.path === "/update-user") validName(c)
  if (ctx.path?.startsWith("/organization/")) {
    // getSessionFromCtx turns a read error into null and the provider's middleware retries, so a guard that let null pass would
    // be skipped by a transient failure. Every one of these routes needs a session; only the CLI (system) calls without one.
    const session = await getSessionFromCtx(ctx as never).catch(() => null)
    if (!session && !actorCtx.getStore()?.system) throw new APIError("UNAUTHORIZED", { message: "Unauthorized", code: "UNAUTHORIZED" }, ctx.responseHeaders)
    await rosterGuard(c, session)
    await roleNameGuard(c, session)
    await orgWriteGuard(c, session)
    return roleGuard(ctx as never)
  }
})
