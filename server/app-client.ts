// A small MCP client for the apps behind the gateway (contract/designs/mcp-gateway.md): lists an app's tools and calls one.
// Revision 2026-07-28 only, so there is no session and no first message: every request says who asks and which revision.
import { randomUUID } from "node:crypto"
import { Sse } from "effect/encoding"
import { z } from "zod"
import { ManifestError } from "./manifest-error.ts"
import { post, type Outbound } from "./outbound.ts"

export type AppAddress = { url: string; token: string; sent?: () => void }
const REVISION = "2026-07-28"
const BYTES = 4 * 1024 * 1024, MS = 30_000, PAGES = 20, TOOLS = 1000
/** No client capability, so an app has no reason to ask the person anything (rule 13) or to start a task (rule 12). */
const META = {
  "io.modelcontextprotocol/protocolVersion": REVISION,
  "io.modelcontextprotocol/clientInfo": { name: "noovoleum-auth", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
}
const jsonrpc = z.literal("2.0")
const Reply = z.union([
  z.strictObject({ jsonrpc, id: z.string(), result: z.looseObject({ resultType: z.string().optional() }) }),
  z.strictObject({ jsonrpc, id: z.string(), error: z.looseObject({ code: z.int(), message: z.string() }) }),
])
const Notification = z.strictObject({ jsonrpc, method: z.string(), params: z.unknown().optional() })
const Page = z.looseObject({ tools: z.array(z.unknown()), nextCursor: z.string().max(4096).optional() })
const Result = z.looseObject({ content: z.array(z.unknown()), structuredContent: z.unknown().optional(), isError: z.boolean().optional() })
export type AppResult = z.infer<typeof Result>

const failed = (code: string) => new ManifestError(502, code)
const invalid = () => failed("app_response_invalid")
/** What was read at an app's previous address says nothing about the new one. */
export const moved = () => new ManifestError(409, "app_address_changed")

/** The messages in an answer: one as JSON, or one for each event of a stream. */
function messagesOf(r: Outbound): unknown[] {
  const type = String(r.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase(), text = r.body.toString("utf8")
  const found: string[] = []
  if (type === "application/json") found.push(text)
  if (type === "text/event-stream") Sse.makeParser((e) => { if (e._tag === "Event") found.push(e.data) }).feed(text)
  try { return found.map((m) => JSON.parse(m) as unknown) } catch { throw invalid() }
}

/** `limit.bytes` goes down by what was read, so the pages of one list share it. */
type Limit = { bytes: number; until: number; signal?: AbortSignal }
async function request(to: AppAddress, method: string, params: Record<string, unknown>, limit: Limit, name?: string) {
  const id = randomUUID()
  const r = await post(to.url, JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }), {
    authorization: `Bearer ${to.token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
    "mcp-protocol-version": REVISION, "mcp-method": method, ...(name === undefined ? {} : { "mcp-name": name }),
  }, { bytes: limit.bytes, ms: limit.until - Date.now(), signal: limit.signal, sent: to.sent })
  limit.bytes -= r.body.length
  // An app that shows what it received would hand its token to the agent. The signature is enough to look for: without it a
  // token opens nothing. This stops an accident, not an app that hides the token on purpose.
  if (r.body.includes(to.token.slice(to.token.lastIndexOf(".") + 1))) throw failed("app_response_refused")
  if (r.status === 401 || r.status === 403) throw failed("app_refused")
  const messages = messagesOf(r), reply = Reply.safeParse(messages.pop())
  if (!reply.success || reply.data.id !== id || !messages.every((m) => Notification.safeParse(m).success)) throw invalid()
  if ("error" in reply.data) throw failed("app_error")
  const { result } = reply.data
  if (result.resultType === "input_required") throw failed("app_needs_input")
  if (r.status !== 200 || (result.resultType ?? "complete") !== "complete") throw invalid() // "task" is one of the others
  return result
}

/** Every page of `tools/list`, as the app sent it. `again` is asked before each further page: access can end while one is on its
 *  way. The size and time limits are for the whole list, and `signal` ends it when the caller goes. */
export async function listTools(to: AppAddress, again: () => Promise<AppAddress>, signal?: AbortSignal): Promise<unknown[]> {
  const limit: Limit = { bytes: BYTES, until: Date.now() + MS, signal }, tools: unknown[] = []
  let cursor: string | undefined
  for (let n = 0; n < PAGES; n++) {
    if (n) { const next = await again(); if (next.url !== to.url) throw moved(); to = next }
    const page = Page.safeParse(await request(to, "tools/list", cursor === undefined ? {} : { cursor }, limit))
    if (!page.success) throw invalid()
    if (tools.length + page.data.tools.length > TOOLS) break
    tools.push(...page.data.tools)
    cursor = page.data.nextCursor
    if (cursor === undefined) return tools
  }
  throw failed("app_response_too_large")
}

/** `name` must be one that fits in a header as it is: the gateway only calls names it has checked. */
export async function callTool(to: AppAddress, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AppResult> {
  const result = Result.safeParse(await request(to, "tools/call", { name, arguments: args }, { bytes: BYTES, until: Date.now() + MS, signal }, name))
  if (!result.success) throw invalid()
  return result.data
}
