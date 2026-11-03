// Server-side gates that Better Auth 1.7.15 does not provide, wired only through hooks/options (no fork).
//   §11.2  app-access guard before any code exists, before code exchange, before every refresh
//   §7.1/§7.3 refresh refused after ban, after the session ended, and when authTime is older than 90 days
//   §3.6 / CONSOLE §0  reserved platform_* roles only in the platform org, only by staff managers
//   §8.0.3 two concurrently valid client secrets (storeClientSecret.verify)
import { createHash, timingSafeEqual } from "node:crypto"
import { createLocalJWKSet, jwtVerify } from "jose"
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api"
import { pool, actorCtx } from "./db.ts"
import { orgAccess, roleGuard, platformOrgId, PLATFORM_ROLES } from "./acl.ts"
import { issuer, jwks, origin } from "./keys.ts"

const sha = (v: string) => createHash("sha256").update(v).digest("base64url") // = provider defaultHasher (utils:451)
const one = async <T>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows[0] as T | undefined
/** DB json/text-array columns (trusted shape). */
const col = (v: unknown): string[] => (v == null ? [] : Array.isArray(v) ? v.map(String) : typeof v === "string" ? (v.startsWith("[") ? JSON.parse(v) : [v]) : [])
/** Request input: string or repeated param; never JSON-parsed (m2). */
const input = (v: unknown): string[] => (v == null || v === "" ? [] : Array.isArray(v) ? v.map(String) : [String(v)])
/** User flows may never target the two machine audiences (M1, §5). */
const MACHINE_AUDIENCES = [`${origin}/v1/apps`, `${origin}/v1/decisions`]
const MAX_AUTH_AGE_MS = 90 * 24 * 3600 * 1000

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

// The parts of Better Auth's endpoint context these guards read (its full generic type is not worth spelling out).
type Ctx = {
  path?: string; body?: any; query?: any; method?: string; headers?: Headers; request?: Request
  authorizeSettings?: unknown; json: (b: unknown) => unknown; redirect: (url: string) => Error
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
  if (!session || !q?.client_id) return // not signed in: the provider sends the user to sign-in, no code yet
  const client = await one<{ redirectUris: unknown; disabled: boolean | null }>(
    `select "redirectUris", disabled from "oauthClient" where "clientId" = $1`, [q.client_id])
  if (!client || client.disabled) throw badRequest("invalid client")
  const redirect = String(q.redirect_uri ?? "")
  if (!col(client.redirectUris).includes(redirect)) throw badRequest("invalid redirect_uri")
  const resources = input(q.resource)
  // §6.2: resource is required; user flows never target a machine audience (M1).
  if (!resources.length) throw invalidTarget("resource is required")
  if (resources.some((r) => MACHINE_AUDIENCES.includes(r))) throw invalidTarget("machine audience")
  for (const r of resources) {
    if (!(await one(`select 1 from "oauthClientResource" where "clientId" = $1 and "resourceId" = $2`, [q.client_id, r]))) throw badRequest("invalid resource")
  }
  if (await hasAppAccess(session.user.id, resources)) return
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
 *  P2 "hash parity" proves a fresh code and refresh token are found, so a miss can only be an unknown/replayed token. */
async function tokenGuard(ctx: Ctx) {
  const b = (ctx.body ?? {}) as Record<string, unknown>
  const requested = input(b.resource)
  const target = (stored: string[]) => {
    const t = requested.length ? requested : stored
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
    const val = JSON.parse(v.value) as { userId: string; resource?: unknown; query: { client_id: string; resource?: unknown } }
    const aud = target(col(val.resource).length ? col(val.resource) : input(val.query.resource))
    if (aud.some((r) => MACHINE_AUDIENCES.includes(r))) throw invalidTarget("machine audience")
    if (!(await hasAppAccess(val.userId, aud))) throw invalidGrant("no_app_access")
  }
  if (b.grant_type === "refresh_token") {
    const rt = await one<{ userId: string; clientId: string; sessionId: string | null; authTime: Date | null; resources: unknown }>(
      `select "userId", "clientId", "sessionId", "authTime", resources from "oauthRefreshToken" where token = $1`, [sha(String(b.refresh_token ?? ""))])
    if (!rt) return // unknown: the provider refuses it
    const user = await one<{ banned: boolean | null; banExpires: Date | null }>(`select banned, "banExpires" from "user" where id = $1`, [rt.userId])
    if (!user || (user.banned && (!user.banExpires || user.banExpires > new Date()))) throw invalidGrant("user_banned")
    // The provider nulls sessionId when the session row is deleted (oauthRefreshToken.sessionId onDelete "set null").
    const s = rt.sessionId ? await one<{ expiresAt: Date }>(`select "expiresAt" from session where id = $1`, [rt.sessionId]) : undefined
    if (!s || s.expiresAt <= new Date()) throw invalidGrant("session_ended")
    if (!rt.authTime || Date.now() - new Date(rt.authTime).getTime() > MAX_AUTH_AGE_MS) throw invalidGrant("max_auth_age")
    const aud = target(col(rt.resources))
    if (aud.some((r) => MACHINE_AUDIENCES.includes(r))) throw invalidTarget("machine audience")
    if (!(await hasAppAccess(rt.userId, aud))) throw invalidGrant("no_app_access")
  }
}

// ---- §3.6 reserved platform_* roles, platform org pinned by id (M7) -----------------------------------------------
const ROLE_NAME = /^[a-z][a-z0-9_-]{0,63}$/
const roleList = (r: unknown) => (Array.isArray(r) ? r : [r]).flatMap((x) => String(x ?? "").split(",")).map((s) => s.trim()).filter(Boolean)
const reserved = (roles: string[]) => roles.some((r) => r.toLowerCase().startsWith("platform_"))
const forbidden = (message: string) => new APIError("FORBIDDEN", { message })

const isPlatformOrg = async (orgId: string | undefined | null) => !!orgId && orgId === (await platformOrgId())

/** May this actor assign/invite platform_* roles? CLI/system actions: yes. People: a platform role holding
 *  auth:platform.staff:manage (CONSOLE §0, code-defined; tenant roles never count). */
async function canManageStaff(userId: string | undefined) {
  if (actorCtx.getStore()?.system) return true
  const pid = await platformOrgId()
  if (!userId || !pid) return false
  const m = await one<{ role: string }>(`select role from member where "organizationId" = $1 and "userId" = $2`, [pid, userId])
  return !!m && roleList(m.role).some((r) => PLATFORM_ROLES[r]?.includes("auth:platform.staff:manage"))
}

/** Shared write boundary for every role a member/invitation can receive. */
export async function assertAssignable(orgId: string | undefined, roles: string[], actorUserId: string | undefined) {
  if (!reserved(roles)) return
  if (!(await isPlatformOrg(orgId))) throw forbidden("reserved_role: platform_* roles exist only in the platform org")
  if (!(await canManageStaff(actorUserId))) throw forbidden("reserved_role: requires auth:platform.staff:manage")
}

/** The org a native /organization/* call acts on. */
async function targetOrg(body: Record<string, any>, activeOrg: string | null | undefined) {
  if (body.organizationId) return String(body.organizationId)
  if (body.invitationId) return (await one<{ o: string }>(`select "organizationId" o from invitation where id = $1`, [body.invitationId]))?.o
  return activeOrg ?? undefined
}
/** Native org POSTs a session actor may still make on the platform org (B1): everything else goes through the CLI/
 *  /v1/admin adapter, so tenant owner/admin of the platform org can neither rename/delete it nor edit its roles/members. */
const PLATFORM_ORG_SESSION_OK = new Set(["/organization/set-active", "/organization/has-permission", "/organization/check-slug"])

async function roleNameGuard(ctx: Ctx) {
  const body = (ctx.body ?? {}) as Record<string, any>
  const session = await getSessionFromCtx(ctx as never).catch(() => null)
  const orgId = await targetOrg(body, session?.session.activeOrganizationId)
  if (ctx.method !== "GET" && !PLATFORM_ORG_SESSION_OK.has(ctx.path ?? "") && !actorCtx.getStore()?.system && (await isPlatformOrg(orgId))) {
    throw forbidden("platform_org: managed through the platform admin path only")
  }
  if (["/organization/create-role", "/organization/update-role", "/organization/delete-role"].includes(ctx.path ?? "")) {
    // Platform roles are code constants (CONSOLE §0), never organizationRole rows, in ANY org.
    const names = [body.role, body.roleName, body.data?.roleName].filter((n) => n !== undefined).map(String)
    for (const n of names) if (!ROLE_NAME.test(n)) throw new APIError("BAD_REQUEST", { message: "role name outside grammar ^[a-z][a-z0-9_-]{0,63}$" })
    if (reserved(names)) throw forbidden("reserved_role: platform_* roles are defined in code")
  }
  if (ctx.path === "/organization/update-member-role" || ctx.path === "/organization/invite-member") {
    await assertAssignable(orgId, roleList(body.role), session?.user.id)
  }
}

/** organizationHooks for the paths that have no HTTP route (addMember is server-only) or whose role comes from storage. */
export const organizationHooks = {
  beforeAddMember: async ({ member, organization }: { member: { role: string }; organization: { id: string } }) => {
    const s = actorCtx.getStore()
    await assertAssignable(organization.id, roleList(member.role), s?.userId)
  },
  beforeAcceptInvitation: async ({ invitation, organization }: { invitation: { role: string; inviterId: string }; organization: { id: string } }) => {
    await assertAssignable(organization.id, roleList(invitation.role), invitation.inviterId)
  },
}

// ---- machine tokens (§5, §8.1) ---------------------------------------------------------------------------------------
/** Verify a machine access token for one of our own /v1 audiences. Returns its client id, or null. */
export async function verifyMachineToken(token: string, audience: string, scope: string) {
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(await jwks()), { issuer, audience, algorithms: ["ES256"], typ: "at+jwt" })
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    const scopes = String(payload.scope ?? "").split(" ")
    if (aud.length !== 1 || aud[0] !== audience) return null // R1.7: exactly this audience (m6)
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

// ---- the one hooks.before -----------------------------------------------------------------------------------------
export const beforeHook = createAuthMiddleware(async (ctx) => {
  const c = ctx as unknown as Ctx
  if (ctx.path === "/oauth2/authorize") return authorizeGuard(c)
  if (ctx.path === "/oauth2/token") return tokenGuard(c)
  if (ctx.path?.startsWith("/organization/")) {
    await roleNameGuard(c)
    return roleGuard(ctx as never)
  }
})
