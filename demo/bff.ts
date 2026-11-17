// Reference backend-for-frontend for the mock services (Nexus, Warden, Wellspring, ucoapp admin).
// This is THE pattern a real app copies: confidential OIDC client, tokens server-side only, lazy single-flight
// refresh with rotation, local JWT verification, permission check + org scoping on every call.
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"
import { createHash, randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose"
import { APPS } from "./catalog.ts"

const env = process.env
const PUB = env.PUBLIC_URL!
const INT = env.AUTH_INTERNAL ?? "http://127.0.0.1:3998"
const ISS = `${PUB}/api/auth`
// App audiences live on their own logical origin — engine.ts forbids issuer-origin audiences.
const AUD_BASE = env.MOCK_AUDIENCE_ORIGIN ?? PUB
const JWKS = createRemoteJWKSet(new URL(`${INT}/api/auth/jwks`))
const appsHtml = fileURLToPath(new URL(env.WEB_ROOT ? `${env.WEB_ROOT}/apps.html` : "../../web/apps.html", import.meta.url))
const aud = (app: string) => `${AUD_BASE}/apps/${app}`
const creds = (app: string) => [env[`CLIENT_${app.toUpperCase()}_ID`]!, env[`CLIENT_${app.toUpperCase()}_SECRET`]!] as const

type Org = { id: string; slug: string; name: string; kind: string; parent_id: string | null; path: string[]; scope: string; roles: string[]; permissions: string[] }
type Claims = JWTPayload & { email: string; name: string; orgs: Org[] }
type Session = {
  app: string
  claims: Claims
  accessToken: string
  refreshToken: string
  idToken: string
  refreshes: number
  lastRefreshAt: number
  inflight?: Promise<void> // single-flight: concurrent requests await the same refresh
}
const sessions = new Map<string, Session>() // ponytail: in-memory; Redis/Postgres when the BFF runs >1 replica
const pending = new Map<string, { app: string; verifier: string; at: number }>()

class SessionExpired extends Error {}

async function tokenCall(app: string, body: Record<string, string>) {
  const [id, secret] = creds(app)
  const r = await fetch(`${INT}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64") },
    body: new URLSearchParams({ ...body, resource: aud(app) }),
  })
  const t = (await r.json()) as Record<string, string>
  if (!r.ok) throw t.error === "invalid_grant" ? new SessionExpired(t.error_description) : new Error(t.error_description ?? t.error)
  const { payload } = await jwtVerify(t.access_token!, JWKS, { issuer: ISS, audience: aud(app), clockTolerance: 30 })
  return { claims: payload as Claims, accessToken: t.access_token!, refreshToken: t.refresh_token!, idToken: t.id_token ?? "" }
}

/** Refresh once per session no matter how many requests race; store the rotated refresh token first. */
function refresh(s: Session) {
  s.inflight ??= tokenCall(s.app, { grant_type: "refresh_token", refresh_token: s.refreshToken })
    .then((t) => {
      Object.assign(s, t, { idToken: t.idToken || s.idToken, refreshes: s.refreshes + 1, lastRefreshAt: Date.now() })
    })
    .finally(() => { s.inflight = undefined })
  return s.inflight
}
const fresh = async (s: Session) => {
  if ((s.claims.exp ?? 0) * 1000 - Date.now() < 60_000) await refresh(s)
  return s
}

const cookieName = (app: string) => `sid_${app}`
const cookie = (name: string, value: string, app: string, maxAge: number) =>
  `${name}=${value}; Path=/apps/${app}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
const json = (status: number, body: unknown, setCookie?: string) =>
  HttpServerResponse.text(JSON.stringify(body), {
    status,
    contentType: "application/json",
    headers: { "cache-control": "no-store", ...(setCookie && { "set-cookie": setCookie }) },
  })

const p = <A>(f: () => Promise<A>) => Effect.promise(f)
const params = HttpRouter.params
const appOf = Effect.map(params, (x) => x.app ?? "")
const getSession = Effect.gen(function*() {
  const req = yield* HttpServerRequest.HttpServerRequest
  const app = yield* appOf
  const s = sessions.get(req.cookies[cookieName(app)] ?? "")
  return s && s.app === app ? s : undefined
})

const page = p(() => readFile(appsHtml, "utf8")).pipe(Effect.map((h) => HttpServerResponse.html(h)))

const login = Effect.gen(function*() {
  const app = yield* appOf
  if (!APPS[app]) return HttpServerResponse.text("unknown app", { status: 404 })
  const state = randomBytes(16).toString("base64url"), verifier = randomBytes(32).toString("base64url")
  pending.set(state, { app, verifier, at: Date.now() })
  const q = new URLSearchParams({
    response_type: "code", client_id: creds(app)[0], redirect_uri: `${PUB}/apps/${app}/cb`,
    scope: "openid profile email offline_access", state, resource: aud(app),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })
  return HttpServerResponse.redirect(`${PUB}/api/auth/oauth2/authorize?${q}`)
})

const callback = Effect.gen(function*() {
  const req = yield* HttpServerRequest.HttpServerRequest
  const app = yield* appOf
  const u = new URL(req.url, PUB)
  const st = pending.get(u.searchParams.get("state") ?? "")
  pending.delete(u.searchParams.get("state") ?? "")
  if (!st || st.app !== app || Date.now() - st.at > 600_000) return HttpServerResponse.text("Login expired, start again.", { status: 400 })
  const code = u.searchParams.get("code")
  if (!code) return HttpServerResponse.text(u.searchParams.get("error_description") ?? "Login cancelled", { status: 400 })
  const t = yield* p(() => tokenCall(app, { grant_type: "authorization_code", code, redirect_uri: `${PUB}/apps/${app}/cb`, code_verifier: st.verifier }))
  const sid = randomBytes(24).toString("base64url")
  sessions.set(sid, { app, ...t, refreshes: 0, lastRefreshAt: Date.now() })
  return HttpServerResponse.redirect(`/apps/${app}/`, { headers: { "set-cookie": cookie(cookieName(app), sid, app, 30 * 24 * 3600) } })
})

/** Wraps every API call: 401 when there is no session or the refresh family is dead (the SPA then re-logs in). */
const withSession = <A>(f: (s: Session) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, A>) =>
  Effect.gen(function*() {
    const s = yield* getSession
    const app = yield* appOf
    if (!s) return json(401, { _tag: "Unauthorized", login: `/apps/${app}/login` })
    const ok = yield* Effect.promise(() => fresh(s).then(() => true, (e) => (e instanceof SessionExpired ? false : Promise.reject(e))))
    if (!ok) {
      sessions.forEach((v, k) => v === s && sessions.delete(k))
      return json(401, { _tag: "SessionExpired", login: `/apps/${app}/login` }, cookie(cookieName(app), "", app, 0))
    }
    return yield* f(s)
  })

const view = (s: Session) => {
  const c = s.claims
  return {
    app: s.app,
    user: { email: c.email, name: c.name },
    orgs: c.orgs,
    token: { aud: c.aud, azp: (c as { azp?: string }).azp, iat: c.iat, exp: c.exp, sub: c.sub },
    refreshes: s.refreshes,
    lastRefreshAt: new Date(s.lastRefreshAt).toISOString(),
  }
}

const sessionInfo = withSession((s) => Effect.succeed(json(200, view(s))))

const forceRefresh = withSession((s) =>
  Effect.promise(() => refresh(s).then(() => json(200, view(s)), () => json(401, { _tag: "SessionExpired", login: `/apps/${s.app}/login` }))))

const data = withSession((s) =>
  Effect.gen(function*() {
    const req = yield* HttpServerRequest.HttpServerRequest
    const slug = new URL(req.url, PUB).searchParams.get("org") ?? ""
    const a = APPS[s.app]!
    const need = `${s.app}:${a.resource}:read`
    // Each (org, scope) entry stands alone (§4.4): never merge entries, just ask whether one of them grants it.
    const org = s.claims.orgs.find((o) => o.slug === slug && o.scope === "org" && o.permissions.includes(need))
    if (!org) return json(403, { _tag: "Forbidden", message: `token has no ${need} for ${slug}` })
    return json(200, { columns: a.columns, rows: a.rows[org.slug] ?? [] })
  }))

const act = withSession((s) =>
  Effect.gen(function*() {
    const req = yield* HttpServerRequest.HttpServerRequest
    const b = (yield* Effect.orDie(req.json)) as { org?: string; permission?: string; id?: string }
    const need = `${s.app}:${b.permission}`
    const org = s.claims.orgs.find((o) => o.slug === b.org && o.scope === "org" && o.permissions.includes(need))
    const rowInOrg = (APPS[s.app]!.rows[org?.slug ?? ""] ?? []).some((r) => r[0] === b.id) // permission AND the row belongs to that org
    if (!org || !rowInOrg) return json(403, { _tag: "Forbidden", message: `token has no ${need} for ${b.org} on ${b.id}` })
    return json(200, { ok: true, message: `Allowed: ${need} on ${b.id} (${org.slug}). Mock only, nothing changed.` })
  }))

const logout = Effect.gen(function*() {
  const s = yield* getSession
  const app = yield* appOf
  let endSession = `/apps/`
  if (s) {
    const [id, secret] = creds(app)
    yield* p(() => fetch(`${INT}/api/auth/oauth2/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64") },
      body: new URLSearchParams({ token: s.refreshToken, token_type_hint: "refresh_token" }),
    }).catch(() => undefined))
    endSession = `${PUB}/api/auth/oauth2/end-session?${new URLSearchParams({ id_token_hint: s.idToken, post_logout_redirect_uri: `${PUB}/apps/` })}`
    sessions.forEach((v, k) => v === s && sessions.delete(k))
  }
  return json(200, { redirect: endSession }, cookie(cookieName(app), "", app, 0))
})

const catalog = Effect.succeed(json(200, Object.fromEntries(Object.entries(APPS).map(([k, a]) => [k, { title: a.title, tag: a.tag, color: a.color, resource: a.resource, actions: a.actions, permissions: a.permissions }]))))

const Routes = HttpRouter.use(Effect.fn(function*(router) {
  yield* router.add("GET", "/apps/", page)
  yield* router.add("GET", "/apps/_catalog", catalog)
  yield* router.add("GET", "/apps/:app/", page)
  yield* router.add("GET", "/apps/:app/login", login)
  yield* router.add("GET", "/apps/:app/cb", callback)
  yield* router.add("GET", "/apps/:app/api/session", sessionInfo)
  yield* router.add("POST", "/apps/:app/api/refresh", forceRefresh)
  yield* router.add("GET", "/apps/:app/api/data", data)
  yield* router.add("POST", "/apps/:app/api/action", act)
  yield* router.add("POST", "/apps/:app/api/logout", logout)
}))

const PUB_ORIGIN = new URL(PUB).origin
async function machineToken(app: string, resource: string) {
  const [id, secret] = creds(app)
  const r = await fetch(`${INT}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64") },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "apps:register", resource }),
  })
  if (!r.ok) throw new Error(`machine token ${app}: ${r.status}`)
  return ((await r.json()) as { access_token: string }).access_token
}

async function registerAll() {
  for (const [app, a] of Object.entries(APPS)) {
    for (let i = 0; ; i++) {
      // §8.6: the app's own client gets a machine token for the registration audience, then PUTs its manifest.
      const r = await machineToken(app, `${PUB_ORIGIN}/v1/apps`).then(async (t) => {
        const headers = { "content-type": "application/json", authorization: `Bearer ${t}` }
        const current = await fetch(`${INT}/v1/apps/${app}`, { headers })
        if (!current.ok && current.status !== 404) return current
        const stored = current.ok ? await current.json() as { manifest_version: number } : null
        if (stored && stored.manifest_version >= 1) return current
        return fetch(`${INT}/v1/apps/${app}`, { method: "PUT", headers: { ...headers,
          ...(current.ok ? { "if-match": current.headers.get("etag")! } : { "if-none-match": "*" }) },
          body: JSON.stringify({ manifest_version: 1, display_name: a.title, permissions: Object.fromEntries(Object.entries(a.permissions).map(([r, actions]) => [r, { actions }])) }),
        })
      }).catch(() => null)
      if (r?.ok) { console.log(`registered ${app}`); break }
      if (i > 30) throw new Error(`register ${app} failed: ${r?.status}`)
      await new Promise((ok) => setTimeout(ok, 1000))
    }
  }
}

const Main = HttpRouter.serve(Routes).pipe(Layer.provide(NodeHttpServer.layer(createServer, { port: Number(env.MOCK_PORT ?? 4001) })))
Effect.promise(registerAll).pipe(Effect.andThen(Layer.launch(Main)), NodeRuntime.runMain)
