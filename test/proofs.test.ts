// Contract §15 spike proofs P1..P7 against a real server + Postgres. Run: `bun run proofs`.
// Starts a throwaway postgres:16 container (unique port) and the built server (dist/), removes both afterwards.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, importJWK, jwtVerify, SignJWT } from "jose"
import pg from "pg"

const PG_PORT = 56000 + Math.floor(Math.random() * 900)
const PORT = 47000 + Math.floor(Math.random() * 900)
const PGC = `noov-proofs-pg-${PG_PORT}`
const APP_ROLE = "noov_app" // M6: runtime role (DML only); the postgres superuser plays the migration role
const PW = "correct-horse-battery"
// Two service hosts on one auth server (§6.1a). *.localhost resolves to loopback; Host header routing picks the alias.
const A_HOST = `a.localhost:${PORT}`, B_HOST = `b.localhost:${PORT}`
// Production-shaped HTTPS issuer; req() is the loopback HTTP transport behind the simulated TLS ingress.
const ISSUER = `https://auth.localhost:${PORT}/api/auth`
const ORIGIN = new URL(ISSUER).origin
const BASE = `http://127.0.0.1:${PORT}`
const AUD = "https://nexus.test", AUD_B = "https://warden.test"
const DB = `postgres://postgres:pw@127.0.0.1:${PG_PORT}/postgres`
const env: Record<string, string> = {
  ...(process.env as Record<string, string>), DATABASE_URL: DB, PORT: String(PORT), PASSWORD: PW,
  BETTER_AUTH_URL: `https://auth.localhost:${PORT}`, ISSUER, BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  RESOURCES: `${AUD},${AUD_B}`, TRUSTED_ORIGINS: `http://a.localhost:${PORT},http://b.localhost:${PORT},http://auth.localhost:${PORT}`,
  ALLOWED_HOSTS: `auth.localhost:${PORT},a.localhost:${PORT},b.localhost:${PORT}`, BASE_PROTOCOL: "http",
  COOKIE_DOMAIN: "localhost", ADMIN_EMAIL: "admin@noov.test", DB_POOL_MAX: "2", APP_DB_ROLE: APP_ROLE,
}
const appUrl = () => env.DATABASE_URL.replace(/\/\/[^@]+@/, `//${APP_ROLE}:${APP_ROLE}-pw@`)
const sh = async (cmd: string[], extra: Record<string, string> = {}) => {
  const p = Bun.spawn(cmd, { env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code !== 0) throw new Error(`${cmd.join(" ")} -> ${code}\n${out}\n${err}`)
  return out.trim().split("\n").at(-1)!
}
// The deployed runtime is node 24 (Dockerfile); NODE_BIN pins it where the PATH node differs.
const NODE = process.env.NODE_BIN ?? "node"
const cli = (...args: string[]) => sh([NODE, "dist/server/server/cli.js", ...args])
let server: ReturnType<typeof Bun.spawn> | undefined
let db: pg.Pool
const q = async <T = any>(sql: string, v: unknown[] = []) => (await db.query(sql, v)).rows as T[]
/** Fixture writes follow the same attribution rule as everything else (privileged tables refuse anonymous writes). */
const qa = async <T = any>(sql: string, v: unknown[] = []) => {
  const c = await db.connect()
  try {
    await c.query("begin")
    await c.query("select set_config('noov.actor', 'test:fixture', true)")
    const r = await c.query(sql, v)
    await c.query("commit")
    return r.rows as T[]
  } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}

// ---- HTTP helpers --------------------------------------------------------------------------------------------------
type Jar = Record<string, string>
const cookie = (j: Jar) => Object.entries(j).map(([k, v]) => `${k}=${v}`).join("; ")
const keep = (j: Jar, r: Response) => {
  for (const c of r.headers.getSetCookie()) {
    const [kv] = c.split(";"); const i = kv!.indexOf("=")
    j[kv!.slice(0, i)] = kv!.slice(i + 1)
  }
  return r
}
/** Request as if the browser were on `host` (Host header decides the alias), cookies from the shared jar. */
const req = (host: string, path: string, init: RequestInit & { jar?: Jar } = {}) => {
  const h = new Headers(init.headers)
  h.set("host", host)
  if (init.jar) h.set("cookie", cookie(init.jar))
  return fetch(`${BASE}${path}`, { ...init, headers: h, redirect: "manual" }).then((r) => (init.jar ? keep(init.jar, r) : r))
}
const json = (o: unknown) => ({ "content-type": "application/json" }) as Record<string, string>
const signIn = async (host: string, email: string, prefix = "/api/auth", extra: Record<string, string> = {}) => {
  const jar: Jar = {}
  const r = await req(host, `${prefix}/sign-in/email`, { method: "POST", jar, headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ email, password: PW, ...extra }) })
  expect(r.status).toBe(200)
  return jar
}
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url")
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }
}
type Client = { id: string; secret: string; redirect: string; aud: string }
const authorizeQs = (c: Client, challenge: string, state = "st") =>
  new URLSearchParams({ response_type: "code", client_id: c.id, redirect_uri: c.redirect, scope: "openid profile email offline_access", state, code_challenge: challenge, code_challenge_method: "S256", resource: c.aud })
/** Already signed in: authorize returns a redirect URL (JSON form for fetch). */
const authorize = async (host: string, jar: Jar, c: Client, challenge: string, prefix = "/api/auth") => {
  const r = await req(host, `${prefix}/oauth2/authorize?${authorizeQs(c, challenge)}`, { jar, headers: { accept: "application/json" } })
  const body = r.headers.get("location") ?? (await r.json()).url
  return new URL(body, `http://${host}`)
}
const basic = (c: { id: string; secret: string }) => "Basic " + Buffer.from(`${c.id}:${c.secret}`).toString("base64")
const token = async (c: { id: string; secret: string }, body: Record<string, string>, host = new URL(ORIGIN).host) => {
  const r = await req(host, "/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(c) }, body: new URLSearchParams(body) })
  return { status: r.status, body: (await r.json()) as Record<string, any> }
}
const login = async (jar: Jar, c: Client, host = A_HOST) => {
  const { verifier, challenge } = pkce()
  const url = await authorize(host, jar, c, challenge)
  const code = url.searchParams.get("code")
  if (!code) throw new Error(`no code: ${url}`)
  const t = await token(c, { grant_type: "authorization_code", code, redirect_uri: c.redirect, code_verifier: verifier, resource: c.aud })
  expect(t.status).toBe(200)
  return t.body
}
const register = async (app: string, tok: string, permissions: Record<string, string[]>) => {
  const headers = { ...json(0), authorization: `Bearer ${tok}` }
  const current = await req(new URL(ORIGIN).host, `/v1/apps/${app}`, { headers })
  const manifest = current.ok ? await current.json() : null
  const body = { manifest_version: manifest?.manifest_version ?? 0, display_name: manifest?.display_name ?? app,
    permissions: Object.fromEntries(Object.entries(permissions).map(([r, actions]) => [r, { actions }])) }
  return req(new URL(ORIGIN).host, `/v1/apps/${app}`, { method: "PUT", headers: { ...headers, ...(current.ok ? { "if-match": current.headers.get("etag")! } : { "if-none-match": "*" }) }, body: JSON.stringify(body) })
}
const codeRows = async () => Number((await q(`select count(*)::int n from verification where value like '%"authorization_code"%'`))[0].n)

// ---- fixtures ------------------------------------------------------------------------------------------------------
let nexus: Client, warden: Client
let ids: Record<string, string> = {}
const ORG = (slug: string) => q<{ id: string }>(`select id from organization where slug = $1`, [slug]).then((r) => r[0]!.id)

beforeAll(async () => {
  await sh(["docker", "run", "-d", "--rm", "--name", PGC, "-e", "POSTGRES_PASSWORD=pw", "-p", `127.0.0.1:${PG_PORT}:5432`, "postgres:16"])
  for (let i = 0; ; i++) {
    try { await sh(["docker", "exec", PGC, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]); break } catch (e) { if (i > 60) throw e; await Bun.sleep(500) }
  }
  db = new pg.Pool({ connectionString: DB, max: 3 })
  await db.query(`create role ${APP_ROLE} login password '${APP_ROLE}-pw'`)
  for (const [e, n, r] of [["admin@noov.test", "Platform Admin", "admin"], ["owner@agrinas.test", "Agrinas Owner"], ["staff@agrinas.test", "Agrinas Staff"],
    ["nobody@agrinas.test", "No Access"], ["owner@noov.test", "Platform-org tenant owner"], ["staff2@agrinas.test", "Second Staff"]]) await cli("user", e!, n!, ...(r ? [r] : []))
  await cli("org", "noovoleum", "Noovoleum", "owner@noov.test", "--platform")
  await cli("org", "agrinas", "Agrinas", "owner@agrinas.test")
  await cli("member", "agrinas", "staff@agrinas.test", "member")
  await cli("member", "agrinas", "nobody@agrinas.test", "member")
  await cli("member", "agrinas", "staff2@agrinas.test", "member")
  await cli("ceiling", "agrinas", JSON.stringify({ "nexus:box": ["read", "command"], "warden:run": ["read"] }))
  // Apps (P7 path): app + one client each; nexus also does user login (redirect URI).
  const mk = async (app: string, aud: string) => {
    const o = JSON.parse(await cli("app", "create", app, "--audience", aud, "--redirect", `https://${app}.test/cb`))
    return { id: o.client_id, secret: o.client_secret, redirect: `https://${app}.test/cb`, aud } as Client
  }
  nexus = await mk("nexus", AUD)
  warden = await mk("warden", AUD_B)
  // M6: the server runs as the runtime role and does no DDL (cli above ran the migrations as the owner role).
  server = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0" }, stdout: Bun.file(`${process.env.TMPDIR ?? "/tmp"}/noov-proofs-server-${PORT}.log`), stderr: "inherit" })
  for (let i = 0; ; i++) {
    const ok = await fetch(`${BASE}/healthz`).then((r) => r.ok).catch(() => false)
    if (ok) break
    if (i > 120) throw new Error("server did not start")
    await Bun.sleep(250)
  }
  // Apps register their permissions over the real machine-token path.
  for (const [c, app, perms] of [[nexus, "nexus", { box: ["read", "command"] }], [warden, "warden", { run: ["read"] }]] as const) {
    const t = await token(c, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    const r = await register(app, t.body.access_token, perms)
    expect(r.status).toBe(200)
  }
  // Role with nexus access for staff; nobody@ keeps the builtin member role (no app permission).
  const owner = await signIn(A_HOST, "owner@agrinas.test")
  const agr = await ORG("agrinas")
  let r = await req(A_HOST, "/api/auth/organization/create-role", { method: "POST", jar: owner, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ organizationId: agr, role: "site_manager", permission: { "nexus:box": ["read"] } }) })
  expect(r.status).toBe(200)
  for (const email of ["staff@agrinas.test", "staff2@agrinas.test"]) {
    const m = (await q(`select m.id from member m join "user" u on u.id = m."userId" where u.email = $1`, [email]))[0].id
    r = await req(A_HOST, "/api/auth/organization/update-member-role", { method: "POST", jar: owner, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ organizationId: agr, memberId: m, role: "site_manager" }) })
    expect(r.status).toBe(200)
  }
  ids = Object.fromEntries((await q(`select email, id from "user"`)).map((u) => [u.email, u.id]))
}, 180_000)

afterAll(async () => {
  server?.kill()
  await db?.end()
  await sh(["docker", "rm", "-f", PGC]).catch(() => {})
})

// ---- P1 ------------------------------------------------------------------------------------------------------------
describe("P1 own JWKS + custom signer + not_before (§4.2)", () => {
  test("ES256 tokens verify against our JWKS; a published future key is never used before not_before", async () => {
    const kidNow = (await q(`select kid from signing_key order by created_at`))[0].kid
    const future = await cli("key", "rotate", "86400") // published now, eligible tomorrow
    const set = await (await fetch(`${BASE}/api/auth/jwks`)).json()
    expect(set.keys.map((k: any) => k.kid)).toContain(future)
    expect(set.keys.every((k: any) => k.alg === "ES256" && !("d" in k))).toBe(true)
    const disc = await (await req(new URL(ORIGIN).host, "/api/auth/.well-known/openid-configuration")).json()
    expect(disc.jwks_uri).toBe(`${ISSUER}/jwks`)
    expect(disc.issuer).toBe(ISSUER)
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const h = decodeProtectedHeader(t.access_token)
    expect(h.alg).toBe("ES256")
    expect(h.kid).toBe(kidNow)
    expect(h.typ).toBe("at+jwt")
    const { payload } = await jwtVerify(t.access_token, createLocalJWKSet(set), { issuer: ISSUER, audience: AUD, algorithms: ["ES256"] })
    expect(payload.sub).toBe(ids["staff@agrinas.test"])
    expect(decodeProtectedHeader(t.id_token).kid).toBe(kidNow)
    // Make the future key eligible: the next token uses it.
    await qa(`update signing_key set not_before = now() - interval '1 second' where kid = $1`, [future])
    const t2 = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(decodeProtectedHeader(t2.body.access_token).kid).toBe(future)
  })
  test("no eligible key -> no token (fail closed)", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const { verifier, challenge } = pkce()
    const code = (await authorize(A_HOST, jar, nexus, challenge)).searchParams.get("code")!
    await qa(`update signing_key set not_before = now() + interval '1 day'`)
    try {
      const t = await token(nexus, { grant_type: "authorization_code", code, redirect_uri: nexus.redirect, code_verifier: verifier, resource: AUD })
      expect(t.status).toBeGreaterThanOrEqual(400)
      expect(t.body?.access_token).toBeUndefined()
    } finally {
      await qa(`update signing_key set not_before = now() - interval '1 second' where kid = (select kid from signing_key order by created_at limit 1)`)
    }
  })
})

// ---- P2 ------------------------------------------------------------------------------------------------------------
describe("P2 pre-code app-access guard (§11.2)", () => {
  test("already signed in, no app permission: access_denied/no_app_access, state+iss kept, no code row", async () => {
    const jar = await signIn(A_HOST, "nobody@agrinas.test")
    const before = await codeRows()
    const url = await authorize(A_HOST, jar, nexus, pkce().challenge)
    expect(`${url.origin}${url.pathname}`).toBe(nexus.redirect)
    expect(url.searchParams.get("error")).toBe("access_denied")
    expect(url.searchParams.get("error_description")).toBe("no_app_access")
    expect(url.searchParams.get("state")).toBe("st")
    expect(url.searchParams.get("iss")).toBe(ISSUER)
    expect(url.searchParams.get("code")).toBeNull()
    expect(await codeRows()).toBe(before)
  })
  test("continuation: sign-in carrying oauth_query re-enters authorize; still no code row", async () => {
    const before = await codeRows()
    const first = await req(A_HOST, `/api/auth/oauth2/authorize?${authorizeQs(nexus, pkce().challenge)}`, { headers: { accept: "application/json" } })
    const signed = new URL(first.headers.get("location") ?? (await first.json()).url, BASE).search.slice(1)
    const r = await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", jar: {}, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: "nobody@agrinas.test", password: PW, oauth_query: signed }) })
    const url = new URL((await r.json()).url)
    expect(url.searchParams.get("error_description")).toBe("no_app_access")
    expect(await codeRows()).toBe(before)
  })
  test("consent path: access lost between consent page and consent POST; the re-entry is gated, no code row", async () => {
    const c = JSON.parse(await sh([NODE, "dist/server/server/cli.js", "client", "consenting", "https://consenting.test/cb"], { RESOURCE: AUD, SKIP_CONSENT: "0" }))
    const client: Client = { id: c.client_id, secret: c.client_secret, redirect: "https://consenting.test/cb", aud: AUD }
    const jar = await signIn(A_HOST, "staff@agrinas.test") // has nexus access now
    const consentUrl = await authorize(A_HOST, jar, client, pkce().challenge)
    expect(consentUrl.pathname).toBe("/consent") // the provider asks for consent; no code yet
    const before = await codeRows()
    const uid = ids["staff@agrinas.test"]
    const role = (await q(`select role from member where "userId" = $1`, [uid]))[0].role
    await qa(`update member set role = 'member' where "userId" = $1`, [uid]) // access lost
    try {
      const r = await req(A_HOST, "/api/auth/oauth2/consent", { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` },
        body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }) })
      const url = new URL((await r.json()).url)
      expect(url.searchParams.get("error_description")).toBe("no_app_access")
      expect(url.searchParams.get("code")).toBeNull()
      expect(await codeRows()).toBe(before)
    } finally {
      await qa(`update member set role = $2 where "userId" = $1`, [uid, role])
    }
    // The denied consent POST still stored the consent row (Better Auth writes it before re-entering authorize,
    // authorize-*.mjs:254-270). Consent is not access: with access restored the next authorize yields a code, without
    // a consent page; the gate, not the flow, made the difference above.
    const ok = await authorize(A_HOST, jar, client, pkce().challenge)
    expect(`${ok.origin}${ok.pathname}`).toBe(client.redirect)
    expect(ok.searchParams.get("code")).toBeTruthy()
  })
  test("membership removed before code exchange -> invalid_grant", async () => {
    const jar = await signIn(A_HOST, "staff2@agrinas.test")
    const { verifier, challenge } = pkce()
    const code = (await authorize(A_HOST, jar, nexus, challenge)).searchParams.get("code")!
    expect(code).toBeTruthy()
    // Hash parity (m1): the guard finds a fresh code by sha256-base64url, as the provider stores it.
    expect((await q(`select count(*)::int n from verification where identifier = $1`, [createHash("sha256").update(code).digest("base64url")]))[0].n).toBe(1)
    const role = (await q(`select role from member where "userId" = $1`, [ids["staff2@agrinas.test"]]))[0].role
    await qa(`update member set role = 'member' where "userId" = $1`, [ids["staff2@agrinas.test"]]) // loses nexus permission
    const t = await token(nexus, { grant_type: "authorization_code", code, redirect_uri: nexus.redirect, code_verifier: verifier, resource: AUD })
    expect(t.status).toBe(400)
    expect(t.body.error).toBe("invalid_grant")
    await qa(`update member set role = $2 where "userId" = $1`, [ids["staff2@agrinas.test"], role])
  })
  test("membership removed before refresh -> invalid_grant", async () => {
    const t = await login(await signIn(A_HOST, "staff2@agrinas.test"), nexus)
    await qa(`delete from member where "userId" = $1`, [ids["staff2@agrinas.test"]])
    const r = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe("invalid_grant")
  })
})

// ---- P3 ------------------------------------------------------------------------------------------------------------
describe("P3 pooled-connection audit attribution (CONSOLE §4.2)", () => {
  test("concurrent, differently attributed writes on a 2-connection pool: every audit row names its own actor", async () => {
    const owner = await signIn(A_HOST, "owner@agrinas.test")
    const admin = await signIn(A_HOST, "admin@noov.test")
    const agr = await ORG("agrinas")
    const N = 12
    const start = Number((await q(`select coalesce(max(id),0)::int m from audit_event`))[0].m)
    await Promise.all(Array.from({ length: N }, (_, i) => {
      const asOwner = i % 2 === 0
      return req(A_HOST, "/api/auth/organization/create-role", {
        method: "POST", jar: asOwner ? owner : admin, headers: { ...json(0), origin: `http://${A_HOST}` },
        // admin is not a member of agrinas: Better Auth rejects -> nothing written; only owner rows may appear.
        body: JSON.stringify({ organizationId: agr, role: `p3_${asOwner ? "o" : "a"}_${i}`, permission: { "nexus:box": ["read"] } }),
      })
    }).concat(Array.from({ length: N }, (_, i) =>
      // A second actor writing concurrently: the platform admin sets ceilings (our /v1 adapter).
      req(A_HOST, `/v1/orgs/${agr}/ceiling`, { method: "PUT", jar: admin, headers: json(0), body: JSON.stringify({ permissions: { "nexus:box": ["read", "command"], "warden:run": ["read"], ...(i % 2 ? {} : { "nexus:box": ["read", "command"] }) } }) }))))
    const rows = await q<{ tbl: string; actor: string; operation: string; row_id: string }>(`select tbl, actor, operation, row_id from audit_event where id > $1`, [start])
    const roleRows = rows.filter((r) => r.tbl === "organizationRole")
    const ceilRows = rows.filter((r) => r.tbl === "acl_org_ceiling")
    expect(roleRows.length).toBe(N / 2)
    expect(roleRows.every((r) => r.actor === `user:${ids["owner@agrinas.test"]}` && r.operation === "POST /api/auth/organization/create-role")).toBe(true)
    expect(ceilRows.length).toBeGreaterThan(0)
    expect(ceilRows.every((r) => r.actor === `user:${ids["admin@noov.test"]}` && r.operation === "orgs.ceiling.set")).toBe(true)
    // The connection never carries context out of its transaction.
    const c = await db.connect()
    expect((await c.query(`select coalesce(current_setting('noov.actor', true), '') a`)).rows[0].a).toBe("")
    c.release()
  })
  test("in-process, 1-connection pool: callback (pool.query) and promise (pool.connect) writers interleave; context never leaks", async () => {
    // The server's own db.ts, on a pool of ONE connection, so every writer waits for the previous one's release.
    Object.assign(process.env, { DATABASE_URL: DB, DB_POOL_MAX: "1" })
    const { pool, asActor } = await import("../server/db.ts")
    const start = Number((await q(`select coalesce(max(id),0)::int m from audit_event`))[0].m)
    const N = 20
    await Promise.all(Array.from({ length: N }, (_, i) => asActor({ actor: `p3:${i}`, op: `op${i}` }, async () => {
      if (i % 2) return pool.query(`insert into acl_org_ceiling values ($1, 'nexus:box', 'read')`, [`p3-${i}`])
      const c = await pool.connect()
      try {
        await c.query("begin")
        await c.query(`insert into acl_org_ceiling values ($1, 'nexus:box', 'read')`, [`p3-${i}`])
        await c.query("commit")
      } finally { c.release() }
    })))
    const rows = await q<{ actor: string; operation: string; row_id: string | null }>(
      `select actor, operation, row_id from audit_event where id > $1 and tbl = 'acl_org_ceiling'`, [start])
    expect(rows.length).toBe(N)
    const written = await q<{ org_id: string }>(`select org_id from acl_org_ceiling where org_id like 'p3-%'`)
    expect(written.length).toBe(N)
    expect(rows.map((r) => r.actor).sort()).toEqual(Array.from({ length: N }, (_, i) => `p3:${i}`).sort())
    expect(rows.every((r) => r.operation === `op${r.actor.split(":")[1]}`)).toBe(true)
    expect(rows.every((r) => r.row_id === `p3-${r.actor.split(":")[1]}`)).toBe(true) // the actor of THIS row's writer
    // §3.3/§4.4: a repeatable read sees one revision despite a committed concurrent tree mutation.
    const { readSnapshot } = await import("../server/db.ts")
    const agr = await ORG("agrinas")
    try {
      await readSnapshot(async (c) => {
        expect((await c.query(`show transaction_isolation`)).rows[0].transaction_isolation).toBe("repeatable read")
        expect((await c.query(`show transaction_read_only`)).rows[0].transaction_read_only).toBe("on")
        expect((await c.query(`select status from organization where id = $1`, [agr])).rows[0].status).toBe("active")
        await qa(`update organization set status = 'suspended' where id = $1`, [agr])
        expect((await c.query(`select status from organization where id = $1`, [agr])).rows[0].status).toBe("active")
      })
      expect((await pool.query(`select status from organization where id = $1`, [agr])).rows[0].status).toBe("suspended")
      await expect(readSnapshot(async () => { throw new Error("snapshot rollback") })).rejects.toThrow("snapshot rollback")
    } finally { await qa(`update organization set status = 'active' where id = $1`, [agr]) }
    // Nothing survives the transaction on the (only) connection.
    expect((await pool.query(`select coalesce(current_setting('noov.actor', true), '') a`)).rows[0].a).toBe("")
    await pool.end()
  })
  test("privileged write without context fails closed", async () => {
    await expect(q(`insert into acl_org_ceiling values ('x','nexus:box','read')`)).rejects.toThrow(/unattributed write/)
  })
})

// ---- P4 ------------------------------------------------------------------------------------------------------------
describe("P4 two hosts, one issuer (§6.1a)", () => {
  test("sign in on host A's /auth alias, authorize + refresh as host B's client on host B; issuer identical", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test", "/auth")
    const set = (await req(A_HOST, "/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: "staff@agrinas.test", password: PW }) })).headers.getSetCookie()
    expect(set.some((c) => /domain=localhost/i.test(c))).toBe(true) // shared cookie domain
    // Give staff warden access so B's client is allowed.
    await qa(`update "organizationRole" set permission = $1 where role = 'site_manager'`, [JSON.stringify({ "nexus:box": ["read"], "warden:run": ["read"] })])
    const { verifier, challenge } = pkce()
    const url = await authorize(B_HOST, jar, warden, challenge, "/auth") // same cookie jar, other host
    expect(url.searchParams.get("iss")).toBe(ISSUER)
    const code = url.searchParams.get("code")!
    expect(code).toBeTruthy()
    const t = await token(warden, { grant_type: "authorization_code", code, redirect_uri: warden.redirect, code_verifier: verifier, resource: AUD_B })
    expect(t.status).toBe(200)
    expect(decodeJwt(t.body.access_token).iss).toBe(ISSUER)
    expect(decodeJwt(t.body.id_token).iss).toBe(ISSUER)
    const r = await token(warden, { grant_type: "refresh_token", refresh_token: t.body.refresh_token, resource: AUD_B })
    expect(r.status).toBe(200)
    expect(decodeJwt(r.body.access_token).iss).toBe(ISSUER)
    // §6.1a: discovery is canonical-only; both hosts' tokens name that one issuer.
    const disc = await (await req(new URL(ORIGIN).host, "/api/auth/.well-known/openid-configuration")).json()
    expect(disc.issuer).toBe(ISSUER)
  })
  test("a host outside the allow-list is not served as an alias (404, no cookie)", async () => {
    const r = await req(`evil.localhost:${PORT}`, "/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://evil.localhost:${PORT}` }, body: JSON.stringify({ email: "staff@agrinas.test", password: PW }) })
    expect(r.status).toBe(404)
    expect(r.headers.getSetCookie().length).toBe(0)
  })
})

// ---- P5 ------------------------------------------------------------------------------------------------------------
describe("P5 refresh refusal (§7.1, §7.3)", () => {
  test("after ban", async () => {
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const admin = await signIn(A_HOST, "admin@noov.test")
    const r = await req(A_HOST, "/api/auth/admin/ban-user", { method: "POST", jar: admin, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ userId: ids["staff@agrinas.test"] }) })
    expect(r.status).toBe(200)
    const x = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(x.status).toBe(400)
    expect(x.body.error).toBe("invalid_grant")
    await req(A_HOST, "/api/auth/admin/unban-user", { method: "POST", jar: admin, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ userId: ids["staff@agrinas.test"] }) })
  })
  test("after POST /v1/sessions/{sid}/end (client-authenticated, grant-bound)", async () => {
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const sid = decodeJwt(t.id_token).sid as string
    expect(sid).toBeTruthy()
    let r = await req(new URL(ORIGIN).host, `/v1/sessions/${sid}/end`, { method: "POST", headers: { authorization: basic(warden) } })
    expect(r.status).toBe(403) // warden holds no grant bound to this sid
    r = await req(new URL(ORIGIN).host, `/v1/sessions/${sid}/end`, { method: "POST", headers: { authorization: basic({ id: nexus.id, secret: "wrong" }) } })
    expect(r.status).toBe(401)
    r = await req(new URL(ORIGIN).host, `/v1/sessions/${sid}/end`, { method: "POST", headers: { authorization: basic(nexus) } })
    expect(r.status).toBe(204)
    const x = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(x.status).toBe(400)
    expect(x.body.error).toBe("invalid_grant")
  })
  test("after sign-out", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const t = await login(jar, nexus)
    const r = await req(A_HOST, "/api/auth/sign-out", { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: "{}" })
    expect(r.status).toBe(200)
    const x = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(x.body.error).toBe("invalid_grant")
  })
  test("authTime older than 90 days (and missing)", async () => {
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    await q(`update "oauthRefreshToken" set "authTime" = now() - interval '91 days' where "userId" = $1 and revoked is null`, [ids["staff@agrinas.test"]])
    let x = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(x.body.error).toBe("invalid_grant")
    const t2 = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    await q(`update "oauthRefreshToken" set "authTime" = now() - interval '89 days' where "userId" = $1 and revoked is null`, [ids["staff@agrinas.test"]])
    x = await token(nexus, { grant_type: "refresh_token", refresh_token: t2.refresh_token, resource: AUD })
    expect(x.status).toBe(200) // 89 days: still inside the absolute lifetime
    await q(`update "oauthRefreshToken" set "authTime" = null where "userId" = $1 and revoked is null`, [ids["staff@agrinas.test"]])
    x = await token(nexus, { grant_type: "refresh_token", refresh_token: x.body.refresh_token, resource: AUD })
    expect(x.body.error).toBe("invalid_grant")
  })
})

// ---- P6 ------------------------------------------------------------------------------------------------------------
describe("P6 reserved platform_* roles (§3.6, CONSOLE §0)", () => {
  const post = (jar: Jar, path: string, body: unknown) =>
    req(A_HOST, `/api/auth/organization/${path}`, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })
  test("outside the platform org: create-role, rename, update-member-role, invitation, add-member all rejected", async () => {
    const owner = await signIn(A_HOST, "owner@agrinas.test")
    const agr = await ORG("agrinas")
    let r = await post(owner, "create-role", { organizationId: agr, role: "platform_admin", permission: { "nexus:box": ["read"] } })
    expect(r.status).toBe(403)
    r = await post(owner, "create-role", { organizationId: agr, role: "Platform_Admin", permission: { "nexus:box": ["read"] } })
    expect(r.status).toBe(400) // outside the grammar, before Better Auth case-folds it
    r = await post(owner, "update-role", { organizationId: agr, roleName: "site_manager", data: { roleName: "platform_support" } })
    expect(r.status).toBe(403)
    const m = (await q(`select m.id from member m where m."userId" = $1`, [ids["nobody@agrinas.test"]]))[0].id
    r = await post(owner, "update-member-role", { organizationId: agr, memberId: m, role: "platform_admin" })
    expect(r.status).toBe(403)
    r = await post(owner, "update-member-role", { organizationId: agr, memberId: m, role: ["member", "platform_owner"] })
    expect(r.status).toBe(403)
    r = await post(owner, "invite-member", { organizationId: agr, email: "x@agrinas.test", role: "platform_auditor" })
    expect(r.status).toBe(403)
    // addMember has no HTTP route (server-only); the organizationHooks gate covers it (here via the CLI path).
    await expect(cli("member", "agrinas", "owner@noov.test", "platform_admin")).rejects.toThrow(/reserved_role/)
    expect((await q(`select count(*)::int n from "organizationRole" where role like 'platform%'`))[0].n).toBe(0)
    expect((await q(`select count(*)::int n from member where role like '%platform_%'`))[0].n).toBe(0)
  })
  test("tenant owner of the platform org cannot assign platform_* roles", async () => {
    const owner = await signIn(A_HOST, "owner@noov.test") // Better Auth made them `owner` of the platform org
    const noov = await ORG("noovoleum")
    await cli("member", "noovoleum", "staff@agrinas.test", "member")
    const m = (await q(`select id from member where "userId" = $1 and "organizationId" = $2`, [ids["staff@agrinas.test"], noov]))[0].id
    // B1: platform roles are code constants (never rows), and the platform org takes no native mutation from a session.
    for (const [path, body] of [
      ["create-role", { organizationId: noov, role: "platform_admin", permission: {} }],
      ["create-role", { organizationId: noov, role: "staff_x", permission: {} }],
      ["update-member-role", { organizationId: noov, memberId: m, role: "platform_admin" }],
      ["invite-member", { organizationId: noov, email: "y@noov.test", role: "platform_admin" }],
      ["invite-member", { organizationId: noov, email: "y@noov.test", role: "member" }],
      ["update", { organizationId: noov, data: { slug: "not-noovoleum" } }],
    ] as const) {
      const r = await post(owner, path, body)
      expect([path, r.status]).toEqual([path, 403])
    }
    expect((await q(`select count(*)::int n from "organizationRole" where "organizationId" = $1`, [noov]))[0].n).toBe(0)
    expect((await q(`select slug from organization where id = $1`, [noov]))[0].slug).toBe("noovoleum")
    expect((await q(`select count(*)::int n from member where role like '%platform_%'`))[0].n).toBe(0)
    // The platform-admin path (CLI = system actor, later the /v1/admin adapter) can, in the platform org only.
    await cli("member", "noovoleum", "admin@noov.test", "platform_owner")
    expect((await q(`select role from member where "userId" = $1 and "organizationId" = $2`, [ids["admin@noov.test"], noov]))[0].role).toBe("platform_owner")
  })
})

// ---- P7 ------------------------------------------------------------------------------------------------------------
describe("P7 app onboarding + machine registration (§8.0, §8.1)", () => {
  const H = () => new URL(ORIGIN).host
  test("cli app create: one confidential client bound to the app with machine scopes apps:register + decisions", async () => {
    const o = JSON.parse(await cli("app", "create", "ledger", "--audience", "https://ledger.test"))
    const row = (await q(`select a.audience, c."clientCredentialsScopes" s, c."tokenEndpointAuthMethod" m from acl_app a join "oauthClient" c on c."clientId" = a.client_id where a.app = 'ledger'`))[0]
    expect(row.audience).toBe("https://ledger.test")
    expect(row.m).toBe("client_secret_basic")
    const scopes = Array.isArray(row.s) ? row.s : String(row.s).startsWith("[") ? JSON.parse(row.s) : String(row.s).split(",")
    expect([...scopes].sort()).toEqual(["apps:register", "decisions"])
    const t = await token({ id: o.client_id, secret: o.client_secret }, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    expect(t.status).toBe(200)
    const p = decodeJwt(t.body.access_token)
    expect(p.aud).toBe(`${ORIGIN}/v1/apps`)
    expect(p.scope).toBe("apps:register")
    expect(p.sub).toBe(o.client_id)
    let r = await register("ledger", t.body.access_token, { entry: ["read"] })
    expect(r.status).toBe(200)
    expect((await q(`select count(*)::int n from acl_permission where app = 'ledger'`))[0].n).toBe(1)
    // App A's client cannot register app B.
    r = await register("nexus", t.body.access_token, { box: ["read"] })
    expect(r.status).toBe(403)
    // A decisions-scoped token (other audience) is not a registration credential.
    const d = await token({ id: o.client_id, secret: o.client_secret }, { grant_type: "client_credentials", scope: "decisions", resource: `${ORIGIN}/v1/decisions` })
    expect(d.status).toBe(200)
    expect(decodeJwt(d.body.access_token).aud).toBe(`${ORIGIN}/v1/decisions`)
    r = await register("ledger", d.body.access_token, {})
    expect(r.status).toBe(401)
  })
  test("the shared ACL_REGISTER_TOKEN path is gone", async () => {
    const r = await register("nexus", process.env.ACL_REGISTER_TOKEN ?? "anything", {})
    expect(r.status).toBe(401)
    // A user access token (has orgs + sid) is rejected too.
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const r2 = await register("nexus", t.access_token, {})
    expect(r2.status).toBe(401)
  })
  test("secret rotation: two secrets valid at once, old one revocable", async () => {
    const neu = JSON.parse(await cli("app", "rotate-secret", "warden")).client_secret as string
    const grant = { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` }
    expect((await token(warden, grant)).status).toBe(200) // old
    expect((await token({ id: warden.id, secret: neu }, grant)).status).toBe(200) // new
    await cli("app", "revoke-old", "warden")
    expect((await token(warden, grant)).status).toBe(401)
    expect((await token({ id: warden.id, secret: neu }, grant)).status).toBe(200)
    warden.secret = neu // later proofs must use the current credential, not the explicitly revoked one
  })
})

// ---- P8: R-proofs fix round (B1/M1-M8 closures) ------------------------------------------------------------------
describe("P8 review closures (R-proofs)", () => {
  const H = () => new URL(ORIGIN).host
  const post = (jar: Jar, path: string, body: unknown, host = A_HOST) =>
    req(host, `/api/auth/${path}`, { method: "POST", jar, headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify(body) })

  test("M1: authorize without resource -> invalid_target; machine audience refused in user flows", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const { challenge } = pkce()
    const qs = authorizeQs(nexus, challenge); qs.delete("resource")
    let r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toBe("invalid_target")
    qs.set("resource", `${ORIGIN}/v1/decisions`)
    r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toBe("invalid_target")
  })
  test("M1: code for app A cannot be exchanged for a sibling or machine audience", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    for (const other of [AUD_B, `${ORIGIN}/v1/apps`, `${ORIGIN}/v1/decisions`]) {
      const { verifier, challenge } = pkce()
      const code = (await authorize(A_HOST, jar, nexus, challenge)).searchParams.get("code")!
      expect(code).toBeTruthy()
      const t = await token(nexus, { grant_type: "authorization_code", code, redirect_uri: nexus.redirect, code_verifier: verifier, resource: other })
      expect([other, t.status, t.body.access_token]).toEqual([other, 400, undefined])
    }
  })
  test("§4.3.1: more than one application resource -> invalid_target on authorize, code exchange and client_credentials", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const before = await codeRows()
    const qs = authorizeQs(nexus, pkce().challenge); qs.append("resource", AUD_B)
    let r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toBe("invalid_target")
    expect(await codeRows()).toBe(before)
    const form = async (c: Client, pairs: Array<[string, string]>) => {
      const res = await req(H(), "/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(c) }, body: new URLSearchParams(pairs) })
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    // Repeated form keys: better-call keeps only the last one, the provider re-parses all of them.
    let t = await form(nexus, [["grant_type", "client_credentials"], ["scope", "apps:register"], ["resource", `${ORIGIN}/v1/apps`], ["resource", `${ORIGIN}/v1/decisions`]])
    expect([t.status, t.body.error, t.body.access_token]).toEqual([400, "invalid_target", undefined])
    const { verifier, challenge } = pkce()
    const code = (await authorize(A_HOST, jar, nexus, challenge)).searchParams.get("code")!
    t = await form(nexus, [["grant_type", "authorization_code"], ["code", code], ["redirect_uri", nexus.redirect], ["code_verifier", verifier], ["resource", AUD_B], ["resource", AUD]])
    expect([t.status, t.body.error, t.body.access_token]).toEqual([400, "invalid_target", undefined])
    // The same resource twice is still one application resource.
    t = await form(nexus, [["grant_type", "client_credentials"], ["scope", "apps:register"], ["resource", `${ORIGIN}/v1/apps`], ["resource", `${ORIGIN}/v1/apps`]])
    expect(t.status).toBe(200)
  })
  test("M8: POST /oauth2/authorize (form body) is gated like GET", async () => {
    const jar = await signIn(A_HOST, "nobody@agrinas.test")
    const before = await codeRows()
    const r = await req(A_HOST, "/api/auth/oauth2/authorize", { method: "POST", jar, headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", origin: `http://${A_HOST}` }, body: authorizeQs(nexus, pkce().challenge) })
    const loc = r.headers.get("location") ?? (await r.json()).url
    expect(new URL(loc).searchParams.get("error_description")).toBe("no_app_access")
    expect(await codeRows()).toBe(before)
  })
  test("M8: unregistered redirect_uri and unlinked resource fail closed with 400, no redirect", async () => {
    const jar = await signIn(A_HOST, "nobody@agrinas.test")
    const qs = authorizeQs(nexus, pkce().challenge)
    qs.set("redirect_uri", "https://evil.test/cb")
    let r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    expect(r.status).toBe(400)
    expect(r.headers.get("location")).toBeNull()
    const qs2 = authorizeQs(nexus, pkce().challenge); qs2.set("resource", "https://unlinked.test")
    r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs2}`, { jar, headers: { accept: "application/json" } })
    expect(r.status).toBe(400)
  })
  test("M8: prompt=none without app access fails closed (no code)", async () => {
    const jar = await signIn(A_HOST, "nobody@agrinas.test")
    const before = await codeRows()
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "none")
    const r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    const loc = r.headers.get("location") ?? (await r.json()).url
    expect(new URL(loc).searchParams.get("code")).toBeNull()
    expect(await codeRows()).toBe(before)
  })
  test("M2: get-session issues no session JWT", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const r = await req(A_HOST, "/api/auth/get-session", { jar })
    expect(r.status).toBe(200)
    expect(r.headers.get("set-auth-jwt")).toBeNull()
  })
  test("M4/CONSOLE §5: native client-mutation, rotate-secret, impersonation and org-delete routes are off", async () => {
    const admin = await signIn(A_HOST, "admin@noov.test")
    for (const path of ["oauth2/client/rotate-secret", "oauth2/update-client", "oauth2/create-client", "admin/oauth2/create-client", "admin/impersonate-user", "admin/set-user-password", "organization/delete"]) {
      const r = await post(admin, path, { client_id: nexus.id, userId: ids["staff@agrinas.test"], organizationId: await ORG("agrinas") })
      expect([path, r.status]).toEqual([path, 404])
    }
    // nexus's secret still works (rotate-secret did not run).
    expect((await token(nexus, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })).status).not.toBe(401)
  })
  test("M5: machine token lifetime <= 600 s; client_credentials without resource -> invalid_target", async () => {
    const t = await token(nexus, { grant_type: "client_credentials", scope: "decisions", resource: `${ORIGIN}/v1/decisions` })
    expect(t.status).toBe(200)
    const p = decodeJwt(t.body.access_token)
    expect(p.exp! - p.iat!).toBeLessThanOrEqual(600)
    const x = await token(nexus, { grant_type: "client_credentials", scope: "decisions" })
    expect(x.status).toBe(400)
    expect(x.body.error).toBe("invalid_target")
    expect(x.body.access_token).toBeUndefined()
  })
  test("M8/m6: verifyMachineToken rejects a user token for the machine audience shape and a disabled client's token", async () => {
    const d = await token(nexus, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    await qa(`update "oauthClient" set disabled = true where "clientId" = $1`, [nexus.id])
    try {
      const r = await register("nexus", d.body.access_token, { box: ["read", "command"] })
      expect(r.status).toBe(401)
    } finally { await qa(`update "oauthClient" set disabled = false where "clientId" = $1`, [nexus.id]) }
  })
  test("m9: machine scopes are not requestable in a user flow", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("scope", "openid apps:register")
    const r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    const loc = r.headers.get("location") ?? (await r.json().catch(() => ({}))).url
    expect(loc ? new URL(loc, BASE).searchParams.get("code") : null).toBeNull()
  })
  test("M7: renaming the platform org is refused, and a different org taking the slug gains nothing", async () => {
    const owner = await signIn(A_HOST, "owner@noov.test")
    const r = await post(owner, "organization/update", { organizationId: await ORG("noovoleum"), data: { slug: "x-noov" } })
    expect(r.status).toBe(403)
    expect((await q(`select org_id from noov_platform`))[0].org_id).toBe(await ORG("noovoleum"))
  })
  test("M6: the runtime role cannot disable triggers, rewrite or delete audit rows", async () => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try {
      for (const sql of [`alter table member disable trigger noov_audit`, `drop trigger noov_audit on member`, `update audit_event set actor = 'x'`,
        `delete from audit_event`, `create or replace function noov_audit() returns trigger language plpgsql as $$ begin return null; end $$`]) {
        await expect(app.query(sql)).rejects.toThrow(/permission denied|must be owner|append-only/)
      }
      // ...but it can do its job: insert an attributed audit row via a normal write.
      const c = await app.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor', 'test:m6', true)")
        await c.query(`insert into acl_org_ceiling values ('m6-org', 'nexus:box', 'read')`)
        await c.query("commit")
      } finally { c.release() }
      expect((await q(`select count(*)::int n from audit_event where actor = 'test:m6'`))[0].n).toBe(1)
    } finally { await app.end() }
  })
  test("M8: session past expiresAt and an expired ban are handled both ways", async () => {
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    await qa(`update "user" set banned = true, "banExpires" = now() - interval '1 minute' where id = $1`, [ids["staff@agrinas.test"]])
    let x = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
    expect(x.status).toBe(200) // ban expired: allowed
    await qa(`update "user" set banned = false, "banExpires" = null where id = $1`, [ids["staff@agrinas.test"]])
    const sid = (await q(`select "sessionId" s from "oauthRefreshToken" where token = $1`, [createHash("sha256").update(x.body.refresh_token).digest("base64url")]))[0].s
    await q(`update session set "expiresAt" = now() - interval '1 second' where id = $1`, [sid])
    x = await token(nexus, { grant_type: "refresh_token", refresh_token: x.body.refresh_token, resource: AUD })
    expect(x.body.error).toBe("invalid_grant")
  })
  test("M3: POST /v1/sessions/{sid}/end revokes access tokens and fires back-channel logout", async () => {
    let got: string | undefined
    const stub = Bun.serve({ port: 0, fetch: async (r) => { got = new URLSearchParams(await r.text()).get("logout_token") ?? undefined; return new Response(null, { status: 200 }) } })
    try {
      // SafeUrlSchema forbids private hosts at registration; the test points the existing client at a local stub directly.
      await qa(`update "oauthClient" set "backchannelLogoutUri" = $1 where "clientId" = $2`, [`http://127.0.0.1:${stub.port}/bcl`, nexus.id])
      const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
      const sid = decodeJwt(t.id_token).sid as string
      const r = await req(H(), `/v1/sessions/${sid}/end`, { method: "POST", headers: { authorization: basic(nexus) } })
      expect(r.status).toBe(204)
      for (let i = 0; i < 40 && !got; i++) await Bun.sleep(100)
      expect(got).toBeTruthy()
      expect(decodeProtectedHeader(got!).typ).toBe("logout+jwt")
      expect(decodeJwt(got!).sid).toBe(sid)
      // Real oracle: the session row is gone and the (offline) refresh grant is refused.
      expect((await q(`select count(*)::int n from session where id = $1`, [sid]))[0].n).toBe(0)
      expect((await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })).body.error).toBe("invalid_grant")
    } finally {
      stub.stop(true)
      await qa(`update "oauthClient" set "backchannelLogoutUri" = null where "clientId" = $1`, [nexus.id])
    }
  })
  test("m7: the /auth alias serves public-alias paths only", async () => {
    for (const path of ["/auth/oauth2/token", "/auth/oauth2/userinfo", "/auth/admin/list-users", "/auth/jwks"]) {
      const r = await req(A_HOST, path, { method: path.endsWith("token") ? "POST" : "GET" })
      expect([path, r.status]).toEqual([path, 404])
    }
  })
})

// ---- P9: R-proofs delta closures ------------------------------------------------------------------------------------
describe("P9 delta closures (R-proofs-delta)", () => {
  const H = () => new URL(ORIGIN).host
  const post = (jar: Jar, path: string, body: unknown) =>
    req(A_HOST, `/api/auth/organization/${path}`, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })

  test("B1: conflicting selectors cannot reach the platform org (active-platform rename, foreign invitation)", async () => {
    const noov = await ORG("noovoleum"), agr = await ORG("agrinas")
    const owner = await signIn(A_HOST, "owner@noov.test")
    // owner@noov is also invited into agrinas: a tenant invitation id to smuggle.
    const agrOwner = await signIn(A_HOST, "owner@agrinas.test")
    let r = await post(agrOwner, "invite-member", { organizationId: agr, email: "owner@noov.test", role: "member" })
    expect(r.status).toBe(200)
    const tenantInv = (await r.json()).id as string
    expect((await post(owner, "set-active", { organizationId: noov })).status).toBe(200)
    r = await post(owner, "update", { data: { slug: "changed" }, invitationId: tenantInv })
    expect(r.status).toBe(403)
    // platform invitation (fixture) + tenant org selector on accept/reject/cancel
    const [pinv] = await qa<{ id: string }>(`insert into invitation (id, "organizationId", email, role, status, "inviterId", "expiresAt", "createdAt")
      values ('pinv-' || md5(random()::text), $1, 'staff@agrinas.test', 'member', 'pending', $2, now() + interval '1 day', now()) returning id`, [noov, ids["owner@noov.test"]])
    const staff = await signIn(A_HOST, "nobody@agrinas.test")
    await qa(`update invitation set email = 'nobody@agrinas.test' where id = $1`, [pinv!.id])
    for (const path of ["accept-invitation", "reject-invitation"]) {
      r = await post(staff, path, { invitationId: pinv!.id, organizationId: agr })
      expect([path, r.status]).toEqual([path, 403])
    }
    r = await post(owner, "cancel-invitation", { invitationId: pinv!.id, organizationId: agr })
    expect(r.status).toBe(403)
    expect((await q(`select slug from organization where id = $1`, [noov]))[0].slug).toBe("noovoleum")
    expect((await q(`select status from invitation where id = $1`, [pinv!.id]))[0].status).toBe("pending")
    expect((await q(`select count(*)::int n from member where "organizationId" = $1 and "userId" = $2`, [noov, ids["nobody@agrinas.test"]]))[0].n).toBe(0)
  })
  test("N2: platform roles pass catalog + ceiling (empty platform ceiling -> no auth:* permissions)", async () => {
    const t = await token(warden, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    // register a tiny 'auth' catalog through a dedicated app (code-defined roles reference auth:*)
    const authApp = JSON.parse(await cli("app", "create", "auth", "--audience", `${ORIGIN}/console`))
    const at = await token({ id: authApp.client_id, secret: authApp.client_secret } as Client, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    let r = await register("auth", at.body.access_token, { org: ["read", "manage"] })
    expect(r.status).toBe(200)
    void t
    const me = async () => {
      const jar = await signIn(A_HOST, "admin@noov.test")
      const body = await (await req(H(), "/v1/me", { jar })).json()
      return (body.orgs.find((o: any) => o.slug === "noovoleum")?.permissions ?? []) as string[]
    }
    await qa(`delete from acl_org_ceiling where org_id = $1`, [await ORG("noovoleum")])
    expect(await me()).toEqual([]) // empty ceiling: nothing
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org": ["read"] }))
    expect(await me()).toEqual(["auth:org:read"]) // in ceiling AND catalog; auth:user:* not in catalog
  })
  test("N3: sign-in after an expired temporary ban works (Better Auth's anonymous auto-unban is allowed)", async () => {
    await qa(`update "user" set banned = true, "banExpires" = now() - interval '1 minute' where id = $1`, [ids["staff2@agrinas.test"]])
    await signIn(A_HOST, "staff2@agrinas.test")
    expect((await q(`select banned from "user" where id = $1`, [ids["staff2@agrinas.test"]]))[0].banned).toBe(false)
    // ...but an anonymous privilege change is still refused
    await expect(db.query(`update "user" set role = 'admin' where id = $1`, [ids["staff2@agrinas.test"]])).rejects.toThrow(/unattributed/)
  })
  test("M8: future ban with the session kept -> refresh refused", async () => {
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    await qa(`update "user" set banned = true, "banExpires" = now() + interval '1 day' where id = $1`, [ids["staff@agrinas.test"]])
    try {
      const x = await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })
      expect(x.body.error).toBe("invalid_grant")
    } finally { await qa(`update "user" set banned = false, "banExpires" = null where id = $1`, [ids["staff@agrinas.test"]]) }
  })
  test("M8: machine token shape — validly signed, right aud/scope; orgs, sid or sub!=azp each -> 401; control -> 200", async () => {
    const pk = await q<{ kid: string; private_jwk: string }>(`select kid, private_jwk from signing_key where not_before <= now() order by not_before desc limit 1`)
    const { symmetricDecrypt } = await import("better-auth/crypto")
    const key = await importJWK(JSON.parse(await symmetricDecrypt({ key: env.BETTER_AUTH_SECRET!, data: pk[0]!.private_jwk })), "ES256")
    const mint = (extra: Record<string, unknown>) => new SignJWT({ scope: "apps:register", azp: nexus.id, sub: nexus.id, ...extra })
      .setProtectedHeader({ alg: "ES256", kid: pk[0]!.kid, typ: "at+jwt" }).setIssuer(ISSUER).setAudience(`${ORIGIN}/v1/apps`).setIssuedAt().setExpirationTime("2m").sign(key)
    const put = async (tok: string) => (await register("nexus", tok, { box: ["read", "command"] })).status
    expect(await put(await mint({}))).toBe(200)
    for (const [why, extra] of [["orgs", { orgs: [] }], ["sid", { sid: "s" }], ["sub!=azp", { sub: "user-1" }]] as const) {
      expect([why, await put(await mint(extra))]).toEqual([why, 401])
    }
  })
  test("unsupported act/cnf claims fail closed on user and machine endpoints even without nv_crit", async () => {
    const pk = await q<{ kid: string; private_jwk: string }>(`select kid, private_jwk from signing_key where not_before <= now() order by not_before desc limit 1`)
    const { symmetricDecrypt } = await import("better-auth/crypto")
    const key = await importJWK(JSON.parse(await symmetricDecrypt({ key: env.BETTER_AUTH_SECRET!, data: pk[0]!.private_jwk })), "ES256")
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const user = decodeJwt(t.access_token)
    const machine = { scope: "apps:register", azp: nexus.id, sub: nexus.id, aud: `${ORIGIN}/v1/apps` }
    const mint = (claims: Record<string, unknown>, extra: Record<string, unknown>) => new SignJWT({ ...claims, ...extra })
      .setProtectedHeader({ alg: "ES256", kid: pk[0]!.kid, typ: "at+jwt" }).setIssuer(ISSUER).setIssuedAt().setExpirationTime("2m").sign(key)
    const get = (path: string, tok: string) => req(new URL(ORIGIN).host, path, { headers: { authorization: `Bearer ${tok}` } })
    for (const [claims, path] of [[user, "/v1/me/orgs"], [machine, "/v1/apps/nexus"]] as const) {
      expect((await get(path, await mint(claims, {}))).status).toBe(200)
      for (const extra of [{ act: { sub: "another-user" } }, { cnf: { jkt: "unsupported-key" } }, { cnf: null }, { nv_crit: ["future_claim"] }]) {
        expect((await get(path, await mint(claims, extra))).status).toBe(401)
      }
    }
  })
  test("N1: the server refuses to boot without a pinned platform org", async () => {
    const pin = (await q(`select org_id from noov_platform`))[0].org_id
    await qa(`delete from noov_platform`)
    try {
      const p = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(PORT + 1) }, stdout: "pipe", stderr: "pipe" })
      const code = await Promise.race([p.exited, Bun.sleep(15000).then(() => { p.kill(); return "timeout" })])
      expect(code).not.toBe("timeout")
      expect(await new Response(p.stderr).text() + await new Response(p.stdout).text()).toMatch(/platform org not pinned/)
    } finally { await qa(`insert into noov_platform (one, org_id) values (true, $1)`, [pin]) }
  })
  test("M6: the server refuses to boot as a schema owner / superuser", async () => {
    const p = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, RUN_MIGRATIONS: "0", PORT: String(PORT + 2) }, stdout: "pipe", stderr: "pipe" })
    const code = await Promise.race([p.exited, Bun.sleep(15000).then(() => { p.kill(); return "timeout" })])
    expect(code).not.toBe("timeout")
    expect(await new Response(p.stderr).text() + await new Response(p.stdout).text()).toMatch(/superuser or owns audited tables/)
  })
  test("m4: acl_audit is append-only for the runtime role too", async () => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try {
      for (const sql of [`update acl_audit set actor = 'x'`, `delete from acl_audit`]) await expect(app.query(sql)).rejects.toThrow(/permission denied|append-only/)
    } finally { await app.end() }
  })
  test("resource seed is attributed: rows exist, no unattributed-write errors from provider init", async () => {
    const ids = (await q<{ identifier: string }>(`select identifier from "oauthResource"`)).map((r) => r.identifier)
    expect(ids).toEqual(expect.arrayContaining([AUD, AUD_B, `${ORIGIN}/v1/apps`, `${ORIGIN}/v1/decisions`]))
    const c = Bun.spawn([NODE, "dist/server/server/cli.js", "migrate"], { env, stdout: "pipe", stderr: "pipe" })
    const [o, e, code] = await Promise.all([new Response(c.stdout).text(), new Response(c.stderr).text(), c.exited])
    expect(code).toBe(0)
    expect(o + e).not.toMatch(/unattributed write/)
  })
  test("m7: discovery is canonical-only (not on the /auth alias)", async () => {
    expect((await req(A_HOST, "/auth/.well-known/openid-configuration")).status).toBe(404)
  })
})

// ---- P10: contract v1 claims (§3, §4.3, §4.4, §4.5) -----------------------------------------------------------------
describe("P10 contract claims", () => {
  const P = (jwt: string) => decodeJwt(jwt) as any
  const KEYS = "id,kind,name,parent_id,path,permissions,roles,scope,slug"
  test("§4.3/§4.3a: user token nv + org entries; ID token without orgs; machine token nv, no orgs", async () => {
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const p = P(t.access_token)
    expect(p.nv).toBe("1")
    expect("role" in p).toBe(false)
    const agr = await ORG("agrinas")
    expect(p.orgs.filter((o: any) => o.id === agr)).toEqual([{ id: agr, slug: "agrinas", name: "Agrinas", kind: "partner", parent_id: null, path: [agr], scope: "org", roles: ["site_manager"], permissions: ["nexus:box:read"] }])
    // staff is also a plain member of the platform org (P6): zero effective permissions -> no entry.
    expect(p.orgs.every((o: any) => o.permissions.length > 0 && Object.keys(o).sort().join() === KEYS)).toBe(true)
    const id = P(t.id_token)
    for (const k of ["orgs", "role", "roles", "permissions"]) expect([k, k in id]).toEqual([k, false])
    expect(id.sid).toBeTruthy()
    const m = P((await token(nexus, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })).body.access_token)
    expect(m.nv).toBe("1")
    for (const k of ["orgs", "orgs_overflow", "sid", "email", "name"]) expect([k, k in m]).toEqual([k, false])
  })
  test("§3/§4.4: path root-first, subtree scope as a second entry, ancestor status and path ceilings", async () => {
    const agr = await ORG("agrinas")
    await cli("user", "regional@agrinas.test", "Regional")
    const north = await cli("org", "agr-north", "Agrinas North", "owner@agrinas.test", "--parent", "agrinas", "--kind", "unit")
    const na = await cli("org", "agr-north-a", "Agrinas North A", "owner@agrinas.test", "--parent", "agr-north", "--kind", "unit")
    await cli("ceiling", "agr-north", JSON.stringify({ "nexus:box": ["read"] }))
    await cli("ceiling", "agr-north-a", JSON.stringify({ "nexus:box": ["read", "command"] }))
    const owner = await signIn(A_HOST, "owner@agrinas.test")
    const r = await req(A_HOST, "/api/auth/organization/create-role", { method: "POST", jar: owner, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ organizationId: agr, role: "regional", permission: { "nexus:box": ["command"] } }) })
    expect(r.status).toBe(200)
    await expect(cli("role-scope", "agr-north", "regional", "subtree")).rejects.toThrow(/platform or partner/) // unit org
    await cli("role-scope", "agrinas", "regional", "subtree")
    await cli("member", "agrinas", "regional@agrinas.test", "member")
    await qa(`update member set role = 'site_manager,regional' where "organizationId" = $1 and "userId" = (select id from "user" where email = 'regional@agrinas.test')`, [agr])
    await cli("member", "agr-north-a", "regional@agrinas.test", "owner")
    const me = async () => P((await login(await signIn(A_HOST, "regional@agrinas.test"), nexus)).access_token)
    let p = await me()
    expect(p.orgs.filter((o: any) => o.id === agr).map((o: any) => [o.scope, o.roles, o.permissions]))
      .toEqual([["org", ["site_manager"], ["nexus:box:read"]], ["subtree", ["regional"], ["nexus:box:command"]]])
    // owner holds the whole catalog; the grandchild gets it ∩ every ceiling on its path (read only).
    expect(p.orgs.find((o: any) => o.id === na)).toEqual({ id: na, slug: "agr-north-a", name: "Agrinas North A", kind: "unit", parent_id: north, path: [agr, north, na], scope: "org", roles: ["owner"], permissions: ["nexus:box:read"] })
    const keys = p.orgs.map((o: any) => `${o.id}\u0000${o.scope}`)
    expect([...keys].sort()).toEqual(keys)
    await qa(`update organization set status = 'suspended' where id = $1`, [north]) // ancestor suspended
    p = await me()
    expect([p.orgs.some((o: any) => o.id === na), p.orgs.some((o: any) => o.id === agr)]).toEqual([false, true])
    await qa(`update organization set status = 'active' where id = $1`, [north])
    await cli("ceiling", "agr-north", JSON.stringify({ "warden:run": ["read"] })) // parent ceiling no longer allows nexus
    p = await me()
    expect(p.orgs.some((o: any) => o.id === na)).toBe(false)
    await cli("ceiling", "agr-north", JSON.stringify({ "nexus:box": ["read"] }))
  })
  test("§4.5: a token over 6144 bytes carries orgs: [] + orgs_overflow: true", async () => {
    await cli("user", "many@agrinas.test", "Many Orgs")
    const uid = (await q(`select id from "user" where email = 'many@agrinas.test'`))[0].id
    for (let i = 0; i < 40; i++) {
      const id = `ovf-${String(i).padStart(2, "0")}-${"x".repeat(40)}`
      await qa(`insert into organization (id, name, slug, "createdAt") values ($1, $2, $3, now())`, [id, `Overflow org ${i} ${"y".repeat(30)}`, `ovf-${String(i).padStart(2, "0")}`])
      await qa(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1, $2, $3, 'owner', now())`, [`m-${id}`, id, uid])
      await qa(`insert into acl_org_ceiling values ($1, 'nexus:box', 'read'), ($1, 'nexus:box', 'command')`, [id])
    }
    const t = await login(await signIn(A_HOST, "many@agrinas.test"), nexus)
    expect(t.access_token.length).toBeLessThanOrEqual(6144)
    const p = P(t.access_token)
    expect([p.orgs, p.orgs_overflow]).toEqual([[], true])
  })
})

// ---- P11: /v1 errors (§10) ------------------------------------------------------------------------------------------
describe("P11 /v1 problem+json (§10)", () => {
  const H = () => new URL(ORIGIN).host
  test("401 is problem+json with WWW-Authenticate; 403 and 404 are problem+json", async () => {
    for (const [path, init, status, code] of [
      ["/v1/apps/nexus", { method: "PUT", headers: { ...json(0), authorization: "Bearer nope" }, body: "{}" }, 401, "unauthorized"],
      ["/v1/me", {}, 401, "unauthorized"],
      ["/v1/audit", { jar: {} as Jar }, 401, "unauthorized"],
    ] as const) {
      const r = await req(H(), path, init as RequestInit)
      expect([path, r.status, r.headers.get("content-type")?.split(";")[0]]).toEqual([path, status, "application/problem+json"])
      const b = await r.json()
      expect([b.status, b.code, typeof b.type, typeof b.title, typeof b.detail]).toEqual([status, code, "string", "string", "string"])
      if (status === 401) expect(r.headers.get("www-authenticate")).toMatch(/^Bearer/)
    }
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const r = await req(H(), "/v1/audit", { jar })
    expect([r.status, r.headers.get("content-type")?.split(";")[0], (await r.json()).code]).toEqual([403, "application/problem+json", "forbidden"])
  })
})

// ---- P12: consumer endpoints (§4.4 facts, §4.5 /v1/me/orgs, §7.4 decisions) -----------------------------------------
describe("P12 consumer endpoints", () => {
  const H = () => new URL(ORIGIN).host
  const get = async (path: string, tok: string) => {
    const r = await req(H(), path, { headers: { authorization: `Bearer ${tok}` } })
    return { status: r.status, body: (await r.json()) as any }
  }
  const machine = async (c: Client, scope: string, aud: string) => (await token(c, { grant_type: "client_credentials", scope, resource: aud })).body.access_token as string
  test("/v1/me/orgs: token's org entries, paged under one revision; change mid-walk -> 409 snapshot_expired; overflow resolves", async () => {
    const t = await login(await signIn(A_HOST, "regional@agrinas.test"), nexus)
    const all = await get("/v1/me/orgs", t.access_token)
    expect(all.status).toBe(200)
    expect(all.body.items).toEqual(decodeJwt(t.access_token).orgs)
    expect([all.body.next_cursor, typeof all.body.revision, all.body.expires_at <= decodeJwt(t.access_token).exp!]).toEqual([null, "string", true])
    const p1 = await get("/v1/me/orgs?limit=1", t.access_token)
    expect([p1.body.items.length, typeof p1.body.next_cursor, p1.body.revision]).toEqual([1, "string", all.body.revision])
    const p2 = await get(`/v1/me/orgs?limit=1&cursor=${encodeURIComponent(p1.body.next_cursor)}`, t.access_token)
    expect([p2.status, p2.body.items[0], p2.body.revision]).toEqual([200, all.body.items[1], all.body.revision])
    await cli("ceiling", "agr-north-a", JSON.stringify({ "nexus:box": ["command"] })) // snapshot changes
    const p3 = await get(`/v1/me/orgs?limit=1&cursor=${encodeURIComponent(p2.body.next_cursor)}`, t.access_token)
    expect([p3.status, p3.body.code]).toEqual([409, "snapshot_expired"])
    await cli("ceiling", "agr-north-a", JSON.stringify({ "nexus:box": ["read", "command"] }))
    const many = await login(await signIn(A_HOST, "many@agrinas.test"), nexus)
    const m = await get("/v1/me/orgs", many.access_token)
    expect([m.status, m.body.items.length, m.body.next_cursor]).toEqual([200, 40, null])
    expect((await get("/v1/me/orgs", await machine(nexus, "decisions", `${ORIGIN}/v1/decisions`))).status).toBe(401)
    expect((await req(H(), "/v1/me/orgs")).status).toBe(401)
  })
  test("/v1/orgs/{id}: facts for the token audience; ceiling = path intersection; suspended ancestor -> not eligible; foreign org 404", async () => {
    const north = await ORG("agr-north"), agr = await ORG("agrinas")
    await cli("ceiling", "agr-north", JSON.stringify({ "nexus:box": ["read", "command"] }))
    const t = (await login(await signIn(A_HOST, "regional@agrinas.test"), nexus)).access_token
    let f = await get(`/v1/orgs/${north}`, t)
    expect(f.status).toBe(200)
    expect({ ...f.body, revision: 0, expires_at: 0 }).toEqual({ id: north, audience: AUD, path: [agr, north], status: "active", eligible: true, ceiling: ["box:command", "box:read"].map((p) => `nexus:${p}`), revision: 0, expires_at: 0 })
    expect(f.body.expires_at - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(300)
    await qa(`update organization set status = 'suspended' where id = $1`, [agr])
    try {
      f = await get(`/v1/orgs/${north}`, t)
      expect([f.status, f.body.status, f.body.eligible, f.body.ceiling]).toEqual([200, "active", false, []])
    } finally { await qa(`update organization set status = 'active' where id = $1`, [agr]) }
    expect((await get(`/v1/orgs/${await ORG("ovf-00")}`, t)).status).toBe(404)
    expect((await get(`/v1/orgs/${north}`, "nope")).status).toBe(401)
  })
  test("org-facts visibility uses current membership, not effective grants or stale token entries", async () => {
    const agr = await ORG("agrinas"), north = await ORG("agr-north")
    const t = (await login(await signIn(A_HOST, "regional@agrinas.test"), nexus)).access_token
    const uid = decodeJwt(t).sub!
    const membership = (await q(`select id, role from member where "userId" = $1 and "organizationId" = $2`, [uid, agr]))[0]
    await qa(`update member set role = 'member' where id = $1`, [membership.id])
    try {
      expect((await get(`/v1/orgs/${north}`, t)).status).toBe(200) // membership with zero effective grants
      await qa(`delete from member where id = $1`, [membership.id])
      expect((await get(`/v1/orgs/${north}`, t)).status).toBe(404) // stale token still embeds agr
      expect((await get("/v1/orgs/does-not-exist", t)).status).toBe(404)
    } finally {
      await qa(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1,$2,$3,$4,now()) on conflict (id) do update set role = excluded.role`, [membership.id, agr, uid, membership.role])
    }
  })
  test("overflow token facts use current membership; unrelated and deleted targets stay hidden", async () => {
    const t = (await login(await signIn(A_HOST, "many@agrinas.test"), nexus)).access_token
    expect([decodeJwt(t).orgs, decodeJwt(t).orgs_overflow]).toEqual([[], true])
    const target = await ORG("ovf-00")
    expect((await get(`/v1/orgs/${target}`, t)).status).toBe(200)
    expect((await get(`/v1/orgs/${await ORG("agrinas")}`, t)).status).toBe(404)
    const org = (await q(`select * from organization where id = $1`, [target]))[0]
    const members = await q(`select * from member where "organizationId" = $1`, [target])
    await qa(`delete from organization where id = $1`, [target])
    try { expect((await get(`/v1/orgs/${target}`, t)).status).toBe(404) }
    finally {
      await qa(`insert into organization (id, name, slug, "createdAt", kind, status) values ($1,$2,$3,$4,$5,$6)`, [org.id, org.name, org.slug, org.createdAt, org.kind, org.status])
      for (const m of members) await qa(`insert into member (id,"organizationId","userId",role,"createdAt") values ($1,$2,$3,$4,$5)`, [m.id, m.organizationId, m.userId, m.role, m.createdAt])
    }
  })
  test("POST /v1/decisions: machine token + user token of the same client; subtree evaluated on current data; deny paths", async () => {
    const north = await ORG("agr-north")
    const jar = await signIn(A_HOST, "regional@agrinas.test")
    const u = (await login(jar, nexus)).access_token
    const d = await machine(nexus, "decisions", `${ORIGIN}/v1/decisions`)
    const decide = async (m: string, body: unknown) => {
      const r = await req(H(), "/v1/decisions", { method: "POST", headers: { ...json(0), authorization: `Bearer ${m}` }, body: JSON.stringify(body) })
      return { status: r.status, body: (await r.json()) as any }
    }
    let r = await decide(d, { token: u, org: north, permission: "nexus:box:command" })
    expect([r.status, r.body.allow, typeof r.body.revision]).toEqual([200, true, "string"])
    expect((await decide(d, { token: u, org: north, permission: "nexus:box:read" })).body.allow).toBe(false) // org-scoped grant only
    await cli("ceiling", "agr-north", JSON.stringify({ "nexus:box": ["read"] })) // current data, same token
    expect((await decide(d, { token: u, org: north, permission: "nexus:box:command" })).body.allow).toBe(false)
    await cli("ceiling", "agr-north", JSON.stringify({ "nexus:box": ["read", "command"] }))
    // another app's machine token cannot ask about nexus's user token
    expect((await decide(await machine(warden, "decisions", `${ORIGIN}/v1/decisions`), { token: u, org: north, permission: "nexus:box:command" })).body.allow).toBe(false)
    expect((await decide(await machine(nexus, "apps:register", `${ORIGIN}/v1/apps`), { token: u, org: north, permission: "nexus:box:command" })).status).toBe(401)
    expect((await decide(d, { token: u, org: north })).status).toBe(400)
    await req(A_HOST, "/api/auth/sign-out", { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: "{}" })
    expect((await decide(d, { token: u, org: north, permission: "nexus:box:command" })).body.allow).toBe(false) // session ended
  })
})

// ---- P13: manifest registration (§8.1) -----------------------------------------------------------------------------
describe("P13 manifest protocol", () => {
  test("conditional manifests, normalized idempotence, version races and permission tombstones", async () => {
    const a = JSON.parse(await cli("app", "create", "manifest", "--audience", "https://manifest.test"))
    const t = (await token({ id: a.client_id, secret: a.client_secret }, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })).body.access_token
    const headers = { ...json(0), authorization: `Bearer ${t}` }
    const get = () => req(new URL(ORIGIN).host, "/v1/apps/manifest", { headers })
    const put = (body: unknown, condition: Record<string, string> = {}) => req(new URL(ORIGIN).host, "/v1/apps/manifest", { method: "PUT", headers: { ...headers, ...condition }, body: JSON.stringify(body) })
    const m = { manifest_version: 9, display_name: "Manifest", permissions: { "box.firmware": { actions: ["read", "deploy", "read"], description: "Firmware" } } }
    expect((await get()).status).toBe(404)
    expect((await put(m)).status).toBe(428)
    let r = await put(m, { "if-none-match": "*" })
    expect(r.status).toBe(200)
    const etag = r.headers.get("etag")!
    expect(etag).toMatch(/^".+"$/)
    r = await get()
    expect(r.headers.get("etag")).toBe(etag)
    expect(await r.json()).toEqual({ ...m, permissions: { "box.firmware": { actions: ["deploy", "read"], description: "Firmware" } } })
    const audits = () => q(`select count(*)::int n from audit_event where tbl in ('acl_app','acl_permission','acl_tombstone')`)
    const before = (await audits())[0].n
    r = await put(m, { "if-match": etag })
    expect([r.status, r.headers.get("etag"), (await audits())[0].n]).toEqual([200, etag, before])
    expect((await put(m, { "if-none-match": "*" })).status).toBe(412)
    expect((await put(m, { "if-match": '"wrong"' })).status).toBe(412)
    expect((await put(m, { "if-match": `W/${etag}` })).status).toBe(412)
    expect((await put(m, { "if-match": etag, "if-none-match": "*" })).status).toBe(400)
    r = await put({ ...m, manifest_version: 8 }, { "if-match": etag })
    expect([r.status, (await r.json()).code]).toEqual([409, "stale_manifest"])
    expect((await (await put({ ...m, display_name: "Changed" }, { "if-match": etag })).json()).code).toBe("manifest_conflict")
    // Numeric 9 -> 10 and two writers with one ETag: exactly one commits.
    const race = await Promise.all([10, 11].map((v) => put({ ...m, manifest_version: v }, { "if-match": etag })))
    expect(race.map((x) => x.status).sort()).toEqual([200, 412])
    r = await get(); let current = await r.json(); let e = r.headers.get("etag")!
    expect(e).not.toBe(etag)
    const agr = await ORG("agrinas")
    await qa(`insert into "organizationRole" (id, "organizationId", role, permission, "createdAt") values ('manifest-role',$1,'manifest_role',$2,now())`, [agr, JSON.stringify({ "manifest:box.firmware": ["deploy"] })])
    const removed = { ...current, manifest_version: current.manifest_version + 1, permissions: { "box.firmware": { actions: ["read"] } } }
    r = await put(removed, { "if-match": e })
    expect([r.status, (await r.json()).code]).toEqual([409, "removal_unconfirmed"])
    r = await put({ ...removed, confirm_removals: ["manifest:box.firmware:deploy"] }, { "if-match": e })
    expect(r.status).toBe(200)
    expect((await q(`select count(*)::int n from acl_permission where app = 'manifest' and action = 'deploy'`))[0].n).toBe(0)
    expect((await q(`select permission from "organizationRole" where id = 'manifest-role'`))[0].permission).toContain("deploy")
    e = r.headers.get("etag")!
    const restore = { ...m, manifest_version: removed.manifest_version + 1, permissions: { "box.firmware": { actions: ["read", "deploy"] } } }
    r = await put(restore, { "if-match": e })
    expect([r.status, (await r.json()).code]).toEqual([409, "restore_unconfirmed"])
    r = await put({ ...restore, confirm_restores: ["manifest:box.firmware:deploy"] }, { "if-match": e })
    expect(r.status).toBe(200)
    r = await get(); current = await r.json()
    expect(current.permissions["box.firmware"].description).toBe("Firmware") // omitted optional description retained
    expect("confirm_restores" in current).toBe(false)
    for (const v of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect((await put({ ...m, manifest_version: v }, { "if-match": r.headers.get("etag")! })).status).toBe(400)
  })
})

// ---- P14: unchanged SDK against the real server (§15 release gate) -------------------------------------------------
describe("P14 SDK/server interop", () => {
  test("real credentials, manifest registration, verification, overflow, facts, can and current decisions", async () => {
    const { NoovAuth, verifyAccessToken, resolveOrgs, orgFactsClient, can } = await import("../clients/ts/src/index.ts")
    const wire: typeof fetch = async (input, init) => {
      const u = new URL(String(input))
      expect(u.origin).toBe(ORIGIN)
      return req(u.host, u.pathname + u.search, init)
    }
    const sdk = (app: string, c: Client) => NoovAuth.fromEnv({ NOOV_AUTH_ISSUER: ISSUER, NOOV_AUTH_APP: app, NOOV_AUTH_CLIENT_ID: c.id, NOOV_AUTH_CLIENT_SECRET: c.secret }, { fetch: wire })
    const auth = sdk("nexus", nexus)
    await auth.registerPermissions({ manifest_version: 1, display_name: "Nexus", permissions: { box: { actions: ["command", "read"] } } })
    await auth.registerPermissions({ manifest_version: 1, display_name: "Nexus", permissions: { box: { actions: ["read", "command"] } } })
    const jwks = await (await req(new URL(ORIGIN).host, "/api/auth/jwks")).json()
    const t = (await login(await signIn(A_HOST, "regional@agrinas.test"), nexus)).access_token
    const claims = await verifyAccessToken(t, { issuer: ISSUER, audience: AUD, jwks })
    const transport = { baseURL: ORIGIN, token: t, fetch: wire }
    const orgs = await resolveOrgs(claims, transport)
    const north = await ORG("agr-north"), agr = await ORG("agrinas")
    const facts = await orgFactsClient(transport, claims)(north)
    expect(can(orgs, north, "nexus:box:command", facts)).toBe(true)
    expect(can(orgs, north, "nexus:box:read", facts)).toBe(false)
    expect((await auth.decide(t, north, "nexus:box:command")).allow).toBe(true)
    await qa(`update organization set status = 'suspended' where id = $1`, [agr])
    try {
      const suspended = await orgFactsClient(transport, claims)(north)
      expect([suspended.status, suspended.eligible, suspended.ceiling]).toEqual(["active", false, []])
      expect(can(orgs, north, "nexus:box:command", suspended)).toBe(false)
      expect((await auth.decide(t, north, "nexus:box:command")).allow).toBe(false)
    } finally { await qa(`update organization set status = 'active' where id = $1`, [agr]) }
    const many = (await login(await signIn(A_HOST, "many@agrinas.test"), nexus)).access_token
    const overflow = await verifyAccessToken(many, { issuer: ISSUER, audience: AUD, jwks })
    expect(overflow.orgs_overflow).toBe(true)
    const resolved = await resolveOrgs(overflow, { baseURL: ORIGIN, token: many, fetch: wire })
    expect(resolved.items.length).toBe(40)
    expect(can(overflow, resolved.items[0]!.id, "nexus:box:read")).toBe(false)
    expect(can(resolved, resolved.items[0]!.id, "nexus:box:read")).toBe(true)
    expect((await sdk("warden", warden).decide(t, north, "nexus:box:command")).allow).toBe(false)
  })
})

describe("P15 release metadata", () => {
  test("platform owner includes every platform role and publishing uses independent SDK tags", async () => {
    const { PLATFORM_ROLES } = await import("../server/acl.ts")
    const union = [...new Set(Object.entries(PLATFORM_ROLES).filter(([n]) => n !== "platform_owner").flatMap(([, p]) => p))]
    for (const permission of union) expect(PLATFORM_ROLES.platform_owner).toContain(permission)
    expect(PLATFORM_ROLES.platform_owner).toContain("auth:platform.staff:manage")
    const publish = await Bun.file(".github/workflows/publish.yml").text()
    expect(publish).toContain('tags: ["clients/ts/v*"]')
    expect(publish).toContain('clients/ts/v$(node')
    expect(publish).not.toContain('tags: ["contract-v*"]')
  })
})
