// Generates contract/routes.json (CONSOLE §5). Run: bun contract/build/routes.ts   (CI fails on any diff.)
//
// Sources, in order: the pinned provider's endpoint table (server/auth.ts `auth.api`, every optional sign-in plugin
// switched on so the table does not depend on the caller's env), its `disabledPaths` (plus the open-api plugin's
// disableDefaultReference, which removes /reference the same way), the public listener's own routes
// (`router.add` in server/main.ts), the typed /v1 API (shared/api.ts) and the engine's dispatch (server/engine.ts,
// listed by hand below: it is not statically routable), and the static/SPA shell (`GET /*`, HttpStaticServer with
// spa: true; asserted present). Not inventoried: the loopback-only installer listener.
//
// Every row gets exactly one class from the table below. A route with no entry, a table entry that matches nothing,
// a disabledPaths entry the provider no longer ships, or a public-alias row the bridge would not serve under /auth/*
// each stop the run with exit 1, so a new route has to be classified deliberately.
import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEngineRoute } from "./engine-dispatch.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const CLASSES = ["public-canonical", "public-alias", "server-only", "public-v1", "disabled"] as const
type Class = (typeof CLASSES)[number]
type Row = { path: string; method: string; class: Class }

// ---- 1. provider table -------------------------------------------------------------------------------
// Dummy values, assigned (not defaulted) so CI, a laptop and any shell see the same configuration. The endpoint
// table does not depend on any of their values; the secret is random only to keep a credential-looking literal out
// of the file (the proofs do the same).
Object.assign(process.env, {
  BETTER_AUTH_URL: "https://auth.localhost", ISSUER: "https://auth.localhost/api/auth",
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
  DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused", DB_POOL_MAX: "2", ID_TOKEN_ALG: "ES256",
  AUTH_EMAIL_FROM: "noreply@auth.localhost", // email codes + magic links
  GOOGLE_CLIENT_ID: "routes-google", GOOGLE_CLIENT_SECRET: "routes-google-secret", // social links
  MICROSOFT_CLIENT_ID: "routes-microsoft", MICROSOFT_CLIENT_SECRET: "routes-microsoft-secret", MICROSOFT_TENANT_ID: "routes-tenant",
  // No federation issuer: genericOAuth adds no route of its own (it shares /sign-in/social and /callback/:id) and would
  // fetch its discovery document at import.
  ZITADEL_ISSUER: "", AUTHENTIK_ISSUER: "", // blank = off, whatever the shell or a .env file says
  RESOURCES: "https://app.localhost",
})
const { auth } = await import("../../server/auth.ts")
type ProviderEndpoint = { path: string; options?: { method?: string | string[]; metadata?: { SERVER_ONLY?: boolean } } }
const provider = Object.values(auth.api as Record<string, ProviderEndpoint>).filter((e) => typeof e?.path === "string")
const disabled = new Set((auth.options as { disabledPaths?: string[] }).disabledPaths ?? [])
// The open-api plugin drops its /reference page through its own option (server/auth.ts disableDefaultReference),
// outside disabledPaths; on the wire it is a 404 like any disabled path.
const plugins = (auth.options as { plugins: { id: string; options?: Record<string, unknown> }[] }).plugins
if (plugins.find((p) => p.id === "open-api")?.options?.disableDefaultReference === true) disabled.add("/reference")
const methodsOf = (e: ProviderEndpoint) => (Array.isArray(e.options?.method) ? e.options.method : [e.options?.method ?? "GET"])

// ---- 2. the bridge's own rules and routes (server/main.ts) -------------------------------------------
const INSTALLER = "const Installer = HttpRouter.use"
const mainSource = readFileSync(join(root, "server/main.ts"), "utf8")
if (!mainSource.includes(INSTALLER)) throw new Error(`server/main.ts: ${INSTALLER} marker missing (the loopback installer listener is cut off after it)`)
const main = mainSource.split(INSTALLER)[0]!
const between = (from: string, to: string) => {
  const a = main.indexOf(from), b = main.indexOf(to, a)
  if (a < 0 || b < 0) throw new Error(`server/main.ts: expected ${from} … ${to}`)
  return main.slice(a, b)
}
// The alias rule the bridge enforces, evaluated from its own source so the two cannot drift (its two parameter type
// annotations are the only TypeScript in that slice; strip exactly them).
const aliasSource = between("const PUBLIC_ALIAS = ", "const json = ").replace(/\((\w+): string, (\w+): string\)/, "($1, $2)")
const isPublicAlias = new Function(`${aliasSource}\nreturn isPublicAlias`)() as (p: string, method: string) => boolean
const bridge = [...main.matchAll(/router\.add\("([A-Z]+|\*)",\s*"([^"]+)"/g)].map((m) => ({ method: m[1]!, path: m[2]! }))
const metadata = [...between("const METADATA = new Map", "const metadataResponse = ").matchAll(/\["(\/[^"]+)"/g)].map((m) => ({ method: "GET", path: m[1]! }))
if (!metadata.length) throw new Error("server/main.ts: METADATA map not found")

// ---- 3. the typed /v1 API (shared/api.ts) ------------------------------------------------------------
const { Api } = await import("../../shared/api.ts")
const typed = Object.values((Api as { groups: Record<string, { endpoints: Record<string, { method: string; path: string }> | { method: string; path: string }[] }> }).groups)
  .flatMap((g) => Object.values(g.endpoints)).map((e) => ({ method: e.method, path: e.path }))

// ---- 4. classification table -------------------------------------------------------------------------
// Provider routes (`/api/auth` + the provider path). The first matching rule wins. A SERVER_ONLY endpoint is not
// mounted on the provider's HTTP router at all (server-side API only); `server-only` is the nearest CONSOLE §5 class.
// The last rule is the default for a provider route the alias rule does not allow: canonical host only. A provider
// upgrade that adds routes therefore shows up as new `public-canonical` rows in the CI diff, to be reviewed there.
const PROVIDER: [Class, (p: string, method: string) => boolean][] = [
  ["disabled", (p) => disabled.has(p)],
  ["server-only", (p) => provider.some((e) => e.path === p && e.options?.metadata?.SERVER_ONLY)],
  ["public-alias", (p, method) => isPublicAlias(p, method)],
  ["public-canonical", () => true],
]
// Our routes: exact `METHOD path` keys (the concrete rows behind the bridge's `*` patterns included).
const OURS: Record<string, Class> = {
  "GET /api/auth/jwks": "public-canonical", // our key table in front of the provider's /jwks
  // The four metadata URLs the bridge owns (server/main.ts METADATA; OIDC-PARITY §2.3), in front of the provider's.
  "GET /api/auth/.well-known/openid-configuration": "public-canonical", "GET /.well-known/openid-configuration": "public-canonical",
  "GET /api/auth/.well-known/oauth-authorization-server": "public-canonical", "GET /.well-known/oauth-authorization-server/api/auth": "public-canonical",
  "GET /v1/openapi.json": "public-canonical", // HttpApiBuilder openapiPath (server/main.ts; the key follows that option)
  // Public, signed-query pages of the sign-in flow; no session.
  "GET /v1/sign-in/cancel": "public-canonical",
  "GET /v1/consent-context": "public-v1", // the consent page's facts: session + signed offer, canonical host only
  "GET /v1/setup": "public-canonical", "POST /v1/setup": "public-canonical", "POST /v1/setup/check": "public-canonical", // first-time setup, canonical host only
  // The MCP host only; 404 on every other host, and off without MCP_RESOURCE (contract/designs/auth-mcp.md rule 2).
  "POST /mcp": "public-canonical", "GET /.well-known/oauth-protected-resource/mcp": "public-canonical",
  "POST /v1/mcp/connections": "public-v1", // the consent page's one confirmation: session + step-up proof
  "GET /v1/mcp/connections": "public-v1", "DELETE /v1/mcp/connections/:id": "public-v1", // the caller's own connections: session
  "GET /v1/mcp/proposals": "public-v1", // what agents ask the caller to approve: session
  "POST /v1/mcp/proposals/:id": "public-v1", // the caller's yes or no: session, and a step-up proof for a yes
  "GET /v1/mcp/limits/:orgId": "public-v1", // organization policy administrators only
  "POST /v1/mcp/limits/:orgId/:app": "public-v1", "PUT /v1/mcp/limits/:orgId/:app": "public-v1",
  "GET /v1/mcp/asks": "public-v1", // what the caller chose to be asked about: session
  "POST /v1/mcp/asks/:app": "public-v1", // one app's actions, asked through the caller's own connections: session
  "PUT /v1/mcp/asks/:app": "public-v1", // the caller's changes for one app: session, and a step-up proof to be asked less
  "GET /docs": "public-canonical", // 302 to the developer docs
  "GET /healthz": "server-only", // kubelet probe
  // Cookie-session console routes.
  "GET /v1/meta": "public-v1",
  "GET /v1/me": "public-v1", "GET /v1/me/apps/overview": "public-v1", "GET /v1/me/apps": "public-v1", "GET /v1/apps": "public-v1",
  "GET /v1/orgs/:orgId/ceiling": "public-v1", "PUT /v1/orgs/:orgId/ceiling": "public-v1",
  "GET /v1/audit": "public-v1", "GET /v1/orgs/:orgId/audit": "public-v1",
  "GET /v1/audit/export": "public-v1", "POST /v1/audit/export": "public-v1",
  "GET /v1/orgs/:orgId/audit/export": "public-v1", "POST /v1/orgs/:orgId/audit/export": "public-v1",
  "GET /v1/admin/overview": "public-v1", // F3a Platform overview (auth:platform:read)
  "GET /v1/me/orgs": "public-v1", "GET /v1/orgs/:id": "public-v1", // bearer user access token
  "POST /v1/step-up/email-code": "public-v1", "POST /v1/step-up/passkey": "public-v1", "POST /v1/step-up/pin": "public-v1",
  "GET /v1/developer/docs/*": "public-v1", "GET /v1/developer/design/*": "public-v1", // session + that build's developer capability, file by file (server/developer.ts)
  // Machine tokens: the app's own backend only (CONSOLE §5 server-only; GET /v1/apps/:app is the same bearer).
  "PUT /v1/apps/:app": "server-only", "GET /v1/apps/:app": "server-only",
  "GET /v1/apps/:app/directory": "server-only",
  "POST /v1/decisions": "server-only", "POST /v1/sessions/:sid/end": "server-only",
  "GET /v1/engine/changes": "server-only", "POST /v1/engine/authorization": "server-only",
  // Engine (console, cookie session + Origin check): server/engine.ts dispatch under the bridge's `* /v1/engine/*`.
  "GET /v1/engine/apps": "public-v1",
  "GET /v1/engine/apps/:app": "public-v1", "POST /v1/engine/apps/:app": "public-v1", "PATCH /v1/engine/apps/:app": "public-v1",
  "GET /v1/engine/apps/:app/usage": "public-v1",
  "POST /v1/engine/apps/:app/pull": "public-v1", "POST /v1/engine/apps/:app/pull/apply": "public-v1", "PUT /v1/engine/apps/:app/custom-permissions": "public-v1",
  "POST /v1/engine/apps/:app/rotate-secret": "public-v1", "POST /v1/engine/apps/:app/revoke-old": "public-v1",
  "POST /v1/engine/apps/:app/agent-clients": "public-v1", "PATCH /v1/engine/apps/:app/agent-clients/:clientId": "public-v1",
  "POST /v1/engine/apps/:app/agent-clients/:clientId/disable": "public-v1",
  "GET /v1/engine/apps/:app/icon": "public-v1", "PUT /v1/engine/apps/:app/icon": "public-v1", "DELETE /v1/engine/apps/:app/icon": "public-v1",
  "GET /v1/engine/system": "public-v1", "POST /v1/engine/system/key-rotation-requests": "public-v1",
  "GET /v1/engine/sessions": "public-v1", "GET /v1/engine/sessions/:sid": "public-v1", "POST /v1/engine/sessions/:sid/end": "public-v1",
  "GET /v1/engine/settings": "public-v1", "PATCH /v1/engine/settings": "public-v1",
  // SSO connections (§5: only these routes write connections; the plugin's own are refused) + the signed-in link flow.
  "GET /v1/engine/sso/connections": "public-v1", "POST /v1/engine/sso/connections": "public-v1",
  "GET /v1/engine/sso/connections/:providerId": "public-v1", "POST /v1/engine/sso/connections/:providerId": "public-v1",
  "POST /v1/engine/sso/connections/:providerId/challenge": "public-v1", "POST /v1/engine/sso/connections/:providerId/verify": "public-v1",
  "POST /v1/engine/sso/connections/:providerId/delete": "public-v1", "GET /v1/engine/sso/connections/:providerId/sp-metadata": "public-v1",
  "POST /v1/engine/sso/link": "public-v1", "GET /v1/engine/sso/link/callback": "public-v1",
  "PATCH /v1/engine/me": "public-v1", "GET /v1/engine/me/avatar": "public-v1", "PUT /v1/engine/me/avatar": "public-v1", "DELETE /v1/engine/me/avatar": "public-v1",
  "GET /v1/engine/me/sessions": "public-v1", "POST /v1/engine/me/sessions/:id/end": "public-v1",
  "GET /v1/engine/orgs/:id/avatar": "public-v1", "PUT /v1/engine/orgs/:id/avatar": "public-v1", "DELETE /v1/engine/orgs/:id/avatar": "public-v1",
  "GET /v1/engine/users": "public-v1", "POST /v1/engine/users": "public-v1", "GET /v1/engine/users/:id": "public-v1", "PATCH /v1/engine/users/:id": "public-v1",
  "GET /v1/engine/users/:id/avatar": "public-v1",
  "POST /v1/engine/users/:id/sessions/:sid": "public-v1", "PATCH /v1/engine/users/:id/developer": "public-v1",
  "POST /v1/engine/users/:id/delete": "public-v1", "POST /v1/engine/users/:id/restore": "public-v1",
  "GET /v1/engine/staff": "public-v1", "PATCH /v1/engine/staff/:id": "public-v1", // F3b Platform staff (CONSOLE §2 page 6)
  "GET /v1/engine/elevation-requests": "public-v1", "POST /v1/engine/elevation-requests": "public-v1",
  "POST /v1/engine/elevation-requests/:id/approve": "public-v1", "POST /v1/engine/elevation-requests/:id/deny": "public-v1",
  "POST /v1/engine/elevation-requests/:id/cancel": "public-v1", // AUTH-47 elevated request (Decision 4c: no revoke)
  "GET /v1/engine/orgs": "public-v1", "POST /v1/engine/orgs": "public-v1",
  "GET /v1/engine/orgs/:id": "public-v1", "PATCH /v1/engine/orgs/:id": "public-v1",
  "POST /v1/engine/orgs/:id/delete": "public-v1", "POST /v1/engine/orgs/:id/restore": "public-v1", "POST /v1/engine/orgs/:id/reparent": "public-v1",
  "GET /v1/engine/orgs/:org/members": "public-v1", "POST /v1/engine/orgs/:org/members": "public-v1", "PATCH /v1/engine/orgs/:org/members/:member": "public-v1", "DELETE /v1/engine/orgs/:org/members/:member": "public-v1", "PATCH /v1/engine/orgs/:org/members/:member/roles": "public-v1",
  "DELETE /v1/engine/orgs/:org/roles/:role": "public-v1", "PUT /v1/engine/orgs/:org/roles/:role": "public-v1",
  "GET /v1/engine/orgs/:org/templates": "public-v1",
  "GET /v1/engine/orgs/:org/usage": "public-v1", // who uses an organization's apps and features (auth:org:read)
  "GET /v1/engine/orgs/:org/templates/:id": "public-v1", "PUT /v1/engine/orgs/:org/templates/:id": "public-v1", "DELETE /v1/engine/orgs/:org/templates/:id": "public-v1",
  "PUT /v1/engine/orgs/:org/templates/:id/members/:member": "public-v1", "DELETE /v1/engine/orgs/:org/templates/:id/members/:member": "public-v1",
  "GET /v1/engine/org-templates": "public-v1",
  "PUT /v1/engine/org-templates/:id": "public-v1", "DELETE /v1/engine/org-templates/:id": "public-v1", // named sets of features copied into an organization's draft
}

// ---- 5. assemble -------------------------------------------------------------------------------------
// Engine rows are listed by hand (its dispatch is not statically routable), but each row must still match an
// executable method + path branch in server/engine.ts. The TypeScript parser sees only real expressions, so comments
// and sibling methods cannot keep a stale row alive.
const engineSource = readFileSync(join(root, "server/engine.ts"), "utf8")
const rows = new Map<string, Row>() // key: `METHOD path`; our routes in front of the provider's same-path ones
const used = new Set<string>()
const put = (key: string, klass: Class) => { rows.set(key, { method: key.slice(0, key.indexOf(" ")), path: key.slice(key.indexOf(" ") + 1), class: klass }); used.add(key) }
const classify = (key: string) => OURS[key] ?? (() => { throw new Error(`unclassified route: ${key}`) })()

// Bridge patterns the bridge registers and the concrete rows they stand for (each row classified above). A pattern
// missing from server/main.ts, or a new pattern without an entry here, fails.
const PATTERNS: Record<string, string> = {
  "* /api/auth/*": "provider rows under /api/auth (public-alias rows are the ones the bridge also serves under /auth/*)",
  "* /auth/*": "the public-alias rows of /api/auth/*, rewritten by the bridge",
  "GET /v1/developer/*": "GET /v1/developer/docs/*, GET /v1/developer/design/*",
  "* /v1/engine/*": "the /v1/engine rows",
}
const bridgeKeys = [...bridge, ...metadata].map((e) => `${e.method} ${e.path}`)
for (const key of bridgeKeys) {
  if (!key.endsWith("/*")) { put(key, classify(key)); continue }
  if (!PATTERNS[key]) throw new Error(`unclassified bridge route: ${key}`)
}
for (const key of Object.keys(PATTERNS)) if (!bridgeKeys.includes(key)) throw new Error(`server/main.ts: bridge route ${key} missing`)
// Engine and openapiPath rows (the engine's concrete sub-routes sit behind the `* /v1/engine/*` pattern).
for (const [key, klass] of Object.entries(OURS)) {
  const path = key.slice(key.indexOf(" ") + 1)
  if (bridgeKeys.includes(key) || !/^\/v1\/(engine\/|developer\/(?:docs|design)\/)/.test(path)) continue
  if (key.includes("/engine/")) {
    const method = key.slice(0, key.indexOf(" "))
    const dispatch = checkEngineRoute(engineSource, method, path)
    if (dispatch.problems.length) throw new Error(`server/engine.ts has unsupported dispatch for ${key}: ${dispatch.problems.join("; ")}`)
    if (!dispatch.matched) throw new Error(`server/engine.ts has no executable branch for ${key}`)
  }
  put(key, klass)
}
const openapiPath = /openapiPath: "([^"]+)"/.exec(mainSource)?.[1]
if (!openapiPath) throw new Error("server/main.ts: openapiPath missing")
put(`GET ${openapiPath}`, classify(`GET ${openapiPath}`))
// Typed /v1 API: the contract object itself lists the routes; the class comes from the table.
for (const e of typed) put(`${e.method} ${e.path}`, classify(`${e.method} ${e.path}`))
// Provider: one row per method (some endpoints answer GET and POST).
for (const e of provider) for (const method of methodsOf(e)) {
  const key = `${method} /api/auth${e.path}`
  if (rows.has(key)) continue // our route in front of it (the /api/auth/jwks, /api/auth/.well-known/* rows above)
  const klass = PROVIDER.find(([, when]) => when(e.path, method))![0]
  put(key, klass)
}
// Static assets and the SPA shell: every other GET on any host the ingress routes here. It carries no authority (each
// API the shell calls is a row above), so it sits with the canonical public pages. The mount itself is not host-scoped:
// the ingress decides which hosts reach it.
// Both declarations must start a line (a `//` comment or an indented string cannot), and an argument must BE the
// binding. ponytail: a source-shape check, not a parser; that the shell is actually served is proven at runtime
// (proofs GET / → 200 text/html; every browser suite deep-links SPA routes such as /system/users).
const staticDecl = /^const (\w+) = HttpStaticServer\.layer\(\{([^}]*)\}\)/m.exec(mainSource)
const staticOptions = (staticDecl?.[2] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
const staticLayer = /(?:^|,)\s*spa:\s*true\s*(?:,|$)/.test(staticOptions) ? staticDecl![1] : undefined
const mainLayers = /^const Main = HttpRouter\.serve\(Layer\.mergeAll\(([^)]*)\)/m.exec(mainSource)?.[1]?.split(",").map((arg) => arg.trim())
if (!staticLayer || !mainLayers?.includes(staticLayer))
  throw new Error("server/main.ts: the static SPA layer is not served by Main")
put("GET /*", "public-canonical")
const dead = Object.keys(OURS).filter((key) => !used.has(key))
if (dead.length) throw new Error(`classification matches no route: ${dead.join(", ")}`)
for (const p of disabled) if (!provider.some((e) => e.path === p)) throw new Error(`disabledPaths names a route the provider does not ship: ${p}`)
if (![...rows.values()].some((r) => r.class === "public-alias")) throw new Error("no public-alias row: the alias rule and the table disagree")

const out = [...rows.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
writeFileSync(join(root, "contract/routes.json"), `${JSON.stringify(out, null, 2)}\n`)
console.log(`routes: ${out.length} (${CLASSES.map((c) => `${c}=${out.filter((r) => r.class === c).length}`).join(", ")})`)
process.exit(0) // the provider's pg pool has no open connection; do not let anything keep the loop alive
