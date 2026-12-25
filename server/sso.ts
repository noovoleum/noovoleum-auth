// SSO self-serve connections (contract/designs/sso-self-serve.md §2–§5): pure helpers for the engine's
// /v1/engine/sso/connections routes. The route bodies live in engine.ts's dispatcher so capability, step-up,
// the connection lock and the audit row stay in one visible order with every other engine action.
import { AsyncLocalStorage } from "node:async_hooks"
import dns, { Resolver, resolveTxt } from "node:dns/promises"
import { syncBuiltinESMExports } from "node:module"
import { isIP } from "node:net"
import { X509Certificate, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { domainToASCII } from "node:url"
import { createRemoteJWKSet, customFetch, decodeJwt } from "jose"
import { Agent, fetch as undiciFetch } from "undici"
import { verifyProviderIdToken } from "@better-auth/core/oauth2"
import { isLoopbackHost, isPublicRoutableHost } from "@better-auth/core/utils/host"
import { DEFAULT_MAX_SAML_METADATA_SIZE, deriveSAMLServiceProviderPolicy, validateSAMLTimestamp, type SAMLConfig } from "@better-auth/sso"
import * as samlifyNs from "samlify"
import { DOMParser } from "@xmldom/xmldom"
import { writeAudit } from "./audit-write.ts"
import { chains, orgAccess, platformCapability } from "./acl.ts"
import { issuer, origin } from "./keys.ts"
import { activeUser, asActor, pool, type Reader } from "./db.ts"
import { instanceAdminEmail } from "./instance-admin.ts"
import { effectiveSsoDomains } from "./settings.ts"

// samlify ships CommonJS; the plugin's own dist resolves its namespace/default pair the same way.
const saml: any = (samlifyNs as any).SPMetadata ? samlifyNs : ((samlifyNs as any).default ?? samlifyNs)

/** §2: provider id shape; lowercase digits and dashes only. */
export const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,62}$/

/** §2/§5: a connection's domain is exact (no subdomains, owner default 2), stored lowercase in ASCII form. */
export function normalizeDomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const ascii = domainToASCII(raw.trim().toLowerCase())
  return ascii && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(ascii) && !ascii.includes("..") ? ascii : null
}

/** §2: a domain in SSO_EMAIL_DOMAINS is the staff IdP's; it cannot be claimed by a connection. Nor can one of instance admins
 *  (CONSOLE §0.4): a connection signs people in and verifies their addresses. */
export async function domainClaimable(c: Reader, domain: string): Promise<boolean> {
  return !(await effectiveSsoDomains(c)).includes(domain) && !await instanceAdminEmail(`x@${domain}`, c)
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

/** Loopback targets are for a local stub IdP, so only a server that is itself on a loopback name may use them. Told from
 *  our own address, not NODE_ENV: `bun build` replaces that with a constant, which left loopback open in every image. */
const localServer = /^(localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(origin).hostname)
const isLoopbackIp = (addr: string) => addr.startsWith("127.") || addr === "::1"
/** What the address itself says, before any lookup: safe to tell the administrator who typed it. */
const publicName = (url: string) => { const host = new URL(url).hostname; return isPublicRoutableHost(host) || localServer && isLoopbackHost(host) }
const nodeLookup = dns.lookup
/** The addresses of a host, or none when this server may not connect to one of them. A name is asked from DNS directly, for at most
 *  five seconds: Node's `lookup` runs on a few shared threads, where one organization's silent DNS would hold up the others. */
async function allowedAddresses(host: string): Promise<{ address: string; family: number }[]> {
  let found: { address: string; family: number }[]
  if (isIP(host) || isLoopbackHost(host)) found = await Promise.race([nodeLookup(host, { all: true }).catch(() => []), sleep(5_000, [], { ref: false })])
  else {
    // Short enough to ask again within the five seconds, or to ask a second name server, when an answer is lost.
    const resolver = new Resolver({ timeout: 1_000, tries: 2 }), stop = setTimeout(() => resolver.cancel(), 5_000)
    const [v4, v6] = await Promise.all([resolver.resolve4(host).catch(() => []), resolver.resolve6(host).catch(() => [])])
    clearTimeout(stop)
    found = [...v4.map((address) => ({ address, family: 4 })), ...v6.map((address) => ({ address, family: 6 }))]
  }
  return found.every(({ address }) => isLoopbackIp(address) ? localServer : isPublicRoutableHost(address)) ? found : []
}
/** Whether this server may call an address that an organization's administrator, or their identity provider, gave us. A name
 *  that does not resolve, one that takes over five seconds and one that resolves inside our network get the same answer. */
async function mayContact(url: unknown): Promise<boolean> {
  if (!entryPointUrl(url) || !publicName(url)) return false
  return (await allowedAddresses(new URL(url).hostname.replace(/^\[|\]$/g, ""))).length > 0
}
/** Connections for `providerFetch`. The socket gets only addresses that passed the check in this same lookup, so a name that
 *  changes after `mayContact` is refused before anything is sent. A literal IP address has no lookup: `mayContact` alone refuses it.
 *  No TLS session is kept, so what one server handed out is never sent to another. */
const checked = new Agent({
  allowH2: false, maxCachedSessions: 0,
  connect: {
    lookup: (host, options, done) => void allowedAddresses(host).then((found) =>
      !found[0] ? done(new Error("address refused"), "", 0) : options.all ? done(null, found) : done(null, found[0].address, found[0].family)),
  },
})
const mayContactAll = async (urls: unknown[]) => (await Promise.all(urls.map(mayContact))).every(Boolean)
const PROVIDER_JSON_MAX = 1024 * 1024
/** Read a body stream up to `limit` bytes, cancelling it as soon as the next chunk would exceed the cap. */
async function readCapped(stream: ReadableStream<Uint8Array> | null, limit: number):
  Promise<{ ok: true; text: string } | { ok: false; reason: "too_large" | "read_error" }> {
  if (!stream) return { ok: true, text: "" }
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) { void reader.cancel().catch(() => {}); return { ok: false, reason: "too_large" } }
      chunks.push(value)
    }
  } catch {
    void reader.cancel().catch(() => {})
    return { ok: false, reason: "read_error" }
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") }
}
const nodeFetch = globalThis.fetch
/** Every request this server makes for a connection: a checked address, no redirect followed, ten seconds, `max` bytes. It never
 *  throws: refused, unreachable and too slow are all a 502, so the caller cannot tell them apart; too large is a 413. */
export async function providerFetch(input: unknown, init: RequestInit = {}, max = PROVIDER_JSON_MAX): Promise<Response> {
  const failed = (status = 502) => new Response(null, { status })
  try {
    const url = String(input)
    const signal = AbortSignal.any([AbortSignal.timeout(10_000), ...(init.signal ? [init.signal] : [])])
    if (!await mayContact(url)) return failed()
    // undici's own fetch: the one in Node is another version and does not take this Agent.
    const res = await undiciFetch(url, { ...init as object, redirect: "manual", signal, dispatcher: checked })
    const read = await readCapped(res.body as ReadableStream<Uint8Array> | null, max)
    return read.ok ? new Response(read.text || null, { status: res.status, headers: [...res.headers] }) : failed(read.reason === "too_large" ? 413 : 502)
  } catch { return failed() }
}

// The SSO plugin makes its own requests and lookups at sign-in and has no option for how. It uses the global fetch and
// `lookup` from node:dns/promises, so inside its two routes those are the guarded ones; everywhere else they are Node's.
// A refused name has no addresses there, which the plugin lets pass: `usable` and `providerFetch` refuse it.
const connectionScope = new AsyncLocalStorage<true>()
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
  connectionScope.getStore() ? providerFetch(input, init) : nodeFetch(input, init)) as typeof fetch
dns.lookup = ((host: string, options: { all: true }) => connectionScope.getStore() ? allowedAddresses(host) : nodeLookup(host, options)) as typeof dns.lookup
syncBuiltinESMExports()
export const CONNECTION_SIGN_IN = /^\/api\/auth\/(sign-in\/sso\/?|sso\/callback(\/.*)?)$/
/** Run the plugin's sign-in or callback. A callback with a code for a connection that is not `usable` stops here; without a code,
 *  or with the provider's own refusal, the plugin contacts nobody and returns it to where the sign-in began. The plugin's refusals
 *  can name the host, so a redirect keeps only the code. */
export async function connectionSignIn(url: URL, run: () => Promise<Response>): Promise<Response> {
  const { code, error } = Object.fromEntries(url.searchParams) // a repeated parameter is a 400 in the plugin
  if (!url.pathname.includes("/sign-in/") && code && !error && !await usable(url.pathname.split("/sso/callback/")[1]))
    return new Response(null, { status: 302, headers: { location: `${origin}/sign-in?error=invalid_provider`, "cache-control": "no-store" } })
  const res = await connectionScope.run(true, run)
  const to = res.headers.get("location")
  if (to) {
    const headers = new Headers(res.headers)
    headers.set("location", to.replace(/&error_description=[^&#]*/g, "").replace(/([?&]error=)discovery_failed\b/, "$1invalid_provider"))
    return new Response(null, { status: res.status, headers })
  }
  const body = await res.clone().json().catch(() => null) as { url?: unknown; code?: unknown } | null
  // The plugin always sets an OIDC redirect_uri to our callback. A SAML address can carry one of its own, and we contact nobody for it.
  const back = res.ok && typeof body?.url === "string" ? new URL(body.url).searchParams.get("redirect_uri")?.split("/sso/callback/")[1] : undefined
  const refused = res.ok ? back !== undefined && !await usable(back)
    : /^(discovery_|oidc_endpoint_|issuer_mismatch|unsupported_token_)/.test(String(body?.code))
  return refused ? Response.json({ code: "sso_unavailable", message: "Your organization’s sign-in can’t be used right now. Sign in another way, or tell your administrator." },
    { status: 400, headers: { "cache-control": "no-store" } }) : res
}
/** Whether an OIDC connection is verified and every address this server calls for it may be called now. The plugin does not stop
 *  at a refused name: without this it would send the person to the provider, and a callback would ask for a token first. How long
 *  a refused start of sign-in takes still differs a little between a name inside our network and one that does not exist. */
async function usable(providerId: string | undefined): Promise<boolean> {
  const row = (await pool.query<{ oidcConfig: string | null }>(`select "oidcConfig" from "ssoProvider" where "providerId"=$1 and "domainVerified" is true`, [providerId])).rows[0]
  const cfg = JSON.parse(row?.oidcConfig ?? "{}") as Partial<CompleteOidcConfig>
  return mayContactAll([cfg.tokenEndpoint, cfg.jwksEndpoint, ...(cfg.userInfoEndpoint ? [cfg.userInfoEndpoint] : [])])
}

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
  if (!entryPointUrl(discoveryUrl) || !publicName(discoveryUrl)) return { ok: false, code: "invalid_discovery_url" }
  if (typeof clientId !== "string" || !clientId) return { ok: false, code: "invalid_client_id" }
  if (typeof clientSecret !== "string" || !clientSecret) return { ok: false, code: "invalid_client_secret" }
  let doc: Record<string, unknown>
  try {
    const res = await providerFetch(discoveryUrl)
    const value: unknown = res.ok ? await res.json() : undefined
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, code: "discovery_failed" }
    doc = value as Record<string, unknown>
  } catch { return { ok: false, code: "discovery_failed" } }
  const pick = (...keys: string[]) => keys.map((k) => doc[k]).find((v) => typeof v === "string" && v) as string | undefined
  const issuer = pick("issuer")
  const authorizationEndpoint = pick("authorization_endpoint")
  const tokenEndpoint = pick("token_endpoint")
  const jwksEndpoint = pick("jwks_uri")
  const userInfoEndpoint = pick("userinfo_endpoint")
  if (!issuer || !authorizationEndpoint || !tokenEndpoint || !jwksEndpoint) return { ok: false, code: "discovery_incomplete" }
  // The document names what this server calls later, with the client secret. Other hosts are fine (Google uses several).
  if (!entryPointUrl(authorizationEndpoint)) return { ok: false, code: "endpoint_not_allowed" }
  if (!await mayContactAll([tokenEndpoint, jwksEndpoint, userInfoEndpoint].filter(Boolean))) return { ok: false, code: "endpoint_not_allowed" }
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
 *  redirect URI the org admin must register at their IdP, and the TXT host so the page never hardcodes it. A SAML
 *  connection carries no secret, but any private key a plugin-shaped row might hold is dropped the same way (§2). */
export function presentConnection(row: Record<string, any>, links: number, linkCallbackUrl?: string) {
  const { oidcConfig, samlConfig, ...rest } = row
  const oidc = oidcConfig ? JSON.parse(oidcConfig) : null
  const saml: SAMLConfig | null = samlConfig ? withoutPrivateKeys(JSON.parse(samlConfig)) : null
  return { ...rest, protocol: saml ? "saml" : "oidc", links, txtHost: `_noovoleum-auth.${row.domain}`,
    ...(linkCallbackUrl && !saml ? { linkCallbackUrl } : {}),
    ...(oidc ? { oidcConfig: { ...oidc, clientSecret: undefined } } : { oidcConfig: null }),
    samlConfig: saml,
    ...(saml ? { saml: { spEntityId: saml.issuer, acsUrl: spAcsUrl(saml), idpEntityId: samlIdpEntityId(saml), ssoUrl: saml.entryPoint } } : {}) }
}

// ---- §2 / §4 / §6.3: SAML connections ------------------------------------------------------------------------------
// The stored samlConfig is the plugin's own shape (SAMLConfig, what /sso/register writes and the ACS reads back). Our
// SP metadata is stored with it, so the SP entity ID and the ACS are pinned to the Better Auth mount (`issuer`, the
// same base the link callback lesson taught) whatever host a request arrives on, and the public metadata route, the
// download route and the ACS validation all read the one stored document.
const SAML_POST = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
const SAML_REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
/** A persistent NameID: the link is keyed by it, so it must not be an address that can change. */
export const SAML_NAMEID_FORMAT = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent"
export const SAML_KEYS = ["metadataUrl", "metadataXml", "idpEntityId", "ssoUrl", "certificate"]
export const OIDC_KEYS = ["discoveryUrl", "clientId", "clientSecret", "pkce"]
const xmlAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")

/** §4: a SAML connection's own SP entity ID (never the IdP's issuer) and its ACS, on the Better Auth mount. */
export function samlServiceProvider(providerId: string) {
  const entityId = `${issuer}/sso/saml2/sp/metadata?providerId=${providerId}`
  const acsUrl = `${issuer}/sso/saml2/sp/acs/${providerId}`
  const metadata = `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${xmlAttr(entityId)}">`
    + `<md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">`
    + `<md:NameIDFormat>${SAML_NAMEID_FORMAT}</md:NameIDFormat>`
    + `<md:AssertionConsumerService Binding="${SAML_POST}" Location="${xmlAttr(acsUrl)}" index="0" isDefault="true"/>`
    + `</md:SPSSODescriptor></md:EntityDescriptor>`
  return { entityId, acsUrl, metadata }
}

/** Attribute of a single-element metadata field, whether the parser extracted one value or several. */
const firstString = (v: unknown): string | undefined => Array.isArray(v)
  ? v.find((x): x is string => typeof x === "string" && x.length > 0)
  : typeof v === "string" && v ? v : undefined
const normalizePem = (key: unknown) => {
  if (!key) return key
  return `${String(key).split("\n").map((line) => line.trim()).join("\n").trim()}\n`
}
const certBody = (c: string) => c.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, "")
/** The plugin's algorithms.onDeprecated: "reject" list for signed messages (SHA-1 refused). */
const SAML_SIGNATURE_ALGORITHMS = [
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", "http://www.w3.org/2001/04/xmldsig-more#rsa-sha384",
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha512", "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256",
  "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384", "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha512",
]
const SAML_DIGEST_ALGORITHMS = [
  "http://www.w3.org/2001/04/xmlenc#sha256", "http://www.w3.org/2001/04/xmldsig-more#sha384",
  "http://www.w3.org/2001/04/xmlenc#sha512",
]
/** The plugin's own IdP construction (dist createIdP): metadata XML when stored, else the manual fields. */
const samlIdentityProvider = (cfg: SAMLConfig): any => {
  const idpData = (cfg.idpMetadata ?? {}) as Record<string, any>
  if (idpData.metadata) return saml.IdentityProvider({ metadata: idpData.metadata })
  const cert = idpData.cert ?? (cfg as Record<string, any>).cert
  const signingCert = cert === undefined ? undefined : (Array.isArray(cert) ? cert : [cert]).map((c: unknown) => normalizePem(c))
  return saml.IdentityProvider({
    entityID: idpData.entityID,
    singleSignOnService: idpData.singleSignOnService || [{ Binding: SAML_REDIRECT, Location: cfg.entryPoint }],
    signingCert,
    wantAuthnRequestsSigned: (cfg as Record<string, any>).authnRequestsSigned || false,
    isAssertionEncrypted: idpData.isAssertionEncrypted || false,
  })
}
/** The plugin's own SP construction shape (dist createSP); this server stores no SP private key. */
const samlServiceProviderEntity = (cfg: SAMLConfig): any => {
  const spData = (cfg.spMetadata ?? {}) as Record<string, any>
  return saml.ServiceProvider({
    metadata: spData.metadata,
    allowCreate: true,
    privateKey: normalizePem(spData.privateKey ?? (cfg as Record<string, any>).privateKey),
    privateKeyPass: spData.privateKeyPass,
    isAssertionEncrypted: spData.isAssertionEncrypted || false,
    encPrivateKey: normalizePem(spData.encPrivateKey),
    encPrivateKeyPass: spData.encPrivateKeyPass,
    clockDrifts: [-300_000, 300_000],
  })
}
const ssoService = (entityMeta: any, binding: string): string | undefined => {
  const value = entityMeta.getSingleSignOnService(binding)
  return typeof value === "string" && value ? value : undefined
}
const spTuple = (cfg: SAMLConfig) => {
  const spData = (cfg.spMetadata ?? {}) as Record<string, any>
  const fallback = {
    entityId: spData.entityID ?? cfg.issuer ?? null,
    acsUrls: [] as string[],
    nameIdFormat: (cfg as Record<string, any>).identifierFormat ?? null,
    wantAssertionsSigned: cfg.wantAssertionsSigned === true,
  }
  if (!spData.metadata) return fallback
  try {
    const sp = saml.ServiceProvider({ metadata: spData.metadata, allowCreate: true })
    const em = sp.entityMeta
    const rawAcs = em.meta?.assertionConsumerService
    const items = Array.isArray(rawAcs) ? rawAcs : rawAcs ? [rawAcs] : []
    const acsUrls = [...new Set(items
      .filter((item: any) => item && item.binding === SAML_POST && typeof item.location === "string" && item.location)
      .map((item: any) => item.location as string))].sort()
    if (!acsUrls.length) {
      const single = em.getAssertionConsumerService("post")
      for (const value of Array.isArray(single) ? single : [single]) if (typeof value === "string" && value) acsUrls.push(value)
      acsUrls.sort()
    }
    return {
      entityId: em.getEntityID() || spData.entityID || cfg.issuer || null,
      acsUrls,
      nameIdFormat: firstString(em.getNameIDFormat()) ?? (cfg as Record<string, any>).identifierFormat ?? null,
      wantAssertionsSigned: typeof em.isWantAssertionsSigned === "function" ? !!em.isWantAssertionsSigned() : cfg.wantAssertionsSigned === true,
    }
  } catch { return fallback }
}
/** Loopback http metadata/sign-in URLs are for a server on a loopback name; anything else must be https. */
export const entryPointUrl = (v: unknown): v is string => {
  if (typeof v !== "string") return false
  let u: URL
  try { u = new URL(v) } catch { return false }
  if (u.username || u.password) return false
  if (u.protocol === "https:") return true
  return localServer && u.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
}
const spAcsUrl = (cfg: SAMLConfig) => spTuple(cfg).acsUrls[0] ?? null
export const spMetadataXml = (samlConfig: string | null) => {
  try { return samlConfig ? (JSON.parse(samlConfig) as SAMLConfig).spMetadata?.metadata ?? null : null } catch { return null }
}
/** The IdP's effective entity ID, read through the same samlify parser the plugin uses at sign-in. */
export const samlIdpEntityId = (cfg: SAMLConfig): string | null => {
  try {
    const entityID = samlIdentityProvider(cfg).entityMeta.getEntityID()
    return typeof entityID === "string" && entityID ? entityID : null
  } catch { return null }
}
/** The signing certificate set the verifier uses, parsed by samlify: signing KeyDescriptor only, no encryption certs. */
export const samlSigningCerts = (cfg: Record<string, any>): string[] => {
  try {
    const certs = samlIdentityProvider(cfg as SAMLConfig).entityMeta.getX509Certificate("signing")
    const list = Array.isArray(certs) ? certs : certs ? [certs] : []
    return list.flatMap((c: unknown) => typeof c === "string" && c ? [certBody(c)] : []).filter(Boolean).sort()
  } catch { return [] }
}
/** §5: the full plugin identity tuple — IdP entity id, redirect and POST SSO locations, and our SP tuple
 *  (entity id, POST ACS URLs, NameID format, signed-assertion rule). Certificates rotate, so never part of it. */
export const connectionIdentity = (cfg: Record<string, any>, saml: boolean) => JSON.stringify(saml
  ? (() => {
      try {
        const idp = samlIdentityProvider(cfg as SAMLConfig).entityMeta
        const sp = spTuple(cfg as SAMLConfig)
        return [idp.getEntityID(), ssoService(idp, "redirect") ?? null, ssoService(idp, "post") ?? null,
          sp.entityId, sp.acsUrls, sp.nameIdFormat, sp.wantAssertionsSigned]
      } catch { return ["invalid"] }
    })()
  : ["issuer", "discoveryEndpoint", "authorizationEndpoint", "tokenEndpoint", "jwksEndpoint", "userInfoEndpoint", "clientId"].map((k) => cfg[k]))
const PRIVATE = ["privateKey", "privateKeyPass", "encPrivateKey", "encPrivateKeyPass"]
function withoutPrivateKeys(cfg: Record<string, any>): any {
  const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !PRIVATE.includes(k)))
  return { ...strip(cfg), ...(cfg.spMetadata ? { spMetadata: strip(cfg.spMetadata) } : {}), ...(cfg.idpMetadata ? { idpMetadata: strip(cfg.idpMetadata) } : {}) }
}
/** A pasted signing certificate (PEM or bare base64 DER) as PEM, or null when it is not one X.509 certificate. */
function pemCertificate(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const body = raw.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, "")
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null
  try { new X509Certificate(Buffer.from(body, "base64")) } catch { return null }
  return `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`
}
/** One metadata parse with samlify: comments and CDATA decoys are ignored and only signing KeyDescriptors count. */
function parseIdpMetadata(xml: string) {
  const entityMeta = saml.IdentityProvider({ metadata: xml }).entityMeta
  const entityID = typeof entityMeta.getEntityID() === "string" ? entityMeta.getEntityID().trim() : ""
  const redirect = ssoService(entityMeta, "redirect") ?? ""
  const post = ssoService(entityMeta, "post")
  const raw = entityMeta.getX509Certificate("signing")
  const rawList = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((c: unknown): c is string => typeof c === "string")
  const certs = rawList.map(pemCertificate).filter((c: string | null): c is string => !!c).sort()
  return { entityID, redirect, post, certs, certCount: rawList.length }
}

/** §2 / §6.3: IdP metadata (by URL, fetched once, or pasted XML) or a manual entity ID + SSO URL + signing
 *  certificate, mapped into the plugin's SAMLConfig. Fail closed: assertions must be signed (wantAssertionsSigned, and
 *  the stored SP metadata says so too), AuthnRequests are unsigned (no SP private key is ever stored), no IdP-initiated
 *  callback is configured. The plugin's own parser has the last word on whether the IdP side is usable. */
export async function completeSamlConfig(input: Record<string, unknown>, providerId: string): Promise<
  { ok: true; config: SAMLConfig; idpEntityId: string } | { ok: false; code: string }> {
  const fail = (code: string) => ({ ok: false as const, code })
  const { metadataUrl, metadataXml, idpEntityId, ssoUrl, certificate } = input
  const manual = idpEntityId !== undefined || ssoUrl !== undefined || certificate !== undefined
  if ([metadataUrl !== undefined, metadataXml !== undefined, manual].filter(Boolean).length !== 1) return fail("invalid_saml_source")
  let idpMetadata: SAMLConfig["idpMetadata"], entryPoint = ""
  if (manual) {
    if (typeof idpEntityId !== "string" || !idpEntityId.trim()) return fail("invalid_idp_entity_id")
    if (!entryPointUrl(ssoUrl)) return fail("invalid_sso_url")
    const certList = (Array.isArray(certificate) ? certificate : [certificate]).map(pemCertificate)
    if (!certList.length || certList.some((c) => !c)) return fail("invalid_certificate")
    const cert = certList.length === 1 ? certList[0]! : certList as string[]
    entryPoint = ssoUrl
    idpMetadata = { entityID: idpEntityId.trim(), cert, singleSignOnService: [{ Binding: SAML_REDIRECT, Location: ssoUrl }] }
  } else {
    let xml = metadataXml
    if (metadataUrl !== undefined) {
      if (!entryPointUrl(metadataUrl) || !publicName(metadataUrl)) return fail("invalid_metadata_url")
      const res = await providerFetch(metadataUrl, {}, DEFAULT_MAX_SAML_METADATA_SIZE)
      if (!res.ok) return fail(res.status === 413 ? "invalid_saml_metadata" : "metadata_fetch_failed")
      xml = await res.text()
    }
    if (typeof xml !== "string" || !xml.trim() || Buffer.byteLength(xml) > DEFAULT_MAX_SAML_METADATA_SIZE) return fail("invalid_saml_metadata")
    let parsed: ReturnType<typeof parseIdpMetadata>
    try { parsed = parseIdpMetadata(xml) } catch { return fail("saml_metadata_incomplete") }
    // Sign-in sends the AuthnRequest by redirect; a document without that service or a signing certificate cannot work.
    if (!parsed.redirect || !parsed.certCount) return fail("saml_metadata_incomplete")
    if (!parsed.entityID) return fail("invalid_saml_metadata")
    if (!entryPointUrl(parsed.redirect) || (parsed.post !== undefined && !entryPointUrl(parsed.post))) return fail("invalid_saml_metadata")
    if (parsed.certs.length !== parsed.certCount) return fail("invalid_saml_metadata")
    entryPoint = parsed.redirect
    idpMetadata = {
      entityID: parsed.entityID,
      cert: parsed.certs.length === 1 ? parsed.certs[0] : parsed.certs,
      singleSignOnService: [
        { Binding: SAML_REDIRECT, Location: parsed.redirect },
        ...(parsed.post ? [{ Binding: SAML_POST, Location: parsed.post }] : []),
      ],
    }
  }
  const sp = samlServiceProvider(providerId)
  const config: SAMLConfig = {
    issuer: sp.entityId, entryPoint, idpMetadata, spMetadata: { metadata: sp.metadata },
    wantAssertionsSigned: true, authnRequestsSigned: false, identifierFormat: SAML_NAMEID_FORMAT,
  }
  const entity = samlIdpEntityId(config)
  let signed = false
  try { signed = deriveSAMLServiceProviderPolicy(config).wantAssertionsSigned } catch { /* refused below */ }
  if (!entity || !signed) return fail("invalid_saml_metadata")
  return { ok: true, config, idpEntityId: entity }
}

export async function linkCount(c: Reader, providerId: string): Promise<number> {
  return Number((await c.query<{ n: string }>(`select count(*) n from account where "providerId"=$1`, [providerId])).rows[0]?.n ?? 0)
}

// ---- §3 row 2 / §5: the signed-in link flow -----------------------------------------------------------------------
// The IdP round trip has no row of ours to resume from, so the state is a self-contained HMAC carrier binding the
// callback to this session, this user, this row and the exact stored config the authorization was built against.
// The PKCE verifier never travels: it is derived from the signed body, so intercepting code+state buys nothing
// (review F3/F8) and the state carries no ids a third-party IdP could read beyond the config hash.
export type LinkState = { v: 1; purpose: "link"; providerId: string; rowId: string; userId: string; sessionId: string; cfgHash: string; nonce: string; at: number }
const LINK_STATE_TTL_MS = 10 * 60_000
/** §5: sha256 of the stored protocol config text as stored, so any edit of the connection changes what a pending link expects. */
export const configHash = (oidcConfig: string) => createHash("sha256").update(oidcConfig).digest("hex")
// Labelled key derivations: the cookie-signing secret never signs state directly (F8), and the PKCE verifier is
// recomputed from the signed body instead of riding in it (F3).
const linkStateKey = (secret: string) => createHmac("sha256", secret).update("noov:sso-link-state").digest()
const linkVerifier = (secret: string, body: string) => createHmac("sha256", secret).update(`noov:sso-link-pkce.${body}`).digest("base64url")
export function beginLink(secret: string, input: { providerId: string; rowId: string; userId: string; sessionId: string; cfgHash: string }, now = Date.now()) {
  const nonce = randomBytes(32).toString("base64url")
  const payload: LinkState = { v: 1, purpose: "link", ...input, nonce, at: now }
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
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.v !== 1 || payload.purpose !== "link"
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
  try { jwks = createRemoteJWKSet(new URL(input.jwksEndpoint), { [customFetch]: providerFetch }) } catch { return null }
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


// ---- §3 row 2 / §6.3: the signed-in link flow for SAML connections -----------------------------------------------
/** The link outcome lands on the same console page as the OIDC link callback. */
export const linkReturn = (sso: string) => new Response(null, {
  status: 302,
  headers: { location: `${origin}/account/security?sso=${encodeURIComponent(sso)}`, "cache-control": "no-store" },
})

/** Start an HTTP-Redirect AuthnRequest for a signed-in link; RelayState carries the row-bound state carrier. */
export function samlLinkRequest(cfg: SAMLConfig, relayState: string): { url: string; id: string } {
  const request = samlServiceProviderEntity(cfg).createLoginRequest(samlIdentityProvider(cfg), "redirect", { relayState })
  if (!request || typeof request.context !== "string" || typeof request.id !== "string" || !request.id)
    throw new Error("saml_login_request_failed")
  return { url: request.context, id: request.id }
}

const SAML_ASSERTION_NS = "urn:oasis:names:tc:SAML:2.0:assertion"
const SAML_PROTOCOL_NS = "urn:oasis:names:tc:SAML:2.0:protocol"
const XML_SIGNATURE_NS = "http://www.w3.org/2000/09/xmldsig#"
/** The plugin's assertion-signature check: the sole plaintext Assertion itself must carry the verified signature. */
function verifyAssertionSignature(samlContent: string, idp: any): { assertionId: string; nameIdFormat: string | null } {
  const document: any = new DOMParser({ onError: (_level: any, message: string) => { throw new Error(message) } } as any)
    .parseFromString(samlContent, "text/xml")
  const response = document?.documentElement
  if (!response || response.localName !== "Response" || response.namespaceURI !== SAML_PROTOCOL_NS) throw new Error("saml")
  const assertions = Array.from(response.childNodes as ArrayLike<any>).filter((node: any) =>
    node.nodeType === 1 && node.localName === "Assertion" && node.namespaceURI === SAML_ASSERTION_NS)
  const assertion: any = assertions[0]
  if (assertions.length !== 1 || !assertion) throw new Error("saml")
  const signatures = Array.from(assertion.childNodes as ArrayLike<any>).filter((node: any) =>
    node.nodeType === 1 && node.localName === "Signature" && node.namespaceURI === XML_SIGNATURE_NS)
  const signatureNode: any = signatures[0]
  if (signatures.length !== 1 || !signatureNode) throw new Error("assertion_signature")
  for (const node of Array.from(response.childNodes as ArrayLike<any>))
    if (node.nodeType === 1 && node.localName === "Signature") response.removeChild(node)
  const assertionId = assertion.getAttribute("ID")
  if (!assertionId) throw new Error("assertion_signature")
  const signedInfo = Array.from(signatureNode.childNodes as ArrayLike<any>)
    .find((node: any) => node.nodeType === 1 && node.localName === "SignedInfo")
  const signatureMethod = signedInfo && Array.from(signedInfo.childNodes as ArrayLike<any>)
    .find((node: any) => node.nodeType === 1 && node.localName === "SignatureMethod")?.getAttribute("Algorithm")
  if (!signedInfo || !SAML_SIGNATURE_ALGORITHMS.includes(signatureMethod ?? "")) throw new Error("assertion_signature")
  for (const reference of Array.from(signedInfo.childNodes as ArrayLike<any>).filter((node: any) => node.nodeType === 1 && node.localName === "Reference")) {
    for (const digest of Array.from(reference.childNodes as ArrayLike<any>).filter((node: any) => node.nodeType === 1 && node.localName === "DigestMethod")) {
      if (!SAML_DIGEST_ALGORITHMS.includes(digest.getAttribute("Algorithm") ?? "")) throw new Error("assertion_signature")
    }
  }
  const [verified, authenticated] = saml.SamlLib.verifySignature(String(document.toString()), {
    metadata: idp.entityMeta, signatureAlgorithm: idp.entitySetting?.requestSignatureAlgorithm,
  })
  if (!verified || !authenticated) throw new Error("assertion_signature")
  const root: any = new DOMParser().parseFromString(authenticated, "text/xml").documentElement
  if (!root || root.localName !== "Assertion" || root.namespaceURI !== SAML_ASSERTION_NS || root.getAttribute("ID") !== assertionId)
    throw new Error("assertion_signature")
  // The verified assertion's own NameID@Format: the plugin extracts only the text value, so read the attribute here.
  const subject = Array.from(root.childNodes as ArrayLike<any>)
    .find((node: any) => node.nodeType === 1 && node.localName === "Subject" && node.namespaceURI === SAML_ASSERTION_NS)
  const nameIdNode = subject && Array.from(subject.childNodes as ArrayLike<any>)
    .find((node: any) => node.nodeType === 1 && node.localName === "NameID" && node.namespaceURI === SAML_ASSERTION_NS)
  return { assertionId, nameIdFormat: nameIdNode?.getAttribute("Format") ?? null }
}

/** §3 row 2 / §6.3: the SAML ACS accepts unauthenticated POSTs, so its body is capped while streaming. */
const SAML_ACS_MAX_BODY = 1024 * 1024
/** The ACS refusal for a body over the cap: a non-null 400 so the unread body is not handed to Better Auth. */
const acsTooLarge = () => Response.json({ error: "invalid_request", code: "invalid_request" },
  { status: 400, headers: { "cache-control": "no-store" } })

/**
 * Intercepts an ACS POST only when its InResponseTo names a link-purpose outstanding request (verification row
 * saml-authn-request:<id>). Returns null for sign-in responses so the plugin's own ACS handles them unchanged.
 */
export async function trySamlLinkAcs(request: Request, secret: string,
  liveSession: () => Promise<{ userId: string; sessionId: string } | null>): Promise<Response | null> {
  if (request.method !== "POST") return null
  const path = new URL(request.url).pathname
  const match = /^\/api\/auth\/sso\/saml2\/sp\/acs\/([^/]+)$/.exec(path)
  if (!match) return null
  let providerId: string
  try { providerId = decodeURIComponent(match[1]!) } catch { return null }
  // Cap the body before parsing or handing the request on: sign-in and link ACS posts share this ceiling.
  const read = await readCapped(request.clone().body, SAML_ACS_MAX_BODY)
  if (!read.ok) return read.reason === "too_large" ? acsTooLarge() : null
  const text = read.text
  let SAMLResponse: unknown, RelayState: unknown
  try {
    if ((request.headers.get("content-type") ?? "").includes("application/json")) {
      const body = JSON.parse(text) as Record<string, unknown>
      SAMLResponse = body?.SAMLResponse
      RelayState = body?.RelayState
    } else {
      const form = new URLSearchParams(text)
      SAMLResponse = form.get("SAMLResponse")
      RelayState = form.get("RelayState")
    }
  } catch { return null }
  if (typeof SAMLResponse !== "string" || !SAMLResponse) return null
  let xml: string
  try { xml = Buffer.from(SAMLResponse.replace(/\s+/g, ""), "base64").toString("utf8") } catch { return null }
  if (!xml.includes("<")) return null
  const ids = [...new Set([...xml.matchAll(/InResponseTo\s*=\s*(?:"([^"]+)"|'([^']+)')/g)]
    .map((m) => m[1] ?? m[2]).filter((v): v is string => !!v))].slice(0, 8)
  if (!ids.length) return null
  const rows = (await pool.query<{ identifier: string; value: string }>(
    `select identifier, value from verification where identifier = any($1::text[])`, [ids.map((id) => `saml-authn-request:${id}`)])).rows
  let found: { requestId: string; record: Record<string, any> } | null = null
  for (const row of rows) {
    let record: any
    try { record = JSON.parse(row.value) } catch { continue }
    if (!record || typeof record !== "object" || record.purpose !== "link" || typeof record.linkState !== "string") continue
    found = { requestId: row.identifier.slice("saml-authn-request:".length), record }
    break
  }
  if (!found) return null
  return completeSamlLinkAcs({
    providerId, requestId: found.requestId, record: found.record, SAMLResponse,
    relayState: typeof RelayState === "string" ? RelayState : null, secret, liveSession,
  })
}

async function completeSamlLinkAcs(input: {
  providerId: string; requestId: string; record: Record<string, any>; SAMLResponse: string
  relayState: string | null; secret: string; liveSession: () => Promise<{ userId: string; sessionId: string } | null>
}): Promise<Response> {
  const { providerId, requestId, record, SAMLResponse, relayState, secret, liveSession } = input
  const parsedState = readLinkState(secret, typeof record.linkState === "string" ? record.linkState : null)
  if (!parsedState.ok) return linkReturn(parsedState.code)
  const link = parsedState.payload
  if (record.id !== requestId || record.providerId !== providerId || link.providerId !== providerId) return linkReturn("invalid_state")
  if (relayState && relayState !== record.linkState) return linkReturn("invalid_state")
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now()) return linkReturn("expired_state")
  // §3 row 2: the callback belongs to the session that started the link. The browser's Lax cookie may be absent on the
  // cross-site POST; when it is present it must be that session, and either way the session row must still be live.
  const live = await liveSession()
  if (live && (live.userId !== link.userId || live.sessionId !== link.sessionId)) return linkReturn("session_changed")
  if (!await activeUser(link.userId)) return linkReturn("unauthorized")
  const session = (await pool.query<{ userId: string }>(
    `select "userId" from session where id=$1 and "expiresAt" > now()`, [link.sessionId])).rows[0]
  if (!session || session.userId !== link.userId) return linkReturn("unauthorized")
  const user = (await pool.query<{ email: string }>(`select email from "user" where id=$1`, [link.userId])).rows[0]
  if (!user?.email) return linkReturn("unauthorized")
  // §5: the same stored row and config the request was built against: id, verified domain and config hash together.
  const prov = (await pool.query<{ id: string; organizationId: string; domain: string; domainVerified: boolean; samlConfig: string | null }>(
    `select id, "organizationId", domain, "domainVerified", "samlConfig" from "ssoProvider" where "providerId"=$1`, [providerId])).rows[0]
  if (!prov?.samlConfig || prov.id !== link.rowId || prov.domainVerified !== true || configHash(prov.samlConfig) !== link.cfgHash)
    return linkReturn("sso_provider_changed")
  let cfg: SAMLConfig
  try {
    const parsed = JSON.parse(prov.samlConfig)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid")
    cfg = parsed as SAMLConfig
  } catch { return linkReturn("sso_provider_changed") }
  let idp: any
  let parsed: any
  try {
    const sp = samlServiceProviderEntity(cfg)
    idp = samlIdentityProvider(cfg)
    parsed = await sp.parseLoginResponse(idp, "post",
      { body: { SAMLResponse, ...(relayState ? { RelayState: relayState } : {}) } }, { inResponseTo: requestId })
    validateSAMLTimestamp(parsed?.extract?.conditions, { clockSkew: 300_000, requireTimestamps: true })
  } catch { return linkReturn("saml_error") }
  let assertionId: string, nameIdFormat: string | null
  try { ({ assertionId, nameIdFormat } = verifyAssertionSignature(parsed.samlContent, idp)) } catch { return linkReturn("invalid_saml_response") }
  const extract = (parsed.extract ?? {}) as Record<string, any>
  const nameId = typeof extract.nameID === "string" ? extract.nameID : ""
  if (!nameId) return linkReturn("invalid_saml_response")
  // §3 row 2: the link is keyed by the NameID; a transient or unspecified one would be reissued as a different value
  // on the next sign-in, poisoning the link. Only the configured persistent format may bind an account.
  if (nameIdFormat !== SAML_NAMEID_FORMAT) return linkReturn("invalid_nameid_format")
  const mapping = (cfg as Record<string, any>).mapping ?? {}
  const emailKey = typeof mapping.email === "string" && mapping.email ? mapping.email : "email"
  const rawEmail = extract.attributes?.[emailKey]
  const assertionEmail = Array.isArray(rawEmail) ? rawEmail[0] : rawEmail
  // §3: SAML assertions carry no email_verified claim; the bind requires the assertion's address to be the account's
  // own and the connection's domain (checked again under the lock), and treats it as verified per §3 row 5.
  if (typeof assertionEmail !== "string" || !assertionEmail || assertionEmail.toLowerCase() !== user.email.toLowerCase())
    return linkReturn("email_not_verified")
  return asActor({ actor: `user:${link.userId}`, userId: link.userId, op: "engine:POST:/v1/engine/sso/link/saml/acs" }, async () => {
    const c = await pool.connect()
    try {
      await c.query("begin")
      await c.query(`select revision from acl_revision where one for update`)
      const done = async (response: Response) => { await c.query("commit"); return response }
      // The session was checked before the parse and the lock wait; recheck it under acl_revision with
      // clock_timestamp() (now() is the transaction start) so a deletion that committed while we waited refuses.
      const current = (await c.query<{ userId: string }>(
        `select "userId" from session where id=$1 and "expiresAt" > clock_timestamp()`, [link.sessionId])).rows[0]
      if (!current || current.userId !== link.userId) return done(linkReturn("unauthorized"))
      const locked = (await c.query<{ id: string; organizationId: string; domain: string; domainVerified: boolean; samlConfig: string | null }>(
        `update "ssoProvider" set "providerId"=$1 where "providerId"=$1 returning *`, [providerId])).rows[0]
      if (!locked?.samlConfig || locked.id !== link.rowId || locked.domainVerified !== true || configHash(locked.samlConfig) !== link.cfgHash)
        return done(linkReturn("sso_provider_changed"))
      const consumed = await c.query(`delete from verification where identifier=$1 and "expiresAt" > clock_timestamp() returning value`,
        [`saml-authn-request:${requestId}`])
      if (!consumed.rowCount) return done(linkReturn("invalid_saml_response"))
      const domain = (user.email.split("@")[1] ?? "").toLowerCase()
      if (domain !== locked.domain) return done(linkReturn("email_domain_mismatch"))
      // Shared replay store with the plugin's SAML sign-in (saml-used-assertion:<id>); the transaction holds
      // acl_revision, so the "not exists + insert" check cannot race another link bind. Checked before the
      // account-policy refusals, like the plugin's pipeline.
      const replay = await c.query(
        `insert into verification(id, identifier, value, "expiresAt", "createdAt", "updatedAt")
         select $1,$2,$3,clock_timestamp()+interval '10 minutes',now(),now()
         where not exists (select 1 from verification where identifier=$2) returning id`,
        [randomUUID(), `saml-used-assertion:${assertionId}`,
          JSON.stringify({ assertionId, providerId, usedAt: Date.now() })])
      if (!replay.rowCount) return done(linkReturn("replay_detected"))
      const existing = (await c.query<{ userId: string }>(
        `select "userId" from account where "providerId"=$1 and "accountId"=$2`, [providerId, nameId])).rows[0]
      if (existing) return done(linkReturn(existing.userId === link.userId ? "linked" : "account_taken"))
      if ((await c.query(`select 1 from account where "providerId"=$1 and "userId"=$2`, [providerId, link.userId])).rowCount)
        return done(linkReturn("link_conflict"))
      await c.query(
        `insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1,$2,$3,$4,now(),now())`,
        [randomUUID(), nameId, providerId, link.userId])
      await c.query(`update "user" set "emailVerified"=true, "updatedAt"=now() where id=$1 and "emailVerified" is distinct from true`, [link.userId])
      await writeAudit(c, `user:${link.userId}`, "sso.connection.linked",
        { providerId, organizationId: locked.organizationId, accountSubject: nameId })
      return done(linkReturn("linked"))
    } catch (e) {
      await c.query("rollback").catch(() => {})
      throw e
    } finally { c.release() }
  })
}
