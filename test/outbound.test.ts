import { afterAll, beforeAll, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appMcpUrl, post } from "../server/outbound.ts"

/** The rule follows this server's own address, never NODE_ENV (a constant in the built image). */
const at = async (url: string, f: () => unknown) => {
  const before = { ISSUER: process.env.ISSUER, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL }
  delete process.env.ISSUER; process.env.BETTER_AUTH_URL = url
  try { return await f() } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}
const deployed = (f: () => unknown) => at("https://auth.example", f)
const code = (p: Promise<unknown>) => p.then(() => "answered", (e) => e.code)

test("an app address has exactly one spelling", () => deployed(() => {
  expect(appMcpUrl("https://warden.example/mcp")).toBe("https://warden.example/mcp")
  for (const u of ["http://warden.example/mcp", "https://WARDEN.example/mcp", "https://warden.example:443/mcp", "https://warden.example:8443/mcp", "https://warden.example./mcp", "https://warden.example",
    "https://u:p@warden.example/mcp", "https://warden.example/mcp?a=1", "https://warden.example/mcp?", "https://warden.example/mcp#", "https://warden.example/a/../mcp", "https://10.0.0.1/mcp", "https://[::1]/mcp", " https://warden.example/mcp", null])
    expect(() => appMcpUrl(u)).toThrow("invalid_mcp_url")
}))

test("a name with any address that is not public is refused, loopback too on a deployed server", () => deployed(async () => {
  const to = (...ips: string[]) => code(post("https://warden.example/mcp", "{}", {}, { bytes: 1000, ms: 1000 }, async () => ips.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))))
  for (const ip of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.31.255.255", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1", "2002:a00:1::"]) expect([ip, await to(ip)]).toEqual([ip, "app_address_refused"])
  expect(await to("1.1.1.1", "10.0.0.1")).toBe("app_address_refused")
  expect(await to()).toBe("app_address_refused")
}))

test("a name that never resolves stops at the time limit", () => deployed(async () => {
  expect(await code(post("https://warden.example/mcp", "{}", {}, { bytes: 1000, ms: 50 }, () => new Promise(() => {})))).toBe("app_timeout")
}))

// The real connection runs under Node, as in production: TLS name check, limits, and one lookup only.
let dir = ""
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "outbound-"))
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=app.test",
    "-addext", "subjectAltName=DNS:app.test", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" })
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test("answers, redirects, compression, size, time and the certificate's name", () => {
  const script = join(dir, "run.mjs")
  writeFileSync(script, `
import { createServer } from "node:https"
import { readFileSync } from "node:fs"
import { post } from ${JSON.stringify(join(import.meta.dir, "../server/outbound.ts"))}
const server = createServer({ key: readFileSync(${JSON.stringify(join(dir, "key.pem"))}), cert: readFileSync(${JSON.stringify(join(dir, "cert.pem"))}) }, (req, res) => {
  if (req.url === "/redirect") return res.writeHead(302, { location: "https://elsewhere.test/" }).end()
  if (req.url === "/gzip") return res.writeHead(200, { "content-encoding": "gzip" }).end("x")
  if (req.url === "/big") return res.end("x".repeat(5000))
  if (req.url === "/slow") return res.write("x")
  if (req.url === "/cut") { res.writeHead(200, { "content-length": "100" }); res.write("x"); return setTimeout(() => res.destroy(), 20) }
  let b = ""; req.on("data", (d) => b += d).on("end", () => res.end(JSON.stringify([b, req.headers.authorization, req.headers["accept-encoding"], req.headers.host.split(":")[0]])))
}).listen(0, "127.0.0.1", async () => {
  let lookups = 0
  const go = (host, path) => post("https://" + host + ":" + server.address().port + path, "{}", { authorization: "Bearer t" }, { bytes: 1000, ms: 400 },
    async () => { lookups++; return [{ address: "127.0.0.1", family: 4 }] }).then((r) => r.body.toString(), (e) => e.code)
  const out = {}
  for (const p of ["/ok", "/redirect", "/gzip", "/big", "/slow", "/cut"]) out[p] = await go("app.test", p)
  out.otherName = await go("other.test", "/ok")
  out.lookups = lookups
  console.log(JSON.stringify(out))
  process.exit(0)
})`)
  const run = spawnSync(process.env.NODE_BIN ?? "node", ["--experimental-transform-types", "--no-warnings", script], { env: { ...process.env, ISSUER: "http://localhost:3000/api/auth", NODE_ENV: "production", NODE_EXTRA_CA_CERTS: join(dir, "cert.pem") }, encoding: "utf8", timeout: 20_000 })
  expect(JSON.parse(run.stdout || JSON.stringify(run.stderr))).toEqual({
    "/ok": JSON.stringify(["{}", "Bearer t", "identity", "app.test"]), "/redirect": "app_response_refused", "/gzip": "app_response_refused",
    "/big": "app_response_too_large", "/slow": "app_timeout", "/cut": "app_unavailable", otherName: "app_unavailable", lookups: 7,
  })
}, 30_000)
