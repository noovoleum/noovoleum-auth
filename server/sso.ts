// SSO self-serve connections (contract/designs/sso-self-serve.md §2–§5): pure helpers for the engine's
// /v1/engine/sso/connections routes. The route bodies live in engine.ts's dispatcher so capability, step-up,
// the connection lock and the audit row stay in one visible order with every other engine action.
import { resolveTxt } from "node:dns/promises"
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { domainToASCII } from "node:url"
import { createRemoteJWKSet, decodeJwt } from "jose"
import { verifyProviderIdToken } from "@better-auth/core/oauth2"
import { chains, orgAccess, platformCapability } from "./acl.ts"
import { effectiveSsoDomains } from "./settings.ts"
import type { Reader } from "./db.ts"

/** §2: provider id shape; lowercase digits and dashes only. */
export const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,62}$/

/** §2/§5: a connection's domain is exact (no subdomains, owner default 2), stored lowercase in ASCII form. */
export function normalizeDomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const ascii = domainToASCII(raw.trim().toLowerCase())
  return ascii && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(ascii) && !ascii.includes("..") ? ascii : null
}

/** §2: a domain in SSO_EMAIL_DOMAINS is the staff IdP's; it cannot be claimed by a connection. */
export async function domainClaimable(c: Reader, domain: string): Promise<boolean> {
  return !(await effectiveSsoDomains(c)).includes(domain)
}

/** §5: an organization member holds the capability through a role whose ceiling allows it, on the org itself or
 *  from an ancestor with subtree scope; orgAccess applies the ceiling and the catalog membership. */
export async function ssoCapable(c: Reader, userId: string, orgId: string, permission: string): Promise<boolean> {
  const chain = (await chains([orgId], c)).get(orgId)
  if (!chain?.eligible) return false
  const entries = await orgAccess(userId, null, c)
  return entries.some((e) => e.permissions.includes(permission) &&
    (e.id === orgId || (e.scope === "subtree" && chain.path.includes(e.id))))
}

/** §5 read gate: org member with sso:connection:read, or platform auth:org:read. Manage implies read: an operator
 *  allowed to change a connection is allowed to see it (review F3 — otherwise manage-without-read is a dead end). */
export async function ssoReadable(c: Reader, userId: string, orgId: string): Promise<boolean> {
  return (await ssoCapable(c, userId, orgId, "sso:connection:read"))
    || (await ssoCapable(c, userId, orgId, "sso:connection:manage"))
    || platformCapability(userId, "auth:org:read", c)
}

/** §5: ids of every other sign-in path — built-in account providers and every configured provider, the staff IdP
 *  included whether or not it is enabled, exactly as the stock reserved list does. */
export const RESERVED_PROVIDER_IDS = (configured: string[]) => [
  "credential", "passkey", "google", "microsoft", "authentik", "zitadel", ...configured,
]

/** §5: a connection stores a complete, validated OIDC configuration — nothing is discovered at sign-in while links
 *  stand. Registration fetches discovery once, checks the issuer and stores what it found (camelCase keys, the exact
 *  shape the plugin reads back at sign-in). */
export type CompleteOidcConfig = {
  issuer: string; discoveryEndpoint: string; authorizationEndpoint: string; tokenEndpoint: string;
  jwksEndpoint: string; userInfoEndpoint?: string; clientId: string; clientSecret: string;
  pkce: boolean; scopes: string[]
}

export async function completeOidcConfig(input: {
  discoveryUrl: unknown; clientId: unknown; clientSecret: unknown; pkce?: unknown
}): Promise<{ ok: true; config: CompleteOidcConfig } | { ok: false; code: string }> {
  const { discoveryUrl, clientId, clientSecret } = input
  if (typeof discoveryUrl !== "string" || !/^https?:\/\/[^\s]+$/.test(discoveryUrl)) return { ok: false, code: "invalid_discovery_url" }
  if (typeof clientId !== "string" || !clientId) return { ok: false, code: "invalid_client_id" }
  if (typeof clientSecret !== "string" || !clientSecret) return { ok: false, code: "invalid_client_secret" }
  let doc: Record<string, unknown>
  try {
    const res = await fetch(discoveryUrl, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return { ok: false, code: "discovery_failed" }
    doc = await res.json() as Record<string, unknown>
  } catch { return { ok: false, code: "discovery_failed" } }
  const pick = (...keys: string[]) => keys.map((k) => doc[k]).find((v) => typeof v === "string" && v) as string | undefined
  const issuer = pick("issuer")
  const authorizationEndpoint = pick("authorization_endpoint")
  const tokenEndpoint = pick("token_endpoint")
  const jwksEndpoint = pick("jwks_uri")
  const userInfoEndpoint = pick("userinfo_endpoint")
  if (!issuer || !authorizationEndpoint || !tokenEndpoint || !jwksEndpoint) return { ok: false, code: "discovery_incomplete" }
  // §5: what discovery found is what gets stored — the endpoints, the discovery URL and the issuer as published.
  const config: CompleteOidcConfig = {
    issuer, discoveryEndpoint: discoveryUrl, authorizationEndpoint, tokenEndpoint, jwksEndpoint,
    ...(userInfoEndpoint ? { userInfoEndpoint } : {}),
    clientId, clientSecret, pkce: input.pkce !== false, scopes: ["openid", "email", "profile"],
  }
  return { ok: true, config }
}

const TXT_HOST = "_noovoleum-auth"

/** §2: a domain is claimed only after its TXT record is seen. The challenge is ours end to end: the console shows
 *  the host and the token, verify resolves the same host. Bounded like every other network read. */
export async function requestChallengeToken(): Promise<string> {
  return `noovoleum-auth=${randomBytes(24).toString("base64url")}`
}

export async function verifyChallenge(domain: string, token: string): Promise<boolean> {
  try {
    const records = await resolveTxt(`${TXT_HOST}.${domain}`).then((r) => r.flat())
    return records.includes(token)
  } catch {
    return false
  }
}

/** §5: accounts linked to the connection that would keep no other way in. Another way: another account row under a
 *  configured social provider, a link to a standing connection other than this one, a password, or a passkey.
 *  (A mail sender is the caller's short-circuit: the email code is always a way in.) */
export async function strandedAccounts(c: Reader, providerId: string, configured: string[]): Promise<{ id: string; email: string }[]> {
  const { rows } = await c.query<{ id: string; email: string }>(
    `select u.id, u.email from account a join "user" u on u.id = a."userId"
     where a."providerId" = $1
       and not exists (select 1 from passkey p where p."userId" = u.id)
       and not exists (select 1 from account a2 where a2."userId" = u.id and a2."providerId" is distinct from $1
         and ((a2."providerId" = any($2)) or a2."providerId" = 'credential' and a2.password is not null
              or exists (select 1 from "ssoProvider" sp where sp."providerId" = a2."providerId")))`,
    [providerId, configured])
  return rows
}

/** §4 public shape for the console: the stored record minus the secret (write-only, §2) plus the link count, the
 *  redirect URI the org admin must register at their IdP, and the TXT host so the page never hardcodes it. */
export function presentConnection(row: Record<string, any>, links: number, linkCallbackUrl?: string) {
  const { oidcConfig, ...rest } = row
  const oidc = oidcConfig ? JSON.parse(oidcConfig) : null
  return { ...rest, links, txtHost: `_noovoleum-auth.${row.domain}`, ...(linkCallbackUrl ? { linkCallbackUrl } : {}),
    ...(oidc ? { oidcConfig: { ...oidc, clientSecret: undefined } } : { oidcConfig: null }) }
}

export async function linkCount(c: Reader, providerId: string): Promise<number> {
  return Number((await c.query<{ n: string }>(`select count(*) n from account where "providerId"=$1`, [providerId])).rows[0]?.n ?? 0)
}

// ---- §3 row 2 / §5: the signed-in link flow -----------------------------------------------------------------------
// The IdP round trip has no row of ours to resume from, so the state is a self-contained HMAC carrier binding the
// callback to this session, this user, this row and the exact stored config the authorization was built against.
// The PKCE verifier never travels: it is derived from the signed body, so intercepting code+state buys nothing
// (review F3/F8) and the state carries no ids a third-party IdP could read beyond the config hash.
export type LinkState = { v: 1; providerId: string; rowId: string; userId: string; sessionId: string; cfgHash: string; nonce: string; at: number }
const LINK_STATE_TTL_MS = 10 * 60_000
/** §5: sha256 of the stored oidcConfig text as stored, so any edit of the connection changes what a pending link expects. */
export const configHash = (oidcConfig: string) => createHash("sha256").update(oidcConfig).digest("hex")
// Labelled key derivations: the cookie-signing secret never signs state directly (F8), and the PKCE verifier is
// recomputed from the signed body instead of riding in it (F3).
const linkStateKey = (secret: string) => createHmac("sha256", secret).update("noov:sso-link-state").digest()
const linkVerifier = (secret: string, body: string) => createHmac("sha256", secret).update(`noov:sso-link-pkce.${body}`).digest("base64url")
export function beginLink(secret: string, input: { providerId: string; rowId: string; userId: string; sessionId: string; cfgHash: string }, now = Date.now()) {
  const nonce = randomBytes(32).toString("base64url")
  const payload: LinkState = { v: 1, ...input, nonce, at: now }
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const verifier = linkVerifier(secret, body)
  return {
    state: `${body}.${createHmac("sha256", linkStateKey(secret)).update(body).digest("base64url")}`,
    nonce, verifier, challenge: createHash("sha256").update(verifier).digest("base64url"),
  }
}
export function readLinkState(secret: string, raw: string | null, now = Date.now()): { ok: true; payload: LinkState; verifier: string } | { ok: false; code: "invalid_state" | "expired_state" } {
  const [body, sig, extra] = (raw ?? "").split(".")
  if (!body || !sig || extra !== undefined) return { ok: false, code: "invalid_state" }
  const want = createHmac("sha256", linkStateKey(secret)).update(body).digest("base64url")
  // Byte lengths first: a same-character-length multi-byte signature would make timingSafeEqual throw (F7).
  const got = Buffer.from(sig), expected = Buffer.from(want)
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return { ok: false, code: "invalid_state" }
  let payload: Partial<LinkState>
  try { payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<LinkState> } catch { return { ok: false, code: "invalid_state" } }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.v !== 1
    || typeof payload.providerId !== "string" || typeof payload.rowId !== "string" || typeof payload.userId !== "string" || typeof payload.sessionId !== "string"
    || typeof payload.cfgHash !== "string" || typeof payload.nonce !== "string"
    || typeof payload.at !== "number" || !Number.isFinite(payload.at)) return { ok: false, code: "invalid_state" }
  // Ten minutes from issuance; a future timestamp is refused unless within a minute of clock drift.
  if (now - payload.at > LINK_STATE_TTL_MS || payload.at - now > 60_000) return { ok: false, code: "expired_state" }
  return { ok: true, payload: payload as LinkState, verifier: linkVerifier(secret, body) }
}
/** §3 row 2: an IdP refusal redirect becomes one of our codes; its `error_description` is never echoed or stored. */
export const idpLinkRefusal = (error: string | null): string => error === "access_denied" ? "access_denied" : "sso_refused"
/** §3 row 2 / §5: the ID token against the stored JWKS and the config the link was prepared for — signature, issuer,
 *  audience, expiry and the link's nonce — before any claim is read (mirrors microsoft.ts's provider verifier). */
export async function verifyLinkIdToken(input: { jwksEndpoint: string; issuer: string; clientId: string; idToken: string; nonce: string }): Promise<Record<string, unknown> | null> {
  let jwks: ReturnType<typeof createRemoteJWKSet>
  try { jwks = createRemoteJWKSet(new URL(input.jwksEndpoint)) } catch { return null }
  const ok = await verifyProviderIdToken({
    id: "sso-link",
    idToken: {
      jwks,
      issuer: input.issuer,
      audience: input.clientId,
      verifyClaims: (claims: Record<string, unknown>) => claims.iss === input.issuer
        && (Array.isArray(claims.aud) ? claims.aud.includes(input.clientId) : claims.aud === input.clientId),
    },
  }, input.idToken, input.nonce)
  if (!ok) return null
  try { return decodeJwt(input.idToken) as Record<string, unknown> } catch { return null }
}
