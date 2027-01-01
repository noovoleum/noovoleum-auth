// The gateway's sending half against stand-in apps. It runs under Node, as in production, because TLS and the connection to a
// checked address are part of it: gateway.fixture.ts holds the checks and prints one result for each.
import { expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "gateway-")), key = join(dir, "key.pem"), cert = join(dir, "cert.pem")
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=localhost",
  "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert], { stdio: "ignore" })
for (const suite of ["gateway", "script"]) {
  const run = spawnSync(process.env.NODE_BIN ?? "node", ["--experimental-transform-types", "--no-warnings", join(import.meta.dir, `${suite}.fixture.ts`), key, cert],
    { env: { ...process.env, ISSUER: "http://localhost:3000/api/auth", NODE_EXTRA_CA_CERTS: cert }, encoding: "utf8", timeout: 100_000, maxBuffer: 16 * 1024 * 1024 })

  const results = run.stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { name: string; failure: string | null })
  for (const { name, failure } of results) test(name, () => expect(failure).toBeNull())
  test(`${suite}: every check ran`, () => expect({ status: run.status, stderr: run.stderr, some: results.length > 0 }).toEqual({ status: 0, stderr: "", some: true }))
}
rmSync(dir, { recursive: true, force: true })
