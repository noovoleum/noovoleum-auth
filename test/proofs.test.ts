// Contract §15 spike proofs P1..P7 against a real server + Postgres. Run: `bun run proofs`.
// Starts PROOFS_PG_IMAGE (default postgres:16) on a unique port and the built server; removes both afterwards.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash, createHmac, randomBytes } from "node:crypto"
import { connect } from "node:net"
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, importJWK, jwtVerify, SignJWT } from "jose"
import pg from "pg"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

// External mode accepts only an owned, empty, loopback-forwarded disposable fixture descriptor.
const externalFixture = process.env.PROOFS_PG_FIXTURE
  ? await (async()=>{
      const {stat,readFile}=await import("node:fs/promises"),p=process.env.PROOFS_PG_FIXTURE!
      const st=await stat(p)
      if(st.uid!==process.getuid?.() || (st.mode&0o077)!==0)throw new Error("fixture descriptor must be owner-only")
      const f=JSON.parse(await readFile(p,"utf8")),u=new URL(f.url)
      if(f.kind!=="noov-auth-disposable-pg-v1" || !/^noov-auth-proof-[a-f0-9]{12}$/.test(f.namespace)
        || !/^[a-f0-9-]{36}$/.test(f.namespace_uid) || !/^[a-f0-9]{32}$/.test(f.token)
        || u.protocol!=="postgres:" || u.hostname!=="127.0.0.1" || !u.port || u.search || u.hash
        || u.pathname!=="/noov_proofs_"+f.token || !/^\d+$/.test(f.system_identifier))throw new Error("unsafe fixture descriptor")
      return f as {url:string;namespace:string;namespace_uid:string;token:string;system_identifier:string}
    })() : undefined
let externalValidated=false
const PG_IMAGE = process.env.PROOFS_PG_IMAGE ?? "postgres:16"
const PG_PORT = 56000 + Math.floor(Math.random() * 900)
const PORT = 47000 + Math.floor(Math.random() * 900)
const REG_PORT = 49000 + Math.floor(Math.random() * 900)
const REG_SOURCE = `https://registry.test:${REG_PORT}/.well-known/permissions.json`
const PROOF_TMP = resolve(process.env.TMPDIR ?? tmpdir())
const REG_DIR = `${PROOF_TMP}/noov-registry-${REG_PORT}`
let registryServer: ReturnType<typeof Bun.spawn> | undefined
const registryMode = (mode: string, body: unknown) => Bun.write(`${REG_DIR}/mode.json`,JSON.stringify({mode,body}))
const PGC = `noov-proofs-pg-${PG_PORT}`
const PRIVATE = `http://127.0.0.1:${PORT + 3000}`
const APP_ROLE = "noov_app" // M6: runtime role (DML only); the postgres superuser plays the migration role
const PW = "correct-horse-battery"
// Two service hosts on one auth server (§6.1a). *.localhost resolves to loopback; Host header routing picks the alias.
const A_HOST = `a.localhost:${PORT}`, B_HOST = `b.localhost:${PORT}`
// Production-shaped HTTPS issuer; req() is the loopback HTTP transport behind the simulated TLS ingress.
const ISSUER = `https://auth.localhost:${PORT}/api/auth`
const ORIGIN = new URL(ISSUER).origin
const BASE = `http://127.0.0.1:${PORT}`
const AUD = "https://nexus.test", AUD_B = "https://warden.test"
const DB = externalFixture?.url ?? `postgres://postgres:pw@127.0.0.1:${PG_PORT}/postgres`
const env: Record<string, string> = {
  ...(process.env as Record<string, string>), DATABASE_URL: DB, PORT: String(PORT), PASSWORD: PW,
  BETTER_AUTH_URL: `https://auth.localhost:${PORT}`, ISSUER, BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  RESOURCES: `${AUD},${AUD_B}`, TRUSTED_ORIGINS: `http://a.localhost:${PORT},http://b.localhost:${PORT},http://auth.localhost:${PORT}`,
  ALLOWED_HOSTS: `auth.localhost:${PORT},a.localhost:${PORT},b.localhost:${PORT}`, BASE_PROTOCOL: "https",
  SETUP_PORT: "0", BOOTSTRAP_EMAIL: "", COOKIE_DOMAIN: "localhost", ADMIN_EMAIL: "admin@noov.test", DB_POOL_MAX: "2", APP_DB_ROLE: APP_ROLE, ALLOW_DB_OWNER: "0",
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
    const [kv, ...attrs] = c.split(";"); const i = kv!.indexOf("="), name = kv!.slice(0, i).trim()
    // Like a browser (review r1 B3): a cookie set with Max-Age <= 0 or a past Expires is dropped, not kept as an empty value.
    const gone = attrs.some((a) => {
      const [k, v = ""] = a.split("="), key = k!.trim().toLowerCase()
      return (key === "max-age" && Number(v) <= 0) || (key === "expires" && Date.parse(v) <= Date.now())
    })
    if (gone) delete j[name]
    else j[name] = kv!.slice(i + 1)
  }
  return r
}
/** Request as if the browser were on `host` (Host header decides the alias), cookies from the shared jar. */
let reqBase = BASE // P1-A proofs point it at a second server process for one test, then restore it
const req = (host: string, path: string, init: RequestInit & { jar?: Jar } = {}) => {
  const h = new Headers(init.headers)
  h.set("host", host)
  if (init.jar) h.set("cookie", cookie(init.jar))
  return fetch(`${reqBase}${path}`, { ...init, headers: h, redirect: "manual" }).then((r) => (init.jar ? keep(init.jar, r) : r))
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
  const hostNetwork = process.env.PROOFS_HOST_NETWORK === "1"
  if (!externalFixture) {
  await sh(["docker", "run", "-d", "--rm", "--name", PGC, "-e", "POSTGRES_PASSWORD=pw", ...(hostNetwork ? ["--network","host",PG_IMAGE,"-c",`port=${PG_PORT}`,"-c","listen_addresses=127.0.0.1"] : ["-p",`127.0.0.1:${PG_PORT}:5432`,PG_IMAGE])])
  for (let i = 0; ; i++) {
    try { await sh(["docker", "exec", PGC, "pg_isready", "-U", "postgres", "-h", "127.0.0.1", "-p", String(hostNetwork ? PG_PORT : 5432)]); break } catch (e) { if (i > 60) throw e; await Bun.sleep(500) }
  }
  }
  db = new pg.Pool({ connectionString: DB, max: 3 })
  if(externalFixture){
    const f=externalFixture
    const marker=(await db.query(`select token,namespace,namespace_uid from proof_fixture_owner`)).rows
    const identity=(await db.query(`select system_identifier::text id from pg_control_system()`)).rows[0]
    const tables=(await db.query(`select tablename from pg_tables where schemaname='public'`)).rows
    if(marker.length!==1 || marker[0].token!==f.token || marker[0].namespace!==f.namespace || marker[0].namespace_uid!==f.namespace_uid
      || identity.id!==f.system_identifier || tables.length!==1 || tables[0].tablename!=="proof_fixture_owner")throw new Error("fixture identity/empty database guard refused")
    externalValidated=true
    console.log("OWNED_PG_FIXTURE",f.namespace,f.namespace_uid,identity.id)
  }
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
  // Real HTTPS catalog with a test-only CA. TLS verification remains enabled in the production fetcher.
  const {mkdir}=await import("node:fs/promises")
  await mkdir(REG_DIR,{recursive:true,mode:0o700})
  await sh(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-keyout",`${REG_DIR}/key.pem`,"-out",`${REG_DIR}/cert.pem`,"-days","1","-subj","/CN=registry.test","-addext","subjectAltName=DNS:registry.test"])
  await registryMode("ok",{})
  await Bun.write(`${REG_DIR}/server.mjs`, `import https from 'node:https';import fs from 'node:fs';const dir=${JSON.stringify(REG_DIR)};
    https.createServer({key:fs.readFileSync(dir+'/key.pem'),cert:fs.readFileSync(dir+'/cert.pem')},(req,res)=>{
      const m=JSON.parse(fs.readFileSync(dir+'/mode.json','utf8'));
      if(m.mode==='redirect'){res.writeHead(302,{location:'http://169.254.169.254/latest/meta-data/'});res.end();return;}
      if(m.mode==='timeout')return;
      res.setHeader('content-type','application/json');res.end(m.mode==='oversize'?'x'.repeat(300000):JSON.stringify(m.body));
    }).listen(${REG_PORT},'127.0.0.1');`)
  registryServer=Bun.spawn([NODE,`${REG_DIR}/server.mjs`],{stdout:"ignore",stderr:"inherit"})
  env.NODE_EXTRA_CA_CERTS=`${REG_DIR}/cert.pem`
  env.REGISTRY_EGRESS_PINS=JSON.stringify({[`registry.test:${REG_PORT}`]:"127.0.0.1"})
  // CI builds only the server. Give its console route a real static fallback.
  await Bun.write(`${REG_DIR}/web/index.html`, "<!doctype html><title>Noovoleum Auth</title>")
  env.WEB_ROOT = pathToFileURL(`${REG_DIR}/web`).href
  await Bun.write(`${REG_DIR}/private-design/design.html`, "<!doctype html><title>Private design fixture</title>")
  await Bun.write(`${REG_DIR}/private-design/assets/fixture.js`, "/* private asset fixture */")
  env.DEVELOPER_ROOT = pathToFileURL(`${REG_DIR}/private-design/`).href
  // M6: the server runs as the runtime role and does no DDL (cli above ran the migrations as the owner role).
  // Simulate ingress TLS termination for the provider's own JWKS lookup only.
  // Keep the issuer, JWKS route, token validation and all other fetches real.
  const jwksTransport = `${REG_DIR}/jwks-transport.mjs`
  await Bun.write(jwksTransport, `const fetchHTTP = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url) === ${JSON.stringify(`${ISSUER}/jwks`)}
      ? fetchHTTP(${JSON.stringify(`${BASE}/api/auth/jwks`)}, {...init, headers:{host:${JSON.stringify(new URL(ISSUER).host)}}})
      : fetchHTTP(url, init);`)
  server = Bun.spawn([NODE, "--import", jwksTransport, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", SETUP_PORT: String(PORT + 3000) }, stdout: Bun.file(`${process.env.TMPDIR ?? "/tmp"}/noov-proofs-server-${PORT}.log`), stderr: "inherit" })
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
  registryServer?.kill()
  await import("node:fs/promises").then(({rm})=>rm(REG_DIR,{recursive:true,force:true}))
  server?.kill()
  await db?.end()
  if(!externalFixture)await sh(["docker", "rm", "-f", PGC]).catch(() => {})
  else if(externalValidated)console.log("OWNED_PG_FIXTURE_COMPLETE",externalFixture.namespace) // creator deletes exact namespace after evidence collection
})

test("first-owner bootstrap in the browser is atomic and grants real platform access", async () => {
  const platform = await ORG("noovoleum")
  const host = new URL(ORIGIN).host
  const emails = ["first-owner@noov.test", "second-owner@noov.test"]
  const path = "/v1/setup"
  const setup = (init?: RequestInit) => fetch(`${PRIVATE}${path}`, init)
  const bootstrap = (email: string, origin = PRIVATE) => setup({
    method: "POST", headers: { ...json(0), origin },
    body: JSON.stringify({ email, name: "Setup Owner", password: PW }),
  })
  const users = () => q<{id: string; email: string; role: string; emailVerified: boolean}>(`select id,email,role,"emailVerified" from "user" where email=any($1)`, [emails])
  const platformConfig = async () => ({
    pin: await q(`select org_id from noov_platform where one`),
    ceiling: await q(`select resource,action from acl_org_ceiling where org_id=$1 order by resource,action`, [platform]),
  })
  try {
    await cli("ceiling", "noovoleum", JSON.stringify({ "*": ["*"] }))
    expect(await (await setup()).json()).toEqual({ platform: "Noovoleum" })
    const landing = await req(host, "/", { headers: { accept: "text/html", cookie: "theme=dark" } })
    expect(landing.status).toBe(302)
    expect(landing.headers.get("location")).toBe("/setup")
    expect(landing.headers.get("cache-control")).toBe("no-store")
    const status = await req(host, path)
    expect(status.status).toBe(200)
    expect(status.headers.get("cache-control")).toBe("no-store")
    expect(await status.json()).toEqual({ platform: "Noovoleum", installer: PRIVATE })
    const existing = await signIn(host, "owner@noov.test")
    const sessionId = (await q(`select id from session where "userId"=$1 order by "createdAt" desc limit 1`, [ids["owner@noov.test"]]))[0]!.id
    const sessionState = () => q(`select "expiresAt", "updatedAt" from session where id=$1`, [sessionId])
    await qa(`update session set "expiresAt"=now()+interval '1 day' where id=$1`, [sessionId])
    const refreshDue = await sessionState()
    const consoleLanding = await req(host, "/", { jar: existing, headers: { accept: "text/html" } })
    expect(consoleLanding.status).toBe(200)
    expect(consoleLanding.headers.get("cache-control")).toBe("no-store")
    expect(consoleLanding.headers.getSetCookie()).toEqual([])
    expect(await consoleLanding.text()).toContain("<title>Noovoleum Auth</title>")
    expect(refreshDue).toHaveLength(1)
    expect(await sessionState()).toEqual(refreshDue)
    expect((await req(host, "/v1/me", { jar: existing })).status).toBe(200)
    await qa(`update session set "expiresAt"=now()-interval '1 second' where id=$1`, [sessionId])
    const expired = await sessionState()
    const expiredLanding = await req(host, "/", { jar: existing, headers: { accept: "text/html" } })
    expect(expiredLanding.status).toBe(302)
    expect(expiredLanding.headers.get("location")).toBe("/setup")
    expect(expiredLanding.headers.getSetCookie()).toEqual([])
    expect(expired).toHaveLength(1)
    expect(await sessionState()).toEqual(expired)
    expect((await req(host, path, { method: "POST", headers: { origin: ORIGIN } })).status).toBe(404)
    expect((await req(new URL(PRIVATE).host, path, { method: "POST", headers: { ...json(0), origin: PRIVATE },
      body: JSON.stringify({ email: emails[0], name: "Setup Owner", password: PW }) })).status).toBe(404)
    expect((await bootstrap(emails[0]!, "https://other.test")).status).toBe(403)
    expect((await setup({ headers: { host } })).status).toBe(404)
    expect(await users()).toEqual([])
    expect((await req(A_HOST, path)).status).toBe(404)
    for (const retired of ["/apps", "/apps/", "/apps/nexus/cb"])
      expect((await req(host, retired, { headers: { accept: "text/html" } })).status).toBe(404)
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read"] }))
    const limited = await platformConfig()
    expect((await req(host, "/", { headers: { accept: "text/html" } })).status).toBe(200)
    expect((await req(host, path)).status).toBe(404)
    expect((await setup()).status).toBe(200)
    expect((await bootstrap(emails[0]!)).status).toBe(409)
    expect(await users()).toEqual([])
    expect(await platformConfig()).toEqual(limited)
    await cli("ceiling", "noovoleum", JSON.stringify({ "*": ["*"] }))
    const configured = await platformConfig()
    expect((await bootstrap("owner@noov.test")).status).toBe(409)
    const tenantOwner = ids["owner@noov.test"]
    await qa(`update member set role=$3 where "organizationId"=$1 and "userId"=$2`, [platform,tenantOwner,"owner,\tplatform_owner"])
    try {
      expect((await bootstrap(emails[0]!)).status).toBe(404)
      expect(await users()).toEqual([])
    } finally {
      await qa(`update member set role='owner' where "organizationId"=$1 and "userId"=$2`, [platform,tenantOwner])
    }
    const attempts = await Promise.all(emails.map((email) => bootstrap(email)))
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 404])
    expect((await setup()).status).toBe(404)
    const [winner] = await users()
    expect(await users()).toHaveLength(1)
    expect(await platformConfig()).toEqual(configured)
    expect(winner).toMatchObject({ role: "user", emailVerified: false })
    const [membership] = await q(`select id,role from member where "organizationId"=$1 and "userId"=$2`, [platform,winner!.id])
    expect(membership.role).toBe("platform_owner")
    const jar = await signIn(host, winner!.email)
    const me = await req(host, "/v1/me", { jar })
    expect(me.status).toBe(200)
    expect(await me.json()).toMatchObject({
      user: { id: winner!.id, platformAdmin: true },
      orgs: [expect.objectContaining({ id: platform, permissions: expect.arrayContaining(["auth:platform.staff:manage"]) })],
    })
    expect((await req(host, "/v1/audit", { jar })).status).toBe(200)
    expect(await q(`select actor from audit_event where tbl='member' and op='INSERT' and operation='setup.create-owner' and row_id=$1`, [membership.id])).toEqual([{actor: "system:installation"}])
    await qa(`delete from member where id=$1`, [membership.id])
    expect((await req(host, path)).status).toBe(404)
    expect((await req(host, "/", { headers: { accept: "text/html" } })).status).toBe(200)
    expect((await bootstrap(emails.find((e) => e !== winner!.email)!)).status).toBe(404)
  } finally {
    await qa(`delete from "user" where email=any($1)`, [emails])
    await qa(`delete from acl_org_ceiling where org_id=$1`, [platform])
  }
})

test("first-owner bootstrap refuses a populated database without a platform pin", async () => {
  const database = `owner_setup_${randomBytes(8).toString("hex")}`
  const url = new URL(DB)
  url.pathname = `/${database}`
  const migration = { DATABASE_URL: url.href, RUN_MIGRATIONS: "1" }
  await db.query(`create database ${database}`)
  const unpinned = new pg.Pool({ connectionString: url.href })
  try {
    await sh([NODE, "dist/server/server/cli.js", "user", "existing@noov.test", "Existing User"], migration)
    const snapshot = async () => (await unpinned.query(`select
      (select count(*)::int from organization) as organizations,
      (select count(*)::int from noov_platform) as pins,
      (select count(*)::int from acl_org_ceiling) as ceiling,
      (select count(*)::int from "user") as users`)).rows[0]
    const before = { organizations: 0, pins: 0, ceiling: 0, users: 1 }
    expect(await snapshot()).toEqual(before)
    await expect(sh([NODE, "dist/server/server/cli.js", "migrate"], migration))
      .rejects.toThrow("existing installation has no platform pin")
    expect(await snapshot()).toEqual(before)
  } finally {
    await unpinned.end()
    await db.query(`drop database ${database}`)
  }
})

test("first-owner bootstrap pins a fresh platform and seeds only system permissions", async () => {
  const database = `owner_setup_${randomBytes(8).toString("hex")}`
  const url = new URL(DB)
  url.pathname = `/${database}`
  const port = PORT + 1500
  const base = `http://127.0.0.1:${port}`
  const origin = `http://localhost:${port}`
  const config = { BETTER_AUTH_URL: origin, ISSUER: `${origin}/api/auth`, PORT: String(port), ALLOWED_HOSTS: `localhost:${port}`, COOKIE_DOMAIN: "", TRUSTED_ORIGINS: origin, BOOTSTRAP_EMAIL: "setup@noov.test" }
  let runtime: ReturnType<typeof Bun.spawn> | undefined
  const messages: any[] = []
  let sesRejects = false, sesStalls = false
  const ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
    messages.push(await req.json())
    if (sesStalls) await Bun.sleep(8000)
    return Response.json(sesRejects ? { message: "Fixture rejected send" } : { MessageId: "fixture" }, { status: sesRejects ? 400 : 200 })
  } })
  async function start() {
    runtime = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, ...config, DATABASE_URL: `postgres://${APP_ROLE}:${APP_ROLE}-pw@${url.host}/${database}`, RUN_MIGRATIONS: "0", SETUP_PORT: String(port + 3000), AUTHENTIK_ISSUER: "", ZITADEL_ISSUER: "" }, stdout: "ignore", stderr: "inherit" })
    for (let i = 0; i < 40; i++) {
      if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) return
      if (runtime.exitCode !== null) break
      await Bun.sleep(100)
    }
    throw new Error("first-install runtime did not start")
  }
  const request = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { ...init, headers: { host: `localhost:${port}`, origin, ...init.headers } })
  await db.query(`create database ${database}`)
  const fresh = new pg.Pool({ connectionString: url.href })
  try {
    await sh([NODE, "dist/server/server/cli.js", "migrate"], { ...config, DATABASE_URL: url.href, RUN_MIGRATIONS: "1" })
    await fresh.query(`select set_config('noov.actor', 'test:fixture', false)`)
    // Simulate the explicit ceiling of an ownerless installation provisioned before Developer reads existed.
    expect((await fresh.query(`delete from acl_org_ceiling where resource in ('auth:developer.docs','auth:developer.design')`)).rowCount).toBe(2)
    await sh([NODE, "dist/server/server/cli.js", "migrate"], { ...config, DATABASE_URL: url.href, RUN_MIGRATIONS: "1" })
    const owner = { email: config.BOOTSTRAP_EMAIL, name: "Setup Owner", password: PW }
    const send = (overrides: Record<string, string> = {}) => sh([NODE, "dist/server/server/cli.js", "setup-email"], {
      ...config, DATABASE_URL: appUrl().replace(/\/[^/]+$/, `/${database}`), RUN_MIGRATIONS: "0", AWS_REGION: "ap-southeast-1",
      AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`, AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`,
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "", AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false", ...overrides,
    })
    const postSetup = (path: string, body: unknown, from = origin) => request(path, {
      method: "POST", headers: { ...json(0), origin: from }, body: JSON.stringify(body),
    })
    const setup = () => request("/v1/setup")
    const { email, ...fields } = owner
    const bootstrap = (token: string, body = fields) => postSetup("/v1/setup", { ...body, token })
    const check = (token: string) => postSetup("/v1/setup/check", { token })
    const invite = async () => {
      expect(await send()).toBe("Setup email sent.")
      const message = messages.at(-1)
      expect(message.FromEmailAddress).toBe("noreply@auth.noovoleum.dev")
      expect(message.Destination).toEqual({ ToAddresses: [email] })
      const link = new URL(message.Content.Simple.Body.Text.Data.split("\n").find((line: string) => line.startsWith(`${origin}/setup#`)))
      expect(link.search).toBe("")
      expect(link.pathname).toBe("/setup")
      return new URLSearchParams(link.hash.slice(1)).get("token")!
    }
    await start()
    expect((await request("/", { redirect: "manual" })).headers.get("location")).toBe("/setup")
    expect(await (await setup()).json()).toEqual({ platform: "Noovoleum", emailInvite: true })
    expect(messages).toHaveLength(0)
    expect((await postSetup("/v1/setup", fields)).status).toBe(404)
    expect((await bootstrap(randomBytes(32).toString("base64url"))).status).toBe(404)
    expect((await postSetup("/v1/setup/check", {}, "https://other.test")).status).toBe(403)
    expect((await fetch(`http://127.0.0.1:${port + 3000}/v1/setup`).catch(() => null))).toBeNull()
    await sh([NODE, "dist/server/server/cli.js", "user", "operator@noov.test", "Existing Owner"], { ...config, DATABASE_URL: url.href })
    await fresh.query(`select set_config('noov.actor', 'test:fixture', false)`)
    await fresh.query(`insert into member(id,"organizationId","userId",role,"createdAt")
      select 'existing-owner',p.org_id,u.id,'platform_owner',now() from noov_platform p cross join "user" u where u.email='operator@noov.test'`)
    expect((await setup()).status).toBe(404) // Existing owner, before any bootstrap receipt.
    await expect(send()).rejects.toThrow("First-time setup is not available")
    expect(messages).toHaveLength(0)
    await fresh.query(`delete from "user" where email='operator@noov.test'`)
    expect((await setup()).status).toBe(200)
    await expect(send({ DATABASE_URL: url.href, ALLOW_DB_OWNER: "1" })).rejects.toThrow("Use the restricted Auth runtime DB role")
    expect(messages).toHaveLength(0)
    for (const overrides of [{ ISSUER: `${origin}/different-issuer` }, { BOOTSTRAP_EMAIL: "different@noov.test" }]) {
      expect(await send(overrides)).toBe("Setup email sent.")
      const link = new URL(messages.at(-1).Content.Simple.Body.Text.Data.split("\n").at(-1))
      expect((await check(new URLSearchParams(link.hash.slice(1)).get("token")!)).status).toBe(404)
    }
    const expired = await invite()
    await fresh.query(`update verification set "expiresAt"=now() - interval '1 second' where identifier='noov:bootstrap-owner'`)
    expect((await check(expired)).status).toBe(404)
    const replaced = await invite()
    sesRejects = true
    await expect(send()).rejects.toThrow("Could not send setup email")
    sesRejects = false
    expect((await check(replaced)).status).toBe(200)
    sesStalls = true
    const began = performance.now()
    await expect(send()).rejects.toThrow("Could not send setup email")
    expect(performance.now() - began).toBeLessThan(7500)
    sesStalls = false
    expect((await check(replaced)).status).toBe(200)
    const token = await invite()
    expect((await check(replaced)).status).toBe(404)
    expect((await check(token)).status).toBe(200)
    expect((await check(token)).status).toBe(200)
    expect((await postSetup("/v1/setup", { ...owner, token })).status).toBe(400)
    expect((await bootstrap(token, { ...fields, name: "x".repeat(4500) })).status).toBe(404)
    const snapshot = async () => (await fresh.query(`select
      (select count(*)::int from organization) as organizations,
      (select count(*)::int from noov_platform) as pins,
      (select count(*)::int from acl_org_ceiling) as ceiling,
      (select count(*)::int from "user") as users,
      (select count(*)::int from account) as accounts,
      (select count(*)::int from member) as members,
      (select count(*)::int from audit_event) as events,
      (select count(*)::int from acl_audit) as receipts,
      (select revision::text from acl_revision where one) as revision`)).rows[0]
    const before = await snapshot()
    expect(before).toMatchObject({ organizations: 1, pins: 1, users: 0, members: 0 })
    await fresh.query(`alter table acl_audit add constraint fixture_reject_bootstrap_receipt check (what <> 'bootstrap-owner')`)
    expect((await bootstrap(token)).status).toBe(503)
    expect(await snapshot()).toEqual(before)
    expect((await check(token)).status).toBe(200)
    await fresh.query(`alter table acl_audit drop constraint fixture_reject_bootstrap_receipt`)
    const attempts = await Promise.all([bootstrap(token), bootstrap(token)])
    expect(attempts.map(r => r.status).sort()).toEqual([201, 404])
    expect((await setup()).status).toBe(404)
    expect((await check(token)).status).toBe(404)
    expect((await fresh.query(`select "emailVerified" from "user" where email=$1`, [email])).rows).toEqual([{ emailVerified: true }])
    expect((await fresh.query(`select id from verification where identifier='noov:bootstrap-owner'`)).rowCount).toBe(0)
    const login = await request("/api/auth/sign-in/email", { method: "POST", headers: json(0), body: JSON.stringify({ email: owner.email, password: PW }) })
    expect(login.status).toBe(200)
    const headers = { cookie: login.headers.getSetCookie().map((s) => s.split(";", 1)[0]).join("; ") }
    const me = await request("/v1/me", { headers })
    expect(me.status).toBe(200)
    const { user } = await me.json()
    expect(user.platformAdmin).toBe(true)
    expect((await fresh.query(`select o.id,o.slug,o.kind,o.status,o."parentId",m.role,m."userId"
      from noov_platform p join organization o on o.id=p.org_id join member m on m."organizationId"=o.id`)).rows)
      .toEqual([{ id: expect.any(String), slug: "noovoleum", kind: "platform", status: "active", parentId: null, role: "platform_owner", userId: user.id }])
    const created = await request("/api/auth/organization/create", {
      method: "POST", headers: { ...headers, ...json(0) },
      body: JSON.stringify({ name: "Nusantara", slug: "nusantara" }),
    })
    expect(created.status).toBe(200)
    const { id: createdId } = await created.json()
    expect((await fresh.query(`select o.slug,m.role from organization o join member m on m."organizationId"=o.id
      where o.id=$1 and m."userId"=$2`, [createdId, user.id])).rows).toEqual([{ slug: "nusantara", role: "owner" }])
    const { rows: [{ org_id: orgId }] } = await fresh.query(`select org_id from noov_platform where one`)
    const { rows: [coverage] } = await fresh.query(`select
      (select count(*)::int from acl_org_ceiling where org_id=$1) as entries,
      (select count(*)::int from acl_permission where app='auth') as system,
      (select count(*)::int from acl_org_ceiling c left join acl_permission p using(resource,action)
        where c.org_id=$1 and p.app is distinct from 'auth') as other`, [orgId])
    expect(coverage.system).toBeGreaterThan(0)
    expect(coverage).toMatchObject({ entries: coverage.system - 2, other: 0 })
    const sent = messages.length
    await expect(send()).rejects.toThrow("First-time setup is not available")
    await fresh.query(`delete from member where "userId"=$1`, [user.id])
    expect((await setup()).status).toBe(404) // Receipt alone keeps the setup link hidden.
    await expect(send()).rejects.toThrow("First-time setup is not available")
    expect(messages).toHaveLength(sent)
  } finally {
    ses.stop(true)
    runtime?.kill()
    await runtime?.exited
    await fresh.end()
    await db.query(`drop database ${database}`)
  }
})

test("v3 personal app access is independent of launcher publication", async () => {
  const host = new URL(ORIGIN).host
  const jar = await signIn(host, "staff@agrinas.test")
  const url = "/v1/me/apps/overview"
  const r = await req(host, url, { jar })
  expect(r.status).toBe(200)
  expect(r.headers.get("cache-control")).toBe("no-store")
  expect(await r.json()).toEqual([{ id: "nexus", title: "nexus", href: null, icon: null, organizations: [{ id: await ORG("agrinas"), name: "Agrinas" }] }])
  expect(await (await req(host, "/v1/me/apps", { jar })).json()).toEqual([])
  expect((await req(host, url)).status).toBe(401)
  const read = async (session = jar) => (await req(host,url,{jar:session})).json()
  expect(await read(await signIn(host,"nobody@agrinas.test"))).toEqual([])
  const [original] = await q(`select disabled,"grantTypes" grants from "oauthClient" where "clientId"=$1`,[nexus.id])
  try {
    await qa(`update "oauthClient" set disabled=true where "clientId"=$1`,[nexus.id])
    expect(await read()).toEqual([])
    await qa(`update "oauthClient" set disabled=false,"grantTypes"=$2 where "clientId"=$1`,[nexus.id,JSON.stringify(["client_credentials"])])
    expect(await read()).toEqual([])
  } finally {
    await qa(`update "oauthClient" set disabled=$2,"grantTypes"=$3 where "clientId"=$1`,[nexus.id,original.disabled,JSON.stringify(original.grants)])
  }
})

test("v3 Developer capabilities are independent at content delivery", async () => {
  const host = new URL(ORIGIN).host
  const jar = await signIn(host, "owner@noov.test")
  const pin = await ORG("noovoleum")
  const [member] = await q(`select id,role from member where "organizationId"=$1`, [pin])
  const before = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
  const restore = Object.groupBy(before, (r) => r.resource)
  const docs = "/v1/developer/docs"
  const design = "/v1/developer/design/index.html"
  const asset = "/v1/developer/design/assets/fixture.js"
  try {
    expect((await req(host, docs)).status).toBe(401)
    expect((await req(host, asset)).status).toBe(401)
    await qa(`update member set role='platform_developer' where id=$1`, [member.id])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:developer.docs": ["read"] }))
    const r = await req(host, docs, { jar })
    expect(r.status).toBe(200)
    expect(r.headers.get("cache-control")).toBe("private, no-store")
    expect((await r.json()).length).toBeGreaterThan(0)
    expect((await req(host, design, { jar })).status).toBe(403)
    expect((await req(host, asset, { jar })).status).toBe(403)
    expect((await req(host, "/v1/engine/apps", { jar })).status).toBe(403)
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:developer.design": ["read"] }))
    expect((await req(host, docs, { jar })).status).toBe(403)
    expect((await req(host, design, { jar })).status).toBe(200)
    const js = await req(host, asset, { jar })
    expect(js.headers.get("content-type")).toBe("text/javascript")
    expect(js.headers.get("cache-control")).toBe("private, no-store")
    expect(await js.text()).toBe("/* private asset fixture */")
    await cli("ceiling", "noovoleum", "{}")
    expect((await req(host, asset, { jar })).status).toBe(403)
    expect((await req(host, "/v1/openapi.json")).status).toBe(200)
    expect((await req(host, "/docs")).headers.get("location")).toBe("/dev/api")
  } finally {
    await qa(`update member set role=$1 where id=$2`, [member.role, member.id])
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(restore).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]))))
  }
})

test("v3 application branding and scope changes are capability-gated and preserve machine grants", async () => {
  const host = new URL(ORIGIN).host
  const operator = await signIn(host, "owner@noov.test")
  const staff = await signIn(host, "staff@agrinas.test")
  const outsider = await signIn(host, "nobody@agrinas.test")
  const pin = await ORG("noovoleum")
  const [member] = await q(`select id,role from member where "organizationId"=$1`, [pin])
  const ceiling = await q<{resource:string; action:string}>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
  const original = (await q(`select scopes,"clientCredentialsScopes" machine,"grantTypes" grants from "oauthClient" where "clientId"=$1`,[nexus.id]))[0]
  const path = "/v1/engine/apps/nexus"
  const edit = (jar: Jar, body: unknown) => req(host,path,{jar,method:"PATCH",headers:{...json(0),origin:ORIGIN},body:JSON.stringify(body)})
  const png = (await import("pngjs")).PNG
  const image = png.sync.write(new png({width:1,height:1}))
  const upload = (jar: Jar, bytes: Buffer) => req(host,path+"/icon",{jar,method:"PUT",headers:{origin:ORIGIN,"content-type":"image/png"},body:new Uint8Array(bytes)})
  try {
    await qa(`update member set role='platform_owner' where id=$1`,[member.id])
    await cli("ceiling","noovoleum",JSON.stringify({"auth:app":["read","manage"]}))
    const issued = await login(staff,nexus,host)
    const {verifier,challenge} = pkce()
    const code = (await authorize(host,staff,nexus,challenge)).searchParams.get("code")!
    expect(!!code).toBe(true)
    expect((await edit(staff,{scopes:["profile"]})).status).toBe(403)
    expect((await edit(operator,{scopes:["apps:register"]})).status).toBe(400)
    expect((await edit(operator,{display_name:"Partner dispatch",scopes:["profile"]})).status).toBe(200)
    const detail = await (await req(host,path,{jar:operator})).json()
    expect(detail.display_name).toBe("Partner dispatch")
    expect(detail.scopes).toEqual(["openid","offline_access","profile"])
    expect(detail).not.toHaveProperty("clientSecret")
    expect(detail.machine_scopes).toEqual(original.machine)
    expect(detail.grant_types).toEqual(original.grants)
    const exchange = await token(nexus,{grant_type:"authorization_code",code,redirect_uri:nexus.redirect,code_verifier:verifier,resource:AUD})
    expect(exchange.body.error).toBe("invalid_scope")
    const refresh = {grant_type:"refresh_token",refresh_token:issued.refresh_token,resource:AUD}
    expect((await token(nexus,refresh)).body.error).toBe("invalid_scope")
    const userInfo = async (accessToken: string) => {
      const r = await req(host,"/api/auth/oauth2/userinfo",{headers:{authorization:`Bearer ${accessToken}`}})
      expect(r.status).toBe(200)
      return r.json()
    }
    expect(await userInfo(issued.access_token)).toMatchObject({email:"staff@agrinas.test"})
    expect((await authorize(host,staff,nexus,pkce().challenge)).searchParams.get("error")).toBe("invalid_scope")
    const fresh = pkce()
    const query = authorizeQs(nexus,fresh.challenge)
    query.set("scope","openid profile")
    query.set("claims",JSON.stringify({userinfo:{email:null}}))
    const r = await req(host,`/api/auth/oauth2/authorize?${query}`,{jar:staff,headers:{accept:"application/json"}})
    const nextCode = new URL(r.headers.get("location") ?? (await r.json()).url).searchParams.get("code")
    expect(!!nextCode).toBe(true)
    const newlyIssued = await token(nexus,{grant_type:"authorization_code",code:nextCode!,redirect_uri:nexus.redirect,code_verifier:fresh.verifier,resource:AUD})
    expect(newlyIssued.status).toBe(200)
    // The app-resource path issues JWT access tokens; explicit UserInfo claims
    // are recorded on opaque tokens by this provider, not on those JWTs.
    expect(await userInfo(newlyIssued.body.access_token)).not.toHaveProperty("email")
    const narrowed = await token(nexus,{...refresh,scope:"openid profile"})
    expect(narrowed.status).toBe(200)
    expect(narrowed.body.scope.split(" ").sort()).toEqual(["openid","profile"])
    expect(await userInfo(narrowed.body.access_token)).not.toHaveProperty("email")
    expect(decodeJwt(issued.id_token)).not.toHaveProperty("orgs")
    expect(decodeJwt(narrowed.body.id_token)).not.toHaveProperty("orgs")
    expect((await token(nexus,{grant_type:"client_credentials",scope:"apps:register",resource:`${ORIGIN}/v1/apps`})).status).toBe(200)
    expect((await upload(staff,image)).status).toBe(403)
    const oversized = Buffer.from(image); oversized.writeUInt32BE(257,16)
    expect((await upload(operator,oversized)).status).toBe(400)
    expect((await upload(operator,image.subarray(0,-1))).status).toBe(400)
    expect((await upload(operator,image)).status).toBe(200)
    expect((await req(host,path+"/icon",{jar:outsider})).status).toBe(403)
    const icon = await req(host,path+"/icon",{jar:staff})
    expect(icon.headers.get("content-type")).toBe("image/png")
    expect(icon.headers.get("cache-control")).toBe("private, no-store")
    expect(icon.headers.get("x-content-type-options")).toBe("nosniff")
    expect(png.sync.read(Buffer.from(await icon.arrayBuffer())).width).toBe(1)
    const removeIcon = (jar: Jar) => req(host,path+"/icon",{jar,method:"DELETE",headers:{origin:ORIGIN}})
    expect((await removeIcon(staff)).status).toBe(403)
    expect((await removeIcon(operator)).status).toBe(200)
    expect((await req(host,path+"/icon",{jar:staff})).status).toBe(404)
    expect((await edit(operator,{display_name:null})).status).toBe(200)
    expect(await (await req(host,path,{jar:operator})).json()).toMatchObject({display_name:"nexus",has_icon:false})
    expect(await (await req(host,"/v1/me/apps",{jar:staff})).json()).toEqual([])
  } finally {
    await qa(`update "oauthClient" set scopes=$2 where "clientId"=$1`,[nexus.id,JSON.stringify(original.scopes)])
    await qa(`update acl_app set display_name_override=null,icon_png=null where app='nexus'`)
    await qa(`update member set role=$1 where id=$2`,[member.role,member.id])
    await cli("ceiling","noovoleum",JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling,r=>r.resource)).map(([key,rows])=>[key,rows!.map(r=>r.action)]))))
  }
})

test("v3 privileged user changes require fresh password and TOTP and cannot replay", async () => {
  const host = new URL(ORIGIN).host, pin = await ORG("noovoleum")
  const actor = await signIn(host,"owner@noov.test"), target = await signIn(host,"staff@agrinas.test")
  const actorId = ids["owner@noov.test"]!, id = ids["staff@agrinas.test"]!
  const [member] = await q(`select id,role from member where "organizationId"=$1 and "userId"=$2`,[pin,actorId])
  const ceiling = await q<{resource:string;action:string}>(`select resource,action from acl_org_ceiling where org_id=$1`,[pin])
  const write = (path: string, body: unknown, jar = actor, method = "PATCH", origin = ORIGIN, signal?: AbortSignal) => req(host,path,{jar,method,signal,headers:{...json(0),origin},body:JSON.stringify(body)})
  const user = `/v1/engine/users/${id}`
  try {
    await qa(`update member set role='platform_owner' where id=$1`,[member.id])
    await cli("ceiling","noovoleum",JSON.stringify({"auth:user":["manage"],"auth:session":["revoke"],"auth:platform.staff":["manage"],"auth:developer.docs":["read"]}))
    expect((await write(user,{suspended:true})).status).toBe(403)
    expect((await write(user,{suspended:true},target)).status).toBe(403)
    const enrolled = await write("/api/auth/two-factor/enable",{password:PW},actor,"POST",`http://${host}`)
    expect(enrolled.status).toBe(200)
    const enrollment = await enrolled.json()
    const encoded = new URL(enrollment.totpURI).searchParams.get("secret")!
    const key = Buffer.from(encoded.replace(/=+$/, "").split("").map(c=>"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5,"0")).join("").match(/.{8}/g)!.map(bits=>parseInt(bits,2)))
    const otp = (period = Math.floor(Date.now() / 30_000)) => {
      const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
      const digest = createHmac("sha1",key).update(counter).digest()
      return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff)%1_000_000).padStart(6,"0")
    }
    const verifyEnrollment = (binding: string, code: string) => req(host, "/api/auth/two-factor/verify-totp", {
      jar: actor, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code }),
    })
    const mismatch = await verifyEnrollment("0".repeat(64), "000000")
    expect(mismatch.status).toBe(409)
    expect(mismatch.headers.get("x-auth-enrollment-confirmed")).toBeNull()
    expect((await q(`select verified from "twoFactor" where "userId"=$1`, [actorId]))).toEqual([{ verified: false }])
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await verifyEnrollment(binding, otp())
    expect(verified.status).toBe(200)
    expect(verified.headers.get("x-auth-enrollment-confirmed")).toBe("true")
    expect(verified.headers.get("cache-control")).toBe("no-store")
    const mfaJar: Jar = {}
    const prompt = await authorize(host,mfaJar,nexus,pkce().challenge)
    expect(prompt.pathname).toBe("/sign-in")
    const oauth_query = prompt.search.slice(1)
    const signedIn = await write("/api/auth/sign-in/email",{email:"owner@noov.test",password:PW,oauth_query},mfaJar,"POST",`http://${host}`)
    expect(signedIn.status).toBe(200)
    expect((await signedIn.json()).twoFactorRedirect).toBe(true)
    expect((await req(host,"/v1/me",{jar:mfaJar})).status).toBe(401)
    // Owner need not have this application's tenant grants: the resumed request
    // must reach the client's callback, with the usual access denial.
    const resumed = await write("/api/auth/two-factor/verify-backup-code",{code:enrollment.backupCodes[0],oauth_query},mfaJar,"POST",`http://${host}`)
    expect(resumed.status).toBe(200)
    const callback = new URL((await resumed.json()).url)
    expect(callback.origin + callback.pathname).toBe(nexus.redirect)
    expect(callback.searchParams.get("error")).toBe("access_denied")
    expect((await req(host,"/v1/me",{jar:mfaJar})).status).toBe(200)
    for (const [factor, value] of [["totp", otp()], ["backup-code", enrollment.backupCodes[1]]] as const) {
      const aliasJar: Jar = {}
      const aliasPrompt = await authorize(A_HOST,aliasJar,nexus,pkce().challenge,"/auth")
      expect(aliasPrompt.pathname).toBe("/sign-in")
      const query = aliasPrompt.search.slice(1)
      const post = (path: string, fields: Record<string, string>) => req(A_HOST,`/auth/${path}`,{
        jar:aliasJar,method:"POST",headers:{...json(0),origin:`http://${A_HOST}`},body:JSON.stringify({...fields,oauth_query:query}),
      })
      const password = await post("sign-in/email",{email:"owner@noov.test",password:PW})
      expect(password.status).toBe(200)
      expect((await password.json()).twoFactorRedirect).toBe(true)
      const pending = await req(A_HOST,"/auth/get-session",{jar:aliasJar})
      expect(pending.status).toBe(200)
      expect(await pending.json() === null).toBe(true)
      const verified = await post(`two-factor/verify-${factor}`,{code:value})
      expect([factor,verified.status]).toEqual([factor,200])
      const redirect = new URL((await verified.json()).url)
      expect(redirect.origin + redirect.pathname).toBe(nexus.redirect)
      expect(redirect.searchParams.get("error")).toBe("access_denied")
      expect((await req(host,"/v1/me",{jar:aliasJar})).status).toBe(200)
    }
    for (const [path, method] of [["verify-totp", "GET"], ["enable", "POST"]] as const) {
      expect((await req(A_HOST,`/auth/two-factor/${path}`,{method,jar:mfaJar})).status).toBe(404)
    }
    for (const [args, message] of [
      [["app", "create", "mfa-fixture", "--audience", "https://mfa-fixture.example"], "Register app-bound clients in Applications instead."],
      [["client", "mfa-fixture", "https://mfa-fixture.example/callback"], "Applications is not an equivalent replacement."],
    ] as const) {
      await expect(sh([NODE, "dist/server/server/cli.js", ...args], {
        RUN_MIGRATIONS:"0", ADMIN_EMAIL:"owner@noov.test", PASSWORD:PW,
      })).rejects.toThrow(`This account requires MFA. ${args[0] === "client" ? "Generic CLI client registration does not support MFA; " : ""}${message}`)
    }
    const sid = decodeJwt((await login(target,nexus,host)).id_token).sid
    const userManagement = {"auth:user":["manage"],"auth:platform.staff":["manage"],"auth:developer.docs":["read"]}
    await cli("ceiling","noovoleum",JSON.stringify(userManagement))
    const refused = await write(user,{suspended:true})
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({code:"forbidden"})
    expect((await q(`select coalesce(banned,false) banned from "user" where id=$1`,[id]))).toEqual([{banned:false}])
    expect((await req(host,"/v1/me",{jar:target})).status).toBe(200)
    // Use a separate session so sign-out does not consume the session tested by the operator actions below.
    const retained = await signIn(host,"staff@agrinas.test")
    const tenant = await ORG("agrinas")
    const setActive = (organizationId: string | null) =>
      write("/api/auth/organization/set-active",{organizationId},retained,"POST",`http://${host}`)
    expect((await setActive(tenant)).status).toBe(200)
    const live = await req(host,"/api/auth/get-session",{jar:retained})
    expect(live.status).toBe(200)
    const storedId = (await live.json()).session.id as string
    const stored = () => q(`select "activeOrganizationId" from session where id=$1 and "userId"=$2`,[storedId,id])
    expect(await stored()).toEqual([{activeOrganizationId:tenant}])
    await qa(`update "user" set banned=true where id=$1`,[id])
    try {
      for (const [sessionHost,path] of [[host,"/api/auth/get-session"],[A_HOST,"/auth/get-session"]] as const) {
        const session = await req(sessionHost,path,{jar:retained})
        expect(session.status).toBe(200)
        expect(session.headers.get("cache-control")).toBe("no-store")
        expect(await session.json() === null).toBe(true)
      }
      const denied = await setActive(null)
      expect(denied.status).toBe(403)
      expect(await denied.json()).toEqual({error:"forbidden"})
      expect(await stored()).toEqual([{activeOrganizationId:tenant}])
      const signedOut = await req(A_HOST,"/auth/sign-out",{
        method:"POST",jar:retained,headers:{...json(0),origin:`http://${A_HOST}`},body:"{}",
      })
      expect(signedOut.status).toBe(200)
      expect(await stored()).toEqual([])
    } finally {
      await qa(`update "user" set banned=false where id=$1`,[id])
    }
    await cli("ceiling","noovoleum",JSON.stringify({...userManagement,"auth:session":["revoke"]}))
    const used = new Set<string>()
    const fresh = async () => {
      const deadline = performance.now() + 65_000
      while (performance.now() < deadline) {
        const period = Math.floor(Date.now() / 30_000), code = otp(period)
        if (!used.has(code)) { used.add(code); return {period, proof: {password:PW,code}} }
        await Bun.sleep(Math.max(1, (period + 1) * 30_000 - Date.now()))
      }
      throw new Error("No fresh fixture TOTP within 65 seconds")
    }
    const {period, proof: credentials} = await fresh()
    expect((await write(`${user}/developer`,{enabled:true,...credentials,password:"incorrect fixture proof"})).status).toBe(403)
    expect((await write(`${user}/developer`,{enabled:true,...credentials})).status).toBe(200)
    expect((await req(host,"/v1/developer/docs",{jar:target})).status).toBe(200)
    expect((await write(`${user}/developer`,{enabled:false,...credentials})).status).toBe(409)
    const {period: removalPeriod, proof: removal} = await fresh()
    expect(removalPeriod).toBeGreaterThan(period)
    expect((await write(user,{suspended:true,...removal})).status).toBe(403)
    expect((await write(`${user}/developer`,{enabled:false,...removal})).status).toBe(200)
    expect((await req(host,"/v1/developer/docs",{jar:target})).status).toBe(403)
    expect((await write(`${user}/sessions/${sid}`,(await fresh()).proof,actor,"POST")).status).toBe(200)
    expect((await req(host,"/v1/me",{jar:target})).status).toBe(401)

    // Hold the factor row through the actual step-up deadline, after the provider has verified both factors.
    const {proof: expiryProof} = await fresh()
    const replayRows = () => q(`select id from verification where starts_with(identifier,$1) order by id`,[`noov:step-up-used:${actorId}:`])
    const before = await replayRows()
    const lock = await db.connect()
    let pending: Promise<Response> | undefined
    try {
      await lock.query("begin")
      const {rows:[{pid}]} = await lock.query<{pid:number}>("select pg_backend_pid() pid")
      await lock.query(`select id from account where "userId"=$1 and "providerId"='credential' for update`,[actorId])
      pending = write(user,{suspended:true,...expiryProof},actor,"PATCH",ORIGIN,AbortSignal.timeout(80_000))
      void pending.catch(() => {}) // Observed below after releasing the lock, including on fixture failure.
      const waitUntil = performance.now() + 5_000
      while (!(await q(`select 1 from pg_stat_activity where datname=current_database()
        and $1=any(pg_blocking_pids(pid)) and query like '%for share of a,t%'`,[pid])).length) {
        if (performance.now() >= waitUntil) throw new Error("Step-up did not reach the locked factor read")
        await Bun.sleep(25)
      }
      await Bun.sleep(60_100)
    } finally {
      try { await lock.query("rollback") } finally { lock.release(); await pending?.catch(() => {}) }
    }
    const expired = await pending!
    expect(expired.status).toBe(403)
    expect(await expired.json()).toMatchObject({code:"step_up_required"})
    expect(await q(`select banned from "user" where id=$1`,[id])).toEqual([{banned:false}])
    expect(await replayRows()).toEqual(before)

    // Fail the real provider DELETE for one fresh session in the disposable database.
    const blocked = await signIn(host,"staff@agrinas.test")
    const control = await signIn(host,"staff@agrinas.test")
    const blockedSession = await req(host,"/api/auth/get-session",{jar:blocked})
    expect(blockedSession.status).toBe(200)
    const blockedId = (await blockedSession.json()).session.id as string
    const sessions = () => q(`select id from session where "userId"=$1 and "expiresAt">now()`,[id])
    expect((await sessions()).length).toBeGreaterThanOrEqual(2)
    expect((await req(host,"/v1/me",{jar:blocked})).status).toBe(200)
    expect((await req(host,"/v1/me",{jar:control})).status).toBe(200)
    await q(`create function proof_refuse_session_delete() returns trigger language plpgsql as $$
      begin
        if old.id = TG_ARGV[0] then raise exception 'fixture session deletion refused'; end if;
        return old;
      end $$`)
    try {
      // Quote the fixture ID as a PostgreSQL literal for the trigger argument.
      const [{literal}] = await q<{literal:string}>(`select quote_literal($1::text) literal`,[blockedId])
      await q(`create trigger proof_refuse_session_delete before delete on session
        for each row execute function proof_refuse_session_delete(${literal})`)
      const suspended = await write(user,{suspended:true,...(await fresh()).proof})
      expect(suspended.status).toBe(200)
      expect(await suspended.json()).toEqual({ok:false,failed:1})
      expect(await q(`select banned from "user" where id=$1`,[id])).toEqual([{banned:true}])
      expect(await sessions()).toEqual([{id:blockedId}])
      expect((await req(host,"/v1/me",{jar:blocked})).status).toBe(401)
      for (const [sessionHost,path] of [[host,"/api/auth/get-session"],[A_HOST,"/auth/get-session"]] as const) {
        const session = await req(sessionHost,path,{jar:blocked})
        expect(session.status).toBe(200)
        expect(await session.json() === null).toBe(true)
      }
      const reactivation = await write(user,{suspended:false,...(await fresh()).proof})
      expect(reactivation.status).toBe(409)
      expect(await reactivation.json()).toMatchObject({code:"sessions_remain"})
      expect(await q(`select banned from "user" where id=$1`,[id])).toEqual([{banned:true}])
      expect(await sessions()).toEqual([{id:blockedId}])
    } finally {
      await q(`drop trigger if exists proof_refuse_session_delete on session`)
      await q(`drop function proof_refuse_session_delete()`)
    }
    const retried = await write(user,{suspended:true,...(await fresh()).proof})
    expect(retried.status).toBe(200)
    expect(await retried.json()).toEqual({ok:true,failed:0})
    expect(await sessions()).toEqual([])
    await cli("ceiling","noovoleum",JSON.stringify(userManagement))
    expect((await write(user,{suspended:false,...(await fresh()).proof})).status).toBe(200)
    expect(await q(`select banned from "user" where id=$1`,[id])).toEqual([{banned:false}])
    expect((await req(host,"/v1/me",{jar:blocked})).status).toBe(401)
    expect((await req(host,"/v1/me",{jar:await signIn(host,"staff@agrinas.test")})).status).toBe(200)
  } finally {
    await q(`delete from verification where identifier=$1 or starts_with(identifier,$2)`,[`noov:step-up-attempt:${actorId}`,`noov:step-up-used:${actorId}:`])
    await qa(`delete from member where "organizationId"=$1 and "userId"=$2`,[pin,id])
    await qa(`update member set role=$1 where id=$2`,[member.role,member.id])
    await qa(`update "user" set "twoFactorEnabled"=false where id=$1`,[actorId])
    await qa(`update "user" set banned=false,"banExpires"=null where id=$1`,[id])
    await q(`delete from "twoFactor" where "userId"=$1`,[actorId])
    await cli("ceiling","noovoleum",JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling,r=>r.resource)).map(([key,rows])=>[key,rows!.map(r=>r.action)]))))
  }
}, 420_000)

test("v3 system directory uses scoped authority and live organization eligibility", async () => {
  const host = new URL(ORIGIN).host
  const actor = await signIn(host,"owner@noov.test")
  const staff = await signIn(host,"staff@agrinas.test")
  const pin = await ORG("noovoleum"), tenant = await ORG("agrinas")
  const [member] = await q(`select id,role from member where "organizationId"=$1`,[pin])
  const ceiling = await q<{resource:string;action:string}>(`select resource,action from acl_org_ceiling where org_id=$1`,[pin])
  const path = `/v1/engine/orgs/${tenant}`
  const update = (id: string,status:string) => req(host,`/v1/engine/orgs/${id}`,{jar:actor,method:"PATCH",headers:{...json(0),origin:ORIGIN},body:JSON.stringify({status})})
  try {
    await qa(`update member set role='platform_owner' where id=$1`,[member.id])
    await cli("ceiling","noovoleum",JSON.stringify({"auth:user":["read"],"auth:org":["read","manage"]}))
    expect((await req(host,"/v1/engine/users",{jar:staff})).status).toBe(403)
    expect((await req(host,path,{jar:staff})).status).toBe(403)
    const users = await req(host,"/v1/engine/users?q=staff%40agrinas.test",{jar:actor})
    expect((await users.json()).items.map((u:{id:string})=>u.id)).toEqual([ids["staff@agrinas.test"]])
    const user = await (await req(host,`/v1/engine/users/${ids["staff@agrinas.test"]}`,{jar:actor})).json()
    expect(user.sessions).toBeNull()
    expect(user.apps.map((a:{id:string})=>a.id)).toEqual(["nexus"])
    const org = await (await req(host,path,{jar:actor})).json()
    const target = org.members.find((m: {id: string}) => m.id === ids["staff@agrinas.test"])
    expect(target?.member_id).toEqual(expect.any(String))
    const changeRole = (jar: Jar, orgId: string, memberId: string, role: string) => req(host,`/v1/engine/orgs/${orgId}/members/${memberId}`, {
      jar, method:"PATCH", headers:{...json(0),origin:ORIGIN}, body:JSON.stringify({role}),
    })
    expect((await changeRole(staff,tenant,target.member_id,"member")).status).toBe(403)
    expect((await changeRole(actor,tenant,target.member_id,"platform_owner")).status).toBe(400)
    expect((await changeRole(actor,pin,member.id,"member")).status).toBe(403)
    expect((await changeRole(actor,tenant,target.member_id,"admin")).status).toBe(200)
    expect(await q(`select role from member where id=$1`,[target.member_id])).toEqual([{role:"admin"}])
    expect((await changeRole(actor,tenant,target.member_id,target.role)).status).toBe(200)
    expect((await update(pin,"suspended")).status).toBe(403)
    const issued = await login(staff,nexus,host)
    const pending = pkce()
    const code = (await authorize(host,staff,nexus,pending.challenge)).searchParams.get("code")!
    const machine = await token(nexus,{grant_type:"client_credentials",scope:"decisions",resource:`${ORIGIN}/v1/decisions`})
    expect(machine.status).toBe(200)
    const canRead = async () => {
      const r = await req(host,"/v1/decisions",{method:"POST",headers:{...json(0),authorization:`Bearer ${machine.body.access_token}`},
        body:JSON.stringify({token:issued.access_token,org:tenant,permission:"nexus:box:read"})})
      expect(r.status).toBe(200)
      return (await r.json()).allow
    }
    const refresh = {grant_type:"refresh_token",refresh_token:issued.refresh_token,resource:AUD}
    const audit = () => q(`select actor,detail->>'previousStatus' previous,detail->>'status' status from acl_audit
      where what='organization.status' and detail->>'orgId'=$1 order by at`,[tenant])
    const before = (await audit()).length
    expect(await canRead()).toBe(true)
    expect((await update(tenant,"suspended")).status).toBe(200)
    expect((await update(tenant,"suspended")).status).toBe(200)
    expect(await canRead()).toBe(false)
    expect((await authorize(host,staff,nexus,pkce().challenge)).searchParams.get("error")).toBe("access_denied")
    expect((await token(nexus,{grant_type:"authorization_code",code,redirect_uri:nexus.redirect,code_verifier:pending.verifier,resource:AUD})).body.error_description).toBe("no_app_access")
    expect((await token(nexus,refresh)).body.error_description).toBe("no_app_access")
    expect(await (await req(host,"/v1/me/apps/overview",{jar:staff})).json()).toEqual([])
    expect((await update(tenant,"active")).status).toBe(200)
    expect(await canRead()).toBe(true)
    expect((await token(nexus,refresh)).status).toBe(200)
    expect(await (await req(host,"/v1/me/apps/overview",{jar:staff})).json()).toHaveLength(1)
    expect((await audit()).slice(before)).toEqual([
      {actor:`user:${ids["owner@noov.test"]}`,previous:"active",status:"suspended"},
      {actor:`user:${ids["owner@noov.test"]}`,previous:"suspended",status:"active"},
    ])
    const remove = (orgId: string, memberId: string, jar = actor) => req(host,`/v1/engine/orgs/${orgId}/members/${memberId}`,{jar,method:"DELETE",headers:{origin:ORIGIN}})
    const owner = org.members.find((m: {role: string})=>m.role === "owner")
    expect((await remove(tenant,owner.member_id)).status).toBe(403)
    expect((await remove(pin,member.id)).status).toBe(403)
    // Create a disposable membership with no attachments, rather than removing a shared fixture.
    const removable = randomBytes(12).toString("hex")
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'member',now())`,[removable,tenant,ids["owner@noov.test"]])
    try {
      expect((await remove(tenant,removable)).status).toBe(403) // cannot remove oneself through System
      expect((await remove(tenant,removable,staff)).status).toBe(403)
      await qa(`update member set "userId"=$2 where id=$1`,[removable,ids["admin@noov.test"]])
      expect((await remove(tenant,removable)).status).toBe(200)
      expect(await q(`select id from member where id=$1`,[removable])).toEqual([])
    } finally { await qa(`delete from member where id=$1`,[removable]) }
  } finally {
    await qa(`update organization set status='active' where id=$1`,[tenant])
    await qa(`update member set role=$1 where id=$2`,[member.role,member.id])
    await cli("ceiling","noovoleum",JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling,r=>r.resource)).map(([key,rows])=>[key,rows!.map(r=>r.action)]))))
  }
})

test("launcher reads editable registry URLs and only returns apps the session can access", async () => {
  const host = new URL(ORIGIN).host
  const path = "/v1/me/apps"
  const staff = await signIn(host, "staff@agrinas.test")
  const owner = await signIn(host, "owner@agrinas.test")
  const read = async (jar: Jar) => {
    const r = await req(host, path, { jar })
    expect(r.status).toBe(200)
    expect(r.headers.get("cache-control")).toBe("no-store")
    return r.json()
  }
  expect(await read(staff)).toEqual([])
  expect((await req(host, path)).status).toBe(401)
  const admin = await signIn(host, "admin@noov.test")
  const update = (jar: Jar, app: string, launch_url: unknown, origin = ORIGIN) => req(host, `/v1/engine/apps/${app}`, {
    jar, method: "PATCH", headers: { ...json(0), origin }, body: JSON.stringify({ launch_url }),
  })
  const platform = await ORG("noovoleum")
  const [saved] = await q(`select m.id, m.role from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 and u.email='owner@noov.test'`, [platform])
  const operator = await signIn(host, "owner@noov.test")
  const href = "https://launch-nexus.test/workspace"
  try {
    await qa(`update member set role='platform_owner' where id=$1`, [saved.id])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["manage"] }))
    expect((await update(admin, "nexus", href)).status).toBe(403)
    expect((await update(owner, "nexus", href)).status).toBe(403)
    expect((await update(operator, "nexus", href, "https://other.test")).status).toBe(403)
    for (const value of ["http://launch.test", "javascript:alert(1)", "https://user@launch.test", "https:launch.test", 12]) {
      expect((await update(operator, "nexus", value)).status).toBe(400)
    }
    expect((await update(operator, "nexus", href)).status).toBe(200)
    expect((await update(operator, "warden", "https://launch-warden.test")).status).toBe(200)
    expect(await read(staff)).toEqual([{ id: "nexus", title: "nexus", href }])
    expect(await read(owner)).toHaveLength(2)
    const catalog = async (jar: Jar) => {
      const r = await req(host, "/v1/apps", { jar })
      expect(r.status).toBe(200)
      return (await r.json()).find((app: { app: string }) => app.app === "nexus")
    }
    expect((await catalog(operator)).launchUrl).toBe(href)
    expect((await catalog(owner)).launchUrl).toBeUndefined()
    const changed = "https://launch-nexus.test/new"
    expect((await update(operator, "nexus", changed)).status).toBe(200)
    expect(await read(staff)).toEqual([{ id: "nexus", title: "nexus", href: changed }])
    await qa(`update "oauthClient" set disabled=true where "clientId"=$1`, [nexus.id])
    expect(await read(staff)).toEqual([])
    await qa(`update "oauthClient" set disabled=false where "clientId"=$1`, [nexus.id])
    expect((await update(operator, "nexus", null)).status).toBe(200)
    expect(await read(staff)).toEqual([])
  } finally {
    await qa(`update "oauthClient" set disabled=false where "clientId"=$1`, [nexus.id])
    await qa(`update acl_app set launch_url=null where app in ('nexus','warden')`)
    await qa(`update member set role=$2 where id=$1`, [saved.id, saved.role])
    await cli("ceiling", "noovoleum", "{}")
  }
})

test("federation verified-email-only collision leaves actual user/account rows unchanged", async () => {
  const uid = ids["owner@agrinas.test"]!
  const original = (await q(`select "emailVerified" from "user" where id=$1`, [uid]))[0].emailVerified
  try {
    await qa(`update "user" set "emailVerified"=true where id=$1`, [uid])
    const before = { users: await q(`select * from "user" order by id`), accounts: await q(`select * from account order by id`) }
    // New process avoids the deliberately ended one-connection attribution pool in P3.
    const p = Bun.spawn([process.execPath, "-e", `
      const {auth}=await import("./server/auth.ts");
      const {pool}=await import("./server/db.ts");
      const {handleOAuthUserInfo}=await import("better-auth/oauth2");
      try {
        const result=await handleOAuthUserInfo({context:await auth.$context}, {
          userInfo:{id:"unlinked-upstream-sub",email:"owner@agrinas.test",emailVerified:true,name:"Unlinked provider"},
          account:{providerId:"authentik",accountId:"unlinked-upstream-sub"}
        });
        if(result.error!=="account not linked"||result.data!==null)throw new Error("email-only merge accepted");
      } finally {await pool.end()}
    `], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", ALLOW_DB_OWNER: "0" }, stdout: "pipe", stderr: "pipe" })
    const [code, out, error] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
    expect({ code, out, error: code === 0 ? "" : error }).toEqual({ code: 0, out: "", error: "" })
    expect(await q(`select * from "user" order by id`)).toEqual(before.users)
    expect(await q(`select * from account order by id`)).toEqual(before.accounts)
  } finally { await qa(`update "user" set "emailVerified"=$2 where id=$1`, [uid, original]) }
})

// ---- P1 ------------------------------------------------------------------------------------------------------------
describe("P1 own JWKS + custom signer + not_before (§4.2)", () => {
  test("ES256 tokens verify against our JWKS; a published future key is never used before not_before", async () => {
    const kidNow = (await q(`select kid from signing_key order by created_at`))[0].kid
    const future = await cli("key", "rotate", "86400") // published now, eligible tomorrow
    const set = await (await fetch(`${BASE}/api/auth/jwks`)).json()
    expect(set.keys.map((k: any) => k.kid)).toContain(future)
    expect(set.keys.every((k: any) => ["ES256", "RS256"].includes(k.alg) && !("d" in k))).toBe(true) // P1-A: JWKS is the union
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
      const r = await req(A_HOST, "/api/auth/oauth2/consent", { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}`, "x-noov-consent-user": ids["staff@agrinas.test"]! },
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
    // The attribution check needs actual current capability, not the legacy global admin flag.
    const platform=await ORG("noovoleum")
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt")values('p3-platform',$1,$2,'platform_admin',now())`,[platform,ids["admin@noov.test"]])
    await cli("ceiling","noovoleum",JSON.stringify({"*":["*"]}))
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
    await qa(`delete from member where id='p3-platform'`)
    await cli("ceiling","noovoleum","{}")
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
  test("a ban blocks refresh, pending codes, and console use", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const t = await login(jar, nexus)
    const {verifier,challenge} = pkce()
    const code = (await authorize(A_HOST,jar,nexus,challenge)).searchParams.get("code")!
    const id = ids["staff@agrinas.test"]!
    const admin = await signIn(A_HOST, "admin@noov.test")
    const native = await req(A_HOST, "/api/auth/admin/ban-user", { method: "POST", jar: admin, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ userId: id }) })
    expect(native.status).toBe(404)
    try {
      await qa(`update "user" set banned=true where id=$1`,[id])
      expect((await token(nexus, { grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD })).body.error).toBe("invalid_grant")
      expect((await token(nexus,{grant_type:"authorization_code",code,redirect_uri:nexus.redirect,code_verifier:verifier,resource:AUD})).body.error).toBe("invalid_grant")
      expect((await req(A_HOST,"/v1/me",{jar})).status).toBe(401)
    } finally { await qa(`update "user" set banned=false where id=$1`,[id]) }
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
    // System capabilities are migration-owned, never registered by an application client.
    expect((await q(`select client_id from acl_app where app='auth'`))[0].client_id).toBeNull()
    expect((await q(`select count(*)::int n from acl_permission where app='auth' and resource='auth:org' and action='read'`))[0].n).toBe(1)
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
    const host = new URL(ORIGIN).host
    const jar = await signIn(host, "regional@agrinas.test")
    const dashboard = async () => {
      const r = await req(host, "/v1/me/apps/overview", {jar})
      expect(r.status).toBe(200)
      const apps = (await r.json()) as {id: string; organizations: {id: string}[]}[]
      const matching = apps.filter((app) => app.id === "nexus")
      expect(matching).toHaveLength(1)
      return matching[0]!.organizations.map((org) => org.id)
    }
    expect(await dashboard()).toEqual([agr, na])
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
    expect(await dashboard()).toEqual([agr])
    await qa(`update organization set status = 'active' where id = $1`, [north])
    expect(await dashboard()).toEqual([agr, na])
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

// ---- Engine extensions: real HTTP/PG and the shipping SDK ----------------------------------------------------------
describe("P17 wakeup, replicas and bounded contention", () => {
  test("transactional notifications wake every server; cancellation closes listener; partition leases expire; reads and writes remain bounded", async () => {
    const {NoovAuth}=await import("../clients/ts/src/index.ts")
    const secondPort=PORT+1000, secondBase=`http://127.0.0.1:${secondPort}`, host=new URL(ORIGIN).host
    const second=Bun.spawn([NODE,"dist/server/server/main.js"],{env:{...env,DATABASE_URL:appUrl(),RUN_MIGRATIONS:"0",PORT:String(secondPort)},stdout:"ignore",stderr:"inherit"})
    try {
      for(let n=0;;n++){if(await fetch(secondBase+"/healthz").then(r=>r.ok).catch(()=>false))break;if(n>120)throw new Error("second replica unavailable");await Bun.sleep(100)}
      const agr=await ORG("agrinas"),userToken=(await login(await signIn(A_HOST,"owner@agrinas.test"),nexus)).access_token
      const jwks=await(await req(host,"/api/auth/jwks")).json()
      const machine=(await token(nexus,{grant_type:"client_credentials",scope:"decisions",resource:`${ORIGIN}/v1/decisions`})).body.access_token
      const current=async(base=BASE)=>(await(await fetch(base+"/v1/engine/changes",{headers:{host,authorization:`Bearer ${machine}`}})).json()).revision as string
      const cursor=await current()
      const wait=(base:string,after:string,signal?:AbortSignal)=>fetch(base+`/v1/engine/changes?after=${after}&wait=8`,{headers:{host,authorization:`Bearer ${machine}`},signal}).then(async r=>({status:r.status,body:await r.json()}))
      const began=performance.now(),a=wait(BASE,cursor),b=wait(secondBase,cursor)
      await Bun.sleep(250)
      let settled=false;void a.then(()=>{settled=true});await Bun.sleep(100);expect(settled).toBe(false)
      await qa(`update organization set status='suspended' where id=$1`,[agr])
      const results=await Promise.all([a,b]);expect(results.every(r=>r.status===200&&BigInt(r.body.revision)>BigInt(cursor))).toBe(true)
      expect(performance.now()-began).toBeLessThan(3000)
      await qa(`update organization set status='active' where id=$1`,[agr])
      // Native mutations notify only after commit. A rollback must not emit a wakeup.
      const next=await current(),cancel=new AbortController(),pending=wait(BASE,next,cancel.signal)
      let rolledWake=false;void pending.then(()=>{rolledWake=true}).catch(()=>{})
      const rollback=await db.connect()
      try { await rollback.query("begin");await rollback.query("select set_config('noov.actor','test:rollback-wake',true)");await rollback.query(`update organization set name=name where id=$1`,[agr]);await rollback.query("rollback") }finally{rollback.release()}
      await Bun.sleep(200);expect(rolledWake).toBe(false)
      await Bun.sleep(250);cancel.abort();await expect(pending).rejects.toThrow()
      for(let n=0;;n++){const count=(await q(`select count(*)::int n from pg_stat_activity where application_name='noov-authorization-wakeup'`))[0].n;if(count===0)break;if(n>30)throw new Error("cancelled long-poll leaked listener");await Bun.sleep(100)}
      // D-02: one listener per process, no long-lived pooled transaction, per-client saturation polls immediately.
      const controls=Array.from({length:4},()=>new AbortController())
      const held=controls.map(c=>wait(BASE,next,c.signal).catch(()=>null))
      await Bun.sleep(200)
      expect((await q(`select count(*)::int n from pg_stat_activity where application_name='noov-authorization-wakeup'`))[0].n).toBe(1)
      const excessStart=performance.now();expect((await wait(BASE,next)).status).toBe(200);expect(performance.now()-excessStart).toBeLessThan(2000)
      for(const c of controls)c.abort();await Promise.all(held)
      // E02: terminate only listeners connected to this disposable proof DB, then reconnect and wake.
      const beforeDisconnect=await current(),disconnected=wait(BASE,beforeDisconnect)
      let listenerPid=0
      for(let n=0;;n++){const rows=await q(`select pid from pg_stat_activity where application_name='noov-authorization-wakeup' and datname=current_database()`);if(rows.length){listenerPid=rows[0].pid;break}if(n>30)throw new Error("listener not ready before disconnect");await Bun.sleep(100)}
      expect((await q(`select pg_terminate_backend($1) stopped`,[listenerPid]))[0].stopped).toBe(true)
      expect((await disconnected).status).toBe(200)
      const reconnectCursor=await current(),reconnected=wait(BASE,reconnectCursor),reconnectStart=performance.now()
      for(let n=0;;n++){if((await q(`select 1 from pg_stat_activity where application_name='noov-authorization-wakeup' and datname=current_database() and pid<>$1`,[listenerPid])).length)break;if(n>30)throw new Error("listener replacement missing");await Bun.sleep(100)}
      await qa(`update organization set name=name where id=$1`,[agr])
      expect(BigInt((await reconnected).body.revision)).toBeGreaterThan(BigInt(reconnectCursor));expect(performance.now()-reconnectStart).toBeLessThan(3000)
      let partition=false
      const wire=(base:string):typeof fetch=>async(input,init)=>{if(partition)throw new Error("partition");const u=new URL(String(input));return fetch(base+u.pathname+u.search,{...init,headers:{...Object.fromEntries(new Headers(init?.headers)),host}})}
      const sdk=(base:string)=>NoovAuth.fromEnv({NOOV_AUTH_ISSUER:ISSUER,NOOV_AUTH_APP:"nexus",NOOV_AUTH_CLIENT_ID:nexus.id,NOOV_AUTH_CLIENT_SECRET:nexus.secret},{fetch:wire(base),jwks})
      const x=sdk(BASE),y=sdk(secondBase)
      // E01: both replicas booted before this new action; no role edit, restart or relogin.
      const original=await(await req(host,"/v1/apps/nexus",{headers:{authorization:`Bearer ${(await token(nexus,{grant_type:"client_credentials",scope:"apps:register",resource:`${ORIGIN}/v1/apps`})).body.access_token}`}})).json()
      const registration=(await token(nexus,{grant_type:"client_credentials",scope:"apps:register",resource:`${ORIGIN}/v1/apps`})).body.access_token
      const putManifest=async(body:any)=>{const existing=await req(host,"/v1/apps/nexus",{headers:{authorization:`Bearer ${registration}`}});const r=await req(host,"/v1/apps/nexus",{method:"PUT",headers:{...json(0),authorization:`Bearer ${registration}`,"if-match":existing.headers.get("etag")!},body:JSON.stringify(body)});expect(r.status).toBe(200)}
      await qa(`insert into acl_org_ceiling values($1,'nexus:box','delta_new') on conflict do nothing`,[agr])
      try {
        const added={...original,manifest_version:original.manifest_version+1,permissions:{...original.permissions,box:{...original.permissions.box,actions:[...original.permissions.box.actions,"delta_new"]}}}
        await putManifest(added)
        for(const base of [BASE,secondBase]) {
          const r=await fetch(base+"/v1/engine/authorization",{method:"POST",headers:{...json(0),host,authorization:`Bearer ${machine}`},body:JSON.stringify({token:userToken,org:agr})});expect(r.status).toBe(200);expect((await r.json()).permissions).toContain("nexus:box:delta_new")
        }
        for(const local of [x,y]){await local.syncAuthorizationChanges();expect(await local.authorize(userToken,AUD,agr,"nexus:box:delta_new")).toBe(true)}
      } finally {
        const present=await(await req(host,"/v1/apps/nexus",{headers:{authorization:`Bearer ${registration}`}})).json()
        if(present.permissions.box.actions.includes("delta_new"))await putManifest({...original,manifest_version:present.manifest_version+1,confirm_removals:["nexus:box:delta_new"]})
        await qa(`delete from acl_org_ceiling where org_id=$1 and resource='nexus:box' and action='delta_new'`,[agr])
      }
      for(const base of [BASE,secondBase]){const r=await fetch(base+"/v1/engine/authorization",{method:"POST",headers:{...json(0),host,authorization:`Bearer ${machine}`},body:JSON.stringify({token:userToken,org:agr})});expect((await r.json()).permissions).not.toContain("nexus:box:delta_new")}
      for(const local of [x,y]){await local.syncAuthorizationChanges();expect(await local.authorize(userToken,AUD,agr,"nexus:box:delta_new")).toBe(false)}
      // Shipping watcher cancels its held HTTP request rather than merely stopping the next timer.
      const stop=x.watchAuthorizationChanges(e=>{throw e})
      await Bun.sleep(250);stop()
      for(let n=0;;n++){if((await q(`select count(*)::int n from pg_stat_activity where application_name='noov-authorization-wakeup'`))[0].n===0)break;if(n>30)throw new Error("SDK watcher leaked listener");await Bun.sleep(100)}
      await Promise.all([x.syncAuthorizationChanges(),y.syncAuthorizationChanges()])
      expect(await x.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true);expect(await y.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true)
      await qa(`update organization set status='suspended' where id=$1`,[agr]);await Promise.all([x.syncAuthorizationChanges(),y.syncAuthorizationChanges()])
      expect(await x.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(false);expect(await y.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(false)
      await qa(`update organization set status='active' where id=$1`,[agr]);await Promise.all([x.syncAuthorizationChanges(),y.syncAuthorizationChanges()])
      expect(await x.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true)
      const restart=sdk(secondBase);await restart.syncAuthorizationChanges();expect(await restart.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true)
      partition=true;await Bun.sleep(30100)
      await expect(x.authorize(userToken,AUD,agr,"nexus:box:read")).rejects.toThrow("partition")
      await expect(restart.authorize(userToken,AUD,agr,"nexus:box:read")).rejects.toThrow("partition")
      partition=false
      // V-H: app-specific commits never leak into a different application's feed.
      const otherMachine=(await token(warden,{grant_type:"client_credentials",scope:"decisions",resource:`${ORIGIN}/v1/decisions`})).body.access_token
      const otherBefore=await(await req(host,"/v1/engine/changes",{headers:{authorization:`Bearer ${otherMachine}`}})).json()
      await qa(`update acl_app set registry_hash=registry_hash where app='nexus'`)
      const captured=await(await req(host,"/v1/engine/changes?after="+await current(),{headers:{authorization:`Bearer ${machine}`}})).json()
      const otherAfter=await(await req(host,"/v1/engine/changes?after="+otherBefore.revision,{headers:{authorization:`Bearer ${otherMachine}`}})).json()
      expect(otherAfter.revision).toBe(otherBefore.revision);expect(otherAfter.events).toEqual([])
      const victim=NoovAuth.fromEnv({NOOV_AUTH_ISSUER:ISSUER,NOOV_AUTH_APP:"warden",NOOV_AUTH_CLIENT_ID:warden.id,NOOV_AUTH_CLIENT_SECRET:warden.secret},{jwks,fetch:async(input,init)=>{
        const u=new URL(String(input));if(u.pathname==="/v1/engine/changes")return Response.json({...otherAfter,notification:captured.notification});return wire(BASE)(input,init)
      }})
      await expect(victim.syncAuthorizationChanges()).rejects.toThrow("change_signature")
      const reset=await(await req(host,"/v1/engine/changes?after=9223372036854775807",{headers:{authorization:`Bearer ${machine}`}})).json();expect(reset.reset).toBe(true)
      // V-G: an already-open repeatable-read may retain old authority; a post-commit snapshot denies.
      const snapshot=await db.connect(),{orgAccess,loadCatalog}=await import("../server/acl.ts")
      try {
        await snapshot.query("begin isolation level repeatable read read only")
        // This direct evaluator runs in the test process, not either bootstrapped HTTP server.
        // Initialize its builtin role statements from this snapshot, exactly as server boot does.
        await loadCatalog(snapshot)
        const old=await orgAccess(ids["owner@agrinas.test"]!,[AUD],snapshot)
        expect(old.some(e=>e.id===agr&&e.permissions.includes("nexus:box:read"))).toBe(true)
        await qa(`update organization set status='suspended' where id=$1`,[agr])
        expect((await orgAccess(ids["owner@agrinas.test"]!,[AUD],snapshot)).some(e=>e.id===agr)).toBe(true)
        await snapshot.query("commit")
        await x.syncAuthorizationChanges();expect(await x.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(false)
      }finally{await snapshot.query("rollback");snapshot.release();await qa(`update organization set status='active' where id=$1`,[agr])}
      // A bounded local-only workload: 2 mutation workers + 4 concurrent repeatable-read decision workers.
      const end=performance.now()+5000,reads:number[]=[],writes:number[]=[]
      await Promise.all(Array.from({length:6},(_,worker)=>(async()=>{while(performance.now()<end){const start=performance.now();if(worker<2){await qa(`update organization set name=name where id=$1`,[agr]);writes.push(performance.now()-start)}else{const r=await req(host,"/v1/decisions",{method:"POST",headers:{...json(0),authorization:`Bearer ${machine}`},body:JSON.stringify({token:userToken,org:agr,permission:"nexus:box:read"})});expect(r.status).toBe(200);reads.push(performance.now()-start)}}})()))
      const stats=(xs:number[])=>{xs.sort((a,b)=>a-b);return {count:xs.length,per_second:xs.length/5,p50_ms:xs[Math.floor(xs.length*.5)],p95_ms:xs[Math.floor(xs.length*.95)],max_ms:xs.at(-1)}}
      console.log("ENGINE_CONTENTION",JSON.stringify({duration_seconds:5,workers:6,reads:stats(reads),writes:stats(writes)}));expect(reads.length).toBeGreaterThan(0);expect(writes.length).toBeGreaterThan(0)
    } finally {await qa(`update organization set status='active' where slug='agrinas'`);second.kill();await second.exited}
  },120000)
})

describe("P18 architecture review capability convergence",()=>{
 test("V-A: global admin is not authority; actual owner/auditor capabilities converge across console and provider hooks",async()=>{
  const host=new URL(ORIGIN).host,platform=await ORG("noovoleum"),agr=await ORG("agrinas"),uid=ids["admin@noov.test"]
  const original=(await q(`select * from member where "organizationId"=$1 and "userId"=$2`,[platform,uid]))[0]
  const oldCeiling=await q(`select resource,action from acl_org_ceiling where org_id=$1`,[platform])
  const oldRole=(await q(`select role from "user" where id=$1`,[uid]))[0].role
  const jar=await signIn(host,"admin@noov.test")
  const ceilingWrite=()=>req(host,`/v1/orgs/${agr}/ceiling`,{method:"PUT",jar,headers:{...json(0),origin:ORIGIN},body:JSON.stringify({permissions:{"nexus:box":["read","command"],"warden:run":["read"]}})})
  const audit=()=>req(host,"/v1/audit",{jar})
  const clients=()=>req(host,"/api/auth/oauth2/get-clients",{jar})
  const orgCreate=()=>req(host,"/api/auth/organization/create",{method:"POST",jar,headers:{...json(0),origin:ORIGIN},body:JSON.stringify({name:"Review org",slug:"review-capability-org"})})
  try {
   await cli("ceiling","noovoleum",JSON.stringify({"*":["*"]}))
   const profile = async () => {
     const response = await req(host,"/v1/me",{jar,headers:{accept:"application/json"}})
     expect(response.status).toBe(200)
     return response.json()
   }
   await qa(`delete from member where "organizationId"=$1 and "userId"=$2`,[platform,uid])
   expect(await profile()).toMatchObject({ platformOwner: false, appRead: false, appManage: false, settingsRead: false, auditRead: false })
   expect((await ceilingWrite()).status).toBe(403);expect((await audit()).status).toBe(403)
   expect((await req(host,"/v1/engine/apps",{jar})).status).toBe(403)
   expect((await clients()).status).toBe(401);expect((await orgCreate()).status).toBe(403)
   // Use the pinned provider's registered methods; a wrong-method 404 does not cover the route.
   expect((await req(host,`/api/auth/admin/get-user?id=${encodeURIComponent(uid!)}`,{jar})).status).toBe(404)
   expect((await req(host,"/api/auth/admin/list-users",{jar})).status).toBe(404)
   expect((await req(host,"/api/auth/admin/list-user-sessions",{
    method:"POST",jar,headers:{...json(0),origin:ORIGIN},body:JSON.stringify({userId:uid}),
   })).status).toBe(404)
   await qa(`insert into member(id,"organizationId","userId",role,"createdAt")values($1,$2,$3,'platform_owner',now())`,[original.id,platform,uid])
   await qa(`update "user" set role='user' where id=$1`,[uid])
   // Global user role is irrelevant: true platform owner retains the right capabilities.
   expect(await profile()).toMatchObject({ platformOwner: true, appRead: true, appManage: true, settingsRead: true, auditRead: true })
   expect((await ceilingWrite()).status).toBe(200);expect((await audit()).status).toBe(200);expect((await clients()).status).toBe(200)
   expect((await orgCreate()).status).toBe(200)
   await qa(`update member set role='platform_auditor' where id=$1`,[original.id])
   expect(await profile()).toMatchObject({ platformOwner: false, appRead: true, appManage: false, settingsRead: true, auditRead: true })
   expect((await audit()).status).toBe(200);expect((await ceilingWrite()).status).toBe(403)
   expect((await clients()).status).toBe(200);expect((await orgCreate()).status).toBe(403)
   expect((await req(host,"/v1/engine/apps",{jar})).status).toBe(200)
   await cli("ceiling","noovoleum",JSON.stringify({"auth:audit":["read"]}))
   expect((await audit()).status).toBe(200);expect((await clients()).status).toBe(401)
   await qa(`update member set role='platform_owner' where id=$1`,[original.id])
   expect(await profile()).toMatchObject({ platformOwner: true, appRead: false, appManage: false, settingsRead: false, auditRead: true })
   await qa(`delete from acl_org_ceiling where org_id=$1`,[platform])
   expect((await audit()).status).toBe(403)
   // F-12: no-consumer system app receives no new rows from native/shared changes.
   const before=(await q(`select count(*)::int n from acl_change where app='auth'`))[0].n
   await qa(`update organization set name=name where id=$1`,[agr])
   expect((await q(`select count(*)::int n from acl_change where app='auth'`))[0].n).toBe(before)
  }finally{
   await qa(`update "user" set role=$2 where id=$1`,[uid,oldRole])
   await qa(`update member set role=$2 where id=$1`,[original.id,original.role])
   await qa(`delete from organization where slug='review-capability-org'`)
   const permissions:Record<string,string[]>={};for(const x of oldCeiling)(permissions[x.resource]??=[]).push(x.action)
   await cli("ceiling","noovoleum",JSON.stringify(permissions))
  }
 })
})

describe("P16 engine vertical slices", () => {
  test("operator lifecycle/rotation, scoped linked policy, native-write invalidation and stale-JWT cache refusal", async () => {
    const { NoovAuth } = await import("../clients/ts/src/index.ts")
    const host = new URL(ORIGIN).host
    const admin = await signIn(host,"admin@noov.test"), owner = await signIn(host,"owner@agrinas.test")
    const platform = await ORG("noovoleum"), agr = await ORG("agrinas")
    // Explicit current platform capability, not the legacy global admin flag.
    await cli("ceiling","noovoleum",JSON.stringify({"*": ["*"]}))
    await qa(`insert into acl_app(app,audience) values('auth','https://auth-engine.test') on conflict do nothing`)
    await qa(`insert into acl_permission(app,resource,action) values('auth','auth:app','manage') on conflict do nothing`)
    const wire: typeof fetch = (input,init) => { const u=new URL(String(input)); return req(u.host,u.pathname+u.search,init) }
    const jwks = await (await req(host,"/api/auth/jwks")).json()
    const sdk = NoovAuth.fromEnv({ NOOV_AUTH_ISSUER:ISSUER,NOOV_AUTH_APP:"nexus",NOOV_AUTH_CLIENT_ID:nexus.id,NOOV_AUTH_CLIENT_SECRET:nexus.secret },{fetch:wire,jwks})
    const headers = (jar: Jar) => ({cookie:cookie(jar)})
    const call = (jar: Jar,path:string,method="GET",body?:unknown,extra:Record<string,string>={}) => req(host,"/v1/engine"+path,{method,jar,headers:{...json(0),origin:ORIGIN,...extra},...(body!==undefined?{body:JSON.stringify(body)}:{})})
    expect((await call(owner,"/apps")).status).toBe(403)
    // V-B/F-02: no duplicate-audience 503, no issuer-origin bindings (including userinfo).
    for (const audience of [ORIGIN,ISSUER,ISSUER+"/oauth2/userinfo",ORIGIN+"/other"]) {
      expect((await call(admin,"/apps/badaudience","POST",{audience})).status).toBe(400)
      await expect(cli("app","create","badaudience","--audience",audience)).rejects.toThrow("invalid_audience")
    }
    expect((await call(admin,"/apps/duplicated","POST",{audience:AUD})).status).toBe(409)
    await expect(cli("app","create","duplicatecli","--audience",AUD)).rejects.toThrow("conflict")
    await expect(cli("app","create","badhttp","--audience","http://untrusted.test")).rejects.toThrow("invalid_url")
    // Failed creations leave neither a client nor an app binding.
    expect((await q(`select count(*)::int n from "oauthClient" where name in ('duplicated','duplicatecli','badaudience','badhttp')`))[0].n).toBe(0)
    expect((await call(admin,"/apps/engineapp","POST",{audience:"https://engine-app.test",redirects:["http://evil.test/cb"]})).status).toBe(400)
    const app = await sdk.administer(headers(admin),"/apps/engineapp","POST",{audience:"https://engine-app.test",redirects:["https://engine-app.test/cb"]})
    expect(app.app).toBe("engineapp")
    // Redirect lifecycle is atomic across login grants, response type and logout allow-list.
    const clientShape = async () => (await q(`select "redirectUris", "grantTypes", "responseTypes", "postLogoutRedirectUris" from "oauthClient" where "clientId"=$1`, [app.client_id]))[0]
    const listValue = (v: any) => typeof v === "string" ? JSON.parse(v) : v
    for (const redirects of [[], ["https://new-engine.test/cb"], ["https://engine-app.test/cb"]]) {
      await sdk.updateApp(headers(admin),"engineapp",{redirects})
      const shape = await clientShape()
      expect(listValue(shape.redirectUris)).toEqual(redirects)
      expect(listValue(shape.grantTypes)).toEqual(["client_credentials",...(redirects.length?["authorization_code","refresh_token"]:[])])
      expect(listValue(shape.responseTypes)).toEqual(redirects.length?["code"]:[])
      expect(listValue(shape.postLogoutRedirectUris)).toEqual(redirects.map(u=>new URL("/apps/",u).toString()))
    }
    const originalShape = await clientShape()
    expect((await call(admin,"/apps/engineapp","PATCH",{redirects:["http://bad.test/cb"]})).status).toBe(400)
    expect(await clientShape()).toEqual(originalShape)
    // V-D: reject unsafe sources at registration/PATCH time, not only when pulled.
    for(const registry_url of ["http://registry.test/.well-known/permissions.json",REG_SOURCE+"?q=1",REG_SOURCE+"#frag",REG_SOURCE.replace("registry.test", "user@registry.test"),REG_SOURCE.replace("permissions.json","other.json"),"https://unpinned.test/.well-known/permissions.json"])
      expect((await call(admin,"/apps/engineapp","PATCH",{registry_url})).status).toBe(400)
    await sdk.administer(headers(admin),"/apps/engineapp","PATCH",{registry_url:REG_SOURCE})
    const manifest={manifest_version:1,display_name:"Engine",permissions:{box:{actions:["read","write"]}}}
    await registryMode("ok",manifest)
    let pulled=await call(admin,"/apps/engineapp/pull","POST",{}, {"if-none-match":"*"})
    expect(pulled.status).toBe(200)
    let tag=(await pulled.json()).etag
    await registryMode("ok",{...manifest,manifest_version:2,permissions:{box:{actions:["read"]}}})
    expect((await call(admin,"/apps/engineapp/pull","POST",{}, {"if-match":tag})).status).toBe(409)
    pulled=await call(admin,"/apps/engineapp/pull","POST",{confirm_removals:["engineapp:box:write"]},{"if-match":tag})
    expect(pulled.status).toBe(200);tag=(await pulled.json()).etag
    await registryMode("ok",{...manifest,manifest_version:3})
    expect((await call(admin,"/apps/engineapp/pull","POST",{}, {"if-match":tag})).status).toBe(409)
    pulled=await call(admin,"/apps/engineapp/pull","POST",{confirm_restores:["engineapp:box:write"]},{"if-match":tag})
    expect(pulled.status).toBe(200);tag=(await pulled.json()).etag
    await registryMode("ok",manifest)
    expect((await call(admin,"/apps/engineapp/pull","POST",{}, {"if-match":tag})).status).toBe(409)
    for(const mode of ["redirect","oversize","timeout"]) {
      await registryMode(mode,manifest)
      expect((await call(admin,"/apps/engineapp/pull","POST",{}, {"if-match":tag})).status).toBe(mode==="timeout"?503:400)
      expect((await q(`select manifest->>'manifest_version' v from acl_app where app='engineapp'`))[0].v).toBe("3")
    }
    await registryMode("ok",manifest)
    // V-E: template references participate in manifest removal confirmation, even without a member attachment.
    await qa(`insert into acl_template(org_id,id,name,permissions,version)values($1,'review-removal','Review',$2,1)`,[agr,JSON.stringify(["engineapp:box:write"])])
    await registryMode("ok",{...manifest,manifest_version:4,permissions:{box:{actions:["read"]}}})
    const referenced=await call(admin,"/apps/engineapp/pull","POST",{}, {"if-match":tag})
    expect(referenced.status).toBe(409);expect((await referenced.json()).code).toBe("removal_unconfirmed")
    await qa(`delete from acl_template where org_id=$1 and id='review-removal'`,[agr])
    const creds={id:app.client_id,secret:app.client_secret}
    const m2m = () => token(creds,{grant_type:"client_credentials",scope:"apps:register",resource:`${ORIGIN}/v1/apps`})
    expect((await m2m()).status).toBe(200)
    const rotated = await sdk.administer(headers(admin),"/apps/engineapp/rotate-secret","POST",{})
    expect((await m2m()).status).toBe(200)
    expect((await call(admin,"/apps/engineapp/rotate-secret","POST",{})).status).toBe(409)
    await sdk.administer(headers(admin),"/apps/engineapp/revoke-old","POST",{})
    expect((await m2m()).status).toBe(401)
    creds.secret=rotated.client_secret
    expect((await m2m()).status).toBe(200)
    expect((await call(admin,"/apps/engineapp","PATCH",{audience:"https://changed.test"})).status).toBe(400)
    expect((await call(admin,"/apps/engineapp","PATCH",{registry_url:"https://169.254.169.254/.well-known/permissions.json"})).status).toBe(400)
    await sdk.administer(headers(admin),"/apps/engineapp","PATCH",{disabled:true})
    expect((await m2m()).status).toBe(401)
    await sdk.administer(headers(admin),"/apps/engineapp","PATCH",{disabled:false})
    // A template is a linked org-scoped additive role, still catalog ∩ all ceilings.
    const member=(await q(`select id from member where "organizationId"=$1 and "userId"=$2`,[agr,ids["nobody@agrinas.test"]]))[0].id
    const path=`/orgs/${agr}/templates/engine_reader`
    expect((await call(owner,path,"PUT",{name:"Reader",permissions:["auth:app:manage"],version:1})).status).toBe(400)
    expect((await call(owner,path,"PUT",{name:"Reader",permissions:["nexus:unknown:write"],version:1})).status).toBe(403)
    await sdk.administer(headers(owner),path,"PUT",{name:"Reader",permissions:["nexus:box:read"],version:1})
    await sdk.administer(headers(owner),path+`/members/${member}`,"PUT",{})
    expect((await call(owner,`/orgs/${platform}/templates`)).status).toBe(403)
    const userToken=(await login(await signIn(A_HOST,"nobody@agrinas.test"),nexus)).access_token
    await sdk.syncAuthorizationChanges()
    expect(await sdk.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true)
    // Delete through explicit attachment route. Signed feed invalidates both cached additions and removals.
    await sdk.administer(headers(owner),path+`/members/${member}`,"DELETE")
    await sdk.syncAuthorizationChanges()
    expect(await sdk.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(false)
    await sdk.administer(headers(owner),path+`/members/${member}`,"PUT",{})
    await sdk.syncAuthorizationChanges()
    expect(await sdk.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true)
    // Go shipping SDK crosses the same real HTTP boundary (credentials are in a mode-0600 transient fixture only).
    const fixture=`${PROOF_TMP}/noov-engine-live-${PORT}.json`
    await Bun.write(fixture,JSON.stringify({Issuer:ISSUER,App:"nexus",ClientID:nexus.id,Secret:nexus.secret,Token:userToken,Audience:AUD,Org:agr,Base:BASE,Cookie:cookie(owner),PolicyPath:path,Member:member,JWKS:jwks}))
    const { chmod,unlink }=await import("node:fs/promises")
    await chmod(fixture,0o600)
    try {
      const g=Bun.spawn(["go","test","-count=1","-v","-run","^TestEngineLive$","."],{cwd:"clients/go",env:{...process.env,NOOV_ENGINE_LIVE:fixture},stdout:"pipe",stderr:"pipe"})
      const [out,error,rc]=await Promise.all([new Response(g.stdout).text(),new Response(g.stderr).text(),g.exited])
      console.log(out)
      if(rc!==0) throw new Error(`Go live SDK failed (${rc}): ${error}`)
    } finally { await unlink(fixture) }
    // Native Better Auth role mutation is in the trigger-backed feed, not just wrapper writes.
    const before=(await q(`select revision::text revision from acl_revision where one`))[0].revision
    const response=await req(A_HOST,"/api/auth/organization/update-member-role",{method:"POST",jar:owner,headers:{...json(0),origin:`http://${A_HOST}`},body:JSON.stringify({organizationId:agr,memberId:member,role:"member"})})
    expect(response.status).toBe(200)
    expect(BigInt((await q(`select revision::text revision from acl_revision where one`))[0].revision)>BigInt(before)).toBe(true)
    await qa(`update organization set status='suspended' where id=$1`,[agr])
    try { await sdk.syncAuthorizationChanges(); expect(await sdk.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(false) }
    finally { await qa(`update organization set status='active' where id=$1`,[agr]) }
    // User/client/session changes cannot be resurrected by replaying a still-signed JWT.
    await qa(`update "user" set banned=true where id=$1`,[ids["nobody@agrinas.test"]])
    await sdk.syncAuthorizationChanges()
    await expect(sdk.authorize(userToken,AUD,agr,"nexus:box:read")).rejects.toThrow()
    await qa(`update "user" set banned=false where id=$1`,[ids["nobody@agrinas.test"]])
    await sdk.syncAuthorizationChanges()
    expect(await sdk.authorize(userToken,AUD,agr,"nexus:box:read")).toBe(true)
    await sdk.administer(headers(admin),"/apps/nexus","PATCH",{disabled:true})
    await expect(sdk.syncAuthorizationChanges()).rejects.toThrow()
    // Existing cache has a finite lease even when the disabled client cannot poll; strict mode refuses immediately.
    await expect(sdk.decide(userToken,agr,"nexus:box:read")).rejects.toThrow()
    await sdk.administer(headers(admin),"/apps/nexus","PATCH",{disabled:false})
    await sdk.syncAuthorizationChanges()
    // Revision is transactional, not a sequence allocated before commit.
    const current=(await q(`select revision::text revision from acl_revision where one`))[0].revision
    const c=await db.connect()
    try { await c.query("begin"); await c.query("select set_config('noov.actor','test:rollback',true)"); await c.query(`update member set role='member' where id=$1`,[member]); await c.query("rollback") } finally { c.release() }
    expect((await q(`select revision::text revision from acl_revision where one`))[0].revision).toBe(current)
    // Session deletion is also a durable invalidation and rejects the still-signed token.
    const sid=decodeJwt(userToken).sid as string
    const ended=await req(host,`/v1/sessions/${sid}/end`,{method:"POST",headers:{authorization:basic(nexus)}})
    expect(ended.status).toBe(204)
    await sdk.syncAuthorizationChanges()
    await expect(sdk.authorize(userToken,AUD,agr,"nexus:box:read")).rejects.toThrow()
    await sdk.administer(headers(owner),path,"DELETE")
    await sdk.syncAuthorizationChanges()
    await expect(sdk.authorize(userToken,AUD,agr,"nexus:box:read")).rejects.toThrow()
    const machine=(await token(nexus,{grant_type:"client_credentials",scope:"decisions",resource:`${ORIGIN}/v1/decisions`})).body.access_token
    const cross=(await login(await signIn(A_HOST,"owner@agrinas.test"),warden)).access_token
    const crossResponse=await req(host,"/v1/engine/authorization",{method:"POST",headers:{...json(0),authorization:`Bearer ${machine}`},body:JSON.stringify({token:cross,org:agr})})
    expect(crossResponse.status).toBe(401)
    expect((await q(`select count(*)::int n from audit_event where tbl in ('acl_template','acl_attachment') and actor=$1`,[`user:${ids["owner@agrinas.test"]}`]))[0].n).toBeGreaterThan(0)
  },60000)
})

describe("P19 console R5: org audit log and registry refetch contract", () => {
  const host = () => new URL(ORIGIN).host
  const post = (jar: Jar, path: string, body: unknown) =>
    req(host(), `/api/auth/organization/${path}`, { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const orgAudit = (jar: Jar, org: string) => req(host(), `/v1/orgs/${org}/audit`, { jar, headers: { accept: "application/json" } })
  const ceilingOf = async (org: string) => {
    const rows = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [org])
    const map: Record<string, string[]> = {}
    for (const r of rows) (map[r.resource] ??= []).push(r.action)
    return JSON.stringify(map)
  }

  test("org audit: tenant admins read only their org; members without management get 403; platform audit readers read any org", async () => {
    const agr = await ORG("agrinas"), platform = await ORG("noovoleum")
    const owner = await signIn(host(), "owner@agrinas.test"), staff = await signIn(host(), "staff@agrinas.test"), admin = await signIn(host(), "admin@noov.test")
    const [adminMember] = await q(`select id, role from member where "organizationId"=$1 and "userId"=$2`, [platform, ids["admin@noov.test"]])
    const savedCeiling = await ceilingOf(platform)
    // Another org's rows exist, so the filter is what keeps them out.
    expect((await q(`select count(*)::int n from acl_audit where detail->>'orgId'=$1`, [platform]))[0].n).toBeGreaterThan(0)
    try {
      const own = await orgAudit(owner, agr)
      expect(own.status).toBe(200)
      const rows = await own.json() as { at: string; detail: { orgId?: string } }[]
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((r) => r.detail.orgId === agr)).toBe(true)
      expect(rows.map((r) => r.at)).toEqual([...rows.map((r) => r.at)].sort().reverse())
      // Owner of one tenant, nothing else: another org, the platform org and an unknown id all fail closed.
      for (const other of [platform, "no-such-org"]) expect((await orgAudit(owner, other)).status).toBe(403)
      // Member with an app role but no org management capability.
      expect((await orgAudit(staff, agr)).status).toBe(403)
      expect((await orgAudit({}, agr)).status).toBe(401)
      // Platform audit reader, not an Agrinas member: any org, still only that org's rows.
      if (adminMember) await qa(`update member set role='platform_owner' where id=$1`, [adminMember.id])
      else await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values('p19-platform',$1,$2,'platform_owner',now())`, [platform, ids["admin@noov.test"]])
      await cli("ceiling", "noovoleum", "{}")
      expect((await orgAudit(admin, agr)).status).toBe(403) // platform role without the audit capability
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read"] }))
      for (const org of [agr, platform]) {
        const r = await orgAudit(admin, org)
        expect(r.status).toBe(200)
        expect((await r.json() as { detail: { orgId?: string } }[]).every((x) => x.detail.orgId === org)).toBe(true)
      }
    } finally {
      if (adminMember) await qa(`update member set role=$2 where id=$1`, [adminMember.id, adminMember.role])
      else await qa(`delete from member where id='p19-platform'`)
      await cli("ceiling", "noovoleum", savedCeiling)
    }
  })

  test("org audit: membership add/remove/role change and invitation create/cancel produce rows without invitation ids", async () => {
    const agr = await ORG("agrinas"), platform = await ORG("noovoleum")
    const owner = await signIn(host(), "owner@agrinas.test")
    const since = (await q(`select now() t`))[0].t
    const email = `r5-member-${randomBytes(4).toString("hex")}@agrinas.test`
    await cli("user", email, "R5 Member")
    await cli("member", "agrinas", email, "member") // native addMember (afterAddMember hook)
    const [target] = await q(`select m.id from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 and u.email=$2`, [agr, email])
    expect((await post(owner, "update-member-role", { organizationId: agr, memberId: target.id, role: "site_manager" })).status).toBe(200)
    expect((await post(owner, "update-member-role", { organizationId: agr, memberId: target.id, role: "member" })).status).toBe(200)
    const invited = await post(owner, "invite-member", { organizationId: agr, email: "r5-invitee@agrinas.test", role: "member" })
    expect(invited.status).toBe(200)
    const invitationId = (await invited.json()).id as string
    expect((await post(owner, "cancel-invitation", { invitationId })).status).toBe(200)
    // System path (operator console) writes the same row kinds.
    const operator = await signIn(host(), "admin@noov.test")
    const [adminMember] = await q(`select id, role from member where "organizationId"=$1 and "userId"=$2`, [platform, ids["admin@noov.test"]])
    const savedCeiling = await ceilingOf(platform)
    try {
      if (adminMember) await qa(`update member set role='platform_owner' where id=$1`, [adminMember.id])
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org": ["read", "manage"] }))
      const engine = (method: string, body?: unknown) => req(host(), `/v1/engine/orgs/${agr}/members/${target.id}`, { jar: operator, method, headers: { ...json(0), origin: ORIGIN }, ...(body !== undefined && { body: JSON.stringify(body) }) })
      expect((await engine("PATCH", { role: "admin" })).status).toBe(200)
      expect((await engine("PATCH", { role: "member" })).status).toBe(200)
    } finally {
      if (adminMember) await qa(`update member set role=$2 where id=$1`, [adminMember.id, adminMember.role])
      await cli("ceiling", "noovoleum", savedCeiling)
    }
    expect((await post(owner, "remove-member", { organizationId: agr, memberIdOrEmail: email })).status).toBe(200)
    // Voluntary departure: Better Auth's /organization/leave skips afterRemoveMember; the after hook records it.
    const leaver = `r5-leaver-${randomBytes(4).toString("hex")}@agrinas.test`
    await cli("user", leaver, "R5 Leaver")
    await cli("member", "agrinas", leaver, "member")
    expect((await post(await signIn(host(), leaver), "leave", { organizationId: agr })).status).toBe(200)
    const response = await orgAudit(owner, agr)
    expect(response.status).toBe(200)
    const rows = (await response.json() as { at: string; actor: string; what: string; detail: Record<string, unknown> }[]).filter((r) => r.at >= new Date(since).toISOString())
    const kinds = rows.map((r) => r.what)
    for (const what of ["member.add", "member.remove", "member.role", "invitation.create", "invitation.cancel"]) expect(kinds).toContain(what)
    const ownerActor = `user:${ids["owner@agrinas.test"]}`
    expect(rows.find((r) => r.what === "member.add" && r.detail.email === email)?.detail).toMatchObject({ orgId: agr, email, role: "member" })
    expect(rows.find((r) => r.what === "member.remove" && r.detail.via !== "leave")).toMatchObject({ actor: ownerActor, detail: { orgId: agr, email } })
    expect(rows.find((r) => r.what === "member.remove" && r.detail.via === "leave")).toMatchObject({ detail: { orgId: agr, email: leaver, role: "member" } })
    expect(rows.filter((r) => r.what === "member.role" && r.actor === ownerActor).map((r) => [r.detail.previousRole, r.detail.role]))
      .toEqual([["site_manager", "member"], ["member", "site_manager"]])
    expect(rows.filter((r) => r.what === "member.role" && r.actor === `user:${ids["admin@noov.test"]}`).map((r) => [r.detail.previousRole, r.detail.role]))
      .toEqual([["admin", "member"], ["member", "admin"]])
    expect(rows.find((r) => r.what === "invitation.create")).toMatchObject({ actor: ownerActor, detail: { orgId: agr, email: "r5-invitee@agrinas.test", role: "member" } })
    expect(JSON.stringify(rows)).not.toContain(invitationId)
  })

  test("registry refetch: the console's if-match * pull, confirm diffs, hash/fetched readback and unsafe_registry code", async () => {
    const admin = await signIn(host(), "admin@noov.test"), platform = await ORG("noovoleum")
    const [adminMember] = await q(`select id, role from member where "organizationId"=$1 and "userId"=$2`, [platform, ids["admin@noov.test"]])
    const savedCeiling = await ceilingOf(platform)
    const call = (path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) =>
      req(host(), `/v1/engine/apps/engineapp${path}`, { jar: admin, method, headers: { ...json(0), origin: ORIGIN, ...extra }, ...(body !== undefined && { body: JSON.stringify(body) }) })
    const detail = async () => (await call("")).json()
    const manifest = (v: number, actions: string[]) => ({ manifest_version: v, display_name: "Engine", permissions: { box: { actions } } })
    try {
      if (adminMember) await qa(`update member set role='platform_owner' where id=$1`, [adminMember.id])
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      const before = await detail()
      expect(before).toMatchObject({ has_manifest: true, registry_url: REG_SOURCE })
      await registryMode("ok", manifest(20, ["read"]))
      let r = await call("/pull", "POST", {}, { "if-match": "*" })
      expect(r.status).toBe(409)
      expect(await r.json()).toMatchObject({ code: "removal_unconfirmed", permissions: ["engineapp:box:write"] })
      r = await call("/pull", "POST", { confirm_removals: ["engineapp:box:write"] }, { "if-match": "*" })
      expect(r.status).toBe(200)
      expect((await r.json()).etag).toEqual(expect.any(String))
      const after = await detail()
      expect(after.registry_hash).toBe(createHash("sha256").update(JSON.stringify(manifest(20, ["read"]))).digest("hex"))
      expect(new Date(after.registry_fetched_at).getTime()).toBeGreaterThan(before.registry_fetched_at ? new Date(before.registry_fetched_at).getTime() - 1 : 0)
      const catalog = await (await req(host(), "/v1/apps", { jar: admin })).json() as { app: string; permissions: string[] }[]
      expect(catalog.find((a) => a.app === "engineapp")?.permissions).toEqual(["engineapp:box:read"])
      await registryMode("ok", manifest(21, ["read", "write"]))
      r = await call("/pull", "POST", {}, { "if-match": "*" })
      expect(await r.json()).toMatchObject({ code: "restore_unconfirmed", permissions: ["engineapp:box:write"] })
      expect((await call("/pull", "POST", { confirm_restores: ["engineapp:box:write"] }, { "if-match": "*" })).status).toBe(200)
      r = await call("", "PATCH", { registry_url: "https://unpinned.test/.well-known/permissions.json" })
      expect(r.status).toBe(400)
      expect((await r.json()).code).toBe("unsafe_registry")
      expect((await detail()).registry_url).toBe(REG_SOURCE)
    } finally {
      if (adminMember) await qa(`update member set role=$2 where id=$1`, [adminMember.id, adminMember.role])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  })

  test("custom permissions: admin-owned, union with the app manifest, survive registration and refetch, confirm removals", async () => {
    const admin = await signIn(host(), "admin@noov.test"), owner = await signIn(host(), "owner@agrinas.test")
    const platform = await ORG("noovoleum"), agr = await ORG("agrinas")
    const [adminMember] = await q(`select id, role from member where "organizationId"=$1 and "userId"=$2`, [platform, ids["admin@noov.test"]])
    const savedCeiling = await ceilingOf(platform)
    const a = JSON.parse(await cli("app", "create", "customperm", "--audience", "https://customperm.test"))
    const tok = (await token({ id: a.client_id, secret: a.client_secret }, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })).body.access_token
    const sdk = { ...json(0), authorization: `Bearer ${tok}` }
    const call = (path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}, jar: Jar = admin) =>
      req(host(), `/v1/engine/apps/customperm${path}`, { jar, method, headers: { ...json(0), origin: ORIGIN, ...extra }, ...(body !== undefined && { body: JSON.stringify(body) }) })
    const custom = (permissions: unknown, extra: Record<string, unknown> = {}, jar: Jar = admin) => call("/custom-permissions", "PUT", { permissions, ...extra }, {}, jar)
    const manifest = (v: number, permissions: Record<string, string[]>) => ({ manifest_version: v, display_name: "Custom", permissions: Object.fromEntries(Object.entries(permissions).map(([r, actions]) => [r, { actions }])) })
    const putManifest = async (body: unknown) => {
      const current = await req(host(), "/v1/apps/customperm", { headers: sdk })
      return req(host(), "/v1/apps/customperm", { method: "PUT", headers: { ...sdk, ...(current.ok ? { "if-match": current.headers.get("etag")! } : { "if-none-match": "*" }) }, body: JSON.stringify(body) })
    }
    const rows = async () => (await q<{ p: string }>(`select resource||':'||action p from acl_permission where app='customperm' order by 1`)).map((r) => r.p)
    const catalog = async () => ((await (await req(host(), "/v1/apps", { jar: admin })).json()) as { app: string; permissions: string[] }[]).find((x) => x.app === "customperm")?.permissions
    try {
      if (adminMember) await qa(`update member set role='platform_owner' where id=$1`, [adminMember.id])
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      // Only current platform app managers; the tenant owner is refused before any write.
      expect((await custom({ ops: { actions: ["export"] } }, {}, owner)).status).toBe(403)
      // The manifest name rules apply; unknown fields and malformed confirmations are refused.
      for (const bad of [{ Ops: { actions: ["export"] } }, { ops: { actions: ["Export"] } }, { "ops..x": { actions: ["read"] } }, { ops: { actions: "read" } },
        { ops: { actions: ["read"], extra: 1 } }, { [`r${"x".repeat(32)}`]: { actions: ["read"] } }, "ops"]) {
        const r = await custom(bad)
        expect([r.status, (await r.json()).code]).toEqual([400, "invalid_request"])
      }
      expect((await call("/custom-permissions", "PUT", { permissions: {}, extra: 1 })).status).toBe(400)
      expect((await custom({}, { confirm_removals: "all" })).status).toBe(400)
      expect(await rows()).toEqual([])
      // Added without any app manifest: in acl_permission and the catalog, so grantable.
      let r = await custom({ ops: { actions: ["export"], description: "Export ops data" }, box: { actions: ["read"] } })
      expect(r.status).toBe(200)
      expect(await r.json()).toEqual({ app: "customperm", permissions: ["customperm:box:read", "customperm:ops:export"], manifest_permissions: [], custom_permissions: ["customperm:box:read", "customperm:ops:export"] })
      expect(await rows()).toEqual(["customperm:box:read", "customperm:ops:export"])
      expect(await catalog()).toEqual(["customperm:box:read", "customperm:ops:export"])
      const audited = await q(`select actor, detail from acl_audit where what='app.custom_permissions' and detail->>'app'='customperm' order by at`)
      expect(audited).toHaveLength(1)
      expect(audited[0]).toMatchObject({ actor: `user:${ids["admin@noov.test"]}`, detail: { app: "customperm", removed: [], restored: [] } })
      // App registration (SDK PUT) that omits them keeps them; a manifest removal of a perm that is also custom keeps it.
      expect((await putManifest(manifest(1, { box: ["read", "write"] }))).status).toBe(200)
      expect(await rows()).toEqual(["customperm:box:read", "customperm:box:write", "customperm:ops:export"])
      expect((await putManifest(manifest(2, { box: ["write"] }))).status).toBe(200) // no removal confirmation needed
      expect(await rows()).toEqual(["customperm:box:read", "customperm:box:write", "customperm:ops:export"])
      // Refetch from /.well-known/permissions.json also keeps them.
      expect((await call("", "PATCH", { registry_url: REG_SOURCE })).status).toBe(200)
      await registryMode("ok", manifest(3, { box: ["write"], reports: ["read"] }))
      expect((await call("/pull", "POST", {}, { "if-match": "*" })).status).toBe(200)
      expect(await rows()).toEqual(["customperm:box:read", "customperm:box:write", "customperm:ops:export", "customperm:reports:read"])
      // The app-owned manifest read is unchanged: only what the app registered.
      const own = await req(host(), "/v1/apps/customperm", { headers: sdk })
      expect(own.status).toBe(200)
      expect((await own.json()).permissions).toEqual({ box: { actions: ["write"] }, reports: { actions: ["read"] } })
      // The console detail splits both sources.
      const detail = await (await call("")).json()
      expect(detail.manifest_permissions).toEqual({ box: { actions: ["write"] }, reports: { actions: ["read"] } })
      expect(detail.custom_permissions).toEqual({ box: { actions: ["read"] }, ops: { actions: ["export"], description: "Export ops data" } })
      // Removing a custom perm a role still grants needs confirmation and is audited and tombstoned.
      await qa(`insert into "organizationRole" (id, "organizationId", role, permission, "createdAt") values ('custom-role',$1,'custom_role',$2,now())`, [agr, JSON.stringify({ "customperm:ops": ["export"] })])
      r = await custom({ box: { actions: ["read"] } })
      expect(r.status).toBe(409)
      expect(await r.json()).toMatchObject({ code: "removal_unconfirmed", permissions: ["customperm:ops:export"] })
      expect(await rows()).toContain("customperm:ops:export")
      r = await custom({ box: { actions: ["read"] } }, { confirm_removals: ["customperm:ops:export"] })
      expect(r.status).toBe(200)
      expect(await rows()).toEqual(["customperm:box:read", "customperm:box:write", "customperm:reports:read"])
      expect((await q(`select 1 from acl_tombstone where app='customperm' and permission='customperm:ops:export'`)).length).toBe(1)
      const last = (await q(`select actor, detail from acl_audit where what='app.custom_permissions' and detail->>'app'='customperm' order by at desc limit 1`))[0]
      expect(last).toMatchObject({ actor: `user:${ids["admin@noov.test"]}`, detail: { removed: ["customperm:ops:export"], custom_permissions: { box: { actions: ["read"] } } } })
      // Dropping a custom perm keeps it when the manifest also has it (box:write); clearing all stores null.
      expect((await custom({ box: { actions: ["write"] } }, { confirm_removals: ["customperm:box:read"] })).status).toBe(200)
      expect((await custom({}, {})).status).toBe(200)
      expect(await rows()).toEqual(["customperm:box:write", "customperm:reports:read"])
      expect((await q(`select custom_permissions from acl_app where app='customperm'`))[0].custom_permissions).toBeNull()
      // Reserved apps stay refused.
      expect((await req(host(), "/v1/engine/apps/auth/custom-permissions", { jar: admin, method: "PUT", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ permissions: {} }) })).status).toBe(400)
    } finally {
      await qa(`delete from "organizationRole" where id='custom-role'`)
      if (adminMember) await qa(`update member set role=$2 where id=$1`, [adminMember.id, adminMember.role])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  })
})

// ---- P20: OIDC-PARITY P1-A metadata, bearer-only, consent mutators (§2.3, §2.4, §7; C8, C9) --------------------------
describe("P20 OIDC parity: bridge-owned metadata, DPoP refusal, consent mutators off", () => {
  const CANON = () => new URL(ORIGIN).host
  const METADATA = ["/api/auth/.well-known/openid-configuration", "/.well-known/openid-configuration",
    "/api/auth/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth"]
  const dpopRows = async (since: number) => q<{ actor: string; operation: string; row_id: string | null }>(
    `select actor, operation, row_id from audit_event where id > $1 and tbl='oauth' and op='denied.dpop' order by id`, [since])
  const lastAudit = async () => Number((await q(`select coalesce(max(id),0)::int m from audit_event`))[0].m)

  test("all four metadata URLs: 200 JSON, exact issuer, canonical endpoints, policy applied, exact Cache-Control, spoof-proof", async () => {
    const spoofs: Record<string, string>[] = [{ host: A_HOST }, { host: `evil.localhost:${PORT}`, "x-forwarded-host": "evil.test", "x-forwarded-proto": "http" },
      { host: CANON(), "x-forwarded-host": A_HOST, forwarded: "host=evil.test;proto=http" }]
    let first: unknown
    for (const path of METADATA) {
      const r = await req(CANON(), path, { headers: { accept: "application/json" } })
      expect([path, r.status]).toEqual([path, 200])
      expect(r.headers.get("content-type")).toMatch(/^application\/json/)
      expect(r.headers.get("cache-control")).toBe("public, max-age=300")
      const doc = await r.json() as Record<string, unknown>
      expect(doc.issuer).toBe(ISSUER)
      for (const [k, v] of Object.entries(doc)) if (/_(endpoint|uri)$/.test(k)) expect([k, String(v).startsWith(`${ORIGIN}/`)]).toEqual([k, true])
      expect(doc.jwks_uri).toBe(`${ISSUER}/jwks`)
      expect(doc.authorization_endpoint).toBe(`${ISSUER}/oauth2/authorize`)
      expect(doc.prompt_values_supported).not.toContain("select_account")
      expect((doc.prompt_values_supported as string[]).length).toBeGreaterThan(0)
      for (const gone of ["dpop_signing_alg_values_supported", "registration_endpoint", "device_authorization_endpoint", "client_id_metadata_document_supported"])
        expect([path, gone in doc]).toEqual([path, false])
      expect((doc.grant_types_supported as string[]).some((g) => g.includes("device_code"))).toBe(false)
      // One document everywhere: OIDC discovery and RFC 8414 metadata come from the same provider builder (openid scope).
      first ??= doc
      expect(doc).toEqual(first as Record<string, unknown>)
      for (const headers of spoofs) {
        const s = await req(headers.host!, path, { headers: { ...headers, accept: "application/json" } })
        expect([path, headers.host, s.status]).toEqual([path, headers.host, 200])
        expect(await s.json()).toEqual(doc)
      }
    }
  })

  test("token endpoint: any DPoP header -> invalid_request + one anonymous audit row; same request without it succeeds", async () => {
    const body = new URLSearchParams({ grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    const send = (extra: Record<string, string>) => req(CANON(), "/api/auth/oauth2/token", { method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(nexus), ...extra }, body })
    const since = await lastAudit()
    const r = await send({ dpop: "eyJhbGciOiJFUzI1NiIsInR5cCI6ImRwb3Arand0In0.e30.sig" })
    expect(r.status).toBe(400)
    const err = await r.json()
    expect([err.error, err.error_description, err.access_token]).toEqual(["invalid_request", "dpop_not_supported", undefined])
    expect(await dpopRows(since)).toEqual([{ actor: "anonymous", operation: "oauth.denied.dpop", row_id: nexus.id }])
    // Refused before grant handling: a bogus refresh token with DPoP gets the same refusal, not invalid_grant.
    const since2 = await lastAudit()
    const rt = await req(CANON(), "/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(nexus), dpop: "x" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "nope", resource: AUD }) })
    expect([rt.status, (await rt.json()).error]).toEqual([400, "invalid_request"])
    expect((await dpopRows(since2)).length).toBe(1)
    const ok = await send({})
    expect(ok.status).toBe(200)
    expect(decodeJwt((await ok.json()).access_token).cnf).toBeUndefined()
  })

  test("authorize: dpop_jkt refused signed-in (user actor) and anonymous; GET and form POST; no code row", async () => {
    const email = `p20-${randomBytes(4).toString("hex")}@agrinas.test`
    await cli("user", email, "P20 DPoP")
    const uid = (await q(`select id from "user" where email=$1`, [email]))[0].id as string
    const jar = await signIn(A_HOST, email)
    const qs = authorizeQs(nexus, pkce().challenge)
    qs.set("dpop_jkt", randomBytes(32).toString("base64url"))
    const before = await codeRows(), since = await lastAudit()
    for (const j of [jar, undefined]) {
      const r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { ...(j && { jar: j }), headers: { accept: "application/json" } })
      expect(r.status).toBe(400)
      expect(await r.json()).toMatchObject({ error: "invalid_request", error_description: "dpop_not_supported" })
    }
    const form = await req(A_HOST, "/api/auth/oauth2/authorize", { method: "POST", jar,
      headers: { "content-type": "application/x-www-form-urlencoded", origin: `http://${A_HOST}`, accept: "application/json" }, body: qs })
    expect(form.status).toBe(400)
    expect((await form.json()).error).toBe("invalid_request")
    expect(await dpopRows(since)).toEqual([
      { actor: `user:${uid}`, operation: "oauth.denied.dpop", row_id: nexus.id },
      { actor: "anonymous", operation: "oauth.denied.dpop", row_id: nexus.id },
      { actor: `user:${uid}`, operation: "oauth.denied.dpop", row_id: nexus.id },
    ])
    expect(await codeRows()).toBe(before)
  })

  test("native consent mutators are disabled; no client or resource carries a DPoP flag", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    // A real consent row the caller owns: a live mutator would change or delete it (an unknown id 404s either way).
    const id = `p20-consent-${randomBytes(4).toString("hex")}`
    await qa(`insert into "oauthConsent" (id, "clientId", "userId", scopes, "createdAt", "updatedAt") values ($1, $2, $3, $4, now(), now())`,
      [id, nexus.id, ids["staff@agrinas.test"], JSON.stringify(["openid", "profile"])])
    const row = async () => q(`select scopes, "updatedAt" from "oauthConsent" where id=$1`, [id])
    const before = await row()
    expect(before).toHaveLength(1)
    try {
      for (const [path, body] of [["update-consent", { id, update: { scopes: ["openid"] } }], ["delete-consent", { id }]] as const) {
        const r = await req(A_HOST, `/api/auth/oauth2/${path}`, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })
        expect([path, r.status, await r.text()]).toEqual([path, 404, "Not Found"]) // Better Auth's disabledPaths response
      }
      expect(await row()).toEqual(before)
    } finally { await qa(`delete from "oauthConsent" where id=$1`, [id]) }
    expect(await q(`select "clientId" from "oauthClient" where "dpopBoundAccessTokens" is true`)).toEqual([])
    expect(await q(`select identifier from "oauthResource" where "dpopBoundAccessTokensRequired" is true`)).toEqual([])
  })

  // Raw HTTP/1.1, so the request target reaches the server exactly as written (fetch would resolve dot-segments client-side).
  const raw = (method: string, target: string) => new Promise<{ status: number; head: string; body: string }>((resolve, reject) => {
    const s = connect(PORT, "127.0.0.1", () => s.write(`${method} ${target} HTTP/1.1\r\nHost: ${CANON()}\r\nAccept: application/json\r\nConnection: close\r\n\r\n`))
    let data = ""
    s.on("data", (c) => (data += c)).on("error", reject).on("end", () => {
      const [head = "", ...rest] = data.split("\r\n\r\n")
      resolve({ status: Number(head.split(" ")[1]), head: head.toLowerCase(), body: rest.join("\r\n\r\n") })
    })
  })

  test("review B1: dot-segment spellings and HEAD never reach the provider's unpoliced discovery", async () => {
    for (const target of ["/api/auth/x/../.well-known/openid-configuration", "/api/auth/./.well-known/oauth-authorization-server",
      "/api/auth/x/../.well-known/openid-configuration?a=1"]) {
      const r = await raw("GET", target)
      expect([target, r.status]).toEqual([target, 200])
      expect([target, r.head.includes("cache-control: public, max-age=300")]).toEqual([target, true])
      expect([target, r.body.includes(ISSUER), r.body.includes("select_account"), r.body.includes("dpop_signing_alg")]).toEqual([target, true, false, false])
    }
    for (const path of METADATA) {
      const r = await req(CANON(), path, { method: "HEAD" })
      expect([path, r.status, r.headers.get("cache-control"), await r.text()]).toEqual([path, 200, "public, max-age=300", ""])
    }
    expect((await req(CANON(), METADATA[0]!, { method: "POST" })).status).not.toBe(200)
  })

  // A continuation signed exactly as the pre-release provider would have signed it (same canonicalization and HMAC),
  // so the refusal proof exercises a verifiable query, not one that already fails the signature check.
  const signContinuation = async (fields: Record<string, string>) => {
    const { makeSignature } = await import("better-auth/crypto")
    const p = new URLSearchParams({ ...fields, exp: String(Math.floor(Date.now() / 1000) + 600), ba_iat: String(Date.now()) })
    for (const k of [...new Set([...p.keys(), "ba_param"])].sort()) p.append("ba_param", k)
    const canon = new URLSearchParams([...p.entries()].sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)))
    p.set("sig", await makeSignature(canon.toString(), env.BETTER_AUTH_SECRET!))
    return p.toString()
  }

  test("review R1 / r2 N2: a verified continuation carrying dpop_jkt is refused before consent; consent and session rows unchanged", async () => {
    const email = `p20c-${randomBytes(4).toString("hex")}@agrinas.test`
    await cli("user", email, "P20 consent")
    const uid = (await q(`select id from "user" where email=$1`, [email]))[0].id as string
    const jar = await signIn(A_HOST, email)
    const consent = async () => q(`select scopes, "updatedAt" from "oauthConsent" where "userId"=$1 order by id`, [uid])
    const sessions = async () => q(`select id, "expiresAt", "updatedAt" from session where "userId"=$1 order by id`, [uid])
    // Age the session past updateAge so any getSession on this request would renew it (r2 N2 would show as a change).
    await qa(`update session set "updatedAt" = now() - interval '2 days', "expiresAt" = now() + interval '5 days' where "userId"=$1`, [uid])
    const [c0, s0, codes0, since] = [await consent(), await sessions(), await codeRows(), await lastAudit()]
    const oauth_query = await signContinuation({ response_type: "code", client_id: nexus.id, redirect_uri: nexus.redirect, scope: "openid",
      state: "st", code_challenge: pkce().challenge, code_challenge_method: "S256", resource: AUD, dpop_jkt: randomBytes(32).toString("base64url") })
    for (const path of ["/api/auth/oauth2/consent", "/api/auth/oauth2/continue"]) {
      const r = await req(A_HOST, path, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ accept: true, postLogin: true, oauth_query }) })
      expect([path, r.status, (await r.json()).error_description]).toEqual([path, 400, "dpop_not_supported"])
    }
    expect(await consent()).toEqual(c0)
    expect(await sessions()).toEqual(s0)
    expect(await codeRows()).toBe(codes0)
    expect(await dpopRows(since)).toEqual([0, 1].map(() => ({ actor: `user:${uid}`, operation: "oauth.denied.dpop", row_id: nexus.id })))
  })

  test("r2 N1: an unverified oauth_query carrying dpop_jkt gets the provider's own refusal and no audit row", async () => {
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const forged = new URLSearchParams({ client_id: nexus.id, redirect_uri: nexus.redirect, scope: "openid", dpop_jkt: "x", exp: "9999999999", sig: "x" }).toString()
    const since = await lastAudit()
    for (const path of ["/api/auth/oauth2/consent", "/api/auth/oauth2/continue", "/api/auth/sign-in/email"]) {
      const r = await req(A_HOST, path, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` },
        body: JSON.stringify({ accept: true, postLogin: true, email: "staff@agrinas.test", password: PW, oauth_query: forged }) })
      const text = await r.text()
      expect([path, text.includes("dpop_not_supported")]).toEqual([path, false])
      if (path.endsWith("/consent")) expect(text).toContain("invalid_signature") // reaches the provider's own verifier
    }
    expect(await dpopRows(since)).toEqual([])
  })

  test("review R2: a NUL or over-long claimed client_id is not recorded; still a 400 with exactly one row", async () => {
    for (const bad of ["a\u0000b", "x".repeat(65)]) {
      const since = await lastAudit()
      const r = await req(CANON(), "/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", dpop: "x" },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: bad }) })
      expect([r.status, (await r.json()).error]).toEqual([400, "invalid_request"])
      expect(await dpopRows(since)).toEqual([{ actor: "anonymous", operation: "oauth.denied.dpop", row_id: null }])
    }
  })
})

// ---- P21 -----------------------------------------------------------------------------------------------------------
describe("P21 OIDC P1-A: per-profile signing, RSA key table, JWKS union (OIDC-PARITY §2.1)", () => {
  const host = () => new URL(ORIGIN).host
  const atHash = (t: string) => createHash("sha256").update(t).digest().subarray(0, 16).toString("base64url")
  const ecKids = async () => (await q<{ kid: string }>(`select kid from signing_key where not_before <= now()`)).map((r) => r.kid)
  const rsaKids = async () => (await q<{ kid: string }>(`select kid from signing_key_rsa where not_before <= now()`)).map((r) => r.kid)
  /** The real signer in a fresh process (ID_TOKEN_ALG is read once at load): protected header, or the error, per profile. */
  const signer = async (mode: string) => {
    const p = Bun.spawn([process.execPath, "-e", `
      const {sign,signNotification}=await import("./server/keys.ts");
      const {pool}=await import("./server/db.ts");
      const {decodeProtectedHeader}=await import("jose");
      const out={}, run=async(name,f)=>{try{out[name]=decodeProtectedHeader(await f())}catch(e){out[name]=String(e.message)}};
      try {
        const claims={sub:"p20",iss:${JSON.stringify(ISSUER)},aud:"p20"};
        // The third argument is Better Auth's per-call override: the token profile must win over it.
        await run("id",()=>sign(claims,undefined,{signingAlgorithm:"ES256"}));
        await run("jwt",()=>sign(claims,{typ:"JWT"},{signingAlgorithm:"ES256"}));
        await run("logout",()=>sign(claims,{typ:"logout+jwt"},{signingAlgorithm:"ES256"}));
        await run("access",()=>sign(claims,{typ:"at+jwt"},{signingAlgorithm:"RS256",signingKeyId:"bogus"}));
        await run("invalidation",()=>signNotification(claims));
        await run("other",()=>sign(claims,{typ:"dpop+jwt"}));
      } finally {await pool.end()}
      console.log(JSON.stringify(out));
    `], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", ID_TOKEN_ALG: mode }, stdout: "pipe", stderr: "pipe" })
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
    if (code !== 0) throw new Error(`signer ${mode} -> ${code}\n${err}`)
    return JSON.parse(out.trim().split("\n").at(-1)!) as Record<string, any>
  }
  let user = ""
  beforeAll(async () => {
    user = `p20-${randomBytes(4).toString("hex")}@noov.test`
    await cli("user", user, "P20 Signer")
    await cli("member", "agrinas", user, "member")
    await qa(`update member set role='site_manager' where "userId"=(select id from "user" where email=$1)`, [user])
  })

  test("JWKS publishes both tables after migrate; bootstrap RSA key is RSA-2048, 24 h ahead and attributed", async () => {
    const [rsa] = await q<{ kid: string; ahead: boolean; jwk: any }>(`select kid, not_before > now() + interval '23 hours' ahead, public_jwk jwk from signing_key_rsa order by created_at limit 1`)
    expect(rsa!.ahead).toBe(true)
    expect(rsa!.jwk).toMatchObject({ kty: "RSA", alg: "RS256", use: "sig", kid: rsa!.kid, e: "AQAB" })
    expect(Buffer.from(rsa!.jwk.n, "base64url").length).toBe(256)
    const set = (await (await req(host(), "/api/auth/jwks")).json()) as { keys: any[] }
    expect(set.keys.some((k) => k.kty === "EC" && k.alg === "ES256" && k.crv === "P-256")).toBe(true)
    expect(set.keys.find((k) => k.kid === rsa!.kid)).toMatchObject({ kty: "RSA", alg: "RS256" })
    const all = await q<{ kid: string }>(`select kid from signing_key union all select kid from signing_key_rsa`)
    expect(set.keys.map((k) => k.kid).sort()).toEqual(all.map((r) => r.kid).sort())
    for (const k of set.keys) for (const priv of ["d", "p", "q", "dp", "dq", "qi"]) expect(k).not.toHaveProperty(priv)
    expect(await q(`select op, operation, actor is not null attributed, xact is not null has_xact from audit_event where tbl='signing_key_rsa' and row_id=$1`, [rsa!.kid]))
      .toEqual([{ op: "INSERT", operation: "keys.rsa.created", attributed: true, has_xact: true }])
    // Mode ES256: discovery advertises exactly the ID-token alg that is issued.
    expect((await (await req(host(), "/api/auth/.well-known/openid-configuration")).json()).id_token_signing_alg_values_supported).toEqual(["ES256"])
  })

  test("mode ES256: ID and access tokens are ES256 from signing_key; each profile maps by typ, never by caller hint", async () => {
    const t = await login(await signIn(A_HOST, user), nexus)
    const ec = await ecKids()
    for (const tok of [t.id_token, t.access_token]) {
      const h = decodeProtectedHeader(tok)
      expect([h.alg, ec.includes(h.kid!)]).toEqual(["ES256", true])
    }
    const set = await (await req(host(), "/api/auth/jwks")).json()
    const { payload } = await jwtVerify(t.id_token, createLocalJWKSet(set), { issuer: ISSUER, audience: nexus.id, algorithms: ["ES256"] })
    expect(payload.at_hash).toBe(atHash(t.access_token))
    const m = await signer("ES256")
    for (const k of ["id", "jwt", "logout", "access", "invalidation"]) expect([k, m[k].alg, ec.includes(m[k].kid)]).toEqual([k, "ES256", true])
    expect(m.other).toMatch(/refusing to sign typ dpop\+jwt/)
  })

  test("cli key rotate --alg RS256 writes signing_key_rsa with a kid row_id and xact; lead time and alg are enforced", async () => {
    for (const bad of [["--alg", "RS256", "60"], ["--alg", "PS256"], ["--alg"]])
      await expect(cli("key", "rotate", ...bad)).rejects.toThrow(/delay < 86400|--alg must be ES256 or RS256/)
    const ecCount = async () => (await q(`select count(*)::int n from signing_key`))[0].n
    const before = await ecCount()
    const kid = await cli("key", "rotate", "--alg", "RS256")
    const [row] = await q(`select public_jwk, extract(epoch from not_before - now())::int lead from signing_key_rsa where kid=$1`, [kid])
    expect(row.public_jwk).toMatchObject({ kty: "RSA", alg: "RS256", kid })
    expect(row.lead).toBeGreaterThan(86000)
    expect(await ecCount()).toBe(before)
    const ev = await q(`select op, operation, actor, row_id, xact::text xact from audit_event where tbl='signing_key_rsa' and row_id=$1`, [kid])
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ op: "INSERT", operation: "keys.rsa.created", row_id: kid })
    expect(ev[0].actor).toMatch(/^cli:/)
    expect(ev[0].xact).toMatch(/^\d+$/)
    // ES256 rotation keeps its table and event name; its audit row now carries the kid as well.
    const ec = await cli("key", "rotate", "--alg", "ES256")
    expect(await q(`select tbl, operation, row_id from audit_event where row_id=$1`, [ec])).toEqual([{ tbl: "signing_key", operation: "cli key rotate", row_id: ec }])
  })

  test("mode RS256 with an eligible RSA key: ID token RS256 with the RSA kid, access token stays ES256, at_hash verifies", async () => {
    const kid = await cli("key", "rotate", "--alg", "RS256", "--force", "0")
    expect(await rsaKids()).toEqual([kid])
    const port = PORT + 4000, base = `http://127.0.0.1:${port}`
    const rs = Bun.spawn([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port), ID_TOKEN_ALG: "RS256" }, stdout: "ignore", stderr: "inherit" })
    try {
      for (let n = 0; ; n++) {
        if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) break
        if (n > 120 || rs.exitCode !== null) throw new Error("RS256 server did not start")
        await Bun.sleep(100)
      }
      reqBase = base
      const t = await login(await signIn(A_HOST, user), nexus)
      const id = decodeProtectedHeader(t.id_token), at = decodeProtectedHeader(t.access_token)
      expect([id.alg, id.kid]).toEqual(["RS256", kid])
      expect([at.alg, at.typ, (await ecKids()).includes(at.kid!)]).toEqual(["ES256", "at+jwt", true])
      const set = await (await req(host(), "/api/auth/jwks")).json()
      const { payload } = await jwtVerify(t.id_token, createLocalJWKSet(set), { issuer: ISSUER, audience: nexus.id, algorithms: ["RS256"] })
      expect(payload.at_hash).toBe(atHash(t.access_token))
      await jwtVerify(t.access_token, createLocalJWKSet(set), { issuer: ISSUER, audience: AUD, algorithms: ["ES256"], typ: "at+jwt" })
      expect((await (await req(host(), "/api/auth/.well-known/openid-configuration")).json()).id_token_signing_alg_values_supported).toEqual(["RS256"])
      const m = await signer("RS256")
      for (const k of ["id", "jwt", "logout"]) expect([k, m[k].alg, m[k].kid]).toEqual([k, "RS256", kid])
      for (const k of ["access", "invalidation"]) expect([k, m[k].alg]).toEqual([k, "ES256"])
    } finally { reqBase = BASE; rs.kill() }
  })

  test("mode RS256 without an eligible RSA key: ID and logout signing throw, no alg is substituted, and boot refuses", async () => {
    const saved = await q<{ kid: string; nb: string }>(`select kid, not_before::text nb from signing_key_rsa`)
    await qa(`update signing_key_rsa set not_before = now() + interval '1 day' where not_before <= now()`)
    const boot = async (mode: string) => {
      const p = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(PORT + 4001), ID_TOKEN_ALG: mode }, stdout: "pipe", stderr: "pipe" })
      const code = await Promise.race([p.exited, Bun.sleep(15000).then(() => { p.kill(); return "timeout" })])
      return { code, out: await new Response(p.stderr).text() + await new Response(p.stdout).text() }
    }
    try {
      expect(await rsaKids()).toEqual([])
      const m = await signer("RS256")
      for (const k of ["id", "jwt", "logout"]) expect(m[k]).toMatch(/no eligible RS256 signing key/)
      for (const k of ["access", "invalidation"]) expect([k, m[k].alg]).toEqual([k, "ES256"])
      const rs = await boot("RS256")
      expect(rs.code).not.toBe("timeout")
      expect(rs.out).toMatch(/ID_TOKEN_ALG=RS256 but no eligible RS256 signing key/)
      const bad = await boot("PS256")
      expect(bad.code).not.toBe("timeout")
      expect(bad.out).toMatch(/ID_TOKEN_ALG must be ES256 or RS256/)
    } finally {
      for (const r of saved) await qa(`update signing_key_rsa set not_before = $2::timestamptz where kid = $1`, [r.kid, r.nb])
    }
  })

  test("runtime authority cannot publish, change or remove a signing key (review B1); kid identity is enforced (N1)", async () => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    const jwk = (kid: string) => JSON.stringify({ kty: "RSA", kid, alg: "RS256", n: "x", e: "AQAB" })
    try {
      for (const t of ["signing_key", "signing_key_rsa"]) {
        for (const sql of [`insert into ${t} (kid, public_jwk, private_jwk, not_before) values ('evil', '${jwk("evil")}', 'x', now())`,
          `update ${t} set not_before = now()`, `delete from ${t}`, `truncate ${t}`])
          await expect(app.query(sql)).rejects.toThrow(/permission denied|only the migration role/)
        expect((await q(`select has_table_privilege($1, $2, 'INSERT') ins, has_table_privilege($1, $2, 'SELECT') sel`, [APP_ROLE, t]))[0]).toEqual({ ins: false, sel: true })
      }
      // Rollback regression (M1): replay the pre-A image's grantRuntime sweep (DML on every public table); the DB trigger
      // still refuses, including when the session shadows catalog names with its own temp objects (r2 F1). One
      // checked-out client so every refusal runs in the shadowed session (r3-2).
      const PRE_A_SWEEP = `grant usage on schema public to ${APP_ROLE}; grant select, insert, update, delete on all tables in schema public to ${APP_ROLE}`
      await qa(PRE_A_SWEEP)
      let s: pg.PoolClient | undefined
      try {
        s = await app.connect()
        await s.query(`create temp table pg_tables as select 'public'::name schemaname, t::name tablename, current_user::name tableowner
          from unnest(array['signing_key', 'signing_key_rsa']) t`)
        await s.query(`create temp table pg_class as select * from pg_catalog.pg_class`)
        await s.query(`update pg_class set relowner = (select oid from pg_catalog.pg_roles where rolname = current_user)`)
        for (const t of ["signing_key", "signing_key_rsa"])
          for (const sql of [`insert into ${t} (kid, public_jwk, private_jwk, not_before) values ('evil2', '${jwk("evil2")}', 'x', now())`,
            `update ${t} set not_before = now()`, `delete from ${t}`]) {
            await expect(s.query(sql)).rejects.toThrow(/only the migration role/)
            expect((await s.query(`select count(*)::int n from pg_tables`)).rows[0].n).toBe(2) // still the shadowed session
          }
      } finally { s?.release(true); await cli("migrate") } // the current migrate re-applies the narrowed grants (and must be idempotent)
      expect((await q(`select has_table_privilege($1, 'signing_key', 'INSERT') ins`, [APP_ROLE]))[0]).toEqual({ ins: false })
      expect((await (await fetch(`${BASE}/api/auth/jwks`)).json()).keys.some((k: { kid: string }) => k.kid.startsWith("evil"))).toBe(false)
      // N1: a JWK whose kid differs from its row, or a kid already used by the other table, is refused even for the owner.
      const ec = (await q(`select kid from signing_key limit 1`))[0].kid as string
      await expect(qa(`insert into signing_key_rsa (kid, public_jwk, private_jwk, not_before) values ($1, $2, 'x', now() + interval '1 day')`, [ec, jwk(ec)])).rejects.toThrow(/already used/)
      await expect(qa(`insert into signing_key_rsa (kid, public_jwk, private_jwk, not_before) values ('row-kid', $1, 'x', now() + interval '1 day')`, [jwk("other-kid")])).rejects.toThrow(/must equal row kid/)
      // r6: an ES256 write never touches signing_key_rsa (a rollback-restored runtime lock there cannot stall ES256 rotation).
      // R7-1: grant before connect, and connect inside the try, so a failed setup step cannot leak the checked-out client
      // (hanging app.end()) or skip the revoke.
      await qa(`grant update on signing_key_rsa to ${APP_ROLE}`)
      let blocker: pg.PoolClient | undefined
      try {
        blocker = await app.connect()
        await blocker.query(`begin; lock table signing_key_rsa in access exclusive mode`)
        const kid = randomBytes(8).toString("hex"), ecJwk = JSON.stringify({ kty: "EC", kid, alg: "ES256", crv: "P-256", x: "x", y: "y" })
        await qa(`set lock_timeout = '2s'; insert into signing_key (kid, public_jwk, private_jwk, not_before) values ('${kid}', '${ecJwk}', 'x', now() + interval '100 years'); reset lock_timeout`)
        await qa(`delete from signing_key where kid = $1`, [kid])
      } finally { await blocker?.query(`rollback`).catch(() => {}); blocker?.release(true); await qa(`revoke update on signing_key_rsa from ${APP_ROLE}`) }
    } finally { await app.end() }
  })
})

describe("P22 sign-in v2: email code sign-in (SIGNIN-V2 email-OTP slice)", () => {
  const port = PORT + 5000, base = `http://127.0.0.1:${port}`
  const mail: { to: string; text: string }[] = []
  let ses: ReturnType<typeof Bun.serve> | undefined, srv: ReturnType<typeof Bun.spawn> | undefined, user = ""
  const send = (email: string, type = "sign-in", host = A_HOST, prefix = "/api/auth") => req(host, `${prefix}/email-otp/send-verification-otp`,
    { method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ email, type }) })
  const codeIn = async (to: string, after: number) => {
    for (let i = 0; i < 40 && !mail.slice(after).some((m) => m.to === to); i++) await Bun.sleep(50) // the send is not awaited
    const code = /code is (\d{6})\./.exec(mail.slice(after).find((m) => m.to === to)?.text ?? "")?.[1]
    if (!code) throw new Error(`no sign-in code mailed to ${to}`)
    return code
  }
  const signInCode = (email: string, otp: string, jar: Jar = {}, extra: Record<string, string> = {}) => req(A_HOST, "/api/auth/sign-in/email-otp",
    { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email, otp, ...extra }) })
  const otpRows = (email: string) => q<{ value: string }>(`select value from verification where identifier=$1`, [`sign-in-otp-${email}`])
  beforeAll(async () => {
    ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    user = `p22-${randomBytes(4).toString("hex")}@noov.test`
    await cli("user", user, "P22 Code")
    srv = Bun.spawn([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      AUTH_EMAIL_FROM: "noreply@auth.test", SSO_EMAIL_DOMAINS: "noovoleum.com, Noov.Test", GOOGLE_CLIENT_ID: "p22-google", GOOGLE_CLIENT_SECRET: "p22-secret", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" }, stdout: "ignore", stderr: "inherit" })
    for (let n = 0; ; n++) {
      if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) break
      if (n > 120 || srv.exitCode !== null) throw new Error("email-code server did not start")
      await Bun.sleep(100)
    }
    reqBase = base
  })
  afterAll(() => { reqBase = BASE; srv?.kill(); ses?.stop(true) })

  test("meta advertises email codes and SSO domains only when configured; without a sender the routes do not exist", async () => {
    expect(await (await req(A_HOST, "/v1/meta")).json()).toMatchObject({ emailCode: true, ssoDomains: ["noovoleum.com", "noov.test"], social: ["google"] })
    reqBase = BASE
    try {
      expect(await (await req(A_HOST, "/v1/meta")).json()).toMatchObject({ emailCode: false, ssoDomains: [], social: [] })
      expect((await send(user)).status).toBe(404)
    } finally { reqBase = base }
  })

  test("a known address gets one hashed code; the code signs in with no authenticator step, once", async () => {
    await qa(`update "user" set "twoFactorEnabled"=true where email=$1`, [user]) // the email code is the second factor (owner decision)
    try {
      const n = mail.length
      expect((await send(user)).status).toBe(200)
      const code = await codeIn(user, n)
      expect(code).toMatch(/^\d{6}$/)
      expect(mail.length - n).toBe(1)
      const [row] = await otpRows(user)
      expect(row!.value).not.toContain(code) // storeOTP: "hashed"
      const jar: Jar = {}
      const r = await signInCode(user, code, jar)
      const body = await r.json()
      expect([r.status, body.twoFactorRedirect, body.user?.email]).toEqual([200, undefined, user])
      expect((await (await req(A_HOST, "/api/auth/get-session", { jar })).json()).user.email).toBe(user)
      expect((await signInCode(user, code)).status).toBe(400) // single use
    } finally { await qa(`update "user" set "twoFactorEnabled"=false where email=$1`, [user]) }
  })

  test("an unknown address gets the same answer, no email and no stored code (invite only, no enumeration)", async () => {
    const stranger = `p22-nobody-${randomBytes(4).toString("hex")}@noov.test`, n = mail.length
    const r = await send(stranger)
    expect([r.status, await r.json()]).toEqual([200, { success: true }])
    await Bun.sleep(300)
    expect(mail.slice(n).filter((m) => m.to === stranger)).toEqual([])
    expect(await otpRows(stranger)).toEqual([])
    expect(await q(`select 1 from "user" where email=$1`, [stranger])).toEqual([])
  })

  test("a wrong code counts against three tries; then even the right code is refused", async () => {
    const n = mail.length
    await send(user)
    const code = await codeIn(user, n)
    const wrong = code === "000000" ? "111111" : "000000"
    for (let i = 0; i < 3; i++) expect((await (await signInCode(user, wrong)).json()).message).toBe("Invalid OTP")
    const r = await signInCode(user, code)
    expect([r.status, (await r.json()).message]).toEqual([403, "Too many attempts"])
  })

  test("codes are for sign-in only: other code types are refused and their routes are off", async () => {
    const n = mail.length
    for (const type of ["email-verification", "forget-password", "change-email"]) expect([type, (await send(user, type)).status]).toEqual([type, 400])
    await Bun.sleep(300)
    expect(mail.length).toBe(n)
    for (const path of ["/email-otp/check-verification-otp", "/email-otp/verify-email", "/email-otp/request-password-reset", "/forget-password/email-otp",
      "/email-otp/reset-password", "/email-otp/request-email-change", "/email-otp/change-email"]) {
      const r = await req(A_HOST, `/api/auth${path}`, { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: user, otp: "123456", type: "sign-in" }) })
      expect([path, r.status]).toEqual([path, 404])
    }
  })

  test("a suspended user's correct code issues no session", async () => {
    const id = (await q(`select id from "user" where email=$1`, [user]))[0].id
    await qa(`update "user" set banned=true where id=$1`, [id])
    try {
      const n = mail.length
      await send(user)
      const code = await codeIn(user, n)
      const before = (await q(`select count(*)::int n from session where "userId"=$1`, [id]))[0].n
      expect((await signInCode(user, code)).status).not.toBe(200)
      expect((await q(`select count(*)::int n from session where "userId"=$1`, [id]))[0].n).toBe(before)
    } finally { await qa(`update "user" set banned=false where id=$1`, [id]) }
  })

  test("social: only configured providers start; an unlinked or unknown identity never gets or creates an account", async () => {
    const start = (provider: string) => req(A_HOST, "/api/auth/sign-in/social", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ provider, callbackURL: "/" }) })
    const google = await start("google")
    expect(new URL((await google.json()).url).host).toBe("accounts.google.com")
    expect((await start("microsoft")).status).toBe(404) // not configured on this server
    // The provider's own callback path, with the exact options the server runs (disableSignUp + no implicit linking).
    const stranger = `p22-social-${randomBytes(4).toString("hex")}@noov.test`
    const before = { users: await q(`select id from "user" order by id`), accounts: await q(`select id from account order by id`) }
    const p = Bun.spawn([process.execPath, "-e", `
      const {auth}=await import("./server/auth.ts");
      const {pool}=await import("./server/db.ts");
      const {handleOAuthUserInfo}=await import("better-auth/oauth2");
      try {
        const ctx=await auth.$context, google=ctx.socialProviders.find((p)=>p.id==="google");
        const run=(email,id)=>handleOAuthUserInfo({context:ctx}, {userInfo:{id,email,emailVerified:true,name:"P22"},
          account:{providerId:"google",accountId:id}, disableSignUp:google.options.disableSignUp});
        const out=[await run(${JSON.stringify(stranger)},"g-stranger"), await run(${JSON.stringify(user)},"g-unlinked")];
        console.log(JSON.stringify(out.map((r)=>[r.error,r.data])));
      } finally {await pool.end()}
    `], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", GOOGLE_CLIENT_ID: "p22-google", GOOGLE_CLIENT_SECRET: "p22-secret" }, stdout: "pipe", stderr: "pipe" })
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
    expect({ code, err: code ? err : "" }).toEqual({ code: 0, err: "" })
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual([["signup disabled", null], ["account not linked", null]])
    expect({ users: await q(`select id from "user" order by id`), accounts: await q(`select id from account order by id`) }).toEqual(before)
  })

  test("passkeys: canonical RP ID, required user verification on enrolment, enrolment needs a session, rows audited", async () => {
    const r = await req(A_HOST, "/api/auth/passkey/generate-authenticate-options")
    expect([r.status, (await r.json()).rpId]).toEqual([200, new URL(ISSUER).hostname])
    expect((await req(A_HOST, "/api/auth/passkey/generate-register-options")).status).toBe(401)
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const reg = await (await req(A_HOST, "/api/auth/passkey/generate-register-options", { jar })).json()
    expect([reg.rp.id, reg.authenticatorSelection.userVerification, reg.authenticatorSelection.residentKey]).toEqual([new URL(ISSUER).hostname, "required", "required"])
    expect((await q(`select count(*)::int n from pg_trigger where tgrelid='passkey'::regclass and tgname='noov_audit'`))[0].n).toBe(1)
    // Alias hosts never serve passkey routes (WebAuthn is bound to the Auth host).
    expect((await req(A_HOST, "/auth/passkey/generate-authenticate-options")).status).toBe(404)
  })

  test("continuation: a code sign-in carrying oauth_query re-enters authorize and the app-access guard; service alias works", async () => {
    const before = await codeRows()
    const first = await req(A_HOST, `/api/auth/oauth2/authorize?${authorizeQs(nexus, pkce().challenge)}`, { headers: { accept: "application/json" } })
    const signed = new URL(first.headers.get("location") ?? (await first.json()).url, base).search.slice(1)
    const n = mail.length
    expect((await send("nobody@agrinas.test", "sign-in", A_HOST, "/auth")).status).toBe(200) // public alias
    const code = await codeIn("nobody@agrinas.test", n)
    const r = await signInCode("nobody@agrinas.test", code, {}, { oauth_query: signed })
    expect(new URL((await r.json()).url).searchParams.get("error_description")).toBe("no_app_access")
    expect(await codeRows()).toBe(before)
  })
})

// ---- P23: OIDC-PARITY P1-A consent page facts and consent audit (§2.5, §6 C7 + event map) -----------------------------
describe("P23 OIDC P1-A consent: consent-context facts, deny audit, stored consent and prompt=consent", () => {
  const CANON = () => new URL(ORIGIN).host
  const REDIRECT = "https://p23-consent.test/cb"
  let client: Client, email = "", uid = "", jar: Jar = {}
  const lastAudit = async () => Number((await q(`select coalesce(max(id),0)::int m from audit_event`))[0].m)
  const deniedRows = async (since: number) => q<{ actor: string; operation: string; row_id: string | null }>(
    `select actor, operation, row_id from audit_event where id > $1 and tbl='oauth' and op='denied.consent' order by id`, [since])
  const consents = async (u = uid, c = client) => q<{ id: string; scopes: unknown }>(`select id, scopes from "oauthConsent" where "userId"=$1 and "clientId"=$2`, [u, c.id])
  const sessions = async (u: string) => q(`select id, "expiresAt", "updatedAt" from session where "userId"=$1 order by id`, [u])
  /** Direct authorize as a signed-in user; returns the redirect (consent page or callback). */
  const authz = async (extra: Record<string, string> = {}, o: { host?: string; prefix?: string; jar?: Jar; client?: Client } = {}) => {
    const host = o.host ?? A_HOST
    const qs = authorizeQs(o.client ?? client, pkce().challenge)
    for (const [k, v] of Object.entries(extra)) qs.set(k, v)
    const r = await req(host, `${o.prefix ?? "/api/auth"}/oauth2/authorize?${qs}`, { jar: o.jar ?? jar, headers: { accept: "application/json" } })
    return new URL(r.headers.get("location") ?? (await r.json()).url, `http://${host}`)
  }
  const context = (signed: string, host = CANON(), j: Jar | null = jar) =>
    req(host, `/v1/consent-context?${signed}`, { ...(j && { jar: j }), headers: { accept: "application/json" } })
  /** The page's decision POST: `user` is the binding consent-context returned (x-noov-consent-user); null omits it. */
  const decide = (accept: boolean, oauth_query: string, o: { jar?: Jar; user?: string | null } = {}) => {
    const user = o.user === undefined ? uid : o.user
    return req(A_HOST, "/api/auth/oauth2/consent", { method: "POST", jar: o.jar ?? jar,
      headers: { ...json(0), origin: `http://${A_HOST}`, ...(user !== null && { "x-noov-consent-user": user }) }, body: JSON.stringify({ accept, oauth_query }) })
  }
  /** Re-sign offer fields exactly as the provider does (same canonicalization and HMAC), with a chosen expiry. */
  const resign = async (signed: string, exp: number, set: Record<string, string> = {}) => {
    const { makeSignature } = await import("better-auth/crypto")
    const p = new URLSearchParams(signed)
    for (const k of ["sig", "ba_param"]) p.delete(k)
    p.set("exp", String(exp))
    for (const [k, v] of Object.entries(set)) p.set(k, v)
    for (const k of [...new Set([...p.keys(), "ba_param"])].sort()) p.append("ba_param", k)
    const canon = new URLSearchParams([...p.entries()].sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)))
    p.set("sig", await makeSignature(canon.toString(), env.BETTER_AUTH_SECRET!))
    return p.toString()
  }
  const ROWS = {
    profile: { scope: "profile", title: "See your name and profile", detail: "profile" },
    email: { scope: "email", title: "See your email address", detail: "email" },
    resource: (app: string) => ({ scope: "resource", title: `Act as you in ${app}`, detail: "Only what your organisation roles already allow there" }),
    offline: { scope: "offline_access", title: "Stay signed in while this browser session lasts", detail: "Sign out here to stop it" },
  }
  // The app line is the acl_app display name of the signed resource (earlier proofs may have renamed it).
  const appName = async () => (await q<{ name: string }>(`select manifest->>'display_name' name from acl_app where audience=$1`, [AUD]))[0]?.name ?? ""
  /** A disposable signed-in user, with (site_manager) or without (member) nexus access. */
  const person = async (label: string, access = true) => {
    const e = `p23${label}-${randomBytes(4).toString("hex")}@agrinas.test`
    await cli("user", e, `P23 ${label}`)
    await cli("member", "agrinas", e, "member")
    if (access) await qa(`update member set role='site_manager' where "userId"=(select id from "user" where email=$1)`, [e])
    return { email: e, uid: (await q(`select id from "user" where email=$1`, [e]))[0].id as string, jar: await signIn(A_HOST, e) }
  }
  const mkClient = async (name: string, redirect: string) => {
    const c = JSON.parse(await sh([NODE, "dist/server/server/cli.js", "client", name, redirect], { RESOURCE: AUD, SKIP_CONSENT: "0" }))
    return { id: c.client_id, secret: c.client_secret, redirect, aud: AUD } as Client
  }

  beforeAll(async () => {
    client = await mkClient("P23 Consent Fixture", REDIRECT)
    const p = await person("main")
    ;[email, uid, jar] = [p.email, p.uid, p.jar]
  })

  test("consent-context: a valid signed offer returns exactly the server-held facts and the account binding; unsigned additions are refused", async () => {
    const offer = await authz()
    expect(offer.pathname).toBe("/consent")
    const r = await context(offer.search.slice(1))
    expect([r.status, r.headers.get("cache-control")]).toEqual([200, "no-store"])
    const app = await appName()
    expect(app).toBeTruthy()
    expect(await r.json()).toEqual({ client: "P23 Consent Fixture", redirectHost: "p23-consent.test", user: { name: "P23 main", email }, binding: uid,
      permissions: [ROWS.profile, ROWS.email, ROWS.resource(app), ROWS.offline] })
    // Caller-echoed strings never become facts: any unsigned addition (even a display name) breaks the signature.
    for (const extra of ["client_name=Evil%20Corp", "logo_uri=https%3A%2F%2Fevil.test%2Fx.png", `resource=${encodeURIComponent(AUD_B)}`]) {
      const t = await context(`${offer.search.slice(1)}&${extra}`)
      const body = await t.text()
      expect([extra, t.status, body.includes("Evil"), body.includes("evil.test"), body.includes("P23 Consent Fixture")]).toEqual([extra, 400, false, false, false])
    }
  })

  test("consent-context: tampered, expired, unsigned and empty offers are refused with no facts; no session is 401; alias host 404 and still needs consent", async () => {
    const signed = (await authz()).search.slice(1)
    const p = new URLSearchParams(signed)
    const tampered = new URLSearchParams(signed); tampered.set("redirect_uri", "https://evil.test/cb")
    const unsigned = new URLSearchParams(signed); unsigned.delete("sig")
    const expired = await resign(signed, Math.floor(Date.now() / 1000) - 5)
    expect((await context(await resign(signed, Number(p.get("exp"))))).status).toBe(200) // the re-signer itself is faithful
    for (const [name, qs] of [["tampered", tampered.toString()], ["expired", expired], ["unsigned", unsigned.toString()], ["empty", ""]] as const) {
      const r = await context(qs)
      expect([name, r.status, r.headers.get("content-type")?.startsWith("application/problem+json")]).toEqual([name, 400, true])
      const body = await r.json()
      expect([name, "client" in body, "user" in body, "permissions" in body, JSON.stringify(body).includes(email)]).toEqual([name, false, false, false, false])
    }
    const anon = await context(signed, CANON(), null)
    expect([anon.status, (await anon.json()).client]).toEqual([401, undefined])
    // P1 serves consent on the canonical host only; the alias-host page waits for the §6.1a template (OIDC-PARITY §2.5).
    // Today an alias-host authorize sends the browser to /consent on that host, whose context request is refused. r1 N2:
    // the 404 is not authorization: the alias continuation issued no code, stored no consent, and the provider still asks.
    const [codes, stored] = [await codeRows(), await consents()]
    const viaAlias = await authz({}, { prefix: "/auth" })
    expect([viaAlias.host, viaAlias.pathname, viaAlias.searchParams.get("code")]).toEqual([A_HOST, "/consent", null])
    const alias = await context(viaAlias.search.slice(1), A_HOST)
    expect([alias.status, (await alias.json()).client]).toEqual([404, undefined])
    expect([await codeRows(), await consents()]).toEqual([codes, stored])
    expect((await authz({}, { prefix: "/auth" })).pathname).toBe("/consent")
    expect((await context(viaAlias.search.slice(1))).status).toBe(200)
  })

  test("Deny: access_denied to the redirect with state, no code, no consent row, one oauth.consent.denied row (user actor)", async () => {
    const signed = (await authz()).search.slice(1)
    const [codes, since] = [await codeRows(), await lastAudit()]
    const r = await decide(false, signed)
    expect(r.status).toBe(200)
    const url = new URL((await r.json()).url)
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT)
    expect([url.searchParams.get("error"), url.searchParams.get("state"), url.searchParams.get("iss"), url.searchParams.get("code")])
      .toEqual(["access_denied", "st", ISSUER, null])
    expect(await codeRows()).toBe(codes)
    expect(await consents()).toEqual([])
    expect(await deniedRows(since)).toEqual([{ actor: `user:${uid}`, operation: "oauth.consent.denied", row_id: client.id }])
  })

  test("a forged, unsigned (sig omitted or bogus) or expired deny writes no audit row; a deny with no session writes none either", async () => {
    const signed = (await authz()).search.slice(1)
    const forged = new URLSearchParams(signed); forged.set("client_id", nexus.id)
    const omitted = new URLSearchParams(signed); omitted.delete("sig")
    const since = await lastAudit()
    for (const qs of [forged.toString(), omitted.toString(), new URLSearchParams({ client_id: client.id, redirect_uri: REDIRECT, exp: "9999999999", sig: "x" }).toString(),
      await resign(signed, Math.floor(Date.now() / 1000) - 5)]) {
      const r = await decide(false, qs)
      expect([r.status, (await r.text()).includes("access_denied")]).toEqual([400, false])
    }
    const anon = await req(A_HOST, "/api/auth/oauth2/consent", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` },
      body: JSON.stringify({ accept: false, oauth_query: signed }) })
    expect(anon.status).toBe(401)
    expect(await deniedRows(since)).toEqual([])
    expect((await decide(false, signed)).status).toBe(200) // the same offer, genuinely denied, is recorded once
    expect(await deniedRows(since)).toEqual([{ actor: `user:${uid}`, operation: "oauth.consent.denied", row_id: client.id }])
  })

  test("Allow issues a code; the oauthConsent row is audited as oauth.consent by the user; stored consent then skips the page", async () => {
    const signed = (await authz()).search.slice(1)
    const [codes, since] = [await codeRows(), await lastAudit()]
    const r = await decide(true, signed)
    const url = new URL((await r.json()).url)
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT)
    expect(url.searchParams.get("code")).toBeTruthy()
    expect(await codeRows()).toBe(codes + 1)
    const [row] = await consents()
    expect(row).toBeTruthy()
    expect(await q(`select op, actor, operation, xact is not null has_xact from audit_event where id > $1 and tbl='oauthConsent' and row_id=$2`, [since, row!.id]))
      .toEqual([{ op: "INSERT", actor: `user:${uid}`, operation: "oauth.consent", has_xact: true }])
    expect(await deniedRows(since)).toEqual([])
    // Stored consent is reused (provider behaviour): the next authorize goes straight to the client with a code.
    const again = await authz()
    expect(`${again.origin}${again.pathname}`).toBe(REDIRECT)
    expect(again.searchParams.get("code")).toBeTruthy()
  })

  test("prompt=consent with its own stored consent still shows the page; its context loads and Allow updates the row as oauth.consent", async () => {
    const p = await person("prompt")
    const first = await authz({}, { jar: p.jar })
    expect(first.pathname).toBe("/consent")
    expect(new URL((await (await decide(true, first.search.slice(1), { jar: p.jar, user: p.uid })).json()).url).searchParams.get("code")).toBeTruthy()
    const [row] = await consents(p.uid)
    expect(row).toBeTruthy()
    expect((await authz({}, { jar: p.jar })).searchParams.get("code")).toBeTruthy() // stored consent alone skips the page
    const offer = await authz({ prompt: "consent" }, { jar: p.jar })
    expect(offer.pathname).toBe("/consent")
    const r = await context(offer.search.slice(1), CANON(), p.jar)
    expect([r.status, (await r.json()).client]).toEqual([200, "P23 Consent Fixture"])
    const since = await lastAudit()
    const ok = new URL((await (await decide(true, offer.search.slice(1), { jar: p.jar, user: p.uid })).json()).url)
    expect(ok.searchParams.get("code")).toBeTruthy()
    expect(await q(`select op, actor, operation from audit_event where id > $1 and tbl='oauthConsent' and row_id=$2`, [since, row!.id]))
      .toEqual([{ op: "UPDATE", actor: `user:${p.uid}`, operation: "oauth.consent" }])
  })

  test("r1 B1: a registered callback whose own query carries error=… still gets exactly one deny row", async () => {
    const colliding = await mkClient("P23 Colliding Callback", "https://p23-collide.test/cb?error=rp_owned")
    const offer = await authz({}, { client: colliding })
    expect(offer.pathname).toBe("/consent")
    const [codes, since] = [await codeRows(), await lastAudit()]
    const r = await decide(false, offer.search.slice(1))
    expect(r.status).toBe(200)
    const url = new URL((await r.json()).url)
    expect([url.searchParams.getAll("error"), url.searchParams.get("code")]).toEqual([["rp_owned", "access_denied"], null])
    expect(await codeRows()).toBe(codes)
    expect(await deniedRows(since)).toEqual([{ actor: `user:${uid}`, operation: "oauth.consent.denied", row_id: colliding.id }])
  })

  test("r1 B2: Deny on a session due for rolling refresh returns only access_denied; no code, one row, stored consent kept, session untouched", async () => {
    const p = await person("refresh")
    // Two pending offers; Allow the first so stored consent covers the second (the provider's re-entry would code it).
    const [o1, o2] = [await authz({}, { jar: p.jar }), await authz({}, { jar: p.jar })]
    expect([o1.pathname, o2.pathname]).toEqual(["/consent", "/consent"])
    expect(new URL((await (await decide(true, o1.search.slice(1), { jar: p.jar, user: p.uid })).json()).url).searchParams.get("code")).toBeTruthy()
    expect(await consents(p.uid)).toHaveLength(1)
    // Past updateAge (1 day) and inside expiresIn: any session lookup that may renew would rewrite both columns.
    await qa(`update session set "updatedAt" = now() - interval '2 days', "expiresAt" = now() + interval '5 days' where "userId"=$1`, [p.uid])
    const [s0, codes, since] = [await sessions(p.uid), await codeRows(), await lastAudit()]
    const r = await decide(false, o2.search.slice(1), { jar: p.jar, user: p.uid })
    expect(r.status).toBe(200)
    expect(r.headers.getSetCookie().some((c) => /session_token=/.test(c))).toBe(false)
    const url = new URL((await r.json()).url)
    expect([`${url.origin}${url.pathname}`, url.searchParams.get("error"), url.searchParams.get("code")]).toEqual([REDIRECT, "access_denied", null])
    expect(await codeRows()).toBe(codes)
    expect(await deniedRows(since)).toEqual([{ actor: `user:${p.uid}`, operation: "oauth.consent.denied", row_id: client.id }])
    expect(await consents(p.uid)).toHaveLength(1)
    expect(await sessions(p.uid)).toEqual(s0)
  })

  test("r1 M1: a still-signed offer that is no longer eligible gets no facts: removed callback, disabled or unknown client, no app access, deleted user", async () => {
    const mutable = await mkClient("P23 Mutable", "https://p23-mutable.test/cb")
    const signed = (await authz({}, { client: mutable })).search.slice(1)
    expect((await context(signed)).status).toBe(200)
    const refused = async (name: string, r: Response, status = 400) => {
      const body = await r.text()
      expect([name, r.status, body.includes("P23 Mutable"), body.includes("p23-mutable.test"), body.includes("permissions")]).toEqual([name, status, false, false, false])
    }
    try {
      await qa(`update "oauthClient" set "redirectUris"=$2 where "clientId"=$1`, [mutable.id, JSON.stringify(["https://p23-mutable.test/other"])])
      await refused("callback removed after signing", await context(signed))
      await qa(`update "oauthClient" set "redirectUris"=$2, disabled=true where "clientId"=$1`, [mutable.id, JSON.stringify([mutable.redirect])])
      await refused("client disabled", await context(signed))
      await qa(`update "oauthClient" set disabled=false where "clientId"=$1`, [mutable.id])
      await qa(`update "oauthResource" set disabled=true where identifier=$1`, [new URLSearchParams(signed).get("resource")])
      await refused("resource disabled", await context(signed))
      // r3 M1: authorize still reaches the provider, which sends invalid_target to the registered callback (RFC 8707)
      const back = await authz({}, { client: mutable })
      expect([back.origin + back.pathname, back.searchParams.get("error"), back.searchParams.has("code")])
        .toEqual([mutable.redirect, "invalid_target", false])
    } finally {
      await qa(`update "oauthClient" set "redirectUris"=$2, disabled=false where "clientId"=$1`, [mutable.id, JSON.stringify([mutable.redirect])])
      await qa(`update "oauthResource" set disabled=false where identifier=$1`, [new URLSearchParams(signed).get("resource")])
    }
    expect((await context(signed)).status).toBe(200)
    await refused("unknown client", await context(await resign(signed, Number(new URLSearchParams(signed).get("exp")), { client_id: "p23-unknown" })))
    const outsider = await person("outsider", false)
    await refused("no app access", await context(signed, CANON(), outsider.jar))
    const gone = await person("deleted")
    await qa(`delete from member where "userId"=$1`, [gone.uid])
    await qa(`delete from "user" where id=$1`, [gone.uid])
    await refused("deleted user", await context(signed, CANON(), gone.jar), 401)
  })

  test("r1 M3: a decision bound to the displayed account is refused after an account switch; no consent, no code, no audit row", async () => {
    const other = await person("switch")
    const sw: Jar = { ...jar }
    const offer = (await authz({ prompt: "consent" }, { jar: sw })).search.slice(1) // the main user already holds stored consent
    const shown = await (await context(offer, CANON(), sw)).json() as { binding?: string }
    Object.assign(sw, other.jar) // another tab signed in as a different account; this page still shows the first
    const [codes, since] = [await codeRows(), await lastAudit()]
    // The page sends the binding it was shown (the first account); it is refused before any write.
    for (const user of [uid]) {
      const r = await decide(true, offer, { jar: sw, user })
      expect([String(user), r.status, (await r.json()).error]).toEqual([String(user), 409, "account_changed"])
    }
    expect((await decide(false, offer, { jar: sw, user: uid })).status).toBe(409)
    expect(await codeRows()).toBe(codes)
    expect(await consents(other.uid)).toEqual([])
    expect(await lastAudit()).toBe(since)
    expect(shown.binding).toBe(uid)
    // Reloaded for the account now signed in, the same offer proceeds for that account only.
    const now = await (await context(offer, CANON(), sw)).json() as { binding: string; user: { email: string } }
    expect([now.binding, now.user.email]).toEqual([other.uid, other.email])
    expect(new URL((await (await decide(true, offer, { jar: sw, user: now.binding })).json()).url).searchParams.get("code")).toBeTruthy()
    expect(await consents(other.uid)).toHaveLength(1)
  })

  test("r2 M1: a native decision without the page's header keeps the provider contract (code for the session user)", async () => {
    const p = await person("native")
    const offer = (await authz({}, { jar: p.jar })).search.slice(1)
    const r = await decide(true, offer, { jar: p.jar, user: null })
    expect(r.status).toBe(200)
    expect(new URL((await r.json()).url).searchParams.get("code")).toBeTruthy()
    expect(await consents(p.uid)).toHaveLength(1)
  })

  test("r1 M4: a provider-issued offer requesting a UserInfo claim its scope does not cover discloses that claim's row", async () => {
    const p = await person("claims")
    const offer = await authz({ scope: "openid", claims: JSON.stringify({ userinfo: { email: null, unknown_claim: null } }) }, { jar: p.jar })
    expect(offer.pathname).toBe("/consent")
    const r = await context(offer.search.slice(1), CANON(), p.jar)
    expect(r.status).toBe(200)
    expect((await r.json()).permissions).toEqual([ROWS.email, ROWS.resource(await appName())])
  })
})

// ---- P24 -----------------------------------------------------------------------------------------------------------
// OIDC-PARITY §2.2 / C11, without Authentik. An SSO session is what the callback leaves behind: a session row created
// after the request with a null authMethod. Its resume runs through the provider's session-cookie after-hook, the same
// hook the SSO callback uses; here a cookie reissue (/update-user carrying the signed oauth_query) drives it.
describe("P24 OIDC P1-A freshness: prompt/max_age, noov_mark, session authMethod (OIDC-PARITY §2.2)", () => {
  const post = (path: string, body: Record<string, unknown>, jar: Jar) =>
    req(A_HOST, `/api/auth${path}`, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })
  /** GET or form POST to authorize (fetch-style, JSON answer); returns the status, the target URL if any, and the body. */
  const go = async (qs: URLSearchParams, jar?: Jar, method = "GET") => {
    const r = method === "GET"
      ? await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { ...(jar && { jar }), headers: { accept: "application/json" } })
      : await req(A_HOST, "/api/auth/oauth2/authorize", { method: "POST", ...(jar && { jar }), body: qs,
          headers: { "content-type": "application/x-www-form-urlencoded", origin: `http://${A_HOST}`, accept: "application/json" } })
    const body = await r.text()
    const loc = r.headers.get("location") ?? (r.ok ? JSON.parse(body).url : undefined)
    return { status: r.status, body, url: loc ? new URL(loc, `http://${A_HOST}`) : undefined }
  }
  const urlOf = async (r: Response) => {
    const b = await r.text()
    expect([r.status, r.status === 200 ? "" : b]).toEqual([200, ""])
    return new URL(JSON.parse(b).url)
  }
  const lastAudit = async () => Number((await q(`select coalesce(max(id),0)::int m from audit_event`))[0].m)
  const refusals = (since: number) => q(`select actor, operation, row_id from audit_event where id > $1 and tbl='oauth' and op='denied.login_required' order by id`, [since])
  const consentRows = (uid: string) => q(`select id, scopes, "updatedAt" from "oauthConsent" where "userId"=$1 order by id`, [uid])
  const sessionCookie = (j: Jar) => Object.keys(j).find((k) => k.endsWith("session_token"))!
  const refused = (url: URL, c: Client = nexus) => {
    expect(`${url.origin}${url.pathname}`).toBe(c.redirect)
    expect([url.searchParams.get("error"), url.searchParams.get("code"), url.searchParams.get("iss")]).toEqual(["login_required", null, ISSUER])
  }
  const coded = (url: URL, c: Client = nexus) => {
    expect(`${url.origin}${url.pathname}`).toBe(c.redirect)
    expect([url.searchParams.get("error"), !!url.searchParams.get("code")]).toEqual([null, true])
  }
  const sessions = (uid: string) => q<{ id: string; authMethod: string | null; createdAt: Date }>(
    `select id, "authMethod", "createdAt" from session where "userId"=$1 order by "createdAt" desc, id`, [uid])
  const mkUser = async (tag: string) => {
    const email = `p24-${tag}-${randomBytes(4).toString("hex")}@agrinas.test`
    await cli("user", email, `P24 ${tag}`)
    await cli("member", "agrinas", email, "member")
    await qa(`update member set role='site_manager' where "userId"=(select id from "user" where email=$1)`, [email])
    return { email, id: (await q(`select id from "user" where email=$1`, [email]))[0].id as string }
  }
  const totp = (uri: string) => {
    const s = new URL(uri).searchParams.get("secret")!.replace(/=+$/, "")
    const key = Buffer.from(s.split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((b) => parseInt(b, 2)))
    return () => {
      const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
      const d = createHmac("sha1", key).update(c).digest()
      return String((d.readUInt32BE(d[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
    }
  }
  /** Enrol TOTP on a live session (the enrolment branch: the request carries a session cookie). */
  const enrol = async (jar: Jar, extra: Record<string, unknown> = {}) => {
    const r = await post("/two-factor/enable", { password: PW }, jar)
    expect(r.status).toBe(200)
    const b = await r.json()
    const otp = totp(b.totpURI)
    return { otp, backup: b.backupCodes as string[], verify: post("/two-factor/verify-totp", { code: otp(), ...extra }, jar) }
  }
  /** Signed exactly as the pre-release provider signs (same canonicalization and HMAC): valid signature, no valid mark. */
  const signLegacy = async (fields: Record<string, string>) => {
    const { makeSignature } = await import("better-auth/crypto")
    const p = new URLSearchParams({ ...fields, exp: String(Math.floor(Date.now() / 1000) + 600), ba_iat: String(Date.now()) })
    for (const k of [...new Set([...p.keys(), "ba_param"])].sort()) p.append("ba_param", k)
    const canon = new URLSearchParams([...p.entries()].sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)))
    p.set("sig", await makeSignature(canon.toString(), env.BETTER_AUTH_SECRET!))
    return p.toString()
  }
  /** The login page's signed query for a direct request (optionally carrying the caller's session). */
  const loginQuery = async (qs: URLSearchParams, jar?: Jar) => {
    const r = await go(qs, jar)
    expect(r.url?.pathname).toBe("/sign-in")
    return r.url!.search.slice(1)
  }
  let consenting: Client
  let migrated: unknown
  beforeAll(async () => {
    const c = JSON.parse(await sh([NODE, "dist/server/server/cli.js", "client", "p24-consent", "https://p24-consent.test/cb"], { RESOURCE: AUD, SKIP_CONSENT: "0" }))
    consenting = { id: c.client_id, secret: c.client_secret, redirect: "https://p24-consent.test/cb", aud: AUD }
    migrated = (await q(`select is_nullable, data_type from information_schema.columns where table_name='session' and column_name='authMethod'`))[0]
    // review r1 M4: a pre-release server has no authMethod column. Provide the nullable column (a no-op once migrated) so
    // each proof's red baseline fails at its behaviour, not at fixture setup; the migration has its own check below.
    await db.query(`alter table session add column if not exists "authMethod" text`)
  })

  test("migration: cli migrate adds session.authMethod as nullable text", () => {
    expect(migrated).toEqual({ is_nullable: "YES", data_type: "text" })
  })

  test("direct request: caller noov_* removed, requirement and mark signed into the login redirect; tampering refused; prompt=none never shows UI", async () => {
    const t0 = Date.now()
    const qs = authorizeQs(nexus, pkce().challenge)
    qs.set("prompt", "login")
    for (const [k, v] of [["noov_fresh_after", "0"], ["noov_local", "0"], ["noov_max_age", "99999"], ["noov_mark", "forged"], ["noov_extra", "1"]]) qs.set(k!, v!)
    const signed = new URLSearchParams(await loginQuery(qs))
    expect(signed.get("noov_local")).toBe("1")
    expect(Number(signed.get("noov_fresh_after"))).toBeGreaterThanOrEqual(t0)
    expect([signed.get("noov_max_age"), signed.get("noov_extra")]).toEqual([null, null])
    expect(signed.get("noov_mark")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Tampering with the signed requirement breaks the provider's signature: no session is resumed, no code.
    const { email } = await mkUser("tamper")
    const before = await codeRows()
    for (const [k, v] of [["noov_local", "0"], ["noov_fresh_after", "0"]]) {
      const t = new URLSearchParams(signed); t.set(k!, v!)
      const r = await post("/sign-in/email", { email, password: PW, oauth_query: t.toString() }, {})
      expect([k, r.status, (await r.json()).error]).toEqual([k, 400, "invalid_signature"])
    }
    // prompt=none: never UI. login_required without a session, consent_required when consent is missing.
    const warm = await signIn(A_HOST, email)
    for (const [jar, client, error] of [[undefined, nexus, "login_required"], [warm, consenting, "consent_required"]] as const) {
      const none = authorizeQs(client, pkce().challenge); none.set("prompt", "none")
      const r = await go(none, jar)
      expect(`${r.url!.origin}${r.url!.pathname}`).toBe(client.redirect)
      expect([r.url!.searchParams.get("error"), r.url!.searchParams.get("code")]).toEqual([error, null])
    }
    expect(await codeRows()).toBe(before)
  })

  test("password+TOTP: prompt=login and max_age=0 force a new local sign-in; auth_time is that sign-in and survives refresh; display/locales/acr do not error", async () => {
    const { email, id } = await mkUser("mfa")
    const warm = await signIn(A_HOST, email)
    const { otp, backup, verify } = await enrol(warm)
    expect((await verify).status).toBe(200)
    expect((await sessions(id)).map((s) => s.authMethod)).toEqual([null]) // the enrolment branch re-issues a null session
    const claims = JSON.stringify({ id_token: { auth_time: { essential: true } } })
    for (const [k, v, factor, code] of [["prompt", "login", "/two-factor/verify-totp", otp()], ["max_age", "0", "/two-factor/verify-backup-code", backup[0]!]]) {
      const { verifier, challenge } = pkce()
      const qs = authorizeQs(nexus, challenge); qs.set(k!, v!); qs.set("claims", claims)
      for (const [p, val] of [["display", "page"], ["ui_locales", "id"], ["claims_locales", "en"], ["acr_values", "urn:noov:test"]]) qs.set(p!, val!)
      const t0 = Date.now()
      const oauth_query = await loginQuery(qs, warm) // warm session: a code is never issued without signing in again
      expect(new URLSearchParams(oauth_query).get("noov_local")).toBe("1")
      const jar: Jar = {}
      expect((await (await post("/sign-in/email", { email, password: PW, oauth_query }, jar)).json()).twoFactorRedirect).toBe(true)
      const cb = await urlOf(await post(factor!, { code, oauth_query }, jar))
      coded(cb)
      const [s] = await sessions(id)
      expect([k, s!.authMethod, s!.createdAt.getTime() >= t0]).toEqual([k, "local", true])
      const t = await token(nexus, { grant_type: "authorization_code", code: cb.searchParams.get("code")!, redirect_uri: nexus.redirect, code_verifier: verifier, resource: AUD })
      expect(t.status).toBe(200)
      const authTime = Math.floor(s!.createdAt.getTime() / 1000)
      expect(decodeJwt(t.body.id_token).auth_time).toBe(authTime)
      const r = await token(nexus, { grant_type: "refresh_token", refresh_token: t.body.refresh_token, resource: AUD })
      expect(r.status).toBe(200)
      expect(decodeJwt(r.body.id_token).auth_time).toBe(authTime)
    }
  })

  test("sign-in v2 email code creates a fresh local session and resumes prompt=login", async () => {
    const { email, id } = await mkUser("email-code")
    await qa(`update "user" set "twoFactorEnabled"=true where id=$1`, [id])
    const port = PORT + 5000, base = `http://127.0.0.1:${port}`
    let code: string | undefined
    const ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string } } } } }
      if (b.Destination.ToAddresses[0] === email) code = /code is (\d{6})\./.exec(b.Content.Simple.Body.Text.Data)?.[1]
      return Response.json({ MessageId: "fixture" })
    } })
    const endpoint = `http://127.0.0.1:${ses.port}`
    const srv = Bun.spawn([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(),
      RUN_MIGRATIONS: "0", PORT: String(port), AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1",
      AWS_ENDPOINT_URL_SES_V2: endpoint, AWS_ENDPOINT_URL: endpoint, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" }, stdout: "ignore", stderr: "inherit" })
    try {
      for (let n = 0; ; n++) {
        if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) break
        if (n > 120 || srv.exitCode !== null) throw new Error("email-code server did not start")
        await Bun.sleep(100)
      }
      reqBase = base
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
      const oauth_query = await loginQuery(qs)
      expect((await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, {})).status).toBe(200)
      for (let i = 0; i < 40 && !code; i++) await Bun.sleep(50)
      expect(code).toMatch(/^\d{6}$/)
      const result = await post("/sign-in/email-otp", { email, otp: code, oauth_query }, {})
      expect((await sessions(id)).map((s) => s.authMethod)).toEqual(["local"])
      coded(await urlOf(result))
    } finally { reqBase = BASE; srv.kill(); ses.stop(true) }
  })

  const classifySession = async () => {
    // This is a route-classification proof only; no DB reads are needed for these paths.
    const previous = process.env.ISSUER
    process.env.ISSUER = ISSUER
    try { return (await import("../server/guards.ts")).sessionAuthMethod }
    finally { if (previous === undefined) delete process.env.ISSUER; else process.env.ISSUER = previous }
  }
  test("sign-in v2 passkey verification is local, but registration is not", async () => {
    const sessionAuthMethod = await classifySession()
    expect(await sessionAuthMethod({ path: "/passkey/verify-authentication" }, "fixture")).toBe("local")
    expect(await sessionAuthMethod({ path: "/passkey/verify-registration" }, "fixture")).toBeNull()
  })

  test("sign-in v2 social callbacks are not local (Google, Microsoft and Authentik)", async () => {
    const sessionAuthMethod = await classifySession()
    for (const path of ["/callback/:id", "/callback/google", "/callback/microsoft", "/callback/authentik"])
      expect(await sessionAuthMethod({ path }, "fixture")).toBeNull()
  })

  test("a session older than max_age signs in again; a satisfied max_age issues a code at once", async () => {
    const { email, id } = await mkUser("age")
    const warm = await signIn(A_HOST, email)
    const ok = authorizeQs(nexus, pkce().challenge); ok.set("max_age", "3600")
    coded((await go(ok, warm)).url!)
    await qa(`update session set "createdAt" = now() - interval '2 hours' where "userId" = $1`, [id])
    const aged = authorizeQs(nexus, pkce().challenge); aged.set("max_age", "3600")
    const oauth_query = await loginQuery(aged, warm)
    expect([new URLSearchParams(oauth_query).get("noov_local"), new URLSearchParams(oauth_query).get("noov_max_age")]).toEqual(["1", "3600"])
    coded(await urlOf(await post("/sign-in/email", { email, password: PW, oauth_query }, {})))
  })

  test("SSO and pre-release sessions (null authMethod): prompt=login and max_age=0 get login_required, no code, one attempt row each", async () => {
    const { email, id } = await mkUser("sso")
    const warm = await signIn(A_HOST, email)
    await qa(`update session set "authMethod" = null where "userId" = $1`, [id]) // a warm SSO / pre-release session
    const before = await codeRows(), since = await lastAudit()
    for (const [k, v] of [["prompt", "login"], ["max_age", "0"]]) {
      const qs = authorizeQs(nexus, pkce().challenge); qs.set(k!, v!)
      const oauth_query = await loginQuery(qs, warm)
      // The SSO callback's result: a new session, created after the request, with no local-credential evidence.
      const sso = await signIn(A_HOST, email)
      await qa(`update session set "authMethod" = null where "userId" = $1`, [id])
      refused(await urlOf(await post("/update-user", { name: "P24 sso", oauth_query }, sso)))
      // The warm session itself (created before the request) is refused the same way.
      refused(await urlOf(await post("/update-user", { name: "P24 sso", oauth_query }, warm)))
    }
    expect(await codeRows()).toBe(before)
    expect(await refusals(since)).toEqual([0, 1, 2, 3].map(() => ({ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: nexus.id })))
  })

  test("a cookie reissue (/update-user) during a pending prompt=login yields no code", async () => {
    const { email } = await mkUser("reissue")
    const warm = await signIn(A_HOST, email) // a real local session, but created before the request
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
    const oauth_query = await loginQuery(qs, warm)
    const before = await codeRows()
    refused(await urlOf(await post("/update-user", { name: "P24 reissue", oauth_query }, warm)))
    expect(await codeRows()).toBe(before)
  })

  test("pre-release signed queries, with or without planted noov_* keys, yield no code through sign-in, continue and consent", async () => {
    const { email, id } = await mkUser("legacy")
    const fields = (c: Client) => ({ response_type: "code", client_id: c.id, redirect_uri: c.redirect, scope: "openid", state: "st",
      code_challenge: pkce().challenge, code_challenge_method: "S256", resource: AUD })
    const planted = { noov_fresh_after: "0", noov_local: "0", noov_max_age: "99999",
      noov_mark: createHmac("sha256", env.BETTER_AUTH_SECRET!).update("x").digest("base64url") }
    const before = await codeRows(), since = await lastAudit()
    for (const extra of [{}, { prompt: "login" }, planted]) {
      refused(await urlOf(await post("/sign-in/email", { email, password: PW, oauth_query: await signLegacy({ ...fields(nexus), ...extra }) }, {})))
      const jar = await signIn(A_HOST, email)
      refused(await urlOf(await post("/oauth2/continue", { postLogin: true, oauth_query: await signLegacy({ ...fields(nexus), ...extra }) }, jar)))
      refused(await urlOf(await post("/oauth2/consent", { accept: true, oauth_query: await signLegacy({ ...fields(consenting), ...extra }) }, jar)), consenting)
    }
    expect(await codeRows()).toBe(before)
    expect((await refusals(since)).length).toBe(9)
    expect(new Set((await refusals(since)).map((r) => r.actor))).toEqual(new Set([`user:${id}`]))
  })

  test("valid resume through post-login sign-in, continue and consent verifies the mark with state present and absent", async () => {
    for (const withState of [true, false]) {
      const shape = (c: Client) => { const s = authorizeQs(c, pkce().challenge); if (!withState) s.delete("state"); return s }
      const { email } = await mkUser(withState ? "state" : "nostate")
      const viaSignIn = await urlOf(await post("/sign-in/email", { email, password: PW, oauth_query: await loginQuery(shape(nexus)) }, {}))
      coded(viaSignIn)
      expect(viaSignIn.searchParams.get("state")).toBe(withState ? "st" : null)
      const pending = await loginQuery(shape(nexus))
      const jar = await signIn(A_HOST, email)
      coded(await urlOf(await post("/oauth2/continue", { postLogin: true, oauth_query: pending }, jar)))
      const consent = await go(shape(consenting), jar)
      expect(consent.url!.pathname).toBe("/consent")
      expect(consent.url!.searchParams.get("noov_mark")).toBeTruthy()
      coded(await urlOf(await post("/oauth2/consent", { accept: true, oauth_query: consent.url!.search.slice(1) }, jar)), consenting)
    }
  })

  test("r1 B1: a satisfied max_age is rechecked at consent: Accept after the bound gets login_required, no code, no consent written", async () => {
    const { email, id } = await mkUser("consent-age")
    const jar = await signIn(A_HOST, email)
    const qs = authorizeQs(consenting, pkce().challenge); qs.set("max_age", "60")
    const consent = await go(qs, jar)
    expect(consent.url!.pathname).toBe("/consent")
    await qa(`update session set "createdAt" = now() - interval '61 seconds' where "userId" = $1`, [id])
    const [codes, rows, since] = [await codeRows(), await consentRows(id), await lastAudit()]
    refused(await urlOf(await post("/oauth2/consent", { accept: true, oauth_query: consent.url!.search.slice(1) }, jar)), consenting)
    expect([await codeRows(), await consentRows(id)]).toEqual([codes, rows])
    expect(await refusals(since)).toEqual([{ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: consenting.id }])
    // The offer carried the duration itself, never the provider's own max_age.
    expect([consent.url!.searchParams.get("max_age"), consent.url!.searchParams.get("noov_max_age"), consent.url!.searchParams.get("noov_local")]).toEqual([null, "60", null])
  })

  test("r1 B1: an old signed consent offer with no mark: Accept gets login_required, no code, no consent written, one row", async () => {
    const { email, id } = await mkUser("consent-legacy")
    const jar = await signIn(A_HOST, email)
    const old = await signLegacy({ response_type: "code", client_id: consenting.id, redirect_uri: consenting.redirect, scope: "openid", state: "st",
      code_challenge: pkce().challenge, code_challenge_method: "S256", resource: AUD })
    const [codes, rows, since] = [await codeRows(), await consentRows(id), await lastAudit()]
    refused(await urlOf(await post("/oauth2/consent", { accept: true, oauth_query: old }, jar)), consenting)
    expect([await codeRows(), await consentRows(id)]).toEqual([codes, rows])
    expect(await refusals(since)).toEqual([{ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: consenting.id }])
  })

  test("wire checks: duplicated bound keys (GET and form POST), unsupported response_mode and a redirect_uri that changes under parsing are refused", async () => {
    const { email } = await mkUser("wire")
    const jar = await signIn(A_HOST, email)
    const before = await codeRows()
    for (const method of ["GET", "POST"]) {
      const cc = authorizeQs(nexus, pkce().challenge); cc.append("code_challenge", pkce().challenge)
      const a = await go(cc, jar, method)
      expect([method, `${a.url!.origin}${a.url!.pathname}`]).toEqual([method, nexus.redirect])
      expect([a.url!.searchParams.get("error"), a.url!.searchParams.get("state"), a.url!.searchParams.get("iss"), a.url!.searchParams.get("code")])
        .toEqual(["invalid_request", "st", ISSUER, null])
      const ru = authorizeQs(nexus, pkce().challenge); ru.append("redirect_uri", nexus.redirect)
      const b = await go(ru, jar, method)
      expect([method, b.url!.pathname.endsWith("/error"), b.url!.searchParams.get("error"), b.url!.href.startsWith(nexus.redirect)]).toEqual([method, true, "invalid_request", false])
      for (const modes of [["fragment"], ["form_post"], ["query", "query"]]) {
        const rm = authorizeQs(nexus, pkce().challenge); for (const m of modes) rm.append("response_mode", m)
        const c = await go(rm, jar, method)
        expect([method, modes, c.status, c.url, JSON.parse(c.body).error]).toEqual([method, modes, 400, undefined, "invalid_request"])
      }
    }
    const tab = authorizeQs(nexus, pkce().challenge); tab.set("redirect_uri", `${nexus.redirect}\t`)
    for (const j of [undefined, jar]) expect((await go(tab, j)).status).toBe(400)
    expect(await codeRows()).toBe(before)
    const ok = authorizeQs(nexus, pkce().challenge); ok.set("response_mode", "query")
    coded((await go(ok, jar)).url!)
  })

  test("authMethod is server-written: /update-session cannot set it; TOTP enrolment verify is null even with a two-factor cookie", async () => {
    const { email, id } = await mkUser("input")
    const jar = await signIn(A_HOST, email)
    await qa(`update session set "authMethod" = null where "userId" = $1`, [id])
    const r = await post("/update-session", { authMethod: "local" }, jar)
    expect(r.status).not.toBe(200)
    expect((await sessions(id)).map((s) => s.authMethod)).toEqual([null])
    // Enrolment on a warm SSO session, resuming a pending prompt=login: null session, no code. Then the same with a real
    // signed two-factor cookie (from another user's pending password sign-in) also on the request.
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
    const before = await codeRows()
    const first = await enrol(jar, { oauth_query: await loginQuery(qs, jar) })
    refused(await urlOf(await first.verify))
    expect((await sessions(id)).map((s) => s.authMethod)).toEqual([null])
    const pending: Jar = {}
    expect((await (await post("/sign-in/email", { email, password: PW }, pending)).json()).twoFactorRedirect).toBe(true)
    const twoFactor = Object.keys(pending).find((k) => k.endsWith("two_factor") && pending[k])
    expect(twoFactor).toBeTruthy()
    const other = await mkUser("input2")
    const ssoJar = await signIn(A_HOST, other.email)
    await qa(`update session set "authMethod" = null where "userId" = $1`, [other.id])
    const qs2 = authorizeQs(nexus, pkce().challenge); qs2.set("prompt", "login")
    const oauth_query = await loginQuery(qs2, ssoJar)
    ssoJar[twoFactor!] = pending[twoFactor!]!
    const second = await enrol(ssoJar, { oauth_query })
    refused(await urlOf(await second.verify))
    expect((await sessions(other.id)).map((s) => s.authMethod)).toEqual([null])
    expect(await codeRows()).toBe(before)
  })
  // ---- review r1 fix round -----------------------------------------------------------------------------------------
  const ageMs = (uid: string, ms: number) => qa(`update session set "createdAt" = now() - ($2::int * interval '1 millisecond') where "userId" = $1`, [uid, ms])
  const codeQuery = async (code: string) => JSON.parse((await q(`select value from verification where identifier = $1`,
    [createHash("sha256").update(code).digest("base64url")]))[0].value).query as Record<string, string | undefined>
  const legacy = (c: Client) => signLegacy({ response_type: "code", client_id: c.id, redirect_uri: c.redirect, scope: "openid", state: "st",
    code_challenge: pkce().challenge, code_challenge_method: "S256", resource: AUD })
  const stamps = (uid: string) => q(`select id, "createdAt", "updatedAt", "expiresAt" from session where "userId"=$1 order by id`, [uid])
  const renewed = (r: Response) => r.headers.getSetCookie().some((c) => /session_token=/.test(c))

  test("r1 B2/CR2: max_age is decided once, by the guard, without a margin: just inside gets a code with no requirement; just past gets a login offer without max_age", async () => {
    const { email, id } = await mkUser("bound")
    const jar = await signIn(A_HOST, email)
    await ageMs(id, 59_500) // inside 60 s: the old 1 s margin recorded a local requirement here, then the provider issued a code anyway
    const { verifier, challenge } = pkce()
    const inside = authorizeQs(nexus, challenge); inside.set("max_age", "60")
    const url = (await go(inside, jar)).url!
    coded(url)
    const stored = await codeQuery(url.searchParams.get("code")!)
    expect([stored.noov_local, stored.noov_fresh_after, stored.max_age, stored.noov_max_age]).toEqual([undefined, undefined, undefined, "60"])
    // auth_time does not depend on the provider seeing max_age: the ID token takes it from the code (OIDC Core: REQUIRED).
    const t = await token(nexus, { grant_type: "authorization_code", code: url.searchParams.get("code")!, redirect_uri: nexus.redirect, code_verifier: verifier, resource: AUD })
    expect(decodeJwt(t.body.id_token).auth_time).toBe(Math.floor((await sessions(id))[0]!.createdAt.getTime() / 1000))
    await ageMs(id, 60_500) // just past: the provider never sees max_age, so it cannot later weaken or drop the requirement
    const past = authorizeQs(nexus, pkce().challenge); past.set("max_age", "60")
    const offer = new URLSearchParams(await loginQuery(past, jar))
    expect([offer.get("noov_local"), offer.get("noov_max_age"), offer.get("max_age"), offer.get("prompt")]).toEqual(["1", "60", null, "login"])
    coded(await urlOf(await post("/sign-in/email", { email, password: PW, oauth_query: offer.toString() }, {})))
  })

  test("r2 B1: a satisfied max_age is held at code issuance: a provider delayed past the bound gets login_required, no code, one row", async () => {
    const { email, id } = await mkUser("delay")
    const jar = await signIn(A_HOST, email)
    // The provider reads oauthResource after the guard returned; hold it for 3 s so the code insert lands past the bound.
    const blocker = await db.connect()
    try {
      await blocker.query(`begin`)
      await blocker.query(`lock table "oauthResource" in access exclusive mode`)
      await ageMs(id, 58_500)
      const [codes, since] = [await codeRows(), await lastAudit()]
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("max_age", "60")
      const t0 = Date.now(), pending = go(qs, jar)
      await Bun.sleep(3000)
      await blocker.query(`rollback`)
      const r = await pending
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2900)
      refused(r.url!)
      expect(await codeRows()).toBe(codes)
      expect(await refusals(since)).toEqual([{ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: nexus.id }])
    } finally { await blocker.query(`rollback`).catch(() => {}); blocker.release() }
  })

  test("r2 B2: prompt is a token set: a repeated `none` with an unmet max_age is refused with one row (signed in and not), never a code", async () => {
    const { email, id } = await mkUser("none-set")
    const jar = await signIn(A_HOST, email)
    await ageMs(id, 120_000)
    const [codes, since] = [await codeRows(), await lastAudit()]
    for (const j of [jar, undefined]) {
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "none none"); qs.set("max_age", "60")
      refused((await go(qs, j)).url!)
    }
    expect(await codeRows()).toBe(codes)
    expect(await refusals(since)).toEqual([`user:${id}`, "anonymous"].map((actor) => ({ actor, operation: "oauth.denied.login_required", row_id: nexus.id })))
  })

  test("r2 N1: a present prompt with no tokens stays invalid_request under an unmet max_age; an omitted prompt still gets the login page", async () => {
    for (const prompt of ["", "  "]) {
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", prompt); qs.set("max_age", "0")
      const url = (await go(qs)).url!
      expect([prompt, `${url.origin}${url.pathname}`, url.searchParams.get("error"), url.searchParams.get("code")]).toEqual([prompt, nexus.redirect, "invalid_request", null])
    }
    const plain = authorizeQs(nexus, pkce().challenge); plain.set("max_age", "0")
    expect((await go(plain)).url!.pathname).toBe("/sign-in")
  })

  // Contract guard only: the old code also got 401 here (the provider's middleware). The transient read-fault path (hook
  // read null, middleware retry resolves) is closed by the hook's unconditional 401 and is not fault-injected here.
  test("r2 B3: a verified Accept with no resolved session gets 401: no consent row, no code", async () => {
    const { email, id } = await mkUser("consent-nosession")
    const jar = await signIn(A_HOST, email)
    const consent = await go(authorizeQs(consenting, pkce().challenge), jar)
    expect(consent.url!.pathname).toBe("/consent")
    const [codes, rows] = [await codeRows(), await consentRows(id)]
    const r = await post("/oauth2/consent", { accept: true, oauth_query: consent.url!.search.slice(1) }, {})
    expect([r.status, await r.json()]).toEqual([401, { message: "Unauthorized", code: "UNAUTHORIZED" }])
    expect([await codeRows(), await consentRows(id)]).toEqual([codes, rows])
    // r5 (R3-N1): an expired session cookie gets the same 401 and, as on the provider's own path, the cookie is cleared.
    const sid = (await sessions(id))[0]!.id
    await qa(`update session set "expiresAt"=now()-interval '1 second' where id=$1`, [sid])
    const x = await post("/oauth2/consent", { accept: true, oauth_query: consent.url!.search.slice(1) }, { ...jar })
    const cleared = x.headers.getSetCookie().find((s) => s.startsWith(`${sessionCookie(jar)}=`))
    expect([x.status, await x.json(), /max-age=0/i.test(cleared ?? "")]).toEqual([401, { message: "Unauthorized", code: "UNAUTHORIZED" }, true])
    expect([await codeRows(), await consentRows(id)]).toEqual([codes, rows])
  })

  test("r3 R2-B1: the code insert itself holds max_age: an insert that waits past the bound gets login_required, no code, one row", async () => {
    const { email, id } = await mkUser("insert-wait")
    const jar = await signIn(A_HOST, email)
    // Block only writes to the verification table (SHARE conflicts with INSERT, not SELECT). The hook issues its conditional
    // insert only after its own JSON policy read, so a blocked code insert proves every app check admitted it; the refusal is
    // the statement's own deadline. r4 N3: the state carries a NUL (survives %00) that SQL JSON extraction cannot de-escape;
    // the deadline must refuse it late and the controls below must still issue a code with it fresh.
    const blocker = await db.connect()
    let pending: Promise<Awaited<ReturnType<typeof go>>> | undefined
    try {
      await blocker.query(`begin`)
      const { rows: [{ pid }] } = await blocker.query<{ pid: number }>(`select pg_backend_pid() pid`)
      await blocker.query(`lock table verification in share mode`)
      await ageMs(id, 57_000)
      const [codes, since] = [await codeRows(), await lastAudit()]
      const qs = authorizeQs(nexus, pkce().challenge, "st\u0000x"); qs.set("max_age", "60")
      pending = go(qs, jar)
      void pending.catch(() => {})
      const waitUntil = performance.now() + 2_500
      while (!(await q(`select 1 from pg_stat_activity where datname=current_database()
        and $1=any(pg_blocking_pids(pid)) and query like 'insert into verification%'`, [pid])).length) {
        if (performance.now() >= waitUntil) throw new Error("the code insert did not reach the locked verification table")
        await Bun.sleep(25)
      }
      await Bun.sleep(3_500) // now past the 60 s bound, with the insert still waiting
      await blocker.query(`rollback`)
      const r = await pending
      refused(r.url!)
      expect(await codeRows()).toBe(codes)
      expect(await refusals(since)).toEqual([{ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: nexus.id }])
      // Controls inside the bound, no wait: a plain limit, huge ones String() writes in exponent form (r4 N1) with and without
      // a decimal mantissa, and the NUL-bearing state (r4 N3: a fresh request is never refused for unrelated query text).
      await ageMs(id, 1_000)
      for (const [maxAge, stored, state] of [["60", "60", "st"], ["1000000000000000000000", "1e+21", "st"], ["1100000000000000000000", "1.1e+21", "st"], ["60", "60", "st\u0000x"]]) {
        const ok = authorizeQs(nexus, pkce().challenge, state); ok.set("max_age", maxAge!)
        const url = (await go(ok, jar)).url!
        coded(url)
        expect([url.searchParams.get("state"), (await codeQuery(url.searchParams.get("code")!)).noov_max_age]).toEqual([state, stored])
      }
    } finally { await blocker.query(`rollback`).catch(() => {}); blocker.release(); await pending?.catch(() => {}) }
  })

  test("r5 R2-B1: a code row admitted in time but written past the bound is rolled back: login_required, no code, one row", async () => {
    const { email, id } = await mkUser("write-wait")
    const jar = await signIn(A_HOST, email)
    // Test-only BEFORE INSERT row trigger: runs after the insert's WHERE admitted the row and before the heap write, so it
    // stands in for any wait inside the write (buffer, extension lock). Only rows whose state is the marker sleep. A
    // sequence counts trigger runs (nextval survives the rollback), proving the late row passed WHERE. r7 N1: fixture DDL is
    // one statement batch inside the try, so a setup failure still reaches the drops.
    const hits = async () => Number((await q(`select last_value, is_called from p24_slow_code_hits`)).map((r) => r.is_called ? r.last_value : 0)[0])
    try {
      await q(`create sequence if not exists p24_slow_code_hits;
        create or replace function p24_slow_code_fn() returns trigger language plpgsql security definer as $$
          begin if position('"st-slow"' in NEW.value) > 0 then perform nextval('p24_slow_code_hits'), pg_sleep(4); end if; return NEW; end $$;
        create trigger p24_slow_code before insert on verification for each row execute function p24_slow_code_fn()`)
      await ageMs(id, 57_000) // admitted by WHERE (57 s < 60 s), checked again in RETURNING at ~61 s
      const [codes, since] = [await codeRows(), await lastAudit()]
      const late = authorizeQs(nexus, pkce().challenge, "st-slow"); late.set("max_age", "60")
      const before = await hits()
      refused((await go(late, jar)).url!)
      expect(await hits()).toBe(before + 1)
      expect(await codeRows()).toBe(codes)
      expect(await refusals(since)).toEqual([{ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: nexus.id }])
      // Same slow write inside the bound: the code is stored and issued.
      await ageMs(id, 1_000)
      const ok = authorizeQs(nexus, pkce().challenge, "st-slow"); ok.set("max_age", "60")
      const url = (await go(ok, jar)).url!
      coded(url)
      expect((await codeQuery(url.searchParams.get("code")!)).noov_max_age).toBe("60")
    } finally {
      await q(`drop trigger if exists p24_slow_code on verification; drop function if exists p24_slow_code_fn(); drop sequence if exists p24_slow_code_hits`)
    }
  }, 30_000)

  test("r6 M1/M2: a code insert whose connection fails or errors answers an error, keeps the server up and never reuses that connection", async () => {
    const { email, id } = await mkUser("write-fail")
    const jar = await signIn(A_HOST, email)
    // Test-only trigger: records the inserting backend's pid (setval survives rollback), then either raises (st-raise) or
    // sleeps so the test can terminate that backend mid-statement (st-kill).
    const pidOf = async () => Number((await q(`select last_value, is_called from p24_fail_pid`)).map((r) => r.is_called ? r.last_value : 0)[0])
    const alive = (pid: number) => q(`select 1 from pg_stat_activity where pid=$1`, [pid]).then((r) => r.length > 0)
    let pending: ReturnType<typeof go> | undefined
    try {
      await q(`create sequence if not exists p24_fail_pid;
        create or replace function p24_fail_code_fn() returns trigger language plpgsql security definer as $$
          begin
            if position('"st-raise"' in NEW.value) > 0 then perform setval('p24_fail_pid', pg_backend_pid()); raise exception 'p24 forced'; end if;
            if position('"st-kill"' in NEW.value) > 0 then perform setval('p24_fail_pid', pg_backend_pid()), pg_sleep(10); end if;
            return NEW;
          end $$;
        create trigger p24_fail_code before insert on verification for each row execute function p24_fail_code_fn()`)
      await ageMs(id, 1_000)
      const [codes, since] = [await codeRows(), await lastAudit()]
      // M2: a failed statement ends the transaction's connection (released with the error), it is not pooled again.
      const raised = authorizeQs(nexus, pkce().challenge, "st-raise"); raised.set("max_age", "60")
      const a = await go(raised, jar)
      expect([a.status, a.url?.searchParams.get("code") ?? null]).toEqual([500, null])
      const raisedPid = await pidOf()
      expect(raisedPid).toBeGreaterThan(0)
      const gone = performance.now() + 2_000
      while (await alive(raisedPid)) { if (performance.now() > gone) throw new Error("the failed connection was pooled again"); await Bun.sleep(25) }
      // M1: the backend dies mid-insert; the request fails, the process stays up.
      const killed = authorizeQs(nexus, pkce().challenge, "st-kill"); killed.set("max_age", "60")
      pending = go(killed, jar)
      void pending.catch(() => {})
      const until = performance.now() + 3_000
      while ((await pidOf()) === raisedPid) { if (performance.now() > until) throw new Error("the insert did not reach the trigger"); await Bun.sleep(25) }
      expect(await q(`select pg_terminate_backend($1) t`, [await pidOf()])).toEqual([{ t: true }])
      const b = await pending
      expect([b.status, b.url?.searchParams.get("code") ?? null]).toEqual([500, null])
      // Neither failure stored a code or was recorded as a freshness refusal.
      expect([await codeRows(), await refusals(since)]).toEqual([codes, []])
      // The server still answers: a fresh request issues a code.
      const ok = authorizeQs(nexus, pkce().challenge); ok.set("max_age", "60")
      coded((await go(ok, jar)).url!)
    } finally {
      await pending?.catch(() => {})
      await q(`drop trigger if exists p24_fail_code on verification; drop function if exists p24_fail_code_fn(); drop sequence if exists p24_fail_pid`)
    }
  }, 30_000)

  test("r1 B4: a POST authorize must be exactly form-encoded; JSON and look-alike media types are refused before the provider, also on the alias", async () => {
    const { email } = await mkUser("media")
    const jar = await signIn(A_HOST, email)
    const fields = Object.fromEntries(authorizeQs(nexus, pkce().challenge))
    const jsonBody = JSON.stringify({ ...fields, max_age: 0 }) // a numeric max_age only a JSON body could carry
    const [codes, since] = [await codeRows(), await lastAudit()]
    for (const [prefix, type, body] of [
      ["/api/auth", "application/x-www-form-urlencoded+json", jsonBody], // better-call: "contains" the form type, then parses JSON
      ["/auth", "application/x-www-form-urlencoded+json", jsonBody],
      ["/api/auth", "application/json", jsonBody],
      ["/api/auth", "text/plain", new URLSearchParams(fields).toString()],
      ["/api/auth", "multipart/form-data; boundary=x", "--x--"],
      ["/api/auth", null, new Blob([new URLSearchParams(fields).toString()])],
    ] as const) {
      const r = await req(A_HOST, `${prefix}/oauth2/authorize`, { method: "POST", jar, body,
        headers: { ...(type && { "content-type": type }), origin: `http://${A_HOST}`, accept: "application/json" } })
      expect([prefix, type, r.status, r.headers.get("location"), (await r.text()).includes("unsupported media type")]).toEqual([prefix, type, 400, null, true])
    }
    expect([await codeRows(), await lastAudit()]).toEqual([codes, since])
    for (const type of ["application/x-www-form-urlencoded; charset=UTF-8", "Application/X-WWW-Form-Urlencoded"]) {
      const r = await req(A_HOST, "/api/auth/oauth2/authorize", { method: "POST", jar, body: authorizeQs(nexus, pkce().challenge),
        headers: { "content-type": type, origin: `http://${A_HOST}`, accept: "application/json" } })
      coded(await urlOf(r))
    }
  })

  test("CR1: a trusted device skips TOTP, so an enrolled user's password-only session never satisfies a forced local sign-in", async () => {
    const { email, id } = await mkUser("trust")
    const warm = await signIn(A_HOST, email)
    const { otp, verify } = await enrol(warm)
    expect((await verify).status).toBe(200)
    // A trust_device cookie, minted as a direct API caller can: verify-totp with trustDevice in the sign-in branch.
    const device: Jar = {}
    expect((await (await post("/sign-in/email", { email, password: PW }, device)).json()).twoFactorRedirect).toBe(true)
    expect((await post("/two-factor/verify-totp", { code: otp(), trustDevice: true }, device)).status).toBe(200)
    const trust = Object.keys(device).find((k) => k.endsWith("trust_device"))!
    expect(trust).toBeTruthy()
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
    const oauth_query = await loginQuery(qs, warm)
    const [codes, since] = [await codeRows(), await lastAudit()]
    refused(await urlOf(await post("/sign-in/email", { email, password: PW, oauth_query }, { [trust]: device[trust]! })))
    expect(await codeRows()).toBe(codes)
    expect(await refusals(since)).toEqual([{ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: nexus.id }])
    // Password plus TOTP, no trusted device: still satisfied.
    const fresh: Jar = {}
    expect((await (await post("/sign-in/email", { email, password: PW, oauth_query }, fresh)).json()).twoFactorRedirect).toBe(true)
    coded(await urlOf(await post("/two-factor/verify-totp", { code: otp(), oauth_query }, fresh)))
  })

  test("r1 B3: the session-cookie check parses like better-call: an empty value, a stale value or a spaced name is still a cookie; none labels a session local", async () => {
    const u2 = await mkUser("cookie-mfa")
    const w2 = await signIn(A_HOST, u2.email)
    const { otp, verify } = await enrol(w2)
    expect((await verify).status).toBe(200)
    const name = Object.keys(w2).find((k) => k.endsWith("session_token"))!
    /** A pending password sign-in of the enrolled user: a real signed two-factor cookie and nothing else. */
    const pendingTwoFactor = async () => {
      const p: Jar = {}
      expect((await (await post("/sign-in/email", { email: u2.email, password: PW }, p)).json()).twoFactorRedirect).toBe(true)
      expect(Object.keys(p).some((k) => k.endsWith("session_token"))).toBe(false) // the jar drops the expired cookie, as a browser does
      return p
    }
    const forced = async (j?: Jar) => { const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login"); return loginQuery(qs, j) }
    const codes = await codeRows()
    // Empty and stale session-cookie values beside the two-factor cookie: the verify runs the sign-in branch, labelled null.
    for (const value of ["", "stale.value"]) {
      const j = { ...await pendingTwoFactor(), [name]: value }
      refused(await urlOf(await post("/two-factor/verify-totp", { code: otp(), oauth_query: await forced() }, j)))
    }
    // Mid-enrolment on a warm SSO session, its cookie sent as `name =value` (better-call trims the name, so this is the
    // live-session enrolment branch), plus the other user's signed two-factor cookie: the replacement session is null.
    const u1 = await mkUser("cookie-enrol")
    const w1 = await signIn(A_HOST, u1.email)
    await qa(`update session set "authMethod" = null where "userId" = $1`, [u1.id])
    const oauth_query = await forced(w1)
    const started = await post("/two-factor/enable", { password: PW }, w1)
    expect(started.status).toBe(200)
    const enrolOtp = totp((await started.json()).totpURI)
    const spaced: Jar = { ...await pendingTwoFactor(), [`${name} `]: w1[name]! }
    refused(await urlOf(await post("/two-factor/verify-totp", { code: enrolOtp(), oauth_query }, spaced)))
    expect((await sessions(u1.id)).map((s) => s.authMethod)).toEqual([null])
    expect(await codeRows()).toBe(codes)
  })

  test("r1 M1: no rolling refresh inside authorize, continue or consent: a refresh-due session gets the login page, each refusal is logged once, the session is untouched", async () => {
    const { email, id } = await mkUser("refresh")
    const jar = await signIn(A_HOST, email)
    // Past updateAge (1 day), inside expiresIn: any session lookup that may renew rewrites both columns and sets a cookie.
    await qa(`update session set "updatedAt" = now() - interval '2 days', "expiresAt" = now() + interval '5 days' where "userId"=$1`, [id])
    const s0 = await stamps(id)
    const since = await lastAudit()
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
    const r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    expect([r.status, renewed(r)]).toEqual([200, false])
    const login = new URL((await r.json()).url, `http://${A_HOST}`)
    expect([login.pathname, login.searchParams.get("noov_local")]).toEqual(["/sign-in", "1"])
    expect(await refusals(since)).toEqual([])
    for (const [path, body, c] of [["/oauth2/continue", { postLogin: true }, nexus], ["/oauth2/consent", { accept: true }, consenting]] as const) {
      const at = await lastAudit()
      const res = await post(path, { ...body, oauth_query: await legacy(c) }, jar)
      expect([path, renewed(res)]).toEqual([path, false])
      refused(await urlOf(res), c)
      expect([path, (await refusals(at)).length]).toEqual([path, 1])
    }
    expect(await stamps(id)).toEqual(s0)
  })

  test("r1 M3: freshness denials are recorded: direct prompt=none past max_age (signed in or not); never for an unvalidated client or redirect, or an unverified offer; actor = the decision session", async () => {
    const a = await mkUser("none-age")
    const jar = await signIn(A_HOST, a.email)
    await ageMs(a.id, 120_000)
    const none = (set: Record<string, string> = {}) => {
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "none"); qs.set("max_age", "60")
      for (const [k, v] of Object.entries(set)) qs.set(k, v)
      return qs
    }
    const since = await lastAudit()
    for (const j of [jar, undefined]) refused((await go(none(), j)).url!)
    expect(await refusals(since)).toEqual([`user:${a.id}`, "anonymous"].map((actor) => ({ actor, operation: "oauth.denied.login_required", row_id: nexus.id })))
    const after = await lastAudit()
    for (const set of [{ redirect_uri: "https://evil.test/cb" }, { client_id: "p24-unknown" }]) expect((await go(none(set), jar)).status).toBe(400)
    const offer = new URLSearchParams(await loginQuery(authorizeQs(consenting, pkce().challenge))); offer.set("noov_local", "0")
    for (const [path, body] of [["/oauth2/consent", { accept: true }], ["/oauth2/continue", { postLogin: true }]] as const) {
      const r = await post(path, { ...body, oauth_query: offer.toString() }, jar)
      expect([path, r.status, (await r.json()).error]).toEqual([path, 400, "invalid_signature"])
    }
    expect(await refusals(after)).toEqual([])
    // Switched account: the request carries A's session and signs in as B; the refusal names B, whose session was judged.
    const b = await mkUser("none-switch")
    refused(await urlOf(await post("/sign-in/email", { email: b.email, password: PW, oauth_query: await legacy(nexus) }, { ...jar })))
    expect(await refusals(after)).toEqual([{ actor: `user:${b.id}`, operation: "oauth.denied.login_required", row_id: nexus.id }])
  })

  test("r1 N1: Back to the app sends only a verified offer to its registered callback (login_required, state, iss); anything else stays at Auth", async () => {
    const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
    const signed = await loginQuery(qs)
    const since = await lastAudit()
    const back = (query: string) => req(A_HOST, `/v1/sign-in/cancel?${query}`, { headers: { accept: "text/html" } })
    const r = await back(signed)
    expect([r.status, r.headers.get("cache-control")]).toEqual([303, "no-store"])
    const to = new URL(r.headers.get("location")!)
    expect(`${to.origin}${to.pathname}`).toBe(nexus.redirect)
    expect([to.searchParams.get("error"), to.searchParams.get("state"), to.searchParams.get("iss"), to.searchParams.get("code")]).toEqual(["login_required", "st", ISSUER, null])
    const tampered = new URLSearchParams(signed); tampered.set("redirect_uri", "https://evil.test/cb")
    for (const bad of [tampered.toString(), "", new URLSearchParams({ client_id: nexus.id, redirect_uri: nexus.redirect, state: "st" }).toString()]) {
      const x = await back(bad)
      expect([x.status, x.headers.get("location")]).toEqual([400, null])
    }
    expect(await lastAudit()).toBe(since)
  })

  test("r1 B2 + review gap: the real SSO callback (generic provider, local upstream) leaves a null session; prompt=login and an overflowing max_age get login_required, a plain request a code", async () => {
    const UP = PORT + 4300, port = PORT + 4200, base = `http://127.0.0.1:${port}`, upstream = `http://127.0.0.1:${UP}`
    const sub = `p24-up-${randomBytes(4).toString("hex")}`
    const { email, id } = await mkUser("sso-real")
    await qa(`update "user" set "emailVerified" = true where id = $1`, [id])
    // Federated accounts are linked explicitly (implicit linking is off): the account row the callback looks up.
    await qa(`insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1, $2, 'authentik', $3, now(), now())`,
      [randomBytes(8).toString("hex"), sub, id])
    const up = Bun.serve({ port: UP, hostname: "127.0.0.1", fetch: (r) => {
      const p = new URL(r.url).pathname
      if (p === "/.well-known/openid-configuration") return Response.json({ issuer: upstream, authorization_endpoint: `${upstream}/authorize`,
        token_endpoint: `${upstream}/token`, userinfo_endpoint: `${upstream}/userinfo` })
      if (p === "/token") return Response.json({ access_token: "p24-upstream-at", token_type: "Bearer", expires_in: 300 })
      if (p === "/userinfo") return Response.json({ id: sub, sub, email, email_verified: true, name: "P24 sso-real" })
      return new Response("not found", { status: 404 })
    } })
    const sso = Bun.spawn([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(),
      RUN_MIGRATIONS: "0", PORT: String(port), AUTHENTIK_ISSUER: upstream, AUTHENTIK_CLIENT_ID: "p24-upstream", AUTHENTIK_CLIENT_SECRET: "p24-upstream-secret" },
      stdout: "ignore", stderr: "inherit" })
    try {
      for (let n = 0; ; n++) {
        if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) break
        if (n > 120 || sso.exitCode !== null) throw new Error("SSO server did not start")
        await Bun.sleep(100)
      }
      reqBase = base
      /** The login page's SSO button with the signed query, the upstream's code, then the real callback. */
      const viaSso = async (oauth_query: string) => {
        const jar: Jar = {}
        const start = await post("/sign-in/social", { provider: "authentik", callbackURL: `/api/auth/oauth2/authorize?${oauth_query}`, oauth_query }, jar)
        expect(start.status).toBe(200)
        const authz = new URL((await start.json()).url)
        expect(`${authz.origin}${authz.pathname}`).toBe(`${upstream}/authorize`)
        // The browser's top-level navigation back from the upstream: the answer is the Navigate response's Location.
        const cb = await req(A_HOST, `/api/auth/callback/authentik?code=p24-upstream-code&state=${encodeURIComponent(authz.searchParams.get("state")!)}`,
          { jar, headers: { accept: "text/html", "sec-fetch-mode": "navigate" } })
        expect([cb.status, !!cb.headers.get("location")]).toEqual([302, true])
        return new URL(cb.headers.get("location")!, `http://${A_HOST}`)
      }
      const [codes, since] = [await codeRows(), await lastAudit()]
      const huge = authorizeQs(nexus, pkce().challenge); huge.set("max_age", `1${"0".repeat(308)}`) // x1000 overflows to Infinity
      const login = authorizeQs(nexus, pkce().challenge); login.set("prompt", "login")
      for (const qs of [login, huge]) {
        const offer = await loginQuery(qs)
        refused(await viaSso(offer))
        expect(new URLSearchParams(offer).get("noov_local")).toBe("1")
      }
      expect((await sessions(id)).map((s) => s.authMethod)).toEqual([null, null])
      expect(await codeRows()).toBe(codes)
      expect(await refusals(since)).toEqual([0, 1].map(() => ({ actor: `user:${id}`, operation: "oauth.denied.login_required", row_id: nexus.id })))
      coded(await viaSso(await loginQuery(authorizeQs(nexus, pkce().challenge)))) // control: the same callback completes a plain request
    } finally { reqBase = BASE; sso.kill(); up.stop(true) }
  })
})
