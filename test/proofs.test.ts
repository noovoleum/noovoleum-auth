// Contract §15 spike proofs P1..P7 against a real server + Postgres. Run: `bun run proofs`.
// Starts PROOFS_PG_IMAGE (default postgres:18) on a unique port and the built server; removes both afterwards.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign as signDer } from "node:crypto"
import { connect, createServer } from "node:net"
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
const PG_IMAGE = process.env.PROOFS_PG_IMAGE ?? "postgres:18"
const claimedPorts = new Set<number>()
// The probe binds the wildcard address exactly as the server does (":::port"): a 127.0.0.1-only probe passes for a port another
// process holds it on IPv6 (an ipv6Only or [::1]-specific holder), and the server then dies with EADDRINUSE (seen in whole-file
// runs; spawnServer now reports it).
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
const portBase = Number(process.env.PROOFS_PORT_BASE ?? "0")
let nextAssignedPort = portBase
const freePort = async (): Promise<number> => {
  for (let attempt = 0, last = ""; ; attempt++) {
    const candidate = portBase ? nextAssignedPort++ : 0
    const port = await new Promise<number>((resolvePort) => {
      const listener = createServer()
      listener.once("error", (e) => { last = String((e as NodeJS.ErrnoException).code ?? e); resolvePort(0) })
      listener.listen(candidate, () => {
        const address = listener.address()
        listener.close(() => resolvePort(typeof address === "object" && address ? address.port : 0))
      })
    })
    if (port && !claimedPorts.has(port)) {
      claimedPorts.add(port)
      return port
    }
    if (attempt >= 50) throw new Error(`freePort: no bindable port after 50 attempts (last error: ${last || "none"})`)
    await Bun.sleep(10)
  }
}
const PG_PORT = await freePort()
const PORT = await freePort()
const REG_PORT = await freePort()
const MAIN_SETUP_PORT = await freePort()
const REG_SOURCE = `https://registry.test:${REG_PORT}/.well-known/permissions.json`
const PROOF_TMP = resolve(process.env.TMPDIR ?? tmpdir())
const REG_DIR = `${PROOF_TMP}/noov-registry-${REG_PORT}`
let registryServer: ReturnType<typeof Bun.spawn> | undefined
const registryMode = (mode: string, body: unknown) => Bun.write(`${REG_DIR}/mode.json`,JSON.stringify({mode,body}))
const PGC = `noov-proofs-pg-${process.pid}-${PG_PORT}`
const PRIVATE = `http://127.0.0.1:${MAIN_SETUP_PORT}`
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
  ALLOWED_HOSTS: `auth.localhost:${PORT},a.localhost:${PORT},b.localhost:${PORT}`, BASE_PROTOCOL: "https", AUDIT_SINKS: "", OUTBOX_WORKER: "off", OUTBOX_DETECTIONS: "off",
  // The main server has no mail sender, whatever the shell exports; lanes that need one set it.
  SETUP_PORT: "0", BOOTSTRAP_EMAIL: "", AUTH_EMAIL_FROM: "", COOKIE_DOMAIN: "localhost", ADMIN_EMAIL: "admin@noov.test", DB_POOL_MAX: "2", APP_DB_ROLE: APP_ROLE, ALLOW_DB_OWNER: "0", REGISTRY_REFRESH: "off",
}
const appUrl = () => env.DATABASE_URL!.replace(/\/\/[^@]+@/, `//${APP_ROLE}:${APP_ROLE}-pw@`)
const sh = async (cmd: string[], extra: Record<string, string | undefined> = {}) => {
  const p = Bun.spawn(cmd, { env: Object.fromEntries(Object.entries({ ...env, ...extra }).filter((e): e is [string, string] => e[1] !== undefined)), stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code !== 0) throw new Error(`${cmd.join(" ")} -> ${code}\n${out}\n${err}`)
  return out.trim().split("\n").at(-1)!
}
// The deployed runtime is node 24 (Dockerfile); NODE_BIN pins it where the PATH node differs.
const NODE = process.env.NODE_BIN ?? "node"
const cli = (...args: string[]) => sh([NODE, "dist/server/server/cli.js", ...args])
type Child = ReturnType<typeof Bun.spawn>
const serverTail = new WeakMap<Child, { tail: { out: string; err: string }; stdoutFile?: string }>(), serverDrained = new WeakMap<Child, Promise<void>>()
/** Every proof that runs a server spawns it here: stderr stays visible in the run log, and the last 4 KB of stdout and of stderr are
 *  kept, so a server that dies (or never opens its port) can say why (the untraced "server did not start" flake, PR #103).
 *  Pass `stdout` to send the server's stdout to a file instead (the tail then holds stderr only). */
const spawnServer = (cmd: string[], serverEnv: Record<string, string | undefined>, stdout?: ReturnType<typeof Bun.file>) => {
  const child = Bun.spawn(cmd, { env: serverEnv as Record<string, string>, stdout: stdout ?? "pipe", stderr: "pipe" })
  const tail = { out: "", err: "" }
  serverTail.set(child, { tail, stdoutFile: stdout?.name })
  const drain = async (stream: ReadableStream<Uint8Array>, which: "out" | "err") => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true })
      if (which === "err") process.stderr.write(text)
      tail[which] = tail[which].concat(text).slice(-4000)
    }
  }
  serverDrained.set(child, Promise.all([...(stdout ? [] : [drain(child.stdout as ReadableStream<Uint8Array>, "out")]), drain(child.stderr as ReadableStream<Uint8Array>, "err")]).then(() => {}, () => {}))
  return child
}
/** Waits for `base`/healthz. Fails fast if a child exits; the message names each child's exit code and ENDS with its stderr tail
 *  (a reader still in flight reads as empty, so a dead child's output is drained first). */
const waitHealthy = async (base: string, what: string, children: Child | Child[], { tries = 120, every = 100 } = {}) => {
  const all = [children].flat()
  for (let n = 0; ; n++) {
    if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) return
    if (n > tries || all.some((c) => c.exitCode !== null)) {
      await Promise.race([Promise.all(all.map((c) => c.exitCode !== null ? serverDrained.get(c) : undefined)), Bun.sleep(2000)])
      throw new Error(`${what} did not start\n${all.map((c, i) => {
        const t = serverTail.get(c)
        return `--- server ${i} exit=${c.exitCode ?? "running"}; ${t?.stdoutFile ? `stdout in ${t.stdoutFile}` : `stdout (tail) ---\n${t?.tail?.out || "(empty)"}`}\n--- server ${i} stderr (tail) ---\n${t?.tail?.err || "(empty)"}`
      }).join("\n")}`)
    }
    await Bun.sleep(every)
  }
}
/** Graceful teardown: kill, then wait (SIGKILL after 5 s if a future handler hangs), so no server outlives its group. */
const stopServer = async (child: Child | undefined) => {
  if (!child) return
  child.kill()
  await Promise.race([child.exited, Bun.sleep(5000).then(() => child.kill("SIGKILL"))])
  await Promise.race([serverDrained.get(child), Bun.sleep(1000)])
}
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
/** Superuser-only fixture repair: bypasses user triggers for deliberate legacy/broken fixture states. Never use this to prove runtime SQL. */
const qaRepair = async <T = any>(sql: string, v: unknown[] = []) => {
  const c = await db.connect()
  try {
    await c.query("begin")
    await c.query("select set_config('noov.actor', 'test:fixture', true), set_config('session_replication_role', 'replica', true)")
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
const expectSession = async (userId: string) => {
  for (let i = 0; i < 20; i++) {
    if ((await q(`select id from session where "userId"=$1`, [userId])).length) return
    await Bun.sleep(50)
  }
  expect((await q(`select id from session where "userId"=$1`, [userId])).length).toBeGreaterThan(0)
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
  await sh(["docker", "run", "-d", "--rm", "--name", PGC, "-e", "POSTGRES_PASSWORD=pw", "-e", "POSTGRES_INITDB_ARGS=--no-sync", "--tmpfs", "/var/lib/postgresql:rw,noexec,nosuid,size=512m", ...(hostNetwork ? ["--network","host",PG_IMAGE,"-c",`port=${PG_PORT}`,"-c","listen_addresses=127.0.0.1"] : ["-p",`127.0.0.1:${PG_PORT}:5432`,PG_IMAGE]), "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off", "-c", "wal_level=minimal", "-c", "max_wal_senders=0", "-c", "shared_buffers=128MB"])
  for (let i = 0; ; i++) {
    try { await sh(["docker", "exec", PGC, "pg_isready", "-U", "postgres", "-h", "127.0.0.1", "-p", String(hostNetwork ? PG_PORT : 5432)]); break } catch (e) { if (i > 120) throw e; await Bun.sleep(150) }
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
      fs.appendFileSync(dir+'/hits',String(req.url)+'\\n');
      if(m.mode==='redirect'){res.writeHead(302,{location:'http://169.254.169.254/latest/meta-data/'});res.end();return;}
      if(m.mode==='timeout')return;
      if(m.mode==='slow'){setTimeout(()=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(m.body))},650);return;}
      res.setHeader('content-type','application/json');res.end(m.mode==='oversize'?'x'.repeat(300000):JSON.stringify(m.body));
    }).listen(${REG_PORT},'127.0.0.1');`)
  registryServer=Bun.spawn([NODE,`${REG_DIR}/server.mjs`],{stdout:"ignore",stderr:Bun.file(`${REG_DIR}/fixture.stderr`)})
  for (let n = 0; ; n++) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: "127.0.0.1", port: REG_PORT })
      socket.once("connect", () => { socket.end(); resolve(true) })
      socket.once("error", () => resolve(false))
    })
    if (open) break
    if (n > 80 || registryServer.exitCode !== null) throw new Error(`registry fixture server did not start (exit ${registryServer.exitCode}): ${await Bun.file(`${REG_DIR}/fixture.stderr`).text()}`)
    await Bun.sleep(50)
  }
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
  server = spawnServer([NODE, "--import", jwksTransport, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", SETUP_PORT: String(MAIN_SETUP_PORT) }, Bun.file(`${process.env.TMPDIR ?? "/tmp"}/noov-proofs-server-${PORT}.log`))
  await waitHealthy(BASE, "server", server, { every: 250 })
  // Apps register their permissions over the real machine-token path.
  const appPerms: [Client, string, Record<string, string[]>][] = [[nexus, "nexus", { box: ["read", "command"] }], [warden, "warden", { run: ["read"] }]]
  for (const [c, app, perms] of appPerms) {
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
  await stopServer(server)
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
    await qaRepair(`update member set role=$3 where "organizationId"=$1 and "userId"=$2`, [platform,tenantOwner,"owner,platform_owner"])
    try {
      expect((await bootstrap(emails[0]!)).status).toBe(404)
      expect(await users()).toEqual([])
    } finally {
      await qaRepair(`update member set role='owner' where "organizationId"=$1 and "userId"=$2`, [platform,tenantOwner])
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
    // D1: the first owner starts unusable without tripping the latch; a native verified TOTP enrollment flips it,
    // after which removing that owner's last factor is an owner_invariant refusal rather than a silent lockout.
    expect((await q<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`))[0]!.owner_enrolled).toBe(false)
    const enabled = await req(host, "/api/auth/two-factor/enable", { jar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ password: PW }) })
    expect(enabled.status).toBe(200)
    const enrollment = await enabled.json()
    const encoded = new URL(enrollment.totpURI).searchParams.get("secret")!
    const bits = encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("")
    const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
    const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
    const digest = createHmac("sha1", key).update(counter).digest()
    const code = String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await req(host, "/api/auth/two-factor/verify-totp", { jar, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code }) })
    expect(verified.status).toBe(200)
    expect((await q<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`))[0]!.owner_enrolled).toBe(true)
    // `/two-factor/disable` is intentionally disabled, so SQLSTATE NO001 is the correct TOTP-negative boundary here.
    const [factor] = await q<{ id: string }>(`select id from "twoFactor" where "userId"=$1`, [winner!.id])
    const refusedDelete = await qa(`delete from "twoFactor" where id=$1`, [factor!.id]).catch((e) => e)
    expect((refusedDelete as pg.DatabaseError).code).toBe("NO001")
    expect((await q(`select id from "twoFactor" where id=$1`, [factor!.id])).length).toBe(1)
    // Keep one usable owner for the rest of the shared fixture before removing this throwaway bootstrap owner.
    await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`, [randomUUID(), tenantOwner, randomUUID()])
    await qa(`update member set role='owner,platform_owner' where "organizationId"=$1 and "userId"=$2`, [platform, tenantOwner])
    expect((await q<{ owners: number; usable: number }>(`select owners,usable from noov_count_platform_owners($1)`, [platform]))[0]).toEqual({ owners: 2, usable: 2 })
    await qa(`delete from member where id=$1`, [membership.id]).catch((e) => { throw new Error(`keeper-member-delete: ${(e as Error).message}`) })
    expect(await q(`select id from member where "organizationId"=$1 and "userId"=$2`, [platform, winner!.id])).toEqual([])
    expect((await q<{ owners: number; usable: number }>(`select owners,usable from noov_count_platform_owners($1)`, [platform]))[0]).toEqual({ owners: 1, usable: 1 })
    expect((await req(host, path)).status).toBe(404)
    expect((await req(host, "/", { headers: { accept: "text/html" } })).status).toBe(200)
    expect((await bootstrap(emails.find((e) => e !== winner!.email)!)).status).toBe(404)
  } finally {
    await qaRepair(`delete from member where "userId" in (select id from "user" where email=any($1))`, [emails])
    await qaRepair(`delete from "twoFactor" where "userId" in (select id from "user" where email=any($1))`, [emails])
    await qaRepair(`delete from passkey where "userId" in (select id from "user" where email=any($1))`, [emails])
    await qaRepair(`delete from account where "userId" in (select id from "user" where email=any($1))`, [emails])
    await qaRepair(`delete from session where "userId" in (select id from "user" where email=any($1))`, [emails])
    await qaRepair(`delete from "user" where email=any($1)`, [emails]).catch((e) => { throw new Error(`bootstrap-user-cleanup: ${(e as Error).message}`) })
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
  const port = await freePort(), setupPort = await freePort()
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
    runtime = spawnServer([NODE, "dist/server/server/main.js"], { ...env, ...config, DATABASE_URL: `postgres://${APP_ROLE}:${APP_ROLE}-pw@${url.host}/${database}`, RUN_MIGRATIONS: "0", SETUP_PORT: String(setupPort), AUTHENTIK_ISSUER: "", ZITADEL_ISSUER: "" })
    await waitHealthy(base, "first-install runtime", runtime, { tries: 40 })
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
    const send = (overrides: Record<string, string | undefined> = {}) => sh([NODE, "dist/server/server/cli.js", "setup-email"], {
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
    expect((await fetch(`http://127.0.0.1:${setupPort}/v1/setup`).catch(() => null))).toBeNull()
    await sh([NODE, "dist/server/server/cli.js", "user", "operator@noov.test", "Existing Owner"], { ...config, DATABASE_URL: url.href })
    await fresh.query(`select set_config('noov.actor', 'test:fixture', false)`)
    const repair = async (sql: string, v: unknown[] = []) => {
      const c = await fresh.connect()
      try {
        await c.query("begin")
        await c.query("select set_config('session_replication_role','replica',true)")
        await c.query(sql, v)
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    }
    await repair(`insert into member(id,"organizationId","userId",role,"createdAt")
      select 'existing-owner',p.org_id,u.id,'platform_owner',now() from noov_platform p cross join "user" u where u.email='operator@noov.test'`)
    expect((await setup()).status).toBe(404) // Existing owner, before any bootstrap receipt.
    await expect(send()).rejects.toThrow("First-time setup is not available")
    expect(messages).toHaveLength(0)
    await repair(`delete from member where "userId" in (select id from "user" where email='operator@noov.test')`)
    await repair(`delete from "user" where email='operator@noov.test'`)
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
    await repair(`delete from member where "userId"=$1`, [user.id])
    expect((await setup()).status).toBe(404) // Receipt alone keeps the setup link hidden.
    await expect(send()).rejects.toThrow("First-time setup is not available")
    expect(messages).toHaveLength(sent)
  } finally {
    ses.stop(true)
    await stopServer(runtime)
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
    await qaRepair(`update member set role='platform_developer' where id=$1`, [member.id])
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
    await qaRepair(`update member set role=$1 where id=$2`, [member.role, member.id])
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(restore).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]))))
  }
})

const hotp = (key: Buffer, period = Math.floor(Date.now() / 30_000)) => {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
  const digest = createHmac("sha1", key).update(counter).digest()
  return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}
const totp = (encoded: string, period?: number) => hotp(Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2))), period)
/** A six-digit code the verifier refuses for every period around now (p-1..p+1): never the right one by accident. */
const wrongTotp = (secret: string) => {
  const now = Math.floor(Date.now() / 30_000)
  const accepted = new Set([now - 1, now, now + 1].map((p) => totp(secret, p)))
  return ["000000", "111111", "222222"].find((c) => !accepted.has(c))!
}
/** The platform must always keep a usable owner (noov_owner_invariant), or no member change in it can commit. The full
 *  suite inherits one from the bootstrap proof; a shard or a filtered run that reaches a proof alone does not, so seed one. */
async function ensureUsableOwner(pin: string) {
  const usable = await q(`select 1 from member m join passkey p on p."userId"=m."userId" where m."organizationId"=$1 and m.role ~ '(^|,)platform_owner(,|$)'`,[pin])
  if (usable.length) return
  const keeper = await cli("user", `keeper-${randomBytes(4).toString("hex")}@noov.test`, "Fixture Owner")
  await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`, [randomUUID(), keeper, randomUUID()])
  await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, keeper])
}
async function enrollStepUp(host: string, jar: Jar, userId: string) {
  const enrolled = await req(host, "/api/auth/two-factor/enable", {
    jar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ password: PW }),
  })
  expect(enrolled.status).toBe(200)
  const enrollment = await enrolled.json() as { totpURI: string; backupCodes: string[] }
  const secret = new URL(enrollment.totpURI).searchParams.get("secret")!
  const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
  const verified = await req(host, "/api/auth/two-factor/verify-totp", {
    jar, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code: totp(secret) }),
  })
  expect(verified.status).toBe(200)
  const used = new Set<string>()
  const pick = async (consume: boolean): Promise<{ method: "totp"; code: string }> => {
    const deadline = performance.now() + 65_000
    while (performance.now() < deadline) {
      const nowMs = Date.now(), period = Math.floor(nowMs / 30_000)
      const candidates = nowMs % 30_000 < 25_000 ? [period, period + 1, period - 1] : [period, period + 1]
      for (const p of candidates) {
        const code = totp(secret, p)
        if (!used.has(code)) { if (consume) used.add(code); return { method: "totp", code } }
      }
      await Bun.sleep(Math.max(50, (period + 1) * 30_000 - Date.now() + 50))
    }
    throw new Error("No fresh fixture TOTP within 65 seconds")
  }
  const cleanup = async () => {
    await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [userId]).catch(() => {})
    await q(`delete from "twoFactor" where "userId"=$1`, [userId]).catch(() => {})
    await q(`delete from verification where identifier=any($1::text[]) or starts_with(identifier,$2) or starts_with(identifier,$3)`,
      [[`noov:step-up-attempt:${userId}`, `noov:step-up-send:${userId}`], `noov:step-up-used:${userId}:`, `noov:step-up-email:${userId}:`]).catch(() => {})
  }
  return { secret, next: () => pick(true), peek: () => pick(false), cleanup }
}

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
  const su = await enrollStepUp(host, operator, ids["owner@noov.test"]!)
  try {
    // This proof promotes its operator to platform_owner with a fresh factor: alone, that would make it the only
    // usable owner and the restore below would trip the owner invariant. Keep a usable owner beside it.
    await ensureUsableOwner(pin)
    await qa(`update member set role='platform_owner' where id=$1`,[member.id])
    await cli("ceiling","noovoleum",JSON.stringify({"auth:app":["read","manage"]}))
    const issued = await login(staff,nexus,host)
    const {verifier,challenge} = pkce()
    const code = (await authorize(host,staff,nexus,challenge)).searchParams.get("code")!
    expect(!!code).toBe(true)
    expect((await edit(staff,{scopes:["profile"]})).status).toBe(403)
    expect((await edit(operator,{scopes:["apps:register"]})).status).toBe(400)
    expect((await edit(operator,{display_name:"Partner dispatch",scopes:["profile"],...(await su.next())})).status).toBe(200)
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
    expect((await edit(operator,{display_name:null,...(await su.next())})).status).toBe(200)
    expect(await (await req(host,path,{jar:operator})).json()).toMatchObject({display_name:"nexus",has_icon:false})
    expect(await (await req(host,"/v1/me/apps",{jar:staff})).json()).toEqual([])
  } finally {
    await su.cleanup()
    await qa(`update "oauthClient" set scopes=$2 where "clientId"=$1`,[nexus.id,JSON.stringify(original.scopes)])
    await qa(`update acl_app set display_name_override=null,icon_png=null where app='nexus'`)
    await qa(`update member set role=$1 where id=$2`,[member.role,member.id])
    await cli("ceiling","noovoleum",JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling,r=>r.resource)).map(([key,rows])=>[key,rows!.map(r=>r.action)]))))
  }
})

// The CI shard filter (contract.yml PROOFS_FILTER) keys on the start of this title: keep it.
test("v3 privileged user changes require fresh passwordless authenticator codes and cannot replay", async () => {
  const host = new URL(ORIGIN).host, pin = await ORG("noovoleum")
  const actor = await signIn(host,"owner@noov.test"), target = await signIn(host,"staff@agrinas.test")
  const actorId = ids["owner@noov.test"]!, id = ids["staff@agrinas.test"]!
  const [member] = await q(`select id,role from member where "organizationId"=$1 and "userId"=$2`,[pin,actorId])
  const ceiling = await q<{resource:string;action:string}>(`select resource,action from acl_org_ceiling where org_id=$1`,[pin])
  const write = (path: string, body: unknown, jar = actor, method = "PATCH", origin = ORIGIN, signal?: AbortSignal) => req(host,path,{jar,method,signal,headers:{...json(0),origin},body:JSON.stringify(body)})
  const user = `/v1/engine/users/${id}`
  await ensureUsableOwner(pin)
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
        if (!used.has(code)) { used.add(code); return {period, proof: {method:"totp" as const,code}} }
        await Bun.sleep(Math.max(1, (period + 1) * 30_000 - Date.now()))
      }
      throw new Error("No fresh fixture TOTP within 65 seconds")
    }
    const {period, proof: credentials} = await fresh()
    // A wrong code is refused and is not the fresh one: it is none of the codes the verifier accepts for the periods around it.
    const wrongCode = await write(`${user}/developer`,{enabled:true,method:"totp",code:["000000","111111","222222"].find((c) => ![period-1,period,period+1].some((p) => otp(p) === c))!})
    expect([wrongCode.status, (await wrongCode.json()).code]).toEqual([403,"step_up_failed"])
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

    // Hold the factor row through the actual step-up deadline, after the provider has verified the code.
    const {proof: expiryProof} = await fresh()
    const replayRows = () => q(`select id from verification where starts_with(identifier,$1) order by id`,[`noov:step-up-used:${actorId}:`])
    const before = await replayRows()
    const lock = await db.connect()
    let pending: Promise<Response> | undefined
    try {
      await lock.query("begin")
      const pid = (await lock.query<{pid:number}>("select pg_backend_pid() pid")).rows[0]!.pid
      await lock.query(`select id from "twoFactor" where "userId"=$1 for update`,[actorId])
      pending = write(user,{suspended:true,...expiryProof},actor,"PATCH",ORIGIN,AbortSignal.timeout(80_000))
      void pending.catch(() => {}) // Observed below after releasing the lock, including on fixture failure.
      const waitUntil = performance.now() + 5_000
      while (!(await q(`select 1 from pg_stat_activity where datname=current_database()
        and $1=any(pg_blocking_pids(pid)) and query like '%for share of t%'`,[pid])).length) {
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
      const literal = (await q<{literal:string}>(`select quote_literal($1::text) literal`,[blockedId]))[0]!.literal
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
  const update = (jar: Jar, app: string, launch_url: unknown, origin = ORIGIN, proof: Record<string, unknown> = {}) => req(host, `/v1/engine/apps/${app}`, {
    jar, method: "PATCH", headers: { ...json(0), origin }, body: JSON.stringify({ launch_url, ...proof }),
  })
  const platform = await ORG("noovoleum")
  const [saved] = await q(`select m.id, m.role from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 and u.email='owner@noov.test'`, [platform])
  const operator = await signIn(host, "owner@noov.test")
  const helperEmail = `launch-op-${randomBytes(4).toString("hex")}@noov.test`
  const helperId = await cli("user", helperEmail, "Launch Operator")
  await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), platform, helperId])
  const helperJar = await signIn(host, helperEmail)
  const su1 = await enrollStepUp(host, operator, ids["owner@noov.test"]!)
  const su2 = await enrollStepUp(host, helperJar, helperId)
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
    expect((await update(operator, "nexus", href, ORIGIN, await su1.next())).status).toBe(200)
    expect((await update(operator, "warden", "https://launch-warden.test", ORIGIN, await su1.next())).status).toBe(200)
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
    expect((await update(helperJar, "nexus", changed, ORIGIN, await su2.next())).status).toBe(200)
    expect(await read(staff)).toEqual([{ id: "nexus", title: "nexus", href: changed }])
    await qa(`update "oauthClient" set disabled=true where "clientId"=$1`, [nexus.id])
    expect(await read(staff)).toEqual([])
    await qa(`update "oauthClient" set disabled=false where "clientId"=$1`, [nexus.id])
    expect((await update(helperJar, "nexus", null, ORIGIN, await su2.next())).status).toBe(200)
    expect(await read(staff)).toEqual([])
  } finally {
    await su1.cleanup()
    await su2.cleanup()
    await qa(`delete from member where "organizationId"=$1 and "userId"=$2`, [platform, helperId])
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
      const {runWithRequestState}=await import("@better-auth/core/context");
      try {
        const context=await auth.$context;
        const outcome=await runWithRequestState(new WeakMap(),()=>handleOAuthUserInfo({context}, {
          userInfo:{id:"unlinked-upstream-sub",email:"owner@agrinas.test",emailVerified:true,name:"Unlinked provider"},
          account:{providerId:"authentik",accountId:"unlinked-upstream-sub"}
        })).then(()=>null,e=>e.body?.code);
        if(outcome!=="account_not_linked")throw new Error("expected staff SSO link refusal; got "+outcome);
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
    r = await post(owner, "update-member-role", { organizationId: agr, memberId: m, role: " site_manager" })
    expect(r.status).toBe(400)
    r = await post(owner, "invite-member", { organizationId: agr, email: "x@agrinas.test", role: "member, owner" })
    expect(r.status).toBe(400)
    for (const role of ["member,", ",member", "member,,owner", ["member", ""], []] as unknown[]) {
      expect((await post(owner, "update-member-role", { organizationId: agr, memberId: m, role })).status).toBe(400)
      expect((await post(owner, "invite-member", { organizationId: agr, email: "empty-token@agrinas.test", role })).status).toBe(400)
    }
    expect(await q(`select 1 from invitation where email = 'empty-token@agrinas.test'`)).toEqual([])
    // addMember has no HTTP route (server-only); the organizationHooks gate covers it (here via the CLI path).
    await expect(cli("member", "agrinas", "owner@noov.test", "platform_admin")).rejects.toThrow(/reserved_role/)
    expect((await q(`select count(*)::int n from "organizationRole" where role like 'platform%'`))[0].n).toBe(0)
    expect((await q(`select count(*)::int n from member where role like '%platform_%' and "organizationId"=$1`,[agr]))[0].n).toBe(0)
  })
  test("tenant owner of the platform org cannot assign platform_* roles", async () => {
    const owner = await signIn(A_HOST, "owner@noov.test") // Better Auth made them `owner` of the platform org
    const noov = await ORG("noovoleum")
    await cli("member", "noovoleum", "staff@agrinas.test", "member")
    const m = (await q(`select id from member where "userId" = $1 and "organizationId" = $2`, [ids["staff@agrinas.test"], noov]))[0].id
    const platformRolesBefore = (await q(`select count(*)::int n from member where role like '%platform_%'`))[0].n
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
    expect((await q(`select count(*)::int n from member where role like '%platform_%'`))[0].n).toBe(platformRolesBefore)
    // The platform-admin path (CLI = system actor, later the /v1/admin adapter) can, in the platform org only.
    // A passkey makes this first owner usable without changing password sign-in; F2A refuses later owner writes below one usable owner.
    await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`, [randomUUID(), ids["admin@noov.test"], randomUUID()])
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
      const port = await freePort()
      const p = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port) }, stdout: "pipe", stderr: "pipe" })
      const code = await Promise.race([p.exited, Bun.sleep(15000).then(() => { p.kill(); return "timeout" })])
      expect(code).not.toBe("timeout")
      expect(await new Response(p.stderr).text() + await new Response(p.stdout).text()).toMatch(/platform org not pinned/)
    } finally { await qa(`insert into noov_platform (one, org_id) values (true, $1)`, [pin]) }
  })
  test("M6: the server refuses to boot as a schema owner / superuser", async () => {
    const port = await freePort()
    const p = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, RUN_MIGRATIONS: "0", PORT: String(port) }, stdout: "pipe", stderr: "pipe" })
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
    const wire: FetchLike = async (input, init) => {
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
    const secondPort=await freePort(), secondBase=`http://127.0.0.1:${secondPort}`, host=new URL(ORIGIN).host
    const second=spawnServer([NODE,"dist/server/server/main.js"], {...env,DATABASE_URL:appUrl(),RUN_MIGRATIONS:"0",PORT:String(secondPort)})
    try {
      await waitHealthy(secondBase,"second replica",second)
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
      const wire=(base:string):FetchLike=>async(input,init)=>{if(partition)throw new Error("partition");const u=new URL(String(input));return fetch(base+u.pathname+u.search,{...init,headers:{...Object.fromEntries(new Headers(init?.headers)),host}})}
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
    } finally {await qa(`update organization set status='active' where slug='agrinas'`);await stopServer(second)}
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
    const p16Helpers: { id: string; jar: Jar; su: Awaited<ReturnType<typeof enrollStepUp>> }[] = []
    try {
      for (const label of ["a", "b", "c"]) {
        const email = `p16-${label}-${randomBytes(4).toString("hex")}@noov.test`
        const id = await cli("user", email, `P16 Operator ${label}`)
        await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), platform, id])
        const jar = await signIn(host, email)
        p16Helpers.push({ id, jar, su: await enrollStepUp(host, jar, id) })
      }
      let patchIdx = 0
      const nextPatchActor = async () => {
        const op = p16Helpers[patchIdx++ % p16Helpers.length]!
        return { jar: op.jar, proof: await op.su.next() }
      }
    const wire: FetchLike = (input,init) => { const u=new URL(String(input)); return req(u.host,u.pathname+u.search,init) }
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
    const creator = await nextPatchActor()
    const app = await sdk.administer(headers(creator.jar),"/apps/engineapp","POST",{audience:"https://engine-app.test",redirects:["https://engine-app.test/cb"],...creator.proof})
    expect(app.app).toBe("engineapp")
    // Redirect lifecycle is atomic across login grants, response type and logout allow-list.
    const clientShape = async () => (await q(`select "redirectUris", "grantTypes", "responseTypes", "postLogoutRedirectUris" from "oauthClient" where "clientId"=$1`, [app.client_id]))[0]
    const listValue = (v: any) => typeof v === "string" ? JSON.parse(v) : v
    for (const redirects of [[], ["https://new-engine.test/cb"], ["https://engine-app.test/cb"]]) {
      const op = await nextPatchActor()
      await sdk.updateApp(headers(op.jar),"engineapp",{redirects,...op.proof})
      const shape = await clientShape()
      expect(listValue(shape.redirectUris)).toEqual(redirects)
      expect(listValue(shape.grantTypes)).toEqual(["client_credentials",...(redirects.length?["authorization_code","refresh_token"]:[])])
      expect(listValue(shape.responseTypes)).toEqual(redirects.length?["code"]:[])
      expect(listValue(shape.postLogoutRedirectUris)).toEqual(redirects.map(u=>new URL("/apps/",u).toString()))
    }
    const originalShape = await clientShape()
    // A non-HTTPS redirect is refused by the shared URL validator as invalid_url; invalid_redirects is the list-shape code (CONTRACT 8.1).
    { const r = await call(admin,"/apps/engineapp","PATCH",{redirects:["http://bad.test/cb"]}); expect([r.status,(await r.json()).code]).toEqual([400,"invalid_url"]) }
    { const r = await call(admin,"/apps/engineapp","PATCH",{redirects:"https://bad.test/cb"}); expect([r.status,(await r.json()).code]).toEqual([400,"invalid_redirects"]) }
    expect(await clientShape()).toEqual(originalShape)
    // V-D: reject unsafe sources at registration/PATCH time, not only when pulled.
    for(const registry_url of ["http://registry.test/.well-known/permissions.json",REG_SOURCE+"?q=1",REG_SOURCE+"#frag",REG_SOURCE.replace("registry.test", "user@registry.test"),REG_SOURCE.replace("permissions.json","other.json"),"https://unpinned.test/.well-known/permissions.json"])
      { const r = await call(admin,"/apps/engineapp","PATCH",{registry_url}); expect([r.status,(await r.json()).code]).toEqual([400,"unsafe_registry"]) } // shape refusals precede step-up (R-appaud-r2 N2)
    { const op = await nextPatchActor(); await sdk.administer(headers(op.jar),"/apps/engineapp","PATCH",{registry_url:REG_SOURCE,...op.proof}) }
    const manifest={manifest_version:1,display_name:"Engine",permissions:{box:{actions:["read","write"]}}}
    const pullHash = async () => {
      expect((await call(admin,"/apps/engineapp/pull","POST",{})).status).toBe(200)
      const detail = await (await call(admin,"/apps/engineapp")).json()
      expect(detail.registry_hash).toEqual(expect.any(String))
      return detail.registry_hash
    }
    const applyPull = async (hash: string, body: Record<string, unknown> = {}) => {
      const d = await (await call(admin,"/apps/engineapp")).json()
      return call(admin,"/apps/engineapp/pull/apply","POST",{candidate_hash:hash,base_etag:d.registry_diff?.base_etag ?? null,...body})
    }
    await registryMode("ok",manifest)
    let hash=await pullHash()
    expect((await applyPull(hash)).status).toBe(200)
    await registryMode("ok",{...manifest,manifest_version:2,permissions:{box:{actions:["read"]}}})
    hash=await pullHash()
    expect((await applyPull(hash)).status).toBe(409)
    expect((await applyPull(hash,{confirm_removals:["engineapp:box:write"]})).status).toBe(200)
    await registryMode("ok",{...manifest,manifest_version:3})
    hash=await pullHash()
    expect((await applyPull(hash)).status).toBe(409)
    expect((await applyPull(hash,{confirm_restores:["engineapp:box:write"]})).status).toBe(200)
    await registryMode("ok",manifest)
    hash=await pullHash()
    expect((await applyPull(hash)).status).toBe(409) // stale_manifest: version 1 cannot overwrite version 3
    for(const mode of ["redirect","oversize","timeout"]) {
      await registryMode(mode,manifest)
      expect((await call(admin,"/apps/engineapp/pull","POST",{})).status).toBe(mode==="timeout"?503:400)
      expect((await q(`select manifest->>'manifest_version' v from acl_app where app='engineapp'`))[0].v).toBe("3")
    }
    await registryMode("ok",manifest)
    // V-E: template references participate in manifest removal confirmation, even without a member attachment.
    await qa(`insert into acl_template(org_id,id,name,permissions,version)values($1,'review-removal','Review',$2,1)`,[agr,JSON.stringify(["engineapp:box:write"])])
    await registryMode("ok",{...manifest,manifest_version:4,permissions:{box:{actions:["read"]}}})
    hash=await pullHash()
    const referenced=await applyPull(hash)
    expect(referenced.status).toBe(409);expect((await referenced.json()).code).toBe("removal_unconfirmed")
    await qa(`delete from acl_template where org_id=$1 and id='review-removal'`,[agr])
    const creds={id:app.client_id,secret:app.client_secret}
    const m2m = () => token(creds,{grant_type:"client_credentials",scope:"apps:register",resource:`${ORIGIN}/v1/apps`})
    expect((await m2m()).status).toBe(200)
    const rotator = await nextPatchActor()
    const rotated = await sdk.administer(headers(rotator.jar),"/apps/engineapp/rotate-secret","POST",{...rotator.proof})
    expect((await m2m()).status).toBe(200)
    const stillPending = await nextPatchActor()
    expect((await call(stillPending.jar,"/apps/engineapp/rotate-secret","POST",{...stillPending.proof})).status).toBe(409)
    const revoker = await nextPatchActor()
    await sdk.administer(headers(revoker.jar),"/apps/engineapp/revoke-old","POST",{...revoker.proof})
    expect((await m2m()).status).toBe(401)
    creds.secret=rotated.client_secret
    expect((await m2m()).status).toBe(200)
    // The audience is editable since AUTH-42 ("app audience edit" proves the valid path); an issuer-origin one stays refused.
    { const r = await call(admin,"/apps/engineapp","PATCH",{audience:ORIGIN}); expect([r.status,(await r.json()).code]).toEqual([400,"invalid_audience"]) }
    { const r = await call(admin,"/apps/engineapp","PATCH",{registry_url:"https://169.254.169.254/.well-known/permissions.json"}); expect([r.status,(await r.json()).code]).toEqual([400,"unsafe_registry"]) }
    { const op = await nextPatchActor(); await sdk.administer(headers(op.jar),"/apps/engineapp","PATCH",{disabled:true,...op.proof}) }
    expect((await m2m()).status).toBe(401)
    { const op = await nextPatchActor(); await sdk.administer(headers(op.jar),"/apps/engineapp","PATCH",{disabled:false,...op.proof}) }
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
    { const op = await nextPatchActor(); await sdk.administer(headers(op.jar),"/apps/nexus","PATCH",{disabled:true,...op.proof}) }
    await expect(sdk.syncAuthorizationChanges()).rejects.toThrow()
    // Existing cache has a finite lease even when the disabled client cannot poll; strict mode refuses immediately.
    await expect(sdk.decide(userToken,agr,"nexus:box:read")).rejects.toThrow()
    { const op = await nextPatchActor(); await sdk.administer(headers(op.jar),"/apps/nexus","PATCH",{disabled:false,...op.proof}) }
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
    } finally {
      for (const h of p16Helpers) {
        await h.su.cleanup()
        await qa(`delete from member where "organizationId"=$1 and "userId"=$2`, [platform, h.id]).catch(() => {})
      }
    }
  },120000) // three step-up enrolments and up to eight codes: the 60 s default no longer fits
})

describe("P19 console R5: org audit log and registry refetch contract", () => {
  const host = () => new URL(ORIGIN).host
  const post = (jar: Jar, path: string, body: unknown) =>
    req(host(), `/api/auth/organization/${path}`, { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const orgAudit = (jar: Jar, org: string) => req(host(), `/v1/orgs/${org}/audit?limit=200`, { jar, headers: { accept: "application/json" } })
  const inOrgSubtree = async (rows: { detail: { orgId?: string } }[], org: string) => {
    const subtree = new Set((await q<{ id: string }>(`with recursive down as (
      select id from organization where id=$1
      union all select o.id from down d join organization o on o."parentId"=d.id
    ) select id from down`, [org])).map((row) => row.id))
    return rows.every((row) => !!row.detail.orgId && subtree.has(row.detail.orgId))
  }
  const ceilingOf = async (org: string) => {
    const rows = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [org])
    const map: Record<string, string[]> = {}
    for (const r of rows) (map[r.resource] ??= []).push(r.action)
    return JSON.stringify(map)
  }

  test("org audit: tenant admins read only their org subtree; members without management get 403; platform audit readers read any org", async () => {
    const agr = await ORG("agrinas"), platform = await ORG("noovoleum")
    const owner = await signIn(host(), "owner@agrinas.test"), staff = await signIn(host(), "staff@agrinas.test"), admin = await signIn(host(), "admin@noov.test")
    const [adminMember] = await q(`select id, role from member where "organizationId"=$1 and "userId"=$2`, [platform, ids["admin@noov.test"]])
    const savedCeiling = await ceilingOf(platform)
    // Another org's rows exist, so the filter is what keeps them out.
    expect((await q(`select count(*)::int n from acl_audit where detail->>'orgId'=$1`, [platform]))[0].n).toBeGreaterThan(0)
    try {
      const own = await orgAudit(owner, agr)
      expect(own.status).toBe(200)
      const rows = (await own.json() as { items: { at: string; detail: { orgId?: string } }[] }).items
      expect(rows.length).toBeGreaterThan(0)
      expect(await inOrgSubtree(rows, agr)).toBe(true)
      expect(rows.some((r) => r.detail.orgId === platform)).toBe(false)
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
        const items = (await r.json() as { items: { detail: { orgId?: string } }[] }).items
        // D4: every() over an empty page passes vacuously — the subtree claim needs a non-empty page first.
        expect(items.length).toBeGreaterThan(0)
        expect(await inOrgSubtree(items, org)).toBe(true)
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
    const rows = (await response.json() as { items: { at: string; actor: string; what: string; detail: Record<string, unknown> }[] }).items.filter((r) => r.at >= new Date(since).toISOString())
    const kinds = rows.map((r) => r.what)
    for (const what of ["member.add", "member.remove", "member.role", "invitation.create", "invitation.cancel"]) expect(kinds).toContain(what)
    const ownerActor = `user:${ids["owner@agrinas.test"]}`
    expect(rows.find((r) => r.what === "member.add" && r.detail.email === `r***@agrinas.test`)?.detail).toMatchObject({ orgId: agr, email: `r***@agrinas.test`, role: "member" })
    expect(rows.find((r) => r.what === "member.remove" && r.detail.via !== "leave")).toMatchObject({ actor: ownerActor, detail: { orgId: agr, email: `r***@agrinas.test` } })
    expect(rows.find((r) => r.what === "member.remove" && r.detail.via === "leave")).toMatchObject({ detail: { orgId: agr, email: `r***@agrinas.test`, role: "member" } })
    expect(rows.filter((r) => r.what === "member.role" && r.actor === ownerActor).map((r) => [r.detail.previousRole, r.detail.role]))
      .toEqual([["site_manager", "member"], ["member", "site_manager"]])
    expect(rows.filter((r) => r.what === "member.role" && r.actor === `user:${ids["admin@noov.test"]}`).map((r) => [r.detail.previousRole, r.detail.role]))
      .toEqual([["admin", "member"], ["member", "admin"]])
    expect(rows.find((r) => r.what === "invitation.create")).toMatchObject({ actor: ownerActor, detail: { orgId: agr, email: "r***@agrinas.test", role: "member" } })
    expect(JSON.stringify(rows)).not.toContain(invitationId)
  })

  test("registry refetch: staged pull, confirm diffs, hash/fetched readback and unsafe_registry code", async () => {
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
      let r = await call("/pull", "POST", {})
      expect(r.status).toBe(200)
      let staged = await detail()
      expect(staged.registry_diff).toMatchObject({ removed: ["engineapp:box:write"] })
      expect(staged.registry_hash).toBe(createHash("sha256").update(JSON.stringify(manifest(20, ["read"]))).digest("hex"))
      r = await call("/pull/apply", "POST", { candidate_hash: staged.registry_hash, base_etag: staged.registry_diff.base_etag })
      expect(r.status).toBe(409)
      expect(await r.json()).toMatchObject({ code: "removal_unconfirmed", permissions: ["engineapp:box:write"] })
      r = await call("/pull/apply", "POST", { candidate_hash: staged.registry_hash, base_etag: staged.registry_diff.base_etag, confirm_removals: ["engineapp:box:write"] })
      expect(r.status).toBe(200)
      expect((await r.json()).etag).toEqual(expect.any(String))
      const after = await detail()
      expect(after.registry_hash).toBe(staged.registry_hash)
      expect(new Date(after.registry_fetched_at).getTime()).toBeGreaterThan(before.registry_fetched_at ? new Date(before.registry_fetched_at).getTime() - 1 : 0)
      const catalog = await (await req(host(), "/v1/apps", { jar: admin })).json() as { app: string; permissions: string[] }[]
      expect(catalog.find((a) => a.app === "engineapp")?.permissions).toEqual(["engineapp:box:read"])
      await registryMode("ok", manifest(21, ["read", "write"]))
      expect((await call("/pull", "POST", {})).status).toBe(200)
      staged = await detail()
      expect(staged.registry_diff.restores).toEqual(["engineapp:box:write"])
      r = await call("/pull/apply", "POST", { candidate_hash: staged.registry_hash, base_etag: staged.registry_diff.base_etag })
      expect(await r.json()).toMatchObject({ code: "restore_unconfirmed", permissions: ["engineapp:box:write"] })
      expect((await call("/pull/apply", "POST", { candidate_hash: staged.registry_hash, base_etag: staged.registry_diff.base_etag, confirm_restores: ["engineapp:box:write"] })).status).toBe(200)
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
    const su = await enrollStepUp(host(), admin, ids["admin@noov.test"]!)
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
      expect((await call("", "PATCH", { registry_url: REG_SOURCE, ...(await su.next()) })).status).toBe(200)
      await registryMode("ok", manifest(3, { box: ["write"], reports: ["read"] }))
      expect((await call("/pull", "POST", {})).status).toBe(200)
      expect(await rows()).toEqual(["customperm:box:read", "customperm:box:write", "customperm:ops:export"]) // staged, not applied
      const staged = await (await call("")).json()
      expect((await call("/pull/apply", "POST", { candidate_hash: staged.registry_hash, base_etag: staged.registry_diff.base_etag })).status).toBe(200)
      expect(await rows()).toEqual(["customperm:box:read", "customperm:box:write", "customperm:ops:export", "customperm:reports:read"])
      // The app-owned manifest read is unchanged: only what the app registered.
      const own = await req(host(), "/v1/apps/customperm", { headers: sdk })
      expect(own.status).toBe(200)
      expect((await own.json()).permissions).toEqual({ box: { actions: ["write"] }, reports: { actions: ["read"] } })
      // The console detail splits both sources.
      const detail = await (await call("")).json()
      expect(detail.manifest_permissions).toEqual({ box: { actions: ["write"] }, reports: { actions: ["read"] } })
      expect(detail.custom_permissions).toEqual({ box: { actions: ["read"] }, ops: { actions: ["export"], description: "Export ops data" } })
      const [lastSafe] = await q(`select detail from acl_audit where what='app.custom_permissions' and detail->>'app'='customperm' order by id desc limit 1`)
      expect(lastSafe.detail.custom_permissions).toEqual({ box: { actions: ["read"] }, ops: { actions: ["export"] } })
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
      await su.cleanup()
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
      expect(doc.token_endpoint_auth_methods_supported).toContain("none")
      for (const key of ["introspection_endpoint_auth_methods_supported", "revocation_endpoint_auth_methods_supported"])
        expect(Array.isArray(doc[key]) ? doc[key] : []).not.toContain("none")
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
    const port = await freePort(), base = `http://127.0.0.1:${port}`
    const rs = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port), ID_TOKEN_ALG: "RS256" })
    try {
      await waitHealthy(`${base}`, "RS256 server", rs)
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
    } finally { reqBase = BASE; await stopServer(rs) }
  })

  test("mode RS256 without an eligible RSA key: ID and logout signing throw, no alg is substituted, and boot refuses", async () => {
    const saved = await q<{ kid: string; nb: string }>(`select kid, not_before::text nb from signing_key_rsa`)
    await qa(`update signing_key_rsa set not_before = now() + interval '1 day' where not_before <= now()`)
    const boot = async (mode: string) => {
      const port = await freePort()
      const p = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port), ID_TOKEN_ALG: mode }, stdout: "pipe", stderr: "pipe" })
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

describe("f3e-2 key rotation request: owner-materialised console rotation", () => {
  const host = new URL(ORIGIN).host
  const outcome = async (r: Response) => [r.status, (await r.json()).code] as const
  const rowsFor = (id: string) => q<{ id: string; requester: string; alg: string; state: string; step_up_proof: string; done_at: string | null; failed_at: string | null; error: string | null; kid: string | null }>(`select * from key_rotation_request where id=$1`, [id])
  let operatorEmail = "", operatorId = "", auditorEmail = "", auditorId = "", outsiderEmail = "", outsiderId = "", orgOnlyId = ""
  let jar: Jar = {}, auditorJar: Jar = {}, outsiderJar: Jar = {}, totpSecret = ""
  let ceiling: { resource: string; action: string }[] = []
  beforeAll(async () => {
    const hex = randomBytes(4).toString("hex")
    operatorEmail = `f3e2-op-${hex}@noov.test`
    auditorEmail = `f3e2-aud-${hex}@noov.test`
    outsiderEmail = `f3e2-out-${hex}@noov.test`
    operatorId = await cli("user", operatorEmail, "F3E2 Rotation Operator")
    auditorId = await cli("user", auditorEmail, "F3E2 Rotation Auditor")
    outsiderId = await cli("user", outsiderEmail, "F3E2 Outsider")
    const pin = await ORG("noovoleum")
    ceiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_security',now()),($4,$2,$5,'platform_auditor',now())`,
      [randomUUID(), pin, operatorId, randomUUID(), auditorId])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:system": ["read", "manage"] }))
    jar = await signIn(host, operatorEmail)
    auditorJar = await signIn(host, auditorEmail)
    outsiderJar = await signIn(host, outsiderEmail)
    const enrolled = await req(host, "/api/auth/two-factor/enable", { jar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ password: PW }) })
    expect(enrolled.status).toBe(200)
    const enrollment = await enrolled.json() as { totpURI: string; backupCodes: string[] }
    totpSecret = new URL(enrollment.totpURI).searchParams.get("secret")!
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await req(host, "/api/auth/two-factor/verify-totp", { jar, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code: totp(totpSecret) }) })
    expect(verified.status).toBe(200)
  }, 120_000)
  afterAll(async () => {
    const pin = await ORG("noovoleum")
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling, (r) => r.resource)).map(([key, rows]) => [key, rows!.map((r) => r.action)]))))
    await qa(`delete from member where "organizationId"=$1 and "userId"=any($2::text[])`, [pin, [operatorId, auditorId, orgOnlyId]])
    await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [operatorId])
    await q(`delete from "twoFactor" where "userId"=$1`, [operatorId])
    await q(`delete from verification where identifier=any($1::text[]) or starts_with(identifier,$2) or starts_with(identifier,$3)`,
      [[`noov:step-up-attempt:${operatorId}`, `noov:step-up-send:${operatorId}`, `noov:step-up-send:${auditorId}`], `noov:step-up-used:${operatorId}:`, `noov:step-up-email:${operatorId}:`])
  })

  test("f3e-2 key rotation request: runtime authority cannot write keys or execute a key writer", async () => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try {
      for (const t of ["signing_key", "signing_key_rsa"]) {
        await expect(app.query(`insert into ${t} (kid, public_jwk, private_jwk, not_before) values ('f3e2-evil', '{}', 'x', now())`)).rejects.toThrow(/permission denied|only the migration role/)
        await expect(app.query(`update ${t} set not_before=now()`)).rejects.toThrow(/permission denied|only the migration role/)
      }
      expect((await q(`select has_table_privilege($1,'key_rotation_request','INSERT') ins,
        has_table_privilege($1,'key_rotation_request','SELECT') sel,
        has_table_privilege($1,'key_rotation_request','UPDATE') upd,
        has_table_privilege($1,'key_rotation_request','DELETE') del`, [APP_ROLE]))[0]).toEqual({ ins: true, sel: true, upd: false, del: false })
      const writers = await q<{ proname: string }>(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.prorettype<>'trigger'::regtype and has_function_privilege($1,p.oid,'EXECUTE')
        and (p.prosrc ~* '\\m(insert|update|delete|truncate)\\M[^;]*(signing_key|signing_key_rsa)' or p.proname ~ '(^|_)write_.*signing_key')`, [APP_ROLE])
      expect(writers).toEqual([])
    } finally { await app.end() }
  })

  test("f3e-2 key rotation request: an unattributed request insert is refused", async () => {
    await expect(db.query(`insert into key_rotation_request(id,requester,alg,step_up_proof) values('f3e2-unattributed','user:anonymous','ES256','proof')`)).rejects.toThrow(/unattributed write/)
    expect(await q(`select 1 from key_rotation_request where id='f3e2-unattributed'`)).toEqual([])
  })

  test("f3e-2 key rotation request: guard trigger refuses bad inserts, runtime writes even after grant sweep, and terminal transitions", async () => {
    await expect(qa(`insert into key_rotation_request(id,requester,alg,state,step_up_proof,done_at,kid) values('f3e2-bad-ins','u','ES256','done','p',now(),'k')`))
      .rejects.toThrow(/key rotation requests are created pending/)
    await expect(qa(`insert into key_rotation_request(id,requester,alg,step_up_proof,kid) values('f3e2-bad-kid','u','ES256','p','k')`))
      .rejects.toThrow(/key rotation requests are created pending/)

    const idDone = `f3e2-guard-done-${randomBytes(4).toString("hex")}`
    const idFailed = `f3e2-guard-fail-${randomBytes(4).toString("hex")}`
    await qa(`insert into key_rotation_request(id,requester,alg,step_up_proof) values($1,$2,'ES256','totp:guard')`, [idDone, operatorId])

    // Even after a rollback grant sweep gives DML back to APP_ROLE, the owner trigger refuses runtime UPDATE/DELETE/TRUNCATE.
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try {
      await q(`grant update, delete, truncate on key_rotation_request to ${APP_ROLE}`)
      const runAsApp = async (sql: string, params: unknown[] = []) => {
        const c = await app.connect()
        try {
          await c.query("begin")
          await c.query(`select set_config('noov.actor','user:f3e2-runtime',true)`)
          await c.query(sql, params)
          await c.query("commit")
        } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
      }
      await expect(runAsApp(`update key_rotation_request set state='done',done_at=now(),kid='evil' where id=$1`, [idDone]))
        .rejects.toThrow(/only the migration role may change key_rotation_request/)
      await expect(runAsApp(`delete from key_rotation_request where id=$1`, [idDone]))
        .rejects.toThrow(/only the migration role may change key_rotation_request/)
      await expect(runAsApp(`truncate key_rotation_request`))
        .rejects.toThrow(/only the migration role may change key_rotation_request/)
    } finally {
      await q(`revoke update, delete, truncate on key_rotation_request from ${APP_ROLE}`)
      await app.end()
    }

    // Invalid pending transitions and immutable field changes are refused even for the owner role.
    await expect(qa(`update key_rotation_request set state='done',done_at=now() where id=$1`, [idDone]))
      .rejects.toThrow(/invalid done key rotation request/)
    await expect(qa(`update key_rotation_request set state='failed',failed_at=now() where id=$1`, [idDone]))
      .rejects.toThrow(/invalid failed key rotation request/)
    await expect(qa(`update key_rotation_request set state='done',done_at=now(),kid='k',alg='RS256' where id=$1`, [idDone]))
      .rejects.toThrow(/invalid key rotation request transition/)

    // Valid terminal transitions succeed, and any subsequent transition out of a terminal row is refused.
    await qa(`update key_rotation_request set state='done',done_at=now(),kid='guard-kid' where id=$1`, [idDone])
    await expect(qa(`update key_rotation_request set state='pending',done_at=null,kid=null where id=$1`, [idDone]))
      .rejects.toThrow(/invalid key rotation request transition/)
    await expect(qa(`update key_rotation_request set state='failed',done_at=null,kid=null,failed_at=now(),error='Error' where id=$1`, [idDone]))
      .rejects.toThrow(/invalid key rotation request transition/)

    await qa(`insert into key_rotation_request(id,requester,alg,step_up_proof) values($1,$2,'ES256','totp:guard-fail')`, [idFailed, operatorId])
    await qa(`update key_rotation_request set state='failed',failed_at=now(),error='guard_error' where id=$1`, [idFailed])
    await expect(qa(`update key_rotation_request set state='pending',failed_at=null,error=null where id=$1`, [idFailed]))
      .rejects.toThrow(/invalid key rotation request transition/)
    await expect(qa(`update key_rotation_request set state='done',failed_at=null,error=null,done_at=now(),kid='k' where id=$1`, [idFailed]))
      .rejects.toThrow(/invalid key rotation request transition/)
  })

  test("f3e-2 key rotation request: route guards reject unauthenticated, read-only, outsider, bad origin, and bad payloads without debiting step-up", async () => {
    const post = (body: string, who?: Jar, headers: Record<string, string> = { ...json(0), origin: ORIGIN }) =>
      req(host, "/v1/engine/system/key-rotation-requests", { ...(who && { jar: who }), method: "POST", headers, body })
    expect(await outcome(await post(JSON.stringify({ alg: "ES256" })))).toEqual([401, "unauthorized"])
    expect((await req(host, "/v1/engine/system", { jar: auditorJar })).status).toBe(200)
    expect(await outcome(await post(JSON.stringify({ alg: "ES256" }), auditorJar))).toEqual([403, "forbidden"])
    expect(await outcome(await post(JSON.stringify({ alg: "ES256" }), outsiderJar))).toEqual([403, "forbidden"])
    expect(await outcome(await post(JSON.stringify({ alg: "ES256" }), jar, { ...json(0), origin: "https://evil.example" }))).toEqual([403, "invalid_origin"])
    expect(await outcome(await post(JSON.stringify({ alg: "ES256" }), jar, { ...json(0) }))).toEqual([403, "invalid_origin"])

    const attempts = () => q(`select 1 from verification where identifier=$1`, [`noov:step-up-attempt:${operatorId}`])
    expect(await attempts()).toEqual([])
    expect(await outcome(await post("{not-json", jar))).toEqual([400, "invalid_request"])
    expect(await outcome(await post(JSON.stringify({ alg: "ES256", extra: true }), jar))).toEqual([400, "invalid_request"])
    expect(await outcome(await post(JSON.stringify({ alg: "PS256" }), jar))).toEqual([400, "invalid_request"])
    expect(await outcome(await post(JSON.stringify({}), jar))).toEqual([400, "invalid_request"])
    expect(await attempts()).toEqual([])
  })

  test("f3e-2 key rotation request: step-up, replay, strict system projection, audit, and CLI exactly once (ES256)", async () => {
    const request = (body: unknown) => req(host, "/v1/engine/system/key-rotation-requests", { jar, method: "POST", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
    const missing = await request({ alg: "ES256" })
    expect([missing.status, (await missing.json()).code]).toEqual([403, "step_up_required"])
    const failed = await request({ alg: "ES256", method: "totp", code: wrongTotp(totpSecret) })
    expect([failed.status, (await failed.json()).code]).toEqual([403, "step_up_failed"])
    expect(await q(`select 1 from key_rotation_request where requester=$1 and state='pending'`, [operatorId])).toEqual([])

    const good = totp(totpSecret)
    const created = await request({ alg: "ES256", method: "totp", code: good })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: string }

    // Replaying the spent TOTP code is refused with 409 step_up_replayed and writes no second row.
    const replayed = await request({ alg: "ES256", method: "totp", code: good })
    expect([replayed.status, (await replayed.json()).code]).toEqual([409, "step_up_replayed"])
    expect(await q<{ id: string }>(`select id from key_rotation_request where requester=$1 and state='pending'`, [operatorId])).toEqual([{ id }])

    const [pending] = await rowsFor(id)
    expect(pending).toMatchObject({ requester: operatorId, alg: "ES256", state: "pending", done_at: null, failed_at: null, error: null, kid: null })
    expect(pending!.step_up_proof).toMatch(/^totp:/)
    const requested = await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='key_rotation.requested' and detail->>'requestId'=$1`, [id])
    expect(requested).toEqual([{ actor: `user:${operatorId}`, detail: { requestId: id, alg: "ES256" } }])
    const before = await req(host, "/v1/engine/system", { jar })
    expect(before.status).toBe(200)
    const beforeRow = (await before.json()).rotation_requests.find((r: any) => r.id === id)
    expect(beforeRow).toEqual({ id, requester: operatorId, alg: "ES256", created_at: expect.any(String), state: "pending", done_at: null, failed_at: null, error: null, kid: null })
    expect("step_up_proof" in beforeRow).toBe(false)

    const keyCount = async () => Number((await q(`select count(*)::int n from signing_key`))[0].n)
    const beforeKeys = await keyCount()
    const kid = await cli("key", "rotate", "--requests")
    expect(await keyCount()).toBe(beforeKeys + 1)
    const [done] = await rowsFor(id)
    expect(done).toMatchObject({ state: "done", kid, error: null, failed_at: null })
    expect(done!.done_at).not.toBeNull()
    expect(await q(`select kid from signing_key where kid=$1`, [kid])).toEqual([{ kid }])
    const completed = await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='key_rotation.completed' and detail->>'requestId'=$1`, [id])
    expect(completed).toEqual([{ actor: "system:cli", detail: { requestId: id, alg: "ES256", kid } }])
    expect(await cli("key", "rotate", "--requests")).toBe("no pending requests")
    expect(await keyCount()).toBe(beforeKeys + 1)
    expect((await rowsFor(id)).map(({ state, kid: doneKid }) => ({ state, kid: doneKid }))).toEqual([{ state: "done", kid }])
    const after = await req(host, "/v1/engine/system", { jar })
    const afterRow = (await after.json()).rotation_requests.find((r: any) => r.id === id)
    expect(afterRow).toEqual({ id, requester: operatorId, alg: "ES256", created_at: expect.any(String), state: "done", done_at: expect.any(String), failed_at: null, error: null, kid })
    expect("step_up_proof" in afterRow).toBe(false)
  }, 120_000)

  test("f3e-2 key rotation request: emailed step-up for auth:system:manage and RS256 end-to-end audit labels", async () => {
    const mail: { to: string; text: string }[] = []
    const ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    const port = await freePort(), emailBase = `http://127.0.0.1:${port}`
    const srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" })
    const prevBase = reqBase
    try {
      await waitHealthy(`${emailBase}`, "f3e-2 email step-up server", srv)
      reqBase = emailBase
      // Negative: read-only platform_auditor cannot request an emailed step-up code.
      const denied = await req(host, "/v1/step-up/email-code", { jar: auditorJar, method: "POST", headers: { ...json(0), origin: ORIGIN } })
      expect(await outcome(denied)).toEqual([403, "forbidden"])
      // Positive: operator holds only auth:system:{read,manage} under the platform ceiling, proving "auth:system:manage" is in STEP_UP_ACTIONS.
      const sent = await req(host, "/v1/step-up/email-code", { jar, method: "POST", headers: { ...json(0), origin: ORIGIN } })
      expect(sent.status).toBe(200)
      const code = /code is (\d{6})\./.exec(mail.findLast((m) => m.to === operatorEmail)?.text ?? "")?.[1]
      expect(code).toMatch(/^\d{6}$/)
      // The organization delete, restore and re-parent routes accept the email factor too, so the admission must know
      // auth:org:manage on its own (PR #98): under an org-only ceiling a fresh session of the operator is still mailed a code.
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org": ["read", "manage"] }))
      try {
        // A platform_admin without an authenticator: only that role holds auth:org:manage (platform_security holds no auth:org
        // permission, so its refusal is correct), a fresh sign-in needs no second factor, and a new user has no send history.
        const orgOnlyEmail = `f3e2-org-${randomUUID().slice(0, 8)}@noov.test`
        orgOnlyId = await cli("user", orgOnlyEmail, "Org Only Operator")
        await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), await ORG("noovoleum"), orgOnlyId])
        const fresh = await signIn(host, orgOnlyEmail)
        const mailed = await req(host, "/v1/step-up/email-code", { jar: fresh, method: "POST", headers: { ...json(0), origin: ORIGIN } })
        expect(mailed.status).toBe(200)
      } finally { await cli("ceiling", "noovoleum", JSON.stringify({ "auth:system": ["read", "manage"] })) }

      const created = await req(host, "/v1/engine/system/key-rotation-requests", { jar, method: "POST", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ alg: "RS256", method: "email", code }) })
      expect(created.status).toBe(201)
      const { id } = await created.json() as { id: string }
      const [pending] = await rowsFor(id)
      expect(pending!.step_up_proof).toMatch(/^email:/)

      const ecCount = async () => Number((await q(`select count(*)::int n from signing_key`))[0].n)
      const rsaCount = async () => Number((await q(`select count(*)::int n from signing_key_rsa`))[0].n)
      const beforeEc = await ecCount(), beforeRsa = await rsaCount()
      const rsaKid = await cli("key", "rotate", "--requests")
      expect(await ecCount()).toBe(beforeEc)
      expect(await rsaCount()).toBe(beforeRsa + 1)
      expect(await q(`select kid from signing_key_rsa where kid=$1`, [rsaKid])).toEqual([{ kid: rsaKid }])

      // Major 1: nested asActor inside the open CLI transaction labels the RSA insert as keys.rsa.created
      // with actor cli:operator, and restores cli key rotate for the key_rotation_request update in the same xact.
      const rsaEv = await q<{ op: string; actor: string; operation: string; row_id: string; xact: string }>(
        `select op, actor, operation, row_id, xact::text xact from audit_event where tbl='signing_key_rsa' and row_id=$1`, [rsaKid])
      expect(rsaEv).toEqual([{ op: "INSERT", actor: "cli:operator", operation: "keys.rsa.created", row_id: rsaKid, xact: expect.stringMatching(/^\d+$/) }])
      const reqEv = await q<{ op: string; actor: string; operation: string; row_id: string; xact: string }>(
        `select op, actor, operation, row_id, xact::text xact from audit_event where tbl='key_rotation_request' and op='UPDATE' and row_id=$1`, [id])
      expect(reqEv).toEqual([{ op: "UPDATE", actor: "cli:operator", operation: "cli key rotate", row_id: id, xact: rsaEv[0]!.xact }])
      const completed = await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='key_rotation.completed' and detail->>'requestId'=$1`, [id])
      expect(completed).toEqual([{ actor: "system:cli", detail: { requestId: id, alg: "RS256", kid: rsaKid } }])
    } finally {
      reqBase = prevBase
      await stopServer(srv)
      ses.stop(true)
    }
  }, 120_000)

  test("f3e-2 key rotation request: out-of-band rotation supersedes pending request and pre-commit failure marks failed", async () => {
    const ecCount = async () => Number((await q(`select count(*)::int n from signing_key`))[0].n)
    const idSup = `f3e2-sup-${randomBytes(4).toString("hex")}`
    await qa(`insert into key_rotation_request(id,requester,alg,step_up_proof) values($1,$2,'ES256','totp:sup')`, [idSup, operatorId])
    await cli("key", "rotate", "--alg", "ES256")
    const afterDirect = await ecCount()
    expect(await cli("key", "rotate", "--requests")).toBe("superseded_out_of_band")
    expect(await ecCount()).toBe(afterDirect)
    const [sup] = await rowsFor(idSup)
    expect(sup).toMatchObject({ state: "failed", error: "superseded_out_of_band", done_at: null, kid: null })
    expect(sup!.failed_at).not.toBeNull()
    expect(await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='key_rotation.failed' and detail->>'requestId'=$1`, [idSup]))
      .toEqual([{ actor: "system:cli", detail: { requestId: idSup, alg: "ES256", error: "superseded_out_of_band" } }])

    // Out-of-band rotation of another algorithm does not supersede a pending ES256 request.
    const idOther = `f3e2-other-${randomBytes(4).toString("hex")}`
    await qa(`insert into key_rotation_request(id,requester,alg,step_up_proof) values($1,$2,'ES256','totp:other')`, [idOther, operatorId])
    await cli("key", "rotate", "--alg", "RS256")
    const kidOther = await cli("key", "rotate", "--requests")
    expect((await rowsFor(idOther))[0]).toMatchObject({ state: "done", kid: kidOther, error: null })

    // Pre-commit failure marks the row failed and records key_rotation.failed.
    const idFail = `f3e2-fail-${randomBytes(4).toString("hex")}`
    await qa(`insert into key_rotation_request(id,requester,alg,step_up_proof) values($1,$2,'ES256','totp:fail')`, [idFail, operatorId])
    try {
      await q(`create or replace function noov_f3e2_fail_key() returns trigger language plpgsql as $$
        begin raise exception 'simulated key write failure' using errcode = 'NO999'; end $$;
        create trigger noov_f3e2_fail_key before insert on signing_key for each row execute function noov_f3e2_fail_key();`)
      await expect(cli("key", "rotate", "--requests")).rejects.toThrow(/simulated key write failure|NO999/)
    } finally {
      await q(`drop trigger if exists noov_f3e2_fail_key on signing_key; drop function if exists noov_f3e2_fail_key();`)
    }
    const [failed] = await rowsFor(idFail)
    expect(failed).toMatchObject({ state: "failed", error: "NO999", done_at: null, kid: null })
    expect(failed!.failed_at).not.toBeNull()
    expect(await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='key_rotation.failed' and detail->>'requestId'=$1`, [idFail]))
      .toEqual([{ actor: "system:cli", detail: { requestId: idFail, alg: "ES256", error: "NO999" } }])
  }, 120_000)

  test("f3e-2 key rotation request: addKey uses clock_timestamp for not_before, accepts prepared material, and errorName stays audit-safe", async () => {
    const out = await sh([process.execPath, "-e", `
      const { pool, asActor } = await import("./server/db.ts");
      const { addKey, prepareKey } = await import("./server/keys.ts");
      const { errorName } = await import("./server/key-rotation-requests.ts");
      const c = await pool.connect();
      try {
        const prepared = await prepareKey("ES256");
        let mismatch = "";
        await asActor({ actor: "cli:operator", op: "test.clock" }, async () => {
          await c.query("begin");
          await Bun.sleep(1150);
          try { await addKey(86400, "RS256", c, prepared); } catch (e) { mismatch = e.message; }
          const kid = await addKey(86400, "ES256", c, prepared);
          const { rows: [r] } = await c.query("select extract(epoch from not_before - now()) delta from signing_key where kid=$1", [kid]);
          await c.query("rollback");
          console.log(JSON.stringify({
            sameKid: kid === prepared.kid,
            delta: Number(r.delta),
            mismatch,
            names: {
              num: errorName({ code: 42 }),
              emptyCode: errorName(Object.assign(new TypeError("x"), { code: "" })),
              spaces: errorName(Object.assign(new Error("x"), { code: "bad code" })),
              email: errorName(Object.assign(new Error("x"), { code: "a@b.test" })),
              ip: errorName(Object.assign(new Error("x"), { code: "192.0.2.1" })),
              long: errorName(Object.assign(new Error("x"), { name: "X".repeat(200) })),
              nil: errorName(null),
            },
          }));
        });
      } finally { c.release(); await pool.end(); }
    `])
    const res = JSON.parse(out) as { sameKid: boolean; delta: number; mismatch: string; names: Record<string, string> }
    expect(res.sameKid).toBe(true)
    expect(res.delta).toBeGreaterThanOrEqual(86401)
    expect(res.mismatch).toMatch(/does not match/)
    expect(res.names).toEqual({
      num: "42",
      emptyCode: "TypeError",
      spaces: "Error",
      email: "Error",
      ip: "Error",
      long: "X".repeat(128),
      nil: "error",
    })
  }, 60_000)
})

describe("P22 sign-in v2: email code sign-in (SIGNIN-V2 email-OTP slice)", () => {
  let port = 0, base = ""
  const mail: { to: string; text: string; html?: string }[] = []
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
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string }; Html?: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, text: b.Content.Simple.Body.Text.Data, html: b.Content.Simple.Body.Html?.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    user = `p22-${randomBytes(4).toString("hex")}@noov.test`
    await cli("user", user, "P22 Code")
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      AUTH_EMAIL_FROM: "noreply@auth.test", SSO_EMAIL_DOMAINS: "noovoleum.com, Noov.Test", GOOGLE_CLIENT_ID: "p22-google", GOOGLE_CLIENT_SECRET: "p22-secret", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" })
    await waitHealthy(`${base}`, "email-code server", srv)
    reqBase = base
  })
  afterAll(async () => { reqBase = BASE; await stopServer(srv); ses?.stop(true) })

  test("meta advertises email codes and SSO domains only when configured; without a sender the routes do not exist", async () => {
    expect(await (await req(A_HOST, "/v1/meta")).json()).toMatchObject({ emailCode: true, emailMagicLink: true, ssoDomains: ["noov.test", "noovoleum.com"], social: ["google"] }) // canonical form: lowercased, sorted
    reqBase = BASE
    try {
      expect(await (await req(A_HOST, "/v1/meta")).json()).toMatchObject({ emailCode: false, emailMagicLink: false, ssoDomains: [], social: [] })
      expect((await send(user)).status).toBe(404)
      expect((await req(A_HOST, "/api/auth/sign-in/send-magic-link", { method: "POST", headers: { ...json(0), origin: `https://${A_HOST}` }, body: JSON.stringify({ email: user }) })).status).toBe(404)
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
      const html = mail[n]?.html ?? ""
      expect(html.includes("Your sign-in code") && html.includes(`>${code}</`) && html.includes("5 minutes")).toBe(true)
      expect(/<(a|img|script)\b/i.test(html)).toBe(false)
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

  test("magic link: the initiating browser alone can redeem once, and the original app offer resumes", async () => {
    const browser: Jar = {}, other: Jar = {}
    const post = (path: string, jar: Jar, body: object, origin = `https://${A_HOST}`) => req(A_HOST, `/api/auth/sign-in/${path}`,
      { method: "POST", jar, headers: { ...json(0), origin }, body: JSON.stringify(body) })
    const qs = authorizeQs(nexus, pkce().challenge)
    qs.set("prompt", "login")
    const first = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { headers: { accept: "application/json" } })
    const offer = new URL(first.headers.get("location") ?? (await first.json()).url, base).search.slice(1)
    expect(new URLSearchParams(offer).get("noov_local")).toBe("1")
    const n = mail.length, sessions = await q(`select id from session order by id`)
    const start = await post("send-magic-link", browser, { email: "nobody@agrinas.test", oauth_query: offer })
    expect([start.status, await start.json()]).toEqual([200, { success: true }])
    const binding = start.headers.getSetCookie().find((c) => c.startsWith("__Host-noov.magic="))
    expect(binding?.toLowerCase()).toMatch(/(?=.*httponly)(?=.*secure)(?=.*samesite=lax)(?=.*path=\/)(?=.*max-age=300)/)
    expect(binding?.toLowerCase().includes("domain=")).toBe(false)
    for (let i = 0; i < 40 && mail.length === n; i++) await Bun.sleep(50)
    const link = new URL(/https:\/\/\S+/.exec(mail[n]?.text ?? "")?.[0] ?? "")
    expect([link.host, link.pathname, link.search]).toEqual([A_HOST, "/sign-in", ""])
    const token = new URLSearchParams(link.hash.slice(1)).get("magic")!
    expect(token).toMatch(/^[\w-]{43}$/)
    expect(mail[n]?.html).toContain(`href="${link.href}"`)
    expect((await req(A_HOST, `/api/auth/sign-in/magic-link?token=${token}`, { jar: browser })).status).toBe(404)
    expect((await post("magic-link", other, { token })).status).toBe(400)
    expect((await post("magic-link", { ...browser }, { token }, "https://unrelated.test")).status).toBe(403)
    expect((await post("magic-link", { ...browser }, { token, oauth_query: offer })).status).toBe(400)
    expect(await q(`select id from session order by id`)).toEqual(sessions)
    const results = await Promise.all([post("magic-link", browser, { token }), post("magic-link", { ...browser }, { token })])
    expect(results.map((r) => r.status).sort()).toEqual([200, 400])
    const result = await results.find((r) => r.status === 200)!.json()
    expect(new URL(result.url).searchParams.get("error_description")).toBe("no_app_access")
    expect((await q(`select "authMethod" from session where id not in (select unnest($1::text[]))`, [sessions.map((s) => s.id)]))).toEqual([{ authMethod: "local" }])
  })

  test("magic link: a successful opt-in returns the profile alongside the app continuation, without a profile cookie", async () => {
    const jar: Jar = {}, email = "nobody@agrinas.test", n = mail.length
    const first = await req(A_HOST, `/api/auth/oauth2/authorize?${authorizeQs(nexus, pkce().challenge)}`, { headers: { accept: "application/json" } })
    const oauth_query = new URL(first.headers.get("location") ?? (await first.json()).url, base).search.slice(1)
    const post = (path: string, body: object) => req(A_HOST, `/api/auth/sign-in/${path}`, {
      method: "POST", jar, headers: { ...json(0), origin: `https://${A_HOST}` }, body: JSON.stringify(body),
    })
    expect((await post("send-magic-link", { email, oauth_query, remember: true })).status).toBe(200)
    for (let i = 0; i < 40 && mail.length === n; i++) await Bun.sleep(50)
    const token = /#magic=([A-Za-z0-9_-]{43})/.exec(mail[n]?.text ?? "")?.[1]
    expect(typeof token).toBe("string")
    const response = await post("magic-link", { token })
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(new URL(result.url).searchParams.get("error_description")).toBe("no_app_access")
    expect(result.rememberProfile).toEqual({ email, name: "No Access", method: "email" })
    expect(response.headers.getSetCookie().some((c) => c.startsWith("__Host-noov.signin.completed="))).toBe(false)
    expect((await (await req(A_HOST, "/api/auth/get-session", { jar })).json()).user.email).toBe(email)
  })

  test("magic link: the same email carries a sign-in code that works in any browser", async () => {
    const n = mail.length
    expect((await req(A_HOST, "/api/auth/sign-in/send-magic-link", { method: "POST", jar: {}, headers: { ...json(0), origin: `https://${A_HOST}` },
      body: JSON.stringify({ email: user }) })).status).toBe(200)
    const code = await codeIn(user, n)
    expect(mail.length - n).toBe(1) // one email, both ways in
    const m = mail[n]!
    expect(m.text).toMatch(/#magic=[A-Za-z0-9_-]{43}/)
    expect(m.html?.includes(`>${code}</`) && m.html.includes("Open sign-in link")).toBe(true)
    const jar: Jar = {}
    expect((await signInCode(user, code, jar)).status).toBe(200) // a different browser: no magic cookie
    expect((await (await req(A_HOST, "/api/auth/get-session", { jar })).json()).user.email).toBe(user)
    expect((await signInCode(user, code)).status).toBe(400)
  })

  test("magic link: an unknown address gets no link, and an expired link cannot create a session", async () => {
    const jar: Jar = {}
    const post = (path: string, body: object) => req(A_HOST, `/auth/sign-in/${path}`, {
      method: "POST", jar, headers: { ...json(0), origin: `https://${A_HOST}` }, body: JSON.stringify(body),
    })
    const stranger = `missing-${randomBytes(4).toString("hex")}@noov.test`
    const rows = () => q(`select id from verification where identifier like 'noov-magic:%' order by id`)
    const n = mail.length, before = await rows()
    const unknown = await post("send-magic-link", { email: stranger })
    expect([unknown.status, await unknown.json()]).toEqual([200, { success: true }])
    expect(Object.keys(jar)).toEqual(["__Host-noov.magic"])
    expect(await rows()).toEqual(before)
    expect((await post("send-magic-link", { email: user })).status).toBe(200)
    for (let i = 0; i < 40 && !mail.slice(n).some((m) => m.to === user); i++) await Bun.sleep(50)
    expect(mail.slice(n).map((m) => m.to)).toEqual([user])
    const token = /#magic=([A-Za-z0-9_-]{43})/.exec(mail[n]?.text ?? "")?.[1]
    expect(typeof token).toBe("string")
    const [row] = await q(`select id, identifier, value from verification where identifier like 'noov-magic:%' and value::jsonb->>'email'=$1 order by "createdAt" desc limit 1`, [user])
    expect(`${row.identifier} ${row.value}`).not.toContain(token!)
    expect(`${row.identifier} ${row.value}`).not.toContain(jar["__Host-noov.magic"]!)
    for (const invalidValue of ["{", "{}"]) {
      await qa(`update verification set value=$2 where id=$1`, [row.id, invalidValue])
      const invalid = await post("magic-link", { token })
      expect([invalid.status, (await invalid.json()).code, invalid.headers.get("cache-control")]).toEqual([400, "INVALID_MAGIC_LINK", "no-store"])
      expect(invalid.headers.getSetCookie()).toEqual([])
    }
    await qa(`update verification set value=$2, "expiresAt"=clock_timestamp()-interval '1 second' where id=$1`, [row.id, row.value])
    const expired = await post("magic-link", { token })
    expect(expired.status).toBe(400)
    expect(expired.headers.getSetCookie()).toEqual([])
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

  test("social: only configured providers start; unknown and non-authoritative Google identities cannot link or sign up", async () => {
    const start = (provider: string) => req(A_HOST, "/api/auth/sign-in/social", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ provider, callbackURL: "/" }) })
    const google = await start("google")
    expect(new URL((await google.json()).url).host).toBe("accounts.google.com")
    expect((await start("microsoft")).status).toBe(404) // not configured on this server
    const stranger = `p22-social-${randomBytes(4).toString("hex")}@noov.test`
    const [local] = await q(`select id, "emailVerified" from "user" where email=$1`, [user])
    try {
      // Isolate the Google authority check from the local verification gate.
      await qa(`update "user" set "emailVerified"=true where id=$1`, [local.id])
      const snapshot = async () => ({ users: await q(`select id from "user" order by id`), accounts: await q(`select id from account order by id`), sessions: await q(`select id from session order by id`) })
      const before = await snapshot()
      const p = Bun.spawn([process.execPath, "-e", `
        const {auth}=await import("./server/auth.ts");
        const {pool}=await import("./server/db.ts");
        const {handleOAuthUserInfo}=await import("better-auth/oauth2");
        const {runWithRequestState}=await import("@better-auth/core/context");
        try {
          const context=await auth.$context, google=context.socialProviders.find((p)=>p.id==="google");
          const run=(email,id)=>runWithRequestState(new WeakMap(),()=>handleOAuthUserInfo({context}, {
            userInfo:{id,email,emailVerified:true,name:"P22"},
            account:{providerId:"google",accountId:id}, disableSignUp:google.options.disableSignUp,
            source:{method:"oauth",oauth:{providerId:"google",profile:{email,email_verified:true}}}
          })).then(r=>r.error,e=>e.body?.code);
          console.log(JSON.stringify([await run(${JSON.stringify(stranger)},"g-stranger"),await run(${JSON.stringify(user)},"g-unlinked")]));
        } finally {await pool.end()}
      `], { env: { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", GOOGLE_CLIENT_ID: "p22-google", GOOGLE_CLIENT_SECRET: "p22-secret" }, stdout: "pipe", stderr: "pipe" })
      const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
      expect({ code, err: code ? err : "" }).toEqual({ code: 0, err: "" })
      expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual(["signup disabled", "account_not_linked"])
      expect(await snapshot()).toEqual(before)
    } finally { await qa(`update "user" set "emailVerified"=$2 where id=$1`, [local.id, local.emailVerified]) }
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

describe("P25 step-up v2: a critical action takes an authenticator code or an emailed code, never a password", () => {
  let port = 0, base = ""
  const mail: { to: string; subject: string; text: string; html?: string }[] = []
  /** SES fixture failure mode: while set, every send signals `arrived`, waits for `release`, then answers 500 (the SDK
   *  retries once, so a one-shot failure would be masked by its second attempt). */
  let sesFailure: { codes: string[]; arrived: () => void; release: Promise<void> } | undefined
  let ses: ReturnType<typeof Bun.serve> | undefined, srv: ReturnType<typeof Bun.spawn> | undefined
  let operator = "", target = "", codeless = "", second = "", operatorId = "", targetId = "", codelessId = "", secondId = "", pin = "", sid = ""
  let jar: Jar, secondJar: Jar, ceiling: { resource: string; action: string }[] = []
  const hex = randomBytes(4).toString("hex")
  /** Better Auth endpoint call with a fixture session (same shape as the v3 proof). */
  const auth = (path: string, body: unknown, who: Jar, extra: Record<string, string> = {}) =>
    req(A_HOST, `/api/auth${path}`, { method: "POST", jar: who, headers: { ...json(0), origin: `http://${A_HOST}`, ...extra }, body: JSON.stringify(body) })
  /** POST /v1/step-up/email-code: no body (confirm an action), a JSON body, or a raw one. */
  const send = (who: Jar = jar, body?: Record<string, unknown>, raw?: string) => req(A_HOST, "/v1/step-up/email-code", {
    method: "POST", jar: who, headers: { ...json(0), origin: ORIGIN }, ...((body !== undefined || raw !== undefined) && { body: raw ?? JSON.stringify(body) }) })
  const suspend = (body: unknown, who: Jar = jar) => req(A_HOST, `/v1/engine/users/${targetId}`,
    { method: "PATCH", jar: who, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const outcome = async (r: Response) => [r.status, (await r.json()).code] as const
  const banned = async () => (await q<{ banned: boolean }>(`select banned from "user" where id=$1`, [targetId]))[0]!.banned
  const codeRows = () => q<{ value: string }>(`select value from verification where identifier=$1`, [`noov:step-up-email:${operatorId}:${sid}`])
  const mailedTo = (email: string) => {
    const code = /code is (\d{6})\./.exec(mail.findLast((m) => m.to === email)?.text ?? "")?.[1]
    if (!code) throw new Error(`no confirmation code mailed to ${email}`)
    return code
  }
  const codeIn = () => mailedTo(operator)
  const sessionOf = async (who: Jar) => ((await (await req(A_HOST, "/api/auth/get-session", { jar: who })).json()).session as { id: string }).id
  /** Every send leaves a record that is its session's 30 s cooldown (r2 C4): move those of this user out of the way.
   *  (The issuance rows go along, which is where the previous server kept that cooldown.) */
  const pastCooldown = (userId: string) => q(`update verification set "createdAt"=clock_timestamp()-interval '31 seconds' where starts_with(identifier,$1) or starts_with(identifier,$2)`,
    [`noov:step-up-send:${userId}`, `noov:step-up-enroll:${userId}:`])
  /** A fresh account that signs in once with a password and then loses it: the passwordless state of an SSO, linked or
   *  passkey account, with a live session to enrol from. */
  const passwordless = async (n: number) => {
    const email = `p25-code-${hex}-${n}@noov.test`, id = await cli("user", email, `P25 Code Only ${n}`)
    const who = await signIn(A_HOST, email)
    await qa(`delete from account where "userId"=$1 and "providerId"='credential'`, [id])
    return { who, id, email }
  }
  /** Wait until a backend is blocked by `pid` inside a statement that looks like `statement` (default: any). */
  const blockedBy = async (pid: number, statement = "%") => {
    for (let n = 0; ; n++) {
      const waiting = await q(`select 1 from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid)) and query like $2`, [pid, statement])
      if (waiting.length) return
      if (n > 2000) throw new Error("the request never waited for the test's lock")
      await Bun.sleep(5)
    }
  }
  /** Sleep past the `left` seconds a row still has, then wait (bounded) until no row answers `live`: under load the
   *  database container's clock can trail the host's by more than the margin. */
  const runOut = async (left: number, live: string, params: unknown[]) => {
    await Bun.sleep(Math.ceil(left * 1000) + 100)
    for (let n = 0; n < 250 && (await q(live, params)).length; n++) await Bun.sleep(20)
  }
  const sessionLive = `select 1 from session where id=$1 and "expiresAt">clock_timestamp()`
  const codeLive = `select 1 from verification where identifier=$1 and "expiresAt">clock_timestamp()`
  /** The console's proof that the verify step confirmed the backup codes the page received. */
  const binding = (codes: string[]) => createHash("sha256").update(JSON.stringify(codes)).digest("hex")
  /** An account's enrolment lock as PostgreSQL lists it: one row (the backend that holds it) per session holding it, so
   *  none once a request is over. An int4 key is sign-extended to PostgreSQL's 64-bit advisory key: `objid` is its low
   *  half, `classid` 0, or 4294967295 when the hash is negative. */
  const enrolLocks = (id: string) => q(`select pid from pg_locks where locktype='advisory' and database=(select oid from pg_database where datname=current_database())
    and classid=((hashtext($1)::bigint>>32)&4294967295)::oid and objid=(hashtext($1)::bigint&4294967295)::oid`, [`enroll:${id}`])
  const sessionsOf = (id: string) => q(`select id,"expiresAt","updatedAt" from session where "userId"=$1 order by id`, [id])
  /** A step-up server (the email sender pointed at the fixture): the group's own, or one more for a single proof. */
  const stepUp = (at: number, sesPort: number) => spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(at),
    AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${sesPort}`,
    AWS_ENDPOINT_URL: `http://127.0.0.1:${sesPort}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
    AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" })
  /** A step-up server of its own, on the same database: the two connections of its pool are one proof's whole budget, and
   *  nothing a proof does to them reaches the other proofs. `stop` it when done. */
  const alone = async () => {
    const at = await freePort(), base = `http://127.0.0.1:${at}`, own = stepUp(at, ses!.port!)
    try {
      await waitHealthy(base, "a step-up server of its own", own)
      return { base, stop: () => stopServer(own) }
    } catch (e) { await stopServer(own); throw e }
  }
  /** Every request `f` makes goes to one server of its own; afterwards back to the group's. */
  const on = async <A>(at: string, f: () => Promise<A>): Promise<A> => { const was = reqBase; reqBase = at; try { return await f() } finally { reqBase = was } }
  /** Hold an enrolment's transaction just before it writes `table`: inside the account lock and past the ACL fence, until
   *  `open()`. `held` waits until a request is there. */
  const heldAt = async (table: '"twoFactor"' | "verification", key: number) => {
    await q(`create function noov_p25_gate${key}() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(${key}); return null; end $$`)
    await q(`create trigger noov_p25_gate${key} before insert or update on ${table} for each statement execute function noov_p25_gate${key}()`)
    const gate = await db.connect()
    let opened = false
    const open = async () => {
      if (opened) return
      opened = true
      await gate.query(`select pg_advisory_unlock(${key})`).catch(() => {})
      gate.release()
    }
    try {
      await gate.query(`select pg_advisory_lock(${key})`)
      const { rows: [{ pid }] } = await gate.query("select pg_backend_pid() pid")
      return { held: () => blockedBy(pid), open, drop: async () => {
        await open()
        await q(`drop trigger if exists noov_p25_gate${key} on ${table}`)
        await q(`drop function if exists noov_p25_gate${key}()`)
      } }
    } catch (e) { await open(); throw e }
  }
  /** Run against the main proof server, which has no email sender. */
  const withoutEmail = async (f: () => Promise<void>) => { reqBase = BASE; try { await f() } finally { reqBase = base } }
  beforeAll(async () => {
    ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string }; Html?: { Data: string } } } } }
      const failure = sesFailure
      if (failure) {
        failure.codes.push(/code is (\d{6})\./.exec(b.Content.Simple.Body.Text.Data)![1]!)
        failure.arrived(); await failure.release
        return new Response(null, { status: 500 })
      }
      mail.push({ to: b.Destination.ToAddresses[0]!, subject: b.Content.Simple.Subject.Data, text: b.Content.Simple.Body.Text.Data, html: b.Content.Simple.Body.Html?.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    operator = `p25-ops-${hex}@noov.test`, target = `p25-user-${hex}@noov.test`, codeless = `p25-code-${hex}@noov.test`, second = `p25-second-${hex}@noov.test`
    operatorId = await cli("user", operator, "P25 Operator"), targetId = await cli("user", target, "P25 Target")
    codelessId = await cli("user", codeless, "P25 Code Only"), secondId = await cli("user", second, "P25 Second Operator")
    pin = await ORG("noovoleum")
    ceiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    // platform_admin holds user management and session revocation; the ceiling leaves exactly those two.
    for (const who of [operatorId, secondId]) await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), pin, who])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:user": ["manage"], "auth:session": ["revoke"] }))
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    srv = stepUp(port, ses.port!)
    await waitHealthy(`${base}`, "step-up email server", srv)
    jar = await signIn(A_HOST, operator)
    secondJar = await signIn(A_HOST, second)
    sid = (await (await req(A_HOST, "/api/auth/get-session", { jar })).json()).session.id as string
    reqBase = base
  }, 120_000)
  afterAll(async () => {
    reqBase = BASE
    await stopServer(srv); ses?.stop(true)
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling, (r) => r.resource)).map(([key, rows]) => [key, rows!.map((r) => r.action)]))))
    await qa(`delete from member where "organizationId"=$1 and "userId"=any($2::text[])`, [pin, [operatorId, secondId]])
  })
  beforeEach(async () => {
    mail.length = 0; sesFailure = undefined
    // Every step-up row (codes, tries, send budget, replay markers) of every fixture account starts clean.
    await q(`delete from verification where starts_with(identifier,$1)`, ["noov:step-up-"])
    await qa(`update "user" set banned=false,"banExpires"=null,"banReason"=null where id=$1`, [targetId])
  })

  test("an emailed code confirms exactly one action: mailed to the signed-in user, stored hashed, consumed by the commit", async () => {
    const sent = await send()
    expect([sent.status, await sent.json(), sent.headers.getSetCookie()]).toEqual([200, { ok: true }, []])
    expect(mail).toHaveLength(1)
    const code = /code is (\d{6})\./.exec(mail[0]!.text)![1]!
    expect([mail[0]!.to, mail[0]!.subject, mail[0]!.text]).toEqual([operator, "Your Noovoleum confirmation code", expect.stringContaining(`confirmation code is ${code}. It expires in 5 minutes.`)])
    const html = mail[0]?.html ?? ""
    expect(html.includes("Confirm a security action") && html.includes(`>${code}</`) && html.includes("5 minutes")).toBe(true)
    expect(/<(a|img|script)\b/i.test(html)).toBe(false)
    const [row] = await codeRows()
    expect(row!.value).toBe(`${createHmac("sha256", env.BETTER_AUTH_SECRET!).update(code).digest("base64url")}:0`)
    // It is a confirmation code, not a sign-in code.
    expect((await req(A_HOST, "/api/auth/sign-in/email-otp", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: operator, otp: code }) })).status).toBe(400)
    const confirmed = await suspend({ suspended: true, method: "email", code })
    expect([confirmed.status, await confirmed.json(), confirmed.headers.getSetCookie()]).toEqual([200, { ok: true, failed: 0 }, []])
    expect(await banned()).toBe(true)
    expect(await codeRows()).toEqual([]) // consumed with the action
    expect(mail).toHaveLength(1)
  })

  test("three wrong emailed codes lock it; the right one is then refused and nothing changes", async () => {
    expect((await send()).status).toBe(200)
    const code = codeIn(), wrong = code === "000000" ? "111111" : "000000"
    for (const tries of [1, 2, 3]) {
      expect(await outcome(await suspend({ suspended: true, method: "email", code: wrong }))).toEqual([403, "step_up_failed"])
      expect((await codeRows())[0]!.value.endsWith(`:${tries}`)).toBe(true)
    }
    // A locked code says so: only a new one can work.
    expect(await outcome(await suspend({ suspended: true, method: "email", code }))).toEqual([403, "step_up_locked"])
    expect([await banned(), mail.length]).toEqual([false, 1])
  })

  for (const misses of [0, 2]) test(`review r6 K2: an intervening miss at ${misses} misses ${misses ? "locks the code" : "leaves the code usable"}`, async () => {
    expect((await send()).status).toBe(200)
    const code = codeIn(), wrong = code === "000000" ? "111111" : "000000"
    const confirm = (code: string) => suspend({ suspended: true, method: "email", code }).then(outcome)
    for (let n = 0; n < misses; n++) expect(await confirm(wrong)).toEqual([403, "step_up_failed"])
    const attempt = `noov:step-up-attempt:${operatorId}`
    if (!misses) await q(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt")
      values($1,$2,'0',clock_timestamp()+interval '5 minutes',now(),now())`, [randomUUID(), attempt])
    const holder = await db.connect()
    let correct: ReturnType<typeof confirm> | undefined, incorrect: ReturnType<typeof confirm> | undefined
    try {
      await holder.query("begin")
      await holder.query(`select id from verification where identifier=$1 for update`, [attempt])
      const { rows: [{ pid }] } = await holder.query("select pg_backend_pid() pid")
      correct = confirm(code)
      void correct.catch(() => {})
      await blockedBy(pid, "update verification set value=%") // correct request holds the ACL fence while verifying
      const [{ pid: verifier }] = await q(`select pid from pg_stat_activity where $1=any(pg_blocking_pids(pid))`, [pid])
      incorrect = confirm(wrong)
      void incorrect.catch(() => {})
      await blockedBy(verifier, "select revision from acl_revision%") // first in line for the fence once verification commits
      await holder.query("rollback")
      expect(await incorrect).toEqual([403, "step_up_failed"])
      expect(await correct).toEqual(misses ? [403, "step_up_required"] : [200, undefined])
      expect(await banned()).toBe(!misses)
      if (misses) expect((await codeRows())[0]!.value.endsWith(":3")).toBe(true)
      else expect(await codeRows()).toEqual([])
    } finally {
      await holder.query("rollback").catch(() => {})
      holder.release()
      await Promise.allSettled([correct, incorrect])
    }
  })

  test("a code belongs to the session that asked for it", async () => {
    await send()
    const code = codeIn()
    const elsewhere = await signIn(A_HOST, operator) // same account, another browser
    expect(await outcome(await suspend({ suspended: true, method: "email", code }, elsewhere))).toEqual([403, "step_up_required"])
    expect((await codeRows())[0]!.value.endsWith(":0")).toBe(true) // that try spent none of the three
    expect((await suspend({ suspended: true, method: "email", code })).status).toBe(200)
    expect(await banned()).toBe(true)
  })

  test("a used code cannot confirm a second action", async () => {
    await send()
    const code = codeIn()
    expect((await suspend({ suspended: true, method: "email", code })).status).toBe(200)
    expect(await outcome(await suspend({ suspended: false, method: "email", code }))).toEqual([403, "step_up_required"])
    expect(await banned()).toBe(true)
    expect(mail).toHaveLength(1)
  })

  test("the body carries method + code only: a password is an unknown key and never a factor", async () => {
    for (const body of [{ suspended: true, password: PW, code: "123456" }, { suspended: true, password: PW, method: "totp", code: "123456" }, { password: PW }])
      expect(await outcome(await suspend(body))).toEqual([400, "invalid_request"])
    for (const body of [{ suspended: true, code: "123456" }, { suspended: true, method: "email" }, { suspended: true, method: "password", code: PW },
      { suspended: true, method: "email", code: "12ab56" }, { suspended: true, method: "totp", code: "123456" }])
      expect(await outcome(await suspend(body))).toEqual([403, "step_up_required"])
    expect([await banned(), mail.length]).toEqual([false, 0])
  })

  test("sending: one code per 30 seconds, same origin, a live session, and only for an operator of critical actions", async () => {
    expect((await send()).status).toBe(200)
    expect(await outcome(await send())).toEqual([429, "step_up_send_limit"])
    expect(mail).toHaveLength(1)
    expect(await outcome(await req(A_HOST, "/v1/step-up/email-code", { method: "POST", jar, headers: { origin: "https://elsewhere.test" } }))).toEqual([403, "invalid_origin"])
    expect(await outcome(await req(A_HOST, "/v1/step-up/email-code", { method: "POST", headers: { origin: ORIGIN } }))).toEqual([401, "unauthorized"])
    const outsider = await signIn(A_HOST, target) // an account with no critical action to confirm
    expect(await outcome(await send(outsider))).toEqual([403, "forbidden"])
    expect(mail).toHaveLength(1)
  })

  test("at most five codes per user in 15 minutes, counted across the user's sessions", async () => {
    // Six browsers of one account: each has its own 30 s cooldown, all share one mailbox.
    const browsers: Jar[] = []
    for (let n = 0; n < 6; n++) browsers.push(await signIn(A_HOST, operator))
    for (const who of browsers.slice(0, 5)) expect((await send(who)).status).toBe(200)
    expect(mail).toHaveLength(5)
    expect(await outcome(await send(browsers[5]!))).toEqual([429, "step_up_send_budget"])
    expect(mail).toHaveLength(5)
  })

  test("the 15-minute budget is a trailing window: a burst at the edge of the old fixed window is refused", async () => {
    // Nine browsers of one account. The first five codes went out together. It is now 15 minutes and a second after the
    // first of them, and one minute and a second after the other four.
    const browsers: Jar[] = []
    for (let n = 0; n < 9; n++) browsers.push(await signIn(A_HOST, operator))
    for (const who of browsers.slice(0, 5)) expect((await send(who)).status).toBe(200)
    const budget = `noov:step-up-send:${operatorId}`
    const [first] = await q<{ id: string }>(`select id from verification where identifier=$1 order by "createdAt",id limit 1`, [budget])
    await q(`update verification set "createdAt"="createdAt"-case when id=$2 then interval '15 minutes 1 second' else interval '1 minute 1 second' end,
      "expiresAt"="expiresAt"-case when id=$2 then interval '15 minutes 1 second' else interval '1 minute 1 second' end where identifier=$1`, [budget, first!.id])
    // Four of the five are still inside the trailing 15 minutes: one more code fits, then the budget is spent.
    expect((await send(browsers[5]!)).status).toBe(200)
    for (const who of browsers.slice(6)) expect(await outcome(await send(who))).toEqual([429, "step_up_send_budget"])
    expect(mail).toHaveLength(6)
  })

  test("the 30-second cooldown outlives the code it mailed", async () => {
    expect((await send()).status).toBe(200)
    expect((await suspend({ suspended: true, method: "email", code: codeIn() })).status).toBe(200)
    expect(await codeRows()).toEqual([]) // the code is gone with the action
    expect(await outcome(await send())).toEqual([429, "step_up_send_limit"]) // the record of its send is not
    expect(mail).toHaveLength(1)
    expect((await send(await signIn(A_HOST, operator))).status).toBe(200) // and it is that session's own
  })

  test("a session that expires while its code request waits to reserve does not spend the send budget", async () => {
    const who = await signIn(A_HOST, operator), own = await sessionOf(who)
    // Live for two more seconds only: it runs out while the request below waits for the reservation's lock. (It cannot
    // be expired there by a fixture write: a write on `session` takes that same lock.)
    await qa(`update session set "expiresAt"=clock_timestamp()+interval '2 seconds' where id=$1`, [own])
    const holder = await db.connect()
    let pending: Promise<Response> | undefined
    try {
      // The request has looked its session up, live, and now waits for the reservation's lock.
      await holder.query("begin")
      await holder.query("select revision from acl_revision where one for update")
      const { rows: [{ pid }] } = await holder.query("select pg_backend_pid() pid")
      pending = send(who)
      void pending.catch(() => {})
      await blockedBy(pid)
      const left = (await q<{ left: number }>(`select extract(epoch from "expiresAt"-clock_timestamp())::float8 left from session where id=$1`, [own]))[0]!.left
      expect(left).toBeGreaterThan(0) // seen while the session was still live
      await runOut(left, sessionLive, [own])
      expect(await q(sessionLive, [own])).toEqual([])
      await holder.query("rollback")
    } finally { await holder.query("rollback").catch(() => {}); holder.release() }
    expect(await outcome(await pending!)).toEqual([401, "unauthorized"])
    expect([mail.length, (await q(`select 1 from verification where starts_with(identifier,$1)`, [`noov:step-up-send:${operatorId}`])).length]).toEqual([0, 0])
  })

  test("a send the mail service refuses leaves no live code, even after a wrong try rewrote it meanwhile", async () => {
    let arrive!: () => void, release!: () => void
    const arrived = new Promise<void>((ok) => { arrive = ok }), gate = new Promise<void>((ok) => { release = ok })
    const failure = { codes: [] as string[], arrived: () => arrive(), release: gate }
    sesFailure = failure
    const pending = send() // the code row is committed before the mail goes out
    await arrived
    const wrong = failure.codes[0] === "000000" ? "111111" : "000000"
    expect(await outcome(await suspend({ suspended: true, method: "email", code: wrong }))).toEqual([403, "step_up_failed"])
    const [row] = await codeRows()
    expect(row!.value.endsWith(":1")).toBe(true) // a wrong try rewrote the stored value while the send was in flight
    release()
    expect((await pending).status).toBe(503)
    sesFailure = undefined // the service is back; only now may the fixture record mail again
    expect(await codeRows()).toEqual([]) // withdrawn by its own id
    expect((await send()).status).toBe(200) // not left behind to hold the 30 s cooldown
    expect(mail).toHaveLength(1)
  })

  test("an emailed code that expires while its action commits confirms nothing", async () => {
    expect((await send()).status).toBe(200)
    const own = `noov:step-up-email:${operatorId}:${sid}`
    // One counted attempt first, so that the action below does not delete anything before its issuance does.
    const wrong = codeIn() === "000000" ? "111111" : "000000"
    expect(await outcome(await suspend({ suspended: true, method: "email", code: wrong }))).toEqual([403, "step_up_failed"])
    // Live for three more seconds only. The issuance DELETE itself is then held at a test-controlled point: a BEFORE
    // STATEMENT trigger on `verification` waits on an advisory lock the test holds. It runs before the statement has
    // looked at a single row, so what the DELETE's own WHERE clause sees is decided after the gate opens (r2 C8).
    await q(`update verification set "expiresAt"=clock_timestamp()+interval '3 seconds' where identifier=$1`, [own])
    await q(`create function noov_p25_gate() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(42525); return null; end $$`)
    await q(`create trigger noov_p25_gate before delete on verification for each statement execute function noov_p25_gate()`)
    const gate = await db.connect()
    let action: Promise<Response> | undefined
    try {
      await gate.query("select pg_advisory_lock(42525)")
      const { rows: [{ pid }] } = await gate.query("select pg_backend_pid() pid")
      action = suspend({ suspended: true, method: "email", code: codeIn() })
      void action.catch(() => {}) // Observed below after the gate opens, including on fixture failure.
      await blockedBy(pid, "delete from verification where id=%")
      // The action was still looking at a live code, or the refusal below would say nothing about the delete.
      const left = (await q<{ left: number }>(`select extract(epoch from "expiresAt"-clock_timestamp())::float8 left from verification where identifier=$1`, [own]))[0]!.left
      expect(left).toBeGreaterThan(0)
      // The code runs out while the delete cannot look yet.
      await runOut(left, codeLive, [own])
      expect(await q(codeLive, [own])).toEqual([])
      await gate.query("select pg_advisory_unlock(42525)")
      expect(await outcome(await action)).toEqual([403, "step_up_required"])
      expect([await banned(), mail.length, (await codeRows()).length]).toEqual([false, 1, 1]) // refused, and not consumed
    } finally {
      await gate.query("select pg_advisory_unlock(42525)").catch(() => {})
      gate.release()
      await action?.catch(() => {})
      await q(`drop trigger if exists noov_p25_gate on verification`)
      await q(`drop function if exists noov_p25_gate()`)
    }
  })

  test("an emailed code that expires while its action waits for another transaction's lock on the code row confirms nothing", async () => {
    expect((await send()).status).toBe(200)
    const own = `noov:step-up-email:${operatorId}:${sid}`
    await q(`update verification set "expiresAt"=clock_timestamp()+interval '3 seconds' where identifier=$1`, [own])
    const holder = await db.connect()
    let action: Promise<Response> | undefined
    try {
      // A lock and nothing else. A statement that waited on a lock-only holder is not re-checked against its WHERE
      // clause when the lock is released: only a lock taken before the delete, and the delete's own expiry test after
      // it, refuse here (r2 #3).
      await holder.query("begin")
      await holder.query(`select id from verification where identifier=$1 for update`, [own])
      const { rows: [{ pid }] } = await holder.query("select pg_backend_pid() pid")
      action = suspend({ suspended: true, method: "email", code: codeIn() })
      void action.catch(() => {})
      await blockedBy(pid)
      const left = (await q<{ left: number }>(`select extract(epoch from "expiresAt"-clock_timestamp())::float8 left from verification where identifier=$1`, [own]))[0]!.left
      expect(left).toBeGreaterThan(0) // seen while the code was still live
      await runOut(left, codeLive, [own])
      expect(await q(codeLive, [own])).toEqual([])
      await holder.query("rollback")
      expect(await outcome(await action)).toEqual([403, "step_up_required"])
      expect([await banned(), mail.length, (await codeRows()).length]).toEqual([false, 1, 1])
    } finally {
      await holder.query("rollback").catch(() => {})
      holder.release()
      await action?.catch(() => {})
    }
  })

  test("a still-live step-up issuance is not spent when its session expires during the row lock wait", async () => {
    const who = await signIn(A_HOST, operator), own = await sessionOf(who)
    expect((await send(who)).status).toBe(200)
    const identifier = `noov:step-up-email:${operatorId}:${own}`
    const issuance = () => q(`select id,value from verification where identifier=$1 and "expiresAt">clock_timestamp()`, [identifier])
    const before = await issuance()
    expect(before).toHaveLength(1)
    await qa(`update session set "expiresAt"=clock_timestamp()+interval '3 seconds' where id=$1`, [own])
    const holder = await db.connect()
    let action: Promise<Response> | undefined
    try {
      await holder.query("begin")
      await holder.query(`select id from verification where identifier=$1 for update`, [identifier])
      const { rows: [{ pid }] } = await holder.query("select pg_backend_pid() pid")
      action = suspend({ suspended: true, method: "email", code: codeIn() }, who)
      void action.catch(() => {})
      await blockedBy(pid, "select id from verification where id=%for update")
      const left = (await q<{ left: number }>(`select extract(epoch from "expiresAt"-clock_timestamp())::float8 left from session where id=$1`, [own]))[0]!.left
      expect(left).toBeGreaterThan(0)
      await runOut(left, sessionLive, [own])
    } finally {
      await holder.query("rollback").catch(() => {})
      holder.release()
    }
    expect(await outcome(await action!)).toEqual([403, "step_up_required"])
    expect([await banned(), await issuance()]).toEqual([false, before])
  })

  test("one emailed code commits exactly one action, and an action that rolls back leaves it usable", async () => {
    expect((await send()).status).toBe(200)
    const code = codeIn()
    // Refused after the recheck, inside the same transaction: the consume rolls back with it.
    const own = `/v1/engine/users/${operatorId}`
    expect(await outcome(await req(A_HOST, own, { method: "PATCH", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ suspended: true, method: "email", code }) }))).toEqual([403, "protected_user"])
    expect((await codeRows())[0]!.value.endsWith(":0")).toBe(true)
    const both = await Promise.all([suspend({ suspended: true, method: "email", code }), suspend({ suspended: true, method: "email", code })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 403])
    expect(await outcome(both.find((r) => r.status === 403)!)).toEqual([403, "step_up_required"])
    expect([await banned(), (await codeRows()).length]).toEqual([true, 0])
  })

  test("a code request and a step-up leave a session that is due for renewal exactly as it is, never remove an expired one, and an ordinary engine route still renews it", async () => {
    const sessions = () => q(`select id,"expiresAt","updatedAt" from session where "userId"=$1 order by id`, [operatorId])
    // Past the daily renewal age (7 days, extended once a day while used): Better Auth's own session lookup renews it.
    await qa(`update session set "expiresAt"=clock_timestamp()+interval '6 days'-interval '1 minute' where "userId"=$1`, [operatorId])
    const aged = await sessions()
    const sent = await send(), stepped = await suspend({ suspended: false, method: "email", code: codeIn() })
    expect([sent.status, sent.headers.getSetCookie(), stepped.status, stepped.headers.getSetCookie()]).toEqual([200, [], 200, []])
    expect(await sessions()).toEqual(aged)
    // Renewal must reach an engine-only browser even if the ensuing operation is refused.
    const ordinary = await req(A_HOST, `/v1/engine/users/${targetId}`, { jar })
    expect(ordinary.status).toBe(403)
    expect(ordinary.headers.getSetCookie()).toContainEqual(expect.stringMatching(/session_token=.*Max-Age=604800/i))
    const renewed = await sessions()
    expect(renewed.map((row) => row.id)).toEqual(aged.map((row) => row.id))
    expect(renewed.find((row) => row.id === sid)!.expiresAt.getTime()).toBeGreaterThan(aged.find((row) => row.id === sid)!.expiresAt.getTime())
    expect(renewed.find((row) => row.id === sid)!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6.9 * 24 * 3600 * 1000)
    await qa(`update session set "expiresAt"=clock_timestamp()+interval '6 days'-interval '1 minute' where "userId"=$1`, [operatorId])
    const gone = await signIn(A_HOST, operator)
    const expired = (await q<{ id: string }>(`select id from session where "userId"=$1 order by "createdAt" desc limit 1`, [operatorId]))[0]!.id
    await qa(`update session set "expiresAt"=clock_timestamp()-interval '1 second' where id=$1`, [expired])
    expect(await outcome(await send(gone))).toEqual([401, "unauthorized"])
    expect(await outcome(await suspend({ suspended: true, method: "email", code: "123456" }, gone))).toEqual([401, "unauthorized"])
    expect((await q(`select 1 from session where id=$1`, [expired])).length).toBe(1) // looked at, not removed
  })

  test("without an email sender there is no email method", async () => withoutEmail(async () => {
    expect(await outcome(await send())).toEqual([404, "step_up_email_unavailable"])
    expect(await outcome(await suspend({ suspended: true, method: "email", code: "123456" }))).toEqual([403, "step_up_email_unavailable"])
    expect([await banned(), mail.length]).toEqual([false, 0])
  }))

  test("an account with a password still gives it to enrol", async () => {
    expect((await auth("/two-factor/enable", {}, await signIn(A_HOST, target))).status).toBe(400)
  })

  test("an account without a password enrols only with the code mailed to its own session, spent once the authenticator is verified", async () => {
    const who = await signIn(A_HOST, codeless), elsewhere = await signIn(A_HOST, codeless) // the same account in another browser
    // SSO, linked and passkey accounts have no credential row (nor, from here on, a password sign-in).
    await qa(`delete from account where "userId"=$1 and "providerId"='credential'`, [codelessId])
    // Without an email sender there is no proof to give, so no enrolment at all.
    await withoutEmail(async () => {
      expect(await outcome(await auth("/two-factor/enable", {}, who))).toEqual([403, "enroll_code_required"])
      expect(await outcome(await send(who, { purpose: "enroll" }))).toEqual([404, "step_up_email_unavailable"])
      expect((await q(`select 1 from "twoFactor" where "userId"=$1`, [codelessId])).length).toBe(0)
    })
    const own = `noov:step-up-enroll:${codelessId}:${((await (await req(A_HOST, "/api/auth/get-session", { jar: who })).json()).session as { id: string }).id}`
    const enrolRows = () => q<{ id: string; value: string }>(`select id,value from verification where identifier=$1`, [own])
    // A session alone is not enough.
    expect(await outcome(await auth("/two-factor/enable", {}, who))).toEqual([403, "enroll_code_required"])
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    expect([mail[0]!.to, mail[0]!.subject]).toEqual([codeless, "Your Noovoleum confirmation code"])
    const code = mailedTo(codeless)
    // The code belongs to the session that asked for it: the same account in another browser cannot use it.
    expect(await outcome(await auth("/two-factor/enable", {}, elsewhere, { "x-auth-enroll-code": code }))).toEqual([403, "enroll_code_required"])
    // Three wrong tries lock it; a new code replaces the locked one.
    const wrong = code === "000000" ? "111111" : "000000"
    for (const tries of [1, 2, 3]) {
      expect(await outcome(await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": wrong }))).toEqual([403, "enroll_code_failed"])
      expect((await enrolRows())[0]!.value.endsWith(`:${tries}`)).toBe(true)
    }
    expect(await outcome(await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": code }))).toEqual([403, "enroll_code_locked"])
    await pastCooldown(codelessId)
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    const live = mailedTo(codeless)
    const pending = await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": live })
    expect(pending.status).toBe(200)
    const { totpURI, backupCodes } = await pending.json() as { totpURI: string; backupCodes: string[] }
    const secret = new URL(totpURI).searchParams.get("secret")!
    // The confirm step checks the mailed code again. A wrong authenticator code leaves both it and the factor pending.
    const headers = { "x-auth-enrollment": binding(backupCodes), "x-auth-enroll-code": live }
    expect(await outcome(await auth("/two-factor/verify-totp", { code: wrongTotp(secret) }, who, headers))).toEqual([401, "INVALID_CODE"])
    expect(await outcome(await auth("/two-factor/verify-totp", { code: totp(secret) }, who, { "x-auth-enrollment": headers["x-auth-enrollment"] }))).toEqual([403, "enroll_code_required"])
    expect([(await enrolRows()).map((row) => row.value.endsWith(":0")), await q(`select verified from "twoFactor" where "userId"=$1`, [codelessId])]).toEqual([[true], [{ verified: false }]]) // no try spent on either
    const confirmed = await auth("/two-factor/verify-totp", { code: totp(secret) }, who, headers)
    expect([confirmed.status, confirmed.headers.get("x-auth-enrollment-confirmed")]).toEqual([200, "true"])
    expect(await enrolRows()).toEqual([]) // spent by the request that verified the factor, before it was written
    expect((await (await req(A_HOST, "/v1/me", { jar: who })).json() as { mfaEnabled: boolean }).mfaEnabled).toBe(true)
    // An account with a password proves it with the password instead: no enrolment code is ever mailed to one.
    expect(await outcome(await send(jar, { purpose: "enroll" }))).toEqual([403, "forbidden"])
    // The purpose is the only body the route takes.
    for (const bad of [send(jar, { purpose: "disable" }), send(jar, { purpose: "enroll", to: target }), send(jar, undefined, "not json")])
      expect(await outcome(await bad)).toEqual([400, "invalid_request"])
    expect(mail.filter((m) => m.to === operator)).toHaveLength(0)
  })

  test("two wrong enrolment codes sent at once are one counted try and one request refused as busy; the third wrong try locks the code", async () => {
    const { who, id, email } = await passwordless(1)
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    const own = `noov:step-up-enroll:${id}:${await sessionOf(who)}`
    const tries = async () => (await q<{ value: string }>(`select value from verification where identifier=$1`, [own]))[0]!.value.split(":")[1]
    const code = mailedTo(email), wrong = code === "000000" ? "111111" : "000000"
    const enable = async () => outcome(await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": wrong }))
    // Both tries are in flight together: every counted write starts half a second late, so the second reaches the account
    // while the first still holds it. The previous server let it wait and counted it too; now it is refused at once.
    await q(`create function noov_p25_late() returns trigger language plpgsql as $$ begin perform pg_sleep(0.5); return null; end $$`)
    await q(`create trigger noov_p25_late before update on verification for each statement execute function noov_p25_late()`)
    try {
      const pair = await Promise.all([enable(), enable()])
      expect(pair).toContainEqual([403, "enroll_code_failed"])
      expect(pair).toContainEqual([503, "enroll_busy"])
      expect(await tries()).toBe("1")
    } finally {
      await q(`drop trigger if exists noov_p25_late on verification`)
      await q(`drop function if exists noov_p25_late()`)
    }
    expect([await enable(), await tries()]).toEqual([[403, "enroll_code_failed"], "2"])
    expect([await enable(), await tries()]).toEqual([[403, "enroll_code_failed"], "3"])
    expect(await outcome(await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": code }))).toEqual([403, "enroll_code_locked"])
    expect((await q(`select 1 from "twoFactor" where "userId"=$1`, [id])).length).toBe(0)
  })

  /** A passwordless account with a started setup: the live mailed code, the pending factor, and a `confirm` that sends the
   *  right authenticator code with whichever mailed code it is given, plus the page's backup-code acknowledgement.
   *  `account` is one made before this (a session that holds an app's tokens), else a fresh one. */
  const setup = async (account: number | Awaited<ReturnType<typeof passwordless>>) => {
    const { who, id, email } = typeof account === "number" ? await passwordless(account) : account, own = await sessionOf(who)
    const identifier = `noov:step-up-enroll:${id}:${own}`
    const issuance = () => q<{ id: string; value: string }>(`select id,value from verification where identifier=$1`, [identifier])
    const factors = () => q(`select id,verified from "twoFactor" where "userId"=$1 order by id`, [id])
    const tries = async () => (await issuance())[0]!.value.split(":")[1]
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    const code = mailedTo(email)
    const res = await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": code })
    expect(res.status).toBe(200)
    const { totpURI, backupCodes } = await res.json() as { totpURI: string; backupCodes: string[] }
    const secret = new URL(totpURI).searchParams.get("secret")!
    const confirm = (mailed: string, acknowledgement: string | null = binding(backupCodes)) =>
      auth("/two-factor/verify-totp", { code: totp(secret) }, who,
        { "x-auth-enroll-code": mailed, ...(acknowledgement !== null && { "x-auth-enrollment": acknowledgement }) })
    return { who, id, email, own, identifier, code, secret, backupCodes, issuance, factors, tries, confirm }
  }
  const other = (code: string) => (code === "000000" ? "111111" : "000000") // a six-digit code that is not `code`

  for (const [n, mode] of ["saturated", "rollback", "rollback-ack", "begin"].entries()) {
    test(`review r6 ${n === 0 ? "K1" : "J1"}: enrolment checkout ${mode}`, async () => {
      const { id, who, email } = await passwordless(60 + n)
      expect((await send(who, { purpose: "enroll" })).status).toBe(200)
      const code = mailedTo(email), identifier = `noov:step-up-enroll:${id}:${await sessionOf(who)}`
      const state = async () => [await sessionsOf(id), await q(`select id,value from verification where identifier=$1`, [identifier])]
      const factors = () => q(`select verified from "twoFactor" where "userId"=$1`, [id])
      const before = await state()
      expect(await sh([process.execPath, "test/enrollment-pool.fixture.ts"], { DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0",
        PROOF_ENROLL_MODE: mode, PROOF_ENROLL_COOKIE: cookie(who), PROOF_ENROLL_CODE: code })).toBe("PASS")
      expect([await state(), await enrolLocks(id), await factors()]).toEqual([before, [], n ? [] : [{ verified: false }]])
      if (n) expect((await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": code })).status).toBe(200)
    })
  }

  test("passwordless confirm refuses a wrong emailed code and counts it; under the try limit the right one still confirms", async () => {
    const { confirm, factors, tries, code } = await setup(41)
    const before = await factors()
    for (const n of [1, 2]) {
      expect(await outcome(await confirm(other(code)))).toEqual([403, "enroll_code_failed"])
      expect([await tries(), await factors()]).toEqual([String(n), before])
    }
    expect((await confirm(code)).status).toBe(200)
    expect(await factors()).toEqual([{ ...before[0], verified: true }])
  })

  test("passwordless confirm refuses a locked emailed code and leaves the factor pending", async () => {
    const { confirm, factors, issuance, identifier, code } = await setup(42)
    // The code was locked before this request (three wrong tries earlier): its row keeps the hash and the count.
    await q(`update verification set value=split_part(value,':',1)||':3' where identifier=$1`, [identifier])
    const before = [await factors(), await issuance()]
    expect(await outcome(await confirm(code))).toEqual([403, "enroll_code_locked"])
    expect([await factors(), await issuance()]).toEqual(before)
  })

  test("passwordless confirm refuses a replaced emailed code and leaves the factor pending", async () => {
    const { who, id, email, confirm, factors, tries, code } = await setup(43)
    const before = await factors()
    await pastCooldown(id)
    expect((await send(who, { purpose: "enroll" })).status).toBe(200) // a new code replaces the row this setup started with
    const latest = mailedTo(email), previous = latest !== code ? code : other(code)
    expect(await outcome(await confirm(previous))).toEqual([403, "enroll_code_failed"])
    expect([await tries(), await factors()]).toEqual(["1", before])
    expect((await confirm(latest)).status).toBe(200)
  })

  test("a right authenticator code takes nothing from the account's wrong-code budget", async () => {
    const { id, confirm, factors, issuance, identifier, code } = await setup(44)
    // The right authenticator code with an emailed code that has run out proves nothing, and is not a wrong one.
    await q(`update verification set "expiresAt"=clock_timestamp()-interval '1 second' where identifier=$1`, [identifier])
    const before = await factors(), [expired] = await issuance()
    expect(await outcome(await confirm(code))).toEqual([403, "enroll_code_required"])
    expect([await factors(), await issuance(), (await q(`select 1 from verification where identifier=$1`, [`noov:step-up-enroll-totp:${id}`])).length]).toEqual([before, [expired], 0])
  })

  test("passwordless confirm with no pending setup is refused and writes nothing", async () => {
    const { who, id, email } = await passwordless(45), own = await sessionOf(who)
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    const issuance = () => q(`select id,value from verification where identifier=$1`, [`noov:step-up-enroll:${id}:${own}`])
    const before = await issuance()
    expect(await outcome(await auth("/two-factor/verify-totp", { code: "000000" }, who, { "x-auth-enroll-code": mailedTo(email) }))).toEqual([409, "enrollment_changed"])
    expect([await q(`select 1 from "twoFactor" where "userId"=$1`, [id]), await issuance()]).toEqual([[], before])
  })

  test("passwordless confirm with two pending setups is refused and writes nothing", async () => {
    const { who, id, own, code, confirm, factors, issuance } = await setup(46)
    await qa(`insert into "twoFactor"(id,secret,"backupCodes","userId",verified) select $1,secret,"backupCodes","userId",false
      from "twoFactor" where "userId"=$2`, [randomUUID(), id])
    const pending = await factors()
    expect(pending).toHaveLength(2)
    const before = await issuance()
    expect(await outcome(await confirm(code))).toEqual([409, "enrollment_changed"])
    expect([await factors(), await issuance(), await sessionOf(who)]).toEqual([pending, before, own])
  })

  test("a live-session enrolment that waits past expiry leaves its factor and issuance untouched", async () => {
    const { who, id, email } = await passwordless(6), own = await sessionOf(who)
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    const headers = { "x-auth-enroll-code": mailedTo(email) }
    const started = await auth("/two-factor/enable", {}, who, headers)
    expect(started.status).toBe(200)
    const { totpURI } = await started.json()
    const identifier = `noov:step-up-enroll:${id}:${own}`
    const issuance = () => q(`select id,value from verification where identifier=$1 and "expiresAt">clock_timestamp()`, [identifier])
    const before = await issuance()
    expect(before).toHaveLength(1)
    // Two seconds: well inside the five-second lock timeout the confirm's wait for the row now runs under.
    await qa(`update session set "expiresAt"=clock_timestamp()+interval '2 seconds' where id=$1`, [own])
    const holder = await db.connect()
    let action: Promise<Response> | undefined
    try {
      await holder.query("begin")
      await holder.query(`select id from verification where identifier=$1 for update`, [identifier])
      const { rows: [{ pid }] } = await holder.query("select pg_backend_pid() pid")
      action = auth("/two-factor/verify-totp", { code: totp(new URL(totpURI).searchParams.get("secret")!) }, who, headers)
      void action.catch(() => {})
      await blockedBy(pid)
      const left = (await q<{ left: number }>(`select extract(epoch from "expiresAt"-clock_timestamp())::float8 left from session where id=$1`, [own]))[0]!.left
      expect(left).toBeGreaterThan(0)
      await runOut(left, sessionLive, [own])
    } finally {
      await holder.query("rollback").catch(() => {})
      holder.release()
    }
    const refused = await action!
    // Refused before anything was written: the code is live, the factor pending, the session row still there.
    expect([await issuance(), await q(`select verified from "twoFactor" where "userId"=$1`, [id]), await q(`select id from session where "userId"=$1`, [id])])
      .toEqual([before, [{ verified: false }], [{ id: own }]])
    expect([await outcome(refused), refused.headers.getSetCookie()]).toEqual([[401, "UNAUTHORIZED"], []]) // looked at, not cleared
  })

  test("a failed enrolment commit leaves the same code, factor and session available to retry", async () => {
    const { id, own, code, confirm, issuance, factors } = await setup(2)
    const sessions = () => q(`select id,"expiresAt","updatedAt" from session where "userId"=$1`, [id])
    const flags = () => q(`select "twoFactorEnabled" from "user" where id=$1`, [id])
    const state = async () => [await issuance(), await factors(), await sessions(), await flags()] as const
    const before = await state()
    // Abort at commit, after the code, the factor, the user flag and the session rotation have all been staged.
    await q(`create function noov_p25_refuse_enable() returns trigger language plpgsql as $$ begin
      if new."twoFactorEnabled" and old."twoFactorEnabled" is not true then raise exception 'fixture: enrolment commit refused'; end if; return new; end $$`)
    await q(`create constraint trigger noov_p25_refuse_enable after update on "user" deferrable initially deferred
      for each row execute function noov_p25_refuse_enable()`)
    try {
      const refused = await confirm(code)
      expect(refused.status).toBeGreaterThanOrEqual(500)
      expect(refused.headers.getSetCookie()).toEqual([])
    } finally {
      await q(`drop trigger if exists noov_p25_refuse_enable on "user"`)
      await q(`drop function if exists noov_p25_refuse_enable()`)
    }
    expect(await state()).toEqual(before) // the spend rolled back with everything else
    expect(await enrolLocks(id)).toEqual([]) // and no connection kept the account
    const confirmed = await confirm(code)
    expect([confirmed.status, confirmed.headers.get("x-auth-enrollment-confirmed"), await factors(), await issuance(), await flags()])
      .toEqual([200, "true", [{ ...before[1]![0], verified: true }], [], [{ twoFactorEnabled: true }]])
    expect((await sessions()).map((row) => row.id)).not.toContain(own)
  })

  test("a verified authenticator never meets its live enrolment code, and one code confirms one enrolment", async () => {
    const { who, id, email } = await passwordless(3)
    const own = `noov:step-up-enroll:${id}:${await sessionOf(who)}`
    expect((await send(who, { purpose: "enroll" })).status).toBe(200)
    const code = mailedTo(email)
    const res = await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": code })
    expect(res.status).toBe(200)
    const { totpURI, backupCodes } = await res.json() as { totpURI: string; backupCodes: string[] }
    const headers = { "x-auth-enrollment": binding(backupCodes), "x-auth-enroll-code": code }
    // The database itself refuses to verify this account's factor while its enrolment code is still there.
    const literal = (await q<{ literal: string }>(`select quote_literal($1::text) literal`, [own]))[0]!.literal
    await q(`create function noov_p25_bound() returns trigger language plpgsql as $$ begin
      if new.verified and old.verified is not true and exists (select 1 from verification where identifier = TG_ARGV[0]) then
        raise exception 'factor verified while its enrolment code is live'; end if; return new; end $$`)
    await q(`create trigger noov_p25_bound before update on "twoFactor" for each row execute function noov_p25_bound(${literal})`)
    try {
      // Two confirms with the same code, sent at once: one spends it. The other is refused without touching anything:
      // the account is busy, already set up, or the lookup sees the session the first request just rotated.
      const both = await Promise.all([1, 2].map(() => auth("/two-factor/verify-totp", { code: totp(new URL(totpURI).searchParams.get("secret")!) }, who, headers)))
      const [ok, refused] = [both.filter((r) => r.ok), both.filter((r) => !r.ok)]
      expect([ok.length, refused.length]).toEqual([1, 1])
      expect(ok[0]!.headers.get("x-auth-enrollment-confirmed")).toBe("true")
      expect([[503, "enroll_busy"], [403, "totp_already_set_up"], [401, "UNAUTHORIZED"]]).toContainEqual([...(await outcome(refused[0]!))])
      expect([await q(`select verified from "twoFactor" where "userId"=$1`, [id]), await q(`select 1 from verification where identifier=$1`, [own])]).toEqual([[{ verified: true }], []])
    } finally {
      await q(`drop trigger if exists noov_p25_bound on "twoFactor"`)
      await q(`drop function if exists noov_p25_bound()`)
    }
  })

  test("while an authenticator is pending, wrong codes are limited per account, across its sessions", async () => {
    const who = await signIn(A_HOST, target), other = await signIn(A_HOST, target)
    await q(`delete from "twoFactor" where "userId"=$1`, [targetId])
    try {
      const started = await auth("/two-factor/enable", { password: PW }, who)
      expect(started.status).toBe(200)
      const { totpURI, backupCodes } = await started.json() as { totpURI: string; backupCodes: string[] }
      const secret = new URL(totpURI).searchParams.get("secret")!, headers = { "x-auth-enrollment": binding(backupCodes) }
      // Five wrong codes (the provider itself counts none for a live session)...
      for (let n = 0; n < 5; n++) expect(await outcome(await auth("/two-factor/verify-totp", { code: wrongTotp(secret) }, who, headers))).toEqual([401, "INVALID_CODE"])
      // ...then the right one from the account's other session is still refused, and nothing is verified.
      expect(await outcome(await auth("/two-factor/verify-totp", { code: totp(secret) }, other, headers))).toEqual([429, "enroll_totp_limit"])
      expect(await q(`select verified from "twoFactor" where "userId"=$1`, [targetId])).toEqual([{ verified: false }])
      // Five minutes later it goes through.
      await q(`update verification set "expiresAt"=clock_timestamp()-interval '1 second' where identifier=$1`, [`noov:step-up-enroll-totp:${targetId}`])
      const confirmed = await auth("/two-factor/verify-totp", { code: totp(secret) }, other, headers)
      expect([confirmed.status, confirmed.headers.get("x-auth-enrollment-confirmed")]).toEqual([200, "true"])
    } finally {
      await q(`delete from "twoFactor" where "userId"=$1`, [targetId])
      await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [targetId])
    }
  })

  test("the native enrolment routes decide on one read-only session lookup, after the Origin check", async () => {
    const who = await signIn(A_HOST, target), own = await sessionOf(who)
    const sessions = () => q(`select id,"expiresAt","updatedAt" from session where "userId"=$1 order by id`, [targetId])
    await q(`delete from "twoFactor" where "userId"=$1`, [targetId])
    try {
      // Past the daily renewal age: the provider's own lookup inside the route would renew it.
      await qa(`update session set "expiresAt"=clock_timestamp()+interval '6 days'-interval '1 minute' where "userId"=$1`, [targetId])
      const aged = await sessions()
      const started = await auth("/two-factor/enable", { password: PW }, who)
      expect(started.status).toBe(200)
      const { totpURI, backupCodes } = await started.json() as { totpURI: string; backupCodes: string[] }
      const wrong = await auth("/two-factor/verify-totp", { code: wrongTotp(new URL(totpURI).searchParams.get("secret")!) }, who, { "x-auth-enrollment": binding(backupCodes) })
      expect([wrong.status, (await wrong.json()).code]).toEqual([401, "INVALID_CODE"])
      expect(await sessions()).toEqual(aged)
      // An expired session cookie is refused where it is looked at, and its row stays.
      await qa(`update session set "expiresAt"=clock_timestamp()-interval '1 second' where id=$1`, [own])
      expect(await outcome(await auth("/two-factor/enable", { password: PW }, who))).toEqual([401, "UNAUTHORIZED"])
      expect((await q(`select 1 from session where id=$1`, [own])).length).toBe(1)
      // A cross-origin request with that cookie never gets as far as a lookup.
      const cross = await req(A_HOST, "/api/auth/two-factor/enable", { method: "POST", jar: who, headers: { ...json(0), origin: "https://elsewhere.test" }, body: JSON.stringify({ password: PW }) })
      expect(await outcome(cross)).toEqual([403, "INVALID_ORIGIN"])
      expect((await q(`select 1 from session where id=$1`, [own])).length).toBe(1)
    } finally {
      await q(`delete from "twoFactor" where "userId"=$1`, [targetId])
      await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [targetId])
    }
  })

  test("the authenticator code confirms an action where email codes are off, leaves the session untouched, and cannot be replayed for as long as it can be verified", async () => {
    let secret = ""
    await withoutEmail(async () => {
      const enrolled = await auth("/two-factor/enable", { password: PW }, jar)
      expect(enrolled.status).toBe(200)
      const enrollment = await enrolled.json() as { totpURI: string; backupCodes: string[] }
      secret = new URL(enrollment.totpURI).searchParams.get("secret")!
      const verified = await auth("/two-factor/verify-totp", { code: totp(secret) }, jar, { "x-auth-enrollment": binding(enrollment.backupCodes) })
      expect(verified.headers.get("x-auth-enrollment-confirmed")).toBe("true")
      // Enrolment rotates the session. From here a step-up must not add, replace or renew one.
      const sessions = () => q(`select id,"expiresAt","updatedAt" from session where "userId"=$1 order by id`, [operatorId])
      const before = await sessions(), code = totp(secret)
      const confirmed = await suspend({ suspended: true, method: "totp", code })
      expect([confirmed.status, await confirmed.json(), confirmed.headers.getSetCookie()]).toEqual([200, { ok: true, failed: 0 }, []])
      expect(await sessions()).toEqual(before)
      expect(await banned()).toBe(true)
      // The marker outlives the whole window in which the same code can be verified again (90 s) and committed (60 s).
      const [marker] = await q<{ id: string; left: number }>(`select id, extract(epoch from "expiresAt"-clock_timestamp())::int left from verification where starts_with(identifier,$1)`,
        [`noov:step-up-used:${operatorId}:`])
      expect(marker!.left).toBeGreaterThanOrEqual(179)
      // Aged to 100 s after it was spent, it still refuses the replay.
      await q(`update verification set "expiresAt"=clock_timestamp()+interval '80 seconds' where id=$1`, [marker!.id])
      expect(await outcome(await suspend({ suspended: false, method: "totp", code }))).toEqual([409, "step_up_replayed"])
      expect(await banned()).toBe(true)
    })
    // With both enrolled the same operator may confirm by email instead.
    expect((await send()).status).toBe(200)
    expect((await suspend({ suspended: false, method: "email", code: codeIn() })).status).toBe(200)
    expect(await banned()).toBe(false)
  })

  test("the step-up needs exactly one enrolled authenticator, and the provider's own verify route only confirms a pending enrolment", async () => {
    // An account with a password enrols with it.
    const pending = await auth("/two-factor/enable", { password: PW }, secondJar)
    expect(pending.status).toBe(200)
    const { totpURI, backupCodes } = await pending.json() as { totpURI: string; backupCodes: string[] }
    const secondSecret = new URL(totpURI).searchParams.get("secret")!
    // Only pending: not a factor yet, whatever code is typed.
    expect(await outcome(await suspend({ suspended: true, method: "totp", code: totp(secondSecret) }, secondJar))).toEqual([403, "step_up_required"])
    expect([await banned(), await q(`select verified from "twoFactor" where "userId"=$1`, [secondId])]).toEqual([false, [{ verified: false }]])
    const verified = await auth("/two-factor/verify-totp", { code: totp(secondSecret) }, secondJar, { "x-auth-enrollment": binding(backupCodes) })
    expect(verified.headers.get("x-auth-enrollment-confirmed")).toBe("true")
    // One enrolled authenticator confirms the action.
    expect((await suspend({ suspended: true, method: "totp", code: totp(secondSecret) }, secondJar)).status).toBe(200)
    expect(await banned()).toBe(true)
    // Two do not: nothing says which secret the code proves. (A code from a later period, which no action has spent.)
    await Bun.sleep(30_000 - (Date.now() % 30_000) + 500)
    const duplicate = randomUUID()
    await qa(`insert into "twoFactor"(id,secret,"backupCodes","userId",verified,"failedVerificationCount") select $1,secret,"backupCodes","userId",true,0 from "twoFactor" where "userId"=$2`, [duplicate, secondId])
    expect(await outcome(await suspend({ suspended: false, method: "totp", code: totp(secondSecret) }, secondJar))).toEqual([403, "step_up_required"])
    expect(await banned()).toBe(true)
    await q(`delete from "twoFactor" where id=$1`, [duplicate])
    // An enrolled account no longer verifies anything through the provider's route with a live session: that check sits
    // outside the step-up attempt budget.
    const native = await auth("/two-factor/verify-totp", { code: totp(secondSecret) }, secondJar)
    expect([native.status, (await native.json()).code, native.headers.get("x-auth-enrollment-confirmed")]).toEqual([403, "totp_already_set_up", null])
    // Sign-in MFA is unchanged: no live session, the provider's two-factor challenge cookie.
    const challenge: Jar = {}
    const password = await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", jar: challenge, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: second, password: PW }) })
    expect([password.status, (await password.json()).twoFactorRedirect]).toEqual([200, true])
    expect((await auth("/two-factor/verify-totp", { code: totp(secondSecret) }, challenge)).status).toBe(200)
    expect((await req(A_HOST, "/v1/me", { jar: challenge })).status).toBe(200)
  })

  test("the password sign-in of an account cannot be removed with a session alone", async () => {
    // Not the account's only sign-in method, so the provider's own last-account rule is not what refuses.
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'google','fixture-google',now(),now())`, [randomUUID(), secondId])
    const [account] = await q<{ id: string }>(`select id from account where "userId"=$1 and "providerId"='credential'`, [secondId])
    expect(await outcome(await auth("/unlink-account", { accountId: account!.id }, secondJar))).toEqual([403, "credential_unlink_refused"])
    expect((await q(`select 1 from account where id=$1`, [account!.id])).length).toBe(1)
    expect((await auth("/sign-in/email", { email: second, password: PW }, {})).status).toBe(200) // and still signs in with it
  })

  test("the confirm step is bound to the backup codes the page received when it says which ones it holds", async () => {
    const { code, confirm, factors, issuance } = await setup(7)
    const state = async () => [await factors(), await issuance()] as const
    const before = await state()
    // Another setup's codes, a well-formed digest that matches nothing, and a malformed one: all refused, nothing touched.
    for (const wrong of [binding(["another", "setup"]), "0".repeat(64), "not a digest"]) {
      expect(await outcome(await confirm(code, wrong))).toEqual([409, "enrollment_changed"])
      expect(await state()).toEqual(before)
    }
    // Without the acknowledgement the same code still confirms: it checks what the page holds, it is no second secret.
    const plain = await confirm(code, null)
    expect([plain.status, plain.headers.get("x-auth-enrollment-confirmed")]).toEqual([200, null])
    expect(await state()).toEqual([[{ ...before[0]![0], verified: true }], []])
  })

  test("a secret imported from another provider (stored as base32:) verifies at step-up", async () => {
    const { symmetricEncrypt } = await import("better-auth/crypto"), { base32 } = await import("@better-auth/utils/base32")
    const imported = base32.encode(randomBytes(20), { padding: false })
    const email = `p25-import-step-${hex}@noov.test`, uid = await cli("user", email, "P25 Imported Step-up"), who = await signIn(A_HOST, email)
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), pin, uid])
    const started = await auth("/two-factor/enable", { password: PW }, who)
    expect(started.status).toBe(200)
    const { backupCodes } = await started.json() as { backupCodes: string[] }
    await qa(`update "twoFactor" set secret=$2 where "userId"=$1 and verified is false`, [uid, await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET!, data: `base32:${imported}` })])
    expect((await auth("/two-factor/verify-totp", { code: totp(imported) }, who, { "x-auth-enrollment": binding(backupCodes) })).status).toBe(200)
    try {
      expect((await suspend({ suspended: false, method: "totp", code: totp(imported) }, who)).status).toBe(200)
    } finally {
      await qa(`delete from member where "organizationId"=$1 and "userId"=$2`, [pin, uid])
    }
  })

  test("a secret imported from another provider (stored as base32:) verifies at the confirm step", async () => {
    const { symmetricEncrypt } = await import("better-auth/crypto"), { base32 } = await import("@better-auth/utils/base32")
    const imported = base32.encode(randomBytes(20), { padding: false })
    const email = `p25-import-${hex}@noov.test`, account = await cli("user", email, "P25 Imported Secret"), who = await signIn(A_HOST, email)
    const started = await auth("/two-factor/enable", { password: PW }, who)
    expect(started.status).toBe(200)
    const { backupCodes } = await started.json() as { backupCodes: string[] }
    await qa(`update "twoFactor" set secret=$2 where "userId"=$1 and verified is false`, [account, await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET!, data: `base32:${imported}` })])
    const confirmed = await auth("/two-factor/verify-totp", { code: totp(imported) }, who, { "x-auth-enrollment": binding(backupCodes) })
    expect([confirmed.status, confirmed.headers.get("x-auth-enrollment-confirmed")]).toEqual([200, "true"])
  })

  // ---- review r4: enrolment admission is bounded (the server's pool holds two connections), and /v1/me tells an enabled
  // flag from a usable authenticator ----
  test("while one request holds an account's enrolment, others for it are refused at once without a transaction, and another operator's step-up still completes", async () => {
    const { who, id, code, confirm, factors, issuance } = await setup(8)
    const state = async () => [await factors(), await issuance(), await sessionsOf(id)] as const
    const before = await state()
    const holder = await db.connect()
    try {
      await holder.query("begin")
      await holder.query(`select pg_advisory_xact_lock(hashtext('enroll:'||$1))`, [id]) // that account's enrolment, in progress elsewhere
      // Two confirms and a first step for the same account, and another operator's step-up, all while it is in flight. The
      // previous server checked out a connection for each waiting request, spent the pool's two on them, and the step-up
      // waited for a connection with nothing bound to release it.
      const within = <A>(p: Promise<A>) => Promise.race([p, Bun.sleep(4_000).then(() => "still waiting" as const)])
      const [first, second, enable, stepUp] = await Promise.all([
        within(confirm(code).then(outcome)), within(confirm(code).then(outcome)),
        within(auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": code }).then(outcome)),
        within((async () => { expect((await send()).status).toBe(200); return outcome(await suspend({ suspended: true, method: "email", code: codeIn() })) })()),
      ])
      expect([first, second, enable]).toEqual([[503, "enroll_busy"], [503, "enroll_busy"], [503, "enroll_busy"]])
      expect([stepUp, await banned()]).toEqual([[200, undefined], true])
      // Nothing was written for the waiting account, and the only enrolment lock is the test's own.
      expect(await state()).toEqual(before)
      expect(await enrolLocks(id)).toHaveLength(1)
      // With the ACL fence held too, the refusal still comes in under three seconds. A transaction that had been opened
      // would have reached the fence and waited for it up to its five-second lock timeout.
      await holder.query(`select revision from acl_revision where one for update`)
      expect(await Promise.race([confirm(code).then(outcome), Bun.sleep(3_000).then(() => "still waiting" as const)])).toEqual([503, "enroll_busy"])
      expect(await state()).toEqual(before)
    } finally {
      await holder.query("rollback").catch(() => {})
      holder.release()
    }
    // The account is as it was: its confirm goes through now, and leaves no lock behind.
    expect((await confirm(code)).status).toBe(200)
    expect(await enrolLocks(id)).toEqual([])
  })

  test("a confirm that cannot take the ACL fence within the lock timeout is refused as busy, writes nothing and releases the account", async () => {
    const { id, code, confirm, factors, issuance } = await setup(9)
    const state = async () => [await factors(), await issuance(), await sessionsOf(id)] as const
    const before = await state()
    const holder = await db.connect()
    let elapsed = 0
    try {
      await holder.query("begin")
      await holder.query(`select revision from acl_revision where one for update`) // another account's engine write, in progress
      const started = Date.now()
      const refused = await Promise.race([confirm(code), Bun.sleep(9_000).then(() => null)])
      elapsed = Date.now() - started
      // The status on its own first: a body that does not decode must not hide it.
      expect(refused?.status).toBe(503)
      expect(await refused!.json()).toMatchObject({ code: "enroll_busy" })
    } finally {
      await holder.query("rollback").catch(() => {})
      holder.release()
    }
    // It waited for the fence until the five-second lock timeout: no less, and not the nine seconds it was given.
    expect(elapsed).toBeGreaterThanOrEqual(4_500)
    expect(elapsed).toBeLessThan(9_000)
    expect(await state()).toEqual(before)
    expect(await enrolLocks(id)).toEqual([])
    // Nothing is left held: the same confirm goes through.
    expect((await confirm(code)).status).toBe(200)
    expect(await enrolLocks(id)).toEqual([])
  })

  test("a statement that runs past the enrolment transaction's time limit is refused the same way, and the spent code rolls back with it", async () => {
    const { who, id, secret, backupCodes, code, confirm, factors, issuance } = await setup(10)
    const budget = () => q(`select 1 from verification where identifier=$1`, [`noov:step-up-enroll-totp:${id}`])
    const state = async () => [await factors(), await issuance(), await budget()] as const
    const before = await state()
    // The factor write, the first statement after the code is spent, takes twelve seconds: past the ten-second limit.
    await q(`create function noov_p25_slow() returns trigger language plpgsql as $$ begin perform pg_sleep(12); return null; end $$`)
    await q(`create trigger noov_p25_slow before update on "twoFactor" for each statement execute function noov_p25_slow()`)
    let elapsed = 0
    try {
      const started = Date.now()
      const refused = await confirm(code)
      elapsed = Date.now() - started
      // The status on its own first: a body that does not decode must not hide it.
      expect(refused.status).toBe(503)
      expect(await refused.json()).toMatchObject({ code: "enroll_busy" })
    } finally {
      await q(`drop trigger if exists noov_p25_slow on "twoFactor"`)
      await q(`drop function if exists noov_p25_slow()`)
    }
    expect(elapsed).toBeGreaterThanOrEqual(9_500)
    // The spend went with it: the code is still live, the factor pending, no wrong code counted, and no lock left.
    expect(await state()).toEqual(before)
    expect(await enrolLocks(id)).toEqual([])
    // A wrong authenticator code is still only a counted miss, and the right one then confirms; neither leaves a lock.
    const wrong = await auth("/two-factor/verify-totp", { code: wrongTotp(secret) }, who, { "x-auth-enroll-code": code, "x-auth-enrollment": binding(backupCodes) })
    expect([await outcome(wrong), await enrolLocks(id)]).toEqual([[401, "INVALID_CODE"], []])
    expect((await confirm(code)).status).toBe(200)
    expect(await enrolLocks(id)).toEqual([])
  })

  test("/v1/me says whether an enabled authenticator flag is backed by exactly one verified authenticator", async () => {
    const me = async (who: Jar) => (await (await req(A_HOST, "/v1/me", { jar: who })).json()) as { mfaEnabled: boolean; authenticator: boolean }
    const { who, id } = await setup(11)
    // A pending setup is no authenticator yet.
    expect(await me(who)).toMatchObject({ mfaEnabled: false, authenticator: false })
    const duplicate = randomUUID()
    try {
      // The flag with nothing usable behind it, the state an old route or a restore can leave...
      await qa(`update "user" set "twoFactorEnabled"=true where id=$1`, [id])
      expect(await me(who)).toMatchObject({ mfaEnabled: true, authenticator: false })
      // ...and with two verified factors, which a step-up refuses as well.
      await qa(`update "twoFactor" set verified=true where "userId"=$1`, [id])
      await qa(`insert into "twoFactor"(id,secret,"backupCodes","userId",verified) select $1,secret,"backupCodes","userId",true from "twoFactor" where "userId"=$2`, [duplicate, id])
      expect(await me(who)).toMatchObject({ mfaEnabled: true, authenticator: false })
      await q(`delete from "twoFactor" where id=$1`, [duplicate])
      expect(await me(who)).toMatchObject({ mfaEnabled: true, authenticator: true })
    } finally {
      await q(`delete from "twoFactor" where "userId"=$1`, [id])
      await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [id])
    }
  })

  // ---- review r5: the enrolment's connection is back in the pool before the work its commit queues runs, and a lock
  // release is believed only when the database acknowledges it ----

  test("review r5 H1: two enrolments whose commit makes the provider revoke tokens, and an unrelated step-up, all complete on the pool's two connections", async () => {
    const one = await alone()
    try {
      await on(one.base, async () => {
        /** A passwordless account whose session holds a token the provider revokes when the session ends: a refresh
         *  token narrowed to scopes without `offline_access` (one that kept it outlives the browser session by design).
         *  Ending that session (the enrolment rotates it) makes the provider revoke it once the commit is in. */
        const holder = async (n: number) => {
          const p = await passwordless(n)
          await cli("member", "agrinas", p.email, "member")
          await qa(`update member set role='site_manager' where "userId"=(select id from "user" where email=$1)`, [p.email]) // nexus access
          const issued = await login(p.who, nexus)
          expect((await token(nexus, { grant_type: "refresh_token", refresh_token: issued.refresh_token, resource: AUD, scope: "openid profile" })).status).toBe(200)
          return setup(p)
        }
        const a = await holder(51), b = await holder(52)
        // The work each commit queues is the same: revoking the old session's refresh token. A gate holds both there, so
        // that "in flight together" is read from the database, not timed. It stops a revocation only (a token going from
        // not revoked to revoked): ending the session also rewrites that table, by a foreign-key action inside the
        // enrolment's own transaction, for every token of the session, the one rotated out and already revoked included.
        await q(`create function noov_p25_revoke() returns trigger language plpgsql as $$ begin if new.revoked is not null and old.revoked is null then perform pg_advisory_xact_lock(4252526); end if; return new; end $$`)
        await q(`create trigger noov_p25_revoke before update on "oauthRefreshToken" for each row execute function noov_p25_revoke()`)
        const gate = await db.connect()
        try {
          await gate.query("select pg_advisory_lock(4252526)")
          const { rows: [{ pid }] } = await gate.query("select pg_backend_pid() pid")
          const doomed = async (id: string) => (await q<{ id: string }>(`select id from "oauthRefreshToken" where "sessionId"=$1 and coalesce(scopes::text,'') not like '%offline_access%'`, [id])).map((t) => t.id)
          const [ta, tb] = [await doomed(a.own), await doomed(b.own)]
          expect([ta.length, tb.length]).toEqual([1, 1])
          expect((await send()).status).toBe(200) // an unrelated operator's code, mailed while connections are free
          const both = [a.confirm(a.code), b.confirm(b.code)]
          for (const p of both) void p.catch(() => {})
          const waiting = () => q(`select 1 from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid))`, [pid])
          for (let n = 0; n < 500 && (await waiting()).length < 2; n++) await Bun.sleep(20)
          // The previous server kept each enrolment's connection until the work it queued was over: with both held, each
          // revocation waited for a connection for good, so at most one ever reached the gate.
          expect((await waiting()).length).toBe(2)
          // Both commits are in, and nothing of either enrolment is held for the work it queued: no account lock is left,
          // and the pool's two connections are the two revocations themselves.
          expect([(await a.factors())[0]!.verified, (await b.factors())[0]!.verified]).toEqual([true, true])
          expect([await enrolLocks(a.id), await enrolLocks(b.id)]).toEqual([[], []])
          // An unrelated step-up asked now waits only for a revocation to end, not for an enrolment.
          const step = suspend({ suspended: true, method: "email", code: codeIn() })
          await gate.query("select pg_advisory_unlock(4252526)")
          const [first, second, stepped] = await Promise.all([both[0]!, both[1]!, step])
          expect([first.status, second.status, first.headers.get("x-auth-enrollment-confirmed"), second.headers.get("x-auth-enrollment-confirmed")]).toEqual([200, 200, "true", "true"])
          expect([await outcome(stepped), await banned()]).toEqual([[200, undefined], true])
          // The queued work ran to its end: each narrowed refresh token is revoked.
          const revoked = (ids: string[]) => q(`select 1 from "oauthRefreshToken" where id=any($1::text[]) and revoked is not null`, [ids])
          expect([(await revoked(ta)).length, (await revoked(tb)).length]).toEqual([ta.length, tb.length])
          expect([await enrolLocks(a.id), await enrolLocks(b.id)]).toEqual([[], []])
        } finally {
          await gate.query("select pg_advisory_unlock(4252526)").catch(() => {})
          gate.release()
          await q(`drop trigger if exists noov_p25_revoke on "oauthRefreshToken"`)
          await q(`drop function if exists noov_p25_revoke()`)
        }
      })
    } finally { await one.stop() }
  })

  test("review r5 H2a: an error in the middle of an enrolment leaves the account's lock on no connection, idle or busy, and the next request for it proceeds", async () => {
    const { id, code, confirm, factors, issuance } = await setup(53)
    const before = [await factors(), await issuance(), await sessionsOf(id)] as const
    // The factor write itself fails: after the code was spent, inside the account lock.
    await q(`create function noov_p25_fail() returns trigger language plpgsql as $$ begin raise exception 'fixture: the factor write failed'; end $$`)
    await q(`create trigger noov_p25_fail before update on "twoFactor" for each statement execute function noov_p25_fail()`)
    try {
      const failed = await confirm(code)
      expect([failed.status, failed.headers.getSetCookie()]).toEqual([500, []])
    } finally {
      await q(`drop trigger if exists noov_p25_fail on "twoFactor"`)
      await q(`drop function if exists noov_p25_fail()`)
    }
    // Rolled back with the error; the lock went with the rollback, not to the pool's next user.
    expect([await factors(), await issuance(), await sessionsOf(id), await enrolLocks(id)]).toEqual([...before, []])
    // The same request goes through next, and leaves nothing behind either.
    expect((await confirm(code)).status).toBe(200)
    expect(await enrolLocks(id)).toEqual([])
  })

  test("review r5 H2b: a release of the account lock the database does not acknowledge sets the connection aside: no backend keeps the lock, and the account's next enrolment proceeds", async () => {
    // The runtime role looks for functions in its own schema first, so a shadow of pg_advisory_unlock there is the release
    // the server calls: one that answers without releasing, then one that refuses. A server started after the role's
    // setting took effect opens its connections with it.
    await q(`alter role ${APP_ROLE} set search_path to public, pg_catalog`)
    const one = await alone()
    try {
      await on(one.base, async () => {
        for (const [n, body] of [[57, "return false"], [58, "raise exception 'fixture: the release of the account lock was refused'"]] as const) {
          await q(`create or replace function public.pg_advisory_unlock(bigint) returns boolean language plpgsql as $$ begin ${body}; end $$`)
          const { who, id, email, code, confirm, factors } = await setup(n)
          const before = await factors()
          const gate = await heldAt('"twoFactor"', 4252525)
          let backend = 0
          try {
            const action = confirm(code)
            void action.catch(() => {})
            await gate.held()
            backend = (await enrolLocks(id))[0]!.pid // the connection whose release is about to fail
            await gate.open()
            // The enrolment stands: its commit came before the release, and a release that failed undoes nothing.
            const done = await action
            expect([done.status, done.headers.get("x-auth-enrollment-confirmed")]).toEqual([200, "true"])
          } finally { await gate.drop() }
          expect(await factors()).toEqual([{ ...before[0]!, verified: true }])
          // The connection that might still hold the lock was not pooled: no backend, idle or not, owns the account now.
          for (let left = 0; left < 250 && (await enrolLocks(id)).length; left++) await Bun.sleep(20)
          expect(await enrolLocks(id)).toEqual([])
          expect(await q(`select 1 from pg_stat_activity where pid=$1`, [backend])).toEqual([])
          // The account is free: its next enrolment runs start to finish.
          await q(`delete from "twoFactor" where "userId"=$1`, [id])
          await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [id])
          await pastCooldown(id)
          expect((await send(who, { purpose: "enroll" })).status).toBe(200)
          expect((await auth("/two-factor/enable", {}, who, { "x-auth-enroll-code": mailedTo(email) })).status).toBe(200)
          // The shadow release still refuses: the connection is set aside after the response, so wait as above.
          for (let left = 0; left < 250 && (await enrolLocks(id)).length; left++) await Bun.sleep(20)
          expect(await enrolLocks(id)).toEqual([])
        }
      })
    } finally {
      await one.stop()
      await q(`drop function if exists public.pg_advisory_unlock(bigint)`)
      await q(`alter role ${APP_ROLE} reset search_path`)
    }
  })

  test("review r5 H2c: a database connection that dies on an enrolment is set aside: the server goes on, nothing was written, no lock is left and the same account enrols next", async () => {
    const one = await alone()
    try {
      await on(one.base, async () => {
        const { who, id, code, confirm, factors, issuance } = await setup(55)
        const before = [await factors(), await issuance(), await sessionsOf(id)] as const
        const alive = () => fetch(`${one.base}/healthz`).then((r) => r.ok).catch(() => false)
        const ended = (pid: number) => q<{ t: boolean }>(`select pg_terminate_backend($1) t`, [pid])
        const gate = await heldAt('"twoFactor"', 4252525)
        let action!: Promise<Response>
        try {
          action = confirm(code)
          void action.catch(() => {})
          await gate.held()
          // The enrolment's own backend, mid-transaction behind the account lock: its socket is gone from one statement to the next.
          expect((await ended((await enrolLocks(id))[0]!.pid))[0]!.t).toBe(true)
        } finally { await gate.drop() }
        const answer = await Promise.race([action.then((r) => r.status, () => "no answer"), Bun.sleep(10_000).then(() => "still waiting")])
        // The previous server did not survive this: pg reports a dead socket as an `error` on the checked-out client, and
        // nobody listened.
        expect([await alive(), answer]).toEqual([true, 500])
        expect((await action).headers.getSetCookie()).toEqual([])
        // The backend took its transaction with it, and its lock; the dead client was not put back for anyone.
        expect([await factors(), await issuance(), await sessionsOf(id), await enrolLocks(id)]).toEqual([...before, []])
        // The same request goes through next, on a sound connection.
        const again = await heldAt('"twoFactor"', 4252525)
        let second!: Promise<Response>, sound = 0
        try {
          second = confirm(code)
          void second.catch(() => {})
          await again.held()
          sound = (await enrolLocks(id))[0]!.pid
        } finally { await again.drop() }
        const done = await second
        expect([done.status, await enrolLocks(id)]).toEqual([200, []])
        // An idle connection of the pool that dies is dropped the same way, and is no loss either.
        expect((await ended(sound))[0]!.t).toBe(true)
        await Bun.sleep(200)
        expect([await alive(), (await req(A_HOST, "/v1/me", { jar: who })).status]).toEqual([true, 200])
      })
    } finally { await one.stop() }
  })

  test("review r5 H2d: a browser that goes away mid-enrolment cancels nothing: the request refuses whole or finishes whole, and its lock is released either way", async () => {
    const { who, id, own, secret, backupCodes, code, factors, issuance } = await setup(56)
    const before = await factors(), live = await issuance(), miss = `noov:step-up-enroll-totp:${id}`
    /** The confirming step as the page sends it. The browser's connection drops once the request waits at the gate (just
     *  before it writes `table`); the work goes on from there. */
    const attempt = async (typed: string, table: '"twoFactor"' | "verification", key: number) => {
      const gate = await heldAt(table, key), gone = new AbortController()
      let request!: Promise<Response>
      try {
        request = req(A_HOST, "/api/auth/two-factor/verify-totp", { method: "POST", jar: who, signal: gone.signal,
          headers: { ...json(0), origin: `http://${A_HOST}`, "x-auth-enroll-code": code, "x-auth-enrollment": binding(backupCodes) }, body: JSON.stringify({ code: typed }) })
        void request.catch(() => {})
        await gate.held()
        gone.abort()
      } finally { await gate.drop() }
      await request.catch(() => {}) // observed: the request the browser made answers nothing
    }
    // Refused whole: the browser leaves while its counted miss waits to be written. The count is written; the setup, its
    // code and the session stay; the account is free again.
    await attempt(wrongTotp(secret), "verification", 4252525)
    for (let n = 0; n < 500 && (await q(`select 1 from verification where identifier=$1`, [miss])).length === 0; n++) await Bun.sleep(20)
    expect([(await q(`select 1 from verification where identifier=$1 and value='1'`, [miss])).length, await factors(), await issuance(), await enrolLocks(id)]).toEqual([1, before, live, []])
    expect([(await sessionsOf(id)).map((s) => s.id), (await req(A_HOST, "/v1/me", { jar: who })).status]).toEqual([[own], 200])
    // Finished whole, as if the browser had stayed: the browser leaves while the factor write waits; the code is spent, the
    // factor verified, the flag on and the session rotated.
    await attempt(totp(secret), '"twoFactor"', 4252526)
    for (let n = 0; n < 500 && !(await factors())[0]!.verified; n++) await Bun.sleep(20)
    const sessions = (await sessionsOf(id)).map((s) => s.id)
    expect([await factors(), await issuance(), await q(`select "twoFactorEnabled" from "user" where id=$1`, [id]), await enrolLocks(id)])
      .toEqual([[{ ...before[0]!, verified: true }], [], [{ twoFactorEnabled: true }], []])
    expect([sessions.length, sessions]).toEqual([1, expect.not.arrayContaining([own])])
    expect((await req(A_HOST, "/v1/me", { jar: who })).status).toBe(401) // the browser that left holds the session that was ended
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
    const port = await freePort(), base = `http://127.0.0.1:${port}`
    let code: string | undefined
    const ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string } } } } }
      if (b.Destination.ToAddresses[0] === email) code = /code is (\d{6})\./.exec(b.Content.Simple.Body.Text.Data)?.[1]
      return Response.json({ MessageId: "fixture" })
    } })
    const endpoint = `http://127.0.0.1:${ses.port}`
    const srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(),
      RUN_MIGRATIONS: "0", PORT: String(port), AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1",
      AWS_ENDPOINT_URL_SES_V2: endpoint, AWS_ENDPOINT_URL: endpoint, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" })
    try {
      await waitHealthy(`${base}`, "email-code server", srv)
      reqBase = base
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "login")
      const oauth_query = await loginQuery(qs)
      expect((await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, {})).status).toBe(200)
      for (let i = 0; i < 40 && !code; i++) await Bun.sleep(50)
      expect(code).toMatch(/^\d{6}$/)
      const result = await post("/sign-in/email-otp", { email, otp: code, oauth_query }, {})
      expect((await sessions(id)).map((s) => s.authMethod)).toEqual(["local"])
      coded(await urlOf(result))
    } finally { reqBase = BASE; await stopServer(srv); ses.stop(true) }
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
    const extras: Record<string, string>[] = [{}, { prompt: "login" }, planted]
    for (const extra of extras) {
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
      const pid = (await blocker.query<{ pid: number }>(`select pg_backend_pid() pid`)).rows[0]!.pid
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
    // Empty cookie: the sign-in branch may run, but the session is not labelled local.
    const empty = { ...await pendingTwoFactor(), [name]: "" }
    refused(await urlOf(await post("/two-factor/verify-totp", { code: otp(), oauth_query: await forced() }, empty)))
    // #59 refuses a non-empty stale session cookie before dispatching to the provider.
    const stale = { ...await pendingTwoFactor(), [name]: "stale.value" }
    const beforeStale = await sessions(u2.id)
    const denied = await post("/two-factor/verify-totp", { code: otp(), oauth_query: await forced() }, stale)
    expect([denied.status, await denied.json(), renewed(denied)]).toEqual([401, { message: "Unauthorized", code: "UNAUTHORIZED" }, false])
    expect(await sessions(u2.id)).toEqual(beforeStale)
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
    const none = (set: Record<string, string | undefined> = {}) => {
      const qs = authorizeQs(nexus, pkce().challenge); qs.set("prompt", "none"); qs.set("max_age", "60")
      for (const [k, v] of Object.entries(set)) if (v !== undefined) qs.set(k, v)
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
    const port = await freePort(), base = `http://127.0.0.1:${port}`
    let upstream = ""
    const sub = `p24-up-${randomBytes(4).toString("hex")}`
    const { email, id } = await mkUser("sso-real")
    await qa(`update "user" set "emailVerified" = true where id = $1`, [id])
    // Federated accounts are linked explicitly (implicit linking is off): the account row the callback looks up.
    await qa(`insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1, $2, 'authentik', $3, now(), now())`,
      [randomBytes(8).toString("hex"), sub, id])
    const up = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => {
      const p = new URL(r.url).pathname
      if (p === "/.well-known/openid-configuration") return Response.json({ issuer: upstream, authorization_endpoint: `${upstream}/authorize`,
        token_endpoint: `${upstream}/token`, userinfo_endpoint: `${upstream}/userinfo` })
      if (p === "/token") return Response.json({ access_token: "p24-upstream-at", token_type: "Bearer", expires_in: 300 })
      if (p === "/userinfo") return Response.json({ id: sub, sub, email, email_verified: true, name: "P24 sso-real" })
      return new Response("not found", { status: 404 })
    } })
    upstream = `http://127.0.0.1:${up.port}`
    const sso = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(),
      RUN_MIGRATIONS: "0", PORT: String(port), AUTHENTIK_ISSUER: upstream, AUTHENTIK_CLIENT_ID: "p24-upstream", AUTHENTIK_CLIENT_SECRET: "p24-upstream-secret" })
    try {
      await waitHealthy(`${base}`, "SSO server", sso)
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
    } finally { reqBase = BASE; await stopServer(sso); up.stop(true) }
  })

  test("an existing account links the staff IdP through /link-social, another account cannot take that identity, and the first linked sign-in of a locally unverified account succeeds without rewriting the account", async () => {
    const UP = await freePort(), port = await freePort(), base = `http://127.0.0.1:${port}`, upstream = `http://127.0.0.1:${UP}`
    const sub = `sso-link-${randomBytes(4).toString("hex")}`
    const holder = await mkUser("sso-link-a"), rival = await mkUser("sso-link-b")
    // Both stay unverified here, as invited accounts are until they sign in by email.
    // What the IdP says about its one user; each step below changes it.
    const profile = { email: holder.email, name: "Upstream name", verified: true, sub }
    const up = Bun.serve({ port: UP, hostname: "127.0.0.1", fetch: (r) => {
      const p = new URL(r.url).pathname
      if (p === "/.well-known/openid-configuration") return Response.json({ issuer: upstream, authorization_endpoint: `${upstream}/authorize`,
        token_endpoint: `${upstream}/token`, userinfo_endpoint: `${upstream}/userinfo` })
      if (p === "/token") return Response.json({ access_token: "sso-link-at", token_type: "Bearer", expires_in: 300 })
      if (p === "/userinfo") return Response.json({ id: profile.sub, sub: profile.sub, email: profile.email, email_verified: profile.verified, name: profile.name })
      return new Response("not found", { status: 404 })
    } })
    const sso = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(),
      RUN_MIGRATIONS: "0", PORT: String(port), AUTHENTIK_ISSUER: upstream, AUTHENTIK_CLIENT_ID: "sso-link", AUTHENTIK_CLIENT_SECRET: "sso-link-secret" })
    try {
      await waitHealthy(`${base}`, "SSO server", sso)
      reqBase = base
      /** The browser's return from the IdP: the answer is the Navigate response's Location. */
      const back = async (jar: Jar, authz: URL) => {
        const cb = await req(A_HOST, `/api/auth/callback/authentik?code=sso-link-code&state=${encodeURIComponent(authz.searchParams.get("state")!)}`,
          { jar, headers: { accept: "text/html", "sec-fetch-mode": "navigate" } })
        expect(cb.status).toBe(302)
        return new URL(cb.headers.get("location")!, `http://${A_HOST}`)
      }
      const ownerOf = () => q<{ userId: string }>(`select "userId" from account where "providerId"='authentik' and "accountId"=$1`, [sub])
      const accountRow = (id = holder.id) => q<{ email: string; name: string; emailVerified: boolean }>(`select email, name, "emailVerified" from "user" where id=$1`, [id])
      const verified = async (id: string) => (await q<{ emailVerified: boolean }>(`select "emailVerified" from "user" where id=$1`, [id]))[0]?.emailVerified
      /** Rows in the three tables a sign-in can write; equal before and after a refusal that writes nothing. */
      const rows = async () => (await q<{ n: number }>(`select ((select count(*) from "user") + (select count(*) from account) + (select count(*) from session))::int as n`))[0]?.n
      expect(await verified(holder.id)).toBe(false)

      // 1. Account security's Link: signed in, the IdP asserts this account's address as verified. The link row verifies the
      //    address, in the same commit (a rule in the database). Better Auth alone would do it one sign-in later, after
      //    refusing that sign-in.
      const jar = await signIn(A_HOST, holder.email)
      const start = await post("/link-social", { provider: "authentik", callbackURL: "/account/security", errorCallbackURL: "/account/security" }, jar)
      expect(start.status).toBe(200)
      const authz = new URL((await start.json()).url)
      expect(`${authz.origin}${authz.pathname}`).toBe(`${upstream}/authorize`)
      const linked = await back(jar, authz)
      expect([linked.pathname, linked.search]).toEqual(["/account/security", ""])
      expect(await ownerOf()).toEqual([{ userId: holder.id }])
      expect(await accountRow()).toEqual([{ email: holder.email, name: "P24 sso-link-a", emailVerified: true }])
      const listed = await req(A_HOST, "/api/auth/list-accounts", { jar })
      expect((await listed.json() as { providerId: string }[]).map((a) => a.providerId).sort()).toEqual(["authentik", "credential"])

      // 2. Another signed-in account, the same IdP identity: refused, and the link does not move. A refused link verifies
      //    nothing: the rival's address is as unverified as before.
      profile.email = rival.email
      const rivalJar = await signIn(A_HOST, rival.email)
      const rivalStart = await post("/link-social", { provider: "authentik", callbackURL: "/account/security", errorCallbackURL: "/account/security" }, rivalJar)
      const taken = await back(rivalJar, new URL((await rivalStart.json()).url))
      expect([taken.pathname, taken.searchParams.get("error")]).toEqual(["/account/security", "account_already_linked_to_different_user"])
      expect(await ownerOf()).toEqual([{ userId: holder.id }])
      expect(await verified(rival.id)).toBe(false)

      // 3. The first sign-in through the IdP, a new browser, which now says another address and name: a session for the same
      //    account on the first attempt, nothing rewritten.
      Object.assign(profile, { email: `renamed-${randomBytes(3).toString("hex")}@agrinas.test`, name: "Renamed upstream" })
      const fresh: Jar = {}
      const signInStart = await post("/sign-in/social", { provider: "authentik", callbackURL: "/" }, fresh)
      expect(signInStart.status).toBe(200)
      const signedIn = await back(fresh, new URL((await signInStart.json()).url))
      expect([signedIn.pathname, signedIn.search]).toEqual(["/", ""])
      // The cookie the browser was given works on the next request.
      expect(((await (await req(A_HOST, "/v1/me", { jar: fresh })).json()) as { user: { email: string } }).user.email).toBe(holder.email)
      // Two sessions for the account now: the password one, and this one, which the first IdP return issued.
      expect(await sessions(holder.id)).toHaveLength(2)
      expect((await sessions(holder.id))[0]?.authMethod).toBeNull()
      expect(await accountRow()).toEqual([{ email: holder.email, name: "P24 sso-link-a", emailVerified: true }])

      // 4. The rule is the staff IdP's alone: its trigger names the two ids the server may use, and a link row of another
      //    provider verifies nothing.
      const rule = (await q<{ def: string }>(`select pg_get_triggerdef(oid) def from pg_trigger where tgname='noov_sso_link_verifies'`))[0]?.def ?? ""
      expect(rule).toContain("'authentik'")
      expect(rule).toContain("'zitadel'")
      const other = await mkUser("sso-link-c")
      await qa(`insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1, $2, 'google', $3, now(), now())`,
        [randomBytes(8).toString("hex"), "sso-link-google", other.id])
      expect(await verified(other.id)).toBe(false)

      // 5. A first login whose address the IdP does not assert as verified: refused with the code the page already knows, and
      //    nothing is written. Better Auth alone writes the user and the link row first, and the rule above would then verify
      //    the address.
      const freshAddress = `sso-first-${randomBytes(3).toString("hex")}@agrinas.test`
      Object.assign(profile, { sub: "sso-first-login", email: freshAddress, verified: false, name: "First login name" })
      const before = await rows()
      const refusedJar: Jar = {}
      const refusedStart = await post("/sign-in/social", { provider: "authentik", callbackURL: "/", errorCallbackURL: "/sign-in" }, refusedJar)
      const refused = await back(refusedJar, new URL((await refusedStart.json()).url))
      expect([refused.pathname, refused.searchParams.get("error")]).toEqual(["/sign-in", "email_not_verified"])
      expect(await q(`select id from "user" where email=$1`, [freshAddress])).toEqual([])
      expect(await rows()).toBe(before)
      // 6. The same identity, its address now asserted as verified: the first login creates the account with the IdP's own
      //    name and address, verified, and a session.
      profile.verified = true
      const firstJar: Jar = {}
      const firstStart = await post("/sign-in/social", { provider: "authentik", callbackURL: "/" }, firstJar)
      const first = await back(firstJar, new URL((await firstStart.json()).url))
      expect([first.pathname, first.search]).toEqual(["/", ""])
      expect(await q(`select name, "emailVerified" from "user" where email=$1`, [freshAddress])).toEqual([{ name: "First login name", emailVerified: true }])
      expect(await sessions((await q<{ id: string }>(`select id from "user" where email=$1`, [freshAddress]))[0]!.id)).toHaveLength(1)

      // 7. Pinned, not fixed: a staff link that predates the database rule, on an account whose address is not verified here.
      //    The rule fires when the link row is written, so it does not apply to that row. Better Auth stores the verified flag
      //    on the next sign-in at which the IdP asserts the address, and checks the copy it loaded before
      //    (oauth2/link-account.mjs:277, :365): that sign-in is refused and the one after it signs in. The rows are not
      //    backfilled; a link row alone does not show that the IdP asserted the address.
      const old = await mkUser("sso-link-old")
      await qa(`update "user" set "emailVerified" = true where id = $1`, [old.id])
      await qa(`insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1, $2, 'authentik', $3, now(), now())`,
        [randomBytes(8).toString("hex"), "sso-link-old", old.id])
      await qa(`update "user" set "emailVerified" = false where id = $1`, [old.id])
      expect(await verified(old.id)).toBe(false)
      Object.assign(profile, { sub: "sso-link-old", email: old.email, verified: true, name: "Upstream name" })
      const onceJar: Jar = {}
      const onceStart = await post("/sign-in/social", { provider: "authentik", callbackURL: "/", errorCallbackURL: "/sign-in" }, onceJar)
      const once = await back(onceJar, new URL((await onceStart.json()).url))
      expect([once.pathname, once.searchParams.get("error")]).toEqual(["/sign-in", "email_not_verified"])
      expect(await verified(old.id)).toBe(true)
      expect(await sessions(old.id)).toHaveLength(0)
      const againJar: Jar = {}
      const againStart = await post("/sign-in/social", { provider: "authentik", callbackURL: "/" }, againJar)
      const again = await back(againJar, new URL((await againStart.json()).url))
      expect([again.pathname, again.search]).toEqual(["/", ""])
      expect(await sessions(old.id)).toHaveLength(1)
      expect(await accountRow(old.id)).toEqual([{ email: old.email, name: "P24 sso-link-old", emailVerified: true }])
    } finally { reqBase = BASE; await stopServer(sso); up.stop(true) }
  })
})

describe("F2A owner invariant", () => {
  const hex = randomBytes(4).toString("hex"), host = new URL(ORIGIN).host
  let pin = "", operatorId = "", operatorJar: Jar, ceiling: { resource: string; action: string }[] = []
  let otp: (period?: number) => string
  let savedOwners: { id: string; userId: string; role: string; createdAt: Date }[] = []
  const createdUsers = new Set<string>()
  const ownerRows = () => q<{ id: string; userId: string; role: string }>(`select m.id,m."userId",m.role from member m
    where m."organizationId"=$1 and exists (select 1 from unnest(string_to_array(m.role,',')) role where role='platform_owner') order by m.id`, [pin])
  const memberOf = (userId: string) => q<{ id: string; role: string }>(`select id,role from member where "organizationId"=$1 and "userId"=$2`, [pin, userId])
  const user = async (label: string) => {
    const email = `f2a-${hex}-${label}@noov.test`, id = await cli("user", email, `F2A ${label}`)
    createdUsers.add(id)
    return { email, id }
  }
  const passkey = async (userId: string) => {
    const id = randomUUID()
    await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`, [id, userId, randomUUID()])
    return id
  }
  const totp = async (userId: string, copies = 1) => {
    for (let i = 0; i < copies; i++) await qa(`insert into "twoFactor"(id,secret,"backupCodes","userId",verified) values($1,'fixture','fixture',$2,true)`, [randomUUID(), userId])
    await qa(`update "user" set "twoFactorEnabled"=true where id=$1`, [userId])
  }
  const usableOwner = async (label: string, factor: "totp" | "passkey" = "totp") => {
    const u = await user(label)
    const factorId = factor === "passkey" ? await passkey(u.id) : (await totp(u.id), "")
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, u.id])
    return { ...u, factorId }
  }
  const cleanupUser = async (id: string) => {
    const errors: unknown[] = []
    for (const sql of [
      `delete from member where "userId"=$1`, `delete from "twoFactor" where "userId"=$1`, `delete from passkey where "userId"=$1`,
      `delete from account where "userId"=$1`, `delete from session where "userId"=$1`, `delete from "user" where id=$1`,
    ]) {
      try { await qa(sql, [id]) } catch (e) { errors.push(e) }
    }
    if (errors.length) throw new AggregateError(errors, `cleanupUser ${id} failed`)
  }
  const probe = async (userIds: string[] = []) => ({
    owners: await ownerRows(),
    sessions: userIds.length ? await q<{ id: string }>(`select id from session where "userId"=any($1) order by id`, [userIds]) : [],
    events: (await q<{ n: number; max: number | null }>(`select count(*)::int n,max(id)::int max from audit_event`))[0],
    receipts: (await q<{ n: number }>(`select count(*)::int n from acl_audit`))[0]!.n,
  })
  let ceilingCaptured = false, ownerRestoreArmed = false
  beforeAll(async () => {
    const capturedPin = await ORG("noovoleum")
    ceiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [capturedPin])
    savedOwners = await q<{ id: string; userId: string; role: string; createdAt: Date }>(`select id,"userId",role,"createdAt" from member
      where "organizationId"=$1 and exists (select 1 from unnest(string_to_array(role,',')) r where r='platform_owner')`, [capturedPin])
    pin = capturedPin
    if (savedOwners.length) {
      await qaRepair(`delete from member where id=any($1)`, [savedOwners.map((r) => r.id)])
      ownerRestoreArmed = true
    }
    const operator = await user("operator")
    operatorId = operator.id
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), pin, operatorId])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:user": ["manage"], "auth:session": ["revoke"] }))
    ceilingCaptured = true
    operatorJar = await signIn(host, operator.email)
    const write = (path: string, body: unknown) => req(host, path, { jar: operatorJar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify(body) })
    const enrolled = await write("/api/auth/two-factor/enable", { password: PW })
    expect(enrolled.status).toBe(200)
    const enrollment = await enrolled.json()
    const encoded = new URL(enrollment.totpURI).searchParams.get("secret")!
    const key = Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2)))
    otp = (period = Math.floor(Date.now() / 30_000)) => {
      const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
      const digest = createHmac("sha1", key).update(counter).digest()
      return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
    }
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await req(host, "/api/auth/two-factor/verify-totp", {
      jar: operatorJar, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code: otp() }),
    })
    expect(verified.status).toBe(200)
  }, 120_000)
  afterAll(async () => {
    const errors: unknown[] = []
    const attempt = async (fn: () => Promise<unknown>) => { try { await fn() } catch (e) { errors.push(e) } }
    for (const id of createdUsers) await attempt(() => cleanupUser(id))
    if (pin && ceilingCaptured) await attempt(() => cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling, (r) => r.resource)).map(([key, rows]) => [key, rows!.map((r) => r.action)])))) as Promise<unknown>)
    for (const row of ownerRestoreArmed ? savedOwners : []) await attempt(() => qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,$5) on conflict(id) do nothing`, [row.id, pin, row.userId, row.role, row.createdAt]))
    if (errors.length) throw new AggregateError(errors, "F2A teardown failed")
  })
  const used = new Set<string>()
  const fresh = async () => {
    const deadline = performance.now() + 65_000
    while (performance.now() < deadline) {
      const period = Math.floor(Date.now() / 30_000), code = otp(period)
      if (!used.has(code)) { used.add(code); return code }
      await Bun.sleep(Math.max(1, (period + 1) * 30_000 - Date.now()))
    }
    throw new Error("No fresh fixture TOTP within 65 seconds")
  }
  const clearOwners = async () => qaRepair(`delete from member where "organizationId"=$1 and exists (select 1 from unnest(string_to_array(role,',')) r where r='platform_owner')`, [pin])
  afterEach(async () => { await clearOwners() })

  test("a platform admin still cannot suspend an owner", async () => {
    const owner = await usableOwner("owner-protected", "passkey")
    await signIn(host, owner.email)
    await expectSession(owner.id)
    const before = await probe([owner.id])
    const r = await req(host, `/v1/engine/users/${owner.id}`, {
      jar: operatorJar, method: "PATCH", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ suspended: true, method: "totp", code: await fresh() }),
    })
    expect([r.status, (await r.json()).code]).toEqual([403, "protected_user"])
    expect(await probe([owner.id])).toEqual(before)
  }, 90_000)

  test("passkey delete refuses one usable owner going to zero and allows an owner with another factor", async () => {
    const owner = await usableOwner("owner-passkey", "passkey")
    const jar = await signIn(host, owner.email)
    const del = () => req(host, "/api/auth/passkey/delete-passkey", { jar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ id: owner.factorId }) })
    const before = await probe([owner.id])
    const refused = await del()
    expect([refused.status, (await refused.clone().json()).code]).toEqual([409, "owner_invariant"])
    expect((await q(`select id from passkey where id=$1`, [owner.factorId])).length).toBe(1)
    expect(await probe([owner.id])).toEqual(before)
    await totp(owner.id)
    const allowed = await del()
    expect([allowed.status, (await q(`select id from passkey where id=$1`, [owner.factorId])).length]).toEqual([200, 0])
  }, 90_000)

  test("IdP unlink refuses every platform owner and allows a non-owner", async () => {
    const owner = await usableOwner("owner-unlink", "passkey")
    const accountId = randomUUID()
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'authentik',$3,now(),now())`, [accountId, owner.id, randomUUID()])
    const jar = await signIn(host, owner.email)
    const unlink = (jar: Jar, account: string) => req(host, "/api/auth/unlink-account", { jar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify({ accountId: account }) })
    const before = await probe([owner.id])
    const refused = await unlink(jar, accountId)
    expect([refused.status, (await refused.clone().json()).code]).toEqual([409, "owner_invariant"])
    expect((await q(`select id from account where id=$1`, [accountId])).length).toBe(1)
    expect(await probe([owner.id])).toEqual(before)
    const plain = await user("plain-unlink"), plainAccount = randomUUID()
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'authentik',$3,now(),now())`, [plainAccount, plain.id, randomUUID()])
    const plainJar = await signIn(host, plain.email)
    const allowed = await unlink(plainJar, plainAccount)
    expect([allowed.status, (await q(`select id from account where id=$1`, [plainAccount])).length]).toEqual([200, 0])
  }, 90_000)

  test("platform owner addition allows two going to three and refuses three going to four", async () => {
    await usableOwner("owner-c")
    await usableOwner("owner-d")
    const third = await user("owner-candidate-3"), fourth = await user("owner-candidate-4")
    await signIn(host, third.email)
    await signIn(host, fourth.email)
    await expectSession(third.id)
    await expectSession(fourth.id)
    expect((await ownerRows()).length).toBe(2)
    const added = await cli("member", "noovoleum", third.email, "platform_owner")
    expect(added).not.toBe("")
    expect((await ownerRows()).length).toBe(3)
    const before = await probe([fourth.id])
    await expect(cli("member", "noovoleum", fourth.email, "platform_owner")).rejects.toThrow("owner_invariant")
    expect((await ownerRows()).length).toBe(3)
    expect(await memberOf(fourth.id)).toEqual([])
    expect(await probe([fourth.id])).toEqual(before)
  }, 120_000)

  test("canonical owner text is counted", async () => {
    await usableOwner("owner-canonical-a")
    await usableOwner("owner-canonical-b")
    const canonical = await user("owner-canonical-c")
    await cli("member", "noovoleum", canonical.email, "platform_owner")
    expect((await memberOf(canonical.id))[0]?.role).toBe("platform_owner")
    expect((await ownerRows()).length).toBe(3)
  }, 90_000)

  test("direct SQL ban as the runtime role refuses one going to zero and allows two going to one", async () => {
    const first = await usableOwner("owner-sql-a", "passkey")
    await signIn(host, first.email)
    await expectSession(first.id)
    const runtime = new pg.Pool({ connectionString: appUrl(), max: 1 })
    const ban = async (id: string) => {
      const c = await runtime.connect()
      try {
        await c.query("begin")
        await c.query("select set_config('noov.actor','test:runtime',true)")
        await c.query(`update "user" set banned=true,"banExpires"=null where id=$1`, [id])
        await c.query("commit")
        return null
      } catch (e) { await c.query("rollback").catch(() => {}); return e as Error } finally { c.release() }
    }
    const banned = async (id: string) => (await q<{ banned: boolean }>(`select coalesce(banned,false) banned from "user" where id=$1`, [id]))[0]!.banned
    try {
      const before = await probe([first.id])
      const refused = await ban(first.id)
      expect((refused as pg.DatabaseError | null)?.code).toBe("NO001")
      expect(await banned(first.id)).toBe(false)
      expect(await probe([first.id])).toEqual(before)
      await usableOwner("owner-sql-b", "passkey")
      expect(await ban(first.id)).toBeNull()
      expect(await banned(first.id)).toBe(true)
    } finally { await runtime.end(); await clearOwners() }
  }, 90_000)

  test("repeatable-read deletion of different owners' last factors serializes and preserves one usable owner", async () => {
    const a = await usableOwner("owner-race-a", "passkey"), b = await usableOwner("owner-race-b", "passkey")
    let one: pg.PoolClient | undefined, two: pg.PoolClient | undefined
    try {
      one = await db.connect()
      try { two = await db.connect() } catch (e) { one.release(); one = undefined; throw e }
      for (const c of [one, two]) {
        await c.query("begin isolation level repeatable read")
        await c.query("select set_config('noov.actor','test:race',true)")
      }
      const firstDelete = one.query(`delete from passkey where id=$1`, [b.factorId])
      const secondDelete = two.query(`delete from passkey where id=$1`, [a.factorId])
      await firstDelete
      const commit = async (client: pg.PoolClient, targetFactor: string, write: Promise<unknown>) => {
        const writeError = await write.then(() => null).catch((e) => e as pg.DatabaseError)
        if (writeError) return { targetFactor, status: "refused", code: writeError.code ?? null }
        try { await client.query("commit"); return { targetFactor, status: "committed", code: null as string | null } }
        catch (e) { return { targetFactor, status: "refused", code: (e as pg.DatabaseError).code ?? null } }
      }
      const outcomes = await Promise.all([commit(one, b.factorId, firstDelete), commit(two, a.factorId, secondDelete)])
      expect(outcomes.map((o) => o.status)).toContain("committed")
      expect(outcomes.filter((o) => o.status === "committed")).toHaveLength(1)
      const refused = outcomes.find((o) => o.status === "refused")
      expect(refused).toBeDefined()
      expect(["NO001", "40001"]).toContain(refused!.code!)
      const surviving = await q<{ id: string }>(`select id from passkey where id=any($1)`, [[a.factorId, b.factorId]])
      expect(surviving.map((r) => r.id)).toEqual([refused!.targetFactor])
      expect(await q(`select id from audit_event where tbl='passkey' and op='DELETE' and row_id=$1`, [refused!.targetFactor])).toEqual([])
    } finally {
      for (const client of [one, two]) {
        if (!client) continue
        let discard = false
        try { await client.query("rollback") } catch { discard = true }
        client.release(discard)
      }
    }
  }, 90_000)

  test("member UPDATE evaluates both sides: moving the sole usable owner out is refused, moving with another owner succeeds", async () => {
    const tenantId = randomUUID()
    await qa(`insert into organization (id, name, slug, "createdAt", kind, status) values ($1,$2,$3,now(),'unit','active')`, [tenantId, `F2A tenant ${hex}`, `f2a-${hex}`])
    const sole = await usableOwner("owner-move-sole", "passkey")
    const [membership] = await memberOf(sole.id)
    const refused = await qa(`update member set "organizationId"=$2 where id=$1`, [membership!.id, tenantId]).catch((e) => e)
    expect((refused as pg.DatabaseError).code).toBe("NO001")
    expect((await q<{ organizationId: string }>(`select "organizationId" from member where id=$1`, [membership!.id]))[0]!.organizationId).toBe(pin)
    await usableOwner("owner-move-second", "passkey")
    await qa(`update member set "organizationId"=$2 where id=$1`, [membership!.id, tenantId])
    expect((await q<{ organizationId: string }>(`select "organizationId" from member where id=$1`, [membership!.id]))[0]!.organizationId).toBe(tenantId)
  }, 90_000)

  test("factor UPDATE evaluates both owners: reassignment away from the sole usable owner is refused", async () => {
    const owner = await usableOwner("owner-reassign", "passkey"), plain = await user("plain-reassign")
    const refused = await qa(`update passkey set "userId"=$2 where id=$1`, [owner.factorId, plain.id]).catch((e) => e)
    expect((refused as pg.DatabaseError).code).toBe("NO001")
    expect((await q<{ userId: string }>(`select "userId" from passkey where id=$1`, [owner.factorId]))[0]!.userId).toBe(owner.id)
    await usableOwner("owner-reassign-second", "passkey")
    await qa(`update passkey set "userId"=$2 where id=$1`, [owner.factorId, plain.id])
    expect((await q<{ userId: string }>(`select "userId" from passkey where id=$1`, [owner.factorId]))[0]!.userId).toBe(plain.id)
  }, 90_000)

  test("owner handoff races candidate factor deletion at read committed and repeatable read", async () => {
    for (const isolation of ["read committed", "repeatable read"]) {
      const owner = await usableOwner(`owner-handoff-${isolation === "read committed" ? "rc" : "rr"}`, "passkey")
      const candidate = await user(`candidate-handoff-${isolation === "read committed" ? "rc" : "rr"}`)
      const factorId = await passkey(candidate.id)
      const [ownerMembership] = await memberOf(owner.id)
      const membershipId = randomUUID()
      let handoff: pg.PoolClient | undefined, factorDelete: pg.PoolClient | undefined
      try {
        handoff = await db.connect()
        try { factorDelete = await db.connect() } catch (e) { handoff.release(); handoff = undefined; throw e }
        for (const c of [handoff, factorDelete]) {
          await c.query(`begin isolation level ${isolation}`)
          await c.query("select set_config('noov.actor','test:handoff',true)")
        }
        await handoff.query(`delete from member where id=$1`, [ownerMembership!.id])
        await handoff.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [membershipId, pin, candidate.id])
        const candidateDelete = factorDelete.query(`delete from passkey where id=$1`, [factorId])
        const handoffWrites = Promise.resolve()
        const commit = async (client: pg.PoolClient, kind: string, write: Promise<unknown>) => {
          const writeError = await write.then(() => null).catch((e) => e as pg.DatabaseError)
          if (writeError) return { kind, status: "refused", code: writeError.code ?? null }
          try { await client.query("commit"); return { kind, status: "committed", code: null as string | null } }
          catch (e) { return { kind, status: "refused", code: (e as pg.DatabaseError).code ?? null } }
        }
        const outcomes = await Promise.all([commit(handoff, "handoff", handoffWrites), commit(factorDelete, "factor", candidateDelete)])
        expect(outcomes.filter((o) => o.status === "committed")).toHaveLength(1)
        expect(outcomes.find((o) => o.kind === "handoff")?.status).toBe("committed")
        const refused = outcomes.find((o) => o.kind === "factor")
        expect(refused?.status).toBe("refused")
        expect(["NO001", "40001"]).toContain(refused!.code!)
        expect((await q<{ owners: number; usable: number }>(`select owners,usable from noov_count_platform_owners($1)`, [pin]))[0]!.usable).toBeGreaterThanOrEqual(1)
      } finally {
        for (const client of [handoff, factorDelete]) {
          if (!client) continue
          let discard = false
          try { await client.query("rollback") } catch { discard = true }
          client.release(discard)
        }
        await clearOwners()
      }
    }
  }, 120_000)

  test("factor-first owner handoff races serialize at read committed, repeatable read, and serializable", async () => {
    for (const isolation of ["read committed", "repeatable read", "serializable"]) {
      const tag = isolation === "read committed" ? "rc" : isolation === "repeatable read" ? "rr" : "ser"
      const owner = await usableOwner(`owner-factor-first-${tag}`, "passkey")
      const candidate = await user(`candidate-factor-first-${tag}`)
      const factorId = await passkey(candidate.id)
      const [ownerMembership] = await memberOf(owner.id)
      let handoff: pg.PoolClient | undefined, factorDelete: pg.PoolClient | undefined
      try {
        factorDelete = await db.connect()
        try { handoff = await db.connect() } catch (e) { factorDelete.release(); factorDelete = undefined; throw e }
        for (const c of [factorDelete, handoff]) {
          await c.query(`begin isolation level ${isolation}`)
          await c.query("select set_config('noov.actor','test:factor-first',true)")
        }
        const factorPid = (await factorDelete.query<{pid: number}>("select pg_backend_pid() pid")).rows[0]!.pid
        const handoffPid = (await handoff.query<{pid: number}>("select pg_backend_pid() pid")).rows[0]!.pid
        const factorWrite = factorDelete.query(`delete from passkey where id=$1`, [factorId])
        await factorWrite
        const handoffWrites = (async () => {
          await handoff!.query(`delete from member where id=$1`, [ownerMembership!.id])
          await handoff!.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, candidate.id])
        })()
        const deadline = performance.now() + 5_000
        for (;;) {
          const blocked = await q(`select 1 from pg_stat_activity where pid=$1 and $2=any(pg_blocking_pids(pid))`, [handoffPid, factorPid])
          if (blocked.length) break
          if (performance.now() >= deadline) throw new Error("handoff did not queue behind the candidate factor writer")
          await Bun.sleep(10)
        }
        const commit = async (client: pg.PoolClient, kind: string, write: Promise<unknown>) => {
          const writeError = await write.then(() => null).catch((e) => e as pg.DatabaseError)
          if (writeError) return { kind, status: "refused", code: writeError.code ?? null }
          try { await client.query("commit"); return { kind, status: "committed", code: null as string | null } }
          catch (e) { return { kind, status: "refused", code: (e as pg.DatabaseError).code ?? null } }
        }
        const outcomes = await Promise.all([commit(factorDelete, "factor", factorWrite), commit(handoff, "handoff", handoffWrites)])
        expect(outcomes.filter((o) => o.status === "committed")).toHaveLength(1)
        expect(outcomes.find((o) => o.kind === "factor")?.status).toBe("committed")
        const refused = outcomes.find((o) => o.kind === "handoff")
        expect(refused?.status).toBe("refused")
        expect(["NO001", "40001"]).toContain(refused!.code!)
        expect((await q<{ owners: number; usable: number }>(`select owners,usable from noov_count_platform_owners($1)`, [pin]))[0]!.usable).toBeGreaterThanOrEqual(1)
      } finally {
        for (const client of [handoff, factorDelete]) {
          if (!client) continue
          let discard = false
          try { await client.query("rollback") } catch { discard = true }
          client.release(discard)
        }
        await clearOwners()
      }
    }
  }, 120_000)

  test("fence-first factor writes cannot deadlock the engine fence-then-factor order", async () => {
    const owner = await usableOwner("owner-lock-order")
    let engineOrder: pg.PoolClient | undefined, writer: pg.PoolClient | undefined
    try {
      engineOrder = await db.connect()
      try { writer = await db.connect() } catch (e) { engineOrder.release(); engineOrder = undefined; throw e }
      await engineOrder.query("begin")
      await engineOrder.query("select revision from acl_revision where one for update")
      await writer.query("begin")
      await writer.query("select set_config('noov.actor','test:lock-order',true)")
      const enginePid = (await engineOrder.query<{pid: number}>("select pg_backend_pid() pid")).rows[0]!.pid
      const writerPid = (await writer.query<{pid: number}>("select pg_backend_pid() pid")).rows[0]!.pid
      const deletion = writer.query(`delete from "twoFactor" where "userId"=$1`, [owner.id]).then(() => "deleted").catch((e) => e)
      const deadline = performance.now() + 5_000
      for (;;) {
        const blocked = await q(`select 1 from pg_stat_activity where pid=$1 and $2=any(pg_blocking_pids(pid))`, [writerPid, enginePid])
        if (blocked.length) break
        if (performance.now() >= deadline) throw new Error("factor writer did not queue behind the engine fence holder")
        await Bun.sleep(10)
      }
      const share = await engineOrder.query(`select id from "twoFactor" where "userId"=$1 for share`, [owner.id]).then((r) => r.rowCount).catch((e) => e as pg.DatabaseError)
      expect(share).toBe(1)
      await engineOrder.query("commit")
      const outcome = await deletion
      expect((outcome as pg.DatabaseError)?.code).not.toBe("40P01")
      const writeCommit = await writer.query("commit").then(() => null).catch((e) => e as pg.DatabaseError)
      expect(writeCommit?.code).toBe("NO001")
    } finally {
      for (const client of [engineOrder, writer]) {
        if (!client) continue
        let discard = false
        try { await client.query("rollback") } catch { discard = true }
        client.release(discard)
      }
    }
  }, 90_000)

  test("flag-only loss refuses the sole TOTP owner and flag-only repair arms the latch", async () => {
    const owner = await usableOwner("owner-flag")
    const [latchBefore] = await q<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`)
    const runtime = new pg.Pool({ connectionString: appUrl(), max: 1 })
    const flag = async (value: boolean) => {
      const c = await runtime.connect()
      try {
        await c.query("begin")
        await c.query("select set_config('noov.actor','test:runtime',true)")
        await c.query(`update "user" set "twoFactorEnabled"=$2 where id=$1`, [owner.id, value])
        await c.query("commit")
        return null
      } catch (e) { await c.query("rollback").catch(() => {}); return e as pg.DatabaseError } finally { c.release() }
    }
    try {
      expect((await flag(false))?.code).toBe("NO001")
      expect((await q<{ enabled: boolean }>(`select "twoFactorEnabled" enabled from "user" where id=$1`, [owner.id]))[0]!.enabled).toBe(true)
      await qaRepair(`update noov_platform set owner_enrolled=false where one`)
      await qa(`update "user" set "twoFactorEnabled"=false where id=$1`, [owner.id])
      expect(await flag(true)).toBeNull()
      expect((await q<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`))[0]!.owner_enrolled).toBe(true)
    } finally {
      await qaRepair(`update noov_platform set owner_enrolled=$1 where one`, [latchBefore!.owner_enrolled])
      await runtime.end()
    }
  }, 90_000)

  test("a stale IdP link and a wrong credential accountId never count as the primary method", async () => {
    const owner = await user("owner-stale-idp")
    const factorId = await passkey(owner.id)
    await totp(owner.id)
    await qa(`update account set "accountId"=$2 where "userId"=$1 and "providerId"='credential'`, [owner.id, randomUUID()])
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'authentik',$3,now(),now())`, [randomUUID(), owner.id, randomUUID()])
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, owner.id])
    const refused = await qa(`delete from passkey where id=$1`, [factorId]).catch((e) => e)
    expect((refused as pg.DatabaseError).code).toBe("NO001")
    expect((await q(`select id from passkey where id=$1`, [factorId])).length).toBe(1)

    await clearOwners()
    const wrong = await user("owner-wrong-accountid")
    await totp(wrong.id)
    await qa(`update account set "accountId"=$2 where "userId"=$1 and "providerId"='credential'`, [wrong.id, randomUUID()])
    const insert = await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, wrong.id]).catch((e) => e)
    expect((insert as pg.DatabaseError).code).toBe("NO001")
    expect(await memberOf(wrong.id)).toEqual([])
  }, 90_000)

  test("the revision singleton is protected and its absence fails an owner-factor delete closed", async () => {
    expect((await q<{ insert: boolean; delete: boolean }>(`select has_table_privilege($1,'public.acl_revision','INSERT') insert, has_table_privilege($1,'public.acl_revision','DELETE') delete`, [APP_ROLE]))[0]).toEqual({ insert: false, delete: false })
    const runtime = new pg.Pool({ connectionString: appUrl(), max: 1 })
    const runtimeDelete = await runtime.connect().then(async (c) => {
      try {
        await c.query("begin")
        await c.query("select set_config('noov.actor','test:runtime',true)")
        await c.query(`delete from acl_revision where one`)
        await c.query("commit")
        return null
      } catch (e) { await c.query("rollback").catch(() => {}); return e as pg.DatabaseError } finally { c.release() }
    })
    await runtime.end()
    expect(runtimeDelete?.code).toBe("42501")
    const owner = await usableOwner("owner-missing-fence", "passkey")
    await usableOwner("owner-missing-fence-control", "passkey")
    const [fence] = await q<{ revision: number }>(`select revision from acl_revision where one`)
    await qaRepair(`delete from acl_revision where one`)
    try {
      const refused = await qa(`delete from passkey where id=$1`, [owner.factorId]).catch((e) => e)
      expect((refused as pg.DatabaseError).code).toBe("NO001")
      expect((await q(`select id from passkey where id=$1`, [owner.factorId])).length).toBe(1)
    } finally {
      await qaRepair(`insert into acl_revision values(true,$1) on conflict(one) do nothing`, [fence!.revision])
    }
  }, 90_000)

  test("the canonical role CHECK rejects locale-sensitive whitespace byte-for-byte", async () => {
    const bom = await user("owner-bom"), tabbed = await user("owner-tabbed")
    for (const [u, role] of [[bom, "\ufeffplatform_owner"], [tabbed, "\tplatform_owner"]] as const) {
      const refused = await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`, [randomUUID(), pin, u.id, role]).catch((e) => e)
      expect((refused as pg.DatabaseError).code).toBe("23514")
      expect((refused as pg.DatabaseError).constraint).toBe("member_role_canonical")
      expect(await memberOf(u.id)).toEqual([])
    }
  }, 90_000)

  test("deleting the last primary method of a TOTP-only owner is refused, while token refresh columns update", async () => {
    const owner = await usableOwner("owner-primary")
    const [account] = await q<{ id: string }>(`select id from account where "userId"=$1 and "providerId"='credential'`, [owner.id])
    expect(account).toBeDefined()
    const refused = await qa(`delete from account where id=$1`, [account!.id]).catch((e) => e)
    expect((refused as pg.DatabaseError).code).toBe("NO001")
    expect((await q(`select id from account where id=$1`, [account!.id])).length).toBe(1)
    await qaRepair(`update "user" set "twoFactorEnabled"=false where id=$1`, [owner.id])
    try {
      await qa(`update account set "accessToken"='refreshed',"refreshToken"='refreshed',"accessTokenExpiresAt"=now(),"refreshTokenExpiresAt"=now() where id=$1`, [account!.id])
      const predicateWrite = await qa(`update account set password=password where id=$1`, [account!.id]).catch((e) => e)
      expect((predicateWrite as pg.DatabaseError).code).toBe("NO001")
    } finally {
      await qaRepair(`update "user" set "twoFactorEnabled"=true where id=$1`, [owner.id])
    }
  }, 90_000)

  test("legacy role migration drops non-canonical tokens without manufacturing identity", async () => {
    const broken = await user("role-platform-broken"), mixed = await user("role-mixed"), whitespace = await user("role-whitespace")
    await qaRepair(`alter table member drop constraint member_role_canonical`)
    try {
      await qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_ owner',now())`, [randomUUID(), pin, broken.id])
      await qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'admin,platf orm_owner',now())`, [randomUUID(), pin, mixed.id])
      await qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,' \t ',now())`, [randomUUID(), pin, whitespace.id])
      const eventsBefore = (await q<{ n: number }>(`select count(*)::int n from audit_event`))[0]!.n
      await cli("migrate")
      expect((await memberOf(broken.id))[0]?.role).toBe("member")
      expect((await memberOf(mixed.id))[0]?.role).toBe("admin")
      expect((await memberOf(whitespace.id))[0]?.role).toBe("member")
      const eventsAfter = (await q<{ n: number }>(`select count(*)::int n from audit_event`))[0]!.n
      await expect(cli("role-scope", "noovoleum", "missing", "org")).rejects.toThrow()
      expect((await q<{ n: number }>(`select count(*)::int n from audit_event`))[0]!.n).toBe(eventsAfter)
      expect(eventsAfter).toBeGreaterThan(eventsBefore)
    } finally {
      await qaRepair(`delete from member where "organizationId"=$1 and "userId"=any($2)`, [pin, [broken.id, mixed.id, whitespace.id]])
      await qaRepair(`do $$ begin if not exists(select 1 from pg_constraint where conname='member_role_canonical' and conrelid='public.member'::regclass) then alter table public.member add constraint member_role_canonical check(role ~ '^[a-z][a-z0-9_-]{0,63}(,[a-z][a-z0-9_-]{0,63})*$'); end if; end $$`)
    }
  }, 90_000)

  test("migration refuses an existing over-cap platform owner set", async () => {
    const owners = [await user("cap-owner-a"), await user("cap-owner-b"), await user("cap-owner-c"), await user("cap-owner-d")]
    for (const u of owners) await qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, u.id])
    await expect(cli("role-scope", "noovoleum", "missing", "org")).rejects.toThrow("over-cap")
  }, 90_000)

  test("an empty credential password does not count as usable evidence", async () => {
    await clearOwners()
    const u = await user("owner-empty-password")
    await totp(u.id)
    await qa(`update account set password='' where "userId"=$1 and "providerId"='credential'`, [u.id])
    const insert = await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, u.id]).catch((e) => e)
    expect((insert as pg.DatabaseError).code).toBe("NO001")
    expect(await memberOf(u.id)).toEqual([])
  }, 90_000)

  test("migration preflights tenant owner loss before dropping non-canonical tokens", async () => {
    const tenantId = randomUUID(), u = await user("tenant-legacy-owner")
    await qa(`insert into organization (id, name, slug, "createdAt", kind, status) values ($1,$2,$3,now(),'unit','active')`, [tenantId, `F2A tenant legacy ${hex}`, `f2a-legacy-${hex}`])
    await qaRepair(`alter table member drop constraint member_role_canonical`)
    try {
      for (const legacy of [" owner ", "\towner", "owner\n", "Owner"]) {
        await qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`, [randomUUID(), tenantId, u.id, legacy])
        await expect(cli("role-scope", "noovoleum", "missing", "org")).rejects.toThrow(tenantId)
        expect((await q<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [tenantId, u.id]))[0]!.role).toBe(legacy)
        await qaRepair(`delete from member where "organizationId"=$1`, [tenantId])
      }
    } finally {
      await qaRepair(`delete from member where "organizationId"=$1`, [tenantId])
      await qaRepair(`delete from organization where id=$1`, [tenantId])
      await qaRepair(`do $$ begin if not exists(select 1 from pg_constraint where conname='member_role_canonical' and conrelid='public.member'::regclass) then alter table public.member add constraint member_role_canonical check(role ~ '^[a-z][a-z0-9_-]{0,63}(,[a-z][a-z0-9_-]{0,63})*$'); end if; end $$`)
    }
  }, 90_000)

  test("migration backfill and protective DDL commit atomically", async () => {
    const database = `owner_mig_${randomBytes(8).toString("hex")}`
    const url = new URL(DB)
    url.pathname = `/${database}`
    const migration = { DATABASE_URL: url.href, RUN_MIGRATIONS: "1" }
    await db.query(`create database ${database}`)
    const scratch = new pg.Pool({ connectionString: url.href })
    const write = async (sql: string, values: unknown[] = []) => {
      const c = await scratch.connect()
      try {
        await c.query("begin")
        await c.query("select set_config('noov.actor','test:fixture',true)")
        const r = await c.query(sql, values)
        await c.query("commit")
        return r
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    }
    try {
      const userId = await sh([NODE, "dist/server/server/cli.js", "user", "migration-atomic@noov.test", "Migration Atomic"], migration)
      const tenantId = randomUUID()
      await write(`insert into organization (id, name, slug, "createdAt", kind, status) values ($1,$2,$3,now(),'unit','active')`, [tenantId, "Migration atomic", `migration-atomic-${randomBytes(4).toString("hex")}`])
      await write(`alter table member drop constraint member_role_canonical`)
      await write(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'custom role',now())`, [randomUUID(), tenantId, userId])
      await scratch.query(`drop function if exists public.noov_invalidate() cascade`)
      await scratch.query(`create function public.noov_invalidate() returns integer language sql as $$ select 1 $$`)
      await expect(sh([NODE, "dist/server/server/cli.js", "migrate"], migration)).rejects.toThrow("cannot change return type")
      expect((await scratch.query<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [tenantId, userId])).rows[0]!.role).toBe("custom role")
    } finally {
      await scratch.end()
      await db.query(`drop database ${database}`)
    }
  }, 120_000)

  test("migration initializes the enrollment latch when a usable owner already exists", async () => {
    await usableOwner("owner-latch-init", "passkey")
    const [latchBefore] = await q<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`)
    await qaRepair(`update noov_platform set owner_enrolled=false where one`)
    try {
      await expect(cli("role-scope", "noovoleum", "missing", "org")).rejects.toThrow()
      expect((await q<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`))[0]!.owner_enrolled).toBe(true)
    } finally {
      await qaRepair(`update noov_platform set owner_enrolled=$1 where one`, [latchBefore!.owner_enrolled])
    }
  }, 90_000)

  test("the runtime role cannot update the owner enrollment latch and the trigger function is security definer", async () => {
    expect((await q<{ update: boolean }>(`select has_table_privilege($1,'public.noov_platform','UPDATE') update`, [APP_ROLE]))[0]!.update).toBe(false)
    expect((await q<{ definer: boolean }>(`select prosecdef definer from pg_proc where proname='noov_assert_platform_owners'`))[0]!.definer).toBe(true)
  }, 90_000)

  test("verified plus pending TOTP rows do not count as MFA evidence", async () => {
    const u = await user("owner-two-totp")
    await qa(`insert into "twoFactor"(id,secret,"backupCodes","userId",verified) values($1,'fixture','fixture',$2,true)`, [randomUUID(), u.id])
    await qa(`insert into "twoFactor"(id,secret,"backupCodes","userId",verified) values($1,'fixture','fixture',$2,false)`, [randomUUID(), u.id])
    await qa(`update "user" set "twoFactorEnabled"=true where id=$1`, [u.id])
    const before = await probe([u.id])
    await expect(qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, u.id])).rejects.toThrow("owner_invariant")
    expect(await memberOf(u.id)).toEqual([])
    expect(await probe([u.id])).toEqual(before)
  }, 90_000)

})


// ---- O2: OIDC-PARITY P2 admin-approved public agent clients (C2, C4, C5, C10, SDK/audience interop) ---------------
describe("O2 agent clients: provisioning, loopback redirects, revocation, audit and SDK interop", () => {
  const host = new URL(ORIGIN).host
  const MCP_AUD = "https://mcp.o2.test/api"
  let admin: Jar, mcp: Client
  const call = (app: string, action: string, method: string, body: unknown, jar: Jar = admin) =>
    req(host, `/v1/engine/apps/${app}${action}`, { method, jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const createAgent = async (app: string, name: string, redirects: string[], status = 201) => {
    const r = await call(app, "/agent-clients", "POST", { name, redirects })
    expect([name, r.status, r.status === 201 ? "" : await r.text()]).toEqual([name, status, ""])
    return status === 201 ? (await r.json()) as { client_id: string; name: string; redirects: string[] } : undefined
  }
  const agentClient = (id: string, redirect: string, aud = AUD) => ({ id, secret: "", redirect, aud }) as Client
  const tokenPublic = async (c: Client, body: Record<string, string>) => {
    const r = await req(host, "/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: c.id, ...body }) })
    return { status: r.status, body: (await r.json()) as Record<string, any> }
  }
  const authorization = async (jar: Jar, c: Client, extra: Record<string, string> = {}) => {
    const { verifier, challenge } = pkce()
    const qs = authorizeQs(c, challenge)
    for (const [k, v] of Object.entries(extra)) qs.set(k, v)
    const r = await req(A_HOST, `/api/auth/oauth2/authorize?${qs}`, { jar, headers: { accept: "application/json" } })
    const text = await r.text()
    const target = r.headers.get("location") ?? (r.status === 200 && text ? JSON.parse(text).url : undefined)
    return { status: r.status, text, verifier, url: target ? new URL(target, `http://${A_HOST}`) : undefined }
  }
  const agentLogin = async (jar: Jar, c: Client) => {
    const offer = await authorization(jar, c)
    expect([offer.status, offer.url ? `${offer.url.origin}${offer.url.pathname}` : offer.text]).toEqual([200, c.redirect])
    const code = offer.url!.searchParams.get("code")!
    expect(code).toBeTruthy()
    const t = await tokenPublic(c, { grant_type: "authorization_code", code, redirect_uri: c.redirect, code_verifier: offer.verifier, resource: c.aud })
    expect(t.status).toBe(200)
    expect(t.body.error).toBeUndefined()
    return t.body as { access_token: string; refresh_token: string; id_token: string }
  }
  const refresh = (c: Client, refresh_token: string) => tokenPublic(c, { grant_type: "refresh_token", refresh_token, resource: c.aud })

  beforeAll(async () => {
    const pin = await ORG("noovoleum"), agr = await ORG("agrinas")
    await qa(`update member set role='platform_owner' where "organizationId"=$1 and "userId"=$2`, [pin, ids["owner@noov.test"]])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
    admin = await signIn(host, "owner@noov.test")
    const created = JSON.parse(await cli("app", "create", "mcpagent", "--audience", MCP_AUD, "--redirect", "https://mcp.o2.test/cb"))
    mcp = { id: created.client_id, secret: created.client_secret, redirect: "https://mcp.o2.test/cb", aud: MCP_AUD }
    const machine = await token(mcp, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
    expect((await register("mcpagent", machine.body.access_token, { box: ["read"] })).status).toBe(200)
    await cli("ceiling", "agrinas", JSON.stringify({ "nexus:box": ["read", "command"], "warden:run": ["read"], "mcpagent:box": ["read"] }))
    const siteManager = (await q<{ permission: string }>(`select permission from "organizationRole" where "organizationId"=$1 and role='site_manager'`, [agr]))[0]!
    await qa(`update "organizationRole" set permission=$2 where "organizationId"=$1 and role='site_manager'`, [agr, JSON.stringify({ ...JSON.parse(siteManager.permission), "mcpagent:box": ["read"] })])
  })

  test("C2/C10: the agent provisioner fixes a public native user-flow shape, rejects machine input and writes one correlated audited operation", async () => {
    for (const body of [
      { name: "Bad", redirects: ["http://127.0.0.1/cb"], scope: "apps:register" },
      { name: "Bad", redirects: ["http://127.0.0.1/cb"], grant_types: ["client_credentials"] },
      { name: "Bad", redirects: ["http://127.0.0.1/cb"], resources: [`${ORIGIN}/v1/decisions`] },
      { name: "Bad", redirects: ["http://127.0.0.1/cb"], dpopBoundAccessTokens: true },
    ]) expect((await call("nexus", "/agent-clients", "POST", body)).status).toBe(400)
    for (const redirects of [[], ["http://localhost:3000/cb"], ["http://user@127.0.0.1/cb"], ["http://127.0.0.1/cb#frag"], ["http://127.1/cb"], ["http://192.168.1.20/cb"], ["custom://cb"], ["https://localhost/cb"], ["https://user@agent.example/cb"], ["https://agent.example/cb#frag"],
      ["http://127.0.0.2/cb"], ["http://0x7f.1/cb"], ["http://0177.0.0.1/cb"], ["http://2130706433/cb"], ["http://[::ffff:127.0.0.1]/cb"], ["http://127.0.0.1./cb"], ["http://127.0.0.1:/cb"], ["http://127.0.0.1:0/cb"], ["http://127.0.0.1:65536/cb"], ["HTTP://127.0.0.1/cb"], ["http://127.0.0.1/cb "]])
      expect((await call("nexus", "/agent-clients", "POST", { name: "Bad redirect", redirects })).status).toBe(400)
    const staff = await signIn(host, "staff@agrinas.test")
    expect((await call("nexus", "/agent-clients", "POST", { name: "Forbidden", redirects: ["http://127.0.0.1/cb"] }, staff)).status).toBe(403)

    const made = (await createAgent("nexus", "Noovoleum CLI", ["http://127.0.0.1/callback?x=1", "http://[::1]:4321/oauth/callback", "https://agent.example/cb"]))!
    expect(made).not.toHaveProperty("client_secret")
    const [row] = await q(`select "clientSecret" secret,"applicationType" type,"tokenEndpointAuthMethod" auth_method,"requirePKCE" pkce,"skipConsent" skip_consent,scopes,"clientCredentialsScopes" machine,"grantTypes" grants,"responseTypes" responses,"dpopBoundAccessTokens" dpop,disabled,metadata from "oauthClient" where "clientId"=$1`, [made.client_id])
    expect([row.secret, row.type, row.auth_method, row.pkce, row.skip_consent, row.dpop, row.disabled]).toEqual([null, "native", "none", true, true, false, false])
    expect([row.scopes, row.machine, row.grants, row.responses]).toEqual([["openid", "profile", "email", "offline_access"], [], ["authorization_code", "refresh_token"], ["code"]])
    expect(row.metadata).toEqual({ noovAgentClient: "nexus" })
    expect(await q(`select "resourceId" from "oauthClientResource" where "clientId"=$1 order by 1`, [made.client_id])).toEqual([{ resourceId: AUD }])
    const detail = await (await req(host, "/v1/engine/apps/nexus", { jar: admin })).json()
    expect(detail.agent_clients).toEqual([expect.objectContaining({ client_id: made.client_id, name: "Noovoleum CLI", redirects: made.redirects, disabled: false, registered_by: (await q<{ name: string }>(`select name from "user" where id=$1`, [ids["owner@noov.test"]]))[0]!.name })])
    expect(detail.agent_clients[0].registered_by).not.toBe(ids["owner@noov.test"]) // #76: the display name, never the id or email
    expect(detail.agent_clients[0].registered_by).not.toContain("@")
    // R-pr84 B2: a stored name that is the email, email-shaped or the user id is withheld; so is a registrant that is gone.
    const ownerName = (await q<{ name: string }>(`select name from "user" where id=$1`, [ids["owner@noov.test"]]))[0]!.name
    const registeredBy = async () => (await (await req(host, "/v1/engine/apps/nexus", { jar: admin })).json()).agent_clients[0].registered_by
    try {
      for (const name of ["owner@noov.test", "Owner@Noov.Test", "someone@else.example", ids["owner@noov.test"]!]) {
        await qa(`update "user" set name=$2 where id=$1`, [ids["owner@noov.test"], name])
        expect(await registeredBy()).toBeNull()
      }
    } finally { await qa(`update "user" set name=$2 where id=$1`, [ids["owner@noov.test"], ownerName]) }
    expect(await registeredBy()).toBe(ownerName)
    await qa(`update "oauthClient" set "userId"=null where "clientId"=$1`, [made.client_id])
    try { expect(await registeredBy()).toBeNull() }
    finally { await qa(`update "oauthClient" set "userId"=$2 where "clientId"=$1`, [made.client_id, ids["owner@noov.test"]]) }
    const created = (await q<{ actor: string; operation: string; xact: string }>(`select actor,operation,xact::text from audit_event where tbl='oauthClient' and row_id=$1 and operation='oauth.client.agent.created' order by id desc limit 1`, [made.client_id]))[0]!
    expect([created.actor, created.operation]).toEqual([`user:${ids["owner@noov.test"]}`, "oauth.client.agent.created"])
    expect(await q(`select tbl,op,actor,operation from audit_event where xact=(select xact from audit_event where tbl='oauthClient' and row_id=$1 and operation='oauth.client.agent.created' order by id desc limit 1) order by tbl`, [made.client_id]))
      .toEqual([{ tbl: "oauthClient", op: "INSERT", actor: created.actor, operation: created.operation }, { tbl: "oauthClientResource", op: "INSERT", actor: created.actor, operation: created.operation }])
    const edited = ["http://127.0.0.1/callback?x=1", "https://agent.example/cb"]
    expect((await call("nexus", `/agent-clients/${made.client_id}`, "PATCH", { name: "Noovoleum CLI renamed", redirects: edited })).status).toBe(200)
    const afterEdit = await (await req(host, "/v1/engine/apps/nexus", { jar: admin })).json()
    expect(afterEdit.agent_clients).toEqual([expect.objectContaining({ client_id: made.client_id, name: "Noovoleum CLI renamed", redirects: edited })])
    expect((await q(`select op,operation from audit_event where tbl='oauthClient' and row_id=$1 and operation='oauth.client.agent.updated' order by id desc limit 1`, [made.client_id]))).toEqual([{ op: "UPDATE", operation: "oauth.client.agent.updated" }])

    // Injected audit failure: insert privilege is absent only inside this try; the client and resource link roll back together.
    const before = await q(`select count(*)::int n from "oauthClient" where metadata->>'noovAgentClient'='nexus'`)
    await db.query(`revoke insert on audit_event from ${APP_ROLE}`)
    try { expect((await call("nexus", "/agent-clients", "POST", { name: "Audit failure", redirects: ["http://127.0.0.1/cb"] })).status).toBe(503) }
    finally { await db.query(`grant insert on audit_event to ${APP_ROLE}`) }
    expect((await q(`select count(*)::int n from "oauthClient" where metadata->>'noovAgentClient'='nexus'`))[0].n).toBe(before[0].n)
    expect((await q(`select count(*)::int n from "oauthClientResource" link join "oauthClient" c on c."clientId"=link."clientId" where c.name='Audit failure'`))[0].n).toBe(0)
  })

  test("C5: loopback ports vary only byte-for-byte otherwise; localhost, userinfo, fragments and HTTPS normalization stay refused", async () => {
    const made = (await createAgent("nexus", "Loopback Agent", ["http://127.0.0.1/callback?x=1", "https://agent.example/cb"]))!
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const c = agentClient(made.client_id, "http://127.0.0.1:51234/callback?x=1")
    const offer = await authorization(jar, c)
    expect(`${offer.url!.origin}${offer.url!.pathname}${offer.url!.search.startsWith("?x=1") ? "?x=1" : ""}`).toBe("http://127.0.0.1:51234/callback?x=1")
    expect(offer.url!.searchParams.get("code")).toBeTruthy()
    const exchanged = await tokenPublic(c, { grant_type: "authorization_code", code: offer.url!.searchParams.get("code")!, redirect_uri: c.redirect, code_verifier: offer.verifier, resource: AUD })
    expect([exchanged.status, typeof exchanged.body.access_token]).toEqual([200, "string"])
    const exactHttps = agentClient(made.client_id, "https://agent.example/cb")
    expect((await authorization(jar, exactHttps)).url!.searchParams.get("code")).toBeTruthy()

    for (const redirect of [
      "http://127.0.0.1:51234/callback?x=2", "http://127.0.0.1:51234/callback", "http://127.0.0.1:51234/other?x=1",
      "http://localhost:51234/callback?x=1", "http://user@127.0.0.1:51234/callback?x=1", "http://127.0.0.1:51234/callback?x=1#frag",
      "https://agent.example:443/cb", "https://agent.example/cb/",
    ]) {
      const r = await authorization(jar, agentClient(made.client_id, redirect))
      expect([redirect, r.status, r.url?.searchParams.get("code") ?? null]).toEqual([redirect, 400, null])
    }
    // Registration refuses localhost, but the guard independently refuses even a legacy/compromised stored row.
    const original = (await q(`select "redirectUris" from "oauthClient" where "clientId"=$1`, [made.client_id]))[0].redirectUris
    await qa(`update "oauthClient" set "redirectUris"=$2 where "clientId"=$1`, [made.client_id, JSON.stringify(["http://localhost/callback?x=1", "http://192.168.1.20/callback?x=1"])])
    try {
      for (const redirect of ["http://localhost:51234/callback?x=1", "http://192.168.1.20/callback?x=1"]) {
        const r = await authorization(jar, agentClient(made.client_id, redirect))
        expect([redirect, r.status, r.url?.searchParams.get("code") ?? null]).toEqual([redirect, 400, null])
      }
    } finally { await qa(`update "oauthClient" set "redirectUris"=$2 where "clientId"=$1`, [made.client_id, JSON.stringify(original)]) }

    // The guard now applies to legacy non-agent rows too: even an exact stored https localhost redirect is refused.
    const nexusRedirects = (await q(`select "redirectUris" from "oauthClient" where "clientId"=$1`, [nexus.id]))[0].redirectUris
    await qa(`update "oauthClient" set "redirectUris"=$2 where "clientId"=$1`, [nexus.id, JSON.stringify(["https://localhost:8443/cb"])])
    try {
      const r = await req(A_HOST, `/api/auth/oauth2/authorize?${authorizeQs({ ...nexus, redirect: "https://localhost:8443/cb" }, pkce().challenge)}`, { jar, headers: { accept: "application/json" } })
      expect(r.status).toBe(400)
    } finally { await qa(`update "oauthClient" set "redirectUris"=$2 where "clientId"=$1`, [nexus.id, JSON.stringify(nexusRedirects)]) }
  })

  test("C4: session end, terminal client disable, consent storage and refresh-family replay use existing revocation only", async () => {
    const made = (await createAgent("nexus", "Revocation Agent", ["http://127.0.0.1/cb"]))!
    const c = agentClient(made.client_id, "http://127.0.0.1:50123/cb")

    // One user, one agent: ending the browser session ends the refresh token even though stored consent exists.
    const consentJar = await signIn(A_HOST, "staff@agrinas.test")
    const prompted = await authorization(consentJar, c, { prompt: "consent" })
    expect(prompted.url!.pathname).toBe("/consent")
    const accepted = await req(A_HOST, "/api/auth/oauth2/consent", { method: "POST", jar: consentJar, headers: { ...json(0), origin: `http://${A_HOST}`, "x-noov-consent-user": ids["staff@agrinas.test"]! }, body: JSON.stringify({ accept: true, oauth_query: prompted.url!.search.slice(1) }) })
    expect(accepted.status).toBe(200)
    expect((await q(`select count(*)::int n from "oauthConsent" where "userId"=$1 and "clientId"=$2`, [ids["staff@agrinas.test"], made.client_id]))[0].n).toBeGreaterThan(0)
    const issued = await agentLogin(consentJar, c)
    await req(A_HOST, "/api/auth/sign-out", { method: "POST", jar: consentJar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: "{}" })
    const ended = await refresh(c, issued.refresh_token)
    expect([ended.status, ended.body.error]).toEqual([400, "invalid_grant"])

    // Refresh replay keeps the provider's duplicate-response grace: an immediate retry succeeds, while replay after
    // the provider's reuse window is refused there (agent clients use the same semantics as every other client).
    const replayJar = await signIn(A_HOST, "staff@agrinas.test")
    const first = await agentLogin(replayJar, c)
    const rotated = await refresh(c, first.refresh_token)
    expect([rotated.status, typeof rotated.body.refresh_token]).toEqual([200, "string"])
    const immediate = await refresh(c, first.refresh_token)
    expect([immediate.status, immediate.body.error]).toEqual([200, undefined])
    await qa(`update "oauthRefreshToken" set "rotatedAt"=now()-interval '11 seconds', "rotationReplayExpiresAt"=now()-interval '1 second' where token=$1`, [createHash("sha256").update(first.refresh_token).digest("base64url")])
    const outside = await refresh(c, first.refresh_token)
    expect([outside.status, outside.body.error]).toEqual([400, "invalid_grant"])
    // ...and that late replay revoked the family: the rotated token is dead too.
    expect((await refresh(c, rotated.body.refresh_token)).status).toBe(400)

    // Disable is terminal. A code issued before disable cannot be redeemed afterwards; refresh is dead; PATCH cannot re-enable.
    const disabledJar = await signIn(A_HOST, "staff@agrinas.test")
    const live = await agentLogin(disabledJar, c)
    const unredeemed = await authorization(disabledJar, c)
    expect(unredeemed.url!.searchParams.get("code")).toBeTruthy()
    expect((await call("nexus", `/agent-clients/${made.client_id}/disable`, "POST", {})).status).toBe(200)
    expect((await authorization(disabledJar, c)).status).toBe(400)
    expect((await tokenPublic(c, { grant_type: "authorization_code", code: unredeemed.url!.searchParams.get("code")!, redirect_uri: c.redirect, code_verifier: unredeemed.verifier, resource: AUD })).status).not.toBe(200)
    expect((await refresh(c, live.refresh_token)).status).not.toBe(200)
    expect((await call("nexus", `/agent-clients/${made.client_id}`, "PATCH", { disabled: false })).status).toBe(400)
    expect((await call("nexus", `/agent-clients/${made.client_id}`, "PATCH", { name: "Too late" })).status).toBe(409)
    expect((await q(`select op,operation from audit_event where tbl='oauthClient' and row_id=$1 and operation='oauth.client.agent.disabled' order by id desc limit 1`, [made.client_id]))).toEqual([{ op: "UPDATE", operation: "oauth.client.agent.disabled" }])
  })

  test("P2 tokens are ordinary v1 user tokens for both SDKs; /v1/decisions refuses agents; pathful MCP metadata is exact", async () => {
    const made = (await createAgent("mcpagent", "Pre-registered MCP Agent", ["http://[::1]/mcp/callback"]))!
    const c = agentClient(made.client_id, "http://[::1]:48765/mcp/callback", MCP_AUD)
    const jar = await signIn(A_HOST, "staff@agrinas.test")
    const issued = await agentLogin(jar, c)
    const jwks = await (await req(host, "/api/auth/jwks")).json()
    const payload = decodeJwt(issued.access_token)
    expect([payload.azp, payload.client_id, payload.act, payload.cnf]).toEqual([made.client_id, made.client_id, undefined, undefined])
    expect(Array.isArray(payload.aud) ? payload.aud : [payload.aud]).toContain(MCP_AUD)

    const { verifyAccessToken, NoovAuth } = await import("../clients/ts/src/index.ts")
    const claims = await verifyAccessToken(issued.access_token, { issuer: ISSUER, audience: MCP_AUD, jwks })
    expect([claims.azp, claims.client_id]).toEqual([made.client_id, made.client_id])
    const sdk = NoovAuth.fromEnv({ NOOV_AUTH_ISSUER: ISSUER, NOOV_AUTH_APP: "mcpagent", NOOV_AUTH_CLIENT_ID: mcp.id, NOOV_AUTH_CLIENT_SECRET: mcp.secret })
    const metadataURL = "https://mcp.o2.test/.well-known/oauth-protected-resource/api"
    expect(sdk.protectedResourceMetadataUrl(MCP_AUD)).toBe(metadataURL)
    expect(sdk.protectedResourceMetadata(MCP_AUD)).toEqual({ resource: MCP_AUD, authorization_servers: [ISSUER], bearer_methods_supported: ["header"] })
    const challenge = sdk.unauthorized(MCP_AUD)
    expect([challenge.status, challenge.headers.get("www-authenticate"), challenge.headers.get("content-type")]).toEqual([401, `Bearer error="invalid_token", resource_metadata="${metadataURL}"`, "application/problem+json"])

    const fixture = `${PROOF_TMP}/noov-agent-live-${PORT}.json`
    await Bun.write(fixture, JSON.stringify({ Issuer: ISSUER, Audience: MCP_AUD, Token: issued.access_token, ClientID: made.client_id, JWKS: jwks }))
    await (await import("node:fs/promises")).chmod(fixture, 0o600)
    try {
      const g = Bun.spawn(["go", "test", "-count=1", "-v", "-run", "^TestAgentTokenLive$", "."], { cwd: "clients/go", env: { ...process.env, NOOV_AGENT_LIVE: fixture }, stdout: "pipe", stderr: "pipe" })
      const [out, error, rc] = await Promise.all([new Response(g.stdout).text(), new Response(g.stderr).text(), g.exited])
      console.log(out)
      if (rc !== 0) throw new Error(`Go agent SDK failed (${rc}): ${error}`)
    } finally { await (await import("node:fs/promises")).unlink(fixture) }

    const machine = (await token(mcp, { grant_type: "client_credentials", scope: "decisions", resource: `${ORIGIN}/v1/decisions` })).body.access_token
    const decision = await req(host, "/v1/decisions", { method: "POST", headers: { ...json(0), authorization: `Bearer ${machine}` }, body: JSON.stringify({ token: issued.access_token, org: await ORG("agrinas"), permission: "mcpagent:box:read" }) })
    expect([decision.status, (await decision.json()).allow]).toEqual([200, false])
    // The first-party app-client flow is unchanged by the public-client loopback rules.
    expect((await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)).access_token).toBeTruthy()
  })
})

describe("F9 registry refresh: staged periodic pull, apply confirmations and trust boundary", () => {
  const host = () => new URL(ORIGIN).host
  const ceilingOf = async (org: string) => {
    const rows = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [org])
    const map: Record<string, string[]> = {}
    for (const r of rows) (map[r.resource] ??= []).push(r.action)
    return JSON.stringify(map)
  }
  const makeAdmin = async (label: string) => {
    const suffix = randomBytes(5).toString("hex")
    const email = `f9-${label}-${suffix}@noovoleum.test`
    await cli("user", email, `F9 ${label}`)
    await cli("member", "noovoleum", email, "member")
    await qa(`update member m set role='platform_admin' from "user" u where u.id=m."userId" and u.email=$1 and m."organizationId"=(select org_id from noov_platform)`, [email])
    return signIn(host(), email)
  }
  const engine = (jar: Jar, app: string, path = "", method = "GET", body?: unknown, extra: Record<string, string> = {}) =>
    // No trailing slash for the list ("" app): #66 refuses any empty path segment, as the console never sends one.
    req(host(), `/v1/engine/apps${app ? `/${app}` : ""}${path}`, { jar, method, headers: { ...json(0), origin: ORIGIN, ...extra }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  const detail = async (jar: Jar, app: string) => {
    const r = await engine(jar, app)
    expect(r.status).toBe(200)
    return r.json()
  }
  const catalog = async (jar: Jar, app: string) => ((await (await req(host(), "/v1/apps", { jar })).json()) as { app: string; permissions: string[] }[]).find((x) => x.app === app)?.permissions ?? []
  const manifest = (v: number, actions: string[], description = "Operate the box") => ({ manifest_version: v, display_name: "Registry fixture", permissions: { box: { actions, description } } })
  const hashOf = (body: unknown) => createHash("sha256").update(JSON.stringify(body)).digest("hex")
  const waitFor = async (what: string, probe: () => Promise<boolean>, ms = 7000) => {
    for (let n = 0; n * 50 < ms; n++) {
      if (await probe()) return
      await Bun.sleep(50)
    }
    throw new Error(`timed out waiting for ${what}`)
  }
  const hits = async () => {
    try { return (await Bun.file(`${REG_DIR}/hits`).text()).split("\n").filter(Boolean).length } catch { return 0 }
  }

  test("pull stages a diff, apply needs removal confirmation, errors and staleness are visible, unsafe sources refuse", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("stage")
    const app = `f9reg${randomBytes(4).toString("hex")}`
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      const created = JSON.parse(await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE))
      expect(created.client_id).toBeTruthy()
      for (const bad of ["http://registry.test/.well-known/permissions.json", `${REG_SOURCE}?q=1`, `${REG_SOURCE}#frag`, REG_SOURCE.replace("permissions.json", "other.json"), "https://169.254.169.254/.well-known/permissions.json", "https://unpinned.test/.well-known/permissions.json"]) {
        const refused = await engine(jar, app, "", "PATCH", { registry_url: bad })
        expect([refused.status, (await refused.json()).code]).toEqual([400, "unsafe_registry"])
      }

      const first = manifest(1, ["read", "write"])
      await registryMode("ok", first)
      expect((await detail(jar, app)).registry_diff ?? null).toBe(null)
      let r = await engine(jar, app, "/pull", "POST", {})
      expect(r.status).toBe(200)
      let d = await detail(jar, app)
      expect(d.registry_hash).toBe(hashOf(first))
      expect(d.registry_error).toBe(null)
      expect(d.registry_stale).toBe(false)
      expect(d.registry_diff).toMatchObject({ current_version: null, candidate_version: 1, added: [`${app}:box:read`, `${app}:box:write`], changed: [], removed: [] })
      expect(await catalog(jar, app)).toEqual([]) // staging never applies by itself

      r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag })
      expect(r.status).toBe(200)
      expect((await r.json()).etag).toEqual(expect.any(String))
      d = await detail(jar, app)
      expect(d.registry_diff).toBe(null)
      expect(await catalog(jar, app)).toEqual([`${app}:box:read`, `${app}:box:write`])

      const second = { ...manifest(2, ["read", "export"], "Read boxes differently") }
      await registryMode("ok", second)
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      d = await detail(jar, app)
      expect(d.registry_diff).toMatchObject({ current_version: 1, candidate_version: 2, added: [`${app}:box:export`], changed: [`${app}:box:read`], removed: [`${app}:box:write`] })
      expect(await catalog(jar, app)).toEqual([`${app}:box:read`, `${app}:box:write`])
      for (const body of [{ candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag }, { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag, confirm_removals: [] }]) {
        r = await engine(jar, app, "/pull/apply", "POST", body)
        expect([r.status, (await r.json()).code]).toEqual([409, "removal_unconfirmed"])
        expect(await catalog(jar, app)).toEqual([`${app}:box:read`, `${app}:box:write`])
        expect((await detail(jar, app)).registry_diff).toMatchObject({ removed: [`${app}:box:write`] })
      }
      r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag, confirm_removals: [`${app}:box:write`] })
      expect(r.status).toBe(200)
      expect((await catalog(jar, app)).sort()).toEqual([`${app}:box:export`, `${app}:box:read`])

      const third = manifest(3, ["read", "write", "export"])
      await registryMode("ok", third)
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      d = await detail(jar, app)
      expect(d.registry_diff.added).toContain(`${app}:box:write`)
      expect(d.registry_diff.restores).toEqual([`${app}:box:write`])
      r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag })
      expect([r.status, (await r.json()).code]).toEqual([409, "restore_unconfirmed"])
      r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag, confirm_restores: [`${app}:box:write`] })
      expect(r.status).toBe(200)

      // Pulling the bytes already applied records freshness but does not re-stage an empty review; the manual pull itself is audited.
      const manualAudits = async () => (await q<{ n: number }>(`select count(*)::int n from acl_audit where what='registry.pull' and detail->>'app'=$1`, [app]))[0]!.n
      const beforeManualPull = await manualAudits()
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      expect(await manualAudits()).toBe(beforeManualPull + 1)
      expect((await detail(jar, app)).registry_diff).toBe(null)

      const successfulHash = (await detail(jar, app)).registry_hash
      await registryMode("redirect", third)
      r = await engine(jar, app, "/pull", "POST", {})
      expect([r.status, (await r.json()).code]).toEqual([400, "registry_response"])
      d = await detail(jar, app)
      expect([d.registry_error, d.registry_hash]).toEqual(["registry_response", successfulHash])
      expect((await catalog(jar, app)).sort()).toEqual([`${app}:box:export`, `${app}:box:read`, `${app}:box:write`])
      await qa(`update acl_registry set fetched_at = clock_timestamp() - interval '3 hours' where app=$1`, [app])
      d = await detail(jar, app)
      expect(d.registry_stale).toBe(true)
      const list = await (await engine(jar, "")).json() as { items: { app: string; registry_stale: boolean; registry_error: string | null }[] }
      expect(list.items.find((x) => x.app === app)).toMatchObject({ registry_stale: true, registry_error: "registry_response" })
    } finally {
      await qa(`update acl_app set registry_url=null where app=$1`, [app])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 30000)

  test("staged detail reads do not consume extra pool connections", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("pool")
    const app = `f9pool${randomBytes(4).toString("hex")}`
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE)
      await registryMode("ok", manifest(40, ["read"]))
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      const started = Date.now()
      const [reads, me] = await Promise.all([
        Promise.all([...Array(4)].map(() => detail(jar, app))),
        req(host(), "/v1/me", { jar }),
      ])
      expect(reads.every((d) => d.registry_diff?.candidate_version === 40)).toBe(true)
      expect(me.status).toBe(200)
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      await qa(`update acl_app set registry_url=null where app=$1`, [app])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 15000)

  test("review binding, write conflicts, pull lock, control characters, redaction and reader-only access", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("bind")
    const app = `f9bind${randomBytes(4).toString("hex")}`
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      const created = JSON.parse(await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE))
      const firstBody = manifest(50, ["read"])
      await registryMode("ok", firstBody)
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      const first = await detail(jar, app)
      const secondBody = manifest(51, ["read", "export"], "Changed box access")
      await registryMode("ok", secondBody)
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      const second = await detail(jar, app)
      let r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: first.registry_hash, base_etag: first.registry_diff.base_etag })
      expect([r.status, (await r.json()).code]).toEqual([409, "staged_candidate_stale"])
      r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: second.registry_hash, base_etag: "bogus-reviewed-base" })
      expect([r.status, (await r.json()).code]).toEqual([409, "staged_candidate_stale"])

      // An independently held advisory lease refuses the pull; after the holder disconnects, the same pull succeeds.
      const holder = new pg.Client({ connectionString: DB })
      await holder.connect()
      try {
        await holder.query(`select pg_advisory_lock(hashtext($1))`, [`registry-pull:${app}`])
        r = await engine(jar, app, "/pull", "POST", {})
        expect([r.status, (await r.json()).code]).toEqual([409, "registry_pull_in_progress"])
      } finally { await holder.end() }
      r = await engine(jar, app, "/pull", "POST", {})
      expect(r.status).toBe(200)

      // A direct higher-version write invalidates the previously reviewed staged candidate without changing it silently.
      const t = await token({ id: created.client_id, secret: created.client_secret }, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
      expect(t.status).toBe(200)
      const directBody = { manifest_version: 53, display_name: "Direct fixture", permissions: { box: { actions: ["read", "sync"], description: "Direct write" } } }
      const headers = { ...json(0), authorization: `Bearer ${t.body.access_token}` }
      const put = await req(host(), `/v1/apps/${app}`, { method: "PUT", headers: { ...headers, "if-none-match": "*" }, body: JSON.stringify(directBody) })
      expect(put.status).toBe(200)
      r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: second.registry_hash, base_etag: second.registry_diff.base_etag })
      expect(r.status).toBe(409)
      expect((await catalog(jar, app)).sort()).toEqual([`${app}:box:read`, `${app}:box:sync`])

      // Control characters are input-validation failures before the database write, not database errors.
      await registryMode("ok", { manifest_version: 54, display_name: "Bad\u0000name", permissions: { box: { actions: ["read"], description: "bad\u0001description" } } })
      r = await engine(jar, app, "/pull", "POST", {})
      expect([r.status, (await r.json()).code]).toEqual([400, "registry_json"])
      expect((await detail(jar, app)).registry_error).toBe("registry_json")
      // The projection never carries the raw candidate or its body fields, only the computed diff.
      const rawKeys = ["candidate", "registry_candidate", "manifest_version", "permissions"]
      const shown = await detail(jar, app)
      for (const k of rawKeys) expect(Object.keys(shown)).not.toContain(k)
      const list = await engine(jar, "")
      expect(list.status).toBe(200)
      const listed = ((await list.json()) as { items: Record<string, unknown>[] }).items.find((x) => x.app === app)!
      for (const k of rawKeys) expect(Object.keys(listed)).not.toContain(k)

      // A platform auditor can review registry state but cannot fetch or apply it.
      const suffix = randomBytes(5).toString("hex")
      const email = `f9-reader-${suffix}@noovoleum.test`
      await cli("user", email, "F9 reader")
      await cli("member", "noovoleum", email, "member")
      await qa(`update member m set role='platform_auditor' from "user" u where u.id=m."userId" and u.email=$1 and m."organizationId"=$2`, [email, platform])
      const reader = await signIn(host(), email)
      expect((await engine(reader, app)).status).toBe(200)
      expect((await engine(reader, app, "/pull", "POST", {})).status).toBe(403)
      expect((await engine(reader, app, "/pull/apply", "POST", { candidate_hash: second.registry_hash, base_etag: null })).status).toBe(403)
    } finally {
      await qa(`update acl_app set registry_url=null where app=$1`, [app])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 30000)

  test("periodic refresh is jittered single-flight, stages without applying, and a failure keeps the last candidate and catalog", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("periodic")
    const app = `f9per${randomBytes(4).toString("hex")}`
    const port = await freePort()
    const first = manifest(10, ["read"])
    const second = manifest(11, ["read", "export"])
    const refresh = spawnServer([NODE, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port), REGISTRY_REFRESH: "on", REGISTRY_REFRESH_INTERVAL_MS: "120" })
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      await waitHealthy(`http://127.0.0.1:${port}`, "registry refresh server", refresh)
      await registryMode("ok", first)
      await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE)
      const auditCount = async () => (await q<{ n: number }>(`select count(*)::int n from acl_audit where what in ('registry.pull','registry.pull_error') and detail->>'app'=$1`, [app]))[0]!.n
      await waitFor("periodic staged candidate", async () => (await q(`select hash from acl_registry where app=$1 and candidate is not null`, [app]))[0]?.hash === hashOf(first))
      expect(await auditCount()).toBe(1)
      expect(await catalog(jar, app)).toEqual([])
      let row = (await q(`select hash, error, fetched_at is not null fetched, candidate is not null staged from acl_registry where app=$1`, [app]))[0]
      expect(row).toMatchObject({ hash: hashOf(first), error: null, fetched: true, staged: true })

      const beforeSlow = await hits()
      await registryMode("slow", second)
      await waitFor("the first slow periodic fetch", async () => await hits() > beforeSlow)
      await Bun.sleep(300)
      expect(await hits()).toBe(beforeSlow + 1) // interval ticks queue behind the in-flight fetch instead of overlapping it
      await waitFor("slow periodic candidate", async () => (await q(`select hash from acl_registry where app=$1`, [app]))[0]?.hash === hashOf(second))
      expect(await auditCount()).toBe(2)
      await Bun.sleep(300)
      expect(await auditCount()).toBe(2) // unchanged periodic bytes only refresh fetched_at; they do not append audit noise
      row = (await q(`select hash, error, candidate is not null staged from acl_registry where app=$1`, [app]))[0]
      expect(row).toMatchObject({ hash: hashOf(second), error: null, staged: true })
      expect(await catalog(jar, app)).toEqual([])

      await registryMode("redirect", second)
      await waitFor("periodic error status", async () => (await q(`select error from acl_registry where app=$1`, [app]))[0]?.error === "registry_response")
      // Baseline after the error is visible: a slow successful fetch can no longer commit in between.
      const fetchedBeforeError = (await q<{ fetched_at: string }>(`select fetched_at from acl_registry where app=$1`, [app]))[0]!.fetched_at
      expect(await auditCount()).toBe(3)
      await Bun.sleep(300)
      expect(await auditCount()).toBe(3) // a repeated unchanged error state is not re-audited
      row = (await q(`select hash, error, fetched_at, candidate is not null staged from acl_registry where app=$1`, [app]))[0]
      expect(row).toMatchObject({ hash: hashOf(second), error: "registry_response", fetched_at: fetchedBeforeError, staged: true })
      expect(await catalog(jar, app)).toEqual([])

      // Recovery from an error is audited once, then unchanged ticks are quiet again.
      await registryMode("ok", second)
      await waitFor("periodic recovery", async () => (await q(`select error from acl_registry where app=$1`, [app]))[0]?.error === null)
      expect(await auditCount()).toBe(4)
      await Bun.sleep(300)
      expect(await auditCount()).toBe(4)
    } finally {
      await stopServer(refresh)
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 30000)

  test("r2 invalid registry documents are recorded as errors and never staged", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("invalid")
    const app = `f9inv${randomBytes(4).toString("hex")}`
    const state = async () => (await q<{ hash: string; candidate: unknown; error: string | null }>(`select hash, candidate, error from acl_registry where app=$1`, [app]))[0]!
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE)
      const good = manifest(1, ["read"])
      await registryMode("ok", good)
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      const before = await state()
      expect([before.hash, before.error]).toEqual([hashOf(good), null])
      // No applied manifest yet: an invalid document must not replace the staged candidate.
      for (const invalid of [{ ...good, manifest_version: "2" }, { ...good, unexpected: 1 }, {}, { ...good, display_name: "Bad\u0007name" }, { ...good, display_name: "Lone \ud800 surrogate" },
        // r3 CR: each resource component is legal, but `${app}:${resource}:read` exceeds the 128-byte catalog limit apply enforces.
        { ...good, permissions: { [Array.from({ length: 4 }, (_, i) => `${"abcd"[i]}${"x".repeat(31)}`).join(".")]: { actions: ["read"] } } }]) {
        await registryMode("ok", invalid)
        const r = await engine(jar, app, "/pull", "POST", {})
        expect([r.status, (await r.json()).code]).toEqual([400, "registry_json"])
        expect(await state()).toEqual({ ...before, error: "registry_json" })
        const d = await detail(jar, app)
        expect([d.registry_error, d.registry_hash, d.registry_diff?.candidate_version]).toEqual(["registry_json", hashOf(good), 1])
        const list = await engine(jar, "")
        expect(list.status).toBe(200)
        expect(((await list.json()).items as { app: string; registry_error: string | null }[]).find((x) => x.app === app)?.registry_error).toBe("registry_json")
      }
      // With an applied manifest the error is recorded too, and the catalog stays as applied.
      await registryMode("ok", good)
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      const d = await detail(jar, app)
      expect((await engine(jar, app, "/pull/apply", "POST", { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag })).status).toBe(200)
      await registryMode("ok", { ...manifest(2, ["read", "write"]), manifest_version: "2" })
      const r = await engine(jar, app, "/pull", "POST", {})
      expect([r.status, (await r.json()).code]).toEqual([400, "registry_json"])
      expect((await state()).error).toBe("registry_json")
      expect((await detail(jar, app)).registry_error).toBe("registry_json")
      expect(await catalog(jar, app)).toEqual([`${app}:box:read`])
    } finally {
      await qa(`update acl_app set registry_url=null where app=$1`, [app])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 30000)

  test("r2 stored manifests the older validator accepted stay readable, re-registrable and refreshable", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("legacy")
    const app = `f9leg${randomBytes(4).toString("hex")}`
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      const created = JSON.parse(await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE))
      const t = await token({ id: created.client_id, secret: created.client_secret }, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
      expect(t.status).toBe(200)
      const headers = { ...json(0), authorization: `Bearer ${t.body.access_token}` }
      const put = (body: unknown, extra: Record<string, string>) => req(host(), `/v1/apps/${app}`, { method: "PUT", headers: { ...headers, ...extra }, body: JSON.stringify(body) })
      expect((await put(manifest(5, ["read"]), { "if-none-match": "*" })).status).toBe(200)
      // What main's validator stored: a multi-line description.
      await qa(`update acl_app set manifest = jsonb_set(manifest, '{permissions,box,description}', to_jsonb($2::text)) where app=$1`, [app, "Line one\nLine two"])
      const got = await req(host(), `/v1/apps/${app}`, { headers })
      expect(got.status).toBe(200)
      const etag = got.headers.get("etag")!
      expect((await got.json()).permissions.box.description).toBe("Line one\nLine two")
      expect((await detail(jar, app)).manifest_permissions.box.description).toBe("Line one\nLine two")
      expect((await engine(jar, app, "/custom-permissions", "PUT", { permissions: { reports: { actions: ["read"] } } })).status).toBe(200)
      await registryMode("ok", manifest(6, ["read"]))
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      expect((await detail(jar, app)).registry_diff).toMatchObject({ current_version: 5, candidate_version: 6, changed: [`${app}:box:read`] })
      let r = await put(manifest(7, ["read"]), { "if-match": etag })
      expect(r.status).toBe(200)
      // New input is still refused at the boundary: control characters and lone surrogates.
      const next = r.headers.get("etag")!
      for (const display_name of ["Bad\u0001name", "Lone \ud800 surrogate"]) {
        r = await put({ ...manifest(8, ["read"]), display_name }, { "if-match": next })
        expect([r.status, (await r.json()).code]).toEqual([400, "invalid_request"])
      }
      for (const description of ["tab\there", "Lone \udfff surrogate"]) {
        r = await engine(jar, app, "/custom-permissions", "PUT", { permissions: { reports: { actions: ["read"], description } } })
        expect([r.status, (await r.json()).code]).toEqual([400, "invalid_request"])
      }
    } finally {
      await qa(`update acl_app set registry_url=null where app=$1`, [app])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 30000)

  test("r2 stale staging base, changed descriptions, raw-candidate absence and pull lock release", async () => {
    const platform = await ORG("noovoleum"), savedCeiling = await ceilingOf(platform)
    const jar = await makeAdmin("stale")
    const app = `f9stale${randomBytes(4).toString("hex")}`
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))
      const created = JSON.parse(await cli("app", "create", app, "--audience", `https://${app}.test`, "--registry-url", REG_SOURCE))
      await registryMode("ok", manifest(60, ["read", "write"]))
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      let d = await detail(jar, app)
      expect((await engine(jar, app, "/pull/apply", "POST", { candidate_hash: d.registry_hash, base_etag: d.registry_diff.base_etag })).status).toBe(200)
      await registryMode("ok", { ...manifest(61, ["read", "write"], "Read and write boxes"), display_name: "Registry fixture two" })
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      // The stage path released its advisory lock: a fresh session takes it, and the next pull is not refused.
      const probe = new pg.Client({ connectionString: DB })
      await probe.connect()
      try {
        expect((await probe.query(`select pg_try_advisory_lock(hashtext($1)) locked`, [`registry-pull:${app}`])).rows[0].locked).toBe(true)
      } finally { await probe.end() }
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      d = await detail(jar, app)
      expect(d.registry_diff).toMatchObject({ stale: false, display_name_changed: true, candidate_display_name: "Registry fixture two",
        changed: [`${app}:box:read`, `${app}:box:write`],
        changed_descriptions: [{ permission: `${app}:box:read`, current: "Operate the box", candidate: "Read and write boxes" },
          { permission: `${app}:box:write`, current: "Operate the box", candidate: "Read and write boxes" }] })
      const rawKeys = ["candidate", "registry_candidate", "manifest_version", "permissions"]
      for (const k of rawKeys) expect(Object.keys(d)).not.toContain(k)

      // A direct write moves the live base: the review says stale instead of offering an Apply that is always refused.
      const t = await token({ id: created.client_id, secret: created.client_secret }, { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` })
      const headers = { ...json(0), authorization: `Bearer ${t.body.access_token}` }
      const current = await req(host(), `/v1/apps/${app}`, { headers })
      const put = await req(host(), `/v1/apps/${app}`, { method: "PUT", headers: { ...headers, "if-match": current.headers.get("etag")! }, body: JSON.stringify({ ...manifest(62, ["read", "sync"]), confirm_removals: [`${app}:box:write`] }) })
      expect(put.status).toBe(200)
      const after = await detail(jar, app)
      expect(after.registry_diff).toMatchObject({ stale: true, current_version: 62, candidate_version: 61 })
      expect(after.registry_diff.base_etag).not.toBe(d.registry_diff.base_etag)
      const list = await (await engine(jar, "")).json() as { items: { app: string; registry_diff: { stale: boolean } | null }[] }
      expect(list.items.find((x) => x.app === app)?.registry_diff?.stale).toBe(true)
      // Even with the current base, the stored staging base refuses the apply.
      const r = await engine(jar, app, "/pull/apply", "POST", { candidate_hash: after.registry_hash, base_etag: after.registry_diff.base_etag, confirm_removals: [`${app}:box:sync`] })
      expect([r.status, (await r.json()).code]).toEqual([409, "staged_candidate_stale"])
      expect((await catalog(jar, app)).sort()).toEqual([`${app}:box:read`, `${app}:box:sync`])
      // Pulling again re-bases the same bytes on the live manifest.
      expect((await engine(jar, app, "/pull", "POST", {})).status).toBe(200)
      expect((await detail(jar, app)).registry_diff.stale).toBe(false)
      // r3 CR: a manifest permission an admin also holds as custom stays in the catalog after apply, so it is not "removed".
      expect((await engine(jar, app, "/custom-permissions", "PUT", { permissions: { box: { actions: ["sync"] } } })).status).toBe(200)
      expect((await detail(jar, app)).registry_diff.removed).toEqual([])
    } finally {
      await qa(`update acl_app set registry_url=null where app=$1`, [app])
      await cli("ceiling", "noovoleum", savedCeiling)
      await registryMode("ok", {})
    }
  }, 30000)

  test("r3 the due-apps query locks acl_app before acl_registry, so a tick cannot deadlock a concurrent migrate()", async () => {
    const { DUE_APPS_SQL } = await import("../server/registry.ts")
    let migration: pg.PoolClient | undefined, tick: pg.PoolClient | undefined
    try {
      migration = await db.connect()
      try { tick = await db.connect() } catch (e) { migration.release(); migration = undefined; throw e }
      // migrate() order: acl_app exclusive first (its ALTERs), acl_registry later (AUDIT_TRIGGERS).
      await migration.query("begin")
      await migration.query("set local lock_timeout = '5s'")
      await migration.query("lock table acl_app in access exclusive mode")
      const migrationPid = (await migration.query<{ pid: number }>("select pg_backend_pid() pid")).rows[0]!.pid
      const tickPid = (await tick.query<{ pid: number }>("select pg_backend_pid() pid")).rows[0]!.pid
      const due = tick.query(DUE_APPS_SQL, [100]).then((r) => r.rowCount).catch((e) => e as pg.DatabaseError)
      const deadline = performance.now() + 5_000
      for (;;) {
        if ((await q(`select 1 from pg_stat_activity where pid=$1 and $2=any(pg_blocking_pids(pid))`, [tickPid, migrationPid])).length) break
        if (performance.now() >= deadline) throw new Error("due-apps query did not queue behind the acl_app holder")
        await Bun.sleep(10)
      }
      // With the reverse FROM order the tick already holds acl_registry here and this lock deadlocks (40P01).
      const second = await migration.query("lock table acl_registry in access exclusive mode").then(() => null).catch((e) => e as pg.DatabaseError)
      expect(second?.code).toBeUndefined()
      await migration.query("commit")
      const rows = await due
      expect(typeof rows).toBe("number")
    } finally {
      for (const client of [migration, tick]) {
        if (!client) continue
        let discard = false
        try { await client.query("rollback") } catch { discard = true }
        client.release(discard)
      }
    }
  }, 30000)
})

describe("F1A add users", () => {
  let port = 0, base = ""
  const mail: { to: string; subject: string; text: string }[] = []
  const hex = randomBytes(4).toString("hex")
  let ses: ReturnType<typeof Bun.serve> | undefined, srv: ReturnType<typeof Bun.spawn> | undefined
  let operator = "", outsider = "", operatorId = "", outsiderId = "", pin = ""
  let operatorJar: Jar = {}, outsiderJar: Jar = {}, savedCeiling: { resource: string; action: string }[] = []
  const created: string[] = []
  const create = (body: unknown, who: Jar = operatorJar, from = ORIGIN) => req(A_HOST, "/v1/engine/users", {
    method: "POST", jar: who, headers: { ...json(0), origin: from }, body: JSON.stringify(body) })
  const sendStepUp = () => req(A_HOST, "/v1/step-up/email-code", { method: "POST", jar: operatorJar, headers: { origin: ORIGIN } })
  const proof = async () => {
    const r = await sendStepUp()
    expect(r.status).toBe(200)
    const code = /code is (\d{6})\./.exec(mail.findLast((m) => m.to === operator && m.subject === "Your Noovoleum confirmation code")?.text ?? "")?.[1]
    if (!code) throw new Error("no confirmation code mailed to the operator")
    return code
  }
  const sendSignInCode = (email: string) => req(A_HOST, "/api/auth/email-otp/send-verification-otp", {
    method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email, type: "sign-in" }) })
  const signInCode = async (email: string, after: number) => {
    for (let n = 0; n < 40 && !mail.slice(after).some((m) => m.to === email); n++) await Bun.sleep(50)
    const code = /code is (\d{6})\./.exec(mail.slice(after).find((m) => m.to === email)?.text ?? "")?.[1]
    if (!code) throw new Error(`no sign-in code mailed to ${email}`)
    return code
  }
  const outcome = async (r: Response) => [r.status, (await r.json()).code] as const
  beforeAll(async () => {
    port = await freePort(), base = `http://127.0.0.1:${port}`
    ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, subject: b.Content.Simple.Subject.Data, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    operator = `raisal+f1a-${hex}@noov.test`, outsider = `sari+f1a-${hex}@noov.test`
    operatorId = await cli("user", operator, "Raisal Wardana")
    outsiderId = await cli("user", outsider, "Sari Murni")
    pin = await ORG("noovoleum")
    savedCeiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [randomUUID(), pin, operatorId])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:user": ["read", "manage"] }))
    srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" })
    await waitHealthy(`${base}`, "F1A server", srv)
    operatorJar = await signIn(A_HOST, operator)
    outsiderJar = await signIn(A_HOST, outsider)
    reqBase = base
  }, 120_000)
  afterAll(async () => {
    reqBase = BASE
    await stopServer(srv); ses?.stop(true)
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(savedCeiling, (r) => r.resource)).map(([key, rows]) => [key, rows!.map((r) => r.action)]))))
    await qa(`delete from member where "organizationId"=$1 and "userId"=$2`, [pin, operatorId])
    await qa(`delete from "user" where email=any($1)`, [[...created, operator, outsider]])
  })
  beforeEach(async () => {
    mail.length = 0
    await q(`delete from verification where identifier=$1 or starts_with(identifier,$2) or starts_with(identifier,$3)`,
      [`noov:step-up-send:${operatorId}`, `noov:step-up-email:${operatorId}:`, `noov:step-up-attempt:${operatorId}`])
  })

  test("creates a passwordless user with manage plus step-up, audits it, and the user can sign in with an email code", async () => {
    const email = `devi+f1a-${hex}@noov.test`
    created.push(email)
    const r = await create({ email: `  Devi+F1A-${hex}@Noov.Test  `, name: "  Devi Lestari  ", method: "email", code: await proof() })
    const body = await r.json() as { id?: string; ok?: boolean }
    expect([r.status, body.ok, typeof body.id]).toEqual([201, true, "string"])
    const id = body.id!
    expect(await q(`select id,email,name,role,"emailVerified" from "user" where id=$1`, [id]))
      .toEqual([{ id, email, name: "Devi Lestari", role: null, emailVerified: false }])
    expect(await q(`select 1 from account where "userId"=$1`, [id])).toEqual([])
    expect(await q(`select 1 from member where "userId"=$1`, [id])).toEqual([])
    expect(await q(`select actor,what,detail from acl_audit where what='user.created' and detail->>'userId'=$1`, [id]))
      .toEqual([{ actor: `user:${operatorId}`, what: "user.created", detail: { userId: id } }]) // B1: no email in the audit row

    // The console's meta flag is what enables email-code sign-in; the new row needs no password or pre-verified flag.
    expect(await (await req(A_HOST, "/v1/meta")).json()).toMatchObject({ emailCode: true })
    const count = mail.length
    expect((await sendSignInCode(email)).status).toBe(200)
    const otp = await signInCode(email, count)
    const jar: Jar = {}
    const signed = await req(A_HOST, "/api/auth/sign-in/email-otp", { method: "POST", jar,
      headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email, otp }) })
    expect([signed.status, (await signed.json()).user?.email]).toEqual([200, email])
    expect((await (await req(A_HOST, "/api/auth/get-session", { jar })).json()).user?.email).toBe(email)
    expect(await q(`select "emailVerified" from "user" where id=$1`, [id])).toEqual([{ emailVerified: true }])
  }, 30_000)

  test("refuses missing capability, missing step-up, cross-origin writes, invalid input, and role/membership keys", async () => {
    const email = `sari+f1a-create-${hex}@noov.test`, valid = { email, name: "Sari Murni" }
    expect(await outcome(await create({ ...valid, method: "email", code: "123456" }, outsiderJar))).toEqual([403, "forbidden"])
    expect(await outcome(await create(valid))).toEqual([403, "step_up_required"])
    expect(await outcome(await create(valid, operatorJar, "https://evil.test"))).toEqual([403, "invalid_origin"])
    for (const body of [
      { ...valid, email: "not-an-email" },
      { ...valid, email: `${"x".repeat(64)}@${"d".repeat(63)}.${"d".repeat(63)}.${"d".repeat(57)}.test` }, // 255 chars: one over the sign-in form's 254
      { ...valid, name: "   " },
      { ...valid, name: "x".repeat(121) },
      { ...valid, role: "admin" },
      { ...valid, organizationId: pin },
    ]) expect((await create(body)).status).toBe(400)
    expect(await q(`select 1 from "user" where lower(email)=$1`, [email])).toEqual([])
    // M1: a trailing slash is not the create route: refused before any session lookup, so no renewal cookie either.
    const slash = await req(A_HOST, "/v1/engine/users/", { method: "POST", jar: { ...operatorJar }, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(valid) })
    expect([slash.status, slash.headers.getSetCookie().length]).toEqual([404, 0])
  })

  test("R-pr84: the machine routes refuse an empty path segment before any token check, as #66 did", async () => {
    for (const [method, path] of [["POST", "/v1/engine/authorization/"], ["POST", "/v1/engine/authorization//"], ["POST", "/v1/engine/%61uthorization/"],
      ["GET", "/v1/engine/changes/"], ["GET", "/v1/engine/changes/?wait=1"]] as const)
      expect([path, (await req(A_HOST, path, { method })).status]).toEqual([path, 404])
    // The canonical paths still reach the machine-token check.
    expect((await req(A_HOST, "/v1/engine/changes")).status).toBe(401)
  })

  test("R-pr66: no email row in the audit for an audit-only reader; 254 chars accepted; no sender means no create", async () => {
    const local = "a".repeat(64), email254 = `${local}@${"d".repeat(63)}.${"d".repeat(63)}.${"d".repeat(56)}.test`
    expect(email254.length).toBe(254)
    created.push(email254)
    operatorJar = await signIn(A_HOST, operator)
    const ok = await create({ email: email254, name: "Budi Long", method: "email", code: await proof() })
    expect(ok.status).toBe(201)
    const { id } = await ok.json() as { id: string }
    const audit = await q(`select detail from acl_audit where what='user.created' and detail->>'userId'=$1`, [id])
    expect(JSON.stringify(audit)).not.toContain("@")
    // The main proof server runs with no mail sender: the same operator is refused before any step-up proof is asked for.
    reqBase = BASE
    try {
      expect((await (await req(A_HOST, "/v1/meta")).json() as { emailCode: boolean }).emailCode).toBe(false)
      const jar = await signIn(A_HOST, operator)
      const mailless = `sari+f1a-nomail-${hex}@noov.test`
      const r = await req(A_HOST, "/v1/engine/users", { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ email: mailless, name: "Sari" }) })
      expect(await outcome(r)).toEqual([409, "email_sign_in_unavailable"])
      const out = await req(A_HOST, "/v1/engine/users", { method: "POST", jar: await signIn(A_HOST, outsider), headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ email: mailless, name: "Sari" }) })
      expect(await outcome(out)).toEqual([403, "forbidden"])
      expect(await q(`select 1 from "user" where email=$1`, [mailless])).toEqual([])
    } finally { reqBase = base }
  }, 30_000)

  test("a duplicate email is refused case-insensitively with email_taken and writes no second user or audit row", async () => {
    const email = `budi+f1a-${hex}@noov.test`
    created.push(email)
    operatorJar = await signIn(A_HOST, operator) // one mailed code per live session every 30 seconds
    const first = await create({ email, name: "Budi Santoso", method: "email", code: await proof() })
    expect(first.status).toBe(201)
    const before = await q(`select count(*)::int n from acl_audit where what='user.created'`)
    operatorJar = await signIn(A_HOST, operator)
    const duplicate = await create({ email: email.toUpperCase(), name: "Budi Santoso", method: "email", code: await proof() })
    expect(await outcome(duplicate)).toEqual([409, "email_taken"])
    expect(await q(`select count(*)::int n from "user" where lower(email)=$1`, [email])).toEqual([{ n: 1 }])
    expect(await q(`select count(*)::int n from acl_audit where what='user.created'`)).toEqual(before)
  })
})

describe("F1B org members", () => {
  test("tenant owners and admins add and remove members only in their own org; reserved roles, the last owner, unknown users and foreign origins are refused", async () => {
    const suffix = randomBytes(5).toString("hex")
    const host = new URL(ORIGIN).host
    const raisal = `raisal-${suffix}@noovoleum.test`, devi = `devi-${suffix}@nusantara.test`
    const budi = `budi-${suffix}@bangchak.test`, sari = `sari-${suffix}@nusantara.test`
    const putri = `putri-${suffix}@nusantara.test`, wulan = `wulan-${suffix}@nusantara.test`
    for (const [email, name] of [[raisal, "Raisal Wardana"], [devi, "Devi Lestari"], [budi, "Budi Santoso"], [sari, "Sari Wulandari"], [putri, "Putri Ayu"], [wulan, "Wulan Pertiwi"]] as const) await cli("user", email, name)
    const nusantaraSlug = `nusantara-${suffix}`, bangchakSlug = `bangchak-${suffix}`
    await cli("org", nusantaraSlug, "Nusantara", raisal)
    await cli("org", bangchakSlug, "Bangchak", budi)
    const own = await ORG(nusantaraSlug), other = await ORG(bangchakSlug)
    const owner = await signIn(host, raisal), outsider = await signIn(host, budi)
    const userId = async (email: string) => (await q<{ id: string }>(`select id from "user" where email=$1`, [email]))[0]!.id
    const memberId = async (org: string, user: string) => (await q<{ id: string }>(`select id from member where "organizationId"=$1 and "userId"=$2`, [org, user]))[0]?.id
    const [raisalId, deviId, budiId, sariId, putriId, wulanId] = await Promise.all([userId(raisal), userId(devi), userId(budi), userId(sari), userId(putri), userId(wulan)])
    const post = (jar: Jar, org: string, body: Record<string, unknown>, origin = ORIGIN) => req(host, `/v1/engine/orgs/${org}/members`, {
      jar, method: "POST", headers: { ...json(0), origin }, body: JSON.stringify(body),
    })
    const del = (jar: Jar, org: string, member: string, origin = ORIGIN) => req(host, `/v1/engine/orgs/${org}/members/${member}`, {
      jar, method: "DELETE", headers: { origin },
    })
    const outcome = async (r: Response) => [r.status, (await r.json()).code]

    expect(await outcome(await post(owner, other, { email: devi, role: "member" }))).toEqual([403, "forbidden"])
    expect(await outcome(await post(owner, own, { email: devi, role: "member" }, "https://evil.test"))).toEqual([403, "invalid_origin"])
    const missingEmail = `missing-${suffix}@nusantara.test`
    const missing = await post(owner, own, { email: missingEmail, role: "member" })
    const missingText = await missing.text()
    expect([missing.status, JSON.parse(missingText).code, missingText.includes(missingEmail)]).toEqual([404, "user_not_found", false])
    expect(await outcome(await post(owner, own, { email: devi, role: "platform_admin" }))).toEqual([400, "invalid_role"])
    expect(await outcome(await post(owner, own, { email: devi, role: "owner" }))).toEqual([400, "invalid_role"])
    const pin = await ORG("noovoleum")
    expect(await outcome(await post(owner, pin, { email: devi, role: "member" }))).toEqual([403, "forbidden"])

    const added = await post(owner, own, { email: devi, role: "admin" })
    expect(added.status).toBe(201)
    expect(await outcome(await post(owner, own, { email: devi, role: "member" }))).toEqual([409, "member_exists"])
    const deviMember = (await memberId(own, deviId))!
    expect(deviMember).toEqual(expect.any(String))
    expect(await outcome(await del(outsider, own, deviMember))).toEqual([403, "forbidden"])
    const otherOwnerMember = (await memberId(other, budiId))!
    expect(await outcome(await del(owner, other, otherOwnerMember))).toEqual([403, "forbidden"])

    const admin = await signIn(host, devi)
    expect((await post(admin, own, { email: budi, role: "member" })).status).toBe(201)
    const budiMember = (await memberId(own, budiId))!
    expect(await outcome(await del(admin, own, budiMember, "https://evil.test"))).toEqual([403, "invalid_origin"])
    expect((await del(admin, own, budiMember)).status).toBe(200)
    expect(await memberId(own, budiId)).toBeUndefined()

    const rows = await q<{ actor: string; what: string; detail: Record<string, unknown> }>(
      `select actor,what,detail from acl_audit where detail->>'orgId'=$1 and detail->>'userId'=$2 order by at`, [own, budiId])
    expect(rows).toEqual([
      { actor: `user:${deviId}`, what: "member.add", detail: { orgId: own, userId: budiId, role: "member" } },
      { actor: `user:${deviId}`, what: "member.remove", detail: { orgId: own, userId: budiId, role: "member" } },
    ])
    expect(JSON.stringify(rows)).not.toContain(budi)

    const operatorJar = await signIn(host, "owner@noov.test")
    const platformMember = (await q<{id: string; role: string}>(`select m.id,m.role from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 and u.email='owner@noov.test'`, [pin]))[0]!
    const ceilingRows = await q<{resource: string; action: string}>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    await qaRepair(`update member set role='platform_owner' where id=$1`, [platformMember.id])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org": ["manage"] }))
    try {
      expect((await post(operatorJar, own, { email: putri, role: "member" })).status).toBe(201)
      expect(await memberId(own, putriId)).toEqual(expect.any(String))
    } finally {
      await qaRepair(`update member set role=$1 where id=$2`, [platformMember.role, platformMember.id])
      await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceilingRows, (r) => r.resource)).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]))))
    }

    await cli("member", nusantaraSlug, wulan, "owner")
    const secondOwner = (await memberId(own, wulanId))!
    expect((await del(owner, own, secondOwner)).status).toBe(200)
    expect(await memberId(own, wulanId)).toBeUndefined()

    const staffMembership = `f1b-platform-${suffix}`
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_admin',now())`, [staffMembership, own, sariId])
    try {
      expect(await outcome(await del(owner, own, staffMembership))).toEqual([403, "protected_member"])
    } finally {
      await qa(`delete from member where id=$1`, [staffMembership])
    }

    const ownerMember = (await memberId(own, raisalId))!
    expect(await outcome(await del(owner, own, ownerMember))).toEqual([409, "last_owner"])
    expect(await memberId(own, raisalId)).toBe(ownerMember)
  })

  test("the database owner invariant covers native member writers and concurrent removals", async () => {
    const suffix = randomBytes(5).toString("hex")
    const host = new URL(ORIGIN).host
    const raisal = `native-raisal-${suffix}@noovoleum.test`, devi = `native-devi-${suffix}@nusantara.test`
    for (const [email, name] of [[raisal, "Raisal Wardana"], [devi, "Devi Lestari"]] as const) await cli("user", email, name)
    const soloSlug = `solo-${suffix}`, dualSlug = `dual-${suffix}`
    await cli("org", soloSlug, "Solo Nusantara", raisal)
    await cli("org", dualSlug, "Dual Nusantara", raisal)
    await cli("member", dualSlug, devi, "owner")
    const solo = await ORG(soloSlug), dual = await ORG(dualSlug)
    const a = await signIn(host, raisal), b = await signIn(host, devi)
    const userId = async (email: string) => (await q<{ id: string }>(`select id from "user" where email=$1`, [email]))[0]!.id
    const memberId = async (org: string, user: string) => (await q<{ id: string }>(`select id from member where "organizationId"=$1 and "userId"=$2`, [org, user]))[0]!.id
    const [aId, bId] = await Promise.all([userId(raisal), userId(devi)])
    const native = (jar: Jar, path: string, body: Record<string, unknown>) => req(host, `/api/auth/organization/${path}`, {
      jar, method: "POST", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body),
    })
    const ownerCount = async (org: string) => (await q<{ role: string }>(`select role from member where "organizationId"=$1`, [org]))
      .filter((row) => row.role.split(",").some((token) => token === "owner")).length

    const soloMember = await memberId(solo, aId)
    for (const [path, body] of [
      ["remove-member", { organizationId: solo, memberIdOrEmail: soloMember }],
      ["update-member-role", { organizationId: solo, memberId: soloMember, role: "member" }],
      ["leave", { organizationId: solo }],
    ] as const) {
      const refused = await native(a, path, body)
      expect([path, refused.status]).toEqual([path, 409])
      expect((await refused.json()).code).toBe("last_owner")
      expect(await memberId(solo, aId)).toBe(soloMember)
    }

    await cli("member", soloSlug, devi, "member")
    const tx = await db.connect()
    try {
      await tx.query("begin")
      await tx.query("select set_config('noov.actor', 'test:fixture', true)")
      await tx.query(`update member set role='owner' where "organizationId"=$1 and "userId"=$2`, [solo, bId])
      await tx.query(`update member set role='member' where "organizationId"=$1 and "userId"=$2`, [solo, aId])
      await tx.query("commit")
    } catch (e) {
      await tx.query("rollback").catch(() => {})
      throw e
    } finally { tx.release() }
    expect((await q<{role: string}>(`select role from member where "organizationId"=$1 order by role`, [solo])).map((row) => row.role).sort()).toEqual(["member", "owner"])

    const dualA = await memberId(dual, aId), dualB = await memberId(dual, bId)
    const engineRemove = req(host, `/v1/engine/orgs/${dual}/members/${dualA}`, { jar: b, method: "DELETE", headers: { origin: ORIGIN } })
    const nativeRemove = native(a, "remove-member", { organizationId: dual, memberIdOrEmail: dualB })
    const [engineResult, nativeResult] = await Promise.all([engineRemove, nativeRemove])
    const statuses = [engineResult.status, nativeResult.status].sort()
    expect(statuses).toEqual([200, 409])
    expect(await ownerCount(dual)).toBe(1)
    await qa(`delete from organization where id=$1`, [solo])
    expect(await q(`select id from member where "organizationId"=$1`, [solo])).toEqual([])
  })
})

describe("F3C sessions", () => {
  test("platform sessions list, pre-step-up refusals, grant freshness, races and end failure are truthful", async () => {
    const hex = randomBytes(4).toString("hex")
    const host = A_HOST, pin = await ORG("noovoleum")
    const operatorEmail = `raisal.f3c.${hex}@noovoleum.test`
    const targetEmail = `budi.f3c.${hex}@nusantara.test`
    const staffEmail = `devi.f3c.${hex}@noovoleum.test`
    const operatorId = await cli("user", operatorEmail, "Raisal Wardana")
    const targetId = await cli("user", targetEmail, "Budi Santoso")
    const staffId = await cli("user", staffEmail, "Devi Lestari")
    const orgSlug = `f3c-nusantara-${hex}`
    const orgId = await cli("org", orgSlug, "Nusantara Sessions", targetEmail)
    const operatorMember = await cli("member", "noovoleum", operatorEmail, "member")
    const staffMember = await cli("member", "noovoleum", staffEmail, "member")
    await qa(`update member set role='platform_admin' where id=$1`, [staffMember])
    const ceiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    const ceilingObject = (extra: Record<string, string[]> = {}) => {
      const grouped = Object.fromEntries(Object.entries(Object.groupBy(ceiling, (r) => r.resource)).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]))
      for (const [resource, actions] of Object.entries(extra)) grouped[resource] = [...new Set([...(grouped[resource] ?? []), ...actions])].sort()
      return JSON.stringify(grouped)
    }
    const role = async (name: string) => qa(`update member set role=$2 where id=$1`, [operatorMember, name])
    const write = (path: string, body: unknown, jar: Jar, method = "POST") => req(host, path, {
      jar, method, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body),
    })
    const sessionList = async (jar: Jar, after = "") => {
      const r = await req(host, `/v1/engine/sessions${after ? `?after=${encodeURIComponent(after)}` : ""}`, { jar })
      expect(r.status).toBe(200)
      return await r.json() as { items: any[]; next: string | null; pii: boolean }
    }
    const findInPages = async (jar: Jar, id: string) => {
      for (let after = "", pages = 0; pages < 4; pages++) {
        const page = await sessionList(jar, after)
        const row = page.items.find((item) => item.id === id)
        if (row) return { row, page }
        if (!page.next) break
        after = page.next
      }
      return { row: undefined, page: undefined }
    }
    const auditRows = (what = "session.ended", sessionId = "") => q<any>(`select actor,what,detail from acl_audit where what=$1 and detail->>'sessionId'=$2 order by at`, [what, sessionId])
    const liveGrantIds = async (sessionId: string) => (await q<{ id: string }>(`
      select id from "oauthRefreshToken" where "sessionId"=$1 and revoked is null and ("expiresAt" is null or "expiresAt">now())
      union all
      select id from "oauthAccessToken" where "sessionId"=$1 and revoked is null and ("expiresAt" is null or "expiresAt">now())`, [sessionId])).map((row) => row.id).sort()
    const stepRows = () => q<{ identifier: string; value: string }>(`select identifier,value from verification where identifier=$1 or starts_with(identifier,$2) order by identifier`, [`noov:step-up-attempt:${operatorId}`, `noov:step-up-used:${operatorId}:`])
    const replayIds = () => q<{ identifier: string }>(`select identifier from verification where starts_with(identifier,$1) order by identifier`, [`noov:step-up-used:${operatorId}:`])
    const latestRealSession = async (userId: string) => (await q<{ id: string }>(`select id from session where "userId"=$1 and id not like $2 order by "createdAt" desc,id desc limit 1`, [userId, `f3c-${hex}-%`]))[0]?.id
    const signInNewSession = async (email: string, userId: string) => {
      const before = (await q<{ id: string }>(`select id from session where "userId"=$1`, [userId])).map((row) => row.id)
      await signIn(host, email)
      const rows = await q<{ id: string }>(`select id from session where "userId"=$1 and not id=any($2::text[])`, [userId, before])
      expect(rows).toHaveLength(1)
      return rows[0]!.id
    }
    try {
      await cli("ceiling", orgSlug, JSON.stringify({ "nexus:box": ["read"] }))
      // Future-dated exact ties keep the keyset boundary inside fixture rows even when earlier proofs leave live sessions.
      await qa(`insert into session(id,token,"userId","expiresAt","createdAt","updatedAt")
        select 'f3c-'||$1||'-'||g, 'f3c-token-'||$1||'-'||g, $2, now()+interval '7 days',
          now()+interval '1 hour', now()+interval '1 hour'
        from generate_series(1,52) g`, [hex, targetId])
      await qa(`insert into session(id,token,"userId","expiresAt","createdAt","updatedAt") values($1,$2,$3,now()-interval '1 hour',now()+interval '2 hours',now()+interval '2 hours')`,
        [`f3c-expired-${hex}`, `f3c-expired-token-${hex}`, targetId])
      expect((await q<{ n: number }>(`select count(distinct "createdAt")::int n from session where id like 'f3c-'||$1||'-%'`, [hex]))[0]!.n).toBe(1)
      const targetJar = await signIn(host, targetEmail)
      const issued = await login(targetJar, nexus, host)
      const sid = decodeJwt(issued.id_token).sid as string
      expect(sid).toBeTruthy()
      await qa(`update session set "ipAddress"=$2,"userAgent"=$3 where id=$1`, [sid, "203.0.113.8", "F3C proof browser"])
      await signIn(host, staffEmail)
      const staffSid = await latestRealSession(staffId)
      expect(staffSid).toBeTruthy()

      const operatorJar = await signIn(host, operatorEmail)
      const beforeRole = await req(host, "/v1/engine/sessions", { jar: operatorJar })
      expect([beforeRole.status, (await beforeRole.json()).code]).toEqual([403, "forbidden"])
      const enroll = await write("/api/auth/two-factor/enable", { password: PW }, operatorJar)
      expect(enroll.status).toBe(200)
      const enrollment = await enroll.json()
      const encoded = new URL(enrollment.totpURI).searchParams.get("secret")!
      const key = Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2)))
      const totp = (period = Math.floor(Date.now() / 30_000)) => {
        const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
        const digest = createHmac("sha1", key).update(counter).digest()
        return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
      }
      const usedCodes = new Set<string>()
      // The accepted window holds three codes; a proof needing more waits for the next period instead of failing.
      const freshCode = async (): Promise<string> => {
        for (let tries = 0; tries < 3; tries++) {
          const period = Math.floor(Date.now() / 30_000)
          for (const offset of [0, 1, -1]) {
            const candidate = totp(period + offset)
            if (!usedCodes.has(candidate)) {
              usedCodes.add(candidate)
              return candidate
            }
          }
          await Bun.sleep(30_000 - (Date.now() % 30_000) + 250)
        }
        throw new Error("no unused TOTP code in the accepted window")
      }
      const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
      const verified = await req(host, "/api/auth/two-factor/verify-totp", {
        jar: operatorJar, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code: totp() }),
      })
      expect(verified.status).toBe(200)
      const ownSid = await latestRealSession(operatorId)
      expect(ownSid).toBeTruthy()
      await cli("ceiling", "noovoleum", ceilingObject({ "auth:session": ["read", "revoke"], "auth:audit.pii": ["read"] }))
      await role("platform_admin")

      const badCursor = await req(host, "/v1/engine/sessions?after=not-a-cursor", { jar: operatorJar })
      expect([badCursor.status, (await badCursor.json()).code]).toEqual([400, "invalid_cursor"])
      const first = await sessionList(operatorJar)
      expect(first.pii).toBe(false)
      expect(first.items).toHaveLength(50)
      expect(first.items.some((row) => row.id === `f3c-expired-${hex}`)).toBe(false)
      expect(first.next).toBeTruthy()
      const second = await sessionList(operatorJar, first.next!)
      expect(second.items.length).toBeGreaterThan(0)
      const ids = new Set(first.items.map((row) => row.id))
      expect(second.items.some((row) => ids.has(row.id))).toBe(false)
      // No omissions at the keyset boundary either: both pages together hold exactly the 52 tied fixture rows.
      const fixtureIds = [...first.items, ...second.items].map((row) => row.id).filter((id) => id.startsWith(`f3c-${hex}-`)).sort()
      expect(fixtureIds).toEqual(Array.from({ length: 52 }, (_, g) => `f3c-${hex}-${g + 1}`).sort())
      const newer = (a: any, b: any) => new Date(a.created_at) > new Date(b.created_at) ||
        (new Date(a.created_at).getTime() === new Date(b.created_at).getTime() && a.id > b.id)
      expect(newer(first.items.at(-1), second.items[0]) || first.items.at(-1).id === second.items[0].id).toBe(true)
      expect(first.items.at(-1).created_at).toBe(second.items[0].created_at) // the fixture boundary is an exact timestamp tie
      const hiddenResult = findInPages(operatorJar, sid)
      const { row: hidden, page: hiddenPage } = await hiddenResult
      expect(hidden).toBeTruthy()
      expect(hiddenPage!.pii).toBe(false)
      expect(hidden.user).toMatchObject({ id: targetId, name: "Budi Santoso" })
      expect(hidden.user).not.toHaveProperty("email")
      expect(hidden).not.toHaveProperty("ip_address")
      expect(hidden).not.toHaveProperty("user_agent")
      expect(hidden.protected_user).toBe(false)
      expect(hidden.current).toBe(false)
      expect(hidden.apps).toEqual(expect.arrayContaining([expect.objectContaining({ id: "nexus" })]))
      const refreshGrantIds = (await q<{ id: string }>(`select id from "oauthRefreshToken" where "sessionId"=$1`, [sid])).map((row) => row.id)
      expect(refreshGrantIds.length).toBeGreaterThan(0)
      const ownRow = (await findInPages(operatorJar, ownSid!)).row
      expect(ownRow).toMatchObject({ current: true, protected_user: true })
      const staffRow = (await findInPages(operatorJar, staffSid!)).row
      expect(staffRow).toMatchObject({ current: false, protected_user: true })

      await role("platform_security")
      const { row: shown, page: shownPage } = await findInPages(operatorJar, sid)
      expect(shownPage!.pii).toBe(true)
      expect(shown).toMatchObject({ ip_address: "203.0.113.8", user_agent: "F3C proof browser" })

      const end = (body: unknown, sessionId = sid) => write(`/v1/engine/sessions/${sessionId}/end`, body, operatorJar)
      await role("platform_auditor")
      // Without auth:session:revoke a live, missing or staff target all answer the same 403: ids cannot be probed.
      for (const target of [sid, `f3c-missing-${hex}`, staffSid!]) {
        const incapable = await end({ method: "totp", code: "000000", expected: [] }, target)
        expect([incapable.status, (await incapable.json()).code]).toEqual([403, "forbidden"])
      }
      await role("platform_admin")
      const noStepUp = await end({})
      expect([noStepUp.status, (await noStepUp.json()).code]).toEqual([403, "step_up_required"])
      expect(await auditRows("session.ended", sid)).toEqual([])

      const code = await freshCode()
      const untouched = await stepRows()
      const stale = await end({ method: "totp", code }, `f3c-missing-${hex}`)
      expect([stale.status, (await stale.json()).code]).toEqual([404, "not_found"])
      const changed = await end({ method: "totp", code, expected: [`f3c-stale-grant-${hex}`] })
      expect([changed.status, (await changed.json()).code]).toEqual([409, "session_changed"])
      const invalid = await end({ method: "totp", code, extra: true })
      expect([invalid.status, (await invalid.json()).code]).toEqual([400, "invalid_request"])
      // Every target/input refusal above was evaluated before step-up: no attempt or proof was spent, so this code still works.
      expect(await stepRows()).toEqual(untouched)
      const done = await end({ method: "totp", code, expected: await liveGrantIds(sid) })
      expect(done.status).toBe(200)
      expect(await done.json()).toEqual({ ok: true, failed: 0 })
      expect((await req(host, "/v1/me", { jar: targetJar })).status).toBe(401)
      expect(await q(`select id from session where id=$1`, [sid])).toEqual([])
      expect((await token(nexus, { grant_type: "refresh_token", refresh_token: issued.refresh_token, resource: AUD })).body.error).toBe("invalid_grant")
      expect(await q(`select id from "oauthRefreshToken" where id=any($1::text[]) and revoked is not null`, [refreshGrantIds])).toHaveLength(refreshGrantIds.length)
      expect(await auditRows("session.end_requested", sid)).toHaveLength(1)
      const rows = await auditRows("session.ended", sid)
      expect(rows).toHaveLength(1)
      expect(rows[0].actor).toBe(`user:${operatorId}`)
      expect(rows[0].detail).toMatchObject({ userId: targetId, sessionId: sid })
      expect(rows[0].detail.apps).toContain("nexus")

      for (const [sessionId, status, codeName] of [[ownSid!, 409, "current"], [staffSid!, 403, "protected_user"]] as const) {
        const before = await stepRows()
        const refused = await end({ method: "totp", code: "000000" }, sessionId)
        expect([refused.status, (await refused.json()).code]).toEqual([status, codeName])
        expect(await stepRows()).toEqual(before)
      }

      const raceSid = await signInNewSession(targetEmail, targetId)
      const raceFn = `noov_f3c_race_${hex}`
      await qa(`create or replace function ${raceFn}() returns trigger language plpgsql as $race$
        begin
          update session set "expiresAt"=clock_timestamp()-interval '1 second' where id='${raceSid}';
          return null;
        end
      $race$`)
      await qa(`create trigger ${raceFn} after insert or update on verification for each row execute function ${raceFn}()`)
      try {
        const beforeReplays = await replayIds()
        const raced = await end({ method: "totp", code: await freshCode() }, raceSid!)
        expect([raced.status, (await raced.json()).code]).toEqual([404, "not_found"])
        // The outer transaction rolled back after the locked recheck: the verified proof itself was not spent.
        expect(await replayIds()).toEqual(beforeReplays)
        expect(await auditRows("session.ended", raceSid!)).toEqual([])
      } finally {
        await qa(`drop trigger if exists ${raceFn} on verification`).catch(() => {})
        await qa(`drop function if exists ${raceFn}()`).catch(() => {})
      }

      const failSid = await signInNewSession(targetEmail, targetId)
      const failFn = `noov_f3c_fail_${hex}`
      await qa(`create or replace function ${failFn}() returns trigger language plpgsql as $fail$
        begin
          raise exception 'f3c-delete-blocked';
        end
      $fail$`)
      await qa(`create trigger ${failFn} before delete on session for each row when (old.id='${failSid}') execute function ${failFn}()`)
      try {
        const failed = await end({ method: "totp", code: await freshCode() }, failSid!)
        expect([failed.status, (await failed.json()).code]).toEqual([502, "end_failed"])
        expect((await q<{ id: string }>(`select id from session where id=$1`, [failSid])).length).toBe(1)
        expect(await auditRows("session.ended", failSid!)).toEqual([])
        const failures = await auditRows("session.end_failed", failSid!)
        expect(failures).toHaveLength(1)
        expect(failures[0].actor).toBe(`user:${operatorId}`)
        expect(failures[0].detail).toMatchObject({ userId: targetId, sessionId: failSid })
        // Provider error text is never persisted (it can carry query or credential fragments).
        expect(JSON.stringify(failures[0].detail)).not.toContain("f3c-delete-blocked")
        expect(await auditRows("session.end_requested", failSid!)).toHaveLength(1)
      } finally {
        await qa(`drop trigger if exists ${failFn} on session`).catch(() => {})
        await qa(`drop function if exists ${failFn}()`).catch(() => {})
      }

      // The ended row is lost after the provider deleted the session: the intent row committed with the spend survives.
      const lostSid = await signInNewSession(targetEmail, targetId)
      const lostFn = `noov_f3c_lost_${hex}`
      await qa(`create or replace function ${lostFn}() returns trigger language plpgsql as $lost$
        begin
          raise exception 'f3c-audit-lost';
        end
      $lost$`)
      await qa(`create trigger ${lostFn} before insert on acl_audit for each row
        when (new.what='session.ended' and new.detail->>'sessionId'='${lostSid}') execute function ${lostFn}()`)
      try {
        const lost = await end({ method: "totp", code: await freshCode() }, lostSid!)
        expect(lost.status).toBeGreaterThanOrEqual(500)
        expect(await q(`select id from session where id=$1`, [lostSid])).toEqual([])
        expect(await auditRows("session.ended", lostSid!)).toEqual([])
        const intent = await auditRows("session.end_requested", lostSid!)
        expect(intent).toHaveLength(1)
        expect(intent[0].actor).toBe(`user:${operatorId}`)
      } finally {
        await qa(`drop trigger if exists ${lostFn} on acl_audit`).catch(() => {})
        await qa(`drop function if exists ${lostFn}()`).catch(() => {})
      }
    } finally {
      await q(`delete from verification where identifier=$1 or starts_with(identifier,$2)`, [`noov:step-up-attempt:${operatorId}`, `noov:step-up-used:${operatorId}:`])
      await qa(`delete from member where id=any($1::text[])`, [[operatorMember, staffMember]]).catch(() => {})
      await qa(`delete from member where "organizationId"=$1`, [orgId]).catch(() => {})
      await qa(`delete from organization where id=$1`, [orgId]).catch(() => {})
      await cli("ceiling", "noovoleum", ceilingObject())
    }
  }, 180_000)
})

describe("F3A overview", () => {
  const H = () => new URL(ORIGIN).host
  const overview = async (jar?: Jar) => {
    const r = await req(H(), "/v1/admin/overview", { ...(jar && { jar }), headers: { accept: "application/json" } })
    return { status: r.status, body: (await r.json().catch(() => null)) as any }
  }
  const TILE_KEYS = ["users", "organizations", "apps", "sessions", "keys"] as const

  test("authority: auth:platform:read only — anonymous 401, outsider 403, platform_auditor 200 with the /v1/me flag", async () => {
    const outside = `f3a-out-${randomBytes(4).toString("hex")}@noovoleum.test`
    const auditor = `f3a-aud-${randomBytes(4).toString("hex")}@noovoleum.test`
    const platform = await ORG("noovoleum")
    const uid = async (email: string) => (await q(`select id from "user" where email=$1`, [email]))[0]!.id as string
    await cli("user", outside, "F3A Outsider")
    await cli("user", auditor, "F3A Auditor")
    const oldCeiling = await q(`select resource, action from acl_org_ceiling where org_id=$1`, [platform])
    await cli("ceiling", "noovoleum", JSON.stringify({ "*": ["*"] }))
    await qa(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1,$2,$3,'platform_auditor',now())`,
      [randomUUID(), platform, await uid(auditor)])
    try {
      // Anonymous and capability-less callers never see platform facts.
      expect((await overview({} as Jar)).status).toBe(401)
      const outJar = await signIn(A_HOST, outside)
      const outMe = await (await req(H(), "/v1/me", { jar: outJar })).json()
      expect([outMe.platformRead ?? false, outMe.user.platformAdmin]).toEqual([false, false])
      expect((await overview(outJar)).status).toBe(403)
      // Capability, not a label: platform_auditor holds auth:platform:read (platform_auditor has no write powers).
      const jar = await signIn(A_HOST, auditor)
      const me = await (await req(H(), "/v1/me", { jar })).json()
      expect([me.platformRead, me.user.platformAdmin]).toEqual([true, true])
      expect((await overview(jar)).status).toBe(200)
    } finally {
      await qa(`delete from member where "organizationId"=$1 and "userId"=$2`, [platform, await uid(auditor)])
      await qa(`delete from "user" where email=any($1)`, [[outside, auditor]])
      const permissions: Record<string, string[]> = {}
      for (const x of oldCeiling) (permissions[x.resource] ??= []).push(x.action)
      await cli("ceiling", "noovoleum", JSON.stringify(permissions))
    }
  })

  test("shape: one snapshot, every tile {value, source, checkedAt}; a failed tile says unknown without sinking the rest", async () => {
    const auditor = `f3a-shape-${randomBytes(4).toString("hex")}@noovoleum.test`
    const platform = await ORG("noovoleum")
    await cli("user", auditor, "F3A Shape")
    const uid = (await q(`select id from "user" where email=$1`, [auditor]))[0]!.id as string
    const oldCeiling = await q(`select resource, action from acl_org_ceiling where org_id=$1`, [platform])
    await cli("ceiling", "noovoleum", JSON.stringify({ "*": ["*"] }))
    await qa(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1,$2,$3,'platform_auditor',now())`, [randomUUID(), platform, uid])
    // R-pr67-r2: restore only what this test changed: nothing before the revoke, the exact DIRECT grant after it.
    let regrant = false
    try {
      const jar = await signIn(A_HOST, auditor)
      const ok = await overview(jar)
      expect(ok.status).toBe(200)
      const b = ok.body
      for (const k of TILE_KEYS) {
        expect([k, b[k]!.source, Number.isNaN(Date.parse(b[k]!.checkedAt))]).toEqual([k, "database", false])
        expect([k, b[k]!.value === null, b[k]!.error]).toEqual([k, false, undefined])
      }
      expect(b.users!.value.active > 0 && b.users!.value.suspended >= 0).toBe(true)
      expect([typeof b.organizations!.value, typeof b.apps!.value, typeof b.sessions!.value]).toEqual(["number", "number", "number"])
      expect([b.organizations!.value >= 2, b.apps!.value >= 3, b.sessions!.value >= 1]).toEqual([true, true, true]) // fixture orgs; nexus+warden+auth; this sign-in
      const k = b.keys!.value
      expect([typeof k.alg, ["ES256", "RS256"].includes(k.alg), k.ageDays >= 0, Number.isNaN(Date.parse(k.notBefore))]).toEqual(["string", true, true, false])
      // C15: one unreachable source is that tile's "unknown", not a green lie and not a dead page.
      // signing_key is read only by the keys tile here (the authority path never touches it).
      const direct = (await q(`select exists(select 1 from pg_class c, aclexplode(c.relacl) a where c.oid='signing_key'::regclass and a.grantee=$1::regrole and a.privilege_type='SELECT') s`, [APP_ROLE]))[0].s as boolean
      await qa(`revoke select on signing_key from ${APP_ROLE}`)
      regrant = direct
      let broken = await overview(jar)
      expect(broken.status).toBe(200)
      expect([broken.body.keys!.value, typeof broken.body.keys!.error]).toEqual([null, "string"])
      expect(broken.body.keys!.error).toBe("Source unavailable") // no database diagnostics reach the client
      expect(typeof broken.body.organizations!.value).toBe("number")
      if (regrant) { await qa(`grant select on signing_key to ${APP_ROLE}`); regrant = false }
      broken = await overview(jar)
      expect(typeof broken.body.keys!.value.alg).toBe("string")
    } finally {
      if (regrant) await qa(`grant select on signing_key to ${APP_ROLE}`)
      await qa(`delete from member where "organizationId"=$1 and "userId"=$2`, [platform, uid])
      await qa(`delete from "user" where email=$1`, [auditor])
      const permissions: Record<string, string[]> = {}
      for (const x of oldCeiling) (permissions[x.resource] ??= []).push(x.action)
      await cli("ceiling", "noovoleum", JSON.stringify(permissions))
    }
  })
})

describe("F5 account: self-service sign-in methods, sessions and name", () => {
  const hex = randomBytes(4).toString("hex")
  const auth = (path: string, body: unknown, who: Jar) =>
    req(A_HOST, `/api/auth${path}`, { method: "POST", jar: who, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })
  const outcome = async (r: Response) => { const b = await r.json().catch(() => ({})); return [r.status, b.code ?? b.status ?? null] as const }
  /** A signed-in account that lost its password: the SSO / linked / passkey shape, with a live (fresh) session. */
  const passwordless = async (n: string) => {
    const email = `f5-${hex}-${n}@noov.test`, id = await cli("user", email, `F5 ${n}`)
    const who = await signIn(A_HOST, email)
    await qa(`delete from account where "userId"=$1 and "providerId"='credential'`, [id])
    return { id, email, who }
  }
  const link = async (id: string) => {
    const account = randomUUID()
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'google',$3,now(),now())`, [account, id, `f5-google-${account}`])
    return account
  }
  const passkey = async (id: string) => {
    const key = randomUUID()
    await qa(`insert into passkey(id,name,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'Fixture key','pk',$2,$3,0,'singleDevice',false,now())`, [key, id, key])
    return key
  }
  /** A server of its own on the same database (the email sender and providers are the caller's to configure). */
  const spawn = async (port: number, extra: Record<string, string>) => {
    const srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      AWS_REGION: "ap-southeast-1", AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "", ...extra })
    try { await waitHealthy(`http://127.0.0.1:${port}`, "server", srv) } catch (e) { await stopServer(srv); throw e }
    return srv
  }
  const left = async (id: string) => ({
    accounts: (await q(`select 1 from account where "userId"=$1`, [id])).length, passkeys: (await q(`select 1 from passkey where "userId"=$1`, [id])).length,
  })

  test("without an email code, the last way to sign in cannot be removed (accounts and passkeys together)", async () => {
    const { id, who } = await passwordless("last")
    const google = await link(id), key = await passkey(id)
    // The passkey still signs in, so the linked account may go.
    expect(await outcome(await auth("/unlink-account", { accountId: google }, who))).toEqual([200, true])
    // The passkey is now the only way in.
    expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, who))).toEqual([403, "last_sign_in_method"])
    expect(await left(id)).toEqual({ accounts: 0, passkeys: 1 })
    // A link whose provider is not configured here is no way in: with only a dead link the passkey stays.
    const dead = await link(id)
    expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, who))).toEqual([403, "last_sign_in_method"])
    expect(await outcome(await auth("/unlink-account", { accountId: dead }, who))).toEqual([200, true])
    expect(await left(id)).toEqual({ accounts: 0, passkeys: 1 })
    // The password still cannot be unlinked with a session alone, and counts as a way in while it exists.
    const withPassword = await cli("user", `f5-${hex}-pw@noov.test`, "F5 pw")
    const jar = await signIn(A_HOST, `f5-${hex}-pw@noov.test`), onlyKey = await passkey(withPassword)
    expect(await outcome(await auth("/passkey/delete-passkey", { id: onlyKey }, jar))).toEqual([200, true]) // the password remains
    // A link whose provider is not configured is no way in: it must not let the only passkey go.
    const ghost = await passwordless("ghost"), ghostKey = await passkey(ghost.id)
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'ghost','f5-ghost',now(),now())`, [randomUUID(), ghost.id])
    expect(await outcome(await auth("/passkey/delete-passkey", { id: ghostKey }, ghost.who))).toEqual([403, "last_sign_in_method"])
    expect(await left(ghost.id)).toEqual({ accounts: 1, passkeys: 1 })
  })

  test("a link whose provider is configured is a way in, next to a passkey and on its own", async () => {
    const port = await freePort(), srv = await spawn(port, { GOOGLE_CLIENT_ID: "f5-google", GOOGLE_CLIENT_SECRET: "f5-secret" })
    try {
      reqBase = `http://127.0.0.1:${port}`
      const { id, who } = await passwordless("live")
      const google = await link(id), key = await passkey(id)
      expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, who))).toEqual([200, true]) // the Google link remains
      expect(await outcome(await auth("/unlink-account", { accountId: google }, who))).toEqual([403, "last_sign_in_method"]) // and is now the only one
      expect(await left(id)).toEqual({ accounts: 1, passkeys: 0 })
    } finally { reqBase = BASE; await stopServer(srv) }
  })

  test("with an email code, a user left with no account and no passkey signs in with the code", async () => {
    const port = await freePort()
    const { id, email, who } = await passwordless("code")
    const google = await link(id), key = await passkey(id)
    const mail: { to: string; text: string }[] = []
    const ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    const srv = await spawn(port, { AUTH_EMAIL_FROM: "noreply@auth.test", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false" }).catch((e) => { ses.stop(true); throw e })
    try {
      reqBase = `http://127.0.0.1:${port}`
      expect(await outcome(await auth("/unlink-account", { accountId: google }, who))).toEqual([200, true])
      expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, who))).toEqual([200, true])
      expect(await left(id)).toEqual({ accounts: 0, passkeys: 0 })
      // Nothing but the code is left, and it signs in: a sender is configured, so the guard let the last method go.
      const sent = await req(A_HOST, "/api/auth/email-otp/send-verification-otp", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email, type: "sign-in" }) })
      expect(sent.status).toBe(200)
      for (let i = 0; i < 40 && !mail.some((m) => m.to === email); i++) await Bun.sleep(50) // the send is not awaited
      const code = /code is (\d{6})\./.exec(mail.find((m) => m.to === email)?.text ?? "")?.[1]
      expect(code).toMatch(/^\d{6}$/)
      const jar: Jar = {}
      const signed = await req(A_HOST, "/api/auth/sign-in/email-otp", { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email, otp: code }) })
      expect(signed.status).toBe(200)
      expect((await (await req(A_HOST, "/api/auth/get-session", { jar })).json()).user.email).toBe(email)
    } finally { reqBase = BASE; await stopServer(srv); ses.stop(true) }
  })

  test("a display name is 1 to 120 characters; the email address cannot change", async () => {
    const email = `f5-${hex}-name@noov.test`, id = await cli("user", email, "F5 name"), who = await signIn(A_HOST, email)
    const name = () => q<{ name: string; email: string }>(`select name,email from "user" where id=$1`, [id]).then((r) => r[0]!)
    for (const bad of ["", "   ", " padded ", "x".repeat(121), 7, null]) expect(await outcome(await auth("/update-user", { name: bad }, who))).toEqual([400, expect.anything()])
    // Control and bidi characters inside the name, and `image`, which this page never sets.
    for (const bad of ["Devi\u0000", "Bu\ndi", "Sari\u202eevil", "Ra\u200bisal"]) expect(await outcome(await auth("/update-user", { name: bad }, who))).toEqual([400, "invalid_name"])
    for (const body of [{ image: "https://evil.test/x.png" }, { name: "Devi", image: "x".repeat(5000) }, { image: null }]) expect(await outcome(await auth("/update-user", body, who))).toEqual([400, "invalid_field"])
    expect(await q(`select image from "user" where id=$1`, [id])).toEqual([{ image: null }])
    expect(await name()).toEqual({ name: "F5 name", email })
    expect((await auth("/update-user", { name: "Raisal Wardana" }, who)).status).toBe(200)
    expect((await auth("/update-user", { name: "x".repeat(120) }, who)).status).toBe(200)
    expect((await auth("/update-user", { name: "Devi", email: "devi@noov.test" }, who)).status).toBe(400)
    expect(await name()).toEqual({ name: "x".repeat(120), email })
  })

  test("my sessions: list, sign out one device, sign out the others; never another user's", async () => {
    const email = `f5-${hex}-sess@noov.test`, id = await cli("user", email, "F5 sess")
    const here = await signIn(A_HOST, email), second = await signIn(A_HOST, email), third = await signIn(A_HOST, email)
    const stranger = await signIn(A_HOST, `f5-${hex}-name@noov.test`)
    const list = async (who: Jar) => (await (await req(A_HOST, "/api/auth/list-sessions", { jar: who })).json()) as { id: string; token: string }[]
    const mine = await list(here)
    expect(mine).toHaveLength(3)
    // Another user's token revokes nothing.
    expect((await auth("/revoke-session", { token: mine[0]!.token }, stranger)).status).toBe(200)
    expect(await list(here)).toHaveLength(3)
    // One device: the one `second` holds.
    const secondId = ((await (await req(A_HOST, "/api/auth/get-session", { jar: second })).json()).session as { id: string }).id
    const other = mine.find((s) => s.id === secondId)!
    // One device.
    expect((await auth("/revoke-session", { token: other.token }, here)).status).toBe(200)
    expect(await q(`select 1 from session where "userId"=$1`, [id])).toHaveLength(2)
    // The others.
    expect((await auth("/revoke-other-sessions", {}, here)).status).toBe(200)
    const remaining = await q<{ id: string }>(`select id from session where "userId"=$1`, [id])
    expect(remaining).toHaveLength(1)
    expect((await req(A_HOST, "/v1/me", { jar: here })).status).toBe(200)
    void third
  })
})

// ---- F4: audit filters, keyset paging, masking and export ---------------------------------------------------------
describe("F4 audit", () => {
  const host = () => new URL(ORIGIN).host
  const hex = randomBytes(5).toString("hex")
  const emails = {
    security: `f4-sari-security-${hex}@noovoleum.test`,
    reader: `f4-devi-reader-${hex}@noovoleum.test`,
    nusantara: `f4-raisal-${hex}@nusantara.test`,
    bangchak: `f4-budi-${hex}@bangchak.test`,
    exporter: `f4-exporter-${hex}@noovoleum.test`,
    exporterTwo: `f4-exporter-two-${hex}@noovoleum.test`,
    precheck: `f4-precheck-${hex}@noovoleum.test`,
  }
  let pin = "", nusantara = "", bangchak = "", securityId = "", exporterId = "", precheckId = ""
  let securityJar: Jar, readerJar: Jar, nusantaraJar: Jar, exporterJar: Jar, exporterTwoJar: Jar, precheckJar: Jar
  let exporterSecret = "", exporterTwoSecret = "", precheckSecret = ""
  let savedCeiling: { resource: string; action: string }[] = []
  type AuditRow = { at: string; actor: string; what: string; detail: any }
  type Page = { items: AuditRow[]; next: string | null }
  const ceilingJson = (rows: { resource: string; action: string }[]) =>
    JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r.resource)).map(([resource, rs]) => [resource, rs!.map((r) => r.action)])))
  const addRows = async (rows: { at: string; actor: string; what: string; detail: unknown }[]) => {
    for (const row of rows) await qa(`insert into acl_audit(at,actor,what,detail) values($1,$2,$3,$4)`, [row.at, row.actor, row.what, JSON.stringify(row.detail)])
  }
  const list = async (jar: Jar, path: string, params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString()
    return req(host(), `${path}${qs ? `?${qs}` : ""}`, { jar, headers: { accept: "application/json" } })
  }
  const page = async (r: Response) => {
    expect(r.status).toBe(200)
    return await r.json() as Page
  }
  const postExport = (jar: Jar, path: string, body: unknown = {}) =>
    req(host(), path, { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const key = (encoded: string) => Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2)))
  const totp = (encoded: string, period = Math.floor(Date.now() / 30_000)) => {
    const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
    const digest = createHmac("sha1", key(encoded)).update(counter).digest()
    return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
  }
  // The server refuses a spent code as a replay for 3 minutes, keyed by actor and code value, and accepts the previous,
  // current and next period. A proof that sends one request takes the current period's code; a proof that reuses one code
  // across many requests takes the next period's, which stays valid for 60-90 s on this host's clock. A code value already
  // handed out for this factor is never returned again.
  const spent = new Set<string>()
  const unspentTotp = (encoded: string, period: "current" | "next") => {
    const code = totp(encoded, Math.floor(Date.now() / 30_000) + (period === "next" ? 1 : 0))
    if (spent.has(`${encoded}:${code}`)) throw new Error("TOTP code already spent for this factor")
    spent.add(`${encoded}:${code}`)
    return code
  }
  const enrolTotp = async (jar: Jar) => {
    const enable = await req(host(), "/api/auth/two-factor/enable", { method: "POST", jar, headers: { ...json(0), origin: `http://${host()}` }, body: JSON.stringify({ password: PW }) })
    expect(enable.status).toBe(200)
    const enrollment = await enable.json() as { totpURI: string; backupCodes: string[] }
    const secret = new URL(enrollment.totpURI).searchParams.get("secret")!
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await req(host(), "/api/auth/two-factor/verify-totp", { method: "POST", jar,
      headers: { ...json(0), origin: `http://${host()}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code: totp(secret) }) })
    expect(verified.status).toBe(200)
    return secret
  }

  beforeAll(async () => {
    pin = await ORG("noovoleum")
    savedCeiling = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    securityId = await cli("user", emails.security, "Sari Security")
    await cli("user", emails.reader, "Devi Reader")
    await cli("user", emails.nusantara, "Raisal Wardana")
    await cli("user", emails.bangchak, "Budi Santoso")
    exporterId = await cli("user", emails.exporter, "Export Auditor")
    await cli("member", "noovoleum", emails.security, "platform_security")
    await cli("member", "noovoleum", emails.reader, "platform_admin")
    // #71 caps platform owners at three, so the exporters hold platform_security (auth:audit:export) instead of owner.
    await cli("member", "noovoleum", emails.exporter, "platform_security")
    await cli("user", emails.exporterTwo, "Export Reviewer")
    await cli("member", "noovoleum", emails.exporterTwo, "platform_security")
    // The precheck proof reuses one code across 23 requests, so it gets its own actor and factor: no other proof can
    // spend or collide with its code (R-pr70-r7). platform_security holds auth:audit:export and adds no owner.
    precheckId = await cli("user", emails.precheck, "Export Precheck")
    await cli("member", "noovoleum", emails.precheck, "platform_security")
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"], "auth:audit.pii": ["read"] }))
    nusantara = await cli("org", `f4nus${hex}`, "Nusantara Energi", emails.nusantara)
    bangchak = await cli("org", `f4bang${hex}`, "Bangchak Partners", emails.bangchak)
    securityJar = await signIn(host(), emails.security)
    readerJar = await signIn(host(), emails.reader)
    nusantaraJar = await signIn(host(), emails.nusantara)
    exporterJar = await signIn(host(), emails.exporter)
    exporterTwoJar = await signIn(host(), emails.exporterTwo)
    exporterSecret = await enrolTotp(exporterJar)
    exporterTwoSecret = await enrolTotp(exporterTwoJar)
    precheckJar = await signIn(host(), emails.precheck)
    precheckSecret = await enrolTotp(precheckJar)
  }, 180_000)

  afterAll(async () => {
    if (pin) await cli("ceiling", "noovoleum", ceilingJson(savedCeiling))
  })

  test("keyset pages are stable when newer matching rows are inserted", async () => {
    const marker = `f4-page-${hex}`
    const at = "2026-10-12T10:00:00.000Z"
    await addRows(["one", "two", "three"].map((part) => ({ at, actor: "user:f4-page", what: `${marker}.${part}`, detail: { orgId: nusantara, token: marker } })))
    const first = await page(await list(securityJar, "/v1/audit", { action: marker, limit: "2" }))
    expect(first.items.map((r) => r.what)).toEqual([`${marker}.three`, `${marker}.two`])
    expect(first.next).toEqual(expect.any(String))
    await addRows([{ at: "2026-10-12T10:00:01.000Z", actor: "user:f4-page", what: `${marker}.four`, detail: { orgId: nusantara, token: marker } }])
    const second = await page(await list(securityJar, "/v1/audit", { action: marker, limit: "2", before: first.next! }))
    expect(second.items.map((r) => r.what)).toEqual([`${marker}.one`])
    expect(second.next).toBeNull()
    const micro = `f4-micro-${hex}`
    await addRows([
      { at: "2026-10-12T10:00:00.123001Z", actor: "user:f4-page", what: `${micro}.lower`, detail: {} },
      { at: "2026-10-12T10:00:00.123002Z", actor: "user:f4-page", what: `${micro}.higher`, detail: {} },
    ])
    const microFirst = await page(await list(securityJar, "/v1/audit", { action: micro, limit: "1" }))
    expect(microFirst.items.map((r) => r.what)).toEqual([`${micro}.higher`])
    const microSecond = await page(await list(securityJar, "/v1/audit", { action: micro, limit: "1", before: microFirst.next! }))
    expect(microSecond.items.map((r) => r.what)).toEqual([`${micro}.lower`])

    const width = `f4-width-${hex}`
    const sameAt = "2026-10-12T10:00:00.000003Z"
    const maxId = BigInt((await q<{ max: string | null }>(`select max(id)::text as max from acl_audit`))[0]!.max ?? "0")
    // The low id must be fresh: an all-nines max (9, 99, …) would collide, so step up one more power of ten.
    let boundary = 10n ** BigInt(maxId.toString().length)
    if (boundary - 1n <= maxId) boundary *= 10n
    for (const [id, part] of [[boundary - 1n, "low"], [boundary, "middle"], [boundary + 1n, "high"]] as const)
      await qa(`insert into acl_audit(id,at,actor,what,detail) overriding system value values($1,$2,$3,$4,$5)`, [id.toString(), sameAt, "user:f4-page", `${width}.${part}`, "{}"])
    // Move the identity past the hand-picked ids, or a later plain insert collides with them on a small table.
    await qa(`select setval(pg_get_serial_sequence('acl_audit','id'), (select max(id) from acl_audit))`)
    const ids: string[] = []
    let cursor: string | undefined
    for (let n = 0; n < 3; n++) {
      const params: Record<string, string> = { action: width, limit: "1" }
      if (cursor) params.before = cursor
      const out = await page(await list(securityJar, "/v1/audit", params))
      ids.push(...out.items.map((r) => r.what))
      cursor = out.next ?? undefined
    }
    expect(ids).toEqual([`${width}.high`, `${width}.middle`, `${width}.low`])
    expect(cursor).toBeUndefined()
    for (const [params, code] of [
      [{ action: marker, limit: "201" }, "invalid_limit"],
      [{ action: marker, limit: "0" }, "invalid_limit"],
      [{ action: marker, before: "not-an-opaque-cursor" }, "invalid_cursor"],
      [{ action: marker, before: "" }, "invalid_cursor"],
      [{ action: marker, actor: "user:bad\u0000x" }, "invalid_actor"],
      [{ action: marker, q: "bad\u0001x" }, "invalid_query"],
    ] as const) {
      const r = await list(securityJar, "/v1/audit", params)
      expect([r.status, (await r.json()).code]).toEqual([400, code])
    }
  })

  test("time, actor, action-prefix and substring filters apply independently", async () => {
    const marker = `f4-filter-${hex}`
    await addRows([
      { at: "2026-10-10T09:00:00.000Z", actor: "user:exact-a", what: `${marker}.alpha`, detail: { orgId: nusantara, token: "alpha-token" } },
      { at: "2026-10-10T12:00:00.000Z", actor: "user:exact-b", what: `${marker}.beta`, detail: { orgId: nusantara, token: "beta-token" } },
      { at: "2026-10-10T15:00:00.000Z", actor: "user:exact-a", what: `${marker}.gamma`, detail: { orgId: nusantara, token: "needle-in-detail" } },
      { at: "2026-10-11T09:00:00.000Z", actor: "user:exact-a", what: `${marker}.outside`, detail: { orgId: nusantara, token: "outside-token" } },
    ])
    const day = await page(await list(securityJar, "/v1/audit", { action: marker, from: "2026-10-10", to: "2026-10-10" }))
    expect(day.items.map((r) => r.what)).toEqual([`${marker}.gamma`, `${marker}.beta`, `${marker}.alpha`])
    const bounded = await page(await list(securityJar, "/v1/audit", { action: marker, from: "2026-10-10T10:00:00.000Z", to: "2026-10-10T13:00:00.000Z" }))
    expect(bounded.items.map((r) => r.what)).toEqual([`${marker}.beta`])
    const actor = await page(await list(securityJar, "/v1/audit", { action: marker, actor: "user:exact-a" }))
    expect(actor.items.map((r) => r.what)).toEqual([`${marker}.outside`, `${marker}.gamma`, `${marker}.alpha`])
    const prefix = await page(await list(securityJar, "/v1/audit", { action: `${marker}.al` }))
    expect(prefix.items.map((r) => r.what)).toEqual([`${marker}.alpha`])
    const detail = await page(await list(securityJar, "/v1/audit", { q: "needle-in-detail" }))
    expect(detail.items.map((r) => r.what)).toEqual([`${marker}.gamma`])
    const inWhat = await page(await list(securityJar, "/v1/audit", { q: `${marker}.beta` }))
    expect(inWhat.items.map((r) => r.what)).toEqual([`${marker}.beta`])
    const tooLong = await list(securityJar, "/v1/audit", { q: "x".repeat(101) })
    expect([tooLong.status, (await tooLong.json()).code]).toEqual([400, "invalid_query"])
    for (const [params, code] of [
      [{ action: marker, from: "2026-02-30" }, "invalid_time"],
      [{ action: marker, from: "2026-10-11T00:00:00Z", to: "2026-10-10T00:00:00Z" }, "invalid_range"],
    ] as const) {
      const r = await list(securityJar, "/v1/audit", params)
      expect([r.status, (await r.json()).code]).toEqual([400, code])
    }
  })

  test("filters cannot use protected emails as an oracle without pii read", async () => {
    const marker = `f4-oracle-${hex}`
    const actorEmail = `oracle.actor.${hex}@noovoleum.example`
    const detailEmail = `oracle.detail.${hex}@nusantara.example`
    await addRows([{ at: "2026-10-13T09:00:00.000Z", actor: actorEmail, what: marker, detail: { orgId: nusantara, email: detailEmail } }])
    for (const params of [{ q: detailEmail }, { actor: actorEmail }] as const) {
      const listed = await list(readerJar, "/v1/audit", params)
      expect(listed.status).toBe(params.actor ? 400 : 200)
      if (params.actor) expect((await listed.json()).code).toBe("invalid_filter")
      else expect((await listed.json()).items).toEqual([])
    }
    expect((await page(await list(readerJar, "/v1/audit", { q: marker }))).items.map((r) => r.what)).toEqual([marker])
    expect((await page(await list(securityJar, "/v1/audit", { q: detailEmail }))).items.map((r) => r.what)).toEqual([marker])
    expect((await page(await list(securityJar, "/v1/audit", { actor: actorEmail }))).items.map((r) => r.what)).toEqual([marker])

    const saved = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"] }))
      const exportPath = `/v1/audit/export?${new URLSearchParams({ q: detailEmail })}`
      const blocked = await postExport(exporterJar, exportPath, { method: "totp", code: unspentTotp(exporterSecret, "current") })
      expect(blocked.status).toBe(200)
      expect(await blocked.text()).not.toContain(marker)
    } finally { await cli("ceiling", "noovoleum", ceilingJson(saved)) }
  })

  test("email addresses and IPs are masked unless the reader has auth:audit.pii:read", async () => {
    const marker = `f4-pii-${hex}`
    await addRows([{ at: "2026-10-13T10:00:00.000Z", actor: "raisal.f4@noovoleum.example", what: marker,
      detail: { orgId: nusantara, email: "devi.f4@nusantara.example", ip: "203.0.113.45", note: "contact sari.f4@bangchak.example from 198.51.100.23 and ::1", nested: ["budi.f4@bangchak.example"], keyed: { "devi.key@nusantara.example": "198.51.100.24" } } }])
    const unmasked = (await page(await list(securityJar, "/v1/audit", { action: marker }))).items[0]!
    expect(unmasked.actor).toBe("raisal.f4@noovoleum.example")
    expect(unmasked.detail).toMatchObject({ email: "devi.f4@nusantara.example", ip: "203.0.113.45", note: "contact sari.f4@bangchak.example from 198.51.100.23 and ::1", nested: ["budi.f4@bangchak.example"], keyed: { "devi.key@nusantara.example": "198.51.100.24" } })
    const masked = (await page(await list(readerJar, "/v1/audit", { action: marker }))).items[0]!
    expect(masked.actor).toBe("r***@noovoleum.example")
    expect(masked.detail).toMatchObject({ email: "d***@nusantara.example", ip: "203.0.113.x", note: "contact s***@bangchak.example from 198.51.100.x and :x", nested: ["b***@bangchak.example"], keyed: { "d***@nusantara.example": "198.51.100.x" } })
  })

  test("org audit keeps tenant authority, filters rows and never shows another org or user-level events", async () => {
    const marker = `f4-org-${hex}`
    await addRows([
      { at: "2026-10-14T10:00:00.000Z", actor: "user:org-a", what: `${marker}.alpha`, detail: { orgId: nusantara, token: `shared-needle-${hex}` } },
      { at: "2026-10-14T11:00:00.000Z", actor: "user:org-b", what: `${marker}.beta`, detail: { orgId: bangchak, token: `shared-needle-${hex}` } },
      { at: "2026-10-14T12:00:00.000Z", actor: "user:org-none", what: `${marker}.user`, detail: { token: `shared-needle-${hex}` } },
    ])
    const own = await page(await list(nusantaraJar, `/v1/orgs/${nusantara}/audit`, { action: marker }))
    expect(own.items.map((r) => r.what)).toEqual([`${marker}.alpha`])
    const search = await page(await list(nusantaraJar, `/v1/orgs/${nusantara}/audit`, { q: `shared-needle-${hex}` }))
    expect(search.items).toEqual([])
    expect((await page(await list(nusantaraJar, `/v1/orgs/${nusantara}/audit`, { q: `${marker}.al` }))).items.map((r) => r.what)).toEqual([`${marker}.alpha`])
    for (const org of [bangchak, pin, "no-such-org"]) expect((await list(nusantaraJar, `/v1/orgs/${org}/audit`)).status).toBe(403)
    expect((await list(nusantaraJar, `/v1/orgs/${nusantara}/audit`, { before: "bad" })).status).toBe(400)
    for (const actor of [`org.actor.${hex}@nusantara.example`, "", `user:${"x".repeat(300)}`, "user:bad\u0000x"]) {
      const r = await list(nusantaraJar, `/v1/orgs/${nusantara}/audit`, { actor })
      expect([r.status, (await r.json()).code]).toEqual([400, "invalid_filter"])
    }
  })

  test("export is POST + step-up, audited, filter-scoped, CSV-safe and org-scoped", async () => {
    const marker = `f4-export-${hex}`
    await addRows([
      { at: "2026-10-15T10:00:00.000Z", actor: "=HYPERLINK(\"https://evil.test\")", what: `${marker}.alpha`, detail: { orgId: nusantara, note: "formula cell fixture" } },
      { at: "2026-10-15T11:00:00.000Z", actor: "user:export-b", what: `${marker}.beta`, detail: { orgId: nusantara, note: "plain" } },
      { at: "2026-10-15T12:00:00.000Z", actor: "user:export-other", what: `${marker}.other`, detail: { orgId: bangchak, note: "other org" } },
    ])
    const systemPath = `/v1/audit/export?${new URLSearchParams({ action: marker })}`
    const getExport = await req(host(), systemPath, { jar: securityJar })
    expect(getExport.status).toBe(405)
    expect(getExport.headers.get("allow")).toBe("POST")
    const anonymous = await req(host(), systemPath, { method: "POST", headers: { ...json(0), origin: ORIGIN }, body: "{}" })
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get("www-authenticate")).toContain("Bearer realm=\"noovoleum-auth\"")
    expect((await postExport(readerJar, systemPath)).status).toBe(403)
    const badRange = await postExport(securityJar, `${systemPath}&from=2026-10-11T00:00:00Z&to=2026-10-10T00:00:00Z`)
    expect([badRange.status, (await badRange.json()).code]).toEqual([400, "invalid_range"])
    const noProof = await postExport(securityJar, systemPath)
    expect([noProof.status, (await noProof.json()).code]).toEqual([403, "step_up_required"])
    const secret = await enrolTotp(securityJar)
    const exported = await postExport(securityJar, systemPath, { method: "totp", code: totp(secret) })
    expect(exported.status).toBe(200)
    expect(exported.headers.get("content-type")).toMatch(/^text\/csv/)
    expect(exported.headers.get("content-disposition")).toContain("attachment")
    const csv = await exported.text()
    expect(csv.split("\n")[0]).toBe("id,at,actor,what,detail")
    expect(csv).toContain(`${marker}.alpha`)
    expect(csv).toContain(`${marker}.beta`)
    expect(csv).toContain(`${marker}.other`)
    expect(csv).toContain("'=HYPERLINK")
    expect(csv).not.toContain("audit.exported")
    const auditRows = await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='audit.exported' order by at desc limit 20`)
    const receipt = auditRows.find((r) => r.detail?.actionSet === true && r.detail?.scope === "system" && r.detail?.rows === 3)
    expect(receipt).toMatchObject({ actor: `user:${securityId}`, detail: { scope: "system", rows: 3, actionSet: true, actorSet: false, qSet: false } })
    expect(receipt!.detail).not.toHaveProperty("action")
    expect(receipt!.detail).not.toHaveProperty("filters")

    const orgPath = `/v1/orgs/${nusantara}/audit/export?${new URLSearchParams({ action: marker })}`
    expect((await postExport(nusantaraJar, orgPath)).status).toBe(403) // tenant admin, but no auth:audit:export
    const period = Math.floor(Date.now() / 30_000)
    const orgExport = await postExport(securityJar, orgPath, { method: "totp", code: totp(secret, period + 1) })
    expect(orgExport.status).toBe(200)
    const orgCsv = await orgExport.text()
    expect(orgCsv).toContain(`${marker}.alpha`)
    expect(orgCsv).not.toContain(`${marker}.other`)
    const orgReceipt = (await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='audit.exported' order by at desc limit 20`))
      .find((r) => r.detail?.actionSet === true && r.detail?.orgId === nusantara && r.detail?.rows === 2)
    expect(orgReceipt).toMatchObject({ actor: `user:${securityId}`, detail: { scope: "org", orgId: nusantara, rows: 2, actionSet: true } })
    expect(orgReceipt!.detail).not.toHaveProperty("action")
  })

  test("export rejects actor, date and cursor filters before step-up accounting", async () => {
    const marker = `f4-precheck-${hex}`
    const saved = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    const attempts = async () => (await q<{ value: string }>(`select value from verification where identifier=$1`, [`noov:step-up-attempt:${precheckId}`]))[0]?.value ?? "0"
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"] }))
      // One unspent code serves every refused request and then the control, proving the refusals neither spent nor
      // counted it. It stays valid for at least 60 s, the proof timeout (R-pr70-r4, R-pr70-r6).
      const code = unspentTotp(precheckSecret, "next")
      const before = await attempts()
      const yearCursor = Buffer.from(JSON.stringify(["0000-01-01T00:00:00.000000Z", "1"])).toString("base64url")
      const invalid: Array<[Record<string, string>, string]> = [
        [{ action: marker, actor: `raw.actor.${hex}@nusantara.example` }, "invalid_filter"],
        [{ action: marker, actor: "" }, "invalid_filter"],
        [{ action: marker, actor: `user:${"x".repeat(300)}` }, "invalid_filter"],
        [{ action: marker, actor: "user:bad\u0000x" }, "invalid_filter"],
        [{ action: marker, from: "2026-10-10T00:00:00.123002Z", to: "2026-10-10T00:00:00.123001Z" }, "invalid_range"],
        [{ action: marker, from: "" }, "invalid_filter"],
        [{ action: marker, to: "" }, "invalid_filter"],
        [{ action: marker, from: "0000-01-01" }, "invalid_filter"],
        [{ action: marker, from: "0000-01-01T00:00:00Z" }, "invalid_filter"],
        [{ action: marker, before: yearCursor }, "invalid_filter"],
        [{ action: marker, before: "not-an-opaque-cursor" }, "invalid_cursor"],
      ]
      for (const path of ["/v1/audit/export", `/v1/orgs/${nusantara}/audit/export`]) {
        for (const [params, expectedError] of invalid) {
          const qs = new URLSearchParams(params).toString()
          const r = await postExport(precheckJar, `${path}${qs ? `?${qs}` : ""}`, { method: "totp", code })
          expect([r.status, (await r.json()).code]).toEqual([400, expectedError])
        }
      }
      expect(await attempts()).toBe(before)
      const valid = await postExport(precheckJar, `/v1/audit/export?${new URLSearchParams({ action: marker })}`, { method: "totp", code })
      expect(valid.status).toBe(200)
    } finally { await cli("ceiling", "noovoleum", ceilingJson(saved)) }
  })

  test("non-PII org export rows do not depend on detail email contents", async () => {
    const marker = `f4-org-export-oracle-${hex}`
    const saved = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    const parseCsv = (text: string) => {
      const rows: string[][] = []
      let row: string[] = [], cell = "", quoted = false
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!
        if (quoted) {
          if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
          else if (ch === '"') quoted = false
          else cell += ch
        } else if (ch === '"') quoted = true
        else if (ch === ",") { row.push(cell); cell = "" }
        else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = "" }
        else cell += ch
      }
      return rows.filter((r) => r.length > 1 || r[0] !== "")
    }
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"] }))
      await addRows([
        { at: "2026-10-16T10:00:00.000000Z", actor: "user:org-export", what: marker,
          detail: { orgId: nusantara, email: "alice.one@x.io", note: "oracle fixture" } },
        { at: "2026-10-16T10:00:00.000000Z", actor: "user:org-export", what: marker,
          detail: { orgId: nusantara, email: "alice.two@x.io", note: "oracle fixture" } },
      ])
      const path = `/v1/orgs/${nusantara}/audit/export?${new URLSearchParams({ action: marker })}`
      const exported = await postExport(exporterTwoJar, path, { method: "totp", code: totp(exporterTwoSecret) })
      expect(exported.status).toBe(200)
      const rows = parseCsv(await exported.text()).slice(1)
      expect(rows).toHaveLength(2)
      expect(rows[0]!.slice(1)).toEqual(rows[1]!.slice(1))
      expect(rows[0]![4]).toContain("a***@x.io")
      expect(rows[0]![4]).not.toContain("alice.one")
      expect(rows[0]![4]).not.toContain("alice.two")
    } finally { await cli("ceiling", "noovoleum", ceilingJson(saved)) }
  })
})

describe("F3D security settings", () => {
  let port = 0, base = ""
  let offPort = 0, offBase = ""
  const key = "signin.sso_email_domains"
  const mail: { to: string; subject: string; text: string }[] = []
  let ses: ReturnType<typeof Bun.serve> | undefined, up: ReturnType<typeof Bun.serve> | undefined
  let srv: ReturnType<typeof Bun.spawn> | undefined, offSrv: ReturnType<typeof Bun.spawn> | undefined
  let operator = "", auditor = "", readerless = "", operatorId = "", auditorId = "", readerlessId = "", pin = ""
  let jar: Jar, auditorJar: Jar, readerlessJar: Jar, ceilingRows: { resource: string; action: string }[] = []
  const hex = randomBytes(4).toString("hex")
  const send = (who: Jar = jar) => req(A_HOST, "/v1/step-up/email-code", { method: "POST", jar: who, headers: { origin: ORIGIN } })
  const getSettings = (who?: Jar) => req(A_HOST, "/v1/engine/settings", who ? { jar: who } : {})
  const patchSettings = (body: unknown, who: Jar = jar) => req(A_HOST, "/v1/engine/settings", {
    method: "PATCH", jar: who, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const offReq = (path: string, init: RequestInit & { jar?: Jar } = {}) => {
    const h = new Headers(init.headers)
    if (init.jar) h.set("cookie", cookie(init.jar))
    return fetch(`${offBase}${path}`, { ...init, headers: h, redirect: "manual" })
  }
  const offPatch = (body: unknown, who: Jar = jar) => offReq("/v1/engine/settings", {
    method: "PATCH", jar: who, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const mailedCode = (who = operator) => {
    const code = /code is (\d{6})\./.exec(mail.findLast((m) => m.to === who)?.text ?? "")?.[1]
    if (!code) throw new Error("no confirmation code mailed")
    return code
  }
  const liveCode = () => q<{ value: string }>(`select value from verification where starts_with(identifier,$1)`, [`noov:step-up-email:${operatorId}:`])
  const attempts = () => q(`select 1 from verification where identifier=$1`, [`noov:step-up-attempt:${operatorId}`])
  const stored = () => q<{ value: string[] }>(`select value from auth_settings where key=$1`, [key])
  const seed = async (domains: string[]) => {
    await qa(`insert into auth_settings(key,value,updated_by) values($1,$2,'f3d-seed') on conflict(key) do update set value=excluded.value`, [key, JSON.stringify(domains)])
  }
  const env2 = ["noovoleum.example", "staff.example"]
  beforeAll(async () => {
    port = await freePort(), base = `http://127.0.0.1:${port}`, offPort = await freePort(), offBase = `http://127.0.0.1:${offPort}`
    ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, subject: b.Content.Simple.Subject.Data, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    up = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) =>
      new URL(r.url).pathname === "/.well-known/openid-configuration"
        ? Response.json({ issuer: `http://127.0.0.1:${up!.port}`, authorization_endpoint: "http://127.0.0.1/authorize", token_endpoint: "http://127.0.0.1/token", userinfo_endpoint: "http://127.0.0.1/userinfo" })
        : new Response("not found", { status: 404 }) })
    operator = `f3d-ops-${hex}@noovoleum.example`, auditor = `f3d-audit-${hex}@noovoleum.example`, readerless = `f3d-none-${hex}@noovoleum.example`
    operatorId = await cli("user", operator, "F3D Operator")
    auditorId = await cli("user", auditor, "F3D Auditor")
    readerlessId = await cli("user", readerless, "F3D Readerless")
    pin = await ORG("noovoleum")
    ceilingRows = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    await cli("ceiling", "noovoleum", JSON.stringify({ "*": ["*"] }))
    for (const [id, role] of [[operatorId, "platform_security"], [auditorId, "platform_auditor"]] as const)
      await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`, [randomUUID(), pin, id, role])
    const spawn = (portN: number, ssoEnv: Record<string, string>) => {
      const pinned: Record<string, string | undefined> = { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(portN),
        AUTH_EMAIL_FROM: "noreply@auth.test", SSO_EMAIL_DOMAINS: [...env2].reverse().join(",") /* deliberately unsorted: the boot list is normalized at load (E1) */, AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses!.port}`,
        AWS_ENDPOINT_URL: `http://127.0.0.1:${ses!.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false", AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" }
      // SSO provider variables are pinned by absence: a set-but-empty variable counts as environment configuration.
      for (const k of ["ZITADEL_ISSUER", "ZITADEL_CLIENT_ID", "ZITADEL_CLIENT_SECRET", "AUTHENTIK_ISSUER", "AUTHENTIK_CLIENT_ID", "AUTHENTIK_CLIENT_SECRET"]) delete pinned[k]
      return spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...pinned, ...ssoEnv })
    }
    const ssoOn = { AUTHENTIK_ISSUER: `http://127.0.0.1:${up.port}`, AUTHENTIK_CLIENT_ID: "f3d-upstream", AUTHENTIK_CLIENT_SECRET: "f3d-upstream-secret" }
    const ssoOff = {}
    srv = spawn(port, ssoOn)
    offSrv = spawn(offPort, ssoOff)
    for (const b of [base, offBase]) await waitHealthy(b, "security settings server", [srv, offSrv])
    reqBase = base
    jar = await signIn(A_HOST, operator)
    auditorJar = await signIn(A_HOST, auditor)
    readerlessJar = await signIn(A_HOST, readerless)
  }, 120_000)
  afterAll(async () => {
    reqBase = BASE
    await stopServer(srv); await stopServer(offSrv); ses?.stop(true); up?.stop(true)
    const ceiling = Object.fromEntries([...new Set(ceilingRows.map((r) => r.resource))].map((resource) => [resource, ceilingRows.filter((r) => r.resource === resource).map((r) => r.action)]))
    await cli("ceiling", "noovoleum", JSON.stringify(ceiling))
    await qa(`delete from member where "organizationId"=$1 and "userId"=any($2::text[])`, [pin, [operatorId, auditorId]])
    await qa(`drop trigger if exists f3d_fail_audit on acl_audit; drop function if exists f3d_fail_audit()`).catch(() => {})
  })
  beforeEach(async () => {
    mail.length = 0
    await q(`delete from verification where starts_with(identifier,$1)`, ["noov:step-up-"])
    await qa(`delete from auth_settings`).catch(() => {})
  })
  /** One fresh mailed proof per use, so no test depends on another's leftover state. */
  const freshProof = async () => {
    // The send burst limiter (30 s per session) and budget count rows in the same verification table; clearing
    // them here keeps every test independent of timing, as the beforeEach cleanup does across tests.
    await q(`delete from verification where identifier=$1`, [`noov:step-up-send:${operatorId}`])
    expect((await send()).status).toBe(200)
    return mailedCode()
  }
  const rowOf = async (who: Jar, rowKey = key) => {
    const r = await getSettings(who)
    expect(r.status).toBe(200)
    const items = (await r.json()).items as Record<string, any>[]
    return Object.fromEntries(items.map((item) => [item.key, item]))[rowKey]
  }

  test("one table reports configured, effective, source, pending and when each setting applies", async () => {
    expect((await getSettings()).status).toBe(401)
    expect((await getSettings(readerlessJar)).status).toBe(403)
    // The proof pins its environment: SSO on the main server, off on the second one.
    expect((await (await req(A_HOST, "/v1/meta")).json()).sso).toBe(true)
    for (const who of [jar, auditorJar]) {
      const r = await getSettings(who)
      expect(r.status).toBe(200)
      const body = await r.json() as { items: Record<string, any>[]; readAt: string }
      expect(Date.parse(body.readAt)).toBeGreaterThan(0)
      const rows = Object.fromEntries(body.items.map((item) => [item.key, item]))
      expect(Object.keys(rows).sort()).toEqual(expect.arrayContaining(["issuer", "signin.password", "signin.passkeys", "signin.email_code", "signin.email_magic_link", "signin.sso", "signin.sso_provider", "signin.sso_email_domains", "signin.social_providers", "tokens.access_ttl_seconds", "tokens.refresh_ttl_seconds"]))
      expect(rows[key]).toMatchObject({ type: "domains", configured: env2, effective: env2, applies: "live", editable: true, pending: false, source: "environment" })
      expect(rows["signin.sso"]).toMatchObject({ configured: true, effective: true, source: "environment" })
      expect(rows["signin.sso_provider"]).toMatchObject({ configured: "authentik", effective: "authentik" })
      expect(rows["signin.email_code"]).toMatchObject({ configured: true, effective: true, applies: "restart", editable: false, source: "environment" })
      expect(rows["tokens.access_ttl_seconds"]).toMatchObject({ type: "duration", configured: 300, effective: 300, applies: "restart", editable: false, pending: false, source: "default" })
      expect(rows["tokens.refresh_ttl_seconds"]).toMatchObject({ configured: 30 * 24 * 3600, effective: 30 * 24 * 3600, applies: "restart", editable: false, source: "default" })
      expect(rows.issuer).toMatchObject({ configured: ISSUER, effective: ISSUER, applies: "restart", editable: false })
    }
    // N4: with SSO off the domains row is inactive, not editable, and its effective list is empty.
    const off = await offReq("/v1/engine/settings", { jar })
    expect(off.status).toBe(200)
    const offRows = Object.fromEntries(((await off.json()).items as Record<string, any>[]).map((item) => [item.key, item]))
    expect(offRows[key]).toMatchObject({ configured: env2, effective: [], editable: false, applies: "live", pending: false })
    expect(offRows[key].note).toBe("Inactive until SSO is enabled")
    expect(offRows["signin.sso"]).toMatchObject({ configured: false, effective: false, source: "default" })
    expect(offRows["signin.email_code"]).toMatchObject({ configured: true, source: "environment" })
    // Editing is refused where the stack cannot honour it.
    const inactive = await offPatch({ key, value: ["a.example"], expected: env2, method: "email", code: "000000" })
    expect([inactive.status, (await inactive.json()).code]).toEqual([409, "sso_disabled"])
  })

  test("editing SSO email domains is validated before step-up, applies live, and writes before/after audit", async () => {
    expect((await (await req(A_HOST, "/v1/meta")).json()).ssoDomains).toEqual(env2)
    const code = await freshProof()
    const before = env2

    const invalid = await patchSettings({ key, value: ["not a domain"], expected: before, method: "email", code })
    expect([invalid.status, (await invalid.json()).code]).toEqual([400, "invalid_setting_value"])
    // Validation happened before step-up: neither the issuance nor the shared attempt budget was spent.
    expect((await liveCode()).some((row) => row.value.endsWith(":0"))).toBe(true)
    expect(await attempts()).toEqual([])

    // A read-only actor gets exactly 403 forbidden: no mutation, no proof spent.
    const refused = await patchSettings({ key, value: ["nusantara.example"], expected: before, method: "email", code: "000000" }, auditorJar)
    expect([refused.status, (await refused.json()).code]).toEqual([403, "forbidden"])
    expect(await stored()).toEqual([])

    const after = ["noovoleum.example", "nusantara.example"]
    const written = await patchSettings({ key, value: [" Nusantara.EXAMPLE ", "noovoleum.example", "nusantara.example"], expected: before, method: "email", code })
    expect(written.status).toBe(200)
    expect(await liveCode()).toEqual([]) // the commit consumed the emailed proof
    expect((await (await req(A_HOST, "/v1/meta")).json()).ssoDomains).toEqual(after)
    expect((await stored())[0]?.value).toEqual(after)

    const row = await rowOf(jar)
    expect(row).toMatchObject({ configured: after, effective: after, applies: "live", editable: true, pending: false, source: "database" })
    const audit = await q<{ actor: string; what: string; detail: any }>(`select actor,what,detail from acl_audit where what='settings.updated' order by at desc limit 1`)
    expect(audit[0]?.actor).toBe(`user:${operatorId}`)
    expect(audit[0]?.detail).toMatchObject({ key, before, after })
  })

  test("proof discipline: missing, bad and replayed proofs are refused; a read-only key never spends a proof", async () => {
    const target = ["delta.example"]
    const code = await freshProof()
    // No proof at all.
    const missing = await patchSettings({ key, value: target, expected: env2 })
    expect([missing.status, (await missing.json()).code]).toEqual([403, "step_up_required"])
    expect(await attempts()).toEqual([]) // the editor's proofless preflight on Continue costs no attempt
    // A wrong proof, derived from the issued one so the random fixture can never issue it by chance.
    const wrong = String((Number(code[0]) + 1) % 10) + code.slice(1)
    const bad = await patchSettings({ key, value: target, expected: env2, method: "email", code: wrong })
    expect([bad.status, (await bad.json()).code]).toEqual([403, "step_up_failed"])
    expect(await stored()).toEqual([])
    // A read-only key with a valid, unspent proof: 400 invalid_setting, and the proof still works afterwards.
    const readonlyKey = await patchSettings({ key: "tokens.access_ttl_seconds", value: target, expected: env2, method: "email", code })
    expect([readonlyKey.status, (await readonlyKey.json()).code]).toEqual([400, "invalid_setting"])
    expect((await liveCode()).length).toBeGreaterThan(0)
    const written = await patchSettings({ key, value: target, expected: env2, method: "email", code })
    expect(written.status).toBe(200)
    // Replaying the consumed proof is refused and changes nothing.
    const replay = await patchSettings({ key, value: ["other.example"], expected: target, method: "email", code })
    expect([replay.status, (await replay.json()).code]).toEqual([403, "step_up_required"])
    expect((await stored())[0]?.value).toEqual(target)
  })

  test("a no-op write returns unchanged before step-up and needs no proof", async () => {
    const audits = () => q<{ n: number }>(`select count(*)::int n from acl_audit where what='settings.updated' and detail->>'key'=$1`, [key])
    const beforeCount = (await audits())[0]!.n
    // A read-only actor gets exactly 403 even for a no-op body: capability gates before any value is read.
    const auditorNoop = await patchSettings({ key, value: env2, expected: env2 }, auditorJar)
    expect([auditorNoop.status, (await auditorNoop.json()).code]).toEqual([403, "forbidden"])
    const r = await patchSettings({ key, value: ["staff.example", "noovoleum.example"], expected: env2 })
    expect([r.status, (await r.json()).unchanged]).toEqual([200, true])
    expect(await stored()).toEqual([]) // no row written for the environment value already in effect
    expect((await audits())[0]!.n).toBe(beforeCount)
    expect(await attempts()).toEqual([])
  })

  test("optimistic concurrency: a stale expected list conflicts and spends no proof", async () => {
    await seed(["noovoleum.example", "staff.example"])
    const first = await patchSettings({ key, value: ["alpha.example", "staff.example"], expected: ["noovoleum.example", "staff.example"], method: "email", code: await freshProof() })
    expect(first.status).toBe(200)
    const stale = await patchSettings({ key, value: ["beta.example"], expected: ["noovoleum.example", "staff.example"], method: "email", code: await freshProof() })
    expect(stale.status).toBe(409)
    const conflict = await stale.json()
    expect(conflict.code).toBe("setting_changed")
    expect(conflict.current).toEqual(["alpha.example", "staff.example"])
    // The conflict is decided before step-up: neither the shared attempt budget nor the proof was touched.
    expect(await attempts()).toEqual([])
    const live = await liveCode()
    expect(live.length).toBeGreaterThan(0)
    const written = await patchSettings({ key, value: ["beta.example"], expected: ["alpha.example", "staff.example"], method: "email", code: mailedCode() })
    expect(written.status).toBe(200)
    expect((await stored())[0]?.value).toEqual(["beta.example"])
  })

  test("a forced audit failure rolls back the setting write and the proof spend", async () => {
    let code = ""
    try {
      await qa(`create or replace function f3d_fail_audit() returns trigger language plpgsql as $$ begin raise exception 'f3d forced audit failure'; end $$`)
      await qa(`drop trigger if exists f3d_fail_audit on acl_audit`)
      await qa(`create trigger f3d_fail_audit before insert on acl_audit for each row execute function f3d_fail_audit()`)
      code = await freshProof()
      const r = await patchSettings({ key, value: ["gamma.example"], expected: env2, method: "email", code })
      expect(r.status).toBeGreaterThanOrEqual(500)
      expect(await stored()).toEqual([]) // the write rolled back
      expect((await liveCode()).length).toBeGreaterThan(0) // the spend rolled back with it
    } finally {
      await qa(`drop trigger if exists f3d_fail_audit on acl_audit`)
      await qa(`drop function if exists f3d_fail_audit()`)
    }
    const control = await patchSettings({ key, value: ["gamma.example"], expected: env2, method: "email", code })
    expect(control.status).toBe(200)
  })

  test("stored state fails closed: unknown keys and malformed values, while /v1/meta degrades only SSO", async () => {
    // Unknown key: the table refuses to project unknown state.
    await qa(`insert into auth_settings(key,value,updated_by) values('signin.unknown','["a.example"]','f3d-seed')`)
    expect((await getSettings(jar)).status).toBe(503)
    // /v1/meta reads only its own key, so the unknown row does not degrade it.
    const fine = await (await req(A_HOST, "/v1/meta")).json()
    expect(fine.sso).toBe(true)
    await qa(`delete from auth_settings where key='signin.unknown'`)

    // A malformed value at the SSO key: GET 503, and meta hides only SSO while email and social are unchanged.
    const healthy = await (await req(A_HOST, "/v1/meta")).json()
    await seed(["zz.example", "aa.example"]) // valid domains, but not the canonical sorted form
    expect((await getSettings(jar)).status).toBe(503)
    const degradedRes = await req(A_HOST, "/v1/meta")
    expect(degradedRes.status).toBe(200)
    const degraded = await degradedRes.json()
    expect(degraded.sso).toBe(false)
    expect(degraded.emailCode).toBe(healthy.emailCode)
    expect(degraded.social).toEqual(healthy.social)
    expect(degraded.accessTokenTtlSeconds).toBe(healthy.accessTokenTtlSeconds)
    await qa(`delete from auth_settings`)
    expect((await (await req(A_HOST, "/v1/meta")).json()).sso).toBe(true)
  })

  test("domain policy: ASCII-only, punycode A-labels canonical, wildcards and trailing dots rejected", async () => {
    const code = await freshProof()
    // Malformed A-labels must be refused on every Node line (Node 24's domainToASCII passes xn--a through unchanged).
    for (const value of [["bücher.example"], ["\u212a.example"], ["xn--"], ["xn--a.example"], ["xn--a-ecp.example"], ["example.xn--zz"], ["a.example."], ["\u00a0a.example"], ["127.0.0.1"], ["mail.10"], ["accounts.0x7f"], ["accounts.0x"]]) {
      const r = await patchSettings({ key, value, expected: env2, method: "email", code })
      expect([value, r.status, (await r.json()).code]).toEqual([value, 400, "invalid_setting_value"])
    }
    expect(await attempts()).toEqual([]) // every refusal happened before step-up
    const written = await patchSettings({ key, value: ["xn--bcher-kva.example", "example.xn--p1ai"], expected: env2, method: "email", code })
    expect(written.status).toBe(200)
    expect((await stored())[0]?.value).toEqual(["example.xn--p1ai", "xn--bcher-kva.example"])
  })

  test("an invalid SSO_EMAIL_DOMAINS boot list refuses to boot", async () => {
    // Env configuration fails closed like any other bad env: the server never starts serving.
    const badPort = await freePort()
    for (const domains of ["bücher.example", "xn--a.example", "\u00a0", "\u00a0staff.example"]) {
    const badEnv: Record<string, string> = { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(badPort), SSO_EMAIL_DOMAINS: domains,
      AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses!.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses!.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false", AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" }
    for (const k of ["ZITADEL_ISSUER", "ZITADEL_CLIENT_ID", "ZITADEL_CLIENT_SECRET", "AUTHENTIK_ISSUER", "AUTHENTIK_CLIENT_ID", "AUTHENTIK_CLIENT_SECRET"]) delete badEnv[k]
    const bad = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], badEnv)
    try {
      for (let n = 0; n < 50 && bad.exitCode === null; n++) await Bun.sleep(100)
      expect([domains, bad.exitCode === null ? "running" : bad.exitCode === 0 ? "exit 0" : "refused"]).toEqual([domains, "refused"])
      expect(await fetch(`http://127.0.0.1:${badPort}/healthz`).then((r) => r.ok).catch(() => false)).toBe(false)
    } finally { await stopServer(bad) }
    }
  })

  test("/v1/meta cannot hang on the domains read: a stalled read degrades to sso:false within two seconds", async () => {
    const healthy = await (await req(A_HOST, "/v1/meta")).json()
    const blocker = await db.connect()
    try {
      await blocker.query("begin")
      await blocker.query("lock table auth_settings in access exclusive mode")
      const started = Date.now()
      const r = await req(A_HOST, "/v1/meta", { signal: AbortSignal.timeout(5000) } as never)
      const elapsed = Date.now() - started
      expect(r.status).toBe(200)
      const meta = await r.json()
      expect(meta.sso).toBe(false)
      expect(meta.ssoDomains).toEqual([])
      expect(meta.emailCode).toBe(healthy.emailCode)
      expect(meta.social).toEqual(healthy.social)
      expect(meta.accessTokenTtlSeconds).toBe(healthy.accessTokenTtlSeconds)
      expect(elapsed).toBeLessThan(2000)
      // Isolation under overlap: keep discovery reads continuously blocked on the lock, and while a named discovery
      // backend is confirmed waiting, a sign-in-pool request completes well inside the 750 ms cancellation window.
      // (On a shared pool it would queue behind the stalled reads until they are cancelled.)
      const blockerPid0 = (await blocker.query<{ pid: number }>("select pg_backend_pid() pid")).rows[0]!.pid
      const discoveryWaiting = async () => (await q<{ n: number }>(`select count(*)::int n from pg_stat_activity
        where application_name='noov-discovery' and $1 = any(pg_blocking_pids(pid))`, [blockerPid0]))[0]!.n
      let stop = false
      // Observed at once (no unhandled rejection while the barrier polls) and always joined before the lock is released.
      // allSettled: a failed request is rethrown only after its siblings finish, so none outlives the lock.
      const metaLoop = (async () => { const out: boolean[] = []; while (!stop) {
        const batch = await Promise.allSettled([0, 1, 2].map(() => req(A_HOST, "/v1/meta", { signal: AbortSignal.timeout(5000) } as never).then((y) => y.json())))
        for (const x of batch) { if (x.status === "rejected") throw x.reason; out.push(x.value.sso) }
      } return out })().then((ok) => ({ ok }), (err: unknown) => ({ err }))
      try {
        let seen = 0
        for (let n = 0; n < 60 && !seen; n++) { seen = await discoveryWaiting(); if (!seen) await Bun.sleep(25) }
        expect(seen).toBeGreaterThan(0)
        const overlapStart = Date.now()
        expect((await req(A_HOST, "/v1/me", { jar, signal: AbortSignal.timeout(5000) } as never)).status).toBe(200)
        expect(Date.now() - overlapStart).toBeLessThan(400)
      } finally { stop = true; await metaLoop }
      const settledLoop = await metaLoop
      if ("err" in settledLoop) throw settledLoop.err
      const burst = settledLoop.ok
      expect(burst.length).toBeGreaterThan(0)
      expect(burst.every((sso) => sso === false)).toBe(true)
      // … are cancelled by PostgreSQL, not abandoned: nothing from the server still waits on the held lock …
      const blockerPid = (await blocker.query<{ pid: number }>("select pg_backend_pid() pid")).rows[0]!.pid
      let waiting = -1
      for (let n = 0; n < 40 && waiting !== 0; n++) {
        waiting = (await q<{ n: number }>(`select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))`, [blockerPid]))[0]!.n
        if (waiting) await Bun.sleep(50)
      }
      expect(waiting).toBe(0)
      // … and an unrelated DB-backed request still answers while the lock is held.
      const meNow = Date.now()
      expect((await req(A_HOST, "/v1/me", { jar, signal: AbortSignal.timeout(5000) } as never)).status).toBe(200)
      expect(Date.now() - meNow).toBeLessThan(2000)
    } finally { await blocker.query("rollback").catch(() => {}); blocker.release() }
    // The lock is gone: the read is healthy again.
    expect((await (await req(A_HOST, "/v1/meta")).json()).sso).toBe(true)
    // An idle discovery connection that dies (failover, maintenance restart) neither ends the process nor breaks
    // the next read: the pool drops it and opens a replacement.
    const idle = await q<{ pid: number }>(`select pid from pg_stat_activity where application_name='noov-discovery' and state='idle'`)
    expect(idle.length).toBeGreaterThan(0)
    for (const { pid } of idle) await q(`select pg_terminate_backend($1)`, [pid])
    await Bun.sleep(200)
    expect(srv!.exitCode).toBeNull()
    expect((await fetch(`${base}/healthz`)).ok).toBe(true)
    expect((await (await req(A_HOST, "/v1/meta")).json()).sso).toBe(true)
    expect((await q(`select pid from pg_stat_activity where application_name='noov-discovery' and pid <> all($1::int[])`, [idle.map((r) => r.pid)])).length).toBeGreaterThan(0)
  })

  /** Hold the ACL fence in a fixture transaction, start the PATCH, wait until that PATCH (and nothing else) is blocked
   *  on the fixture backend, let the fixture commit `winner`, and return the PATCH's response. The fence is always
   *  rolled back (or discarded) and the PATCH always settled, so a failure cannot strand a lock for later tests. */
  const raceUnderFence = async (winner: string[], patch: () => Promise<Response>) => {
    const fence = await db.connect()
    let settled: Promise<{ ok: Response } | { err: unknown }> | undefined
    try {
      await fence.query("begin")
      await fence.query("select set_config('noov.actor', 'test:fixture', true)")
      await fence.query("select revision from acl_revision where one for update")
      const fencePid = (await fence.query<{ pid: number }>("select pg_backend_pid() pid")).rows[0]!.pid
      settled = patch().then((ok) => ({ ok }), (err) => ({ err })) // observed at once: no unhandled rejection while we wait
      let blocked = false
      for (let n = 0; n < 100 && !blocked; n++) {
        blocked = (await q<{ n: number }>(`select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))`, [fencePid]))[0]!.n > 0
        if (!blocked) await Bun.sleep(50)
      }
      expect(blocked).toBe(true)
      // The concurrent operator's write, committed only now: it lands between the PATCH's unlocked and locked reads.
      await fence.query(`insert into auth_settings(key,value,updated_by) values($1,$2,'f3d-race') on conflict(key) do update set value=excluded.value`, [key, JSON.stringify(winner)])
      await fence.query("commit")
      const out = await settled
      if ("err" in out) throw out.err
      return out.ok
    } finally {
      const clean = await fence.query("rollback").then(() => true, () => false)
      fence.release(!clean)
      await settled
    }
  }
  const raceAudits = () => q<{ n: number }>(`select count(*)::int n from acl_audit where what='settings.updated' and detail->>'key'=$1`, [key])

  test("a concurrent same-edit race returns unchanged under the lock: no audit row, no proof spent", async () => {
    await seed(["aardvark.example"])
    const beforeCount = (await raceAudits())[0]!.n
    const code = await freshProof()
    const r = await raceUnderFence(["behemoth.example"], () => patchSettings({ key, value: ["behemoth.example"], expected: ["aardvark.example"], method: "email", code }))
    expect([r.status, (await r.json()).unchanged]).toEqual([200, true])
    expect((await raceAudits())[0]!.n).toBe(beforeCount) // no settings.updated row for the raced write
    expect((await stored())[0]?.value).toEqual(["behemoth.example"])
    // The proof was never spent: the same issuance still completes a real write.
    const written = await patchSettings({ key, value: ["caribou.example"], expected: ["behemoth.example"], method: "email", code })
    expect(written.status).toBe(200)
    expect((await stored())[0]?.value).toEqual(["caribou.example"])
  })

  test("a concurrent different-edit race conflicts under the lock: typed 409, no audit row, no proof spent", async () => {
    await seed(["aardvark.example"])
    const beforeCount = (await raceAudits())[0]!.n
    const code = await freshProof()
    const r = await raceUnderFence(["dingo.example"], () => patchSettings({ key, value: ["behemoth.example"], expected: ["aardvark.example"], method: "email", code }))
    const body = await r.json()
    expect([r.status, body.code, body.current]).toEqual([409, "setting_changed", ["dingo.example"]])
    expect((await raceAudits())[0]!.n).toBe(beforeCount)
    expect((await stored())[0]?.value).toEqual(["dingo.example"])
    const written = await patchSettings({ key, value: ["behemoth.example"], expected: ["dingo.example"], method: "email", code })
    expect(written.status).toBe(200)
    expect((await stored())[0]?.value).toEqual(["behemoth.example"])
  })
})

describe("F3B platform staff: platform roles, separation of duties, step-up and the owner invariant", () => {
  const hex = randomBytes(4).toString("hex"), host = new URL(ORIGIN).host
  let pin = "", operatorId = "", keeperId = "", operatorJar: Jar, ceiling: { resource: string; action: string }[] = []
  let otp: (period?: number) => string
  let savedOwners: { id: string; userId: string; role: string; createdAt: Date }[] = []
  let ceilingCaptured = false, ownerRestoreArmed = false
  const createdUsers = new Set<string>()
  const user = async (label: string) => {
    const email = `f3b-${hex}-${label}@noov.test`, id = await cli("user", email, `F3B ${label}`)
    createdUsers.add(id)
    return { email, id }
  }
  const roleOf = async (userId: string) => (await q<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [pin, userId]))[0]?.role ?? null
  const receipts = async () => (await q<{ n: number }>(`select count(*)::int n from acl_audit where what='staff.roles'`))[0]!.n
  const staff = (jar: Jar, id: string, body: unknown) => req(host, `/v1/engine/staff/${encodeURIComponent(id)}`, { jar, method: "PATCH", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const outcome = async (r: Response) => [r.status, (await r.json()).code]
  const used = new Set<string>()
  const fresh = async () => {
    const deadline = performance.now() + 65_000
    while (performance.now() < deadline) {
      const period = Math.floor(Date.now() / 30_000), code = otp(period)
      if (!used.has(code)) { used.add(code); return { method: "totp", code } }
      await Bun.sleep(Math.max(1, (period + 1) * 30_000 - Date.now()))
    }
    throw new Error("No fresh fixture TOTP within 65 seconds")
  }
  beforeAll(async () => {
    const capturedPin = await ORG("noovoleum")
    ceiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [capturedPin])
    savedOwners = await q(`select id,"userId",role,"createdAt" from member where "organizationId"=$1 and exists (select 1 from unnest(string_to_array(role,',')) r where r='platform_owner')`, [capturedPin])
    pin = capturedPin
    if (savedOwners.length) {
      await qaRepair(`delete from member where id=any($1)`, [savedOwners.map((r) => r.id)])
      ownerRestoreArmed = true
    }
    // Two owners: a usable keeper (passkey) and the operator, who proves itself with an authenticator.
    const keeper = await user("keeper")
    keeperId = keeper.id
    await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`, [randomUUID(), keeperId, randomUUID()])
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, keeperId])
    const operator = await user("operator")
    operatorId = operator.id
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), pin, operatorId])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:platform": ["read"], "auth:platform.staff": ["manage"] }))
    ceilingCaptured = true
    operatorJar = await signIn(host, operator.email)
    const write = (path: string, body: unknown) => req(host, path, { jar: operatorJar, method: "POST", headers: { ...json(0), origin: `http://${host}` }, body: JSON.stringify(body) })
    const enrolled = await write("/api/auth/two-factor/enable", { password: PW })
    expect(enrolled.status).toBe(200)
    const enrollment = await enrolled.json()
    const encoded = new URL(enrollment.totpURI).searchParams.get("secret")!
    const key = Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2)))
    otp = (period = Math.floor(Date.now() / 30_000)) => {
      const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
      const digest = createHmac("sha1", key).update(counter).digest()
      return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
    }
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await req(host, "/api/auth/two-factor/verify-totp", {
      jar: operatorJar, method: "POST", headers: { ...json(0), origin: `http://${host}`, "x-auth-enrollment": binding }, body: JSON.stringify({ code: otp() }),
    })
    expect(verified.status).toBe(200)
    const me = await (await req(host, "/v1/me", { jar: operatorJar })).json()
    expect([me.staffManage, me.mfaEnabled, me.authenticator]).toEqual([true, true, true])
  }, 120_000)
  afterAll(async () => {
    const errors: unknown[] = []
    const attempt = async (fn: () => Promise<unknown>) => { try { await fn() } catch (e) { errors.push(e) } }
    for (const id of createdUsers) for (const sql of [`delete from member where "userId"=$1`, `delete from "twoFactor" where "userId"=$1`, `delete from passkey where "userId"=$1`,
      `delete from account where "userId"=$1`, `delete from session where "userId"=$1`, `delete from "user" where id=$1`]) await attempt(() => qaRepair(sql, [id]))
    if (ceilingCaptured) await attempt(() => cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling, (r) => r.resource)).map(([key, rows]) => [key, rows!.map((r) => r.action)])))))
    for (const row of ownerRestoreArmed ? savedOwners : []) await attempt(() => qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,$5) on conflict(id) do nothing`, [row.id, pin, row.userId, row.role, row.createdAt]))
    if (errors.length) throw new AggregateError(errors, "F3B teardown failed")
  })

  test("invalid input is refused before step-up, then the same code grants a role with one audit row in the same transaction", async () => {
    const target = await user("granted")
    const proof = await fresh(), before = await receipts()
    // The operator is this group's only actor: its attempt counter row is read directly, before any accepted change clears it.
    const attempts = () => q<{ value: string; expiresAt: Date }>(`select value,"expiresAt" from verification where identifier=$1`, [`noov:step-up-attempt:${operatorId}`])
    const counter = await attempts(), outcomes: unknown[] = []
    for (const body of [{ roles: ["platform_root"] }, { roles: "platform_admin" }, { roles: ["platform_admin", "platform_admin"] },
      { roles: ["platform_developer"] }, { roles: ["platform_admin"], note: "x" }, { roles: ["platform_admin", 1] }]) {
      outcomes.push(await outcome(await staff(operatorJar, target.id, { ...body, ...proof })))
    }
    outcomes.push(await outcome(await staff(operatorJar, "not an id", { roles: [], ...proof })))
    expect(await attempts()).toEqual(counter)
    expect(outcomes).toEqual(Array(7).fill([400, "invalid_roles"]))
    expect([await roleOf(target.id), await receipts()]).toEqual([null, before])
    // The refusals spent neither the code nor an attempt: the same code still confirms the real change.
    const granted = await staff(operatorJar, target.id, { roles: ["platform_support", "platform_admin"], ...proof })
    expect(granted.status).toBe(200)
    expect(await roleOf(target.id)).toBe("platform_admin,platform_support")
    expect(await receipts()).toBe(before + 1)
    const [row] = await q(`select a.actor,a.detail, exists(select 1 from audit_event e where e.tbl='member' and e.op='INSERT'
      and e.xact::text::bigint % 4294967296 = a.xmin::text::bigint) same_xact from acl_audit a where a.what='staff.roles' and a.detail->>'userId'=$1`, [target.id])
    expect(row).toMatchObject({ actor: `user:${operatorId}`, same_xact: true, detail: { orgId: pin, userId: target.id, previousRoles: [], roles: ["platform_admin", "platform_support"] } })
    const list = await req(host, "/v1/engine/staff", { jar: operatorJar })
    expect(list.status).toBe(200)
    const body = await list.json()
    expect(body.items.find((i: { id: string }) => i.id === target.id)).toMatchObject({ roles: ["platform_admin", "platform_support"], suspended: false })
    expect([body.owners, body.usable_owners]).toEqual([2, 2])
  }, 120_000)

  test("a role change without step-up is refused and changes nothing", async () => {
    const target = await user("no-step-up"), before = await receipts()
    expect(await outcome(await staff(operatorJar, target.id, { roles: ["platform_support"] }))).toEqual([403, "step_up_required"])
    expect(await outcome(await staff(operatorJar, target.id, { roles: ["platform_support"], method: "totp", code: "12345" }))).toEqual([403, "step_up_required"])
    expect([await roleOf(target.id), await receipts()]).toEqual([null, before])
  }, 60_000)

  test("nobody grants themselves a role", async () => {
    const before = await receipts()
    expect(await outcome(await staff(operatorJar, operatorId, { roles: ["platform_owner", "platform_security"], ...await fresh() }))).toEqual([403, "self_grant"])
    expect(await outcome(await staff(operatorJar, operatorId, { roles: ["platform_owner"] }))).toEqual([403, "self_grant"])
    expect([await roleOf(operatorId), await receipts()]).toEqual(["platform_owner", before])
  }, 90_000)

  test("owner and security are refused together while two or more owners remain; a third owner needs approval", async () => {
    const before = await receipts(), plain = await user("security")
    // The keeper is an owner and there are two: adding security to it is refused, before any code is asked for.
    expect(await outcome(await staff(operatorJar, keeperId, { roles: ["platform_owner", "platform_security"] }))).toEqual([409, "separation_of_duties"])
    expect(await outcome(await staff(operatorJar, plain.id, { roles: ["platform_owner", "platform_security"] }))).toEqual([409, "owner_approval_required"])
    expect(await outcome(await staff(operatorJar, plain.id, { roles: ["platform_owner"] }))).toEqual([409, "owner_approval_required"])
    expect([await roleOf(keeperId), await roleOf(plain.id), await receipts()]).toEqual(["platform_owner", null, before])
    // Security alone, on someone who is not an owner, is allowed.
    expect((await staff(operatorJar, plain.id, { roles: ["platform_security"], ...await fresh() })).status).toBe(200)
    expect([await roleOf(plain.id), await receipts()]).toEqual(["platform_security", before + 1])
  }, 120_000)

  test("a reader without auth:platform.staff:manage sees the list but no write flag, and its writes get 403", async () => {
    const auditor = await user("auditor"), outsider = await user("outsider"), target = await user("reader-target")
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_auditor',now())`, [randomUUID(), pin, auditor.id])
    const jar = await signIn(host, auditor.email), before = await receipts()
    const me = await (await req(host, "/v1/me", { jar })).json()
    expect(me.staffManage).toBe(false)
    expect((await req(host, "/v1/engine/staff", { jar })).status).toBe(200)
    expect(await outcome(await staff(jar, target.id, { roles: ["platform_support"], method: "totp", code: "123456" }))).toEqual([403, "forbidden"])
    expect(await outcome(await staff(jar, target.id, { roles: ["platform_support"] }))).toEqual([403, "forbidden"])
    const out = await signIn(host, outsider.email)
    expect(await outcome(await req(host, "/v1/engine/staff", { jar: out }))).toEqual([403, "forbidden"])
    expect([await roleOf(target.id), await receipts()]).toEqual([null, before])
  }, 60_000)

  /** The keeper steps down for one proof, leaving the operator the sole owner with `role`; `finally` restores both. */
  const soleOwner = async (role: string, f: () => Promise<void>) => {
    try {
      await qa(`update member set role='platform_auditor' where "organizationId"=$1 and "userId"=$2`, [pin, keeperId])
      await qa(`update member set role=$3 where "organizationId"=$1 and "userId"=$2`, [pin, operatorId, role])
      await f()
    } finally {
      await qaRepair(`update member set role='platform_owner' where "organizationId"=$1 and "userId"=any($2)`, [pin, [keeperId, operatorId]])
    }
  }

  test("a sole owner holding security drops it, then adds a second owner alone; the alert reaches every owner", async () => {
    const at = await freePort(), base = `http://127.0.0.1:${at}`, mails: { to: string[]; subject: string; text: string }[] = []
    const ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } } }
      mails.push({ to: b.Destination.ToAddresses, subject: b.Content.Simple.Subject.Data, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    const own = spawnServer([NODE, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(at),
      AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "" })
    const second = await user("second-owner"), operatorEmail = `f3b-${hex}-operator@noov.test`
    const was = reqBase
    try {
      await waitHealthy(base, "the F3B alert server", own)
      reqBase = base
      expect((await (await req(host, "/v1/meta")).json()).emailCode).toBe(true)
      await soleOwner("platform_owner,platform_security", async () => {
        const before = await receipts()
        // Adding to oneself stays refused, before any code is asked for; so does a change that removes nothing.
        expect(await outcome(await staff(operatorJar, operatorId, { roles: ["platform_owner", "platform_security", "platform_admin"] }))).toEqual([403, "self_grant"])
        expect(await outcome(await staff(operatorJar, operatorId, { roles: ["platform_owner", "platform_security"] }))).toEqual([403, "self_grant"])
        // Swapping one role for another is still an add: dropping something does not license it.
        expect(await outcome(await staff(operatorJar, operatorId, { roles: ["platform_owner", "platform_admin"] }))).toEqual([403, "self_grant"])
        // While both roles sit on the sole owner, a second owner is refused (two owners, one holding both).
        expect(await outcome(await staff(operatorJar, second.id, { roles: ["platform_owner"] }))).toEqual([409, "separation_of_duties"])
        // Removing one's own owner role as the sole owner is a removal, so it reaches the owner invariant, which refuses it.
        const proof = await fresh()
        expect(await outcome(await staff(operatorJar, operatorId, { roles: ["platform_security"], ...proof }))).toEqual([409, "owner_invariant"])
        expect([await roleOf(operatorId), await receipts()]).toEqual(["platform_owner,platform_security", before])
        // The refusal rolled back, so the same code confirms the supported path: drop security, then add the second owner.
        expect((await staff(operatorJar, operatorId, { roles: ["platform_owner"], ...proof })).status).toBe(200)
        expect([await roleOf(operatorId), await receipts()]).toEqual(["platform_owner", before + 1])
        expect(mails).toEqual([])
        expect((await staff(operatorJar, second.id, { roles: ["platform_owner"], ...await fresh() })).status).toBe(200)
        expect([await roleOf(second.id), await receipts()]).toEqual(["platform_owner", before + 2])
        for (let n = 0; mails.length < 2 && n < 100; n++) await Bun.sleep(50)
        expect(mails.map((m) => m.to[0]).sort()).toEqual([operatorEmail, second.email].sort())
        for (const m of mails) {
          expect(m.subject).toBe("A second Noovoleum platform owner was added")
          expect(m.text).toContain(`F3B operator added F3B second-owner (${second.email}) as a platform owner.`)
        }
        const rows = await q(`select actor,detail from acl_audit where what='staff.roles' and detail->>'userId'=any($1) order by at desc`, [[second.id, operatorId]])
        expect(rows.map((r) => [r.actor, r.detail.userId, r.detail.previousRoles, r.detail.roles])).toEqual([
          [`user:${operatorId}`, second.id, [], ["platform_owner"]],
          [`user:${operatorId}`, operatorId, ["platform_owner", "platform_security"], ["platform_owner"]]])
      })
    } finally {
      await qaRepair(`delete from member where "organizationId"=$1 and "userId"=$2`, [pin, second.id])
      reqBase = was
      await stopServer(own)
      ses.stop(true)
    }
  }, 180_000)

  test("the transaction rechecks separation of duties: a change that turns illegal after its preflight is refused", async () => {
    const target = await user("raced")
    await soleOwner("platform_owner", async () => {
      const before = await receipts(), proof = await fresh()
      // Hold the ACL fence: the request passes its read-only preflight (one owner, nobody holds both), then waits on the lock.
      const fence = await db.connect()
      let pending: Promise<Response> | undefined
      try {
        await fence.query("begin")
        await fence.query(`select revision from acl_revision where one for update`)
        const { rows: [{ pid }] } = await fence.query("select pg_backend_pid() pid")
        pending = staff(operatorJar, target.id, { roles: ["platform_owner"], ...proof })
        for (let n = 0; !(await q(`select 1 from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid))`, [pid])).length; n++) {
          if (n > 2000) throw new Error("the role change never waited for the ACL fence")
          await Bun.sleep(5)
        }
        // Meanwhile the sole owner gains security, which is legal alone and makes the second owner illegal.
        await fence.query("select set_config('noov.actor', 'test:fixture', true)")
        await fence.query(`update member set role='platform_owner,platform_security' where "organizationId"=$1 and "userId"=$2`, [pin, operatorId])
        await fence.query("commit")
        expect(await outcome(await pending!)).toEqual([409, "separation_of_duties"])
        expect([await roleOf(target.id), await roleOf(operatorId), await receipts()]).toEqual([null, "platform_owner,platform_security", before])
      } finally {
        await fence.query("rollback").catch(() => {}) // no-op after the commit; releases the fence when a step before it threw
        fence.release()
        await pending?.catch(() => {}) // a request freed by the rollback must finish before its target is deleted
        await qaRepair(`delete from member where "organizationId"=$1 and "userId"=$2`, [pin, target.id])
      }
    })
  }, 120_000)

  // Last: it leaves the operator without a usable second factor.
  test("removing the last usable owner is refused by the F2a invariant inside the change's transaction", async () => {
    // The operator keeps its authenticator (it can still step up) but loses its password sign-in, so the F2a predicate
    // no longer counts it as usable; the keeper is then the last usable owner.
    await qaRepair(`delete from account where "userId"=$1 and "providerId"='credential'`, [operatorId])
    expect((await q(`select owners,usable from noov_count_platform_owners($1)`, [pin]))[0]).toEqual({ owners: 2, usable: 1 })
    const before = await receipts()
    expect(await outcome(await staff(operatorJar, keeperId, { roles: [], ...await fresh() }))).toEqual([409, "owner_invariant"])
    expect([await roleOf(keeperId), await receipts()]).toEqual(["platform_owner", before])
  }, 90_000)
})

describe("F3E system keys", () => {
  let port = 0, base = ""
  const imageSha = `sha256:${"f3e5".repeat(16)}`
  const hex = randomBytes(4).toString("hex")
  let srv: ReturnType<typeof Bun.spawn> | undefined
  let operatorId = "", readerId = "", outsiderId = "", pin = ""
  let jar: Jar, readerJar: Jar, outsiderJar: Jar
  let ceiling: { resource: string; action: string }[] = []
  const onBase = async <A>(f: () => Promise<A>): Promise<A> => { const was = reqBase; reqBase = base; try { return await f() } finally { reqBase = was } }
  const call = (path: string, method = "GET", body?: unknown, who: Jar = jar) => req(A_HOST, path, {
    method, jar: who, headers: { ...json(0), origin: ORIGIN }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const keyCount = async () => Number((await q<{ n: number }>(`select (select count(*) from signing_key)+(select count(*) from signing_key_rsa) n`))[0]!.n)
  beforeAll(async () => {
    port = await freePort(), base = `http://127.0.0.1:${port}`
    operatorId = await cli("user", `f3e-operator-${hex}@noovoleum.test`, "Raisal System Operator")
    readerId = await cli("user", `f3e-reader-${hex}@noovoleum.test`, "Devi System Reader")
    outsiderId = await cli("user", `f3e-outsider-${hex}@noovoleum.test`, "Budi Outside Operator")
    pin = await ORG("noovoleum")
    ceiling = await q<{ resource: string; action: string }>(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values
      ($1,$2,$3,'platform_security',now()),($4,$2,$5,'platform_auditor',now())`, [randomUUID(), pin, operatorId, randomUUID(), readerId])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:system": ["read", "manage"] }))
    srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port), IMAGE_SHA: imageSha, AUTH_EMAIL_FROM: "" })
    try {
      await waitHealthy(`${base}`, "F3E system server", srv)
      await onBase(async () => {
        jar = await signIn(A_HOST, `f3e-operator-${hex}@noovoleum.test`)
        readerJar = await signIn(A_HOST, `f3e-reader-${hex}@noovoleum.test`)
        outsiderJar = await signIn(A_HOST, `f3e-outsider-${hex}@noovoleum.test`)
      })
    } catch (e) { await stopServer(srv); throw e }
  }, 120_000)
  afterAll(async () => {
    await stopServer(srv)
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(ceiling, (r) => r.resource)).map(([key, rows]) => [key, rows!.map((r) => r.action)]))))
    const users = [operatorId, readerId, outsiderId].filter(Boolean)
    for (const sql of [`delete from member where "userId"=any($1)`, `delete from "twoFactor" where "userId"=any($1)`, `delete from passkey where "userId"=any($1)`,
      `delete from account where "userId"=any($1)`, `delete from session where "userId"=any($1)`, `delete from "user" where id=any($1)`]) await qa(sql, [users])
  })

  test("system read is capability-gated and reports public keys, image SHA and migration version without private material", async () => {
    await onBase(async () => {
      expect((await call("/v1/engine/system", "GET", undefined, outsiderJar)).status).toBe(403)
      expect((await req(A_HOST, "/v1/engine/system")).status).toBe(401)
      for (const who of [jar, readerJar]) {
        const r = await call("/v1/engine/system", "GET", undefined, who)
        expect(r.status).toBe(200)
        const body = await r.json() as any
        expect(body.image_sha).toBe(imageSha)
        expect(body.migration_version).toBe((await q<{ version: number }>(`select version from noov_schema_version where one`))[0]!.version)
        expect(Date.parse(body.checked_at)).toBeGreaterThan(0)
        expect(body.keys.length).toBeGreaterThan(0)
        expect(body.keys).toEqual(expect.arrayContaining([expect.objectContaining({ alg: "ES256" }), expect.objectContaining({ alg: "RS256" })]))
        for (const key of body.keys) {
          expect(key).toMatchObject({ alg: expect.stringMatching(/^(ES256|RS256)$/), kid: expect.any(String), not_before: expect.any(String), created_at: expect.any(String), age_seconds: expect.any(Number), eligible: expect.any(Boolean) })
          expect(key).not.toHaveProperty("private_jwk")
          expect(JSON.stringify(key)).not.toMatch(/"d"|"private_jwk"/)
        }
      }
    })
  })

  test("the console has no direct key-write route: an unregistered system key path gets 404 and no key is added", async () => {
    await onBase(async () => {
      const before = await keyCount()
      for (const body of [{ alg: "ES256", method: "totp", code: "000000" }, { alg: "RS256" }]) {
        const r = await call("/v1/engine/system/keys", "POST", body)
        expect([r.status, (await r.json()).code]).toEqual([404, "not_found"])
      }
      expect(await keyCount()).toBe(before)
    })
  })

  test("review B1 holds: the runtime role cannot write signing keys and no runtime key-write function exists after migrate", async () => {
    await cli("migrate")
    expect(await q(`select p.oid::regprocedure::text fn from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='noov_write_signing_key'`)).toEqual([])
    expect(await q(`select has_table_privilege($1,'signing_key','INSERT') es, has_table_privilege($1,'signing_key_rsa','INSERT') rsa,
      exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef
        and has_function_privilege($1, p.oid, 'EXECUTE') and p.prosrc ~* 'signing_key') definer`, [APP_ROLE]))
      .toEqual([{ es: false, rsa: false, definer: false }])
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    const kid = randomUUID()
    try {
      const before = await keyCount()
      for (const t of ["signing_key", "signing_key_rsa"]) {
        const c = await app.connect()
        try {
          await c.query("begin")
          await c.query(`select set_config('noov.actor','user:f3e-runtime',true)`)
          await expect(c.query(`insert into ${t} (kid, public_jwk, private_jwk, not_before) values ($1, $2, 'x', now() + interval '1 day')`,
            [kid, JSON.stringify({ kid })])).rejects.toThrow(/permission denied|only the migration role/)
        } finally { await c.query("rollback").catch(() => undefined); c.release() }
      }
      expect(await keyCount()).toBe(before)
    } finally { await app.end() }
  })

  test("a database without noov_schema_version reads migration_version null, not a failed read", async () => {
    const [saved] = await q<{ version: number }>(`select version from noov_schema_version where one`)
    try {
      await qaRepair(`drop table noov_schema_version`)
      await onBase(async () => {
        const r = await call("/v1/engine/system")
        expect(r.status).toBe(200)
        const body = await r.json() as any
        expect(body.migration_version).toBeNull()
        expect(body.keys.length).toBeGreaterThan(0)
      })
    } finally { await cli("migrate") }
    expect(await q(`select version from noov_schema_version where one`)).toEqual([{ version: saved!.version }])
  })
})

describe("F4B audit pseudonymous", () => {
  const host = new URL(ORIGIN).host
  const fixture = () => randomBytes(6).toString("hex")
  const ceilingJson = (rows: { resource: string; action: string }[]) =>
    JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r.resource)).map(([r, rs]) => [r, rs!.map((x) => x.action)])))
  const receipt = async (what: string, key: "orgId" | "userId", id: string) => (await q<{ id: string; actor: string; detail: Record<string, unknown> }>(
    `select id::text,actor,detail from acl_audit where what=$1 and detail->>$2=$3 order by acl_audit.id desc limit 1`, [what, key, id]))[0]!

  const enrollTotp = async (jar: Jar) => {
    const headers = { ...json(0), origin: `http://${host}` }
    const factor = await req(host, "/api/auth/two-factor/enable", { method: "POST", jar, headers, body: JSON.stringify({ password: PW }) })
    expect(factor.status).toBe(200)
    const enrollment = await factor.json() as { totpURI: string; backupCodes: string[] }
    const key = new URL(enrollment.totpURI).searchParams.get("secret")!
    const { base32 } = await import("@better-auth/utils/base32")
    const { createOTP } = await import("@better-auth/utils/otp")
    const code = await createOTP(base32.decode(key)).totp()
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    expect((await req(host, "/api/auth/two-factor/verify-totp", { method: "POST", jar, headers: { ...headers, "x-auth-enrollment": binding }, body: JSON.stringify({ code }) })).status).toBe(200)
    return code
  }

  test("native membership stores the subject ID and keeps email in the erasable sidecar", async () => {
    const email = `f4b-devi-${fixture()}@noovoleum.test`
    const userId = await cli("user", email, "Devi")
    await cli("member", "noovoleum", email, "platform_auditor")
    const row = await receipt("member.add", "userId", userId)
    expect(row.detail).toEqual({ userId, orgId: await ORG("noovoleum"), role: "platform_auditor" })
    expect(await q(`select user_id, pii from acl_audit_pii where audit_id=$1`, [row.id])).toEqual([{ user_id: userId, pii: { email } }])
  }, 60_000)

  test("ACL ceiling records the actor ID without storing the actor email on the audit row", async () => {
    const tag = fixture(), email = `f4b-raisal-${tag}@noovoleum.test`
    const userId = await cli("user", email, "Raisal")
    await cli("member", "noovoleum", email, "platform_admin")
    const orgId = await cli("org", `f4bnus${tag}`, "Nusantara Energi", email)
    const pin = await ORG("noovoleum")
    const saved = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org.ceiling": ["manage"] }))
      const jar = await signIn(host, email)
      const permissions = { "nexus:box": ["read"] }
      const r = await req(host, `/v1/orgs/${orgId}/ceiling`, { method: "PUT", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ permissions }) })
      expect(r.status).toBe(200)
      const row = await receipt("ceiling", "orgId", orgId)
      expect(row.actor).toBe(`user:${userId}`)
      expect(row.detail).toEqual({ orgId, permissions })
      expect(await q(`select user_id, pii from acl_audit_pii where audit_id=$1`, [row.id])).toEqual([{ user_id: userId, pii: { email } }])
    } finally { await cli("ceiling", "noovoleum", ceilingJson(saved)) }
  }, 60_000)

  test("engine session end stores IDs and separates the session IP", async () => {
    const tag = fixture(), email = `f4b-session-sari-${tag}@noovoleum.test`, targetEmail = `f4b-session-budi-${tag}@bangchak.test`
    const actorId = await cli("user", email, "Sari"), userId = await cli("user", targetEmail, "Budi")
    await cli("member", "noovoleum", email, "platform_security")
    const pin = await ORG("noovoleum")
    const saved = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:session": ["revoke"] }))
      const operator = await signIn(host, email), target = await signIn(host, targetEmail)
      const signedIn = await req(host, "/api/auth/get-session", { jar: target })
      expect(signedIn.status).toBe(200)
      const sessionId = (await signedIn.json()).session.id as string
      const ip = "203.0.113.79"
      await qa(`update session set "ipAddress"=$2 where id=$1`, [sessionId, ip])
      const code = await enrollTotp(operator)
      const r = await req(host, `/v1/engine/sessions/${sessionId}/end`, { method: "POST", jar: operator,
        headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ method: "totp", code }) })
      expect(r.status).toBe(200)
      for (const what of ["session.end_requested", "session.ended"]) {
        const row = await receipt(what, "userId", userId)
        expect(row).toMatchObject({ actor: `user:${actorId}`, detail: { userId, sessionId, apps: [] } })
        expect(row.detail).not.toHaveProperty("ip")
        expect(await q(`select user_id, pii from acl_audit_pii where audit_id=$1`, [row.id])).toEqual([{ user_id: userId, pii: { ip } }])
      }
    } finally { await cli("ceiling", "noovoleum", ceilingJson(saved)) }
  }, 60_000)

  test("bootstrap stores the first owner's email and name only in the sidecar", async () => {
    const database = `f4b_setup_${fixture()}`
    const url = new URL(DB); url.pathname = `/${database}`
    const setupPort = await freePort(), publicPort = await freePort(), publicBase = `http://127.0.0.1:${publicPort}`
    const installer = `http://127.0.0.1:${setupPort}`
    const setup = { BETTER_AUTH_URL: publicBase, ISSUER: `${publicBase}/api/auth`, PORT: String(publicPort), SETUP_PORT: String(setupPort),
      ALLOWED_HOSTS: `127.0.0.1:${publicPort}`, COOKIE_DOMAIN: "", TRUSTED_ORIGINS: publicBase,
      BOOTSTRAP_EMAIL: "", AUTH_EMAIL_FROM: "", AUTHENTIK_ISSUER: "", ZITADEL_ISSUER: "" }
    await db.query(`create database ${database}`)
    const copy = new pg.Pool({ connectionString: url.href })
    let runtime: ReturnType<typeof Bun.spawn> | undefined
    try {
      await sh([NODE, "dist/server/server/cli.js", "migrate"], { ...setup, DATABASE_URL: url.href, RUN_MIGRATIONS: "1" })
      runtime = spawnServer([NODE, "dist/server/server/main.js"], { ...env, ...setup, DATABASE_URL: appUrl().replace(/\/[^/]+$/, `/${database}`), RUN_MIGRATIONS: "0" })
      await waitHealthy(publicBase, "bootstrap fixture", runtime, { tries: 100, every: 50 })
      const email = `f4b-raisal-${fixture()}@noovoleum.test`, name = "Raisal Wardana"
      const r = await fetch(`${installer}/v1/setup`, { method: "POST", headers: { ...json(0), origin: installer }, body: JSON.stringify({ email, name, password: PW }) })
      expect(r.status).toBe(201)
      const { rows: [user] } = await copy.query(`select id from "user" where email=$1`, [email])
      const { rows: [row] } = await copy.query(`select id::text,actor,detail from acl_audit where what='bootstrap-owner'`)
      expect(row).toMatchObject({ actor: "system:installation", detail: { userId: user.id } })
      expect(Object.keys(row.detail).sort()).toEqual(["orgId", "userId"])
      expect((await copy.query(`select user_id,pii from acl_audit_pii where audit_id=$1`, [row.id])).rows).toEqual([{ user_id: user.id, pii: { email, name } }])
    } finally {
      await stopServer(runtime)
      await copy.end()
      await db.query(`drop database ${database}`)
    }
  }, 60_000)

  test("migrate rehearses twice on a disposable copy with the pre-split schema", async () => {
    const database = `f4b_upgrade_${fixture()}`
    const url = new URL(DB); url.pathname = `/${database}`
    const migrate = () => sh([NODE, "dist/server/server/cli.js", "migrate"], { DATABASE_URL: url.href, RUN_MIGRATIONS: "1" })
    await db.query(`create database ${database}`)
    const copy = new pg.Pool({ connectionString: url.href })
    try {
      await migrate()
      // Pin the pre-split DDL from 4ca0ed8, including the identity and append-only trigger.
      await copy.query(`drop table if exists acl_audit_pii; drop table acl_audit;
        create table acl_audit (at timestamptz not null default now(), actor text not null, what text not null, detail jsonb);
        alter table acl_audit add column id bigint generated always as identity;
        create unique index acl_audit_id_key on acl_audit(id);
        create index acl_audit_at_id_idx on acl_audit(at desc, id desc);
        create index acl_audit_org_at_id_idx on acl_audit((detail->>'orgId'), at desc, id desc);
        create trigger noov_audit_immutable before update or delete or truncate on acl_audit for each statement execute function noov_audit_immutable();`)
      const pii = { email: "legacy-sari@noovoleum.test", ip: "2001:db8::7", name: "Sari" }
      const { rows: [old] } = await copy.query(`insert into acl_audit(actor,what,detail) values('system:installation','bootstrap-owner',$1) returning id::text, at::text`,
        [JSON.stringify({ ...pii, userId: "sari-legacy", orgId: "legacy-org" })])
      for (let i = 0; i < 2; i++) {
        expect(await migrate()).toBe("ok")
        expect((await copy.query(`select id::text, at::text, actor, what, detail from acl_audit where what<>'audit.split'`)).rows).toEqual([
          { ...old, actor: "system:installation", what: "bootstrap-owner", detail: { userId: "sari-legacy", orgId: "legacy-org" } },
        ])
        // R-pr85 m5: the one-way rewrite is dated by one ids-only receipt, written once.
        expect((await copy.query(`select actor, detail from acl_audit where what='audit.split'`)).rows).toEqual([{ actor: "system:migration", detail: { rows: 1 } }])
        expect((await copy.query(`select audit_id::text,user_id,pii from acl_audit_pii`)).rows).toEqual([
          { audit_id: old.id, user_id: "sari-legacy", pii },
        ])
      }
      await expect(copy.query(`update acl_audit set detail=null`)).rejects.toThrow("append-only")
      const app = new pg.Pool({ connectionString: appUrl().replace(/\/[^/]+$/, `/${database}`) })
      try {
        await expect(app.query(`insert into acl_audit(actor,what,detail) values('system','boot','{}')`)).rejects.toThrow("must use the split format")
        await expect(app.query(`update acl_audit_pii set pii=null`)).rejects.toThrow("permission denied")
      } finally { await app.end() }
    } finally {
      await copy.end()
      await db.query(`drop database ${database}`)
    }
  }, 60_000)

  test("migrate scrubs historical records once, list and CSV enforce PII permissions, and legal hold blocks erasure", async () => {
    const tag = fixture(), email = `f4b-sari-${tag}@noovoleum.test`, subjectEmail = `f4b-budi-${tag}@bangchak.test`
    const actorId = await cli("user", email, "Sari"), userId = await cli("user", subjectEmail, "Budi Santoso")
    await cli("member", "noovoleum", email, "platform_security")
    const readerEmail = `f4b-devi-${tag}@noovoleum.test`
    await cli("user", readerEmail, "Devi")
    await cli("member", "noovoleum", readerEmail, "platform_auditor")
    const orgId = await cli("org", `f4bbang${tag}`, "Bangchak Partners", subjectEmail)
    const pin = await ORG("noovoleum")
    const saved = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    const ip = "203.0.113.49", name = "Budi Santoso", note = `not-allowlisted-${tag}`
    const detail = { orgId, userId, role: "member", email: subjectEmail, ip, name, note }
    const [row] = await qa(`insert into acl_audit(actor,what,detail) values($1,'member.add',$2) returning id::text`, [email, JSON.stringify(detail)])
    const readRow = () => q(`select actor,detail from acl_audit where id=$1`, [row.id])
    const list = (jar: Jar, extra = {}) => req(host, `/v1/audit?${new URLSearchParams({ action: "member.add", actor: `user:${actorId}`, ...extra })}`, { jar })
    try {
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"], "auth:audit.pii": ["read"] }))
      const security = await signIn(host, email), reader = await signIn(host, readerEmail)
      const before = await list(security, { actor: email })
      expect(before.status).toBe(200)
      expect((await before.json()).items.find((r: any) => r.detail.userId === userId)).toMatchObject({ actor: email, detail })
      await cli("migrate")
      expect(await readRow()).toEqual([{ actor: `user:${actorId}`, detail: { orgId, userId, role: "member" } }])
      const sidecar = () => q(`select slot,user_id,pii from acl_audit_pii where audit_id=$1 order by slot`, [row.id])
      const moved = [{ slot: "actor", user_id: actorId, pii: { email } }, { slot: "detail", user_id: userId, pii: { email: subjectEmail, ip, name } }]
      expect(await sidecar()).toEqual(moved)
      await cli("migrate")
      expect(await sidecar()).toEqual(moved)
      const visible = await list(security, { actor: email })
      expect(visible.status).toBe(200)
      expect((await visible.json()).items).toEqual([expect.objectContaining({ actor: email, detail: { orgId, userId, role: "member", email: subjectEmail, ip, name } })])
      const masked = await list(reader)
      expect(masked.status).toBe(200)
      expect((await masked.json()).items).toEqual([expect.objectContaining({ actor: "f***@noovoleum.test", detail: { orgId, userId, role: "member", email: "f***@bangchak.test", ip: "203.0.113.x", name: "[redacted]" } })])
      for (const actor of [email, ip]) {
        const forbidden = await list(reader, { actor })
        expect([forbidden.status, (await forbidden.json()).code]).toEqual([400, "invalid_filter"])
      }
      expect((await (await list(reader, { q: ip })).json()).items).toEqual([])
      expect((await (await list(security, { q: ip })).json()).items).toHaveLength(1)

      const code = await enrollTotp(security)
      // The real auditor role cannot export. An export-capable operator without the PII ceiling uses the same masker.
      const exportPath = `/v1/audit/export?${new URLSearchParams({ action: "member.add", actor: `user:${actorId}` })}`
      const exportRows = (jar: Jar) => req(host, exportPath, { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ method: "totp", code }) })
      expect((await exportRows(reader)).status).toBe(403)
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"] }))
      const exported = await exportRows(security)
      expect(exported.status).toBe(200)
      const csv = await exported.text()
      for (const redacted of ["f***@bangchak.test", "203.0.113.x", "[redacted]"]) expect(csv).toContain(redacted)
      for (const hidden of [email, subjectEmail, ip, name]) expect(csv.includes(hidden)).toBe(false)
      const [exportReceipt] = await q(`select id::text,detail from acl_audit where actor=$1 and what='audit.exported' order by acl_audit.id desc limit 1`, [`user:${actorId}`])
      expect(exportReceipt.detail).toEqual({ scope: "system", rows: 1, actionSet: true, actorSet: true, qSet: false, typeSet: false, classSet: false, subjectSet: false })
      expect(await q(`select 1 from acl_audit_pii where audit_id=$1`, [exportReceipt.id])).toEqual([])

      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"], "auth:audit.pii": ["read"] }))
      await qa(`update acl_audit_pii set legal_hold=true where audit_id=$1 and slot='detail'`, [row.id])
      await expect(cli("audit", "erase", "--user", userId)).rejects.toThrow("legal hold")
      expect(await sidecar()).toEqual(moved)
      await qa(`update acl_audit_pii set legal_hold=false where audit_id=$1 and slot='detail'`, [row.id])
      await cli("audit", "erase", "--user", userId)
      const erased = await list(security)
      expect(erased.status).toBe(200)
      expect((await erased.json()).items).toEqual([expect.objectContaining({ actor: email, detail: { orgId, userId, role: "member", piiErased: true } })])
      expect(await readRow()).toEqual([{ actor: `user:${actorId}`, detail: { orgId, userId, role: "member" } }])
      const erasure = await receipt("audit.pii_erased", "userId", userId)
      expect(erasure.detail).toEqual({ userId })
      expect(await q(`select 1 from acl_audit_pii where audit_id=$1`, [erasure.id])).toEqual([])
      expect(await sidecar()).toEqual([moved[0], { slot: "detail", user_id: userId, pii: null }])
    } finally { await cli("ceiling", "noovoleum", ceilingJson(saved)) }
  }, 120_000)

  test("erasure reaches an invitation address captured before the invitee was a user, and a hold on it still refuses", async () => {
    // R-pr85 M1: invitations to non-users are stored unlinked; erase by id must still find them by the user's address.
    const tag = fixture(), invitee = `f4b-Wulan-${tag}@Bangchak.test`, orgId = await ORG("noovoleum")
    const invite = async () => (await qa<{ id: string }>(`insert into acl_audit(actor,what,detail) values('system:cli','invitation.create',$1) returning id::text`,
      [JSON.stringify({ orgId, role: "member", email: invitee })]))[0]!.id
    const held = await invite(), free = await invite()
    await cli("migrate")
    const slots = () => q(`select audit_id::text,user_id,pii from acl_audit_pii where audit_id=any($1) order by acl_audit_pii.audit_id`, [[held, free]])
    expect(await slots()).toEqual([held, free].map((audit_id) => ({ audit_id, user_id: null, pii: { email: invitee } })))
    const userId = await cli("user", invitee.toLowerCase(), "Wulan")
    await qa(`update acl_audit_pii set legal_hold=true where audit_id=$1`, [held])
    await expect(cli("audit", "erase", "--user", userId)).rejects.toThrow("legal hold")
    expect(await slots()).toEqual([held, free].map((audit_id) => ({ audit_id, user_id: null, pii: { email: invitee } })))
    await qa(`update acl_audit_pii set legal_hold=false where audit_id=$1`, [held])
    await cli("audit", "erase", "--user", userId)
    expect(await slots()).toEqual([held, free].map((audit_id) => ({ audit_id, user_id: null, pii: null })))
    expect((await receipt("audit.pii_erased", "userId", userId)).detail).toEqual({ userId })
  }, 120_000)

  test("an older image's grant block cannot reopen sidecar PII to the runtime role", async () => {
    // R-pr85 M2: replay 4ca0ed8's grantRuntime sweep (DML on every table it does not know), then try as the runtime role.
    const tag = fixture(), email = `f4b-tari-${tag}@noovoleum.test`
    const userId = await cli("user", email, "Tari")
    await cli("member", "noovoleum", email, "platform_auditor")
    const row = await receipt("member.add", "userId", userId)
    await qa(`update acl_audit_pii set legal_hold=true where audit_id=$1`, [row.id])
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try {
      await db.query(`grant select, insert, update, delete on all tables in schema public to ${APP_ROLE}`)
      expect((await q(`select has_table_privilege($1,'acl_audit_pii','UPDATE') u, has_table_privilege($1,'acl_audit_pii','DELETE') d`, [APP_ROLE]))[0]).toEqual({ u: true, d: true })
      await expect(app.query(`update acl_audit_pii set legal_hold=false, pii=null where audit_id=$1`, [row.id])).rejects.toThrow("only the migration role may change acl_audit_pii")
      await expect(app.query(`delete from acl_audit_pii where audit_id=$1`, [row.id])).rejects.toThrow("only the migration role may change acl_audit_pii")
      expect(await q(`select legal_hold,pii from acl_audit_pii where audit_id=$1`, [row.id])).toEqual([{ legal_hold: true, pii: { email } }])
    } finally {
      await app.end()
      await cli("migrate") // current grantRuntime revokes the replayed grants again
      await qa(`update acl_audit_pii set legal_hold=false where audit_id=$1`, [row.id])
    }
    expect((await q(`select has_table_privilege($1,'acl_audit_pii','UPDATE') u`, [APP_ROLE]))[0]).toEqual({ u: false })
  }, 120_000)
})

describe("F5C last sign-in lock: one transaction per user", () => {
  const hex = randomBytes(4).toString("hex")
  const auth = (path: string, body: unknown, who: Jar) =>
    req(A_HOST, `/api/auth${path}`, { method: "POST", jar: who, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })
  const outcome = async (r: Response) => { const b = await r.json().catch(() => ({})); return [r.status, b.code ?? b.status ?? null] as const }
  /** A signed-in account that lost its password: the SSO / linked / passkey shape, with a live (fresh) session. */
  const passwordless = async (n: string) => {
    const email = `f5c-${hex}-${n}@noov.test`, id = await cli("user", email, `F5C ${n}`)
    const who = await signIn(A_HOST, email)
    await qa(`delete from account where "userId"=$1 and "providerId"='credential'`, [id])
    return { id, email, who }
  }
  const link = async (id: string) => {
    const account = randomUUID()
    await qa(`insert into account(id,"userId","providerId","accountId","createdAt","updatedAt") values($1,$2,'google',$3,now(),now())`, [account, id, `f5c-google-${account}`])
    return account
  }
  const passkey = async (id: string) => {
    const key = randomUUID()
    await qa(`insert into passkey(id,name,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'Fixture key','pk',$2,$3,0,'singleDevice',false,now())`, [key, id, key])
    return key
  }
  /** A server of its own on the same database (the email sender and providers are the caller's to configure). */
  const spawn = async (port: number, extra: Record<string, string>) => {
    const srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      AWS_REGION: "ap-southeast-1", AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "", ...extra })
    try { await waitHealthy(`http://127.0.0.1:${port}`, "server", srv) } catch (e) { await stopServer(srv); throw e }
    return srv
  }
  const left = async (id: string) => ({
    accounts: (await q(`select 1 from account where "userId"=$1`, [id])).length, passkeys: (await q(`select 1 from passkey where "userId"=$1`, [id])).length,
  })
  const dropUser = async (id: string) => { await qa(`delete from "user" where id=$1`, [id]) }
  // An int advisory key no `hashtext('signin:'||uuid)` produces (those are text hashes); the gate only exists for the test.
  const GATE_KEY = 5_120_035
  /** Hold every DELETE on account/passkey inside its transaction, past the app check, until `open()`. */
  const deleteGate = async () => {
    await q(`create or replace function noov_f5c_gate() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(${GATE_KEY}); return null; end $$`)
    for (const t of ["account", "passkey"]) await q(`create trigger noov_f5c_gate before delete on ${t} for each statement execute function noov_f5c_gate()`)
    const gate = await db.connect()
    let opened = false
    const open = async () => {
      if (opened) return
      opened = true
      await gate.query(`select pg_advisory_unlock(${GATE_KEY})`).catch(() => {})
      gate.release()
    }
    try {
      await gate.query(`select pg_advisory_lock(${GATE_KEY})`)
      return { open, drop: async () => {
        await open()
        for (const t of ["account", "passkey"]) await q(`drop trigger if exists noov_f5c_gate on ${t}`)
        await q(`drop function if exists noov_f5c_gate()`)
      } }
    } catch (e) { await open(); throw e }
  }
  /** Wait until both removals are inside a lock wait: the gated delete, and — once the fix is in — the other request on the
   *  per-user advisory lock the first holds. On the base both delete statements wait on the gate, each having passed its check. */
  const bothWaiting = async () => {
    for (let n = 0; n < 240; n++) {
      const [row] = await q<{ n: number }>(`select count(*)::int n from pg_stat_activity where datname=current_database()
        and wait_event_type='Lock' and (query ilike 'delete from %' or query ilike '%pg_advisory_xact_lock%')`)
      if (row!.n >= 2) return
      await Bun.sleep(50)
    }
    throw new Error("the two removals never overlapped")
  }

  test("two concurrent removals of the last two methods: exactly one wins and the account keeps a way in", async () => {
    const port = await freePort(), srv = await spawn(port, { GOOGLE_CLIENT_ID: "f5c-google", GOOGLE_CLIENT_SECRET: "f5c-secret" })
    let id: string | undefined, gate: Awaited<ReturnType<typeof deleteGate>> | undefined
    try {
      reqBase = `http://127.0.0.1:${port}`
      // The guard's last-method rule only applies where no email code exists: pin that environment.
      const meta = await (await req(A_HOST, "/v1/meta")).json() as { emailCode: boolean }
      expect(meta.emailCode).toBe(false)
      const who = await passwordless("race").then((u) => { id = u.id; return u.who })
      const google = await link(id!), key = await passkey(id!)
      expect(await left(id!)).toEqual({ accounts: 1, passkeys: 1 })
      // Installed only now: the fixture's own credential-account delete is not part of the race.
      gate = await deleteGate()
      const unlinkP = auth("/unlink-account", { accountId: google }, who)
      const deleteP = auth("/passkey/delete-passkey", { id: key }, who)
      try { await bothWaiting() } finally { await gate.open() }
      const results = await Promise.all([unlinkP, deleteP])
      const outcomes = await Promise.all(results.map(outcome))
      expect(outcomes.map(([status]) => status).sort()).toEqual([200, 403])
      expect(outcomes.find(([status]) => status === 403)).toEqual([403, "last_sign_in_method"])
      // Exactly one way in is left — never zero (the pre-fix race removed both).
      const kept = await left(id!)
      expect(kept.accounts + kept.passkeys).toBe(1)
    } finally {
      if (gate) await gate.drop()
      if (id) await dropUser(id)
      reqBase = BASE
      await stopServer(srv)
    }
  })

  test("every refusal keeps its code and status, and a lone removal keeps the provider's response", async () => {
    // A platform owner removes nothing with a session alone (through the new endpoint, not a hook). The passkey exists
    // before the membership so the deferred owner invariant accepts a usable owner.
    const owner = await passwordless("owner")
    const platform = await ORG("noovoleum"), google = await link(owner.id)
    await passkey(owner.id)
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(), platform, owner.id])
    try {
      // The link is not the last way in (the passkey is), so this reaches the owner rule, not the last-method rule.
      expect(await outcome(await auth("/unlink-account", { accountId: google }, owner.who))).toEqual([409, "owner_invariant"])
      expect(await q(`select 1 from account where id=$1`, [google])).toHaveLength(1)
    } finally {
      // Teardown is a deliberate legacy-state edit: leaving the last owner is what the invariant refuses.
      await qaRepair(`delete from member where "organizationId"=$1 and "userId"=$2`, [platform, owner.id])
      await dropUser(owner.id)
    }
    // The password sign-in cannot be unlinked with a session alone; the last method cannot be removed at all.
    const withPassword = `f5c-${hex}-pw@noov.test`, pwId = await cli("user", withPassword, "F5C pw")
    const pwJar = await signIn(A_HOST, withPassword), onlyKey = await passkey(pwId)
    try {
      const credential = (await q<{ id: string }>(`select id from account where "userId"=$1 and "providerId"='credential'`, [pwId]))[0]!.id
      expect(await outcome(await auth("/unlink-account", { accountId: credential }, pwJar))).toEqual([403, "credential_unlink_refused"])
      // A normal removal still answers the provider's shape {status:true} and only takes the one row.
      const removed = await auth("/passkey/delete-passkey", { id: onlyKey }, pwJar)
      expect(removed.status).toBe(200)
      expect(await removed.json()).toEqual({ status: true })
      expect(await left(pwId)).toEqual({ accounts: 1, passkeys: 0 })
      // With only one passkey left, a second delete is refused as the last way in and the row stays.
      const last = await passkey(pwId)
      await qa(`delete from account where "userId"=$1 and "providerId"='credential'`, [pwId])
      expect(await outcome(await auth("/passkey/delete-passkey", { id: last }, pwJar))).toEqual([403, "last_sign_in_method"])
      expect(await left(pwId)).toEqual({ accounts: 0, passkeys: 1 })
    } finally { await dropUser(pwId) }
    // Unlinking a linked account keeps the provider's shape too, and only the target row goes.
    const linked = await passwordless("shape"), linkAccount = await link(linked.id), key = await passkey(linked.id)
    try {
      const removed = await auth("/unlink-account", { accountId: linkAccount }, linked.who)
      expect(removed.status).toBe(200)
      expect(await removed.json()).toEqual({ status: true })
      expect(await left(linked.id)).toEqual({ accounts: 0, passkeys: 1 })
      expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, linked.who))).toEqual([403, "last_sign_in_method"])
      expect(await left(linked.id)).toEqual({ accounts: 0, passkeys: 1 })
    } finally { await dropUser(linked.id) }
  })

  test("a removal that cannot get the account's lock within its timeout answers a retryable 503 and removes nothing", async () => {
    // R-pr87 P3-1: unbounded waits let one stalled removal queue the account's others until the pool was exhausted.
    const user = await passwordless("busy"), key = await passkey(user.id)
    await link(user.id)
    const holder = await db.connect()
    try {
      await holder.query(`select pg_advisory_lock(hashtext($1))`, [`signin:${user.id}`])
      const started = performance.now()
      expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, user.who))).toEqual([503, "sign_in_change_busy"])
      expect(performance.now() - started).toBeLessThan(9_000) // lock_timeout 5 s, not the statement or test timeout
      expect(await left(user.id)).toEqual({ accounts: 1, passkeys: 1 })
    } finally {
      await holder.query(`select pg_advisory_unlock_all()`).catch(() => {})
      holder.release()
      await dropUser(user.id)
    }
  }, 30_000)

  test("a statement that outlives its ten-second limit inside the removal answers the same 503 and removes nothing", async () => {
    // The advisory lock is free; the delete itself stalls (a trigger sleeps past statement_timeout). lock_timeout alone
    // would never fire here, so this pins the statement bound separately (R-pr87-r1 P3-3).
    // A second passkey is the way in that remains (no Google on the shared server, so a link would not count).
    const user = await passwordless("slow"), key = await passkey(user.id)
    await passkey(user.id)
    await q(`create or replace function noov_f5c_slow() returns trigger language plpgsql as $$ begin perform pg_sleep(30); return old; end $$`)
    await q(`create trigger noov_f5c_slow before delete on passkey for each row execute function noov_f5c_slow()`)
    try {
      const started = performance.now()
      expect(await outcome(await auth("/passkey/delete-passkey", { id: key }, user.who))).toEqual([503, "sign_in_change_busy"])
      const took = performance.now() - started
      expect(took).toBeGreaterThan(9_000) // the statement bound, not the lock bound
      expect(took).toBeLessThan(20_000)
      expect(await left(user.id)).toEqual({ accounts: 0, passkeys: 2 })
    } finally {
      await q(`drop trigger if exists noov_f5c_slow on passkey`)
      await q(`drop function if exists noov_f5c_slow()`)
      await dropUser(user.id)
    }
  }, 45_000)
})

describe("f4b-2 audit PII erasure follow-ups", () => {
  const fixture = () => randomBytes(6).toString("hex")

  test("cli audit erase --email clears unlinked slots with legal-hold check, ids-only receipt, and runtime-role refusal", async () => {
    const tag = fixture(), orgId = await ORG("noovoleum")
    const invitee = `f4b2-Sari-${tag}@Bangchak.test`
    const oldEmail = `f4b2-budi-old-${tag}@noovoleum.test`, newEmail = `f4b2-budi-new-${tag}@noovoleum.test`
    const invite = async (email: string) => (await qa<{ id: string }>(
      `insert into acl_audit(actor,what,detail) values('system:cli','invitation.create',$1) returning id::text`,
      [JSON.stringify({ orgId, role: "member", email })],
    ))[0]!.id
    // Two unlinked invitation slots for an invitee who never joined, plus one for a user whose address later changed.
    const heldInvite = await invite(invitee), freeInvite = await invite(invitee), oldUnlinked = await invite(oldEmail)
    await cli("migrate")
    const userId = await cli("user", oldEmail, "Budi")
    await cli("member", "noovoleum", oldEmail, "platform_auditor")
    const [linked] = await q<{ id: string }>(
      `select id::text from acl_audit where what='member.add' and detail->>'userId'=$1 order by acl_audit.id desc limit 1`, [userId])
    await qa(`update "user" set email=$2 where id=$1`, [userId, newEmail])
    const allIds = [heldInvite, freeInvite, oldUnlinked, linked!.id]
    const slots = (ids: string[]) => q<{ audit_id: string; user_id: string | null; pii: Record<string, string> | null }>(
      `select audit_id::text,user_id,pii from acl_audit_pii where audit_id=any($1) order by acl_audit_pii.audit_id`, [ids])
    const eraseReceipts = () => q<{ id: string; actor: string; detail: Record<string, unknown> }>(
      `select id::text,actor,detail from acl_audit where what='audit.pii_erased' and detail->>'scope'='unlinked_email' order by acl_audit.id`)
    try {
      // Legal hold on an unlinked slot blocks erasure of every slot for that address.
      await qa(`update acl_audit_pii set legal_hold=true where audit_id=$1`, [heldInvite])
      await expect(cli("audit", "erase", "--email", invitee.toLowerCase())).rejects.toThrow("legal hold")
      expect(await slots([heldInvite, freeInvite])).toEqual([
        { audit_id: heldInvite, user_id: null, pii: { email: invitee } },
        { audit_id: freeInvite, user_id: null, pii: { email: invitee } },
      ])
      await qa(`update acl_audit_pii set legal_hold=false where audit_id=$1`, [heldInvite])

      // Legal hold on a linked slot carrying the user's previous address also blocks --email for both their old and current addresses.
      await qa(`update acl_audit_pii set legal_hold=true where audit_id=$1`, [linked!.id])
      await expect(cli("audit", "erase", "--email", oldEmail)).rejects.toThrow("legal hold")
      await expect(cli("audit", "erase", "--email", newEmail)).rejects.toThrow("legal hold")
      expect(await slots([oldUnlinked])).toEqual([{ audit_id: oldUnlinked, user_id: null, pii: { email: oldEmail } }])
      await qa(`update acl_audit_pii set legal_hold=false where audit_id=$1`, [linked!.id])

      // Clearing the hold lets --email erase the unlinked slots and leave one ids-only audit.pii_erased receipt.
      const before = (await eraseReceipts()).length
      expect(await cli("audit", "erase", "--email", invitee.toLowerCase())).toBe("Erased 2 audit PII slots.")
      expect(await slots([heldInvite, freeInvite])).toEqual([
        { audit_id: heldInvite, user_id: null, pii: null },
        { audit_id: freeInvite, user_id: null, pii: null },
      ])
      const afterInvitee = await eraseReceipts()
      expect(afterInvitee.length).toBe(before + 1)
      const inviteReceipt = afterInvitee.at(-1)!
      expect(inviteReceipt.actor).toBe("system:cli")
      expect(inviteReceipt.detail).toEqual({ scope: "unlinked_email", auditIds: [heldInvite, freeInvite], rows: 2 })
      expect(JSON.stringify(inviteReceipt.detail).toLowerCase()).not.toContain(invitee.toLowerCase())
      expect(await q(`select 1 from acl_audit_pii where audit_id=$1`, [inviteReceipt.id])).toEqual([])

      // Idempotent repeat erases nothing and writes no duplicate receipt.
      expect(await cli("audit", "erase", "--email", invitee.toLowerCase())).toBe("Erased 0 audit PII slots.")
      expect((await eraseReceipts()).length).toBe(afterInvitee.length)

      // For a user who changed addresses, --email erases only the unlinked slot and leaves linked slots to --user.
      expect(await cli("audit", "erase", "--email", oldEmail)).toBe("Erased 1 audit PII slots.")
      expect(await slots([oldUnlinked, linked!.id])).toEqual([
        { audit_id: oldUnlinked, user_id: null, pii: null },
        { audit_id: linked!.id, user_id: userId, pii: { email: oldEmail } },
      ])
      const oldReceipt = (await eraseReceipts()).at(-1)!
      expect(oldReceipt.actor).toBe("system:cli")
      expect(oldReceipt.detail).toEqual({ scope: "unlinked_email", auditIds: [oldUnlinked], rows: 1 })
      expect(await q(`select 1 from acl_audit_pii where audit_id=$1`, [oldReceipt.id])).toEqual([])

      // Runtime DB role and malformed addresses are refused.
      await expect(sh([NODE, "dist/server/server/cli.js", "audit", "erase", "--email", invitee], { DATABASE_URL: appUrl() }))
        .rejects.toThrow(/permission denied|only the migration role/)
      await expect(cli("audit", "erase", "--email", "not-an-email")).rejects.toThrow("usage: cli audit erase --email <addr>")
    } finally {
      await qa(`update acl_audit_pii set legal_hold=false where audit_id=any($1)`, [allIds]).catch(() => {})
    }
  }, 120_000)

  test("TRUNCATE on acl_audit_pii is refused as the runtime role even after a grant sweep includes TRUNCATE", async () => {
    // R1-4: dropping only noov_audit_pii_truncate must fail the suite.
    const tag = fixture(), email = `f4b2-devi-${tag}@noovoleum.test`
    const userId = await cli("user", email, "Devi")
    await cli("member", "noovoleum", email, "platform_auditor")
    const [row] = await q<{ id: string }>(
      `select id::text from acl_audit where what='member.add' and detail->>'userId'=$1 order by acl_audit.id desc limit 1`, [userId])
    await qa(`update acl_audit_pii set legal_hold=true where audit_id=$1`, [row!.id])
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try {
      await db.query(`grant select, insert, update, delete, truncate on all tables in schema public to ${APP_ROLE}`)
      expect((await q(`select has_table_privilege($1,'acl_audit_pii','TRUNCATE') t`, [APP_ROLE]))[0]).toEqual({ t: true })
      await expect(app.query(`truncate table acl_audit_pii`)).rejects.toThrow("only the migration role may change acl_audit_pii")
      expect(await q(`select legal_hold,pii from acl_audit_pii where audit_id=$1`, [row!.id])).toEqual([{ legal_hold: true, pii: { email } }])
    } finally {
      await app.end()
      await cli("migrate")
      await qa(`update acl_audit_pii set legal_hold=false where audit_id=$1`, [row!.id])
    }
    expect((await q(`select has_table_privilege($1,'acl_audit_pii','TRUNCATE') t`, [APP_ROLE]))[0]).toEqual({ t: false })
  }, 120_000)
})

describe("f7 outbox and sequencer: commit-ordered outbox, guards, cursor and stdout sink", () => {
  const insertEvent = async (id = randomUUID(), at: string | null = null) => qa(
    `insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
     values($1,null,coalesce($2::timestamptz,clock_timestamp()),'audit','test.event',1,$3,1,'{}','{}')`,
    [id, at, `test:${id}`],
  )
  const flush = async () => {
    let total = 0, first: number | null = null, last: number | null = null
    for (;;) {
      const [r] = await q<{ assigned: number; first_seq: string | null; last_seq: string | null }>(`select * from noov_outbox_assign_seq(1000)`)
      if (!r?.assigned) break
      total += r.assigned
      first ??= Number(r.first_seq)
      last = Number(r.last_seq)
      if (r.assigned > 1000) throw new Error("batch bound broken")
    }
    return { assigned: total, first, last }
  }
  const runtime = async <A>(f: (app: pg.Pool) => Promise<A>): Promise<A> => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try { return await f(app) } finally { await app.end() }
  }
  const outboxModule = async () => await import("../server/" + "outbox.ts") as any

  test("schema, security-definer functions and exhaustive runtime grants", async () => {
    expect((await q<{ column_name: string }>(`select column_name from information_schema.columns where table_schema='public' and table_name='event_outbox' order by ordinal_position`)).map((r) => r.column_name))
      .toEqual(["event_id", "seq", "at", "class", "type", "schema", "subject", "subject_version", "org_path", "data"])
    for (const table of ["event_outbox", "outbox_counter", "outbox_cursor", "outbox_sink_hold", "outbox_storage_reserve"])
      expect((await q<{ present: boolean }>(`select to_regclass($1) is not null present`, [`public.${table}`]))[0]).toEqual({ present: true })
    expect((await q(`select has_table_privilege($1,'event_outbox','SELECT') sel, has_table_privilege($1,'event_outbox','INSERT') ins,
      has_table_privilege($1,'event_outbox','UPDATE') upd, has_table_privilege($1,'event_outbox','DELETE') del`, [APP_ROLE]))[0])
      .toEqual({ sel: true, ins: true, upd: false, del: false })
    for (const table of ["outbox_counter", "outbox_cursor", "outbox_sink_hold", "outbox_storage_reserve"])
      expect((await q(`select has_table_privilege($1,'${table}'::regclass,'SELECT') sel, has_table_privilege($1,'${table}'::regclass,'INSERT') ins,
        has_table_privilege($1,'${table}'::regclass,'UPDATE') upd, has_table_privilege($1,'${table}'::regclass,'DELETE') del,
        has_table_privilege($1,'${table}'::regclass,'TRUNCATE') tru`, [APP_ROLE]))[0])
        .toEqual({ sel: true, ins: false, upd: false, del: false, tru: false })
    const names = ["noov_outbox_assign_seq", "noov_outbox_advance_cursor", "noov_outbox_pin_batch", "noov_outbox_record_hold", "noov_outbox_reconcile_hold", "noov_outbox_reserve_storage", "noov_outbox_release_storage"]
    const functions = await q<{ proname: string; executable: boolean; definer: boolean; config: string[] | null }>(
      `select p.proname, has_function_privilege($1,p.oid,'EXECUTE') executable, p.prosecdef definer, p.proconfig config
       from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($2::text[]) order by p.proname`, [APP_ROLE, names])
    expect([...new Set(functions.map((f) => f.proname))].sort()).toEqual([...names].sort())
    expect(functions.filter((f) => f.proname === "noov_outbox_pin_batch")).toHaveLength(2) // one-release timestamptz rollout shim
    for (const f of functions) {
      expect(f.executable).toBe(true)
      expect(f.definer).toBe(true)
      expect((f.config ?? []).join(",")).toContain("search_path=pg_catalog, public, pg_temp")
    }
    const required = await q<{ tablename: string }>(`select tablename from pg_tables where schemaname='public' and tablename=any($1::text[])`, [["event_outbox", "outbox_counter", "outbox_cursor", "outbox_sink_hold", "outbox_storage_reserve"]])
    expect(required).toHaveLength(5)
  })

  test("append-only trigger refuses forged, mutable, truncated and direct runtime writes", async () => {
    const forged = randomUUID()
    await expect(qa(`insert into event_outbox(event_id,seq,class,type,schema,subject,subject_version,org_path,data)
      values($1,7,'audit','test.event',1,$2,1,'{}','{}')`, [forged, `test:${forged}`])).rejects.toThrow(/seq/)
    expect(await q(`select 1 from event_outbox where event_id=$1`, [forged])).toEqual([])

    const id = randomUUID()
    await insertEvent(id)
    await expect(qa(`update event_outbox set data='{"changed":true}' where event_id=$1`, [id])).rejects.toThrow(/append-only|immutable|seq/)
    const assigned = (await flush()).assigned
    expect(assigned).toBeGreaterThan(0)
    await expect(qa(`update event_outbox set seq=seq+1 where event_id=$1`, [id])).rejects.toThrow(/append-only|immutable|seq/)
    await expect(qa(`delete from event_outbox where event_id=$1`, [id])).rejects.toThrow(/append-only|immutable/) // owner delete outside the archive context is refused
    await expect(qa(`truncate table event_outbox`)).rejects.toThrow(/append-only|immutable|truncate/i)
    expect(await q(`select 1 from event_outbox where event_id=$1`, [id])).toHaveLength(1)

    await runtime(async (app) => {
      await expect(app.query(`update event_outbox set data='{}' where event_id=$1`, [id])).rejects.toThrow(/permission denied|append-only|immutable/)
      await expect(app.query(`delete from event_outbox where event_id=$1`, [id])).rejects.toThrow(/permission denied|append-only|immutable/)
      const inserts: Record<string, string> = {
        outbox_counter: `insert into outbox_counter(one,next_seq) values(true,2)`,
        outbox_cursor: `insert into outbox_cursor(sink,epoch,seq,lease_token,lease_expires_at) values('evil','1',0,gen_random_uuid(),now())`,
        outbox_sink_hold: `insert into outbox_sink_hold(sink,epoch,first_seq,last_seq,reason) values('evil','1',1,1,'evil')`,
        outbox_storage_reserve: `insert into outbox_storage_reserve(one,reserved_bytes) values(true,1)`,
      }
      const updates: Record<string, string> = {
        outbox_counter: `update outbox_counter set next_seq=next_seq`,
        outbox_cursor: `update outbox_cursor set seq=seq`,
        outbox_sink_hold: `update outbox_sink_hold set reason=reason`,
        outbox_storage_reserve: `update outbox_storage_reserve set reserved_bytes=reserved_bytes`,
      }
      for (const [table, sql] of Object.entries(inserts)) {
        await expect(app.query(sql)).rejects.toThrow(/permission denied/)
        await expect(app.query(updates[table]!)).rejects.toThrow(/permission denied/)
        await expect(app.query(`delete from ${table}`)).rejects.toThrow(/permission denied/)
        await expect(app.query(`truncate table ${table}`)).rejects.toThrow(/permission denied/)
      }
      const owner = (await q<{ u: string }>(`select current_user u`))[0]!.u
      expect(owner).toMatch(/^[a-z_][a-z0-9_]{0,62}$/)
      await expect(app.query(`set role ${owner}`)).rejects.toThrow(/permission denied/)
    })
  })

  test("sequencer assigns consecutive seq values in deterministic order only after commit", async () => {
    await flush()
    const a = await db.connect(), b = await db.connect()
    const early = randomUUID(), late = randomUUID()
    try {
      await a.query("begin")
      await a.query(`insert into event_outbox(event_id,at,class,type,schema,subject,subject_version,org_path,data)
        values($1,'2025-01-01T00:00:00Z','audit','test.event',1,$2,1,'{}','{}')`, [early, `test:${early}`])
      await b.query(`insert into event_outbox(event_id,at,class,type,schema,subject,subject_version,org_path,data)
        values($1,'2025-01-01T00:00:01Z','audit','test.event',1,$2,1,'{}','{}')`, [late, `test:${late}`])
      expect((await flush()).assigned).toBe(1) // only the committed row is visible
      await a.query("commit")
      const result = await flush()
      expect(result.assigned).toBe(1)
      const rows = await q<{ event_id: string; seq: string }>(`select event_id,seq::text from event_outbox where event_id=any($1::uuid[]) order by event_outbox.seq`, [[early, late]])
      expect(rows.map((r) => r.event_id)).toEqual([late, early]) // commit visibility wins; at is therefore not monotonic in seq
      expect(BigInt(rows[1]!.seq)).toBe(BigInt(rows[0]!.seq) + 1n)
    } finally {
      await a.query("rollback").catch(() => {})
      a.release(); b.release()
    }

    const rolledBack = randomUUID()
    const tx = await db.connect()
    try {
      await tx.query("begin")
      await tx.query(`insert into event_outbox(event_id,class,type,schema,subject,subject_version,org_path,data)
        values($1,'audit','test.event',1,$2,1,'{}','{}')`, [rolledBack, `test:${rolledBack}`])
      await tx.query("rollback")
    } finally { tx.release() }
    expect((await flush()).assigned).toBe(0)
    expect(await q(`select 1 from event_outbox where event_id=$1`, [rolledBack])).toEqual([])

    const next = randomUUID()
    await insertEvent(next)
    const counterBefore = Number((await q<{ n: string }>(`select next_seq::text n from outbox_counter where one`))[0]!.n)
    const crash = await db.connect()
    try {
      await crash.query("begin")
      await crash.query(`select * from noov_outbox_assign_seq(1000)`)
      await crash.query("rollback") // sequencer death before commit: neither row nor counter moves
    } finally { crash.release() }
    expect(Number((await q<{ n: string }>(`select next_seq::text n from outbox_counter where one`))[0]!.n)).toBe(counterBefore)
    expect((await q(`select seq from event_outbox where event_id=$1`, [next]))[0]!.seq).toBeNull()
    expect((await flush()).assigned).toBe(1) // death after commit leaves the assignment durable; the next run continues
    expect((await q(`select seq from event_outbox where event_id=$1`, [next]))[0]!.seq).not.toBeNull()
  })

  test("counter only moves forward by rows assigned and batch size is bounded", async () => {
    await flush()
    await expect(qa(`update outbox_counter set next_seq=next_seq-1 where one`)).rejects.toThrow(/forward|next_seq/)
    await expect(q(`select * from noov_outbox_assign_seq(0)`)).rejects.toThrow(/batch/)
    await expect(q(`select * from noov_outbox_assign_seq(1001)`)).rejects.toThrow(/batch/)
    const ids = [randomUUID(), randomUUID()]
    for (const id of ids) await insertEvent(id)
    const [one] = await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1)`)
    expect(one!.assigned).toBe(1)
    const [two] = await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1)`)
    expect(two!.assigned).toBe(1)
    const seqs = await q<{ seq: string }>(`select seq::text from event_outbox where event_id=any($1::uuid[]) order by event_outbox.seq`, [ids])
    expect(BigInt(seqs[1]!.seq)).toBe(BigInt(seqs[0]!.seq) + 1n)
  })

  test("advance_cursor is lease-fenced, contiguous and refuses stale or backwards writers", async () => {
    const sink = `f7-cursor-${randomBytes(4).toString("hex")}`
    const lease = randomUUID(), stale = randomUUID(), renewed = randomUUID()
    await flush()
    const ids = [randomUUID(), randomUUID()]
    for (const id of ids) await insertEvent(id)
    const assigned = await flush()
    expect(assigned.assigned).toBeGreaterThanOrEqual(2)
    const rows = await q<{ seq: string }>(`select seq::text from event_outbox where event_id=any($1::uuid[]) order by event_outbox.seq`, [ids])
    const first = Number(rows[0]!.seq), second = Number(rows[1]!.seq)
    const call = (token: string, expected: number, next: number, nextToken: string | null = token) => runtime(async (app) => {
      const r = await app.query(`select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
        [sink, "1", expected, token, next, nextToken, 30, null, null])
      return r.rows[0]!.ok as boolean
    })
    expect(await call(lease, 0, first)).toBe(true) // initial checkpoint creation for a new sink
    expect(await call(stale, first, second)).toBe(false) // stale lease holder is refused
    expect(await call(lease, first - 1, second)).toBe(false) // wrong previous cursor is refused
    expect(await call(lease, first, second, renewed)).toBe(true)
    await expect(call(renewed, second, second - 1)).rejects.toThrow(/backwards|non-contiguous/)
    const extra = randomUUID()
    await insertEvent(extra)
    await flush()
    const third = Number((await q<{ seq: string }>(`select seq::text from event_outbox where event_id=$1`, [extra]))[0]!.seq)
    if (third > second + 1) await expect(call(renewed, second, third)).rejects.toThrow(/non-contiguous/)
    const [cursor] = await q<{ seq: string; lease_token: string }>(`select seq::text,lease_token from outbox_cursor where sink=$1 and epoch='1'`, [sink])
    expect(Number(cursor!.seq)).toBe(second)
    expect(cursor!.lease_token).toBe(renewed)
  })

  test("holds reconcile only through owner functions and storage reservations stay non-negative", async () => {
    const sink = `f7-hold-${randomBytes(4).toString("hex")}`
    await q(`select noov_outbox_record_hold($1,$2,$3,$4,$5)`, [sink, "1", 10, 12, "partial rejection"])
    await expect(q(`select noov_outbox_record_hold($1,$2,$3,$4,$5)`, [sink, "1", 11, 13, "overlap"])).rejects.toThrow(/overlap|hold/)
    expect((await q(`select count(*)::int n from outbox_sink_hold where sink=$1`, [sink]))[0]!.n).toBe(1)
    expect((await q<{ n: number }>(`select noov_outbox_reconcile_hold($1,$2,$3,$4) n`, [sink, "1", 10, 12]))[0]!.n).toBe(1)
    expect((await q(`select count(*)::int n from outbox_sink_hold where sink=$1 and reconciled_at is not null`, [sink]))[0]!.n).toBe(1)
    const lockRows = await q<{ proname: string; src: string }>(`select proname,prosrc src from pg_proc where proname in ('noov_outbox_record_hold','noov_outbox_reconcile_hold')`)
    for (const row of lockRows) expect(row.src).toContain("pg_advisory_xact_lock")

    await q(`delete from outbox_storage_reserve`)
    await q(`insert into outbox_storage_reserve(one,reserved_bytes) values(true,0) on conflict (one) do update set reserved_bytes=0`)
    expect((await q<{ n: string }>(`select noov_outbox_reserve_storage(128)::text n`))[0]!.n).toBe("128")
    expect((await q<{ n: string }>(`select noov_outbox_release_storage(64)::text n`))[0]!.n).toBe("64")
    await expect(q(`select noov_outbox_release_storage(65)`)).rejects.toThrow(/negative|reserve/)
    expect((await q<{ n: string }>(`select reserved_bytes::text n from outbox_storage_reserve where one`))[0]!.n).toBe("64")
  })

  test("A-C10 per-class schema validation rejects preview digest reason and token recursively", async () => {
    const outbox = await outboxModule()
    for (const cls of ["audit", "contract", "approval"]) {
      const base = {
        class: cls,
        type: cls === "approval" ? "approval.requested" : cls === "contract" ? "org.ceiling.updated" : "org.ceiling.updated",
        schema: 1,
        subject: `schema:${cls}:${randomBytes(3).toString("hex")}`,
        org_path: [],
        data: cls === "approval" ? { approval_id: randomUUID(), org_id: randomUUID(), app: "nexus", permission: "nexus:box:read", risk: "high", status: "pending" }
          : { org_id: randomUUID(), permissions: { "nexus:box": ["read"] } },
      }
      await outbox.writeOutboxEvent(db, base)
      for (const forbidden of ["preview", "digest", "reason", "token"])
        await expect(outbox.writeOutboxEvent(db, { ...base, event_id: randomUUID(), data: { nested: { [forbidden]: "x" } } })).rejects.toThrow(/preview|digest|reason|token|allowlist/i)
    }
    expect((await q<{ n: number }>(`select count(*)::int n from event_outbox where subject like 'schema:%'`))[0]!.n).toBeGreaterThanOrEqual(3)
  })

  test("semantic audit producer and its outbox row commit or roll back together", async () => {
    const tag = randomBytes(5).toString("hex")
    const marker = `f7-rollback-${tag}`
    const out = await sh([process.execPath, "-e", `
      const { pool } = await import("./server/db.ts");
      const { writeAudit } = await import("./server/audit-write.ts");
      const c = await pool.connect();
      try {
        await c.query("begin");
        await writeAudit(c, "system:cli", "settings.updated", { key: "signin.sso_email_domains", before: ["${marker}"], after: ["done"] });
        await c.query("rollback");
        console.log("rolled-back");
      } finally { c.release(); await pool.end(); }
    `])
    expect(out).toBe("rolled-back")
    expect(await q(`select 1 from acl_audit where detail->'before' ? $1`, [marker])).toEqual([])
    expect(await q(`select 1 from event_outbox where type='settings.updated' and data->'before' ? $1`, [marker])).toEqual([])

    const slug = `f7-${tag}`
    const orgId = await cli("org", slug, `F7 ${tag}`, "owner@agrinas.test")
    await cli("ceiling", slug, JSON.stringify({ "nexus:box": ["read"] }))
    const rows = await q<{ class: string; type: string; subject: string; data: Record<string, unknown>; org_path: string[] }>(
      `select class,type,subject,data,org_path from event_outbox where type='org.ceiling.updated' and subject=$1 order by at,event_id`, [`org:${orgId}`])
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.at(-1)).toMatchObject({ class: "audit", type: "org.ceiling.updated", subject: `org:${orgId}` })
    expect(rows.at(-1)!.org_path).toContain(orgId)
    const contractRows = await q<{ type: string; subject: string; subject_version: string; data: Record<string, any> }>(
      `select type,subject,subject_version::text,data from event_outbox where class='contract' and org_path @> array[$1]::text[] order by at,event_id`, [orgId])
    expect(contractRows.some((r) => r.type === "membership.added" && r.subject.startsWith(`membership:${orgId}/`))).toBe(true)
    const ceilingEvent = contractRows.findLast((r) => r.type === "org.ceiling.updated")
    expect(ceilingEvent).toMatchObject({ subject: `org:${orgId}` })
    expect(ceilingEvent!.data.permissions).toMatchObject({ "nexus:box": ["read"] })
    expect(Number(ceilingEvent!.subject_version)).toBeGreaterThan(0)
  })

  test("contract subject_version is per-subject under concurrent writers", async () => {
    const tag = randomBytes(5).toString("hex")
    const orgId = await cli("org", `f7-sv-${tag}`, `F7 SV ${tag}`, "owner@agrinas.test")
    const ca = await db.connect(), cb = await db.connect()
    try {
      for (const c of [ca, cb]) {
        await c.query("begin")
        await c.query("select set_config('noov.actor','test:subject-version',true), set_config('noov.op','test.subject-version',true)")
      }
      await ca.query(`insert into acl_org_ceiling(org_id,resource,action) values($1,$2,'read')`, [orgId, `f7-sv-a-${tag}`])
      const competing = cb.query(`insert into acl_org_ceiling(org_id,resource,action) values($1,$2,'write')`, [orgId, `f7-sv-b-${tag}`])
      await Bun.sleep(100)
      await ca.query("commit")
      await competing
      await cb.query("commit")
      const rows = await q<{ subject_version: string }>(`select subject_version::text from event_outbox
        where class='contract' and type='org.ceiling.updated' and subject=$1 order by subject_version::bigint`, [`org:${orgId}`])
      expect(rows.map((r) => Number(r.subject_version))).toEqual([1, 2])
    } finally {
      await ca.query("rollback").catch(() => {})
      await cb.query("rollback").catch(() => {})
      ca.release(); cb.release()
    }
  })

  test("stdout sink writes audit-class JSON lines and advances its lease-fenced cursor past every sequenced row", async () => {
    const outbox = await outboxModule()
    const tag = randomBytes(5).toString("hex")
    const sinkLease = randomUUID()
    const quiet = process.stdout.write
    process.stdout.write = ((_chunk: unknown, encodingOrCallback?: unknown, callback?: unknown) => {
      const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback
      if (typeof done === "function") (done as () => void)()
      return true
    }) as any
    try {
      for (;;) {
        await outbox.sequenceOutboxOnce(db)
        if ((await outbox.runStdoutSinkOnce(db, { leaseToken: sinkLease })).acked === 0) break
      }
    } finally { process.stdout.write = quiet }
    const ids = [randomUUID(), randomUUID()]
    const contractId = randomUUID()
    for (const [i, id] of ids.entries()) await outbox.writeOutboxEvent(db, {
      event_id: id,
      class: "audit",
      type: "test.stdout",
      schema: 1,
      subject: `stdout:${tag}:${i}`,
      org_path: [],
      data: { org_id: tag },
    })
    await outbox.writeOutboxEvent(db, {
      event_id: contractId,
      class: "contract",
      type: "org.ceiling.updated",
      schema: 1,
      subject: `org:${tag}`,
      org_path: [tag],
      data: { org_id: tag, permissions: {} },
    })
    await outbox.sequenceOutboxOnce(db)
    const rows = await q<{ event_id: string; seq: string }>(`select event_id,seq::text from event_outbox where event_id=any($1::uuid[]) order by event_outbox.seq`, [[...ids, contractId]])
    expect(rows).toHaveLength(3)
    const originalWrite = process.stdout.write, chunks: string[] = []
    process.stdout.write = ((chunk: unknown, encodingOrCallback?: unknown, callback?: unknown) => {
      chunks.push(String(chunk))
      const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback
      if (typeof done === "function") (done as () => void)()
      return true
    }) as any
    try {
      const first = await outbox.runStdoutSinkOnce(db, { leaseToken: sinkLease, limit: 1000 })
      expect(first.acked).toBeGreaterThan(0)
      const second = await outbox.runStdoutSinkOnce(db, { leaseToken: sinkLease, limit: 1000 })
      expect(second.acked).toBe(0)
    } finally { process.stdout.write = originalWrite }
    const emitted = chunks.flatMap((chunk) => chunk.split("\n")).filter(Boolean)
      .map((line) => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
    for (const id of ids) expect(emitted.some((row: any) => row.event_id === id || row.id === id)).toBe(true)
    expect(emitted.some((row: any) => row.event_id === contractId)).toBe(false)
    const [cursor] = await q<{ seq: string }>(`select seq::text from outbox_cursor where sink='stdout' and epoch='1'`)
    expect(Number(cursor!.seq)).toBeGreaterThanOrEqual(Number(rows.at(-1)!.seq))
  })

  test("offline recovery disable and re-enable restores the immutable boundary", async () => {
    await flush()
    const id = randomUUID()
    await insertEvent(id)
    await flush()
    const before = (await q<{ seq: string }>(`select seq::text from event_outbox where event_id=$1`, [id]))[0]!.seq
    await q(`alter table event_outbox disable trigger noov_outbox_immutable`)
    try {
      await q(`update event_outbox set seq=null where event_id=$1`, [id]) // offline owner recovery write after saving provenance
      expect((await q(`select seq from event_outbox where event_id=$1`, [id]))[0]!.seq).toBeNull()
      await q(`update event_outbox set seq=$2 where event_id=$1`, [id, before]) // recovery restores the provenance-mapped row's own seq before re-enabling the guard
    } finally {
      await q(`alter table event_outbox enable trigger noov_outbox_immutable`)
    }
    expect(before).not.toBeNull()
    await expect(qa(`update event_outbox set data='{"recovered":false}' where event_id=$1`, [id])).rejects.toThrow(/append-only|immutable|seq/)
    await expect(qa(`insert into event_outbox(event_id,seq,class,type,schema,subject,subject_version,org_path,data)
      values($1,999,'audit','test.event',1,$2,1,'{}','{}')`, [randomUUID(), `test:recovery`])).rejects.toThrow(/seq/)
    expect((await q(`select seq::text from event_outbox where event_id=$1`, [id]))[0]!.seq).toBe(before)
  })

  test("A1 measurements: sequencer batch rate and PostgreSQL transaction_timeout bound", async () => {
    const version = (await q<{ server_version: string; server_version_num: number }>(`select current_setting('server_version') server_version, current_setting('server_version_num')::int server_version_num`))[0]!
    const rowsToAdd = 3000
    await q(`insert into event_outbox(class,type,schema,subject,subject_version,org_path,data)
      select 'audit','measure.sequence',1,'measure:' || g,1,'{}','{}' from generate_series(1,$1::int) g`, [rowsToAdd])
    const started = performance.now()
    let assigned = 0, batches = 0, largest = 0
    for (;;) {
      const [r] = await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1000)`)
      if (!r?.assigned) break
      assigned += r.assigned; batches += 1; largest = Math.max(largest, r.assigned)
    }
    const elapsedMs = performance.now() - started
    const rate = Math.round(assigned / Math.max(elapsedMs / 1000, 0.001))
    console.log(`MEASURE sequencer postgres=${version.server_version} rows=${assigned} batches=${batches} largest_batch=${largest} elapsed_ms=${elapsedMs.toFixed(1)} events_per_second=${rate} ceiling_events_per_second=1000`)
    expect(assigned).toBeGreaterThanOrEqual(rowsToAdd)
    expect(largest).toBeLessThanOrEqual(1000)

    const client = await db.connect()
    try {
      if (version.server_version_num < 170000) {
        console.log(`MEASURE transaction_timeout postgres=${version.server_version} skipped=requires-postgres-18`)
      } else {
        client.on("error", () => {}) // PG18 transaction_timeout is fatal; the query rejection is the measurement signal.
        await client.query(`set transaction_timeout = '500ms'`)
        await client.query("begin")
        const timeoutStarted = performance.now()
        await expect(client.query(`select pg_sleep(2)`)).rejects.toThrow(/timeout|terminating connection|canceling statement/i)
        const timeoutMs = performance.now() - timeoutStarted
        console.log(`MEASURE transaction_timeout postgres=${version.server_version} setting_ms=500 observed_ms=${timeoutMs.toFixed(1)}`)
        expect(timeoutMs).toBeLessThan(1500)
      }
    } finally {
      await client.query("rollback").catch(() => {})
      client.release()
    }
  }, 30_000)

  test("the stdout sink reads in numeric sequence order and claims its lease before it prints", async () => {
    for (let i = 0; i < 12; i++) await insertEvent()
    await flush()
    const outbox = await outboxModule()
    await runtime(async (db) => {
      const epoch = `order-${randomUUID()}`
      // Text order would read 1, 10, 100…: the first three rows of a fresh epoch must end at cursor 3.
      expect((await outbox.runStdoutSinkOnce(db, { epoch, leaseToken: randomUUID(), limit: 3 })).cursor).toBe(3)
      // Another replica's live lease: this pass reads and prints nothing and leaves the cursor where it was.
      const other = await outbox.runStdoutSinkOnce(db, { epoch, leaseToken: randomUUID(), limit: 3 })
      expect([other.read, other.cursor]).toEqual([0, 3])
    })
  }, 30_000)
})

describe("f7 outbox follow-ups: validation, bootstrap seed shape and recovery coverage", () => {
  const insertEvent = async (id = randomUUID()) => qa(
    `insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
     values($1,null,clock_timestamp(),'audit','test.event',1,$2,1,'{}','{}')`,
    [id, `test:${id}`],
  )
  const flush = async () => {
    let total = 0
    for (;;) {
      const [r] = await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1000)`)
      if (!r?.assigned) break
      total += r.assigned
    }
    return total
  }
  const runtime = async <A>(f: (app: pg.Pool) => Promise<A>): Promise<A> => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try { return await f(app) } finally { await app.end() }
  }
  const outboxModule = async () => await import("../server/" + "outbox.ts") as any

  test("payload validation checks values and required fields for the selected class and event type", async () => {
    const outbox = await outboxModule()
    const tag = randomBytes(5).toString("hex")
    const org = `org-${tag}`
    const permissions = { "nexus:box": ["read"] }
    const base = {
      class: "audit",
      type: "org.ceiling.updated",
      schema: 1,
      subject: `org:${org}`,
      org_path: [org],
      data: { org_id: org, permissions },
    }
    await outbox.writeOutboxEvent(db, base)
    await expect(outbox.writeOutboxEvent(db, { ...base, event_id: randomUUID(), data: { ...base.data, org_id: 42 } }))
      .rejects.toThrow(/org_id.*outside schema|outside schema.*org_id/)
    await expect(outbox.writeOutboxEvent(db, { ...base, event_id: randomUUID(), data: { org_id: org } }))
      .rejects.toThrow(/permissions.*required|required.*permissions/)
    await expect(outbox.writeOutboxEvent(db, {
      ...base,
      class: "contract",
      event_id: randomUUID(),
      data: { org_id: org, permissions: { "nexus:box": "read" } },
    })).rejects.toThrow(/permissions.*outside schema|outside schema.*permissions/)
    const approval = {
      class: "approval",
      type: "approval.requested",
      schema: 1,
      subject: `approval:${tag}`,
      org_path: [org],
      data: { approval_id: randomUUID(), org_id: org, app: "nexus", permission: "nexus:box:read", risk: "high", status: "pending" },
    }
    await outbox.writeOutboxEvent(db, approval)
    await expect(outbox.writeOutboxEvent(db, { ...approval, event_id: randomUUID(), data: { ...approval.data, status: 42 } }))
      .rejects.toThrow(/status.*outside schema|outside schema.*status/)
    await expect(outbox.writeOutboxEvent(db, { ...approval, event_id: randomUUID(), data: { ...approval.data, permission: 7 } }))
      .rejects.toThrow(/permission.*outside schema|outside schema.*permission/)
  })

  test("recursive forbidden-key validation applies inside an allowed field and the valid control passes", async () => {
    const outbox = await outboxModule()
    const tag = randomBytes(5).toString("hex")
    const base = {
      class: "audit",
      type: "test.recursive",
      schema: 1,
      subject: `recursive:${tag}`,
      org_path: [],
      data: { org_id: `org-${tag}`, before: ["kept"] },
    }
    await outbox.writeOutboxEvent(db, base)
    for (const forbidden of ["preview", "digest", "reason", "token"]) {
      await expect(outbox.writeOutboxEvent(db, {
        ...base,
        event_id: randomUUID(),
        data: { ...base.data, before: [{ [forbidden]: "hidden" }] },
      })).rejects.toThrow(new RegExp(forbidden))
    }
  })

  test("a disposable cursor requesting head+1 is rejected while the exact head succeeds", async () => {
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const sink = `f7-gap-${randomBytes(4).toString("hex")}`
    const lease = randomUUID()
    const advance = (next: number) => runtime(async (app) => {
      const r = await app.query(`select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
        [sink, "1", 0, lease, next, lease, 30, null, null])
      return r.rows[0]!.ok as boolean
    })
    await expect(advance(head + 1)).rejects.toThrow(/non-contiguous/)
    expect(await q(`select 1 from outbox_cursor where sink=$1 and epoch='1'`, [sink])).toEqual([])
    expect(await advance(head)).toBe(true)
    expect(Number((await q<{ seq: string }>(`select seq::text from outbox_cursor where sink=$1 and epoch='1'`, [sink]))[0]!.seq)).toBe(head)
  })

  test("bootstrap refuses incomplete catalog seed events instead of comparing them to NULL", async () => {
    const database = `seed_shape_${randomBytes(8).toString("hex")}`
    const url = new URL(DB)
    url.pathname = `/${database}`
    await db.query(`create database ${database}`)
    const fresh = new pg.Pool({ connectionString: url.href })
    try {
      await sh([NODE, "dist/server/server/cli.js", "migrate"], { DATABASE_URL: url.href, RUN_MIGRATIONS: "1" })
      const repair = async (sql: string) => {
        const c = await fresh.connect()
        try {
          await c.query("begin")
          await c.query("select set_config('session_replication_role','replica',true)")
          await c.query(sql)
          await c.query("commit")
        } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
      }
      const keep = new Set(["acl_revision", "noov_schema_version", "acl_app", "acl_permission", "audit_event", "event_outbox"])
      const tables = (await fresh.query<{ tablename: string }>(`select tablename from pg_tables where schemaname='public'`)).rows
        .map((r) => r.tablename).filter((name) => !keep.has(name))
      if (tables.length) await repair(`truncate table ${tables.map((name) => `public."${name.replaceAll('"', '""')}"`).join(", ")} cascade`)
      await repair(`delete from audit_event where not (tbl in ('acl_app','acl_permission') and op='INSERT' and row_id='auth')`)
      await repair(`delete from event_outbox where not (type in ('audit.acl_app.insert','audit.acl_permission.insert'))`)
      expect((await fresh.query(`select count(*)::int n from event_outbox where type='audit.acl_permission.insert'`)).rows[0]!.n).toBeGreaterThan(0)
      await repair(`update event_outbox set data=data-'table' where event_id=(
        select event_id from event_outbox where type='audit.acl_permission.insert' limit 1)`)
      await expect(sh([NODE, "dist/server/server/cli.js", "migrate"], { DATABASE_URL: url.href, RUN_MIGRATIONS: "1" }))
        .rejects.toThrow(/existing installation has no platform pin|populated/)
      expect((await fresh.query(`select count(*)::int n from noov_platform`)).rows[0]!.n).toBe(0)
      await repair(`update event_outbox set data=jsonb_set(data,'{table}',to_jsonb('acl_permission'::text),true)
        where type='audit.acl_permission.insert' and data->>'table' is null`)
      await sh([NODE, "dist/server/server/cli.js", "migrate"], { DATABASE_URL: url.href, RUN_MIGRATIONS: "1" })
      expect((await fresh.query(`select count(*)::int n from noov_platform`)).rows[0]!.n).toBe(1)
    } finally {
      await fresh.end()
      await db.query(`drop database ${database}`)
    }
  }, 120_000)

  test("stdout acknowledgement waits for the local batch write completion callback", async () => {
    const outbox = await outboxModule()
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const epoch = `stdout-write-${randomUUID()}`
    const sinkLease = randomUUID()
    await q(`select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint)`,
      ["stdout", epoch, 0, sinkLease, head, sinkLease, 30, null, null])
    const id = randomUUID()
    await insertEvent(id)
    await flush()
    const seq = Number((await q<{ seq: string }>(`select seq::text from event_outbox where event_id=$1`, [id]))[0]!.seq)
    const originalWrite = process.stdout.write
    let sawWrite = false, release: (() => void) | undefined
    process.stdout.write = ((_chunk: unknown, encodingOrCallback?: unknown, callback?: unknown) => {
      sawWrite = true
      const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback
      if (typeof done === "function") release = () => (done as () => void)()
      return true
    }) as any
    try {
      const pass = outbox.runStdoutSinkOnce(db, { epoch, leaseToken: sinkLease, limit: 10 })
      for (let i = 0; i < 100 && !sawWrite; i++) await Bun.sleep(5)
      expect(sawWrite).toBe(true)
      await Bun.sleep(25)
      expect(Number((await q<{ seq: string }>(`select seq::text from outbox_cursor where sink='stdout' and epoch=$1`, [epoch]))[0]!.seq)).toBe(head)
      release?.()
      await pass
    } finally {
      release?.()
      process.stdout.write = originalWrite
    }
    expect(Number((await q<{ seq: string }>(`select seq::text from outbox_cursor where sink='stdout' and epoch=$1`, [epoch]))[0]!.seq)).toBe(seq)
  }, 30_000)
})

describe("f7 otlp sink: collector acknowledgements, holds, leases and replay", () => {
  const runtime = async <A>(f: (app: pg.Pool) => Promise<A>): Promise<A> => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try { return await f(app) } finally { await app.end() }
  }
  const outboxModule = async () => await import("../server/" + "outbox-otlp.ts") as any
  const flush = async () => {
    for (;;) {
      const [r] = await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1000)`)
      if (!r?.assigned) break
    }
  }
  const insertRows = async (count: number, tag: string, includeContract = false) => {
    const ids = Array.from({ length: count }, () => randomUUID())
    for (const [i, id] of ids.entries()) await qa(
      `insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
       values($1,null,clock_timestamp(),'audit','test.otlp',1,$2,1,'{}',jsonb_build_object('org_id',$3::text))`,
      [id, `otlp:${tag}:${i}`, `org-${tag}`],
    )
    const contractId = includeContract ? randomUUID() : null
    if (contractId) await qa(
      `insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
       values($1,null,clock_timestamp(),'contract','org.ceiling.updated',1,$2,1,'{}',jsonb_build_object('org_id',$3::text,'permissions','{}'::jsonb))`,
      [contractId, `org:${tag}`, `org-${tag}`],
    )
    await flush()
    return await q<{ event_id: string; seq: string; at: Date; class: string }>(
      `select event_id,seq::text,at,class from event_outbox where event_id=any($1::uuid[]) order by event_outbox.seq`,
      [[...ids, ...(contractId ? [contractId] : [])]],
    )
  }
  const startAtHead = async (sink: string) => {
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const leaseToken = randomUUID()
    const [result] = await q<{ ok: boolean }>(`select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
      [sink, "1", 0, leaseToken, head, leaseToken, 60, null, null])
    expect(result!.ok).toBe(true)
    return { head, leaseToken }
  }
  const cursorSeq = async (sink: string) => Number((await q<{ seq: string }>(`select seq::text from outbox_cursor where sink=$1 and epoch='1'`, [sink]))[0]!.seq)
  type CollectorRequest = { method: string; path: string; raw: string; body: any; headers: Record<string, string> }
  const startCollector = async (respond: (n: number, body: any) => unknown | Promise<unknown>) => {
    const requests: CollectorRequest[] = []
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const raw = await req.text()
      let body: any = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = { malformed: raw } }
      requests.push({ method: req.method, path: new URL(req.url).pathname, raw, body, headers: Object.fromEntries(req.headers) })
      const answer = await respond(requests.length, body)
      return answer instanceof Response ? answer : Response.json(answer ?? {})
    } })
    return { requests, url: `http://127.0.0.1:${(server as any).port}`, stop: () => server.stop(true) }
  }
  const runOtlp = async (sink: string, endpoint: string, leaseToken: string, options: Record<string, unknown> = {}) => {
    const outbox = await outboxModule()
    return runtime(async (db) => await outbox.runOtlpSinkOnce(db, {
      sink,
      endpoint,
      leaseToken,
      maxAttempts: 1,
      sleep: async () => {},
      ...options,
    }))
  }
  const recordsOf = (request: CollectorRequest) => request.body.resourceLogs[0].scopeLogs[0].logRecords as any[]
  const attributesOf = (record: any) => Object.fromEntries((record.attributes as any[]).map((a) => [a.key, a.value]))

  test("200 acceptance advances after one OTLP JSON batch with seq epoch and event time attributes", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-ok-${tag}`
    const collector = await startCollector(() => ({}))
    try {
      const fixture = await startAtHead(sink)
      const rows = await insertRows(2, tag, true)
      const last = Number(rows.at(-1)!.seq)
      const result = await runOtlp(sink, collector.url, fixture.leaseToken, {
        headers: `x-proof=${tag},authorization=Bearer fixture`,
      })
      expect(result).toMatchObject({ read: 3, acked: 3, cursor: last, held: false })
      expect(collector.requests).toHaveLength(1)
      const request = collector.requests[0]!
      expect(request.method).toBe("POST")
      expect(request.path).toBe("/v1/logs")
      expect(request.headers["content-type"]).toContain("application/json")
      expect(request.headers["x-proof"]).toBe(tag)
      expect(request.headers.authorization).toBe("Bearer fixture")
      const records = recordsOf(request)
      expect(records).toHaveLength(2)
      for (const [i, row] of rows.filter((r) => r.class === "audit").entries()) {
        const record = records[i]!
        const attributes = attributesOf(record)
        expect(attributes.seq).toEqual({ intValue: row.seq })
        expect(attributes.epoch).toEqual({ stringValue: "1" })
        expect(attributes.event_id).toEqual({ stringValue: row.event_id })
        expect(BigInt(record.timeUnixNano)).toBe(BigInt(new Date(row.at).getTime()) * 1_000_000n)
        expect(record.body.stringValue).toContain(row.event_id)
      }
      expect(await cursorSeq(sink)).toBe(last)
      await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(collector.requests).toHaveLength(1) // negative: an acknowledged row is not sent again
    } finally { collector.stop() }
  }, 30_000)

  test("200 with rejectedLogRecords holds the exact batch and never resends it", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-partial-${tag}`
    const collector = await startCollector(() => ({ partialSuccess: { rejectedLogRecords: 1, errorMessage: "one bad record" } }))
    try {
      const fixture = await startAtHead(sink)
      const rows = await insertRows(2, tag)
      const first = Number(rows[0]!.seq), last = Number(rows.at(-1)!.seq)
      const result = await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(result).toMatchObject({ acked: 0, cursor: fixture.head, held: true })
      expect(collector.requests).toHaveLength(1)
      expect(await cursorSeq(sink)).toBe(fixture.head)
      expect(await q<{ first_seq: string; last_seq: string; reason: string; reconciled_at: Date | null }>(
        `select first_seq::text,last_seq::text,reason,reconciled_at from outbox_sink_hold where sink=$1 and epoch='1'`, [sink]))
        .toEqual([{ first_seq: String(first), last_seq: String(last), reason: expect.stringContaining("rejectedLogRecords=1"), reconciled_at: null }])
      await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(collector.requests).toHaveLength(1) // negative: the batch is not retried while held
    } finally { collector.stop() }
  }, 30_000)

  test("400 is a permanent rejection: it holds without a retry and does not advance", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-400-${tag}`
    const collector = await startCollector(() => new Response("bad logs", { status: 400 }))
    try {
      const fixture = await startAtHead(sink)
      const rows = await insertRows(1, tag)
      const result = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 3 })
      expect(result).toMatchObject({ acked: 0, cursor: fixture.head, held: true })
      expect(collector.requests).toHaveLength(1) // negative: permanent responses do not consume retry attempts
      expect(await cursorSeq(sink)).toBe(fixture.head)
      expect((await q<{ reason: string }>(`select reason from outbox_sink_hold where sink=$1 and epoch='1'`, [sink]))[0]!.reason).toContain("400")
      expect(Number((await q<{ seq: string }>(`select seq::text from outbox_cursor where sink=$1 and epoch='1'`, [sink]))[0]!.seq)).toBeLessThan(Number(rows[0]!.seq))
    } finally { collector.stop() }
  }, 30_000)

  test("503 retries the identical batch with bounded backoff and then advances", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-retry-${tag}`
    const collector = await startCollector((n) => n === 1 ? new Response("busy", { status: 503 }) : ({}))
    try {
      const fixture = await startAtHead(sink)
      const rows = await insertRows(2, tag)
      const result = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 3 })
      expect(result).toMatchObject({ acked: 2, cursor: Number(rows.at(-1)!.seq), held: false })
      expect(collector.requests).toHaveLength(2)
      expect(collector.requests[0]!.raw).toBe(collector.requests[1]!.raw) // same range and bytes, never a re-read range
      expect(recordsOf(collector.requests[0]!)).toHaveLength(2)
      expect(await cursorSeq(sink)).toBe(Number(rows.at(-1)!.seq))
    } finally { collector.stop() }
  }, 30_000)

  test("a second replica without the lease sends nothing and leaves the cursor unchanged", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-lease-${tag}`
    const collector = await startCollector(() => ({}))
    try {
      const fixture = await startAtHead(sink)
      await insertRows(1, tag)
      const other = await runOtlp(sink, collector.url, randomUUID())
      expect(other).toMatchObject({ read: 0, acked: 0, cursor: fixture.head, lease: false })
      expect(collector.requests).toHaveLength(0)
      expect(await cursorSeq(sink)).toBe(fixture.head)
    } finally { collector.stop() }
  }, 30_000)

  test("a held range advances only after the audited sink.reconciled command and is not resent", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-reconcile-${tag}`
    let reject = true
    const collector = await startCollector(() => reject ? new Response("bad", { status: 400 }) : ({}))
    try {
      const fixture = await startAtHead(sink)
      const rows = await insertRows(2, tag)
      const first = Number(rows[0]!.seq), last = Number(rows.at(-1)!.seq)
      await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(collector.requests).toHaveLength(1)
      await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(await cursorSeq(sink)).toBe(fixture.head) // negative: still held before reconciliation
      const out = await cli("audit", "sink-reconciled", sink, "1", String(first), String(last))
      expect(out).toMatch(/reconciled/i)
      const receipts = await q<{ detail: Record<string, unknown> }>(
        `select detail from acl_audit where what='sink.reconciled' and detail->>'sink'=$1 order by id desc limit 1`, [sink])
      expect(receipts).toHaveLength(1)
      expect(receipts[0]!.detail).toMatchObject({ epoch: "1", firstSeq: first, lastSeq: last })
      expect((await q<{ n: number }>(`select count(*)::int n from outbox_sink_hold where sink=$1 and epoch='1' and reconciled_at is not null`, [sink]))[0]!.n).toBe(1)
      reject = false
      await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(collector.requests).toHaveLength(1) // negative: reconciliation does not resend the held batch
      expect(await cursorSeq(sink)).toBe(last)
      const added = await insertRows(1, `${tag}-after`)
      await runOtlp(sink, collector.url, fixture.leaseToken)
      expect(collector.requests).toHaveLength(2)
      const receiptSeq = Number((await q<{ seq: string }>(
        `select seq::text from event_outbox where type='sink.reconciled' and data->>'sink'=$1 order by seq desc limit 1`, [sink]))[0]!.seq)
      const replayed = recordsOf(collector.requests[1]!).map((record) => Number(attributesOf(record).seq.intValue))
      expect(replayed).toEqual([receiptSeq, Number(added[0]!.seq)])
    } finally { collector.stop() }
  }, 120_000)

  test("restart after lease expiry resumes at the acknowledged cursor without gaps or duplicates", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-restart-${tag}`
    const collector = await startCollector(() => ({}))
    try {
      const fixture = await startAtHead(sink)
      const rows = await insertRows(3, tag)
      await runOtlp(sink, collector.url, fixture.leaseToken, { limit: 2 })
      expect(collector.requests).toHaveLength(1)
      const afterTwo = Number(rows[1]!.seq)
      expect(await cursorSeq(sink)).toBe(afterTwo)
      await qa(`update outbox_cursor set lease_expires_at=clock_timestamp()-interval '1 second' where sink=$1 and epoch='1'`, [sink])
      const restartedLease = randomUUID()
      await runOtlp(sink, collector.url, restartedLease, { limit: 10 })
      expect(collector.requests).toHaveLength(2)
      const sent = collector.requests.flatMap((request) => recordsOf(request).map((record) => Number(attributesOf(record).seq.intValue)))
      expect(sent).toEqual(rows.map((row) => Number(row.seq)))
      expect(new Set(sent).size).toBe(rows.length)
      const secondBatch = recordsOf(collector.requests[1]!).map((record) => Number(attributesOf(record).seq.intValue))
      expect(secondBatch).toEqual([Number(rows[2]!.seq)]) // negative: acknowledged rows are not duplicated after restart
      expect(await cursorSeq(sink)).toBe(Number(rows.at(-1)!.seq))
    } finally { collector.stop() }
  }, 30_000)

  test("worker loops keep sequencer and stdout cadence while a collector hangs", async () => {
    const tag = randomBytes(5).toString("hex")
    const workerModule = await import("../server/" + "outbox.ts") as any
    const collector = await startCollector(() => new Promise<Response>(() => {}))
    const keys = ["OUTBOX_WORKER", "AUDIT_SINKS", "OTLP_ENDPOINT", "OTLP_HEADERS"] as const
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    const restoreEnv = () => {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
    const originalWrite = process.stdout.write
    const workerDb = new pg.Pool({ connectionString: appUrl(), max: 4 })
    let stop: unknown
    try {
      await flush()
      const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
      for (const sink of ["stdout", "otlp"]) await qaRepair(
        `insert into outbox_cursor(sink,epoch,seq,lease_token,lease_expires_at,retry_count,next_retry_at,dead_letters)
         values($1,'1',$2,$3,clock_timestamp()-interval '1 second',0,null,0)
         on conflict (sink,epoch) do update set seq=excluded.seq,lease_token=excluded.lease_token,
           lease_expires_at=excluded.lease_expires_at,retry_count=0,next_retry_at=null,dead_letters=0`,
        [sink, head, randomUUID()],
      )
      process.env.OUTBOX_WORKER = "on"
      process.env.AUDIT_SINKS = "stdout,otlp"
      process.env.OTLP_ENDPOINT = collector.url
      delete process.env.OTLP_HEADERS
      process.stdout.write = ((_chunk: unknown, encodingOrCallback?: unknown, callback?: unknown) => {
        const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback
        if (typeof done === "function") (done as () => void)()
        return true
      }) as any
      stop = workerModule.startOutboxWorker(workerDb)

      const insertUnsequenced = async (n: number) => {
        const id = randomUUID()
        await qa(
          `insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
           values($1,null,clock_timestamp(),'audit','test.worker',1,$2,1,'{}',jsonb_build_object('org_id',$3::text))`,
          [id, `worker:${tag}:${n}`, `org-${tag}`],
        )
        return id
      }
      const seqOf = async (id: string) => (await q<{ seq: string | null }>(`select seq::text from event_outbox where event_id=$1`, [id]))[0]!.seq
      const waitFor = async (condition: () => Promise<boolean>, what: string) => {
        for (let i = 0; i < 160; i++) {
          if (await condition()) return
          await Bun.sleep(50)
        }
        throw new Error(`timed out waiting for ${what}`)
      }

      const first = await insertUnsequenced(1)
      await waitFor(async () => (await seqOf(first)) !== null, "the worker sequencer to assign the first row")
      await waitFor(async () => collector.requests.length >= 1, "the hanging collector request")
      const second = await insertUnsequenced(2)
      await waitFor(async () => (await seqOf(second)) !== null, "the worker sequencer to assign while otlp is hung")
      const secondSeq = Number((await seqOf(second))!)
      await waitFor(async () => {
        const row = (await q<{ seq: string }>(`select seq::text from outbox_cursor where sink='stdout' and epoch='1'`))[0]
        return !!row && Number(row.seq) >= secondSeq
      }, "the stdout cursor to advance while otlp is hung")
      expect(collector.requests).toHaveLength(1)
    } finally {
      collector.stop()
      if (typeof stop === "function") await (stop as () => unknown)()
      process.stdout.write = originalWrite
      restoreEnv()
      await workerDb.end()
    }
  }, 30_000)

  test("retry backoff gates later passes and a 200 resets retry state", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-backoff-${tag}`
    const collector = await startCollector((n) => n === 1 ? new Response("busy", { status: 503 }) : ({}))
    try {
      const fixture = await startAtHead(sink)
      await insertRows(1, tag)
      const first = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, baseDelayMs: 1000, timeoutMs: 500 })
      expect(first).toMatchObject({ retrying: true, held: false, acked: 0, cursor: fixture.head })
      const state = (await q<{ retry_count: number; next_retry_at: Date | null }>(
        `select retry_count,next_retry_at from outbox_cursor where sink=$1 and epoch='1'`, [sink]))[0]!
      expect(state.retry_count).toBe(1)
      expect(state.next_retry_at).not.toBeNull()
      const delay = new Date(state.next_retry_at!).getTime() - Date.now()
      expect(delay).toBeGreaterThan(0)
      expect(delay).toBeLessThanOrEqual(10_500)
      const requestsBeforeGate = collector.requests.length
      const gated = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, baseDelayMs: 1000, timeoutMs: 500 })
      expect(gated).toMatchObject({ retrying: true, acked: 0, read: 0 })
      expect(collector.requests).toHaveLength(requestsBeforeGate)
      await qaRepair(`update outbox_cursor set next_retry_at=clock_timestamp()-interval '1 millisecond' where sink=$1 and epoch='1'`, [sink])
      const accepted = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, baseDelayMs: 1000, timeoutMs: 500 })
      expect(accepted).toMatchObject({ retrying: false, held: false, acked: 1 })
      const reset = (await q<{ retry_count: number; next_retry_at: Date | null }>(
        `select retry_count,next_retry_at from outbox_cursor where sink=$1 and epoch='1'`, [sink]))[0]!
      expect(reset.retry_count).toBe(0)
      expect(reset.next_retry_at).toBeNull()
    } finally { collector.stop() }
  }, 30_000)

  test("collector response classification covers zero partial success malformed bodies transport and status classes", async () => {
    const tag = randomBytes(5).toString("hex")
    const passWith = async (label: string, respond: (n: number) => unknown, options: Record<string, unknown> = {}) => {
      const sink = `f7-otlp-${label}-${tag}`
      const collector = await startCollector(respond)
      try {
        const fixture = await startAtHead(sink)
        const rows = await insertRows(1, `${tag}-${label}`)
        const result = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, timeoutMs: 500, ...options })
        return { sink, fixture, rows, result, requests: collector.requests }
      } finally { collector.stop() }
    }
    const zero = await passWith("zero", () => ({ partialSuccess: { rejectedLogRecords: 0 } }))
    expect(zero.result).toMatchObject({ acked: 1, held: false, retrying: false, cursor: Number(zero.rows.at(-1)!.seq) })
    const zeroString = await passWith("zerostr", () => ({ partialSuccess: { rejectedLogRecords: "0" } }))
    expect(zeroString.result).toMatchObject({ acked: 1, held: false, retrying: false })
    const malformed = await passWith("malformed", () => new Response("not json", { status: 200 }))
    expect(malformed.result).toMatchObject({ acked: 0, held: true, retrying: false, cursor: malformed.fixture.head })
    const invalidCount = await passWith("badcount", () => ({ partialSuccess: { rejectedLogRecords: false } }))
    expect(invalidCount.result).toMatchObject({ acked: 0, held: true, retrying: false, cursor: invalidCount.fixture.head })
    for (const status of [429, 502, 504]) {
      const retryable = await passWith(`s${status}`, () => new Response("retryable", { status }))
      expect(retryable.result).toMatchObject({ acked: 0, held: false, retrying: true, cursor: retryable.fixture.head })
      expect(await q(`select 1 from outbox_sink_hold where sink=$1 and epoch='1'`, [retryable.sink])).toEqual([])
    }
    const permanent = await passWith("s500", () => new Response("permanent", { status: 500 }))
    expect(permanent.result).toMatchObject({ acked: 0, held: true, retrying: false, cursor: permanent.fixture.head })
    const transportPort = await freePort()
    const transportSink = `f7-otlp-transport-${tag}`
    const transportFixture = await startAtHead(transportSink)
    await insertRows(1, `${tag}-transport`)
    const transport = await runOtlp(transportSink, `http://127.0.0.1:${transportPort}`, transportFixture.leaseToken, { maxAttempts: 1, timeoutMs: 500 })
    expect(transport).toMatchObject({ acked: 0, held: false, retrying: true, cursor: transportFixture.head })
    expect(await q(`select 1 from outbox_sink_hold where sink=$1 and epoch='1'`, [transportSink])).toEqual([])
  }, 60_000)

  test("operator endpoint and header validation is strict and worker startup fails loudly", async () => {
    const outbox = await outboxModule()
    const endpointErrors = [
      "ftp://collector.example",
      "http://user:pw@127.0.0.1",
      "http://127.0.0.1/?tenant=a",
      "http://127.0.0.1/#fragment",
    ]
    for (const endpoint of endpointErrors)
      await expect(outbox.runOtlpSinkOnce(db, { endpoint })).rejects.toThrow(/OTLP_ENDPOINT/)
    await expect(outbox.runOtlpSinkOnce(db, { endpoint: "http://127.0.0.1", headers: "x-test=one\ntwo" })).rejects.toThrow(/OTLP_HEADERS/)
    const badNameError = await outbox.runOtlpSinkOnce(db, { endpoint: "http://127.0.0.1", headers: { "bad header": "one" } }).catch((e: Error) => e)
    expect(badNameError).toBeInstanceOf(Error)
    expect(badNameError.message).toMatch(/OTLP_HEADERS/)
    expect(badNameError.message).not.toContain("bad header")

    const workerModule = await import("../server/" + "outbox.ts") as any
    const saved = {
      OUTBOX_WORKER: process.env.OUTBOX_WORKER,
      AUDIT_SINKS: process.env.AUDIT_SINKS,
      OTLP_ENDPOINT: process.env.OTLP_ENDPOINT,
    }
    try {
      process.env.OUTBOX_WORKER = "on"
      process.env.AUDIT_SINKS = "otlp"
      process.env.OTLP_ENDPOINT = "http://127.0.0.1/?tenant=a"
      expect(() => workerModule.startOutboxWorker()).toThrow(/OTLP_ENDPOINT/)
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }, 30_000)

  test("a replica that loses the lease during retry sends no further attempt", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-lease-lost-${tag}`
    const collector = await startCollector((n) => n === 1 ? new Response("busy", { status: 503 }) : new Response("bad", { status: 400 }))
    try {
      const fixture = await startAtHead(sink)
      await insertRows(1, tag)
      let stolen = false
      const steal = async () => {
        if (stolen) return
        stolen = true
        await qaRepair(
          `update outbox_cursor set lease_token=$2,lease_expires_at=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp()
           where sink=$1 and epoch='1'`,
          [sink, randomUUID()],
        )
      }
      const result = await runOtlp(sink, collector.url, fixture.leaseToken, {
        maxAttempts: 2,
        baseDelayMs: 1,
        timeoutMs: 500,
        sleep: steal,
      })
      expect(result).toMatchObject({ lease: false, attempts: 1, held: false })
      expect(collector.requests).toHaveLength(1)
      expect(await q(`select 1 from outbox_sink_hold where sink=$1 and epoch='1'`, [sink])).toEqual([])
    } finally { collector.stop() }
  }, 30_000)

  test("a stale leader records no hold after a permanent rejection", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-stale-hold-${tag}`
    const collector = await startCollector(async () => {
      await qaRepair(
        `update outbox_cursor set lease_token=$2,lease_expires_at=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp()
         where sink=$1 and epoch='1'`,
        [sink, randomUUID()],
      )
      return new Response("bad", { status: 400 })
    })
    try {
      const fixture = await startAtHead(sink)
      await insertRows(1, tag)
      const result = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, timeoutMs: 500 })
      expect(result).toMatchObject({ lease: false, held: false, acked: 0 })
      expect(collector.requests).toHaveLength(1)
      expect(await q(`select 1 from outbox_sink_hold where sink=$1 and epoch='1'`, [sink])).toEqual([])
    } finally { collector.stop() }
  }, 30_000)

  test("a retry pins its original range so a later permanent hold cannot sweep newly arrived rows", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-pinned-${tag}`
    const collector = await startCollector((n) => n === 1 ? new Response("busy", { status: 503 }) : n === 2 ? new Response("bad", { status: 400 }) : ({}))
    try {
      const fixture = await startAtHead(sink)
      const originalRows = await insertRows(2, tag)
      const originalSeqs = originalRows.map((row) => Number(row.seq))
      const first = Number(originalRows[0]!.seq), last = Number(originalRows.at(-1)!.seq)
      const retry = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, baseDelayMs: 1, timeoutMs: 500 })
      expect(retry).toMatchObject({ retrying: true, held: false })
      const addedRows = await insertRows(1, `${tag}-later`)
      const addedSeq = Number(addedRows[0]!.seq)
      const held = await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, baseDelayMs: 1, timeoutMs: 500 })
      expect(held).toMatchObject({ held: true, acked: 0, cursor: fixture.head })
      expect(collector.requests).toHaveLength(2)
      expect(collector.requests[1]!.raw).toBe(collector.requests[0]!.raw)
      const secondSeqs = recordsOf(collector.requests[1]!).map((record) => Number(attributesOf(record).seq.intValue))
      expect(secondSeqs).toEqual(originalSeqs)
      const hold = (await q<{ first_seq: string; last_seq: string }>(
        `select first_seq::text,last_seq::text from outbox_sink_hold where sink=$1 and epoch='1'`, [sink]))[0]!
      expect([Number(hold.first_seq), Number(hold.last_seq)]).toEqual([first, last])
      expect(Number(hold.last_seq)).toBeLessThan(addedSeq)

      await cli("audit", "sink-reconciled", sink, "1", String(first), String(last))
      await flush()
      await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, timeoutMs: 500 })
      expect(collector.requests).toHaveLength(2)
      await runOtlp(sink, collector.url, fixture.leaseToken, { maxAttempts: 1, timeoutMs: 500 })
      expect(collector.requests).toHaveLength(3)
      const laterSeqs = recordsOf(collector.requests[2]!).map((record) => Number(attributesOf(record).seq.intValue))
      expect(laterSeqs).toContain(addedSeq)
      for (const seq of originalSeqs) expect(laterSeqs).not.toContain(seq)
    } finally { collector.stop() }
  }, 60_000)

  test("worst-case retry timing that can outlive half the lease is refused", async () => {
    const tag = randomBytes(5).toString("hex")
    const sink = `f7-otlp-worstcase-${tag}`
    const collector = await startCollector(() => ({}))
    try {
      const fixture = await startAtHead(sink)
      await insertRows(1, tag)
      await expect(runOtlp(sink, collector.url, fixture.leaseToken, {
        maxAttempts: 5,
        timeoutMs: 5000,
        baseDelayMs: 2000,
        leaseSeconds: 60,
      })).rejects.toThrow(/worst-case|lease/)
      expect(collector.requests).toHaveLength(0)
    } finally { collector.stop() }
  }, 30_000)

  test("sink-reconciled succeeds under the runtime role and refuses missing or repeated reconciliation", async () => {
    const sink = `f7-reconcile-runtime-${randomBytes(5).toString("hex")}`
    await q(`select noov_outbox_record_hold($1,$2,$3,$4,$5)`, [sink, "1", 1, 1, "runtime proof"])
    const runtimeCli = (...args: string[]) => sh([NODE, "dist/server/server/cli.js", ...args], { DATABASE_URL: appUrl() })
    await expect(runtimeCli("audit", "sink-reconciled", sink, "1", "2", "2")).rejects.toThrow(/no unreconciled outbox hold/)
    expect(await runtimeCli("audit", "sink-reconciled", sink, "1", "1", "1")).toMatch(/reconciled/i)
    await expect(runtimeCli("audit", "sink-reconciled", sink, "1", "1", "1")).rejects.toThrow(/no unreconciled outbox hold/)
  }, 30_000)
})

describe("f7 role audit revision: roleId updates keep the required audit shape", () => {
  test("update-role by roleId resolves and audits the role name while an unknown roleId is not a 500", async () => {
    const tag = randomBytes(5).toString("hex")
    const owner = await signIn(A_HOST, "owner@agrinas.test")
    const agr = await ORG("agrinas")
    const roleName = `revision_${tag}`
    const permission = { "nexus:box": ["read"] }
    let response = await req(A_HOST, "/api/auth/organization/create-role", {
      method: "POST",
      jar: owner,
      headers: { ...json(0), origin: `http://${A_HOST}` },
      body: JSON.stringify({ organizationId: agr, role: roleName, permission }),
    })
    expect(response.status).toBe(200)
    const role = (await q<{ id: string }>(`select id from "organizationRole" where "organizationId"=$1 and role=$2`, [agr, roleName]))[0]!
    response = await req(A_HOST, "/api/auth/organization/update-role", {
      method: "POST",
      jar: owner,
      headers: { ...json(0), origin: `http://${A_HOST}` },
      body: JSON.stringify({ organizationId: agr, roleId: role.id, data: { permission } }),
    })
    expect(response.status).toBe(200)
    const audited = await q<{ data: Record<string, unknown> }>(
      `select data from event_outbox where type='org.role.updated' and data->>'org_id'=$1 and data->>'role'=$2 order by at desc,event_id desc limit 1`,
      [agr, roleName])
    expect(audited).toHaveLength(1)
    expect(audited[0]!.data).toMatchObject({ org_id: agr, role: roleName })

    const beforeUnknown = (await q<{ n: number }>(`select count(*)::int n from event_outbox where type='org.role.updated'`))[0]!.n
    response = await req(A_HOST, "/api/auth/organization/update-role", {
      method: "POST",
      jar: owner,
      headers: { ...json(0), origin: `http://${A_HOST}` },
      body: JSON.stringify({ organizationId: agr, roleId: `missing-${tag}`, data: { permission } }),
    })
    expect(response.status).not.toBe(500)
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect((await q<{ n: number }>(`select count(*)::int n from event_outbox where type='org.role.updated'`))[0]!.n).toBe(beforeUnknown)
  }, 30_000)
})

describe("app audience edit", () => {
  test("enforces step-up, updates audience and bindings, enforces token/refresh/decision rules, rolls back invalid edits, and no-ops on same value", async () => {
    const host = new URL(ORIGIN).host
    const tag = randomBytes(4).toString("hex")
    const app = `audedit${tag}`
    const otherApp = `audother${tag}`
    const oldAud = `https://old-${tag}.noovoleum.test/api`
    const newAud = `https://new-${tag}.noovoleum.test/api`
    const reusedAud = `https://reused-${tag}.noovoleum.test/v1/users/@me`
    const rollbackAud = `https://rollback-${tag}.noovoleum.test/api`
    const unknownKeyAud = `https://unknown-${tag}.noovoleum.test/api`
    const otherAud = `https://other-${tag}.noovoleum.test/api`
    const disabledAud = `https://disabled-${tag}.noovoleum.test/api`
    const redirect = `https://${app}.noovoleum.test/cb`
    const viewerEmail = `sari-${tag}@noovoleum.test`
    const memberEmail = `budi-${tag}@bangchak.test`
    const orgSlug = `bangchak-${tag}`

    const pin = await ORG("noovoleum")
    const [ownerMember] = await q<{ id: string; role: string }>(
      `select m.id, m.role from member m where m."organizationId"=$1 and m."userId"=$2`,
      [pin, ids["owner@noov.test"]],
    )
    const savedCeiling = JSON.stringify(
      Object.fromEntries(
        Object.entries(
          Object.groupBy(
            await q<{ resource: string; action: string }>(`select resource, action from acl_org_ceiling where org_id=$1`, [pin]),
            (r) => r.resource,
          ),
        ).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]),
      ),
    )

    const patchApp = (jar: Jar, body: unknown, target = app) =>
      req(host, `/v1/engine/apps/${target}`, {
        jar, method: "PATCH", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body),
      })

    let su: Awaited<ReturnType<typeof enrollStepUp>> | undefined
    try {
      await qa(`update member set role='platform_owner' where id=$1`, [ownerMember!.id])
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))

      const viewerId = await cli("user", viewerEmail, "Sari Viewer")
      await cli("member", "noovoleum", viewerEmail, "member")
      await qa(
        `update member m set role='platform_auditor' from "user" u where u.id=m."userId" and u.email=$1 and m."organizationId"=$2`,
        [viewerEmail, pin],
      )
      await cli("user", memberEmail, "Budi Operator")
      await cli("org", orgSlug, "Bangchak", memberEmail)
      const orgId = await ORG(orgSlug)

      const admin = await signIn(host, "owner@noov.test")
      const viewer = await signIn(host, viewerEmail)
      const memberJar = await signIn(host, memberEmail)
      su = await enrollStepUp(host, admin, ids["owner@noov.test"]!)

      const created = JSON.parse(await cli("app", "create", app, "--audience", oldAud, "--redirect", redirect)) as {
        app: string; audience: string; client_id: string; client_secret: string
      }
      await cli("app", "create", otherApp, "--audience", otherAud)

      const clientFor = (aud: string): Client => ({ id: created.client_id, secret: created.client_secret, redirect, aud })
      const regTok = await token(clientFor(oldAud), {
        grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps`,
      })
      expect(regTok.status).toBe(200)
      expect((await register(app, regTok.body.access_token, { box: ["read"] })).status).toBe(200)
      await cli("ceiling", orgSlug, JSON.stringify({ [`${app}:box`]: ["read"] }))

      // Provision an agent client bound to the old audience, and mint an access + refresh token before the edit.
      const agentRes = await req(host, `/v1/engine/apps/${app}/agent-clients`, {
        jar: admin, method: "POST", headers: { ...json(0), origin: ORIGIN },
        body: JSON.stringify({ name: "Bangchak CLI", redirects: ["http://127.0.0.1/callback"] }),
      })
      expect(agentRes.status).toBe(201)
      const agent = (await agentRes.json()) as { client_id: string }
      expect(await q<{ resourceId: string }>(
        `select "resourceId" from "oauthClientResource" where "clientId"=$1 order by 1`, [agent.client_id],
      )).toEqual([{ resourceId: oldAud }])

      const audList = (tok: string) => {
        const aud = decodeJwt(tok).aud
        return Array.isArray(aud) ? aud : [aud]
      }
      const preTok = await login(memberJar, clientFor(oldAud), host)
      expect(audList(preTok.access_token)).toContain(oldAud)
      expect(preTok.refresh_token).toBeTruthy()

      await qa(
        `insert into "oauthResource"(id,identifier,name,disabled,"dpopBoundAccessTokensRequired","policyVersion","createdAt","updatedAt")
         values($1,$2,$3,true,false,1,now(),now())`,
        [randomUUID(), disabledAud, "disabled-target"],
      )
      await qa(
        `insert into "oauthResource"(id,identifier,name,disabled,"dpopBoundAccessTokensRequired","policyVersion","createdAt","updatedAt")
         values($1,$2,$3,false,false,1,now()-interval '1 hour',now()-interval '1 hour')`,
        [randomUUID(), reusedAud, "reused-target"],
      )

      const attemptsFor = (uid: string) => q(`select value from verification where identifier=$1`, [`noov:step-up-attempt:${uid}`])

      // Step-up negatives (B1): read-only viewer gets 403 forbidden with no attempt debit; missing code and wrong method get 403 step_up_required; disabled is covered too.
      const viewerNoCode = await patchApp(viewer, { audience: newAud })
      expect([viewerNoCode.status, (await viewerNoCode.json()).code]).toEqual([403, "forbidden"])
      const viewerWithCode = await patchApp(viewer, { audience: newAud, method: "totp", code: "123456" })
      expect([viewerWithCode.status, (await viewerWithCode.json()).code]).toEqual([403, "forbidden"])
      expect(await attemptsFor(viewerId)).toEqual([])

      const noCode = await patchApp(admin, { audience: newAud })
      expect([noCode.status, (await noCode.json()).code]).toEqual([403, "step_up_required"])
      const disabledNoCode = await patchApp(admin, { disabled: true })
      expect([disabledNoCode.status, (await disabledNoCode.json()).code]).toEqual([403, "step_up_required"])
      const badMethod = await patchApp(admin, { audience: newAud, method: "password", code: "123456" })
      expect([badMethod.status, (await badMethod.json()).code]).toEqual([403, "step_up_required"])
      expect(await attemptsFor(ids["owner@noov.test"]!)).toEqual([])

      const badCode = await patchApp(admin, { audience: newAud, method: "totp", code: wrongTotp(su.secret) })
      expect([badCode.status, (await badCode.json()).code]).toEqual([403, "step_up_failed"])
      expect((await q<{ audience: string }>(`select audience from acl_app where app=$1`, [app]))[0]).toEqual({ audience: oldAud })

      // (a) Valid step-up PATCH updates acl_app, re-points client binding, drops agent binding, writes audit + change row.
      const revBefore = BigInt((await q<{ r: string }>(`select coalesce(max(revision),0)::text r from acl_change where app=$1`, [app]))[0]!.r)
      const auditsBefore = (await q<{ n: number }>(`select count(*)::int n from acl_audit where what='app.audience' and detail->>'app'=$1`, [app]))[0]!.n

      const firstProof = await su.next()
      const edited = await patchApp(admin, { audience: newAud, ...firstProof })
      const editedBody = await edited.json()
      expect([edited.status, editedBody]).toEqual([200, { ok: true }])

      // Replaying the spent TOTP code is refused with 409 step_up_replayed and changes nothing.
      const replayed = await patchApp(admin, { audience: reusedAud, ...firstProof })
      expect([replayed.status, (await replayed.json()).code]).toEqual([409, "step_up_replayed"])

      expect((await q<{ audience: string }>(`select audience from acl_app where app=$1`, [app]))[0]).toEqual({ audience: newAud })
      expect((await q<{ resourceId: string }>(
        `select "resourceId" from "oauthClientResource" where "clientId"=$1 order by 1`, [created.client_id],
      )).map((r) => r.resourceId)).toEqual([`${ORIGIN}/v1/apps`, `${ORIGIN}/v1/decisions`, newAud].sort())
      expect(await q<{ clientId: string; resourceId: string }>(
        `select "clientId", "resourceId" from "oauthClientResource" where "clientId" = any($1::text[]) and "resourceId"=$2`,
        [[created.client_id, agent.client_id], oldAud],
      )).toEqual([])
      // Old oauthResource row is preserved (other clients may reference it); new one is present and enabled.
      expect(await q<{ identifier: string; disabled: boolean }>(
        `select identifier, coalesce(disabled,false) disabled from "oauthResource" where identifier = any($1::text[]) order by 1`,
        [[oldAud, newAud]],
      )).toEqual([{ identifier: newAud, disabled: false }, { identifier: oldAud, disabled: false }].sort((a, b) => a.identifier.localeCompare(b.identifier)))

      const auditsAfter = await q<{ actor: string; detail: Record<string, unknown> }>(
        `select actor, detail from acl_audit where what='app.audience' and detail->>'app'=$1 order by id`, [app],
      )
      expect(auditsAfter.length).toBe(auditsBefore + 1)
      expect(auditsAfter.at(-1)).toEqual({ actor: `user:${ids["owner@noov.test"]}`, detail: { app, before: oldAud, after: newAud } })
      const changeRows = await q<{ revision: string; kind: string }>(
        `select revision::text, kind from acl_change where app=$1 and revision > $2 and kind='acl_app'`, [app, revBefore.toString()],
      )
      expect(changeRows.length).toBe(1)

      // (b) Token behaviour (m1): resource=<old> fails with invalid_target; refresh_token with stored old audience
      // fails with invalid_grant / no_app_access; resource=<new> yields aud=<new>; pre-minted old token stays
      // JWKS-verifiable until exp, but /v1/engine/authorization (401) and /v1/decisions (allow: false) both refuse it.
      const ccOld = await token(clientFor(oldAud), { grant_type: "client_credentials", resource: oldAud })
      expect([ccOld.status, ccOld.body.error]).toEqual([400, "invalid_target"])

      const refreshStored = await token(clientFor(oldAud), { grant_type: "refresh_token", refresh_token: preTok.refresh_token })
      expect([refreshStored.status, refreshStored.body.error, refreshStored.body.error_description]).toEqual([400, "invalid_grant", "no_app_access"])
      const refreshExplicitOld = await token(clientFor(oldAud), { grant_type: "refresh_token", refresh_token: preTok.refresh_token, resource: oldAud })
      expect([refreshExplicitOld.status, refreshExplicitOld.body.error, refreshExplicitOld.body.error_description]).toEqual([400, "invalid_grant", "no_app_access"])
      const refreshSwapNew = await token(clientFor(oldAud), { grant_type: "refresh_token", refresh_token: preTok.refresh_token, resource: newAud })
      expect([refreshSwapNew.status, refreshSwapNew.body.error]).toEqual([400, "invalid_target"])

      const newChallenge = pkce()
      const authOld = await req(host, `/api/auth/oauth2/authorize?${authorizeQs(clientFor(oldAud), newChallenge.challenge)}`, {
        jar: memberJar, headers: { accept: "application/json" },
      })
      expect(authOld.status).toBe(400)

      const authNew = await authorize(host, memberJar, clientFor(newAud), newChallenge.challenge)
      const swapCode = authNew.searchParams.get("code")!
      expect(swapCode).toBeTruthy()
      const swapOld = await token(clientFor(newAud), {
        grant_type: "authorization_code", code: swapCode, redirect_uri: redirect, code_verifier: newChallenge.verifier, resource: oldAud,
      })
      expect([swapOld.status, swapOld.body.error]).toEqual([400, "invalid_target"])

      const postTok = await login(memberJar, clientFor(newAud), host)
      expect(audList(postTok.access_token)).toContain(newAud)
      expect(audList(postTok.access_token)).not.toContain(oldAud)

      const jwks = createLocalJWKSet(await (await req(host, "/api/auth/jwks")).json())
      const verifiedOld = await jwtVerify(preTok.access_token, jwks, { issuer: ISSUER, audience: oldAud })
      expect(Array.isArray(verifiedOld.payload.aud) ? verifiedOld.payload.aud : [verifiedOld.payload.aud]).toContain(oldAud)

      const machineRes = await token(clientFor(newAud), { grant_type: "client_credentials", scope: "decisions", resource: `${ORIGIN}/v1/decisions` })
      expect(machineRes.status).toBe(200)
      const machineTok = machineRes.body.access_token as string
      const authzOld = await req(host, "/v1/engine/authorization", {
        method: "POST", headers: { ...json(0), authorization: `Bearer ${machineTok}` },
        body: JSON.stringify({ token: preTok.access_token, org: orgId }),
      })
      expect(authzOld.status).toBe(401)
      const authzNew = await req(host, "/v1/engine/authorization", {
        method: "POST", headers: { ...json(0), authorization: `Bearer ${machineTok}` },
        body: JSON.stringify({ token: postTok.access_token, org: orgId }),
      })
      expect(authzNew.status).toBe(200)
      expect((await authzNew.json()).permissions).toEqual([`${app}:box:read`])

      const decOld = await req(host, "/v1/decisions", {
        method: "POST", headers: { ...json(0), authorization: `Bearer ${machineTok}` },
        body: JSON.stringify({ token: preTok.access_token, org: orgId, permission: `${app}:box:read` }),
      })
      expect(decOld.status).toBe(200)
      expect((await decOld.json()).allow).toBe(false)
      const decNew = await req(host, "/v1/decisions", {
        method: "POST", headers: { ...json(0), authorization: `Bearer ${machineTok}` },
        body: JSON.stringify({ token: postTok.access_token, org: orgId, permission: `${app}:box:read` }),
      })
      expect(decNew.status).toBe(200)
      expect((await decNew.json()).allow).toBe(true)

      // (c) Negatives: rollback on invalid sibling field (m2), unknown keys (m3), non-HTTPS, issuer origin,
      // another app's audience, disabled target, and same-value no-op.
      const agent2Res = await req(host, `/v1/engine/apps/${app}/agent-clients`, {
        jar: admin, method: "POST", headers: { ...json(0), origin: ORIGIN },
        body: JSON.stringify({ name: "Bangchak CLI v2", redirects: ["http://127.0.0.1/callback"] }),
      })
      expect(agent2Res.status).toBe(201)
      const agent2 = (await agent2Res.json()) as { client_id: string }

      const rollbackRes = await patchApp(admin, { audience: rollbackAud, display_name: "x".repeat(101), ...(await su.peek()) })
      expect([rollbackRes.status, (await rollbackRes.json()).code]).toEqual([400, "invalid_display_name"])
      expect((await q<{ audience: string }>(`select audience from acl_app where app=$1`, [app]))[0]).toEqual({ audience: newAud })
      expect(await q(`select 1 from "oauthResource" where identifier=$1`, [rollbackAud])).toEqual([])
      expect(await q<{ resourceId: string }>(`select "resourceId" from "oauthClientResource" where "clientId"=$1`, [agent2.client_id])).toEqual([{ resourceId: newAud }])

      const unknownRes = await patchApp(admin, { audience: unknownKeyAud, nope: 1, ...(await su.peek()) })
      expect([unknownRes.status, (await unknownRes.json()).code]).toEqual([400, "invalid_request"])
      expect((await q<{ audience: string }>(`select audience from acl_app where app=$1`, [app]))[0]).toEqual({ audience: newAud })

      // Admission matches the audit validator: no raw fragment delimiter (an empty one included) and no address in the query.
      for (const bad of ["http://plain.noovoleum.test/api", "https://user:pass@bad.noovoleum.test/api", "https://bad.noovoleum.test/api#frag", "https://bad.noovoleum.test/api#", "https://bad.noovoleum.test/x?contact=devi@example.com", "https://bad.noovoleum.test/x?contact=devi%40example.com", "https://bad.noovoleum.test/v1/devi%40example.com", "https://bad.noovoleum.test/v1/devi@example.com%ZZ", "https://bad.noovoleum.test/api?x=%E0%A4%A", "https://bad.noovoleum.test/a\tpi", "", null, 123]) {
        const res = await patchApp(admin, { audience: bad })
        expect([res.status, (await res.json()).code]).toEqual([400, "invalid_url"])
      }
      for (const sameOrigin of [`${ORIGIN}/api`, `${ORIGIN}/v1/apps`, `${ORIGIN}/v1/decisions`]) {
        const res = await patchApp(admin, { audience: sameOrigin })
        expect([res.status, (await res.json()).code]).toEqual([400, "invalid_audience"])
      }
      const conflict = await patchApp(admin, { audience: otherAud, ...(await su.peek()) })
      expect([conflict.status, (await conflict.json()).code]).toEqual([409, "conflict"])

      const disabledRes = await patchApp(admin, { audience: disabledAud, ...(await su.peek()) })
      expect([disabledRes.status, (await disabledRes.json()).code]).toEqual([409, "resource_disabled"])
      expect((await q<{ disabled: boolean }>(`select disabled from "oauthResource" where identifier=$1`, [disabledAud]))[0]?.disabled).toBe(true)

      // Same-value PATCH is a complete no-op: no acl_revision bump, no acl_change, no acl_audit, no audit_event, no updatedAt touch.
      const beforeNoop = {
        rev: (await q<{ revision: string }>(`select revision::text from acl_revision where one`))[0]!.revision,
        changes: (await q<{ n: number }>(`select count(*)::int n from acl_change where app=$1`, [app]))[0]!.n,
        audits: (await q<{ n: number }>(`select count(*)::int n from acl_audit where what='app.audience' and detail->>'app'=$1`, [app]))[0]!.n,
        events: (await q<{ n: number }>(`select count(*)::int n from audit_event where tbl in ('acl_app','oauthClientResource','oauthResource')`))[0]!.n,
        updatedAt: (await q<{ u: string }>(`select "updatedAt"::text u from "oauthResource" where identifier=$1`, [newAud]))[0]!.u,
      }
      const noop = await patchApp(admin, { audience: newAud, ...(await su.next()) })
      expect([noop.status, await noop.json()]).toEqual([200, { ok: true }])
      expect({
        rev: (await q<{ revision: string }>(`select revision::text from acl_revision where one`))[0]!.revision,
        changes: (await q<{ n: number }>(`select count(*)::int n from acl_change where app=$1`, [app]))[0]!.n,
        audits: (await q<{ n: number }>(`select count(*)::int n from acl_audit where what='app.audience' and detail->>'app'=$1`, [app]))[0]!.n,
        events: (await q<{ n: number }>(`select count(*)::int n from audit_event where tbl in ('acl_app','oauthClientResource','oauthResource')`))[0]!.n,
        updatedAt: (await q<{ u: string }>(`select "updatedAt"::text u from "oauthResource" where identifier=$1`, [newAud]))[0]!.u,
      }).toEqual(beforeNoop)

      // Pre-existing enabled oauthResource (with @ in path — m4) is adopted, its updatedAt refreshed, and the audit detail keeps it.
      const beforeReuseTs = new Date((await q<{ u: Date }>(`select "updatedAt" u from "oauthResource" where identifier=$1`, [reusedAud]))[0]!.u).getTime()
      const reused = await patchApp(admin, { audience: reusedAud, ...(await su.next()) })
      expect([reused.status, await reused.json()]).toEqual([200, { ok: true }])
      const afterReuseTs = new Date((await q<{ u: Date }>(`select "updatedAt" u from "oauthResource" where identifier=$1`, [reusedAud]))[0]!.u).getTime()
      expect(afterReuseTs).toBeGreaterThan(beforeReuseTs)
      expect((await q<{ audience: string }>(`select audience from acl_app where app=$1`, [app]))[0]).toEqual({ audience: reusedAud })
      const finalAudits = await q<{ actor: string; detail: Record<string, unknown> }>(
        `select actor, detail from acl_audit where what='app.audience' and detail->>'app'=$1 order by id`, [app],
      )
      expect(finalAudits.at(-1)).toEqual({ actor: `user:${ids["owner@noov.test"]}`, detail: { app, before: newAud, after: reusedAud } })
    } finally {
      await su?.cleanup()
      if (ownerMember) await qa(`update member set role=$2 where id=$1`, [ownerMember.id, ownerMember.role]).catch(() => {})
      await cli("ceiling", "noovoleum", savedCeiling).catch(() => {})
    }
  }, 90_000)
})

describe("f6 soft delete and re-parent", () => {
  const hex = randomBytes(5).toString("hex")
  const host = () => new URL(ORIGIN).host
  const emails = {
    operator: `f6-raisal-${hex}@noovoleum.test`,
    operatorTwo: `f6-budi-op-${hex}@noovoleum.test`,
    keeper: `f6-sari-${hex}@noovoleum.test`,
    target: `f6-devi-${hex}@nusantara.test`,
    spare: `f6-budi-${hex}@nusantara.test`,
    oldAdmin: `f6-old-${hex}@nusantara.test`,
    newAdmin: `f6-new-${hex}@bangchak.test`,
  }
  const key = (encoded: string) => Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2)))
  const totp = (encoded: string, period = Math.floor(Date.now() / 30_000)) => {
    const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
    const digest = createHmac("sha1", key(encoded)).update(counter).digest()
    return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
  }
  const spent = new Set<string>()
  const fresh = async (encoded: string) => {
    for (let tries = 0; tries < 3; tries++) {
      const now = Date.now()
      for (const offset of [0, 1, -1]) {
        const code = totp(encoded, Math.floor(now / 30_000) + offset)
        if (!spent.has(code)) { spent.add(code); return code }
      }
      await Bun.sleep(30_000 - (now % 30_000) + 250)
    }
    throw new Error("no unspent TOTP code")
  }
  const enrol = async (jar: Jar) => {
    const enable = await req(host(), "/api/auth/two-factor/enable", { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ password: PW }) })
    expect(enable.status).toBe(200)
    const enrollment = await enable.json() as { totpURI: string; backupCodes: string[] }
    const secret = new URL(enrollment.totpURI).searchParams.get("secret")!
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    const verified = await req(host(), "/api/auth/two-factor/verify-totp", { method: "POST", jar,
      headers: { ...json(0), origin: ORIGIN, "x-auth-enrollment": binding }, body: JSON.stringify({ code: totp(secret) }) })
    expect(verified.status).toBe(200)
    return secret
  }
  let operatorJar: Jar, operatorTwoJar: Jar, operatorSecret = "", operatorTwoSecret = "", operatorId = "", operatorTwoId = "", keeperId = "", pin = "", savedCeiling: {resource:string;action:string}[] = []
  const ceilingJson = (rows: {resource:string;action:string}[]) => JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r.resource)).map(([resource, rs]) => [resource, rs!.map((r) => r.action)])))
  const act = (path: string, body: Record<string, unknown>, jar: Jar = operatorJar) => req(host(), path, { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body) })
  const step = async (extra: Record<string, unknown> = {}) => ({ method: "totp", code: await fresh(operatorSecret), ...extra })
  const stepTwo = async (extra: Record<string, unknown> = {}) => ({ method: "totp", code: await fresh(operatorTwoSecret), ...extra })
  const outcome = async (r: Response) => [r.status, (await r.json()).code]
  const org = (id: string) => q<any>(`select id,status,"parentId" parent_id,deleted_at from organization where id=$1`, [id]).then((r) => r[0])
  const user = (id: string) => q<any>(`select id,banned,deleted_at from "user" where id=$1`, [id]).then((r) => r[0])
  const list = async (kind: "orgs" | "users", query = "") => {
    const r = await req(host(), `/v1/engine/${kind}?${query}`, { jar: operatorJar })
    expect(r.status).toBe(200)
    return (await r.json()).items as any[]
  }

  beforeAll(async () => {
    pin = await ORG("noovoleum")
    savedCeiling = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    operatorId = await cli("user", emails.operator, "Raisal Wardana")
    await cli("user", emails.oldAdmin, "Raisal Nusantara")
    await cli("user", emails.newAdmin, "Budi Bangchak")
    keeperId = await cli("user", emails.keeper, "Sari Keeper")
    await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`, [randomUUID(), keeperId, randomUUID()])
    await cli("member", "noovoleum", emails.keeper, "platform_owner")
    operatorTwoId = await cli("user", emails.operatorTwo, "Budi Operator")
    await cli("member", "noovoleum", emails.operator, "platform_admin")
    await cli("member", "noovoleum", emails.operatorTwo, "platform_admin")
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org": ["read", "manage"], "auth:user": ["read", "manage"], "auth:session": ["read", "revoke"], "auth:platform": ["read"] }))
    operatorJar = await signIn(host(), emails.operator)
    operatorSecret = await enrol(operatorJar)
    operatorTwoJar = await signIn(host(), emails.operatorTwo)
    operatorTwoSecret = await enrol(operatorTwoJar)
  }, 120_000)

  afterAll(async () => {
    if (pin) await cli("ceiling", "noovoleum", ceilingJson(savedCeiling))
  })

  test("f6 soft delete and re-parent: unauthenticated, incapable, missing step-up and cheap refusals happen before the debit", async () => {
    const targetId = await cli("user", emails.target, "Devi Lestari")
    const incapable = await signIn(A_HOST, "staff@agrinas.test")
    const del = `/v1/engine/users/${targetId}/delete`
    expect((await req(host(), del, { method: "POST", headers: { ...json(0), origin: ORIGIN }, body: "{}" })).status).toBe(401)
    expect(await outcome(await act(del, await step(), incapable))).toEqual([403, "forbidden"])
    expect(await outcome(await act(del, {}))).toEqual([403, "step_up_required"])

    // Cheap target refusals happen before the proof is spent: the same code remains usable for a valid control.
    const ownerCode = await fresh(operatorSecret)
    expect(await outcome(await act(`/v1/engine/users/${keeperId}/delete`, { method: "totp", code: ownerCode }))).toEqual([409, "owner_invariant"])
    const valid = await act(`/v1/engine/users/${targetId}/delete`, { method: "totp", code: ownerCode })
    expect(valid.status).toBe(200)

    const parent = await cli("org", `f6-parent-${hex}`, "Nusantara Parent", emails.oldAdmin)
    const child = await cli("org", `f6-child-${hex}`, "Nusantara Child", emails.oldAdmin, "--parent", `f6-parent-${hex}`)
    expect(await outcome(await act(`/v1/engine/orgs/${parent}/delete`, {}))).toEqual([409, "org_has_children"])
    expect(await outcome(await act(`/v1/engine/orgs/${pin}/delete`, {}))).toEqual([403, "pinned_org"])
    expect(await outcome(await act(`/v1/engine/orgs/${child}/reparent`, { parent_id: child }))).toEqual([409, "reparent_cycle"])
    expect(await outcome(await act(`/v1/engine/orgs/${child}/reparent`, { parent_id: parent }))).toEqual([409, "already_parent"])
    expect(await outcome(await act(`/v1/engine/orgs/${child}/reparent`, { parent_id: randomUUID() }))).toEqual([404, "parent_not_found"])
  }, 120_000)

  test("f6 soft delete and re-parent: deleted users lose sessions and sign-in, restore reverses it, lists filter and audit rows carry actors", async () => {
    const targetId = await cli("user", emails.spare, "Budi Santoso")
    const first = await signIn(A_HOST, emails.spare)
    await signIn(B_HOST, emails.spare)
    expect((await q(`select id from session where "userId"=$1`, [targetId])).length).toBeGreaterThan(0)
    expect((await act(`/v1/engine/users/${targetId}/delete`, await step())).status).toBe(200)
    expect((await user(targetId)).deleted_at).not.toBeNull()
    expect(await q(`select id from session where "userId"=$1`, [targetId])).toEqual([])
    const stale = await req(A_HOST, "/api/auth/get-session", { jar: first })
    expect(stale.status).toBe(200)
    expect(await stale.json()).toBeNull()
    const retry = await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: emails.spare, password: PW }) })
    expect(retry.status).not.toBe(200)
    const targetSearch = `q=${encodeURIComponent(emails.spare)}`
    expect((await list("users", targetSearch)).some((row) => row.id === targetId)).toBe(false)
    expect((await list("users", `deleted=true&${targetSearch}`)).some((row) => row.id === targetId && row.deleted_at)).toBe(true)
    expect((await act(`/v1/engine/users/${targetId}/restore`, await step())).status).toBe(200)
    expect((await user(targetId)).deleted_at).toBeNull()
    const rows = await q<{what:string;actor:string;detail:Record<string,unknown>}>(`select what,actor,detail from acl_audit where what in ('user.deleted','user.restored') and detail->>'userId'=$1 order by id`, [targetId])
    expect(rows.map((row) => [row.what, row.actor])).toEqual([["user.deleted", `user:${operatorId}`], ["user.restored", `user:${operatorId}`]])
  }, 120_000)

  test("f6 soft delete and re-parent: org deletion eligibility, restore under a deleted parent, re-parent validation, concurrency, audit and N15 visibility", async () => {
    const oldRoot = await cli("org", `f6-oldroot-${hex}`, "Nusantara Energy", emails.oldAdmin)
    const moving = await cli("org", `f6-moving-${hex}`, "Nusantara Retail", emails.oldAdmin, "--parent", `f6-oldroot-${hex}`)
    const newRoot = await cli("org", `f6-newroot-${hex}`, "Bangchak Energy", emails.newAdmin)
    const deepSlugs: string[] = []
    let parentArg: string[] = []
    for (let depth = 0; depth <= 8; depth++) {
      const slug = `f6-d${depth}-${hex}`
      await cli("org", slug, `Bangchak depth ${depth}`, emails.newAdmin, ...parentArg)
      deepSlugs.push(slug)
      parentArg = ["--parent", slug]
    }
    const deepParent = await ORG(deepSlugs[8]!)
    const freeOrg = await cli("org", `f6-free-${hex}`, "Nusantara Free", emails.oldAdmin)
    expect(await outcome(await act(`/v1/engine/orgs/${freeOrg}/reparent`, { parent_id: deepParent }))).toEqual([409, "org_depth"])

    // Delete and restore the moving org before it moves: those rows retain their write-time path for N15.
    expect((await act(`/v1/engine/orgs/${moving}/delete`, await step())).status).toBe(200)
    expect((await org(moving)).deleted_at).not.toBeNull()
    expect((await act(`/v1/engine/orgs/${moving}/restore`, await step())).status).toBe(200)

    // Direct fixture-only legacy state: the route refuses to create it, but eligibility must still treat any deleted ancestor as suspension.
    const legacyChild = randomUUID()
    await qa(`update organization set deleted_at=now() where id=$1`, [moving])
    await qa(`insert into organization(id,name,slug,"createdAt",kind,status,"parentId") values($1,$2,$3,now(),'unit','active',$4)`, [legacyChild, "Legacy child", `f6-legacy-${hex}`, moving])
    // Asserted through the server's own eligibility (the detail route answers `eligible` from the production
    // chain predicate), not a copy of its SQL.
    const legacy = await (await req(host(), `/v1/engine/orgs/${legacyChild}`, { jar: operatorJar })).json()
    expect(legacy.status).toBe("active")
    expect(legacy.eligible).toBe(false)
    const deletedChild = randomUUID()
    await qa(`insert into organization(id,name,slug,"createdAt",kind,status,"parentId",deleted_at) values($1,$2,$3,now(),'unit','active',$4,now())`, [deletedChild, "Deleted child", `f6-deleted-child-${hex}`, moving])
    expect(await outcome(await act(`/v1/engine/orgs/${deletedChild}/restore`, {}))).toEqual([409, "parent_deleted"])
    await qa(`delete from organization where id=any($1)`, [[legacyChild, deletedChild]])
    await qa(`update organization set deleted_at=null where id=$1`, [moving])

    // A deleted target cannot receive children. This fixture state is written directly because the refusal is the point.
    await qa(`update organization set deleted_at=now() where id=$1`, [freeOrg])
    expect(await outcome(await act(`/v1/engine/orgs/${moving}/reparent`, { parent_id: freeOrg }))).toEqual([404, "parent_not_found"])
    await qa(`update organization set deleted_at=null where id=$1`, [freeOrg])
    const membersBefore = await q(`select id,"organizationId","userId",role from member order by id`)
    const firstProof = await fresh(operatorTwoSecret), secondProof = await fresh(operatorTwoSecret)
    const holder = await db.connect()
    await holder.query("begin")
    await holder.query(`select revision from acl_revision where one for update`)
    const one = act(`/v1/engine/orgs/${moving}/reparent`, { method: "totp", code: firstProof, parent_id: newRoot }, operatorTwoJar)
    const two = act(`/v1/engine/orgs/${moving}/reparent`, { method: "totp", code: secondProof, parent_id: newRoot }, operatorTwoJar)
    await Bun.sleep(500)
    await holder.query("commit")
    holder.release()
    const [r1, r2] = await Promise.all([one, two])
    expect([r1.status, r2.status].sort()).toEqual([200, 409])
    const loser = r1.status === 409 ? await r1.json() : await r2.json()
    expect(loser.code).toBe("already_parent")
    expect((await org(moving)).parent_id).toBe(newRoot)
    expect(await q(`select id,"organizationId","userId",role from member order by id`)).toEqual(membersBefore)

    const events = await q<{what:string;actor:string;detail:Record<string,any>;org_path:string[]|null}>(`select what,actor,detail,org_path from acl_audit where what like 'org.%' and detail->>'orgId'=$1 order by id`, [moving])
    expect(events.map((row) => row.what)).toEqual(["org.deleted", "org.restored", "org.reparented"])
    expect(events.slice(0, 2).every((row) => row.actor === `user:${operatorId}`)).toBe(true)
    expect([`user:${operatorId}`, `user:${operatorTwoId}`]).toContain(events[2]!.actor)
    expect(events[0]!.org_path).toEqual([oldRoot, moving])
    expect(events[2]!.detail.affects_descendants).toBe(true)

    // N15: the old org admin still sees pre-move history; the new org admin does not inherit it.
    const oldAdminJar = await signIn(A_HOST, emails.oldAdmin)
    const newAdminJar = await signIn(A_HOST, emails.newAdmin)
    const orgAudit = async (jar: Jar, id: string) => {
      const r = await req(A_HOST, `/v1/orgs/${id}/audit`, { jar })
      expect(r.status).toBe(200)
      return (await r.json()).items as any[]
    }
    const oldItems = await orgAudit(oldAdminJar, oldRoot)
    const newItems = await orgAudit(newAdminJar, newRoot)
    expect(oldItems.some((row) => row.what === "org.deleted" && row.detail?.orgId === moving)).toBe(true)
    expect(newItems.some((row) => row.what === "org.deleted" && row.detail?.orgId === moving)).toBe(false)
  }, 180_000)

  test("f6 soft delete and re-parent: replayed proof is refused and restore/re-parent require step-up too", async () => {
    const email = `f6-replay-${hex}@nusantara.test`
    const targetId = await cli("user", email, "Devi Replay")
    const code = await fresh(operatorTwoSecret)
    expect((await act(`/v1/engine/users/${targetId}/delete`, { method: "totp", code }, operatorTwoJar)).status).toBe(200)
    const second = await cli("user", `f6-replay-two-${hex}@nusantara.test`, "Budi Replay")
    expect(await outcome(await act(`/v1/engine/users/${second}/delete`, { method: "totp", code }, operatorTwoJar))).toEqual([409, "step_up_replayed"])
    expect(await outcome(await act(`/v1/engine/users/${targetId}/restore`, {}))).toEqual([403, "step_up_required"])
    const orgId = await cli("org", `f6-replay-org-${hex}`, "Nusantara Replay", emails.oldAdmin)
    const replayParent = await cli("org", `f6-replay-parent-${hex}`, "Bangchak Replay", emails.newAdmin)
    expect(await outcome(await act(`/v1/engine/orgs/${orgId}/reparent`, { parent_id: replayParent }))).toEqual([403, "step_up_required"])
  }, 120_000)

  test("f6 isolating proofs: the sole usable owner refuses SQL soft-delete, the session trigger refuses a deleted subject by name, an incapable operator is refused before the target exists, and deleted orgs 404 on facts", async () => {
    // D4, the runtime-role mirror of the F2A ban proof with deleted_at in place of banned: the owner invariant is a
    // database rule, so the sole usable owner cannot be soft-deleted even by direct SQL with the actor set.
    const runtime = new pg.Pool({ connectionString: appUrl(), max: 1 })
    const softDelete = async (id: string) => {
      const c = await runtime.connect()
      try {
        await c.query("begin")
        await c.query("select set_config('noov.actor','test:runtime',true)")
        await c.query(`update "user" set deleted_at=now() where id=$1`, [id])
        await c.query("commit")
        return null
      } catch (e) { await c.query("rollback").catch(() => {}); return e as pg.DatabaseError } finally { c.release() }
    }
    const secondEmail = `f6-owner-two-${hex}@noovoleum.test`
    const secondOwner = await cli("user", secondEmail, "Kedua Owner")
    const secondPasskey = randomUUID(), secondCredential = randomUUID()
    // The sole-owner premise is suite-relative: whole-file, earlier describes leave factor-backed owners on the
    // platform org (the F2A setup restores one in its afterAll). Snapshot every other owner, demote, restore below.
    const savedOwners = await q<{ id: string; userId: string; role: string; "createdAt": Date }>(`select id,"userId",role,"createdAt" from member
      where "organizationId"=$1 and "userId" <> $2
        and exists (select 1 from unnest(string_to_array(role,',')) r where r='platform_owner')`, [pin, keeperId])
    try {
      if (savedOwners.length) await qaRepair(`delete from member where id=any($1)`, [savedOwners.map((r) => r.id)])
      expect((await softDelete(keeperId))?.code).toBe("NO001")
      expect((await user(keeperId)).deleted_at).toBeNull()
      // With a second usable owner the same write is legal (going to one, not zero).
      await cli("member", "noovoleum", secondEmail, "platform_owner")
      await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,'fixture',$2,$3,0,'singleDevice',false,now())`,
        [secondPasskey, secondOwner, secondCredential])
      expect(await softDelete(keeperId)).toBeNull()
      expect((await user(keeperId)).deleted_at).not.toBeNull()
      // D4: the trigger, not the engine, is the last line — a privileged session insert for a deleted subject is
      // refused by name, while the same insert for a live subject still works.
      const sessionInsert = (userId: string) => qa(`insert into session (id, "expiresAt", token, "createdAt", "updatedAt", "userId") values ($1, now() + interval '7 days', $2, now(), now(), $3)`,
        [randomUUID(), `f6-iso-${randomBytes(12).toString("hex")}`, userId]).then(() => null).catch((e) => e as pg.DatabaseError)
      const refused = await sessionInsert(keeperId)
      expect(refused?.message).toContain("inactive session subject")
      expect((await sessionInsert(secondOwner))).toBeNull()
      await qa(`update "user" set deleted_at=null where id=$1`, [keeperId])
      expect((await user(keeperId)).deleted_at).toBeNull()
    } finally {
      await runtime.end()
      await qaRepair(`delete from session where "userId"=$1`, [secondOwner]).catch(() => {})
      await qaRepair(`delete from passkey where id=$1`, [secondPasskey]).catch(() => {})
      await qaRepair(`delete from member where "userId"=$1 and "organizationId"=$2`, [secondOwner, pin]).catch(() => {})
      await qaRepair(`delete from "user" where id=$1`, [secondOwner]).catch(() => {})
      await qa(`update "user" set deleted_at=null where id=$1`, [keeperId]).catch(() => {})
      for (const row of savedOwners) await qaRepair(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,$5) on conflict(id) do nothing`,
        [row.id, pin, row.userId, row.role, row.createdAt]).catch(() => {})
    }
    // D4: an incapable operator is refused on capability before the (nonexistent) target is judged.
    const incapable = await signIn(A_HOST, "staff@agrinas.test")
    expect(await outcome(await act(`/v1/engine/users/${randomUUID()}/delete`, await step(), incapable))).toEqual([403, "forbidden"])
    // D4: facts read the org only while it exists — the page answers 200 (and non-empty) before the delete, 404 after.
    // The bearer is minted through the proven §3 agrinas/nexus pair; a fresh app carries no effective grants.
    const factsEmail = `f6-facts-${hex}@agrinas.test`
    await cli("user", factsEmail, "Fakta Admin")
    await cli("member", "agrinas", factsEmail, "member")
    // The builtin member role carries no app permission (nobody@ proves it); §3's custom site_manager role carries nexus:box:read.
    await qa(`update member set role = 'site_manager' where "organizationId" = (select id from organization where slug = 'agrinas') and "userId" = (select id from "user" where email = $1)`, [factsEmail])
    const factsOrg = await cli("org", `f6-facts-${hex}`, "Nusantara Fakta", factsEmail, "--parent", "agrinas")
    const bearer = (await login(await signIn(host(), factsEmail), nexus)).access_token as string
    const facts = () => req(new URL(ORIGIN).host, `/v1/orgs/${factsOrg}`, { headers: { authorization: `Bearer ${bearer}` } })
    const before = await facts()
    expect(before.status).toBe(200)
    expect(Object.keys(await before.json()).length).toBeGreaterThan(0)
    expect((await act(`/v1/engine/orgs/${factsOrg}/delete`, await step())).status).toBe(200)
    expect((await facts()).status).toBe(404)
    await act(`/v1/engine/orgs/${factsOrg}/restore`, await step())
  }, 180_000)

  test("f6 legacy audit rows: a pre-migration row without org_path stays visible to the moving org's own admin, and to nobody outside it", async () => {
    // D5: rows written before the org_path column carry no path; the audit read resolves them from detail.orgId, so
    // the org's own admin still sees its history while the new admin and an ancestor's admin do not.
    const ga = `f6-gp-${hex}@nusantara.test`, oa = `f6-legacy-old-${hex}@nusantara.test`, na = `f6-legacy-new-${hex}@bangchak.test`
    await cli("user", ga, "Nenek Admin"), await cli("user", oa, "Lama Admin"), await cli("user", na, "Baru Admin")
    const grand = await cli("org", `f6-gp-${hex}`, "Nusantara Grand", ga)
    const root = await cli("org", `f6-root-${hex}`, "Nusantara Legacy", oa, "--parent", `f6-gp-${hex}`)
    const moving = await cli("org", `f6-move-${hex}`, "Nusantara Moved", oa, "--parent", `f6-root-${hex}`)
    await cli("org", `f6-new-${hex}`, "Bangchak Legacy", na)
    const [oaId] = await q<{ id: string }>(`select id from "user" where email=$1`, [oa])
    await qa(`insert into acl_audit(actor,what,detail) values($1,'org.deleted',jsonb_build_object('orgId',$2::text))`, [`user:${oaId!.id}`, moving])
    const audit = async (jar: Jar, org: string) => {
      const r = await req(host(), `/v1/orgs/${org}/audit?limit=200`, { jar, headers: { accept: "application/json" } })
      if (r.status !== 200) return null
      return (await r.json() as { items: { detail: { orgId?: string } }[] }).items
    }
    const oldJar = await signIn(host(), oa), newJar = await signIn(host(), na), grandJar = await signIn(host(), ga)
    expect((await audit(oldJar, moving))!.some((row) => row.detail.orgId === moving)).toBe(true)
    expect((await audit(oldJar, root))!.some((row) => row.detail.orgId === moving)).toBe(false) // the null path does not resurface on the parent's page
    expect(await audit(newJar, moving)).toBeNull() // the new admin is not a member of the moving org
    expect((await audit(newJar, await ORG(`f6-new-${hex}`)))!.some((row) => row.detail.orgId === moving)).toBe(false)
    expect(await audit(grandJar, moving)).toBeNull() // the old root's parent is not a member of the moving org
    expect((await audit(grandJar, grand))!.some((row) => row.detail.orgId === moving)).toBe(false)
  }, 120_000)
})


describe("f7 one row per write: every audited write yields exactly one audit-class outbox row", () => {
  const host = () => new URL(ORIGIN).host
  const tag = randomBytes(4).toString("hex")
  type Row = { event_id: string; type: string; subject: string; data: Record<string, any> }
  const forOrg = (orgId: string) => q<Row>(`select event_id,type,subject,data from event_outbox where class='audit' and (subject=$1 or data->>'org_id'=$2) order by at,event_id`, [`org:${orgId}`, orgId])
  const forSession = (sid: string) => q<Row>(`select event_id,type,subject,data from event_outbox where class='audit'
    and (subject=$1 or data->>'session_id'=$2 or (data->>'table'='session' and data->>'row_id'=$2)) order by at,event_id`, [`session:${sid}`, sid])
  const allAudit = () => q<Row>(`select event_id,type,subject,data from event_outbox where class='audit' order by at,event_id`)
  /** Rows one write adds to a scope: count before/after in the same test, MEASURE line for the PR's table. */
  const added = async (kind: string, scope: () => Promise<Row[]>, write: () => Promise<unknown>) => {
    const before = new Set((await scope()).map((r) => r.event_id))
    await write()
    const rows = (await scope()).filter((r) => !before.has(r.event_id))
    console.log(`MEASURE one-row kind=${kind} audit_rows=${rows.length} types=${rows.map((r) => r.type).join(",")}`)
    return rows
  }
  const expectOne = (rows: Row[], type: string, data: Record<string, unknown>) => {
    expect(rows.map((r) => r.type)).toEqual([type])
    expect(rows[0]!.data).toMatchObject(data)
    expect(typeof rows[0]!.data.audit_event_id).toBe("number") // the raw row's identifier rides on the merged row
  }
  const owner = "owner@agrinas.test"
  const newOrg = async (label: string) => { const slug = `f7r-${label}-${tag}`; return { slug, id: await cli("org", slug, `F7 ${label}`, owner) } }
  const nativePost = (jar: Jar, path: string, body: unknown) =>
    req(A_HOST, `/api/auth/organization/${path}`, { method: "POST", jar, headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify(body) })
  const ceilingJson = (rows: { resource: string; action: string }[]) =>
    JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r.resource)).map(([r, rs]) => [r, rs!.map((x) => x.action)])))

  let pin = "", operator: Jar, su: Awaited<ReturnType<typeof enrollStepUp>>, ownerMember: { id: string; role: string } | undefined
  let savedCeiling: { resource: string; action: string }[] = []
  const engine = (method: string, path: string, body?: unknown) => req(host(), `/v1/engine${path}`, { jar: operator, method, headers: { ...json(0), origin: ORIGIN }, ...(body !== undefined && { body: JSON.stringify(body) }) })

  beforeAll(async () => {
    pin = await ORG("noovoleum")
    ownerMember = (await q(`select m.id, m.role from member m where m."organizationId"=$1 and m."userId"=$2`, [pin, ids["owner@noov.test"]]))[0]
    savedCeiling = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    if (ownerMember) await qa(`update member set role='platform_owner' where id=$1`, [ownerMember.id])
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:org": ["read", "manage"], "auth:user": ["read", "manage"], "auth:session": ["read", "revoke"] }))
    operator = await signIn(host(), "owner@noov.test")
    su = await enrollStepUp(host(), operator, ids["owner@noov.test"]!)
  }, 120_000)
  afterAll(async () => {
    await su?.cleanup()
    if (ownerMember) await qa(`update member set role=$2 where id=$1`, [ownerMember.id, ownerMember.role]).catch(() => {})
    await cli("ceiling", "noovoleum", ceilingJson(savedCeiling)).catch(() => {})
  })

  test("ceiling write: the semantic row replaces the per-row raw rows", async () => {
    const org = await newOrg("ceiling")
    const rows = await added("ceiling", () => forOrg(org.id), () => cli("ceiling", org.slug, JSON.stringify({ "nexus:box": ["read", "command"], "warden:run": ["read"] })))
    expectOne(rows, "org.ceiling.updated", { org_id: org.id, permissions: { "nexus:box": ["read", "command"], "warden:run": ["read"] } })
    // CONTRACT §9: the contract-class row stays its own class, one per (type, subject) per write.
    const contract = await q(`select type,subject_version::int v from event_outbox where class='contract' and subject=$1 and type='org.ceiling.updated'`, [`org:${org.id}`])
    expect(contract).toEqual([{ type: "org.ceiling.updated", v: 1 }])
  }, 60_000)

  test("native membership and invitation writes (Better Auth's own transaction, writeAudit on pool): one row each", async () => {
    const org = await newOrg("native")
    const email = `f7r-member-${tag}@agrinas.test`
    const userId = await cli("user", email, "F7 Member")
    const ownerJar = await signIn(A_HOST, owner)
    let memberId = ""
    expectOne(await added("member.add", () => forOrg(org.id), () => cli("member", org.slug, email, "member")),
      "org.member.added", { org_id: org.id, user_id: userId, role: "member" })
    memberId = (await q(`select id from member where "organizationId"=$1 and "userId"=$2`, [org.id, userId]))[0].id
    expectOne(await added("member.role", () => forOrg(org.id), async () => expect((await nativePost(ownerJar, "update-member-role", { organizationId: org.id, memberId, role: "admin" })).status).toBe(200)),
      "org.member.role_changed", { org_id: org.id, user_id: userId, role: "admin", previous_role: "member" })
    let invitationId = ""
    expectOne(await added("invitation.create", () => forOrg(org.id), async () => {
      const r = await nativePost(ownerJar, "invite-member", { organizationId: org.id, email: `f7r-invitee-${tag}@agrinas.test`, role: "member" })
      expect(r.status).toBe(200)
      invitationId = (await r.json()).id
    }), "org.invitation.created", { org_id: org.id, role: "member" })
    expectOne(await added("invitation.cancel", () => forOrg(org.id), async () => expect((await nativePost(ownerJar, "cancel-invitation", { invitationId })).status).toBe(200)),
      "org.invitation.cancelled", { org_id: org.id, role: "member" })
    expectOne(await added("member.remove", () => forOrg(org.id), async () => expect((await nativePost(ownerJar, "remove-member", { organizationId: org.id, memberIdOrEmail: email })).status).toBe(200)),
      "org.member.removed", { org_id: org.id, user_id: userId })
    const leaver = `f7r-leaver-${tag}@agrinas.test`
    const leaverId = await cli("user", leaver, "F7 Leaver")
    await cli("member", org.slug, leaver, "member")
    const leaverJar = await signIn(A_HOST, leaver)
    expectOne(await added("member.leave", () => forOrg(org.id), async () => expect((await nativePost(leaverJar, "leave", { organizationId: org.id })).status).toBe(200)),
      "org.member.removed", { org_id: org.id, user_id: leaverId, via: "leave" })
  }, 120_000)

  test("accept-invitation is two provider transactions: the invitation row, then the member row", async () => {
    const org = await newOrg("accept")
    const ownerJar = await signIn(A_HOST, owner)
    const email = `f7r-accept-${tag}@agrinas.test`
    const userId = await cli("user", email, "F7 Accept")
    const inviteeJar = await signIn(A_HOST, email)
    const invited = await nativePost(ownerJar, "invite-member", { organizationId: org.id, email, role: "member" })
    expect(invited.status).toBe(200)
    const invitationId = (await invited.json()).id as string
    const rows = await added("accept-invitation", () => forOrg(org.id), async () =>
      expect((await nativePost(inviteeJar, "accept-invitation", { invitationId })).status).toBe(200))
    expect(rows.map((r) => r.type)).toEqual(["audit.invitation.update", "org.member.added"])
    expect(rows[0]!.data).toMatchObject({ table: "invitation", operation: "update", row_id: invitationId })
    expect(rows[1]!.data).toMatchObject({ org_id: org.id, user_id: userId, role: "member", via: "invitation" })
  }, 120_000)

  test("a typed member row does not suppress another table's raw row in the same transaction", async () => {
    const org = await newOrg("mixed")
    const email = `f7r-mixed-${tag}@agrinas.test`
    const userId = await cli("user", email, "F7 Mixed")
    const rows = await added("sql.mixed-typed-member-organization", () => forOrg(org.id), async () => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
        await c.query(`update organization set name=name||'!' where id=$1`, [org.id])
        await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'member',now())`, [randomUUID(), org.id, userId])
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    })
    expect(rows.map((r) => r.type).sort()).toEqual(["audit.organization.update", "org.member.added"])
    expect(rows.find((r) => r.type === "audit.organization.update")!.data).toMatchObject({ table: "organization", operation: "update", row_id: org.id })
    expect(rows.find((r) => r.type === "org.member.added")!.data).toMatchObject({ org_id: org.id, user_id: userId, role: "member" })
  }, 60_000)

  test("a typed member row suppresses only its own row: another member's raw row in the same transaction stands", async () => {
    const org = await newOrg("sametable")
    const ua = await cli("user", `f7r-st-a-${tag}@agrinas.test`, "F7 Same Table A")
    const ub = await cli("user", `f7r-st-b-${tag}@agrinas.test`, "F7 Same Table B")
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'member',now())`, [randomUUID(), org.id, ua])
    await qa(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'member',now())`, [randomUUID(), org.id, ub])
    const rows = await added("sql.same-table-typed-raw", () => forOrg(org.id), async () => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
        await c.query(`update member set role='admin' where "userId"=$1 and "organizationId"=$2`, [ua, org.id])
        await c.query(`update member set "createdAt"=now() where "userId"=$1 and "organizationId"=$2`, [ub, org.id])
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    })
    expect(rows.map((r) => r.type).sort()).toEqual(["audit.member.update", "org.member.role_changed"])
    const b = (await q<{ id: string }>(`select id from member where "userId"=$1 and "organizationId"=$2`, [ub, org.id]))[0]!.id
    expect(rows.find((r) => r.type === "audit.member.update")!.data).toMatchObject({ table: "member", operation: "update", row_id: b })
  }, 60_000)

  test("two invitation writes to one org in a transaction stay two rows (the dedup key keeps row identity)", async () => {
    const org = await newOrg("twinvite")
    const rows = await added("sql.two-invitations", () => forOrg(org.id), async () => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
        for (const e of [`f7r-twi-a-${tag}@agrinas.test`, `f7r-twi-b-${tag}@agrinas.test`])
          await c.query(`insert into invitation (id, "organizationId", email, role, status, "inviterId", "expiresAt", "createdAt")
            values ($1, $2, $3, 'member', 'pending', $4, now() + interval '1 day', now())`,
            [randomUUID(), org.id, e, (await q<{ id: string }>(`select id from "user" where email='owner@agrinas.test'`))[0]!.id])
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    })
    expect(rows.map((r) => r.type)).toEqual(["org.invitation.created", "org.invitation.created"])
    // Identical payloads (emails are PII and live in the sidecar) with distinct audit_event_ids: the write identity is the row, not the payload.
    const ids = rows.map((r) => (r.data as { audit_event_id: number }).audit_event_id)
    expect(new Set(ids).size).toBe(2)
  }, 60_000)

  test("FLUSH_OUTBOX_NOW fires a pending flush before audit_event DDL", async () => {
    const { FLUSH_OUTBOX_NOW } = await import("../server/audit-write.ts")
    const org = await newOrg("flushguard")
    try {
      const rows = await added("sql.flush-outbox-now", () => forOrg(org.id), async () => {
        const c = await db.connect()
        try {
          await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
          await c.query(`update organization set name=name||'!' where id=$1`, [org.id])
          await c.query(FLUSH_OUTBOX_NOW)
          await c.query(`alter table audit_event add column if not exists f7r_flush_probe integer`)
          await c.query("commit")
        } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
      })
      expect(rows.map((r) => r.type)).toEqual(["audit.organization.update"])
    } finally { await db.query(`alter table audit_event drop column if exists f7r_flush_probe`).catch(() => {}) }
  }, 60_000)

  test("a null staged org path cannot fail the business write at commit", async () => {
    const org = await newOrg("nullpath")
    const rows = await added("sql.null-org-path", () => forOrg(org.id), async () => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
        const audit = (await c.query<{ id: string }>(`insert into audit_event(tbl,op,actor,operation,row_id) values('organization','UPDATE','test:f7','null-path',$1) returning id::text`, [org.id])).rows[0]!.id
        await c.query(`select public.noov_stage(jsonb_build_object('k','audit','a',$1::bigint,'t','audit.organization.update','s',$2::text,
          'p',to_jsonb(null::text[]),'d',jsonb_build_object('table','organization','operation','update','row_id',$3::text,'audit_event_id',$1::bigint)))`, [audit, `org:${org.id}`, org.id])
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    })
    expect(rows.map((r) => r.type)).toEqual(["audit.organization.update"])
    expect(rows[0]!.data).toMatchObject({ table: "organization", operation: "update", row_id: org.id })
  }, 30_000)

  test("org role create and update (roleGuard runs on pool before the write): one row each", async () => {
    const org = await newOrg("role")
    await cli("ceiling", org.slug, JSON.stringify({ "nexus:box": ["read"] }))
    const ownerJar = await signIn(A_HOST, owner)
    const role = `f7r_${tag}`, permission = { "nexus:box": ["read"] }
    expectOne(await added("role.create", () => forOrg(org.id), async () => expect((await nativePost(ownerJar, "create-role", { organizationId: org.id, role, permission })).status).toBe(200)),
      "org.role.created", { org_id: org.id, role, permission })
    const roleId = (await q(`select id from "organizationRole" where "organizationId"=$1 and role=$2`, [org.id, role]))[0].id
    expectOne(await added("role.update", () => forOrg(org.id), async () => expect((await nativePost(ownerJar, "update-role", { organizationId: org.id, roleId, data: { permission } })).status).toBe(200)),
      "org.role.updated", { org_id: org.id, role, permission })
  }, 60_000)

  test("engine member writes (writeAudit in the writing transaction): one row each", async () => {
    const org = await newOrg("engine")
    const email = `f7r-eng-${tag}@agrinas.test`
    const userId = await cli("user", email, "F7 Engine Member")
    let memberId = ""
    expectOne(await added("engine.member.add", () => forOrg(org.id), async () => {
      const r = await engine("POST", `/orgs/${org.id}/members`, { email, role: "member" })
      expect(r.status).toBe(201)
      memberId = (await r.json()).id
    }), "org.member.added", { org_id: org.id, user_id: userId, role: "member" })
    expectOne(await added("engine.member.role", () => forOrg(org.id), async () => expect((await engine("PATCH", `/orgs/${org.id}/members/${memberId}`, { role: "admin" })).status).toBe(200)),
      "org.member.role_changed", { org_id: org.id, user_id: userId, role: "admin", previous_role: "member" })
    expectOne(await added("engine.member.remove", () => forOrg(org.id), async () => expect((await engine("DELETE", `/orgs/${org.id}/members/${memberId}`)).status).toBe(200)),
      "org.member.removed", { org_id: org.id, user_id: userId })
  }, 60_000)

  test("org status and re-parent: one audit-class row and one contract-class row each", async () => {
    const org = await newOrg("status"), moving = await newOrg("moving"), parent = await newOrg("parent")
    const contract = (id: string) => q<{ type: string }>(`select type from event_outbox where class='contract' and subject=$1 and type=any('{org.status_changed,org.reparented}') order by at,event_id`, [`org:${id}`])
    const contractBefore = (await contract(org.id)).length
    expectOne(await added("org.status", () => forOrg(org.id), async () => expect((await engine("PATCH", `/orgs/${org.id}`, { status: "suspended" })).status).toBe(200)),
      "organization.status_changed", { org_id: org.id, status: "suspended", previous_status: "active" })
    expect((await contract(org.id)).slice(contractBefore).map((r) => r.type)).toEqual(["org.status_changed"])
    expectOne(await added("org.reparent", () => forOrg(moving.id), async () =>
      expect((await engine("POST", `/orgs/${moving.id}/reparent`, { parent_id: parent.id, ...(await su.next()) })).status).toBe(200)),
      "org.reparented", { org_id: moving.id, parent_id: parent.id })
  }, 120_000)

  test("session end: the provider delete's own transaction yields one session.ended row, the engine intent one more", async () => {
    // Client-authenticated end (POST /v1/sessions/{sid}/end): no engine transaction, so the delete trigger alone writes the row.
    const t = await login(await signIn(A_HOST, "staff@agrinas.test"), nexus)
    const sid = decodeJwt(t.id_token).sid as string
    const rows = await added("session.end(client)", () => forSession(sid), async () =>
      expect((await req(host(), `/v1/sessions/${sid}/end`, { method: "POST", headers: { authorization: basic(nexus) } })).status).toBe(204))
    expectOne(rows, "session.ended", { session_id: sid })
    // Console end: end_requested commits with the step-up spend (writeAudit in its transaction), then the delete, then the
    // outcome row that writeAudit(pool) used to add on top of the trigger's. The provider delete is ONE write: one row.
    const email = `f7r-sess-${tag}@agrinas.test`
    const target = await cli("user", email, "F7 Session")
    await signIn(A_HOST, email)
    const engineSid = (await q(`select id from session where "userId"=$1 order by "createdAt" desc limit 1`, [target]))[0].id
    const both = await added("session.end(engine)", () => forSession(engineSid), async () =>
      expect((await engine("POST", `/sessions/${engineSid}/end`, await su.next())).status).toBe(200))
    expect(both.map((r) => r.type).sort()).toEqual(["session.end_requested", "session.ended"])
  }, 120_000)

  test("user delete is one row for the whole transaction; a ban with no semantic event is still exactly one", async () => {
    const email = `f7r-del-${tag}@agrinas.test`
    const target = await cli("user", email, "F7 Deleted")
    await signIn(A_HOST, email)
    const rows = await added("user.delete", allAudit, async () =>
      expect((await engine("POST", `/users/${target}/delete`, await su.next())).status).toBe(200))
    expectOne(rows, "user.deleted", { user_id: target })

    const email2 = `f7r-ban-${tag}@agrinas.test`
    const banned = await cli("user", email2, "F7 Banned")
    const bannedRows = await added("user.ban", () => q<Row>(`select event_id,type,subject,data from event_outbox where class='audit' and subject=$1 order by at,event_id`, [`user:${banned}`]), async () =>
      expect((await engine("PATCH", `/users/${banned}`, { suspended: true, ...(await su.next()) })).status).toBe(200))
    expect(bannedRows.map((r) => r.type)).toEqual(["audit.user.update"]) // no writeAudit: the row change stands, once, never zero
  }, 120_000)

  test("writes with no semantic event: one row per distinct row write, never zero, nothing from a rollback", async () => {
    const org = await newOrg("sql")
    const multi = await added("sql.ceiling.3rows", () => forOrg(org.id), () => qa(`insert into acl_org_ceiling(org_id,resource,action) values($1,'a','read'),($1,'a','write'),($1,'b','read')`, [org.id]))
    expect(multi.map((r) => r.type)).toEqual(["audit.acl_org_ceiling.insert"])
    expect(multi[0]!.data).toMatchObject({ table: "acl_org_ceiling", operation: "insert", row_id: org.id })
    expect(typeof multi[0]!.data.audit_event_id).toBe("number")
    const rename = await added("sql.organization.update", () => forOrg(org.id), () => qa(`update organization set name=name||'!' where id=$1`, [org.id]))
    expect(rename.map((r) => r.type)).toEqual(["audit.organization.update"])
    // Two different tables in one transaction are two writes.
    const two = await added("sql.two-tables", () => forOrg(org.id), async () => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
        await c.query(`update organization set name=name||'?' where id=$1`, [org.id])
        await c.query(`insert into acl_org_ceiling(org_id,resource,action) values($1,'c','read')`, [org.id])
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    })
    expect(two.map((r) => r.type).sort()).toEqual(["audit.acl_org_ceiling.insert", "audit.organization.update"])
    const rolled = await added("sql.rollback", () => forOrg(org.id), async () => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7',true)")
        await c.query(`update organization set name=name||'#' where id=$1`, [org.id])
        await c.query("rollback")
      } finally { c.release() }
    })
    expect(rolled).toEqual([])
  }, 60_000)
})

describe("f7 one row per write: the merged row reaches the stdout and otlp sinks", () => {
  const tag = randomBytes(4).toString("hex")
  const runtime = async <A>(f: (app: pg.Pool) => Promise<A>): Promise<A> => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try { return await f(app) } finally { await app.end() }
  }
  const flush = async () => { for (;;) if (!(await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1000)`))[0]?.assigned) break }
  const atHead = async (sink: string, epoch = "1") => {
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const lease = randomUUID()
    expect((await q(`select noov_outbox_advance_cursor($1,$2,0::bigint,$3::uuid,$4::bigint,$5::uuid,60,null,null) ok`, [sink, epoch, lease, head, lease]))[0].ok).toBe(true)
    return lease
  }

  test("a ceiling write is one audit line on stdout and one OTLP log record, carrying the semantic fields and audit_event_id", async () => {
    const stdout = await import("../server/" + "outbox.ts") as any, otlp = await import("../server/" + "outbox-otlp.ts") as any
    const slug = `f7r-sink-${tag}`
    const orgId = await cli("org", slug, "F7 Sink", "owner@agrinas.test")
    const stdoutLease = await atHead("stdout", `f7r-${tag}`), otlpLease = await atHead(`f7r-otlp-${tag}`)
    await cli("ceiling", slug, JSON.stringify({ "nexus:box": ["read"], "warden:run": ["read"] }))
    await flush()
    const mine = (r: any) => r.class === "audit" && (r.subject === `org:${orgId}` || r.data?.org_id === orgId)

    const chunks: string[] = [], originalWrite = process.stdout.write
    process.stdout.write = ((chunk: unknown, a?: unknown, b?: unknown) => {
      chunks.push(String(chunk))
      const done = typeof a === "function" ? a : b
      if (typeof done === "function") (done as () => void)()
      return true
    }) as any
    try { await runtime((app) => stdout.runStdoutSinkOnce(app, { epoch: `f7r-${tag}`, leaseToken: stdoutLease, limit: 1000 })) } finally { process.stdout.write = originalWrite }
    const lines = chunks.flatMap((c) => c.split("\n")).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }).filter(mine)
    expect(lines.map((l) => l.type)).toEqual(["org.ceiling.updated"])
    expect(lines[0].data).toMatchObject({ org_id: orgId, permissions: { "nexus:box": ["read"], "warden:run": ["read"] } })
    expect(typeof lines[0].data.audit_event_id).toBe("number")

    const bodies: any[] = []
    const collector = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) { bodies.push(await r.json()); return Response.json({}) } })
    try {
      const result = await runtime((app) => otlp.runOtlpSinkOnce(app, { sink: `f7r-otlp-${tag}`, endpoint: `http://127.0.0.1:${(collector as any).port}`, leaseToken: otlpLease, maxAttempts: 1, sleep: async () => {} }))
      expect(result).toMatchObject({ held: false, retrying: false })
      const records = bodies.flatMap((b) => b.resourceLogs[0].scopeLogs[0].logRecords as any[]).map((r) => JSON.parse(r.body.stringValue)).filter(mine)
      expect(records.map((r) => r.type)).toEqual(["org.ceiling.updated"])
      expect(records[0].data).toMatchObject({ org_id: orgId })
      expect(typeof records[0].data.audit_event_id).toBe("number")
    } finally { collector.stop(true) }
  }, 60_000)
})

describe("f7 one row per write: PR 103 review carry-overs", () => {
  const flush = async () => { for (;;) if (!(await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1000)`))[0]?.assigned) break }
  const runtime = async <A>(f: (app: pg.Pool) => Promise<A>): Promise<A> => {
    const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
    try { return await f(app) } finally { await app.end() }
  }

  test("a failed stdout write does not leave an error listener behind on the next pass", async () => {
    const outbox = await import("../server/" + "outbox.ts") as any
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const epoch = `f7r-listener-${randomUUID()}`, lease = randomUUID()
    await q(`select noov_outbox_advance_cursor($1,$2,0::bigint,$3::uuid,$4::bigint,$5::uuid,60,null,null)`, ["stdout", epoch, lease, head, lease])
    await qa(`insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data) values($1,null,clock_timestamp(),'audit','test.event',1,$2,1,'{}','{}')`, [randomUUID(), `test:f7r-${epoch}`])
    await flush()
    const originalWrite = process.stdout.write, baseline = process.stdout.listenerCount("error")
    process.stdout.write = ((_chunk: unknown, a?: unknown, b?: unknown) => {
      const done = typeof a === "function" ? a : b
      if (typeof done === "function") (done as (e: Error) => void)(new Error("f7r write failed"))
      return true
    }) as any
    try {
      for (let pass = 0; pass < 3; pass++) await expect(runtime((app) => outbox.runStdoutSinkOnce(app, { epoch, leaseToken: lease, limit: 10 }))).rejects.toThrow("f7r write failed")
      await Bun.sleep(20) // the listener is dropped on the next macrotask
    } finally { process.stdout.write = originalWrite }
    expect(process.stdout.listenerCount("error")).toBe(baseline)
  }, 30_000)

  test("the otlp retry gate is the database clock plus the delay, whatever the pod's clock says", async () => {
    const otlp = await import("../server/" + "outbox-otlp.ts") as any
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const sink = `f7r-skew-${randomBytes(4).toString("hex")}`, lease = randomUUID()
    await q(`select noov_outbox_advance_cursor($1,'1',0::bigint,$2::uuid,$3::bigint,$4::uuid,60,null,null)`, [sink, lease, head, lease])
    await qa(`insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data) values($1,null,clock_timestamp(),'audit','test.event',1,$2,1,'{}','{}')`, [randomUUID(), `test:f7r-${sink}`])
    await flush()
    const collector = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("busy", { status: 503 }) })
    const realNow = Date.now
    Date.now = () => realNow() + 3_600_000 // a pod whose clock is an hour fast
    try {
      const first = await runtime((app) => otlp.runOtlpSinkOnce(app, { sink, endpoint: `http://127.0.0.1:${(collector as any).port}`, leaseToken: lease, maxAttempts: 1, baseDelayMs: 1000, timeoutMs: 500, sleep: async () => {} }))
      expect(first).toMatchObject({ retrying: true })
    } finally { Date.now = realNow; collector.stop(true) }
    const [gate] = await q<{ seconds: number }>(`select extract(epoch from next_retry_at - clock_timestamp())::float8 seconds from outbox_cursor where sink=$1 and epoch='1'`, [sink])
    expect(gate!.seconds).toBeGreaterThan(0)
    expect(gate!.seconds).toBeLessThanOrEqual(10.5)
  }, 30_000)

  test("the previous build's timestamptz pin_batch overload still pins through the database clock", async () => {
    await flush()
    const head = Number((await q<{ seq: string | null }>(`select max(seq)::text seq from event_outbox`))[0]!.seq ?? 0)
    const sink = `f7r-pin-shim-${randomBytes(4).toString("hex")}`, lease = randomUUID()
    await q(`select noov_outbox_advance_cursor($1,'1',0::bigint,$2::uuid,$3::bigint,$4::uuid,60,null,null)`, [sink, lease, head, lease])
    const [pinned] = await q<{ ok: boolean }>(`select noov_outbox_pin_batch($1,'1',$2::bigint,$3::uuid,60,2,(clock_timestamp()+interval '3 seconds')::timestamptz,$4::bigint) ok`, [sink, head, lease, head + 1])
    expect(pinned!.ok).toBe(true)
    const [gate] = await q<{ seconds: number }>(`select extract(epoch from next_retry_at - clock_timestamp())::float8 seconds from outbox_cursor where sink=$1 and epoch='1'`, [sink])
    expect(gate!.seconds).toBeGreaterThan(0)
    expect(gate!.seconds).toBeLessThanOrEqual(3.5)
  }, 30_000)

  test("CONSOLE §4.4 says the pin lasts until it is acknowledged or reconciled", async () => {
    const doc = await Bun.file("contract/CONSOLE.md").text()
    expect(doc).toMatch(/`pending_last_seq`\s+until it is\s+acknowledged or reconciled/)
    expect(doc).not.toMatch(/acknowledged or held/)
  })
})

// ---- AUTH-14: the shared server spawn helper -------------------------------------------------------------------------
describe("f7 proof harness: a server that dies on start says why", () => {
  test("the failure message names the exit code, shows both tails and ENDS with stderr, even for a child that dies at once", async () => {
    for (let i = 0; i < 20; i++) {
      const dead = spawnServer([NODE, "-e", `console.log("harness-out-${i}"); console.error("harness-marker-${i}"); process.exit(3)`], env)
      const failure = await waitHealthy(`http://127.0.0.1:${await freePort()}`, "probe server", dead).then(() => "", (e: Error) => e.message)
      expect(failure).toMatch(new RegExp(`^probe server did not start\\n--- server 0 exit=3; stdout \\(tail\\) ---\\nharness-out-${i}\\n\\n--- server 0 stderr \\(tail\\) ---\\nharness-marker-${i}\\n$`))
    }
  })
  test("stopServer leaves no live child behind", async () => {
    const live = spawnServer([NODE, "-e", "setInterval(() => {}, 1000)"], env)
    await stopServer(live)
    expect(live.exitCode === null && live.signalCode === null).toBe(false)
  })
})

describe("f7 detections: sign-in bursts, privilege widening and sink lag", () => {
  const tag = randomBytes(4).toString("hex")
  // Every pass runs as the runtime role: the least privilege the worker has in production.
  const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
  type Summary = { failedSigninBursts: number; platformRoleGrants: number; ceilingsWidened: number; sinkLag: number }
  const runDetections = async (extra: Record<string, unknown> = {}): Promise<Summary> => {
    const { runDetectionsOnce } = await import("../server/" + "detections.ts") as any
    return await runDetectionsOnce(app, { sinks: [] as string[], secret: env.BETTER_AUTH_SECRET, ...extra })
  }
  const write = async (actor: string, what: string, input: Record<string, unknown>) => {
    const { writeAudit } = await import("../server/" + "audit-write.ts")
    const c = await db.connect()
    try {
      await c.query("begin")
      await c.query("select set_config('noov.actor','test:f7-detections',true)")
      await writeAudit(c, actor, what as any, input as any)
      await c.query("commit")
    } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
  }
  const flush = async () => { for (;;) if (!(await q<{ assigned: number }>(`select * from noov_outbox_assign_seq(1000)`))[0]?.assigned) break }
  const head = async () => Number((await q<{ seq: string }>(`select next_seq::text seq from outbox_counter`))[0]!.seq)
  const unsequenced = (subject: string, age: string, data = "{}") => qa(
    `insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
     values($1,null,clock_timestamp()-$3::interval,'audit','test.f7',1,$2,1,'{}',$4::jsonb)`, [randomUUID(), subject, age, data])
  const cursor = async (sink: string, seq: number) => {
    const lease = randomUUID()
    expect((await q(`select noov_outbox_advance_cursor($1,'1',0::bigint,$2::uuid,$3::bigint,$2::uuid,60,null,null) ok`, [sink, lease, seq]))[0].ok).toBe(true)
  }
  /** One alert is one evidence row by the worker and one audit-class outbox row; both are read back by detection and key. */
  const alerts = async (detection: string, key?: string) => ({
    evidence: await q<{ actor: string; detail: any }>(`select actor,detail from acl_audit where what='security.alert' and detail->>'detection'=$1
      ${key ? "and detail->>'detectionKey'=$2" : ""} order by id`, key ? [detection, key] : [detection]),
    outbox: await q<{ subject: string; data: any; class: string; type: string }>(`select subject,data,class,type from event_outbox where type='security.alert'
      and data->>'detection'=$1 ${key ? "and data->>'detection_key'=$2" : ""} order by at,event_id`, key ? [detection, key] : [detection]),
  })
  afterAll(async () => { await app.end() })

  test("six wrong passwords in five minutes raise one burst alert for that account and five do not; the alert carries neither the address nor the IP", async () => {
    const email = `f7-burst-${tag}@nusantara.test`, quiet = `f7-quiet-${tag}@nusantara.test`
    const userId = await cli("user", email, "Raisal Burst"), quietId = await cli("user", quiet, "Devi Quiet")
    for (const [address, attempts] of [[email, 6], [quiet, 5]] as const) for (let i = 0; i < attempts; i++)
      expect((await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` },
        body: JSON.stringify({ email: address, password: `wrong-${i}` }) })).status).toBe(401)
    // The evidence row holds the user id; the submitted address lives only in the erasable sidecar.
    const failures = await q<{ detail: any; pii: any }>(`select a.detail, p.pii from acl_audit a left join acl_audit_pii p on p.audit_id=a.id and p.slot='detail'
      where a.what='auth.login.failed' and a.detail->>'userId'=$1`, [userId])
    expect(failures).toHaveLength(6)
    expect(failures.every((row) => JSON.stringify(row.detail) === JSON.stringify({ userId }) && row.pii?.email === email)).toBe(true)
    await runDetections()
    await runDetections() // the same burst inside the dedup window is not a second alert
    const mine = (await alerts("failed_signin_burst")).outbox.filter((row) => row.data.user_id === userId)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ class: "audit", type: "security.alert" })
    expect(mine[0]!.subject).toMatch(/^detection:failed_signin_burst:[A-Za-z0-9_-]{32}$/)
    expect(mine[0]!.data.rows).toBe(6)
    expect(JSON.stringify(mine[0])).not.toMatch(/@|wrong-/)
    expect((await alerts("failed_signin_burst")).outbox.filter((row) => row.data.user_id === quietId)).toEqual([])
    expect((await alerts("failed_signin_burst")).evidence.filter((row) => row.detail.userId === userId)).toMatchObject([{ actor: "system:detections" }])
  }, 60_000)

  test("case variants of one submitted address count as one identity, not many: 6+6 spellings raise one burst of 12", async () => {
    const email = `f7-case-${tag}@nusantara.test`, shouting = email.toUpperCase()
    const userId = await cli("user", email, "Sari Case")
    for (const [address, attempts] of [[shouting, 6], [email, 6]] as const) for (let i = 0; i < attempts; i++)
      expect((await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` },
        body: JSON.stringify({ email: address, password: `wrong-${i}` }) })).status).toBe(401)
    await runDetections()
    const mine = (await alerts("failed_signin_burst")).outbox.filter((row) => row.data.user_id === userId)
    expect(mine).toHaveLength(1)
    expect(mine[0]!.data.rows).toBe(12)
  }, 60_000)

  test("a refused sign-in for a suspended account is recorded too, and still answers the same 401", async () => {
    const email = `f7-banned-${tag}@nusantara.test`
    const userId = await cli("user", email, "Budi Banned")
    // The before hook throws for an inactive account, and a thrown before hook never reaches the after hook: it records itself.
    await qa(`update "user" set banned=true where id=$1`, [userId])
    try {
      const r = await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email, password: PW }) })
      expect([r.status, (await r.json()).code]).toEqual([401, "INVALID_EMAIL_OR_PASSWORD"])
      expect(await q(`select actor,detail from acl_audit where what='auth.login.failed' and detail->>'userId'=$1`, [userId])).toEqual([{ actor: `user:${userId}`, detail: { userId } }])
    } finally { await qa(`update "user" set banned=false where id=$1`, [userId]) }
  }, 30_000)

  test("bursts are counted per account and per client IP: six per identity alert, three plus three do not, and an unknown address gets its own keyed identity", async () => {
    const mine = `f7-ip-${tag}@nusantara.test`, other = `f7-ip-other-${tag}@nusantara.test`, nobody = `f7-nobody-${tag}@bangchak.test`
    const userId = await cli("user", mine, "Budi Net"), otherId = await cli("user", other, "Sari Net")
    for (const ip of ["203.0.113.11", "203.0.113.12"]) {
      for (let i = 0; i < 6; i++) await write(`user:${userId}`, "auth.login.failed", { userId, email: mine, ip })
      for (let i = 0; i < 3; i++) await write(`user:${otherId}`, "auth.login.failed", { userId: otherId, email: other, ip })
    }
    for (let i = 0; i < 6; i++) await write("unknown", "auth.login.failed", { email: nobody, ip: "203.0.113.13" })
    const seen = new Set((await alerts("failed_signin_burst")).outbox.map((row) => row.subject))
    await runDetections()
    const fresh = (await alerts("failed_signin_burst")).outbox.filter((row) => !seen.has(row.subject))
    const perIdentity = fresh.filter((row) => row.data.user_id === userId)
    expect(fresh).toHaveLength(3)
    expect(perIdentity).toHaveLength(2)
    expect(new Set(perIdentity.map((row) => row.data.detection_key)).size).toBe(2) // the same account from two addresses is two subjects
    expect(fresh.filter((row) => row.data.user_id === otherId)).toEqual([])
    const unknown = fresh.filter((row) => !row.data.user_id)
    expect(unknown).toHaveLength(1)
    expect(unknown[0]!.data.detection_key).toMatch(/^[A-Za-z0-9_-]{32}$/)
    for (const row of fresh) expect(JSON.stringify(row)).not.toMatch(/@|203\.0\.113\./) // a keyed subject, never the address or the IP
  }, 60_000)

  test("a platform role grant and a widened ceiling each raise one deduplicated alert; a removal, a tenant role, a narrowing and a first ceiling raise none", async () => {
    const platform = await ORG("noovoleum")
    const userId = await cli("user", `f7-role-${tag}@noovoleum.test`, "Devi Detection")
    const ownerEmail = `f7-owner-${tag}@nusantara.test`, wideOwnerEmail = `f7-wide-owner-${tag}@bangchak.test`
    await cli("user", ownerEmail, "Raisal Detection")
    await cli("user", wideOwnerEmail, "Budi Detection")
    const orgId = await cli("org", `f7det${tag}`, "Nusantara Detection", ownerEmail)
    const wide = await cli("org", `f7wide${tag}`, "Bangchak Detection", wideOwnerEmail)
    const grants = async () => (await alerts("platform_role_granted", userId)).outbox
    const ceilings = async (org: string) => (await alerts("ceiling_widened", org)).outbox
    // Saturation regression (the 2026-12-15..17 hosted rest shard, four red runs, green locally): the detections
    // scan kept the OLDEST 200 in-window events, so whenever a shard's whole ceiling history fit inside one dedup
    // window the scan silently dropped the newest - the events under test - and the widening alert went dark.
    // Plant past the cap first: the per-org scan must still see this test's own events.
    await q(`insert into event_outbox(class,type,schema,subject,subject_version,org_path,data)
      select 'audit','org.ceiling.updated',1,'f7-sat-' || g,1,'{}','{}' from generate_series(1,220) g`)
    await write("system:cli", "ceiling", { orgId, permissions: { "nexus:box": ["read"] } })
    await write("system:cli", "staff.roles", { orgId: platform, userId, previousRoles: ["platform_admin", "platform_support"], roles: ["platform_admin"] })
    await write("system:cli", "staff.roles", { orgId, userId, previousRoles: [], roles: ["admin"] })
    await runDetections()
    expect(await grants()).toEqual([])
    expect(await ceilings(orgId)).toEqual([])
    await write("system:cli", "staff.roles", { orgId: platform, userId, previousRoles: ["platform_admin"], roles: ["platform_admin", "platform_owner"] })
    await write("system:cli", "ceiling", { orgId, permissions: { "nexus:box": ["read", "command"] } })
    await runDetections()
    await runDetections()
    expect(await grants()).toHaveLength(1)
    expect(await ceilings(orgId)).toHaveLength(1)
    await write("system:cli", "ceiling", { orgId, permissions: { "nexus:box": ["read"] } })
    await runDetections()
    expect(await ceilings(orgId)).toHaveLength(1)
    await write("system:cli", "ceiling", { orgId: wide, permissions: { "warden:run": ["read"] } })
    await runDetections()
    expect(await ceilings(wide)).toEqual([]) // the first known ceiling is the baseline, not a widening
    await write("system:cli", "ceiling", { orgId: wide, permissions: { "*": ["*"] } })
    await runDetections()
    expect((await ceilings(wide)).map((row) => row.data.added)).toEqual([["*:*"]])
    const grant = await alerts("platform_role_granted", userId)
    expect(grant.evidence).toHaveLength(1)
    expect(grant.evidence[0]).toMatchObject({ actor: "system:detections", detail: { detection: "platform_role_granted", detectionKey: userId, userId, orgId: platform, added: ["platform_owner"] } })
    expect(grant.outbox).toHaveLength(1)
    expect(grant.outbox[0]).toMatchObject({ class: "audit", type: "security.alert", subject: `detection:platform_role_granted:${userId}`,
      data: { detection: "platform_role_granted", detection_key: userId, user_id: userId, org_id: platform, added: ["platform_owner"] } })
    expect((await ceilings(orgId))[0]!.data).toMatchObject({ org_id: orgId, added: ["nexus:box:command"] })
  }, 60_000)

  test("a stopped sink raises one lag alert naming its oldest unacknowledged row and the sequencer head; a current sink and a sink that is merely one fresh row behind raise none", async () => {
    const stopped = `f7stopped${tag}`
    await unsequenced(`test:f7-stopped-${tag}`, "20 minutes")
    await flush()
    const oldest = Number((await q<{ seq: string }>(`select seq::text from event_outbox where subject=$1`, [`test:f7-stopped-${tag}`]))[0]!.seq)
    await unsequenced(`test:f7-fresh-${tag}`, "0 seconds")
    await flush()
    const last = await head()
    expect(last).toBeGreaterThan(oldest) // the backdated row is sequenced first; the fresh one and the earlier tests' rows follow
    await cursor(stopped, oldest - 1) // acknowledged everything before the 20-minute-old row, then fell silent
    await cursor(`f7behind${tag}`, oldest) // one row behind, and that row is seconds old
    await cursor(`f7current${tag}`, last)
    expect(await runDetections({ sinks: [`f7behind${tag}`, `f7current${tag}`] })).toMatchObject({ sinkLag: 0 })
    expect(await runDetections({ sinks: [stopped, `f7behind${tag}`, `f7current${tag}`] })).toMatchObject({ sinkLag: 1 })
    expect(await runDetections({ sinks: [stopped] })).toMatchObject({ sinkLag: 0 }) // inside the dedup window it is the same alert
    // A replica that deliberately does not run the sink loop does not watch it either.
    process.env.OUTBOX_WORKER = "off"
    try { expect(await runDetections({ sinks: [stopped, `f7behind${tag}`] })).toMatchObject({ sinkLag: 0 }) }
    finally { delete process.env.OUTBOX_WORKER }
    const lag = await alerts("sink_lag", stopped)
    expect(lag.evidence).toHaveLength(1)
    expect(lag.evidence[0]!.actor).toBe("system:detections")
    expect(lag.evidence[0]!.detail).toMatchObject({ detection: "sink_lag", detectionKey: stopped, sink: stopped, epoch: "1", firstSeq: oldest, lastSeq: last })
    expect(lag.evidence[0]!.detail.lagSeconds).toBeGreaterThanOrEqual(20 * 60)
    expect(lag.outbox).toHaveLength(1)
    expect(lag.outbox[0]).toMatchObject({ class: "audit", type: "security.alert", subject: `detection:sink_lag:${stopped}`, data: { sink: stopped, epoch: "1", first_seq: oldest, last_seq: last } })
  }, 60_000)

  test("the watchdog also alerts once a sink's unacknowledged range reaches half the hot-spool byte budget, whatever its lag", async () => {
    const sink = `f7bytes${tag}`
    await flush()
    await cursor(sink, await head())
    // One fresh 200 KB row (hex does not compress): most of a 200 KB budget, nothing against the real 2 GiB one.
    await unsequenced(`test:f7-large-${tag}`, "0 seconds", JSON.stringify({ k: Array.from({ length: 6300 }, () => randomBytes(16).toString("hex")).join("") }))
    await flush()
    expect(await runDetections({ sinks: [sink] })).toMatchObject({ sinkLag: 0 })
    expect(await runDetections({ sinks: [sink], retentionBytes: 200_000 })).toMatchObject({ sinkLag: 1 })
    const bytes = await alerts("sink_lag", sink)
    expect(bytes.evidence).toHaveLength(1)
    expect(bytes.evidence[0]!.detail.lagSeconds).toBeLessThan(60)
    expect(bytes.outbox[0]!.data.first_seq).toBe(bytes.outbox[0]!.data.last_seq)
  }, 60_000)

  test("the worker is on unless OUTBOX_DETECTIONS=off, makes its first pass by itself, stops cleanly, refuses any other value, and boot starts it", async () => {
    const { startDetectionWorker } = await import("../server/" + "detections.ts") as any
    expect(await Bun.file("server/main.ts").text()).toMatch(/^\s*startDetectionWorker\(\)$/m)
    const sink = `f7worker${tag}`
    await unsequenced(`test:f7-worker-${tag}`, "20 minutes")
    await flush()
    await cursor(sink, Number((await q<{ seq: string }>(`select seq::text from event_outbox where subject=$1`, [`test:f7-worker-${tag}`]))[0]!.seq) - 1)
    const saved = { mode: process.env.OUTBOX_DETECTIONS, sinks: process.env.AUDIT_SINKS, secret: process.env.BETTER_AUTH_SECRET }
    const restore = () => {
      if (saved.mode === undefined) delete process.env.OUTBOX_DETECTIONS; else process.env.OUTBOX_DETECTIONS = saved.mode
      if (saved.sinks === undefined) delete process.env.AUDIT_SINKS; else process.env.AUDIT_SINKS = saved.sinks
      if (saved.secret === undefined) delete process.env.BETTER_AUTH_SECRET; else process.env.BETTER_AUTH_SECRET = saved.secret
    }
    let stop: (() => Promise<void>) | undefined
    try {
      // The server process always carries the secret; a pass without it refuses rather than keying subjects with a default.
      delete process.env.BETTER_AUTH_SECRET
      await expect((await import("../server/" + "detections.ts") as any).runDetectionsOnce(app, { sinks: [] })).rejects.toThrow("BETTER_AUTH_SECRET is required")
      process.env.BETTER_AUTH_SECRET = env.BETTER_AUTH_SECRET
      process.env.OUTBOX_DETECTIONS = "off"
      delete process.env.AUDIT_SINKS
      stop = startDetectionWorker(app)
      await Bun.sleep(1500)
      expect((await alerts("sink_lag", sink)).outbox).toEqual([])
      await stop!()
      process.env.OUTBOX_DETECTIONS = "sometimes"
      expect(() => startDetectionWorker(app)).toThrow("OUTBOX_DETECTIONS must be 'on' or 'off'")
      delete process.env.OUTBOX_DETECTIONS // unset is the shipped default: on, watching AUDIT_SINKS
      process.env.AUDIT_SINKS = sink
      stop = startDetectionWorker(app)
      for (let i = 0; i < 100 && !(await alerts("sink_lag", sink)).outbox.length; i++) await Bun.sleep(100)
      expect((await alerts("sink_lag", sink)).outbox).toHaveLength(1)
    } finally {
      restore()
      await stop?.()
    }
  }, 30_000)
})

describe("f7 audit page: exact filters stay scope-frozen, masked and exportable", () => {
  const tag = randomBytes(4).toString("hex")
  const host = () => new URL(ORIGIN).host
  const ownerEmail = `f7-tree-owner-${tag}@nusantara.test`, childEmail = `f7-child-owner-${tag}@nusantara.test`, readerEmail = `f7-reader-${tag}@noovoleum.test`
  let parent = "", child = "", ownerId = "", readerId = "", secret = ""
  let ownerJar: Jar, childJar: Jar, readerJar: Jar
  let savedCeiling: { resource: string; action: string }[] = []
  const app = new pg.Pool({ connectionString: appUrl(), max: 1 })
  const list = async (jar: Jar, path: string, params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString()
    return req(host(), `${path}${qs ? `?${qs}` : ""}`, { jar, headers: { accept: "application/json" } })
  }
  const page = async (r: Response) => {
    expect(r.status).toBe(200)
    return await r.json() as { items: any[]; next: string | null }
  }
  const exportCsv = (jar: Jar, path: string, code: string) =>
    req(host(), path, { method: "POST", jar, headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify({ method: "totp", code }) })
  const enrolTotp = async (jar: Jar) => {
    const headers = { ...json(0), origin: `http://${host()}` }
    const factor = await req(host(), "/api/auth/two-factor/enable", { method: "POST", jar, headers, body: JSON.stringify({ password: PW }) })
    expect(factor.status).toBe(200)
    const enrollment = await factor.json() as { totpURI: string; backupCodes: string[] }
    const factorSecret = new URL(enrollment.totpURI).searchParams.get("secret")!
    const binding = createHash("sha256").update(JSON.stringify(enrollment.backupCodes)).digest("hex")
    expect((await req(host(), "/api/auth/two-factor/verify-totp", { method: "POST", jar, headers: { ...headers, "x-auth-enrollment": binding }, body: JSON.stringify({ code: totp(factorSecret) }) })).status).toBe(200)
    return factorSecret
  }
  const receipt = async (where: string, values: unknown[]) => (await q<{ actor: string; detail: any }>(
    `select actor,detail from acl_audit where what='audit.exported' and ${where} order by acl_audit.id desc limit 1`, values))[0]

  beforeAll(async () => {
    const pin = await ORG("noovoleum")
    savedCeiling = await q(`select resource,action from acl_org_ceiling where org_id=$1`, [pin])
    ownerId = await cli("user", ownerEmail, "Raisal Audit")
    await cli("user", childEmail, "Devi Audit")
    readerId = await cli("user", readerEmail, "Sari Audit")
    await cli("member", "noovoleum", readerEmail, "platform_security")
    parent = await cli("org", `f7tree${tag}`, "Nusantara Audit", ownerEmail)
    child = await cli("org", `f7child${tag}`, "Nusantara Audit Depot", childEmail, "--parent", `f7tree${tag}`)
    // platform_security holds auth:audit:read and :export; without auth:audit.pii its reads stay masked.
    await cli("ceiling", "noovoleum", JSON.stringify({ "auth:audit": ["read", "export"] }))
    ownerJar = await signIn(host(), ownerEmail)
    childJar = await signIn(host(), childEmail)
    readerJar = await signIn(host(), readerEmail)
    secret = await enrolTotp(readerJar)
  }, 120_000)
  afterAll(async () => {
    await app.end()
    await cli("ceiling", "noovoleum", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(savedCeiling, (r) => r.resource)).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]))))
  })

  test("an org admin sees exactly their write-time subtree by type and subject, never user-level rows or detection alerts; platform audit readers see all of it with addresses masked", async () => {
    const { writeAudit } = await import("../server/" + "audit-write.ts")
    const write = async (what: string, input: Record<string, unknown>) => {
      const c = await db.connect()
      try {
        await c.query("begin"); await c.query("select set_config('noov.actor','test:f7-audit-page',true)")
        await writeAudit(c, "system:cli", what as any, input as any)
        await c.query("commit")
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    }
    await write("ceiling", { orgId: parent, permissions: { "nexus:box": ["read"] } })
    await write("ceiling", { orgId: child, permissions: { "nexus:box": ["read"] } })
    await write("ceiling", { orgId: parent, permissions: { "nexus:box": ["read", "command"] } }) // a widening: the worker alerts about it
    const { runDetectionsOnce } = await import("../server/" + "detections.ts") as any
    await runDetectionsOnce(app, { sinks: [], secret: env.BETTER_AUTH_SECRET })
    expect(await q(`select 1 from event_outbox where type='security.alert' and subject=$1`, [`detection:ceiling_widened:${parent}`])).toHaveLength(1)
    const appSubject = `f7parity${tag}`
    await write("register", { app: appSubject, removed: [], restored: [] })
    // One real failed sign-in: user-level evidence with the address in the sidecar.
    expect((await req(A_HOST, "/api/auth/sign-in/email", { method: "POST", headers: { ...json(0), origin: `http://${A_HOST}` }, body: JSON.stringify({ email: ownerEmail, password: "wrong-once" }) })).status).toBe(401)

    const subtree = await page(await list(ownerJar, `/v1/orgs/${parent}/audit`, { type: "org.ceiling.updated", class: "audit", subject: `org:${child}` }))
    expect(subtree.items.length).toBeGreaterThan(0)
    expect(subtree.items.every((row) => row.what === "ceiling" && row.type === "org.ceiling.updated" && row.class === "audit" && row.subject === `org:${child}` && row.detail.orgId === child)).toBe(true)
    const own = await page(await list(ownerJar, `/v1/orgs/${parent}/audit`, { type: "org.ceiling.updated", subject: `org:${parent}` }))
    expect(own.items.length).toBeGreaterThanOrEqual(2)
    expect((await page(await list(childJar, `/v1/orgs/${child}/audit`, { subject: `org:${parent}` }))).items).toEqual([]) // a child admin cannot reach up the tree
    expect((await page(await list(childJar, `/v1/orgs/${child}/audit`, { limit: "200" }))).items.every((row) => row.subject !== `org:${parent}`)).toBe(true)
    expect((await list(childJar, `/v1/orgs/${parent}/audit`)).status).toBe(403)
    // User-level rows and detection output are platform-only, filter or no filter (APPROVALS §6).
    expect((await page(await list(ownerJar, `/v1/orgs/${parent}/audit`, { type: "auth.login.failed", subject: `user:${ownerId}` }))).items).toEqual([])
    expect((await page(await list(ownerJar, `/v1/orgs/${parent}/audit`, { type: "security.alert", subject: `detection:ceiling_widened:${parent}` }))).items).toEqual([])
    const everything = await page(await list(ownerJar, `/v1/orgs/${parent}/audit`, { limit: "200" }))
    expect(everything.items.some((row) => row.what === "ceiling")).toBe(true)
    expect(everything.items.some((row) => row.what === "security.alert" || row.what === "auth.login.failed")).toBe(false)

    // Platform scope lists all three, and the list's type and subject equal the outbox row's for the same write.
    const alert = await page(await list(readerJar, "/v1/audit", { type: "security.alert", subject: `detection:ceiling_widened:${parent}` }))
    expect(alert.items.map((row) => row.what)).toEqual(["security.alert"])
    const registered = await page(await list(readerJar, "/v1/audit", { type: "app.registered", subject: `app:${appSubject}` }))
    expect(registered.items.map((row) => [row.type, row.subject])).toEqual([["app.registered", `app:${appSubject}`]])
    expect(await q(`select 1 from event_outbox where type='app.registered' and subject=$1`, [`app:${appSubject}`])).toHaveLength(1)
    const failed = await page(await list(readerJar, "/v1/audit", { type: "auth.login.failed", class: "audit", subject: `user:${ownerId}` }))
    expect(failed.items).toHaveLength(1)
    expect(failed.items[0]).toMatchObject({ what: "auth.login.failed", type: "auth.login.failed", class: "audit", subject: `user:${ownerId}`, actor: `user:${ownerId}`,
      detail: { userId: ownerId, email: "f***@nusantara.test" } })
    expect(JSON.stringify(failed.items[0])).not.toContain(ownerEmail)

    for (const params of [{ class: "nope" }, { type: "" }, { type: "x".repeat(129) }, { subject: "a".repeat(513) }, { subject: "org:a\u0000b" }]) {
      const refused = await list(readerJar, "/v1/audit", params)
      expect([refused.status, (await refused.json()).code]).toEqual([400, "invalid_filter"])
    }
  }, 90_000)

  test("CSV export applies the exact filters inside the caller's frozen scope and records which filters were frozen", async () => {
    const filters = { type: "org.ceiling.updated", class: "audit", subject: `org:${parent}` }
    const exported = await exportCsv(readerJar, `/v1/audit/export?${new URLSearchParams(filters)}`, totp(secret))
    expect(exported.status).toBe(200)
    expect(exported.headers.get("content-disposition")).toContain("attachment")
    const lines = (await exported.text()).trimEnd().split("\n")
    expect(lines[0]).toBe("id,at,actor,what,detail")
    const rows = (await q<{ n: number }>(`select count(*)::int n from acl_audit where what='ceiling' and detail->>'orgId'=$1`, [parent]))[0]!.n
    expect(rows).toBeGreaterThanOrEqual(2)
    expect(lines).toHaveLength(rows + 1)
    expect(lines.slice(1).every((line) => line.includes('"ceiling"'))).toBe(true)
    expect(await receipt("actor=$1", [`user:${readerId}`])).toMatchObject({ actor: `user:${readerId}`, detail: { scope: "system", typeSet: true, classSet: true, subjectSet: true, actionSet: false, actorSet: false, qSet: false, rows } })

    // Under an org's scope the same subject filter cannot reach another org: frozen to the child, so zero rows, still audited.
    const scoped = await exportCsv(readerJar, `/v1/orgs/${child}/audit/export?${new URLSearchParams({ type: filters.type, subject: filters.subject })}`, totp(secret, Math.floor(Date.now() / 30_000) + 1))
    expect(scoped.status).toBe(200)
    expect(await scoped.text()).toBe("id,at,actor,what,detail\n")
    expect(await receipt("detail->>'orgId'=$1", [child])).toMatchObject({ actor: `user:${readerId}`, detail: { scope: "org", orgId: child, typeSet: true, classSet: false, subjectSet: true, rows: 0 } })
  }, 60_000)
})

describe("deleted sign-in: every refuted path answers with a mapped error, never the session trigger's 500", () => {
  // A dedicated instance with a mail catch and an upstream IdP: the shared proof server has no sender, and the
  // passkey/magic-link origin checks pin the canonical origin to this port.
  let port = 0, base = "", upstream = ""
  const mail: { to: string; text: string; html?: string }[] = []
  let ses: ReturnType<typeof Bun.serve> | undefined, srv: ReturnType<typeof Bun.spawn> | undefined, up: ReturnType<typeof Bun.serve> | undefined
  const B = () => `https://auth.localhost:${port}` // the spawned server's canonical origin
  const profile = { sub: "", email: "", name: "Deleted Callback", verified: true }
  const key = (encoded: string) => Buffer.from(encoded.replace(/=+$/, "").split("").map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("").match(/.{8}/g)!.map((bits) => parseInt(bits, 2)))
  const totp = (encoded: string, period = Math.floor(Date.now() / 30_000)) => {
    const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(period))
    const digest = createHmac("sha1", key(encoded)).update(counter).digest()
    return String((digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0")
  }
  const rq = (path: string, init: RequestInit & { jar?: Jar } = {}) => {
    const h = new Headers(init.headers)
    h.set("host", `auth.localhost:${port}`)
    if (!h.has("origin")) h.set("origin", B())
    if (init.jar) h.set("cookie", cookie(init.jar))
    return fetch(`${base}${path}`, { ...init, headers: h, redirect: "manual" }).then((r) => (init.jar ? keep(init.jar, r) : r))
  }
  const post = (path: string, jar: Jar, body: object, headers: Record<string, string> = {}) =>
    rq(path, { method: "POST", jar, headers: { ...json(0), ...headers }, body: JSON.stringify(body) })
  const navigate = async (path: string, jar: Jar) => rq(path, { jar, headers: { accept: "text/html", "sec-fetch-mode": "navigate" } })
  const startSocial = async (jar: Jar, body: object) => {
    const start = await post("/api/auth/sign-in/social", jar, body, { accept: "application/json" })
    expect(start.status).toBe(200)
    return new URL(((await start.json()) as { url: string }).url)
  }
  const deleteUser = (id: string) => qa(`update "user" set deleted_at=now() where id=$1`, [id])
  /** The plugin's own hashed sign-in-OTP storage (plain SHA-256, unlike the repo's confirm-code HMAC), so the refused code is a VALID code. */
  const mintOtp = async (email: string, otp: string) => qa(`insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
    values ($1, $2, $3, now() + interval '5 minutes', now(), now())`,
    [randomUUID(), `sign-in-otp-${email}`, `${createHash("sha256").update(otp).digest("base64url")}:0`])

  beforeAll(async () => {
    ses = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      if (r.method !== "POST" || new URL(r.url).pathname !== "/v2/email/outbound-emails") return new Response(null, { status: 404 })
      const b = await r.json() as { Destination: { ToAddresses: string[] }; Content: { Simple: { Body: { Text: { Data: string } } } } }
      mail.push({ to: b.Destination.ToAddresses[0]!, text: b.Content.Simple.Body.Text.Data })
      return Response.json({ MessageId: "fixture" })
    } })
    up = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => {
      const p = new URL(r.url).pathname
      if (p === "/.well-known/openid-configuration") return Response.json({ issuer: upstream, authorization_endpoint: `${upstream}/authorize`,
        token_endpoint: `${upstream}/token`, userinfo_endpoint: `${upstream}/userinfo` })
      if (p === "/token") return Response.json({ access_token: "del-upstream-at", token_type: "Bearer", expires_in: 300 })
      if (p === "/userinfo") return Response.json({ id: profile.sub, sub: profile.sub, email: profile.email, email_verified: profile.verified, name: profile.name })
      return new Response("not found", { status: 404 })
    } })
    upstream = `http://127.0.0.1:${up.port}`
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    srv = spawnServer([NODE, "--import", `${REG_DIR}/jwks-transport.mjs`, "dist/server/server/main.js"], { ...env, DATABASE_URL: appUrl(), RUN_MIGRATIONS: "0", PORT: String(port),
      BETTER_AUTH_URL: B(),
      AUTH_EMAIL_FROM: "noreply@auth.test", AWS_REGION: "ap-southeast-1", AWS_ENDPOINT_URL_SES_V2: `http://127.0.0.1:${ses.port}`,
      AWS_ENDPOINT_URL: `http://127.0.0.1:${ses.port}`, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "false",
      AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture", AWS_SESSION_TOKEN: "",
      AUTHENTIK_ISSUER: upstream, AUTHENTIK_CLIENT_ID: "del-authn", AUTHENTIK_CLIENT_SECRET: "del-authn-secret" })
    await waitHealthy(base, "deleted-sign-in server", srv)
    reqBase = base
  })
  afterAll(async () => { reqBase = BASE; await stopServer(srv); ses?.stop(true); up?.stop(true) })

  test("email-otp refuses a deleted user's fresh valid code with a mapped 400, never the trigger's 500", async () => {
    const email = `del-otp-${randomBytes(4).toString("hex")}@noov.test`
    const id = await cli("user", email, "Deleted OTP")
    const otp = "492713"
    await mintOtp(email, otp)
    const alive = await post("/api/auth/sign-in/email-otp", {}, { email, otp })
    expect([alive.status, (await alive.json()).user?.email]).toEqual([200, email]) // control: a valid code signs in while alive (and consumes itself)
    await deleteUser(id)
    // A fresh code minted AFTER the delete proves the refusal is not the spent-code INVALID_OTP (a spent code
    // would answer INVALID_OTP on any tree). The plugin answers a deleted subject's valid code with its own
    // mapped 400 VALIDATION_ERROR instead of the hook's raw 401; on the pre-fix base the same request died in
    // the session trigger's 500. The direct-SQL delete leaves the control's session row in place (only the
    // engine's delete path clears sessions); what this pins is that the refusal itself adds no row.
    const otp2 = "894520"
    await mintOtp(email, otp2)
    const sessionsBefore = (await q(`select id from session where "userId"=$1`, [id])).map((r: { id: string }) => r.id)
    const refused = await post("/api/auth/sign-in/email-otp", {}, { email, otp2 })
    expect([refused.status, (await refused.json()).code]).toEqual([400, "VALIDATION_ERROR"])
    expect((await q(`select id from session where "userId"=$1`, [id])).map((r: { id: string }) => r.id)).toEqual(sessionsBefore)
  })

  test("the two-factor sign-in branch refuses a deleted user with 401 before any session exists", async () => {
    const email = `del-mfa-${randomBytes(4).toString("hex")}@noov.test`
    const id = await cli("user", email, "Deleted MFA")
    const alive: Jar = {}
    expect((await post("/api/auth/sign-in/email", alive, { email, password: PW })).status).toBe(200)
    const enabled = await post("/api/auth/two-factor/enable", alive, { password: PW })
    expect(enabled.status).toBe(200)
    const enrolment = await enabled.json() as { totpURI: string; backupCodes: string[] }
    const secret = new URL(enrolment.totpURI).searchParams.get("secret")!
    const binding = createHash("sha256").update(JSON.stringify(enrolment.backupCodes)).digest("hex")
    expect((await post("/api/auth/two-factor/verify-totp", alive, { code: totp(secret) }, { "x-auth-enrollment": binding })).status).toBe(200)
    // A real challenge while alive (the password branch is guarded separately), deletion between challenge and verify.
    const pending: Jar = {}
    const challenge = await post("/api/auth/sign-in/email", pending, { email, password: PW })
    expect([challenge.status, (await challenge.json()).twoFactorRedirect]).toEqual([200, true]) // the pending two-factor cookie is in the jar
    await deleteUser(id)
    const refused = await post("/api/auth/two-factor/verify-totp", pending, { code: totp(secret) })
    expect([refused.status, (await refused.json()).code]).toEqual([401, "INACTIVE_SUBJECT"])
  })

  test("passkey authentication refuses a deleted user's valid assertion with the plugin's own failure shape", async () => {
    const email = `del-pk-${randomBytes(4).toString("hex")}@noov.test`
    const id = await cli("user", email, "Deleted Passkey")
    const credentialId = randomBytes(32).toString("base64url")
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string }
    const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
      Buffer.from(jwk.x, "base64url"), Buffer.from([0x22, 0x58, 0x20]), Buffer.from(jwk.y, "base64url")])
    await qa(`insert into passkey(id,"publicKey","userId","credentialID",counter,"deviceType","backedUp","createdAt") values($1,$2,$3,$4,0,'singleDevice',false,now())`,
      [randomUUID(), cose.toString("base64"), id, credentialId])
    const jar: Jar = {}
    const options = await (await rq("/api/auth/passkey/generate-authenticate-options", { jar, headers: { accept: "application/json" } })).json() as { challenge: string }
    expect(options.challenge).toMatch(/^[\w-]+$/)
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: B(), crossOrigin: false }))
    const authData = Buffer.concat([createHash("sha256").update("auth.localhost").digest(), Buffer.from([0x05, 0, 0, 0, 5])])
    const signature = signDer("sha256", Buffer.concat([authData, createHash("sha256").update(clientDataJSON).digest()]), { key: privateKey, dsaEncoding: "der" })
    await deleteUser(id)
    const refused = await post("/api/auth/passkey/verify-authentication", jar, { response: {
      id: credentialId, rawId: credentialId, type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
      response: { clientDataJSON: clientDataJSON.toString("base64url"), authenticatorData: authData.toString("base64url"), signature: signature.toString("base64url"), userHandle: null },
    } })
    // The choke-point refusal fires before the ceremony: the plugin's own 400 AUTHENTICATION_FAILED (its catch-all for
    // the raw trigger error on main) becomes the uniform 401 INACTIVE_SUBJECT.
    expect([refused.status, (await refused.json()).code]).toEqual([401, "INACTIVE_SUBJECT"])
  })

  test("an SSO callback for an already-linked deleted user is refused without creating a session", async () => {
    const email = `del-sso-${randomBytes(4).toString("hex")}@noov.test`
    const sub = `del-sso-${randomBytes(4).toString("hex")}`
    const id = await cli("user", email, "Deleted SSO")
    await qa(`update "user" set "emailVerified" = true where id = $1`, [id])
    await qa(`insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1, $2, 'authentik', $3, now(), now())`,
      [randomUUID(), sub, id])
    profile.sub = sub; profile.email = email; profile.verified = true
    await deleteUser(id)
    const jar: Jar = {}
    const authz = await startSocial(jar, { provider: "authentik", callbackURL: "/account/security" })
    expect(`${authz.origin}${authz.pathname}`).toBe(`${upstream}/authorize`)
    const cb = await navigate(`/api/auth/callback/authentik?code=del-upstream-code&state=${encodeURIComponent(authz.searchParams.get("state")!)}`, jar)
    // RED on main: the plugin reaches the session create and the trigger turns it into a 500. Mapped: the callback's
    // redirectOnError turns the choke-point's INACTIVE_SUBJECT APIError into a 302 to the error URL carrying the code,
    // and no session row exists.
    expect(cb.status).toBe(302)
    expect(cb.headers.get("location")).toContain("error=INACTIVE_SUBJECT")
    expect((await q(`select id from session where "userId"=$1`, [id])).length).toBe(0)
  })

  test("a link started by a user deleted before the callback is refused and writes nothing", async () => {
    const email = `del-link-${randomBytes(4).toString("hex")}@noov.test`
    const sub = `del-link-${randomBytes(4).toString("hex")}`
    const id = await cli("user", email, "Deleted Link")
    await qa(`update "user" set "emailVerified" = true where id = $1`, [id]) // otherwise the linking gate refuses before deletion is consulted
    profile.sub = sub; profile.email = email; profile.verified = true
    const jar: Jar = {}
    expect((await post("/api/auth/sign-in/email", jar, { email, password: PW })).status).toBe(200)
    const start = await post("/api/auth/link-social", jar, { provider: "authentik", callbackURL: "/account/security", errorCallbackURL: "/account/security" }, { accept: "application/json" })
    expect(start.status).toBe(200)
    const authz = new URL(((await start.json()) as { url: string }).url)
    await deleteUser(id)
    const cb = await navigate(`/api/auth/callback/authentik?code=del-link-code&state=${encodeURIComponent(authz.searchParams.get("state")!)}`, jar)
    // The auth bridge's inactive-session refusal (main.ts) stops the callback before linking: 403, no redirect, no writes.
    expect([cb.status, cb.headers.get("location")]).toEqual([403, null])
    expect(await q(`select 1 from account where "providerId"='authentik' and "accountId"=$1`, [sub])).toEqual([])
  })

  test("magic-link redemption already refuses a deleted user with INVALID_MAGIC_LINK (regression control)", async () => {
    const email = `del-ml-${randomBytes(4).toString("hex")}@noov.test`
    const id = await cli("user", email, "Deleted Magic")
    const browser: Jar = {}
    const n = mail.length
    expect((await post("/api/auth/sign-in/send-magic-link", browser, { email })).status).toBe(200)
    for (let i = 0; i < 40 && mail.length === n; i++) await Bun.sleep(50)
    const token = /magic=([\w-]{43})/.exec(mail[n]?.text ?? "")?.[1]
    expect(token).toMatch(/^[\w-]{43}$/)
    await deleteUser(id)
    const refused = await post("/api/auth/sign-in/magic-link", { ...browser }, { token })
    expect([refused.status, (await refused.json()).code]).toEqual([400, "INVALID_MAGIC_LINK"])
  })
})

describe("apps step-up: client create, secret rotation and revoke-old", () => {
  test("one step-up code gates creation, rotation and revoking the old secret", async () => {
    const host = new URL(ORIGIN).host
    const tag = randomBytes(4).toString("hex")
    const app = `screate${tag}`
    const replayApp = `sreplay${tag}`
    const aud = `https://${app}.noovoleum.test/api`
    const replayAud = `https://${replayApp}.noovoleum.test/api`
    const viewerEmail = `sari-su-${tag}@noovoleum.test`
    const pin = await ORG("noovoleum")
    const [ownerMember] = await q<{ id: string; role: string }>(
      `select m.id, m.role from member m where m."organizationId"=$1 and m."userId"=$2`,
      [pin, ids["owner@noov.test"]],
    )
    const savedCeiling = JSON.stringify(
      Object.fromEntries(
        Object.entries(
          Object.groupBy(
            await q<{ resource: string; action: string }>(`select resource, action from acl_org_ceiling where org_id=$1`, [pin]),
            (r) => r.resource,
          ),
        ).map(([resource, rows]) => [resource, rows!.map((r) => r.action)]),
      ),
    )
    const write = (jar: Jar, target: string, path: string, body: unknown) =>
      req(host, `/v1/engine/apps/${target}${path}`, {
        jar, method: "POST", headers: { ...json(0), origin: ORIGIN }, body: JSON.stringify(body),
      })

    let su: Awaited<ReturnType<typeof enrollStepUp>> | undefined
    try {
      await ensureUsableOwner(pin)
      await qa(`update member set role='platform_owner' where id=$1`, [ownerMember!.id])
      await cli("ceiling", "noovoleum", JSON.stringify({ "auth:app": ["read", "manage"] }))

      const viewerId = await cli("user", viewerEmail, "Sari Viewer")
      await cli("member", "noovoleum", viewerEmail, "member")
      await qa(
        `update member m set role='platform_auditor' from "user" u where u.id=m."userId" and u.email=$1 and m."organizationId"=$2`,
        [viewerEmail, pin],
      )

      const admin = await signIn(host, "owner@noov.test")
      const viewer = await signIn(host, viewerEmail)
      su = await enrollStepUp(host, admin, ids["owner@noov.test"]!)
      const attemptsFor = (uid: string) => q(`select value from verification where identifier=$1`, [`noov:step-up-attempt:${uid}`])
      const secret = async (target: string) => (await q<{ secret: string }>(
        `select c."clientSecret" secret from "oauthClient" c join acl_app a on a.client_id=c."clientId" where a.app=$1`, [target],
      ))[0]?.secret

      // Read-only actor: refused by the capability check, and never spends an attempt.
      for (const [target, path, body] of [
        [app, "", { audience: aud }],
        [app, "/rotate-secret", {}],
        [app, "/revoke-old", {}],
      ] as const) {
        const refused = await write(viewer, target, path, { ...body, method: "totp", code: "123456" })
        expect([refused.status, (await refused.json()).code]).toEqual([403, "forbidden"])
      }
      expect(await attemptsFor(viewerId)).toEqual([])

      // Missing code is refused before any write, on every route.
      const noCode = await write(admin, app, "", { audience: aud })
      expect([noCode.status, (await noCode.json()).code]).toEqual([403, "step_up_required"])
      expect(await q(`select 1 from acl_app where app=$1`, [app])).toEqual([])
      expect(await attemptsFor(ids["owner@noov.test"]!)).toEqual([])

      // A valid code creates the client once.
      const createProof = await su.next()
      const created = await write(admin, app, "", { audience: aud, redirects: [`https://${app}.noovoleum.test/cb`], ...createProof })
      const createdBody = await created.json() as { app: string; client_id: string; client_secret: string }
      expect([created.status, createdBody.app]).toEqual([201, app])
      expect(createdBody.client_secret).toMatch(/^[\w-]{43}$/)

      // The same code cannot create a second client.
      const replayed = await write(admin, replayApp, "", { audience: replayAud, ...createProof })
      expect([replayed.status, (await replayed.json()).code]).toEqual([409, "step_up_replayed"])
      expect(await q(`select 1 from acl_app where app=$1`, [replayApp])).toEqual([])

      const beforeRotate = await secret(app)
      const noCodeRotate = await write(admin, app, "/rotate-secret", {})
      expect([noCodeRotate.status, (await noCodeRotate.json()).code]).toEqual([403, "step_up_required"])
      expect(await secret(app)).toBe(beforeRotate)

      // Rotation hands back one new secret and leaves the old one valid until revoked.
      const rotateProof = await su.next()
      const rotated = await write(admin, app, "/rotate-secret", rotateProof)
      const rotatedBody = await rotated.json() as { client_secret: string }
      expect([rotated.status, rotatedBody.client_secret]).toEqual([200, expect.stringMatching(/^[\w-]{43}$/)])
      expect(rotatedBody.client_secret).not.toBe(createdBody.client_secret)
      expect((await secret(app))!.split(" ")[1]).toBe(beforeRotate)

      // One code per action: the rotation proof cannot revoke the old secret.
      const reusedForRevoke = await write(admin, app, "/revoke-old", rotateProof)
      expect([reusedForRevoke.status, (await reusedForRevoke.json()).code]).toEqual([409, "step_up_replayed"])

      const noCodeRevoke = await write(admin, app, "/revoke-old", {})
      expect([noCodeRevoke.status, (await noCodeRevoke.json()).code]).toEqual([403, "step_up_required"])

      const revokeProof = await su.next()
      const revoked = await write(admin, app, "/revoke-old", revokeProof)
      expect([revoked.status, await revoked.json()]).toEqual([200, { ok: true }])
      // Revoke drops the previous secret and keeps the rotated one: exactly one secret remains active.
      expect((await secret(app))!.includes(" ")).toBe(false)
      expect(await secret(app)).not.toBe(beforeRotate)

      // Extra path segments are not engine routes: refused without spending a code or touching the client,
      // and the session read for the refused shape must not be the step-up action's non-renewing contract.
      const extra = await write(admin, app, "/rotate-secret/extra", {})
      expect([extra.status, (await extra.json()).code]).toEqual([404, "not_found"])
      expect((await secret(app))!.includes(" ")).toBe(false)
    } finally {
      await su?.cleanup()
      if (ownerMember) await qa(`update member set role=$2 where id=$1`, [ownerMember.id, ownerMember.role]).catch(() => {})
      await cli("ceiling", "noovoleum", savedCeiling).catch(() => {})
    }
  }, 90_000)
})
