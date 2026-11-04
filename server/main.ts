// noovoleum-auth server: Better Auth (OIDC provider, orgs, dynamic roles) + Effect HttpApi (/v1) + console SPA + docs.
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { getMigrations } from "better-auth/db/migration"
import { Api, CurrentClient, CurrentUser, Forbidden, InvalidRequest, RegistrationAuth, SessionAuth, Unauthorized } from "../shared/api.ts"
import { auth, accessTokenTtl, refreshTokenTtl, seedResources, ssoEnabled } from "./auth.ts"
import { AclInputError, audit, ceiling, grantRuntime, loadCatalog, migrate, orgAccess, registerApp, requirePlatformOrg, requireRestrictedRole, setCeiling } from "./acl.ts"
import { asActor, pool } from "./db.ts"
import { issuer, jwks, migrateKeys, origin } from "./keys.ts"
import { verifyClientBasic, verifyMachineToken } from "./guards.ts"

const env = process.env
const webRoot = fileURLToPath(new URL(env.WEB_ROOT ?? "../../web", import.meta.url))

const db = <A>(f: () => Promise<A>) => Effect.promise(f)

// ---- middleware implementations -------------------------------------------------------------

const SessionAuthLive = Layer.succeed(SessionAuth)({
  // The cookie credential only documents the scheme; Better Auth reads the full header set itself.
  session: (httpEffect) =>
    Effect.gen(function*() {
      const req = yield* HttpServerRequest.HttpServerRequest
      const s = yield* db(() => auth.api.getSession({ headers: new Headers(req.headers as Record<string, string>) }))
      if (!s) return yield* new Unauthorized({ message: "Sign in first" })
      const u = s.user as { id: string; email: string; name: string; role?: string | null }
      return yield* Effect.provideService(httpEffect, CurrentUser, { id: u.id, email: u.email, name: u.name, platformAdmin: u.role === "admin" })
    }),
})

// §8.1: the app's own machine token (client_credentials, scope apps:register, aud {origin}/v1/apps). No shared token.
const RegistrationAuthLive = Layer.succeed(RegistrationAuth)({
  bearer: (httpEffect, { credential }) =>
    Effect.gen(function*() {
      const clientId = yield* db(() => verifyMachineToken(Redacted.value(credential), `${origin}/v1/apps`, "apps:register"))
      if (!clientId) return yield* new Unauthorized({ message: "Missing or invalid machine token" })
      return yield* Effect.provideService(httpEffect, CurrentClient, { clientId })
    }),
})

// ---- handlers ---------------------------------------------------------------------------------

const MetaLive = HttpApiBuilder.group(Api, "meta", (h) =>
  h.handle("meta", () => Effect.succeed({ issuer, sso: ssoEnabled, accessTokenTtlSeconds: accessTokenTtl, refreshTokenTtlSeconds: refreshTokenTtl })))

const requireAdmin = Effect.gen(function*() {
  const me = yield* CurrentUser
  if (!me.platformAdmin) return yield* new Forbidden({ message: "Platform admin only" })
  return me
})
const flat = (rows: ReadonlyArray<{ resource: string; action: string }>) => rows.map((r) => `${r.resource}:${r.action}`).sort()

const ConsoleLive = HttpApiBuilder.group(Api, "console", (h) =>
  h.handleAll({
    me: () =>
      Effect.gen(function*() {
        const user = yield* CurrentUser
        // Console view: every membership (even with no app permission), role string as stored, permissions across all
        // apps (union of the token's org/subtree entries).
        return yield* db(async () => {
          const entries = await orgAccess(user.id, null)
          const { rows } = await pool.query<{ id: string; slug: string; name: string; role: string }>(
            `select o.id, o.slug, o.name, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1 order by o.name`, [user.id])
          const orgs = rows.map((o) => ({ ...o, permissions: [...new Set(entries.filter((e) => e.id === o.id).flatMap((e) => e.permissions))].sort() }))
          return { user, orgs }
        })
      }),
    apps: () =>
      db(async () => {
        const { rows } = await pool.query<{ app: string; audience: string; updated_at: Date; perms: string[] | null }>(
          `select a.app, a.audience, a.updated_at, array_remove(array_agg(p.resource || ':' || p.action order by p.resource, p.action), null) perms
           from acl_app a left join acl_permission p using (app) group by a.app order by a.app`)
        return rows.map((r) => ({ app: r.app, audience: r.audience, permissions: r.perms ?? [], updatedAt: r.updated_at.toISOString() }))
      }),
    ceiling: ({ params }) => db(() => ceiling(params.orgId)).pipe(Effect.map((c) => ({ everything: c.everything, permissions: flat(c.rows) }))),
    setCeiling: ({ params, payload }) =>
      Effect.gen(function*() {
        const me = yield* requireAdmin
        yield* db(() => asActor({ actor: `user:${me.id}`, op: "orgs.ceiling.set", userId: me.id },
          () => setCeiling(params.orgId, payload.permissions as Record<string, string[]>, me.email)))
        const c = yield* db(() => ceiling(params.orgId))
        return { everything: c.everything, permissions: flat(c.rows) }
      }),
    audit: () =>
      Effect.gen(function*() {
        yield* requireAdmin
        const { rows } = yield* db(() => pool.query(`select at, actor, what, detail from acl_audit order by at desc limit 200`))
        return rows.map((r: { at: Date; actor: string; what: string; detail: unknown }) => ({ at: r.at.toISOString(), actor: r.actor, what: r.what, detail: r.detail }))
      }),
  }))

const RegistryLive = HttpApiBuilder.group(Api, "registry", (h) =>
  h.handle("register", ({ params, payload }) =>
    Effect.gen(function*() {
      // azp <-> app binding: app A's client can never register app B.
      const { clientId } = yield* CurrentClient
      const bound = yield* db(() => pool.query(`select 1 from acl_app where app = $1 and client_id = $2`, [params.app, clientId]))
      if (!bound.rowCount) return yield* new Forbidden({ message: `client is not bound to app ${params.app}` })
      const registered = yield* Effect.tryPromise({
        try: () => asActor({ actor: `client:${clientId}`, op: "apps.register" }, () => registerApp(params.app, payload.permissions as Record<string, string[]>)),
        catch: (e) => new InvalidRequest({ message: e instanceof AclInputError ? e.message : String(e) }),
      })
      return { app: params.app, registered }
    })))

// ---- routes outside the typed API -----------------------------------------------------------

// Better Auth owns /api/auth/* (OIDC, sign-in, orgs, roles). Bridge Effect request -> Web Request -> Response.
// Every request runs with its own audit context (CONSOLE §4.2): the session user, or anonymous for sign-in/sign-up.
// The service alias `{service}/auth/*` is the same handler, rewritten to /api/auth/* (§6.1a; the ingress does this in prod).
const betterAuth = (req: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function*() {
    let web = yield* HttpServerRequest.toWeb(req)
    const url = new URL(web.url)
    if (url.pathname.startsWith("/auth/")) {
      // §5/§6.1a: the alias exists only on allow-listed service hosts, and only for public-alias paths (CONSOLE §5, m7).
      if (!aliasHosts.has((req.headers["host"] ?? "").toLowerCase())) return HttpServerResponse.empty({ status: 404 })
      if (!isPublicAlias(url.pathname.slice("/auth".length))) return HttpServerResponse.empty({ status: 404 })
      url.pathname = `/api${url.pathname}`
      web = new Request(url, web)
    }
    const res = yield* db(async () => {
      const s = await auth.api.getSession({ headers: web.headers }).catch(() => null)
      const actor = s ? `user:${s.user.id}` : "" // anonymous: allowed on open tables only (sign-in, token)
      return asActor({ actor, op: `${web.method} ${url.pathname}`, userId: s?.user.id }, () => auth.handler(web))
    })
    return HttpServerResponse.fromWeb(res)
  }).pipe(Effect.orDie)

const aliasHosts = new Set((env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean))
if ([...aliasHosts].some((h) => h.includes("*"))) throw new Error("ALLOWED_HOSTS: wildcards are not allowed (exact hosts only)")
/** CONSOLE §5 public-alias class: sign-in UI flows + OAuth front-channel. Token/userinfo/discovery/JWKS/admin stay canonical (m7). */
const PUBLIC_ALIAS = [/^\/sign-in\//, /^\/sign-out$/, /^\/get-session$/, /^\/forget-password$/, /^\/reset-password(\/|$)/, /^\/verify-email$/,
  /^\/oauth2\/(authorize|consent|continue)$/, /^\/oauth2\/public-client(-prelogin)?$/, /^\/oauth2\/callback\//, /^\/callback\//]
const isPublicAlias = (p: string) => PUBLIC_ALIAS.some((r) => r.test(p))
const json = (status: number, body: unknown) => HttpServerResponse.jsonUnsafe(body, { status })

// §7.5.3: client-authenticated; only a client holding a grant bound to that sid may end it.
const endSession = (req: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function*() {
    const sid = decodeURIComponent(new URL(req.url, origin).pathname.split("/")[3] ?? "")
    return yield* db(async () => {
      const clientId = await verifyClientBasic(req.headers["authorization"])
      if (!clientId) return json(401, { error: "invalid_client" })
      const grant = await pool.query(`select 1 from "oauthRefreshToken" where "clientId" = $1 and "sessionId" = $2 limit 1`, [clientId, sid])
      if (!grant.rowCount) return json(403, { error: "forbidden" })
      const s = await pool.query<{ token: string }>(`select token from session where id = $1`, [sid])
      // M3: delete inside a Better Auth endpoint context, so the provider's session.delete hooks run: access/refresh
      // token revocation + back-channel logout to every client holding this sid (§7.5).
      if (s.rows[0]) await asActor({ actor: `client:${clientId}`, op: "sessions.end" }, () =>
        auth.api.noovEndSession({ body: { token: s.rows[0]!.token } }))
      return HttpServerResponse.empty({ status: 204 })
    })
  })

const docsHtml = `<!doctype html><html><head><meta charset="utf-8"><title>noovoleum-auth API</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="app"></div>
<script src="/scalar.js"></script><script>
Scalar.createApiReference("#app", {
  theme: "default", layout: "modern", showDeveloperTools: "never", agent: { disabled: true }, hideClientButton: false, defaultOpenAllTags: false,
  customCss: ":root{--scalar-color-accent:#0a5914;--scalar-font:'Inter Variable',system-ui,sans-serif}",
  sources: [
    { title: "noovoleum-auth", slug: "noovoleum-auth", url: "/v1/openapi.json" },
    { title: "Better Auth (sign-in, OAuth, orgs, roles)", slug: "better-auth", url: "/api/auth/open-api/generate-schema" }
  ]
})</script></body></html>`

const Extra = HttpRouter.use(Effect.fn(function*(router) {
  yield* router.add("GET", "/api/auth/jwks", db(jwks).pipe(Effect.map((k) => json(200, k))))
  yield* router.add("*", "/api/auth/*", betterAuth)
  yield* router.add("*", "/auth/*", betterAuth)
  yield* router.add("POST", "/v1/sessions/:sid/end", endSession) // server-only class: the ingress does not route it publicly
  // Lax OIDC clients look for discovery at the origin root.
  yield* router.add("GET", "/.well-known/openid-configuration", HttpServerResponse.redirect(`${issuer}/.well-known/openid-configuration`, { status: 307 }))
  yield* router.add("GET", "/healthz", HttpServerResponse.text("ok"))
  yield* router.add("GET", "/docs", HttpServerResponse.html(docsHtml))
}))

const Security = HttpRouter.middleware(
  (app) => Effect.map(app, (res) => HttpServerResponse.setHeaders(res, {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
  })),
  { global: true },
)

const ApiRoutes = HttpApiBuilder.layer(Api, { openapiPath: "/v1/openapi.json" }).pipe(
  Layer.provide([MetaLive, ConsoleLive, RegistryLive]),
  Layer.provide([SessionAuthLive, RegistrationAuthLive]),
)

const Static = HttpStaticServer.layer({ root: webRoot, spa: true, index: "index.html", cacheControl: "no-cache" })

const Main = HttpRouter.serve(Layer.mergeAll(ApiRoutes, Extra, Static, Security)).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: Number(env.PORT ?? 3998) })),
)

// M6: in production the server runs as the runtime role with RUN_MIGRATIONS=0; `cli migrate` (owner role) did the DDL.
const boot = Effect.promise(async () => {
  const ddl = env.RUN_MIGRATIONS !== "0"
  if (ddl) await (await getMigrations(auth.options)).runMigrations()
  await asActor({ actor: "system", op: "boot", system: true }, async () => {
    if (ddl) { await migrate(); await migrateKeys(); await seedResources(); await grantRuntime() }
    await requireRestrictedRole()
    await requirePlatformOrg()
    await loadCatalog()
    await audit("system", "boot", { version: "0.2.0" })
  })
})

boot.pipe(Effect.andThen(Layer.launch(Main)), NodeRuntime.runMain)
