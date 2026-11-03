// noovoleum-auth server: Better Auth (OIDC provider, orgs, dynamic roles) + Effect HttpApi (/v1) + console SPA + docs.
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { createServer } from "node:http"
import { timingSafeEqual } from "node:crypto"
import { fileURLToPath } from "node:url"
import { getMigrations } from "better-auth/db/migration"
import { Api, CurrentUser, Forbidden, InvalidRequest, RegistrationAuth, SessionAuth, Unauthorized } from "../shared/api.ts"
import { auth, accessTokenTtl, refreshTokenTtl, ssoEnabled } from "./auth.ts"
import { AclInputError, audit, ceiling, loadCatalog, migrate, orgAccess, registerApp, setCeiling } from "./acl.ts"
import { pool } from "./db.ts"

const env = process.env
const webRoot = fileURLToPath(new URL(env.WEB_ROOT ?? "../../web", import.meta.url))
const issuer = `${env.BETTER_AUTH_URL}/api/auth`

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

const tokenOk = (token: string) => {
  const want = Buffer.from(env.ACL_REGISTER_TOKEN ?? ""), got = Buffer.from(token)
  return want.length > 0 && want.length === got.length && timingSafeEqual(want, got)
}
const RegistrationAuthLive = Layer.succeed(RegistrationAuth)({
  bearer: (httpEffect, { credential }) =>
    tokenOk(Redacted.value(credential)) ? httpEffect : Effect.fail(new Unauthorized({ message: "Missing or invalid registration token" })),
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
        const orgs = yield* db(() => orgAccess(user.id, null))
        return { user, orgs }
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
        yield* db(() => setCeiling(params.orgId, payload.permissions as Record<string, string[]>, me.email))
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
    Effect.tryPromise({
      try: () => registerApp(params.app, payload.audience, payload.permissions as Record<string, string[]>),
      catch: (e) => (e instanceof AclInputError ? new InvalidRequest({ message: e.message }) : new InvalidRequest({ message: String(e) })),
    }).pipe(Effect.map((registered) => ({ app: params.app, registered })))))

// ---- routes outside the typed API -----------------------------------------------------------

// Better Auth owns /api/auth/* (OIDC, sign-in, orgs, roles). Bridge Effect request -> Web Request -> Response.
const betterAuth = (req: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function*() {
    const web = yield* HttpServerRequest.toWeb(req)
    const res = yield* db(() => auth.handler(web))
    return HttpServerResponse.fromWeb(res)
  }).pipe(Effect.orDie)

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
  yield* router.add("*", "/api/auth/*", betterAuth)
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

const boot = Effect.promise(async () => {
  await (await getMigrations(auth.options)).runMigrations()
  await migrate()
  await loadCatalog()
  await audit("system", "boot", { version: "0.2.0" })
})

boot.pipe(Effect.andThen(Layer.launch(Main)), NodeRuntime.runMain)
