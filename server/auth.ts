import { betterAuth } from "better-auth"
import { APIError, createAuthEndpoint, getOAuthState } from "better-auth/api"
import { google } from "@better-auth/core/social-providers"
import { verifyProviderIdToken } from "@better-auth/core/oauth2"
import type { AuthContext } from "@better-auth/core"
import { getCurrentDBAdapterAsyncLocalStorage, tryGetCurrentAuthEndpointContext } from "@better-auth/core/context"
import { z } from "zod"
import { admin, emailOTP, genericOAuth, jwt, openAPI, organization } from "better-auth/plugins"
import { oauthProvider } from "@better-auth/oauth-provider"
import { passkey } from "@better-auth/passkey"
import { sso } from "@better-auth/sso"
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2"
import { domainToASCII, domainToUnicode } from "node:url"
import { activeUser, actorCtx, database, pool, txReader } from "./db.ts"
import { writeAudit } from "./audit-write.ts"
import { ac, roles, orgAccess, providerCapability, roleTokens, PLATFORM_ROLES } from "./acl.ts"
import { ID_TOKEN_ALG, issuer, origin, sign as signWithKeyTable } from "./keys.ts"
import { MCP_RESOURCE } from "./mcp-resource.ts"
import { afterHook, beforeHook, codeIssuance, endAgentsWithSessions, endSpent, hashSecret, MCP_CONNECTION, mcpCode, oneSignIn, organizationHooks, outlives, sessionAuthMethod, verifySecret } from "./guards.ts"
import { authenticator } from "./enrollment.ts"
import { passkeyMayBeSaved, signInLock } from "./signin-lock.ts"
import { microsoftSignIn } from "./microsoft.ts"
import { codeEmail, magicLinkEmail } from "./code-email.ts"
import { emailMagicLinks } from "./magic-link.ts"
import { parseCookies } from "better-call"
import { locate } from "./geo.ts"

const env = process.env
const list = (v?: string) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [])
/** The browser's device label cookie: a UUID only, anything else is null. A label, never a trust input. On HTTPS it is
 *  `__Host-` like our other cookies, so no sibling subdomain can set it for this host. */
const UUID36 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const deviceCookie = (ctx: { headers?: Headers; request?: Request; context?: { baseURL?: string } } | null | undefined): string | null => {
  const header = ctx?.headers?.get?.("cookie") ?? ctx?.request?.headers?.get?.("cookie") ?? ""
  const value = parseCookies(header).get(`${ctx?.context?.baseURL?.startsWith("https:") ? "__Host-" : ""}noov_device_id`)
  return value && UUID36.test(value) ? value : null
}
/** App audiences + the two machine audiences (§8.1, §7.4). */
export const configuredResources = [...list(env.RESOURCES), `${origin}/v1/apps`, `${origin}/v1/decisions`, ...(MCP_RESOURCE ? [MCP_RESOURCE] : [])]
/** oauthResource is a privileged (audited) table. The provider seeds it from plugin init, outside any actor, which the
 *  trigger refuses; so migration seeds it attributed and the provider's insertOnly seed finds the rows and writes nothing.
 *  Under the ACL lock, like every writer of an app's MCP address: the two may never be the same (noov_resource_uri). */
export async function seedResources() {
  for (const id of configuredResources) await pool.query(
    `insert into "oauthResource" (id, identifier, name, "dpopBoundAccessTokensRequired", disabled, "policyVersion", "createdAt", "updatedAt")
     select gen_random_uuid()::text, $1::text, $1::text, false, false, 1, now(), now() from (select 1 from acl_revision where one for update) locked on conflict (identifier) do nothing`, [id])
}

export const accessTokenTtl = Number(env.ACCESS_TOKEN_TTL ?? 300)
export const refreshTokenTtl = Number(env.REFRESH_TOKEN_TTL ?? 30 * 24 * 3600)
// The database rule noov_sso_link_verifies (engine-store.ts) names both ids: a new one needs both places.
export const ssoProvider = env.ZITADEL_ISSUER ? "zitadel" : "authentik"
export const ssoEnabled = !!(env.ZITADEL_ISSUER || env.AUTHENTIK_ISSUER)
/** OIDC claims_supported. The provider also bounds signed `claims.userinfo` names by it; the consent page maps them. */
export const supportedClaims = ["sub", "email", "email_verified", "name", "picture", "sid", "auth_time"]
const ssoIssuer = env.ZITADEL_ISSUER || env.AUTHENTIK_ISSUER
const ssoClientId = env.ZITADEL_ISSUER ? env.ZITADEL_CLIENT_ID : env.AUTHENTIK_CLIENT_ID
const ssoClientSecret = env.ZITADEL_ISSUER ? env.ZITADEL_CLIENT_SECRET : env.AUTHENTIK_CLIENT_SECRET
if (ssoEnabled && (!ssoClientId || !ssoClientSecret)) throw new Error("Federated login requires its provider client ID and secret")

// §4.3 / §4.3a access-token claims. Machine tokens (no user) get only `nv`. Org entries are for the token's application
// audience; the §4.5 size budget is enforced in the signer (keys.ts), which sees the final compact JWT.
const claims = async ({ user, resources }: { user?: { id: string; email: string; name: string; emailVerified?: boolean } | null; resources?: string[] }) =>
  // The MCP endpoint reads permissions from the database on each call: its token names its connection, and grants nothing by itself.
  user && MCP_RESOURCE && resources?.includes(MCP_RESOURCE) ? { nv: "1", orgs: [], [MCP_CONNECTION]: connectionOf() }
  : user ? { nv: "1", email: user.email, email_verified: !!user.emailVerified, name: user.name, orgs: await orgAccess(user.id, resources ?? []) } : { nv: "1" }

/** CONTRACT §7.2: which refresh token this request showed, for its renewal and for a delete that may follow in the same request. */
const shown = new WeakMap<object, Record<string, unknown>>()
const connectionOf = () => { const ctx = tryGetCurrentAuthEndpointContext(); return ctx && mcpCode(ctx.body as Record<string, unknown> | undefined, shown.get(ctx)) }

/** M3: server-only endpoint (no HTTP route, better-call router.mjs:22) so session deletion runs inside an endpoint
 *  context and the oauth-provider's session.delete hooks fire (token revocation + back-channel logout, OP:7144-7170). */
const sessionPlugin = {
  id: "noov-session",
  endpoints: {
    // Read-only: Better Auth's /get-session can renew a due session and delete an expired one, even with disableRefresh.
    // Setup landing and every step-up path (engine.ts) resolve the session through this instead.
    noovLiveSession: createAuthEndpoint("/noov/live-session", {
      method: "GET", requireHeaders: true, metadata: { SERVER_ONLY: true },
    }, async (ctx) => {
      const name = ctx.context.authCookies.sessionToken.name
      const token = await ctx.getSignedCookie(name, ctx.context.secret)
      const found = token ? await ctx.context.internalAdapter.findSession(token) : null
      const active = found && found.session.expiresAt.getTime() > Date.now() ? found : null
      // `carried` distinguishes an expired/stale signed-in cookie from a pre-session MFA challenge.
      return ctx.json({ active, carried: !!ctx.getCookie(name) })
    }),
    noovEndSession: createAuthEndpoint("/noov/end-session", {
      method: "POST", body: z.object({ token: z.string().min(1) }), metadata: { SERVER_ONLY: true },
    }, async (ctx) => {
      await ctx.context.internalAdapter.deleteSession(ctx.body.token)
      return ctx.json({ ok: true })
    }),
  },
} as const

/** Sign-in codes by email (SIGNIN-V2): on only when a sender is configured. Invite-only: unknown addresses get no email. */
export const emailFrom = env.AUTH_EMAIL_FROM
/** Domain policy: ASCII-only. Internationalized names are welcome in their punycode A-label (xn--) form, and an
 *  xn-- label is accepted only when it is its own canonical ASCII form. Sign-in matching converts the typed domain
 *  with the same IDNA rules; case folding stays because DNS ignores case. */
const ASCII_SHAPE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
function normalizeDomain(raw: string): string | null {
  if (/[^\x00-\x7f]/.test(raw)) return null // any non-ASCII input is rejected: use the punycode (xn--) form
  const domain = raw.trim().toLowerCase()
  if (!domain) return null
  if (!ASCII_SHAPE.test(domain) || domain.includes("..") || domain.endsWith(".")) return null
  const labels = domain.split(".")
  if (labels.length < 2 || labels.some((label) => !LABEL.test(label))) return null
  // A last label URL would read as an IPv4 number (all digits, or 0x + hex) is IP-shaped, never a mail domain: sign-in
  // could never match it, so it is refused here rather than saved.
  if (/^(?:[0-9]+|0x[0-9a-f]*)$/.test(labels.at(-1)!)) return null
  if (labels.some((label) => label.startsWith("xn--") && !validALabel(label))) return null
  return domain
}
/** An xn-- label must decode to non-ASCII text that encodes back to exactly itself. Checked by explicit round trip:
 *  `domainToASCII` alone passes malformed punycode through unchanged on Node 24 (it returned "" on Node 22).
 *  ponytail: the contract is WHATWG URL-host (UTS #46) acceptance on the pinned Node 24 line, not strict IDNA2008
 *  (contextual/bidi rules differ, and across Node majors); this only gates which addresses see the SSO button. Use a
 *  pinned strict IDNA library if a domain list must ever authorize anything. */
function validALabel(label: string): boolean {
  const unicode = domainToUnicode(label)
  return unicode !== label && /[^\x00-\x7f]/.test(unicode) && domainToASCII(unicode) === label
}
/** Normalize operator input: ASCII check before any folding, then trim, lowercase, drop duplicates, sort, cap the list. Null means invalid. */
export function normalizeSsoDomains(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 100) return null
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== "string") return null
    const domain = normalizeDomain(item)
    if (!domain) return null
    if (!out.includes(domain)) out.push(domain)
  }
  return out.sort()
}
/** Email domains that get the Noovoleum SSO button. Empty = always shown when SSO is configured. Normalized once at
 *  load so the environment list and a PATCHed list share one canonical form; an invalid list refuses to boot,
 *  failing closed like any other bad environment configuration. */
export const ssoDomains = (() => {
  // Non-ASCII is refused on the raw variable, before list() trims: a U+00A0-only token must not boot as "no list".
  const raw = env.SSO_EMAIL_DOMAINS ?? ""
  const normalized = /[^\x00-\x7f]/.test(raw) ? null : normalizeSsoDomains(list(raw))
  if (!normalized) throw new Error("SSO_EMAIL_DOMAINS must be a comma list of ASCII domain names; use the punycode (xn--) form for internationalized names")
  return normalized
})()
let ses: SESv2Client | undefined
/** One-time codes by email: `sign-in` and the step-up `confirmation` code (engine.ts). True when SES took the message. */
export const sendCode = (email: string, otp: string, kind: "sign-in" | "confirmation" = "sign-in") =>
  sendMail(email, () => codeEmail(otp, kind))

export async function sendMail(email: string, render: () => ReturnType<typeof codeEmail>) {
  try {
    ses ??= new SESv2Client({ maxAttempts: 2 })
    await ses.send(new SendEmailCommand({
      FromEmailAddress: emailFrom,
      Destination: { ToAddresses: [email] },
      Content: { Simple: render() },
    }), { abortSignal: AbortSignal.timeout(5000) })
    return true
  } catch (e) {
    // SDK errors can carry addresses or credentials; log only the error type.
    console.error(`Auth email failed (${e instanceof Error ? e.name : "unknown"})`)
    return false
  }
}
/** So the audit log can answer how many codes are mailed, and for what; never the code or the address. */
const signInCodeSent = async (email: string, sending: Promise<boolean>) => {
  const sent = await sending
  if (sent) await pool.query<{ id: string }>(`select id from "user" where lower(email)=lower($1)`, [email])
    .then(({ rows: [u] }) => u && writeAudit(pool, `user:${u.id}`, "code.sent", { userId: u.id, purpose: "sign-in" }))
    .catch((e) => console.error(`Sign-in code audit failed (${e instanceof Error ? e.name : "unknown"})`))
  return sent
}
/** The link email also carries a stock sign-in code, so a different device or browser can still finish. */
const sendSignInLink = async (email: string, link: string): Promise<boolean> => {
  const otp = await auth.api.createVerificationOTP({ body: { email, type: "sign-in" } }).catch(() => undefined)
  return otp ? signInCodeSent(email, sendMail(email, () => magicLinkEmail(link, otp))) : false
}
const emailCodes = emailFrom
  ? [emailOTP({
      disableSignUp: true, storeOTP: "hashed", expiresIn: 300, allowedAttempts: 3,
      // Not awaited: a known address must not answer slower than an unknown one.
      // ponytail: fire-and-forget, a pod stopping mid-send drops that email; the user presses Resend.
      sendVerificationOTP: async ({ email, otp }) => { void signInCodeSent(email, sendCode(email, otp)) },
    })]
  : []

// Social sign-in can link an existing verified account, but never creates one.
const microsoft = microsoftSignIn(env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET, env.MICROSOFT_TENANT_ID)
const googleOptions = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
  ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, disableSignUp: true, prompt: "select_account" as const }
  : undefined
const stockGoogle = googleOptions && google(googleOptions)
const socialProviders = {
  ...(googleOptions && stockGoogle && { google: {
    ...googleOptions,
    // Like Microsoft, verify the ID token before the stock mapper reads its claims.
    async getUserInfo(tokens: Parameters<typeof stockGoogle.getUserInfo>[0]) {
      return tokens.idToken && await verifyProviderIdToken(stockGoogle, tokens.idToken, tokens.expectedIdTokenNonce)
        ? stockGoogle.getUserInfo(tokens) : null
    },
  } }),
  ...(microsoft && { microsoft }),
}
export const socialSignIn = Object.keys(socialProviders)

// Passkeys work on the canonical Auth host only (WebAuthn binds to one RP ID); service aliases fall back to email.
const canonical = new URL(env.BETTER_AUTH_URL ?? "http://localhost")
/** The same relying party for the passkey confirmation of a critical action (engine.ts). */
export const passkeyRp = { id: canonical.hostname, origin: canonical.origin }
// signInLock overrides the plugin's delete endpoint and /unlink-account: one transaction, per-user lock, check then delete.
const passkeys = signInLock(passkey({
  rpID: passkeyRp.id, rpName: "Noovoleum", origin: passkeyRp.origin,
  authenticatorSelection: { residentKey: "required", userVerification: "required" },
  registration: { afterVerification: passkeyMayBeSaved },
}))

const m2mTtl = Number(env.M2M_TOKEN_TTL ?? 300)
if (!Number.isInteger(m2mTtl) || m2mTtl < 60 || m2mTtl > 600) throw new Error("M2M_TOKEN_TTL must be an integer in [60, 600] seconds (§5)")

const federation = ssoEnabled
  ? [genericOAuth({ config: [{
      providerId: ssoProvider,
      clientId: ssoClientId!,
      clientSecret: ssoClientSecret!,
      discoveryUrl: `${ssoIssuer!.replace(/\/$/, "")}/.well-known/openid-configuration`,
      scopes: ["openid", "email", "profile"],
      pkce: true,
      requireEmailVerification: true,
      // overrideUserInfo stays off: a linked sign-in must not rewrite the account's own name or address, which
      // invitations and email sign-in depend on. A first login still creates the account with the IdP's values.
    }] })]
  : []

// Option B (§6.1a): the same Better Auth serves every allow-listed service host under /auth/*; the issuer stays pinned.
const allowedHosts = list(env.ALLOWED_HOSTS)
const baseURL = allowedHosts.length
  ? { allowedHosts, fallback: env.BETTER_AUTH_URL, protocol: (env.BASE_PROTOCOL ?? "https") as "https" | "http" }
  : env.BETTER_AUTH_URL

export const auth = betterAuth({
  baseURL,
  secret: env.BETTER_AUTH_SECRET,
  database,
  // Better Auth requires verified matching emails on both sides. Do not trust a provider by name.
  // allowUnlinkingAll: its last-account rule only counts accounts; server/signin-lock.ts counts passkeys and the email code in the delete's own transaction.
  account: { accountLinking: { requireLocalEmailVerified: true, allowUnlinkingAll: true } },
  user: { additionalFields: { deletedAt: { type: "date", required: false, input: false, fieldName: "deleted_at" } }, async validateUserInfo({ user, source }) {
    const sso = (source as { sso?: { providerId?: string } }).sso
    if (source.action === "create-user") {
      // A first login through the staff IdP creates the account only for an address the IdP asserts as verified. Better Auth
      // writes the user and the link row before it refuses an unverified address (oauth2/link-account.mjs:317-370), and the
      // database's link rule would then verify it. A refusal here writes nothing.
      if (source.oauth?.providerId === ssoProvider && user.emailVerified !== true) return { error: "email_not_verified" }
      // SSO §3: a connection starts no first login this phase — JIT stays off for everyone (owner default), so every
      // create-user a connection starts is refused here, whatever the request says (requestSignUp bypasses
      // disableImplicitSignUp in the OIDC callback and the SAML callback never reads it).
      if (sso?.providerId) return { error: "sso_sign_up_refused" }
      return
    }
    if (source.action !== "link-account") return
    // Explicit links already require authentication and Better Auth's same-email check. The hook writes nothing: a link to
    // the staff IdP verifies an address that is not verified here yet by a rule in the database, with the link row itself
    // (engine-store.ts, noov_sso_link_verifies).
    if ((await getOAuthState())?.link) return
    // SSO §3: implicit link is off for every connection this phase — a same-email unlinked match is refused and the
    // user links it from Account security. (source.oauth is unset on a connection sign-in; the plugin passes source.sso.)
    if (sso?.providerId) return { error: "account_not_linked" }
    const provider = source.oauth?.providerId
    if (!provider || !socialSignIn.includes(provider) || user.emailVerified !== true) return { error: "account_not_linked" }
    // Google is authoritative for Gmail and Workspace, not third-party addresses on consumer Google accounts.
    if (provider === "google") {
      const domain = user.email?.match(/^[^@]+@([^@]+)$/)?.[1]?.toLowerCase()
      const hosted = source.oauth?.profile?.hd
      if (!domain || (domain !== "gmail.com" && (typeof hosted !== "string" || domain !== hosted.toLowerCase()))) return { error: "account_not_linked" }
    }
  } },
  trustedOrigins: list(env.TRUSTED_ORIGINS),
  // CONSOLE §0/§5: native routes outside the allow-list are off (exact paths; BA does not glob, api/index.mjs:169).
  // Console/admin actions go through /v1 adapters or the CLI. /token = the jwt plugin's session->JWT endpoint.
  disabledPaths: [
    "/token", "/list-sessions",
    "/oauth2/client/rotate-secret", "/oauth2/client/rotate-keys", // M4: would collapse the two-secret pair
    "/oauth2/create-client", "/oauth2/update-client", "/oauth2/delete-client", "/oauth2/register",
    "/oauth2/update-consent", "/oauth2/delete-consent", // OIDC-PARITY C4/§7: no native consent mutators
    "/admin/oauth2/create-client", "/admin/oauth2/update-client",
    "/admin/set-user-password", "/admin/remove-user", "/admin/impersonate-user", "/admin/stop-impersonating",
    "/admin/ban-user", "/admin/unban-user", "/admin/update-user", "/admin/set-role",
    "/admin/revoke-user-session", "/admin/revoke-user-sessions", "/admin/create-user",
    "/admin/get-user", "/admin/list-users", "/admin/list-user-sessions",
    // An existing password and session must not reveal or replace an enrolled second factor.
    "/two-factor/get-totp-uri", "/two-factor/disable", "/two-factor/generate-backup-codes",
    "/organization/delete",
    "/organization/check-slug", // knows only slugs in use, not the ones kept for their earlier organization
    // Email codes are for sign-in only: no email verification, password reset or email change by code.
    "/email-otp/check-verification-otp", "/email-otp/verify-email", "/email-otp/request-password-reset",
    "/forget-password/email-otp", "/email-otp/reset-password", "/email-otp/request-email-change", "/email-otp/change-email",
    // SSO §5: only our /v1 endpoints write connections. providersLimit: 0 answers native registration; these are the
    // remaining exact-path management routes. The parameterized logout and SAML routes are refused in guards.ts.
    "/sso/register", "/sso/update-provider", "/sso/delete-provider", "/sso/request-domain-verification",
    "/sso/verify-domain", "/sso/providers", "/sso/get-provider",
  ],
  // Fail closed: no self sign-up. Accounts come from admins (cli) or Authentik.
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  socialProviders,
  // Browser session at noovoleum-auth: 7 days, extended once a day while used.
  // OIDC-PARITY §2.2: authMethod records how the session was made; input: false, so no route writes it from a body.
  // deviceId is the browser's label; city, region and country come from the session's own address (server/geo.ts).
  session: { expiresIn: 7 * 24 * 3600, updateAge: 24 * 3600,
    additionalFields: {
      authMethod: { type: "string", required: false, input: false },
      deviceId: { type: "string", required: false, input: false },
      city: { type: "string", required: false, input: false },
      region: { type: "string", required: false, input: false },
      country: { type: "string", required: false, input: false },
    } },
  databaseHooks: {
    session: { create: { before: async (session, ctx) => {
      // AUTH-13: the mapped refusal at the session-create choke point — a deleted subject never gets a session
      // row. This hook is what refuses email-otp, passkey, the two-factor verify and the already-linked OAuth
      // callback for a deleted subject; password is refused earlier by the guards hook, magic link by
      // magic-link.ts, and an SSO link race by the auth bridge's inactive-session refusal. (A banned subject is
      // refused earlier with BANNED_USER; the banned half here is defence in depth.) Outside a
      // transaction the read below and the insert are separate, so a deletion committing in between still reaches the
      // trigger as a 500 — the trigger (engine-store.ts) stays as the database's last line.
      if (!await activeUser(session.userId)) throw new APIError("UNAUTHORIZED", { message: "This account can no longer be used to sign in", code: "INACTIVE_SUBJECT" })
      return { data: { ...session, authMethod: await sessionAuthMethod(ctx, session.userId), deviceId: deviceCookie(ctx), ...locate(session.ipAddress) } }
    } } },
  },
  advanced: {
    ...(env.COOKIE_DOMAIN && { crossSubDomainCookies: { enabled: true, domain: env.COOKIE_DOMAIN } }),
    // Rate limits key on the client IP, and Devices shows it. Only the edge in front of this deployment may set the header
    // it names (cf-connecting-ip behind Cloudflare Tunnel); unset = Better Auth's x-forwarded-for default, which names
    // several addresses behind two proxies, and Better Auth then stores none.
    ...(env.CLIENT_IP_HEADER && { ipAddress: { ipAddressHeaders: [env.CLIENT_IP_HEADER.toLowerCase()] } }),
  },
  hooks: { before: beforeHook, after: afterHook },
  plugins: [
    // §4.2: our key table + our JWKS route (remoteUrl disables the built-in one) + our signer (not_before aware).
    // disableSettingJwtHeader (M2): no session JWT on /get-session; the only tokens are OAuth tokens and logout tokens.
    // OIDC-PARITY §2.1: keyPairConfig.alg = the ID-token mode (at_hash + discovery follow it); no keyPairConfigs extras.
    jwt({ disableSettingJwtHeader: true, jwks: { remoteUrl: `${issuer}/jwks`, keyPairConfig: { alg: ID_TOKEN_ALG } }, jwt: { issuer, sign: signWithKeyTable } }),
    admin(),
    // allowPasswordless: sign-in is passwordless now, so an account with no local password (SSO, linked, passkey) can
    // still enrol an authenticator for step-up. An account that has a password still gives it to enrol.
    authenticator,
    openAPI({ disableDefaultReference: true }),
    organization({
      allowUserToCreateOrganization: (u) => providerCapability(u.id,"auth:org:manage"), ac: ac as never, roles: roles as never, dynamicAccessControl: { enabled: true },
      // Let invitations and the CLI add up to 1,000 members. A number would also raise Better Auth’s default reads from 100.
      membershipLimit: async () => 1000,
      disableOrganizationDeletion: true, // soft delete via the platform path only (CONSOLE §3)
      organizationHooks: organizationHooks as never,
      // §3.2 / §4.4: tree + scope columns, written only by the platform path (input: false; guards also refuse them).
      schema: {
        organization: { additionalFields: {
          parentId: { type: "string", required: false, input: false, references: { model: "organization", field: "id" } },
          kind: { type: "string", required: false, input: false, defaultValue: "partner" },
          status: { type: "string", required: false, input: false, defaultValue: "active" },
          deletedAt: { type: "date", required: false, input: false, fieldName: "deleted_at" },
        } },
        organizationRole: { additionalFields: { appliesToDescendants: { type: "boolean", required: false, input: false, defaultValue: false } } },
      },
    }),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["openid", "profile", "email", "offline_access", "apps:register", "decisions", "directory:read", ...(MCP_RESOURCE ? ["mcp"] : [])],
      // App audiences + the two machine audiences (§8.1, §7.4).
      resources: configuredResources,
      accessTokenExpiresIn: accessTokenTtl,
      m2mAccessTokenExpiresIn: m2mTtl, // §5: machine tokens <= 600 s (M5a)
      refreshTokenExpiresIn: refreshTokenTtl,
      refreshTokenReuseInterval: 10, // multi-tab / multi-pod refresh races get the same response replayed
      // Only platform admins manage clients (also required before machine scopes can be granted).
      clientPrivileges: ({ user,action }) => !!user && providerCapability(user.id,["read","list"].includes(action)?"auth:app:read":"auth:app:manage"),
      resourcePrivileges: ({ user,action }) => !!user && providerCapability(user.id,["read","list"].includes(action)?"auth:app:read":"auth:app:manage"),
      // Two concurrently valid secrets for rotation (§8.0.3): the column holds "new [old]" hashes.
      storeClientSecret: { hash: hashSecret, verify: verifySecret },
      // §4.3.5: the ID token and userinfo use the provider's standard builders unchanged (no orgs, roles, permissions).
      customAccessTokenClaims: claims,
      advertisedMetadata: { claims_supported: supportedClaims },
    }),
    sessionPlugin,
    passkeys,
    ...emailCodes,
    ...(emailFrom ? [emailMagicLinks(sendSignInLink)] : []),
    ...federation,
    // SSO §2–§5: self-serve OIDC and SAML connections. providersLimit: 0 — only our /v1 endpoints write connections;
    // the domain-verification gate is on; provisioning and implicit sign-up are off. resolveUser implements the
    // account policy (§3) inside the callback's lock transaction: a linked account signs in, everyone else is
    // refused (implicit link and JIT stay off this phase). The OIDC callback requires a verified ID token when a
    // resolver is set (id_token_required_for_user_resolution), so the claims we read are the verified ones; SAML
    // reaches the resolver only after the plugin verified the assertion signature, audience, recipient, InResponseTo,
    // timestamps and replay (§6.3). Every SAML option is set to its fail-closed value rather than left to a default.
    sso({
      providersLimit: 0,
      disableImplicitSignUp: true,
      domainVerification: { enabled: true },
      organizationProvisioning: { disabled: true },
      saml: {
        enableInResponseToValidation: true, allowIdpInitiated: false, requireTimestamps: true,
        algorithms: { onDeprecated: "reject" }, enableSingleLogout: false,
      },
      resolveUser: async (input, cx) => {
        // The same rule for both protocols: the link is keyed by (connection, IdP subject) — the OIDC `sub`, the SAML
        // NameID — and nothing else signs anyone in.
        const linked = await cx.database.findOne<{ userId: string }>({ model: "account", where: [
          { field: "providerId", value: input.providerId },
          { field: "accountId", value: input.accountKey.accountId },
        ] })
        if (!linked) return { action: "reject", code: "account_not_linked" }
        return { action: "continue" }
      },
    }),
  ],
})

const authContext = await auth.$context
const adapter = (authContext as { adapter?: any } | undefined)?.adapter
if (adapter?.create) {
  // The organization plugin creates a member both directly and on a fresh adapter inside accept-invitation.
  // Check every custom name on the same connection and under the same access lock as the insert.
  type Create = { model: string; data: Record<string, unknown> }
  const transact = adapter.transaction.bind(adapter)
  adapter.transaction = (run: (tx: typeof adapter) => Promise<unknown>) => transact((tx: typeof adapter) => {
    const insert = tx.create.bind(tx)
    tx.create = async (input: Create) => {
      if (input.model === "member") {
        const c = txReader.getStore()
        if (!c) throw new Error("Member creation requires a transaction")
        await c.query(`select revision from acl_revision where one for update`)
        const names = [...new Set(roleTokens(String(input.data.role)).filter((r) => !Object.hasOwn(roles, r) && !Object.hasOwn(PLATFORM_ROLES, r)))]
        if (names.length) {
          const { rows } = await c.query<{ role: string }>(`select role from "organizationRole" where "organizationId"=$1 and role=any($2)`, [input.data.organizationId, names])
          if (rows.length !== names.length || new Set(rows.map((r) => r.role)).size !== names.length)
            throw new APIError("BAD_REQUEST", { code: "invalid_role", message: "Unknown organization role" })
        }
      }
      return insert(input)
    }
    return run(tx)
  })
  const create = adapter.create.bind(adapter)
  adapter.create = async (input: Create) => {
    if (input.model === "member") return adapter.transaction((tx: typeof adapter) => tx.create(input))
    if (input.model === "verification" && await codeIssuance(input.data, tryGetCurrentAuthEndpointContext())) return { ...input.data }
    if (input.model === "oauthRefreshToken" && input.data.sessionId && await outlives(input.data)) return create({ ...input, data: { ...input.data, sessionId: null } })
    return create(input)
  }
  const findOne = adapter.findOne.bind(adapter), deleteMany = adapter.deleteMany.bind(adapter)
  adapter.findOne = async (input: { model: string }) => {
    const row = await findOne(input), ctx = input.model === "oauthRefreshToken" ? tryGetCurrentAuthEndpointContext() : undefined
    if (ctx && row) shown.set(ctx, row)
    return row
  }
  adapter.deleteMany = async (input: { model: string; where: { field: string; value: unknown; operator?: string }[] }) => {
    const ctx = input.model === "oauthRefreshToken" || input.model === "oauthAccessToken" ? tryGetCurrentAuthEndpointContext() : undefined
    const where = ctx ? await oneSignIn(input.where, shown.get(ctx)) : input.where // first: if this read fails, nothing has ended yet
    if (ctx && input.model === "oauthRefreshToken") await endSpent(shown.get(ctx))
    return deleteMany({ ...input, where })
  }
}
// Rule 18: whoever ends every session of a person ends their app agents.
const internal = (authContext as { internalAdapter?: AuthContext["internalAdapter"] } | undefined)?.internalAdapter
if (internal) {
  const deleteUserSessions = internal.deleteUserSessions.bind(internal), createSession = internal.createSession.bind(internal)
  internal.deleteUserSessions = async (userId) => {
    const tx = (await getCurrentDBAdapterAsyncLocalStorage()).getStore()
    if (!tx?.isTransactionActive) { await endAgentsWithSessions(userId); return deleteUserSessions(userId) }
    // Inside the provider's own transaction, use its connection: their tokens end here, and the after hook does the rest.
    await deleteUserSessions(userId)
    await tx.adapter.updateMany({ model: "oauthRefreshToken", where: [{ field: "userId", value: userId }, { field: "sessionId", value: null }], update: { revoked: new Date() } })
    const store = actorCtx.getStore()
    if (store) store.endAgents = { userId, session: null }
  }
  // Setting up an authenticator replaces the session by a new one: the same sign-in, so its agents stay with it.
  internal.createSession = async (...args) => {
    const session = await createSession(...args), before = args[2]?.id
    if (session && before) await (txReader.getStore() ?? pool).query(`update mcp_connection set approved_in=$2 where approved_in=$1 and session_id is null`, [before, session.id])
    return session
  }
}
