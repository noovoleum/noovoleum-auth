// A real Auth server for the end-to-end suite: disposable PostgreSQL, the built server under its restricted runtime
// role, a stub staff IdP and seeded people. Playwright starts it (playwright.config.ts) and stops it with SIGTERM.
//   bun run build && bun e2e/stack.ts        then open http://localhost:4998/sign-in
// Everything is random per run and lives only in this process; nothing here is a credential for anything else.
import { createHash, randomBytes } from "node:crypto"
import { connect } from "node:net"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
import { createOTP } from "@better-auth/utils/otp"
import { base32 } from "@better-auth/utils/base32"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import pg from "pg"
import { IDP, ORIGIN, PEOPLE, type Person } from "./people.ts"

// The seed sends this run's client credentials to ORIGIN, so it must be the server started below and nothing else.
for (const url of [ORIGIN, IDP]) // the last test refuses port 80, which a URL drops
  if (!/^http:\/\/localhost:[1-9]\d*$/.test(url) || new URL(url).origin !== url) throw new Error("E2E_ORIGIN and E2E_IDP must be http://localhost:<port>")
if (ORIGIN === IDP) throw new Error("E2E_ORIGIN and E2E_IDP must differ")
const { port: PORT } = new URL(ORIGIN)
const PG = `noov-e2e-pg-${randomBytes(6).toString("hex")}` // random, so removing it can only ever remove this run's own
const APP_ROLE = "noov_app", PASSWORD = randomBytes(18).toString("base64url"), DB_PASSWORD = randomBytes(18).toString("hex")
const NEXUS = "https://nexus.example"
const NODE = process.env.NODE_BIN ?? "node"

const run = async (cmd: string[], env: Record<string, string | undefined> = process.env) => {
  const p = Bun.spawn(cmd, { env, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  // The arguments can carry the disposable database password and the output a client secret: neither is repeated.
  if (code) throw new Error(`${cmd.slice(0, 3).join(" ")} exited ${code}\n${err}`)
  return out.trim().split("\n").at(-1)!
}

// ---- stub staff IdP --------------------------------------------------------------------------------------------------
// The generic OIDC provider reads discovery, exchanges the code and reads userinfo. The "login" is the login_hint the
// sign-in page passes; the code is that address with the request's nonce and client, for the signed ID token, and the
// access token is the address. `/totp` hands a test the person's next
// unused authenticator code, so replay protection holds across specs, retries and workers.
const factors = new Map<string, { secret: string; used: Set<number> }>()
let ready = false
async function nextCode(email: string) {
  const f = factors.get(email)
  if (!f) return new Response("no authenticator", { status: 404 })
  for (;;) {
    const now = Math.floor(Date.now() / 30_000)
    // Never the previous period: it can lapse between here and the server's check.
    const period = [now, now + 1].find((n) => !f.used.has(n))
    if (period !== undefined) { f.used.add(period); return new Response(await createOTP(f.secret).hotp(period)) }
    await Bun.sleep(500)
  }
}
const idKey = await generateKeyPair("ES256")
const jwks = { keys: [{ ...await exportJWK(idKey.publicKey), kid: "e2e", alg: "ES256", use: "sig" }] }
const idp = Bun.serve({ port: Number(new URL(IDP).port), hostname: "localhost", idleTimeout: 90, async fetch(r) {
  const u = new URL(r.url)
  if (u.pathname === "/ready") return new Response(null, { status: ready ? 200 : 503 })
  if (u.pathname === "/totp") return nextCode(u.searchParams.get("email") ?? "")
  if (u.pathname === "/.well-known/openid-configuration") return Response.json({ issuer: IDP, authorization_endpoint: `${IDP}/authorize`,
    token_endpoint: `${IDP}/token`, userinfo_endpoint: `${IDP}/userinfo`, jwks_uri: `${IDP}/jwks` })
  if (u.pathname === "/jwks") return Response.json(jwks)
  if (u.pathname === "/authorize") {
    const back = new URL(u.searchParams.get("redirect_uri")!)
    back.searchParams.set("state", u.searchParams.get("state")!)
    back.searchParams.set("code", btoa(JSON.stringify({ email: u.searchParams.get("login_hint") ?? "", nonce: u.searchParams.get("nonce") ?? undefined, aud: u.searchParams.get("client_id") })))
    return Response.redirect(back.href, 302)
  }
  if (u.pathname === "/token") {
    const { email, nonce, aud } = JSON.parse(atob(new URLSearchParams(await r.text()).get("code") ?? "")) as { email: string; nonce?: string; aud: string }
    const id_token = await new SignJWT({ email, email_verified: true, name: email, ...(nonce && { nonce }) }).setProtectedHeader({ alg: "ES256", kid: "e2e" })
      .setIssuer(IDP).setSubject(email).setAudience(aud).setIssuedAt().setExpirationTime("5m").sign(idKey.privateKey)
    return Response.json({ access_token: email, id_token, token_type: "Bearer", expires_in: 300 })
  }
  if (u.pathname === "/userinfo") {
    const email = r.headers.get("authorization")?.slice("Bearer ".length) ?? ""
    return Response.json({ id: email, sub: email, email, email_verified: true, name: email })
  }
  return new Response("not found", { status: 404 })
} })

const answers = (host: string) => new Promise<boolean>((done) => {
  const socket = connect({ host, port: Number(PORT) }, () => { socket.destroy(); done(true) })
  socket.on("error", () => done(false))
})
// Both addresses: a listener on one of them does not stop the server from taking the other.
const requireFreePort = async () => {
  for (const host of ["127.0.0.1", "::1"]) if (await answers(host)) throw new Error(`something already listens on port ${PORT} (${host})`)
}
let server: ReturnType<typeof Bun.spawn> | undefined
let launching: Promise<unknown> | undefined
let stopping: Promise<never> | undefined
const stop = (code: number) => stopping ??= (async () => {
  server?.kill()
  // A server that ignores the signal must not use up the time Playwright allows for the container's removal.
  if (server) await Promise.race([server.exited, Bun.sleep(5_000).then(() => server!.kill("SIGKILL"))])
  // A container still being created cannot be removed yet. One that failed to start may or may not be there.
  const started = await launching?.then(() => true, () => false)
  if (launching) await run(["docker", "rm", "-f", PG]).catch((e) => { if (started) console.error(`left behind: ${PG}\n${e}`) })
  idp.stop(true)
  process.exit(code)
})()
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop(0))

try {
  await requireFreePort() // before the slow part
  launching = run(["docker", "run", "-d", "--rm", "--name", PG, "-e", `POSTGRES_PASSWORD=${DB_PASSWORD}`, "--tmpfs", "/var/lib/postgresql:rw,size=512m",
    "-p", "127.0.0.1::5432", process.env.PROOFS_PG_IMAGE ?? "postgres:18", "-c", "fsync=off"])
  await launching
  const pgPort = (await run(["docker", "port", PG, "5432/tcp"])).split(":").at(-1)
  for (let n = 0; ; n++) {
    try { await run(["docker", "exec", PG, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]); break } catch (e) { if (n > 120) throw e; await Bun.sleep(250) }
  }
  const dsn = (role: string, password: string) => `postgres://${role}:${password}@127.0.0.1:${pgPort}/postgres`
  const env = { ...process.env, DATABASE_URL: dsn("postgres", DB_PASSWORD), APP_DB_ROLE: APP_ROLE, ALLOW_DB_OWNER: "0", PORT, PASSWORD,
    BETTER_AUTH_URL: ORIGIN, ISSUER: `${ORIGIN}/api/auth`, BETTER_AUTH_SECRET: randomBytes(32).toString("base64"), RESOURCES: `${NEXUS},https://dispatch.example`,
    AUTHENTIK_ISSUER: IDP, AUTHENTIK_CLIENT_ID: "e2e", AUTHENTIK_CLIENT_SECRET: randomBytes(16).toString("hex"), ZITADEL_ISSUER: "", SSO_EMAIL_DOMAINS: "",
    ALLOWED_HOSTS: "", COOKIE_DOMAIN: "", AUTH_EMAIL_FROM: "", BOOTSTRAP_EMAIL: "", SETUP_PORT: "0", REGISTRY_REFRESH: "off", OUTBOX_WORKER: "off", AUDIT_SINKS: "",
    ADMIN_EMAIL: PEOPLE.raisal.email, WEB_ROOT: pathToFileURL(resolve(process.env.WEB_ROOT ?? "dist/web")).href }
  const cli = (...args: string[]) => run([NODE, "dist/server/server/cli.js", ...args], env)

  const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1 })
  await db.query(`create role ${APP_ROLE} login password '${DB_PASSWORD}'`)
  await cli("migrate") // also pins the Noovoleum platform organization and its ceiling

  // People, their organizations and roles through the operator CLI, exactly as an operator would.
  for (const p of Object.values<Person>(PEOPLE)) {
    const id = await cli("user", p.email, p.name, ...(p === PEOPLE.raisal ? ["admin"] : []))
    // The staff IdP link that Account security writes (implicit linking is off); it also verifies the address.
    await db.query("begin")
    await db.query("select set_config('noov.actor', 'test:e2e', true)")
    await db.query(`insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values (gen_random_uuid()::text, $1, 'authentik', $2, now(), now())`, [p.email, id])
    await db.query("commit")
  }
  await cli("org", "nusantara", "Nusantara Energi", PEOPLE.devi.email)
  await cli("org", "bangchak", "Bangchak Retail", PEOPLE.devi.email)
  await cli("ceiling", "nusantara", JSON.stringify({ "nexus:box": ["read", "command"] }))
  const app = JSON.parse(await cli("app", "create", "nexus", "--audience", NEXUS, "--redirect", `${NEXUS}/callback`)) as { client_id: string; client_secret: string }
  for (const p of Object.values<Person>(PEOPLE)) if (p.platform) await cli("member", "noovoleum", p.email, p.platform)
  await cli("member", "nusantara", PEOPLE.sari.email, "member")
  await cli("member", "nusantara", PEOPLE.budi.email, "member")

  await requireFreePort() // again: the seeding above takes seconds
  if (stopping) await stopping // a server started now would outlive this process
  server = Bun.spawn([NODE, "dist/server/server/main.js"], { env: { ...env, DATABASE_URL: dsn(APP_ROLE, DB_PASSWORD), RUN_MIGRATIONS: "0" }, stdout: "inherit", stderr: "inherit" })
  void server.exited.then((code) => { if (!stopping) { console.error(`auth server exited ${code}`); void stop(1) } })
  for (let n = 0; !await fetch(`${ORIGIN}/healthz`).then((r) => r.ok, () => false); n++) {
    if (n > 120) throw new Error("auth server did not become healthy")
    await Bun.sleep(250)
  }

  // The rest goes over the public HTTP surface.
  const call = async (path: string, init: { cookie?: string; body?: unknown; form?: Record<string, string>; method?: string; headers?: Record<string, string> }) => {
    const r = await fetch(`${ORIGIN}${path}`, { method: init.method ?? "POST", redirect: "manual",
      headers: { origin: ORIGIN, ...(init.cookie && { cookie: init.cookie }), ...(!init.form && { "content-type": "application/json" }), ...init.headers },
      body: init.form ? new URLSearchParams(init.form) : JSON.stringify(init.body) })
    if (!r.ok) throw new Error(`seed: ${path} answered ${r.status}`)
    return r
  }
  const session = async (p: Person) => (await call("/api/auth/sign-in/email", { body: { email: p.email, password: PASSWORD } }))
    .headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")

  // Nexus registers its permissions with its own machine token, then Nusantara defines a role from them.
  const token = await (await call("/api/auth/oauth2/token", { headers: { authorization: `Basic ${btoa(`${app.client_id}:${app.client_secret}`)}` },
    form: { grant_type: "client_credentials", scope: "apps:register", resource: `${ORIGIN}/v1/apps` } })).json() as { access_token: string }
  await call("/v1/apps/nexus", { method: "PUT", headers: { authorization: `Bearer ${token.access_token}`, "if-none-match": "*" },
    body: { manifest_version: 0, display_name: "Nexus", permissions: { box: { actions: ["read", "command"] } } } })
  const devi = await session(PEOPLE.devi)
  const rows = (await db.query<{ org: string; member: string }>(`select o.id org, m.id member from organization o join member m on m."organizationId" = o.id
    join "user" u on u.id = m."userId" where o.slug = 'nusantara' and u.email = $1`, [PEOPLE.budi.email])).rows[0]!
  await call("/api/auth/organization/create-role", { cookie: devi, body: { organizationId: rows.org, role: "dispatcher", permission: { "nexus:box": ["read"] } } })
  await call("/api/auth/organization/update-member-role", { cookie: devi, body: { organizationId: rows.org, memberId: rows.member, role: "dispatcher" } })

  // Critical actions need a second factor: each platform owner enrols an authenticator.
  for (const p of Object.values<Person>(PEOPLE)) if (p.platform === "platform_owner") {
    const cookie = await session(p)
    const enrolment = await (await call("/api/auth/two-factor/enable", { cookie, body: { password: PASSWORD } })).json() as { totpURI: string; backupCodes: string[] }
    const secret = new TextDecoder().decode(base32.decode(new URL(enrolment.totpURI).searchParams.get("secret")!))
    factors.set(p.email, { secret, used: new Set() })
    await call("/api/auth/two-factor/verify-totp", { cookie, body: { code: await (await nextCode(p.email)).text() },
      headers: { "x-auth-enrollment": createHash("sha256").update(JSON.stringify(enrolment.backupCodes)).digest("hex") } })
  }
  await db.end()
  ready = true
  console.log(`e2e stack ready: ${ORIGIN}`)
} catch (e) {
  console.error(e)
  await stop(1)
}
