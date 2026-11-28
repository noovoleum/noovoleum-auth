// Server-side gates that Better Auth 1.7.15 does not provide, wired only through hooks/options (no fork).
//   §11.2  app-access guard before any code exists, before code exchange, before every refresh
//   §7.1/§7.3 refresh refused after ban, after the session ended, and when authTime is older than 90 days
//   §3.6 / CONSOLE §0  reserved platform_* roles only in the platform org, only by staff managers
//   §8.0.3 two concurrently valid client secrets (storeClientSecret.verify)
//   CONSOLE §3 an authenticator needs the password or a mailed enrolment code, never a session alone; that password stays
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { createLocalJWKSet, jwtVerify } from "jose"
import { symmetricDecrypt, type SecretConfig } from "better-auth/crypto"
import { createOTP } from "@better-auth/utils/otp"
import { APIError, createAuthMiddleware, getSessionFromCtx, setShouldSkipSessionRefresh } from "better-auth/api"
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider"
import { activeUser, pool, actorCtx, readSnapshot, type Reader } from "./db.ts"
import { chains, orgAccess, pathCeiling, roleGuard, platformOrgId } from "./acl.ts"
import { issuer, jwks, origin } from "./keys.ts"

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
const MAX_AUTH_AGE_MS = 90 * 24 * 3600 * 1000

// ---- the session and the mailed codes behind step-up and authenticator enrolment ----------------------------------------
/** The live session behind a signed cookie token, read-only. Better Auth's /get-session renews a session that is due and
 *  deletes one that expired, even with disableRefresh; a step-up or enrolment check must do neither. */
export const liveSession = async (
  token: string | false | null | undefined, // what getSignedCookie answers: the token, false (bad signature) or null (absent)
  find: (token: string) => Promise<{ session: { id: string; expiresAt: Date }; user: { id: string; email: string } } | null>,
) => {
  const s = token ? await find(token) : null
  return s && s.session.expiresAt.getTime() > Date.now() ? { id: s.session.id, userId: s.user.id, email: s.user.email } : null
}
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
 *  (totp/index.mjs: 6 digits, a 30 s period, ±1 period). */
export const totpVerified = (key: string | SecretConfig, secret: string, code: string) =>
  symmetricDecrypt({ key, data: secret }).then((plain) => createOTP(plain, { period: 30, digits: 6 }).verify(code))

// ---- client secrets: "<newest hash> [<previous hash>]" ------------------------------------------------------------
export const hashSecret = (secret: string) => sha(secret)
export const verifySecret = (secret: string, stored: string) => {
  const got = Buffer.from(sha(secret))
  return stored.split(" ").some((h) => h.length === got.length && timingSafeEqual(Buffer.from(h), got))
}

// ---- §11.2 app access -----------------------------------------------------------------------------------------------
/** True when the user has >= 1 effective permission for the app behind one of these audiences. */
export const hasAppAccess = async (userId: string, audiences: string[]) =>
  audiences.length > 0 && (await orgAccess(userId, audiences)).some((o) => o.permissions.length > 0)

const invalidGrant = (why: string) => new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: why })
const invalidTarget = (why: string) => new APIError("BAD_REQUEST", { error: "invalid_target", error_description: why })
const badRequest = (why: string) => new APIError("BAD_REQUEST", { error: "invalid_request", error_description: why })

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

// The parts of Better Auth's endpoint context these guards read (its full generic type is not worth spelling out).
type Ctx = {
  path?: string; body?: any; query?: any; method?: string; headers?: Headers; request?: Request
  authorizeSettings?: unknown; json: (b: unknown) => unknown; redirect: (url: string) => Error
  getSignedCookie: (name: string, secret: string) => Promise<string | false | null>
  context: { authCookies: { sessionToken: { name: string } }; secret: string; secretConfig: string | SecretConfig; internalAdapter: { findSession(token: string): Promise<any> } }
}

/** Read-only offer eligibility, shared by authorize and the consent page (OIDC-PARITY §2.5, review r1 M1): an enabled
 *  client, a currently registered redirect_uri, and one linked, non-machine resource. Throws the authorize refusal. */
export async function assertOffer(q: Record<string, unknown>) {
  const client = await one<{ redirectUris: unknown; disabled: boolean | null }>(
    `select "redirectUris", disabled from "oauthClient" where "clientId" = $1`, [q.client_id])
  if (!client || client.disabled) throw badRequest("invalid client")
  const redirect = String(q.redirect_uri ?? "")
  if (!col(client.redirectUris).includes(redirect)) throw badRequest("invalid redirect_uri")
  const requested = input(q.resource) // authorize has no cloneRequest: the provider sees exactly the parsed values
  // §6.2: resource is required; user flows never target a machine audience (M1); one application resource (§4.3.1).
  if (!requested.length) throw invalidTarget("resource is required")
  singleResource(requested)
  if (requested.some((r) => MACHINE_AUDIENCES.includes(r))) throw invalidTarget("machine audience")
  for (const r of requested) {
    if (!(await one(`select 1 from "oauthClientResource" where "clientId" = $1 and "resourceId" = $2`, [q.client_id, r]))) throw badRequest("invalid resource")
  }
  return { redirect, requested }
}

/**
 * /oauth2/authorize. Consent, continue and post-sign-in all re-enter this route through dispatchAuthEndpoint
 * (oauth-provider authorize-*.mjs:7114, :7219, :7285, :7319), so this one hook sees every code-producing path.
 * It re-validates client + redirect_uri + resource itself first (the provider's routine is not exported), so a denial
 * never redirects anywhere unregistered; anything it cannot validate fails closed with a 400 instead of passing through.
 */
async function authorizeGuard(ctx: Ctx) {
  const direct = ctx.authorizeSettings === undefined // HTTP call; re-entries carry authorizeSettings
  const q = (direct && ctx.method === "POST" ? ctx.body : ctx.query) as Record<string, unknown> | undefined
  const session = await getSessionFromCtx(ctx as never).catch(() => null)
  if (q?.dpop_jkt !== undefined) throw await denyDpop(q.client_id, session) // before sign-in, so it never enters signed state
  if (!session || !q?.client_id) return // not signed in: the provider sends the user to sign-in, no code yet
  if (!await activeUser(session.user.id)) throw badRequest("user_banned")
  const { redirect, requested } = await assertOffer(q)
  if (await hasAppAccess(session.user.id, requested)) return
  // CONSOLE §4.1 oauth.denied.no_app_access (unsampled).
  await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', 'denied.no_app_access', $1, 'authorize', $2)`,
    [`user:${session.user.id}`, String(q.client_id)])
  const url = new URL(redirect)
  url.searchParams.set("error", "access_denied")
  url.searchParams.set("error_description", "no_app_access")
  if (q.state) url.searchParams.set("state", String(q.state))
  url.searchParams.set("iss", issuer)
  // Same response shape as the provider's handleRedirect (authorize-*.mjs:8075).
  const json = ctx.request?.headers.get("sec-fetch-mode") === "cors" || ctx.headers?.get("accept")?.includes("application/json")
  if (json) return ctx.json({ redirect: true, url: url.toString() })
  throw ctx.redirect(url.toString())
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
    if (!(await hasAppAccess(val.userId, aud))) throw invalidGrant("no_app_access")
  }
  if (b.grant_type === "refresh_token") {
    const rt = await one<{ userId: string; clientId: string; sessionId: string | null; authTime: Date | null; resources: unknown }>(
      `select "userId", "clientId", "sessionId", "authTime", resources from "oauthRefreshToken" where token = $1`, [sha(String(b.refresh_token ?? ""))])
    if (!rt) return // unknown: the provider refuses it
    if (!await activeUser(rt.userId)) throw invalidGrant("user_banned")
    // The provider nulls sessionId when the session row is deleted (oauthRefreshToken.sessionId onDelete "set null").
    const s = rt.sessionId ? await one<{ expiresAt: Date }>(`select "expiresAt" from session where id = $1`, [rt.sessionId]) : undefined
    if (!s || s.expiresAt <= new Date()) throw invalidGrant("session_ended")
    if (!rt.authTime || Date.now() - new Date(rt.authTime).getTime() > MAX_AUTH_AGE_MS) throw invalidGrant("max_auth_age")
    const aud = target(col(rt.resources))
    if (!(await hasAppAccess(rt.userId, aud))) throw invalidGrant("no_app_access")
  }
}

// ---- §3.6 reserved platform_* roles, platform org pinned by id (M7) -----------------------------------------------
const ROLE_NAME = /^[a-z][a-z0-9_-]{0,63}$/
const roleList = (r: unknown) => (Array.isArray(r) ? r : [r]).flatMap((x) => String(x ?? "").split(",")).map((s) => s.trim()).filter(Boolean)
const reserved = (roles: string[]) => roles.some((r) => r.toLowerCase().startsWith("platform_"))
const forbidden = (message: string) => new APIError("FORBIDDEN", { message })

const isPlatformOrg = async (orgId: string | undefined | null) => !!orgId && orgId === (await platformOrgId())

/** Shared write boundary for every role a member/invitation can receive. platform_* roles exist only in the platform org,
 *  and only the platform admin path (system actor: CLI now, /v1/admin later with auth:platform.staff:manage + step-up)
 *  assigns them; native session routes on the platform org are locked anyway (N2: no role-name shortcut). */
export async function assertAssignable(orgId: string | undefined, roles: string[]) {
  if (!reserved(roles)) return
  if (!(await isPlatformOrg(orgId))) throw forbidden("reserved_role: platform_* roles exist only in the platform org")
  if (!actorCtx.getStore()?.system) throw forbidden("reserved_role: assigned through the platform admin path only")
}

/** The org(s) a native /organization/* call may act on. Better Auth picks by endpoint (invitationId for accept/reject/
 *  cancel/get-invitation, else organizationId ?? organizationSlug ?? active org) and ignores the rest; hooks see the raw
 *  body before validation strips it. So every selector present is resolved and ALL count (B1): a platform invitation,
 *  slug or active org anywhere in the body marks the call as touching the platform org. Unresolvable ids resolve to
 *  undefined and the provider 404s them. */
async function targetOrgs(body: Record<string, any>, activeOrg: string | null | undefined) {
  const orgs = new Set<string | undefined>()
  const explicit = body.organizationId != null || body.organizationSlug != null
  if (body.organizationId != null) orgs.add(String(body.organizationId))
  if (body.organizationSlug != null) orgs.add((await one<{ id: string }>(`select id from organization where slug = $1`, [String(body.organizationSlug)]))?.id)
  if (body.invitationId != null) orgs.add((await one<{ o: string }>(`select "organizationId" o from invitation where id = $1`, [String(body.invitationId)]))?.o)
  if (body.memberId != null) orgs.add((await one<{ o: string }>(`select "organizationId" o from member where id = $1`, [String(body.memberId)]))?.o)
  if (!explicit) orgs.add(activeOrg ?? undefined) // BA's fallback whenever no org selector is given
  return [...orgs].filter((o) => o !== undefined)
}
/** Native org POSTs a session actor may still make on the platform org (B1): everything else goes through the CLI/
 *  /v1/admin adapter, so tenant owner/admin of the platform org can neither rename/delete it nor edit its roles/members. */
const PLATFORM_ORG_SESSION_OK = new Set(["/organization/set-active", "/organization/has-permission", "/organization/check-slug"])

async function roleNameGuard(ctx: Ctx) {
  const body = (ctx.body ?? {}) as Record<string, any>
  const session = await getSessionFromCtx(ctx as never).catch(() => null)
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
    await assertAssignable(orgId, roleList(body.role))
  }
}

/** organizationHooks: Better Auth hands these the RESOLVED organization, so they re-check the platform-org lock (B1) after
 *  selector resolution, independent of what the raw body said. */
const lockPlatform = async ({ organization }: { organization?: { id: string } | null }) => {
  if (!actorCtx.getStore()?.system && (await isPlatformOrg(organization?.id))) throw forbidden("platform_org: managed through the platform admin path only")
}
/** Org audit trail for native membership/invitation writes. Never records invitation ids (they grant access). */
const orgAudit = async (what: string, orgId: string, detail: Record<string, unknown>) => {
  await pool.query(`insert into acl_audit(actor,what,detail) values($1,$2,$3)`, [actorCtx.getStore()?.actor || "unknown", what, JSON.stringify({ orgId, ...detail })])
}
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
  beforeAcceptInvitation: async ({ invitation, organization }: { invitation: { role: string; inviterId: string }; organization: { id: string } }) => {
    await lockPlatform({ organization })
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
/** Verify a machine access token for one of our own /v1 audiences. Returns its client id, or null. */
export async function verifyMachineToken(token: string, audience: string, scope: string) {
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(await jwks()), { issuer, audience, algorithms: ["ES256"], typ: "at+jwt" })
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    const scopes = String(payload.scope ?? "").split(" ")
    if (unsupportedCritical(payload) || aud.length !== 1 || aud[0] !== audience) return null // R1.7: exactly this audience (m6)
    if (!scopes.includes(scope) || "orgs" in payload || "sid" in payload || !payload.azp || payload.sub !== payload.azp) return null
    const c = await one<{ disabled: boolean | null }>(`select disabled from "oauthClient" where "clientId" = $1`, [payload.azp])
    if (!c || c.disabled) return null
    return String(payload.azp)
  } catch {
    return null
  }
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
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(await jwks()), { issuer, algorithms: ["ES256"], typ: "at+jwt", clockTolerance: 30 })
    const auds = (Array.isArray(payload.aud) ? payload.aud : [payload.aud]).filter((a): a is string => typeof a === "string" && a !== USERINFO)
    if (payload.nv !== "1" || !Array.isArray(payload.orgs) || auds.length !== 1 || !payload.sub || !payload.azp || unsupportedCritical(payload)) return null
    return { payload: payload as typeof payload & { sub: string; azp: string; sid?: string }, audience: auds[0]! }
  } catch {
    return null
  }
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

// ---- authenticator enrolment and the password account -------------------------------------------------------------
// A session alone must not establish the factor that authorizes critical actions. An account with a password gives it
// to the provider (shouldRequirePassword); one without needs the code that POST /v1/step-up/email-code { purpose:
// "enroll" } mailed to this address and bound to this session. /two-factor/enable checks that code. /two-factor/verify-totp
// checks the typed authenticator code itself and then spends the mailed code, both before the provider writes the factor
// (hooks.before). Whatever fails after that (a provider error, the session rotation) leaves the code spent and the user
// asks for a new one. Never the reverse: a verified factor with a live code.
const ENROL_CODE = "x-auth-enroll-code"
/** The two provider routes a signed-in account enrols an authenticator with. main.ts resolves their session read-only. */
export const ENROLMENT_ROUTES = new Set(["/two-factor/enable", "/two-factor/verify-totp"])
const ENROL_REFUSAL = {
  required: "Send a code to your email, then enter it here.",
  failed: "That emailed code isn’t right. Check it and try again.",
  locked: "Too many wrong tries. Send a new code.",
} as const
const enrolRefusal = (why: keyof typeof ENROL_REFUSAL) => new APIError("FORBIDDEN", { code: `enroll_code_${why}`, message: ENROL_REFUSAL[why] })
const alreadySetUp = () => new APIError("FORBIDDEN", { code: "totp_already_set_up", message: "This authenticator is already set up." })
const invalidCode = () => new APIError("UNAUTHORIZED", { code: "INVALID_CODE", message: "Invalid code" })
/** The account's wrong-code budget while a factor is pending: it waits, the setup itself stays. */
const enrolLimit = () => new APIError("TOO_MANY_REQUESTS", { code: "enroll_totp_limit", message: "Too many wrong authenticator codes. Wait a few minutes, then try again." })
/** One read-write transaction on a checked-out connection; the caller's locks are held until `f` returns. */
const writeTransaction = async <A>(f: (c: Reader) => Promise<A>): Promise<A> => {
  const c = await pool.connect()
  try { await c.query("begin"); const r = await f(c); await c.query("commit"); return r }
  catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
}
async function factorGuard(c: Ctx) {
  // No live session: sign-in MFA with the provider's two-factor cookie, which this does not touch.
  const live = await liveSession(await c.getSignedCookie(c.context.authCookies.sessionToken.name, c.context.secret), (t) => c.context.internalAdapter.findSession(t))
  if (!live) return
  const identifier = `noov:step-up-enroll:${live.userId}:${live.id}`
  if (c.path === "/two-factor/enable") {
    // An account with a password gives that to the provider instead.
    if (await hasPassword(live.userId)) return
    const code = c.headers?.get(ENROL_CODE)
    const row = await one<{ id: string }>(`select id from verification where identifier=$1 and "expiresAt">clock_timestamp()`, [identifier])
    if (!row || typeof code !== "string" || !/^\d{6}$/.test(code)) throw enrolRefusal("required")
    // The row is locked for the verdict and the counted try (r2 C1): two codes sent at once are two wrong tries.
    const verdict = await writeTransaction(async (tx) => {
      await tx.query(`select id from verification where id=$1 for update`, [row.id])
      return mailedCode(tx, c.context.secret, row.id, code)
    })
    if (verdict !== "ok") throw enrolRefusal(verdict === "gone" ? "required" : verdict === "locked" ? "locked" : "failed")
    return
  }
  // With a live session this route only confirms a pending enrolment. An enrolled user's code is checked by step-up
  // against its one exact factor (engine.ts), not here, where it sits outside that attempt budget.
  if (await one(`select 1 from "twoFactor" where "userId"=$1 and verified is true`, [live.userId])) throw alreadySetUp()
  const code: unknown = c.body?.code
  if (typeof code !== "string") return // anything else is the provider's own body validation's to refuse
  const withPassword = await hasPassword(live.userId)
  const mailed = c.headers?.get(ENROL_CODE)
  if (!withPassword && (typeof mailed !== "string" || !/^\d{6}$/.test(mailed))) throw enrolRefusal("required")
  // Returns, never throws, wherever a counted try must survive the refusal.
  const refusal = await writeTransaction(async (tx): Promise<APIError | null> => {
    // This account's one pending factor, locked until the verdict; the provider then marks that same row verified.
    const pending = (await tx.query<{ secret: string }>(`select secret from "twoFactor" where "userId"=$1 and verified is false for update`, [live.userId])).rows
    if (pending.length !== 1) return null // a state the provider's own routes cannot produce: its answer stands
    // The provider counts attempts only for the sign-in challenge. While a factor is pending, a live session gets an
    // account-scoped wrong-code budget instead; its IP/path throttle alone is not one (r2 #5).
    if (!await tick(tx, `noov:step-up-enroll-totp:${live.userId}`, 5, "5 minutes")) return enrolLimit()
    if (!await totpVerified(c.context.secretConfig, pending[0]!.secret, code)) return invalidCode()
    if (withPassword) return null // the password is what that account gives; the provider's own check and write follow
    // Without a password the mailed code is the proof. Spent here, exactly this live issuance, once.
    const [row] = (await tx.query<{ id: string }>(`select id from verification where identifier=$1 for update`, [identifier])).rows
    return row && (await tx.query(`delete from verification where id=$1 and identifier=$2 and "expiresAt">clock_timestamp() returning id`, [row.id, identifier])).rowCount === 1
      ? null : enrolRefusal("required")
  })
  if (refusal) throw refusal
}
/** /unlink-account: the password is what an account gives to enrol its authenticator, so a session alone cannot remove
 *  it. Other linked accounts unlink as before. */
async function keepCredential(c: Ctx) {
  const uid = actorCtx.getStore()?.userId // the session the bridge already validated, read-only
  if (uid && typeof c.body?.accountId === "string" && await one(`select 1 from account where id=$1 and "userId"=$2 and "providerId"='credential'`, [c.body.accountId, uid])) {
    throw new APIError("FORBIDDEN", { code: "credential_unlink_refused", message: "The password sign-in of this account cannot be removed." })
  }
}

// ---- the one hooks.before -----------------------------------------------------------------------------------------
// Better Auth's /organization/leave deletes the membership without calling afterRemoveMember; record it here.
// OIDC-PARITY §6 oauth.consent.denied: a deny writes nothing, so it is one standalone attempt row. Recorded only when the
// provider's endpoint returned normally for an accept:false body: after its signature check, body checks and session
// middleware every refusal throws, so its denial branch is the only normal return (authorize-*.mjs consentEndpoint).
// r1 B1: the returned callback URL is never read; its query text is RP-owned and can carry its own `error`. The actor is
// the session the bridge already validated (actorCtx, read-only lookup), never a second getSession.
export const afterHook = createAuthMiddleware(async (ctx) => {
  const returned = ctx.context.returned
  const uid = actorCtx.getStore()?.userId
  if (ctx.path === "/oauth2/consent" && ctx.body?.accept === false && uid && returned !== undefined && !(returned instanceof Error)) {
    await pool.query(`insert into audit_event (tbl, op, actor, operation, row_id) values ('oauth', 'denied.consent', $1, 'oauth.consent.denied', $2)`,
      [`user:${uid}`, new URLSearchParams(String(ctx.body.oauth_query)).get("client_id")])
    return
  }
  const member = ctx.context.returned as { organizationId?: string; userId?: string; role?: string } | undefined
  if (ctx.path !== "/organization/leave" || !member?.organizationId || member instanceof Error) return
  const email = (await pool.query<{ email: string }>(`select email from "user" where id=$1`, [member.userId])).rows[0]?.email
  await orgAudit("member.remove", member.organizationId, { userId: member.userId, email, role: member.role, via: "leave" })
})

export const beforeHook = createAuthMiddleware(async (ctx) => {
  const c = ctx as unknown as Ctx
  // R1: a signed oauth_query minted before this release can still carry dpop_jkt; consent would store it before the
  // authorize re-entry refuses. Refuse it on every resume path (consent, continue, sign-in) before any provider write.
  // r2 N1: only state that passes the provider's own verifier is refused and logged; anything else falls through to
  // the provider's invalid_signature (no audit row for unverified input). r2 N2: the actor is the session the bridge
  // already validated (actorCtx, read-only lookup), never a second getSession that could renew it.
  const resumed = typeof c.body?.oauth_query === "string" ? new URLSearchParams(c.body.oauth_query) : null
  if (resumed?.has("dpop_jkt") && await verifyOAuthQueryParams(c.body.oauth_query, ctx.context.secret)) {
    const uid = actorCtx.getStore()?.userId
    throw await denyDpop(resumed.get("client_id"), uid ? { user: { id: uid } } : null)
  }
  if (ctx.path === "/oauth2/consent") {
    // r1 B2: no rolling refresh inside a consent decision. A refreshed session cookie makes the provider's generic
    // post-login after-hook re-enter authorize with this offer (authorize-*.mjs hooks.after), which can replace a Deny
    // with a code. Better Auth request state, so it covers only this dispatch; other routes keep rolling sessions.
    await setShouldSkipSessionRefresh(true)
    // r1 M3: the decision applies to the account the page showed (consent-context `binding`). A session switched in
    // another tab is refused before any provider write, with no audit row; the page reloads its facts.
    // r2 M1: enforced only when the header is sent, so native callers that never saw the page keep the provider's
    // body contract (the header is a stale-page check, not an authorization; session + signature still apply).
    const uid = actorCtx.getStore()?.userId
    const shown = c.headers?.get("x-noov-consent-user")
    if (uid && shown != null && shown !== uid)
      throw new APIError("CONFLICT", { error: "account_changed", error_description: "The signed-in account changed. Reload the consent page." })
  }
  if (ctx.path === "/oauth2/authorize") return authorizeGuard(c)
  if (ctx.path === "/oauth2/token") return tokenGuard(c)
  // Codes are only for sign-in; the other code types' routes are disabled, so never mail one.
  if (ctx.path === "/email-otp/send-verification-otp" && c.body?.type !== "sign-in") throw new APIError("BAD_REQUEST", { message: "Invalid OTP type" })
  // The password is what an account gives to enrol its authenticator, so a session alone cannot remove it.
  if (ctx.path === "/unlink-account") await keepCredential(c)
  // Native enrolment: the provider's own session lookup inside the route renews nothing either (r2 #5).
  if (ENROLMENT_ROUTES.has(ctx.path ?? "")) {
    await setShouldSkipSessionRefresh(true)
    await factorGuard(c)
  }
  if (ctx.path?.startsWith("/organization/")) {
    await roleNameGuard(c)
    return roleGuard(ctx as never)
  }
})
