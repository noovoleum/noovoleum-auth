// The app side of the MCP endpoint (contract/designs/mcp-gateway.md): what a person can grant an app client, and the check and
// token behind every request to an app. How an app is called is in gateway.ts, which knows no database and no keys.
import { randomUUID } from "node:crypto"
import { ManifestError } from "./acl.ts"
import { writeAudit } from "./audit-write.ts"
import type { Reader } from "./db.ts"
import { transaction } from "./engine.ts"
import type { GatewayApp } from "./gateway.ts"
import { mcpConnection, mcpTick, type McpToken } from "./guards.ts"
import { issuer, signForApp } from "./keys.ts"
import { mayStart, settled } from "./mcp-ask.ts"
import type { Grant } from "./mcp.ts"

const appOf = (permission: string) => permission.slice(0, permission.indexOf(":"))
const NAME = `coalesce(display_name_override,manifest->>'display_name',app) name`
/** The apps behind these permissions, with their names. */
export const appsOf = async (c: Reader, permissions: readonly string[]) =>
  (await c.query<GatewayApp>(`select app,${NAME} from acl_app where app=any($1) order by name,app`, [[...new Set(permissions.map(appOf))]])).rows

const words = (id: string) => { const s = id.replace(/[._-]+/g, " "); return s.charAt(0).toUpperCase() + s.slice(1) }
/** Rule 5: these actions only read; they are the page's "View". */
const VIEW = new Set(["view", "read", "list", "open"])
/** The permissions in the shape the approval page shows, one entry per app. */
export async function appGrants(c: Reader, permissions: readonly string[]): Promise<Grant[]> {
  const { rows: pictures } = await c.query<{ app: string }>(`select app from acl_app where app=any($1) and client_id is not null and icon_png is not null`, [[...new Set(permissions.map(appOf))]])
  return (await appsOf(c, permissions)).map(({ app, name }) => {
    const mine = Object.groupBy(permissions.filter((p) => appOf(p) === app).sort(), (p) => p.slice(app.length + 1, p.lastIndexOf(":")))
    return { app, name, ...(pictures.some((p) => p.app === app) && { icon: `/v1/engine/apps/${app}/icon` }), resources: Object.entries(mine).map(([resource, held]) => ({ name: words(resource), actions: held!.map((permission) => {
      const action = permission.slice(permission.lastIndexOf(":") + 1)
      return { permission, label: words(action), view: VIEW.has(action) }
    }) })) }
  })
}

/** Rules 3 and 6, just before a request to an app: the connection is live, and the token holds what was granted and is still
 *  held, in this app only. Its roles are left out: they would name more than was granted. `counted`: this request already
 *  used one of the person's calls. `tool`: the call this is for, recorded as started together with the check, so a crash on the
 *  way cannot hide it; null for a list. `change`: the person decides about this tool, so their choice is read here (rule P13). */
export async function openApp(token: McpToken, app: string, counted: boolean, tool: string | null, change?: Parameters<typeof mayStart>[4]): Promise<{ url: string; token: string; mark?: string }> {
  // Refusals are returned, not thrown, so the count is kept.
  const found = await transaction(async (c) => {
    if (!counted && !await mcpTick(c, token)) return "rate_limited" as const
    const live = await mcpConnection(c, token)
    if (live?.kind !== "app") return "not_connected" as const
    const orgs = live.entries.map((e) => ({ ...e, roles: [], permissions: e.permissions.filter((p) => appOf(p) === app) })).filter((e) => e.permissions.length)
    const { rows: [at] } = await c.query<{ mcp_url: string | null }>(`select mcp_url from acl_app where app=$1`, [app])
    if (!orgs.length || !at?.mcp_url) return "no_permission" as const
    const start = tool !== null && change ? await mayStart(c, token, app, tool, change) : {}
    if ("no" in start) return start
    if (tool !== null && !change?.approved) await writeAudit(c, `user:${token.userId}`, "mcp.call", { userId: token.userId, app, operation: tool, status: "started" })
    return { url: at.mcp_url, orgs, mark: start.mark }
  })
  if (typeof found === "string") throw new ManifestError(found === "rate_limited" ? 429 : found === "not_connected" ? 401 : 403, found)
  if ("no" in found) throw new ManifestError(409, found.no, found.no, { proposal: found.proposal })
  const iat = Math.floor(Date.now() / 1000)
  let signed: string | null
  try {
    signed = await signForApp({ iss: issuer, sub: token.userId, aud: found.url, azp: token.clientId, nv: "1", orgs: found.orgs, jti: randomUUID(), iat, exp: iat + 60 })
    if (!signed) throw new ManifestError(403, "too_much_access")
  } catch (e) {
    if (found.mark) await settled(found.mark) // nothing was sent
    throw e
  }
  return { url: found.url, token: signed, mark: found.mark }
}
