// The staff sign-in connection (contract/designs/staff-sso-settings.md): the environment's, or the one a platform Owner
// saved from the console, which wins. Accounts are linked by (provider id, subject), so whoever controls this connection
// can sign in as every linked account, Owners included. It therefore fails closed: a saved connection that cannot be read
// refuses the staff sign-in and never falls back to the environment.
// This module is what the sign-in path needs. The console's routes and the test sign-in are in staff-sso.ts.
import type { AuthContext } from "better-auth"
import { getOAuth2Tokens } from "@better-auth/core/oauth2"
import { APIError } from "better-auth/api"
import { genericOAuth } from "better-auth/plugins"
import { createRemoteJWKSet, decodeJwt } from "jose"
import { pool, type Reader } from "./db.ts"
import { fetchJsonObject } from "./egress.ts"
import { openSecret, origin } from "./keys.ts"
import type { CompleteOidcConfig } from "./sso.ts"

const env = process.env
// The database rule noov_sso_link_verifies (engine-store.ts) names both ids: a new one needs both places.
export const ssoProvider = env.ZITADEL_ISSUER ? "zitadel" : "authentik"
/** The environment configures a connection. Whether staff sign-in is on now is `staffSignInOn`: a saved one needs no environment. */
export const ssoEnabled = !!(env.ZITADEL_ISSUER || env.AUTHENTIK_ISSUER)
const envIssuer = env.ZITADEL_ISSUER || env.AUTHENTIK_ISSUER
const envClientId = env.ZITADEL_ISSUER ? env.ZITADEL_CLIENT_ID : env.AUTHENTIK_CLIENT_ID
const envClientSecret = env.ZITADEL_ISSUER ? env.ZITADEL_CLIENT_SECRET : env.AUTHENTIK_CLIENT_SECRET
if (ssoEnabled && (!envClientId || !envClientSecret)) throw new Error("Federated login requires its provider client ID and secret")
export const environmentConnection = ssoEnabled ? { issuer: envIssuer!, clientId: envClientId!, clientSecret: envClientSecret! } : null
export const discoveryUrlOf = (issuer: string) => `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`

export type StaffOidc = CompleteOidcConfig & { endSessionEndpoint?: string }
/** What one row's `config` holds, encrypted as a whole: with the endpoints inside, a row nobody holding the key wrote is
 *  unreadable rather than a connection to somewhere else. `base` is the connection a candidate was prepared against. */
export type StaffSealed = { v: 1; providerId: string; oidc: StaffOidc; domains: string[]; secretRotated: boolean; base: string | null }

export class StaffUnreadable extends Error {
  constructor() { super("the saved staff connection cannot be read") }
}
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0
export async function openStaff(config: string): Promise<StaffSealed> {
  try {
    const s = JSON.parse(await openSecret(config)) as StaffSealed
    const o = s.oidc
    if (s.v === 1 && s.providerId === ssoProvider && Array.isArray(s.domains)
      && [o.issuer, o.clientId, o.clientSecret, o.authorizationEndpoint, o.tokenEndpoint, o.jwksEndpoint].every(text)) return s
  } catch { /* refused below; the cause can quote what it failed to parse */ }
  throw new StaffUnreadable()
}

/** The connection in use: the saved row, else the environment's, else none. Throws StaffUnreadable for a saved row that cannot be read. */
export type StaffCurrent = { id: string | null; issuer: string; clientId: string; clientSecret: string }
const savedRow = async (c: Reader) =>
  (await c.query<{ id: string; config: string }>(`select id::text, config from staff_sso where slot='active'`)).rows[0]
export async function currentStaff(c: Reader = pool): Promise<StaffCurrent | null> {
  const row = await savedRow(c)
  if (!row) return environmentConnection && { id: null, ...environmentConnection }
  const { oidc } = await openStaff(row.config)
  return { id: row.id, issuer: oidc.issuer, clientId: oidc.clientId, clientSecret: oidc.clientSecret }
}
/** Whether staff sign-in is offered now; an unreadable saved connection is off, never the environment's. */
export async function staffSignInOn(c: Reader = pool): Promise<boolean> {
  try { return !!await currentStaff(c) } catch (e) {
    if (!(e instanceof StaffUnreadable)) throw e
    console.error("staff sign-in is off: its saved connection cannot be read")
    return false
  }
}

// ---- the provider Better Auth uses --------------------------------------------------------------------------------
type Provider = AuthContext["socialProviders"][number]
type Context = AuthContext & { genericOAuthPendingDiscovery?: Map<string, unknown> | undefined }

/** The provider for a stored configuration, built by the same plugin as the environment's. Its endpoints are the ones checked
 *  when it was saved, so nothing is discovered at sign-in. The plugin takes its ID token check from discovery only, so it is
 *  set here from the stored issuer and keys; and without an ID token nobody signs in.
 *  The token and userinfo requests are ours: the plugin gives neither a time limit, and follows a userinfo redirect. The key
 *  request stays jose's, which refuses redirects and stops after five seconds. */
export async function buildStaffProvider(context: AuthContext, oidc: StaffOidc): Promise<Provider> {
  const askTokens = async (grant: Record<string, string>) => {
    const answer = await fetchJsonObject(oidc.tokenEndpoint, { method: "POST", headers: { accept: "application/json" },
      body: new URLSearchParams({ ...grant, client_id: oidc.clientId, client_secret: oidc.clientSecret }) })
    if (!text(answer.access_token)) throw new Error("no access token")
    return getOAuth2Tokens(answer)
  }
  const plugin = genericOAuth({ config: [{
    providerId: ssoProvider, clientId: oidc.clientId, clientSecret: oidc.clientSecret,
    authorizationUrl: oidc.authorizationEndpoint, tokenUrl: oidc.tokenEndpoint,
    endSessionEndpoint: oidc.endSessionEndpoint, scopes: ["openid", "email", "profile"], pkce: true, requireEmailVerification: true,
    accountSubject: ({ profile }) => text(profile.sub) ? profile.sub : "",
    getToken: ({ code, redirectURI, codeVerifier }) => askTokens({ grant_type: "authorization_code", code, redirect_uri: redirectURI, ...(codeVerifier && { code_verifier: codeVerifier }) }),
    // The plugin has verified the ID token by now. It compares subjects only when the profile names one, so a userinfo answer
    // without one is refused here: it could be anybody's.
    getUserInfo: async ({ idToken, accessToken }) => {
      const claims: Record<string, unknown> = idToken ? decodeJwt(idToken) : {}
      let profile = claims
      if (!text(claims.email) && oidc.userInfoEndpoint && accessToken) {
        profile = await fetchJsonObject(oidc.userInfoEndpoint, { headers: { authorization: `Bearer ${accessToken}` } })
        if (!text(profile.sub) || profile.sub !== claims.sub) return null
      }
      return { ...profile, emailVerified: profile.email_verified, image: profile.picture } as never
    },
  }] })
  const provider: Provider | undefined = (await plugin.init({ ...context, socialProviders: [] })).context.socialProviders[0]
  if (!provider) throw new Error("staff provider was not built")
  const readUser = provider.getUserInfo
  return Object.assign(provider, {
    issuer: oidc.issuer, requiresIdTokenNonce: true,
    idToken: { jwks: createRemoteJWKSet(new URL(oidc.jwksEndpoint)), issuer: oidc.issuer, audience: oidc.clientId },
    getUserInfo: async (tokens: Parameters<Provider["getUserInfo"]>[0]) => tokens.idToken ? readUser(tokens).catch(() => null) : null,
    refreshAccessToken: (refreshToken: string) => askTokens({ grant_type: "refresh_token", refresh_token: refreshToken }),
  })
}

/** The saved connection's provider, kept while the row holds the same bytes. Two requests at once may both build it. */
let built: { config: string; provider: Provider } | undefined
/** The staff provider to use now, with the connection it belongs to: a saved row's id, or null for the environment's, which
 *  is whatever the library holds. Null instead of a pair: the saved row could not be read, so no staff provider may be used. */
export async function staffProvider(context: AuthContext): Promise<{ id: string; provider: Provider } | { id: null; provider?: Provider } | null> {
  try {
    const row = await savedRow(pool)
    if (!row) return { id: null, provider: context.socialProviders.find((p) => p.id === ssoProvider) }
    if (built?.config === row.config) return { id: row.id, provider: built.provider }
    const provider = await buildStaffProvider(context, (await openStaff(row.config)).oidc)
    built = { config: row.config, provider }
    return { id: row.id, provider }
  } catch (e) {
    console.error("staff sign-in refused: its connection cannot be read:", e instanceof StaffUnreadable ? "undecryptable" : "read failed")
    return null
  }
}

// Every endpoint that reads the provider list: starting, finishing or linking a sign-in, a token read or refresh, the
// sign-out redirect, and the removals that ask which providers are still a way in.
const READS_PROVIDERS = /^\/(sign-in\/social|link-social|callback\/.+|get-access-token|refresh-token|account-info|sign-out|unlink-account|passkey\/delete-passkey)$/
/** Give this request the saved connection's provider. Only its own copy of the context changes, and the list is replaced,
 *  never edited: another request may be between two reads of the one they started with, and a provider missing at the second
 *  read skips the check that its address is verified (oauth2/link-account.mjs). */
export async function useSavedStaffProvider(ctx: { path?: string; body?: any; params?: any; context: unknown; redirect: (url: string) => Error }) {
  if (!READS_PROVIDERS.test(ctx.path ?? "")) return
  const context = ctx.context as Context, now = await staffProvider(context)
  if (now?.id === null) return // the environment's, with the library's own retry of a discovery that failed at boot
  context.socialProviders = [...(now ? [now.provider] : []), ...context.socialProviders.filter((p) => p.id !== ssoProvider)]
  context.genericOAuthPendingDiscovery = undefined // that retry would put the environment's provider first in this list
  if (now) return
  const callback = ctx.path!.startsWith("/callback/")
  if ((callback ? ctx.params?.id : ctx.body?.provider ?? ctx.body?.providerId) !== ssoProvider) return // the other methods keep working
  if (callback) throw ctx.redirect(`${origin}/sign-in?error=staff_sso_unavailable`)
  throw new APIError("SERVICE_UNAVAILABLE", { code: "staff_sso_unavailable", message: "Single sign-on isn’t available right now: its saved settings can’t be read. Sign in another way, and tell your administrator." })
}
