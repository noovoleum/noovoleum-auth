// The one address of the MCP endpoint (contract/designs/auth-mcp.md rules 1 to 3). Unset = the feature is off.
import { issuer } from "./keys.ts"
import type { Reader } from "./db.ts"

const env = process.env
export const MCP_RESOURCE = env.MCP_RESOURCE || undefined
/** Auth's own admin tools have a switch of their own: reaching apps works without them (contract/designs/mcp-gateway.md). */
export const MCP_ADMIN_TOOLS = env.MCP_ADMIN_TOOLS === "1"
export const MCP_SCOPES = ["mcp", "offline_access"]
const METADATA_PATH = "/.well-known/oauth-protected-resource/mcp"

/** Lower case, without port or trailing dots, so no spelling of the host compares as another one. */
const hostName = (host: string) => host.trim().toLowerCase().replace(/:\d*$/, "").replace(/\.+$/, "")
/** Of a URL, or of a bare `name:port`, which URL would read as a scheme. */
const urlHost = (url: string) => { try { return hostName(new URL(url.includes("://") ? url : `https://${url}`).host) } catch { return hostName(url) } }
const mcpHost = MCP_RESOURCE ? urlHost(MCP_RESOURCE) : undefined
export const onMcpHost = (host: string | undefined) => mcpHost !== undefined && host !== undefined && hostName(host) === mcpHost
/** No app may take an audience on the MCP host: it would get a client that skips consent for it. */
export const isMcpAudience = (audience: string) => mcpHost !== undefined && urlHost(audience) === mcpHost
export const mcpMetadataUrl = MCP_RESOURCE ? new URL(METADATA_PATH, MCP_RESOURCE).toString() : ""

/** What the MCP host answers, and nothing else; both paths exist on no other host. Null lets the request through.
 *  `path` is the one on the wire: a parsed URL drops `/../`, so it could name `/mcp` while the router sees another route. */
export function mcpHostRefusal(host: string | undefined, method: string, path: string): 404 | 405 | null {
  const ours = path === "/mcp" || path === METADATA_PATH
  if (!onMcpHost(host)) return ours ? 404 : null
  if (!ours) return 404
  return method === (path === "/mcp" ? "POST" : "GET") ? null : 405
}

/** Boot check: a configuration that would mix this host with sign-in stops the server. */
export async function requireMcpConfig(c: Reader) {
  if (env.MCP_ADMIN_TOOLS && !(MCP_ADMIN_TOOLS && MCP_RESOURCE)) throw new Error("MCP_ADMIN_TOOLS: must be 1, together with MCP_RESOURCE, or unset")
  if (!MCP_RESOURCE) return
  const bad = (why: string): never => { throw new Error(`MCP_RESOURCE: ${why}`) }
  if (!URL.canParse(MCP_RESOURCE) || MCP_RESOURCE !== `https://${new URL(MCP_RESOURCE).host}/mcp`) bad("must be exactly https://<host>/mcp")
  if (env.COOKIE_DOMAIN) bad("COOKIE_DOMAIN must be unset, or the MCP host receives session cookies")
  const list = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean)
  const others = [issuer, ...list(env.ALLOWED_HOSTS), ...list(env.TRUSTED_ORIGINS)]
  if (others.some((o) => o.includes("*") || isMcpAudience(o))) bad("its host is also a sign-in host or trusted origin")
  const { rows } = await c.query<{ uri: string }>(`select uri from acl_app_uri`)
  if (rows.some((r) => isMcpAudience(r.uri))) bad("an app already has an address on this host")
}
