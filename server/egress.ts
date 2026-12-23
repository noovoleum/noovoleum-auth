// What this server may contact on an operator's word, and how much of the answer it reads. No imports of ours: the sign-in
// path (staff-connection.ts) and the connection routes (sso.ts) both need it, and those two already reach each other.
import { BlockList, isIP } from "node:net"

const notPublic = new BlockList()
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) notPublic.addSubnet(net, bits, "ipv4")
// A mapped address (::ffff:a.b.c.d) is judged by the IPv4 rules above. Every other form that carries an IPv4 address is
// refused whole: compatible (::/96), translated (::ffff:0:0:0/96), NAT64 (64:ff9b), Teredo (2001::/32) and 6to4 (2002::/16).
for (const [net, bits] of [["::", 96], ["::ffff:0:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) notPublic.addSubnet(net, bits, "ipv6")
/** Whether an address is not on the public internet. Anything that is not an address counts as not public. */
export function isPrivateIp(addr: string): boolean {
  const bare = addr.split("%")[0]!, family = isIP(bare)
  return !family || notPublic.check(bare, family === 6 ? "ipv6" : "ipv4")
}

/** Read a body stream up to `limit` bytes, cancelling it as soon as the next chunk would exceed the cap. */
export async function readCapped(stream: ReadableStream<Uint8Array> | null, limit: number):
  Promise<{ ok: true; text: string } | { ok: false; reason: "too_large" | "read_error" }> {
  if (!stream) return { ok: true, text: "" }
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) { void reader.cancel().catch(() => {}); return { ok: false, reason: "too_large" } }
      chunks.push(value)
    }
  } catch {
    void reader.cancel().catch(() => {})
    return { ok: false, reason: "read_error" }
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") }
}

const JSON_MAX = 1024 * 1024
/** A JSON object from an identity provider, or a throw. Ten seconds to the last byte, then the request is aborted; at most
 *  1 MiB; and no redirect unless the caller asks for one, because a followed one skips the address checks and can carry
 *  the client secret along. */
export async function fetchJsonObject(url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const res = await fetch(url, { redirect: "error", ...init, signal: AbortSignal.timeout(10_000) })
  if (!res.ok) { void res.body?.cancel().catch(() => {}); throw new Error(`answered ${res.status}`) }
  const read = await readCapped(res.body, JSON_MAX)
  if (!read.ok) throw new Error(read.reason)
  let value: unknown
  try { value = JSON.parse(read.text) } catch { throw new Error("not JSON") } // the parser's own message quotes the answer
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object")
  return value as Record<string, unknown>
}
