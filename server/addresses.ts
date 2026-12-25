// The one rule for which addresses this server may connect to when somebody else chose the name: an organization's identity
// provider (sso.ts) or an app's MCP address (outbound.ts).
import dns, { Resolver } from "node:dns/promises"
import { isIP } from "node:net"
import { setTimeout as sleep } from "node:timers/promises"
import { isLoopbackHost, isPublicRoutableHost } from "@better-auth/core/utils/host"

/** Loopback targets are for a stand-in on this machine, so only a server that is itself on a loopback name may use them. Told from
 *  our own address, not NODE_ENV: `bun build` replaces that with a constant, which left loopback open in every image. */
export const localServer = () => /^(localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(process.env.ISSUER ?? process.env.BETTER_AUTH_URL!).hostname)
const isLoopbackIp = (addr: string) => addr.startsWith("127.") || addr === "::1"

export type Address = { address: string; family: number }
const nodeLookup = dns.lookup // Node's own: sso.ts puts another one in its place
/** A name is asked from DNS directly, for at most five seconds: Node's `lookup` runs on a few shared threads, where one
 *  organization's silent DNS would hold up the others. */
async function resolveHost(host: string): Promise<Address[]> {
  if (isIP(host) || isLoopbackHost(host)) return Promise.race([nodeLookup(host, { all: true }).catch(() => []), sleep(5_000, [], { ref: false })])
  // Short enough to ask again within the five seconds, or to ask a second name server, when an answer is lost.
  const resolver = new Resolver({ timeout: 1_000, tries: 2 }), stop = setTimeout(() => resolver.cancel(), 5_000)
  const [v4, v6] = await Promise.all([resolver.resolve4(host).catch(() => []), resolver.resolve6(host).catch(() => [])])
  clearTimeout(stop)
  return [...v4.map((address) => ({ address, family: 4 })), ...v6.map((address) => ({ address, family: 6 }))]
}
/** The addresses of a host, or none when this server may not connect to one of them. */
export async function allowedAddresses(host: string, resolve = resolveHost): Promise<Address[]> {
  const found = await resolve(host)
  return found.every(({ address }) => isLoopbackIp(address) ? localServer() : isPublicRoutableHost(address)) ? found : []
}
