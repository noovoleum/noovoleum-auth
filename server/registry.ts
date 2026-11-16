import { request } from "node:https"
import { isIP } from "node:net"
import { createHash } from "node:crypto"
import { ManifestError } from "./manifest-error.ts"

/** Operator-controlled pinned egress. No DNS lookup occurs, including at connect time.
 * Private addresses require their own explicit host/IP pin, never an app-provided exception. */
export function registryTarget(source: string) {
  let u: URL
  try { u = new URL(source) } catch { throw new ManifestError(400,"unsafe_registry") }
  const pins = JSON.parse(process.env.REGISTRY_EGRESS_PINS ?? "{}") as Record<string, string>
  const ip = Object.hasOwn(pins, u.host) ? pins[u.host] : undefined
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || isIP(u.hostname)
    || u.pathname !== "/.well-known/permissions.json" || !ip || isIP(ip) !== 4) {
    throw new ManifestError(400, "unsafe_registry", "registry requires exact HTTPS well-known endpoint and operator exact host:port IPv4 egress pin")
  }
  return { u, ip }
}

export async function fetchRegistry(source: string) {
  const { u, ip } = registryTarget(source)
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const req = request(u, { method: "GET", agent: false, servername: u.hostname,
      lookup: (_host, _options, cb) => cb(null, ip, 4),
      family: 4,
      headers: { accept: "application/json", "accept-encoding": "identity" },
    }, (res) => {
      if (res.statusCode !== 200 || !/^application\/(json|[^;]+\+json)(;|$)/i.test(res.headers["content-type"] ?? "")
        || (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")) {
        res.resume(); reject(new ManifestError(400, "registry_response", "registry must return uncompressed JSON 200, redirects forbidden")); return
      }
      let n = 0
      const chunks: Buffer[] = []
      res.on("data", (b: Buffer) => {
        n += b.length
        if (n > 256 * 1024) req.destroy(new ManifestError(400, "registry_too_large"))
        else chunks.push(b)
      })
      res.on("error", reject)
      res.on("end", () => resolve(Buffer.concat(chunks)))
    })
    const deadline = setTimeout(() => req.destroy(new ManifestError(503, "registry_timeout")), 5000)
    req.on("close", () => clearTimeout(deadline))
    req.on("error", reject)
    req.end()
  })
  let body: unknown
  try { body = JSON.parse(bytes.toString("utf8")) } catch { throw new ManifestError(400, "registry_json") }
  // Confirmations must come from the administrator, not a remotely controlled catalog.
  if (!body || typeof body !== "object" || Array.isArray(body) || "confirm_removals" in body || "confirm_restores" in body) throw new ManifestError(400, "registry_json")
  return { body, hash: createHash("sha256").update(bytes).digest("hex") }
}
