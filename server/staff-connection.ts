// The staff sign-in connection (contract/designs/staff-sso-settings.md): the environment's, or the one a platform Owner
// saved from the console, which wins. Accounts are linked by (provider id, subject), so whoever controls this connection
// can sign in as every linked account, Owners included. It therefore fails closed: a saved connection that cannot be read
// refuses the staff sign-in and never falls back to the environment.
// This module is what the sign-in path needs. The console's routes and the test sign-in are in staff-sso.ts.
import type { AuthContext } from "better-auth"
import { APIError } from "better-auth/api"
import { genericOAuth } from "better-auth/plugins"
import { createRemoteJWKSet } from "jose"
import { pool, type Reader } from "./db.ts"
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
type Context = AuthContext & { genericOAuthPendingDiscovery?: Map<string, unknown> }

/** The provider for a stored configuration, built by the same plugin as the environment's. Its endpoints are the ones checked
 *  when it was saved, so nothing is discovered at sign-in. The plugin takes its ID token check from discovery only, so it is
 *  set here from the stored issuer and keys; and without an ID token nobody signs in. */
export async function buildStaffProvider(context: AuthContext, oidc: StaffOidc): Promise<Provider> {
  const plugin = genericOAuth({ config: [{
    providerId: ssoProvider, clientId: oidc.clientId, clientSecret: oidc.clientSecret,
    authorizationUrl: oidc.authorizationEndpoint, tokenUrl: oidc.tokenEndpoint, userInfoUrl: oidc.userInfoEndpoint,
    endSessionEndpoint: oidc.endSessionEndpoint, scopes: ["openid", "email", "profile"], pkce: true, requireEmailVerification: true,
    accountSubject: ({ profile }) => text(profile.sub) ? profile.sub : "",
  }] })
  const provider: Provider | undefined = (await plugin.init({ ...context, socialProviders: [] })).context.socialProviders[0]
  if (!provider) throw new Error("staff provider was not built")
  const readUser = provider.getUserInfo
  return Object.assign(provider, {
    issuer: oidc.issuer, requiresIdTokenNonce: true,
    idToken: { jwks: createRemoteJWKSet(new URL(oidc.jwksEndpoint)), issuer: oidc.issuer, audience: oidc.clientId },
    getUserInfo: async (tokens: Parameters<Provider["getUserInfo"]>[0]) => tokens.idToken ? readUser(tokens) : null,
  })
}

/** What the context's list holds for the staff provider: a saved row's id, null = as booted from the environment,
 *  undefined = nothing, because the saved connection could not be read. */
let applied: string | null | undefined = null
let booted: { provider?: Provider; pending?: unknown } = {}
/** One synchronous step. The list is changed in place: every request's context is a copy that shares this array. */
function swap(context: Context, next: string | null | undefined, provider?: Provider) {
  const list = context.socialProviders, waiting = context.genericOAuthPendingDiscovery
  const at = list.findIndex((p) => p.id === ssoProvider)
  const old = at < 0 ? undefined : list.splice(at, 1)[0]
  if (applied === null) {
    // An environment provider whose discovery failed at boot is retried by the plugin on the next sign-in and put FIRST in
    // the list. Taken away with the rest, or a saved connection would lose to the environment once that server is back.
    booted = { provider: old, pending: waiting?.get(ssoProvider) }
    waiting?.delete(ssoProvider)
  }
  if (next === null) {
    provider = booted.provider
    if (booted.pending) waiting?.set(ssoProvider, booted.pending)
  }
  if (provider) list.unshift(provider)
  applied = next
}
async function apply(context: Context) {
  try {
    const row = await savedRow(pool)
    if (!row) { if (applied !== null) swap(context, null) }
    else if (row.id !== applied) swap(context, row.id, await buildStaffProvider(context, (await openStaff(row.config)).oidc))
    return true
  } catch (e) {
    if (applied !== undefined) swap(context, undefined)
    console.error("staff sign-in refused: its connection cannot be read:", e instanceof StaffUnreadable ? "undecryptable" : "read failed")
    return false
  }
}
// ponytail: one read at a time per process, so an older read can never undo a newer one; a version counter if it ever queues.
let turn: Promise<unknown> = Promise.resolve()
/** Make the provider list match the saved row. False: it could not be read, and the staff provider is out of the list. */
export function syncStaffProvider(context: AuthContext): Promise<boolean> {
  const mine = turn.then(() => apply(context as Context))
  turn = mine
  return mine
}

/** The id `syncStaffProvider` last applied: what a test of the connection in use was started against. */
export const appliedStaff = () => applied

// Every endpoint that reads the provider list: starting, finishing or linking a sign-in, a token read or refresh, the
// sign-out redirect, and the removals that ask which providers are still a way in.
const READS_PROVIDERS = /^\/(sign-in\/social|link-social|callback\/.+|get-access-token|refresh-token|account-info|sign-out|unlink-account|passkey\/delete-passkey)$/
export async function useSavedStaffProvider(ctx: { path?: string; body?: any; params?: any; context: unknown; redirect: (url: string) => Error }) {
  if (!READS_PROVIDERS.test(ctx.path ?? "") || await syncStaffProvider(ctx.context as AuthContext)) return
  if ((ctx.body?.provider ?? ctx.body?.providerId ?? ctx.params?.id) !== ssoProvider) return // the other methods keep working
  if (ctx.path!.startsWith("/callback/")) throw ctx.redirect(`${origin}/sign-in?error=staff_sso_unavailable`)
  throw new APIError("SERVICE_UNAVAILABLE", { code: "staff_sso_unavailable", message: "Single sign-on isn’t available right now: its saved settings can’t be read. Sign in another way, and tell your administrator." })
}
