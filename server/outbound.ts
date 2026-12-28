// Requests from the MCP gateway to apps (contract/designs/mcp-gateway.md rules 1 and 2). They carry a person's token, so the
// name is resolved once, every address is checked, and the connection goes to the address that was checked.
import { request } from "node:https"
import { isIP } from "node:net"
import { allowedAddresses, localServer } from "./addresses.ts"
import { ManifestError } from "./manifest-error.ts"

/** Rule 1: the one spelling `new URL()` gives back, so two addresses that mean the same cannot both be stored. A port is for a
 *  stand-in app on this machine only. */
export function appMcpUrl(value: unknown): string {
  const bad = () => new ManifestError(400, "invalid_mcp_url")
  if (typeof value !== "string" || value.length > 2048) throw bad()
  let u: URL
  try { u = new URL(value) } catch { throw bad() }
  if (u.href !== value || u.protocol !== "https:" || u.username || u.password || u.search || u.hash || value.includes("?") || value.includes("#")
    || isIP(u.hostname.replace(/^\[|\]$/g, "")) || u.hostname.endsWith(".") || (u.port && !localServer())) throw bad()
  return value
}

export type Outbound = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }

/** One POST. Fails with a fixed code; what the other side sent never ends up in an error. */
export async function post(target: string, body: string, headers: Record<string, string>, limit: { bytes: number; ms: number; signal?: AbortSignal; sent?: () => void }, resolve?: Parameters<typeof allowedAddresses>[1]): Promise<Outbound> {
  const url = new URL(appMcpUrl(target)), unavailable = () => new ManifestError(502, "app_unavailable")
  let end!: (e: ManifestError) => void
  const ended = new Promise<never>((_, no) => { end = no }) // out of time, or nobody waits for the answer any more
  const timer = setTimeout(() => end(new ManifestError(504, "app_timeout")), limit.ms)
  const cancel = () => end(new ManifestError(499, "cancelled"))
  limit.signal?.addEventListener("abort", cancel)
  if (limit.signal?.aborted) cancel()
  try {
    // One bad address refuses the name: a mixed answer is how rebinding starts.
    const [to] = await Promise.race([ended, allowedAddresses(url.hostname, resolve)])
    if (!to) throw new ManifestError(502, "app_address_refused")
    return await new Promise<Outbound>((ok, no) => {
      // Settle first: destroying does not stop an "end" that is already on its way, which would pass for a complete answer.
      const stop = (e: ManifestError) => { no(e); req.destroy() }
      const req = request(url, {
        method: "POST", agent: false, servername: url.hostname, family: to.family,
        // Node asks for one address or for all, depending on its own settings.
        lookup: (_host, options, cb) => options.all ? cb(null, [to]) : cb(null, to.address, to.family),
        headers: { ...headers, "accept-encoding": "identity", "content-length": Buffer.byteLength(body) },
      }, (res) => {
        const status = res.statusCode ?? 0, encoding = res.headers["content-encoding"]
        if ((status >= 300 && status < 400) || (encoding && encoding !== "identity")) return stop(new ManifestError(502, "app_response_refused"))
        // One buffer that grows: a list of chunks costs far more than its bytes when an app sends them one by one.
        let body = Buffer.allocUnsafe(Math.min(limit.bytes, 64 * 1024)), n = 0
        res.on("data", (b: Buffer) => {
          const size = n + b.length
          if (size > limit.bytes) return stop(new ManifestError(502, "app_response_too_large"))
          if (size > body.length) { const bigger = Buffer.allocUnsafe(Math.min(limit.bytes, 2 * size)); body.copy(bigger, 0, 0, n); body = bigger }
          b.copy(body, n); n = size
        })
        res.on("error", () => no(unavailable()))
        res.on("end", () => ok({ status, headers: res.headers, body: body.subarray(0, n) }))
      })
      ended.catch(stop)
      req.on("close", () => no(unavailable())) // no effect once the answer is complete
      req.on("error", () => no(unavailable()))
      req.end(body)
      limit.sent?.()
    })
  } finally {
    clearTimeout(timer)
    limit.signal?.removeEventListener("abort", cancel)
  }
}
