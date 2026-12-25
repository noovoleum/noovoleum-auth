// What a person chose to be asked about (contract/designs/mcp-gateway.md, "What needs approval"). Read and changed only in their own
// browser session; an agent only ever meets the effect. No row here can unlock a tool that always asks: gateway.ts never looks then.
import { createHash, createHmac, randomUUID } from "node:crypto"
import { isIP } from "node:net"
import { z } from "zod"
import { ManifestError } from "./acl.ts"
import { writeAudit } from "./audit-write.ts"
import { asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { boundedBody, stepUp, transaction } from "./engine.ts"
import { joined, toolsOf, type Asks } from "./gateway.ts"
import { mcpHeld, mcpInSession, mcpSignedIn, type McpToken } from "./guards.ts"
import { derivedKey } from "./keys.ts"
import { appsOf, openApp } from "./mcp-apps.ts"

const refuse = (status: number, code: string): never => { throw new ManifestError(status, code) }
const noStore = { "cache-control": "no-store" }

/** The same arguments with their names in one order, to tell whether two calls are the same. Never what is stored or sent. */
const inOrder = (args: string) => JSON.stringify(JSON.parse(args), (_, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v)
/** Names one call of one connection. Keyed: arguments can be short enough to guess from a plain hash. Without the tool's definition,
 *  so that a call stays the same one when the app rewords its tool. */
export const callHash = (connection: string, app: string, tool: string, args: string) =>
  createHmac("sha256", derivedKey("mcp-proposals")).update(JSON.stringify([connection, app, tool, inOrder(args)])).digest("hex")

/** Rule P12, for a tool the person decides about: "every change" first, then the row of the tool, then the default. */
export async function asks(c: Reader, userId: string, app: string, tool: string, byDefault: boolean): Promise<boolean> {
  const { rows } = await c.query<{ tool: string; ask: boolean }>(`select tool,ask from mcp_ask where user_id=$1 and app=$2 and tool in ('',$3)`, [userId, app, tool])
  return rows.some((r) => r.tool === "") || (rows.find((r) => r.tool === tool)?.ask ?? byDefault)
}
/** A destructive call that runs by choice leaves this before it is sent, and takes it away when the app gave a clear answer. What
 *  stays may have happened: a lost answer, or a server that stopped on the way. */
export const sentMark = (hash: string) => `noov:mcp-sent:${hash}`
/** Rule P13, in the transaction that records the call as started: why it may not start, or the mark it left. A choice to run never repeats a call: not one
 *  that waits for its person or is on its way, not one they just denied, not one that may have happened and was not repeated with a yes
 *  since. One they approved and that just ran is not repeated either: the agent asks for its outcome this way, not for a second run. */
export async function mayStart(c: Reader, t: McpToken, app: string, tool: string, change: { asks: boolean; args: string }): Promise<{ no: "needs_approval" | "already_ran"; proposal?: string } | { mark?: string }> {
  const ask = { no: "needs_approval" } as const
  if (await asks(c, t.userId, app, tool, change.asks)) return ask
  const { rows: [m] } = await c.query<{ id: string; code_identifier: string }>(`select id,code_identifier from mcp_connection where user_id=$1 and code_identifier=$2 and client_id=$3`, [t.userId, t.code, t.clientId])
  if (!m) return ask
  const hash = callHash(m.code_identifier, app, tool, change.args)
  const { rows: [last] } = await c.query<{ id: string; status: string; recent: boolean }>(`select id,status,finished_at>clock_timestamp()-interval '15 minutes' recent from mcp_proposal where user_id=$1 and connection_id=$2 and call_hash=$3
    and (status in ('running','unknown','done') or (status='open' and expires_at>clock_timestamp())
      or (status in ('denied','failed') and finished_at>clock_timestamp()-interval '15 minutes')) order by created_at desc limit 1`, [t.userId, m.id, hash])
  if (last?.status === "done" && last.recent) return { no: "already_ran", proposal: last.id }
  if (last && last.status !== "done") return ask
  if ((await c.query(`select 1 from verification where identifier=$1 and "expiresAt">clock_timestamp()`, [sentMark(hash)])).rowCount) return ask
  if (!change.asks) return {}
  await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,'',clock_timestamp()+interval '30 days',now(),now())`, [randomUUID(), sentMark(hash)])
  return { mark: sentMark(hash) }
}
/** The app answered, or nothing was sent: the same call may run again. By its own mark, because the agent can have connected again
 *  since, and the same call there is another one. */
export const settled = (mark: string) => transaction(async (c) => { await c.query(`delete from verification where identifier=$1`, [mark]) })

/** What a person saved, and when. An empty tool is "every change". */
export const setting = async (c: Reader, userId: string, app: string, tool: string): Promise<{ ask: boolean; at: string } | undefined> =>
  (await c.query<{ ask: boolean; at: string }>(`select ask,at::text at from mcp_ask where user_id=$1 and app=$2 and tool=$3`, [userId, app, tool])).rows[0]
/** At most 1,000 single settings; "every change" does not count, so a full list never keeps a person from being asked more. */
export async function saveSettings(c: Reader, userId: string, app: string, changes: { tool: string; to: boolean }[]) {
  const kept = changes.filter((n) => n.tool || n.to), tools = kept.map((n) => n.tool)
  if (tools.some(Boolean)) {
    const { rows: [n] } = await c.query<{ n: number }>(`select count(*)::int n from mcp_ask where user_id=$1 and tool<>'' and not (app=$2 and tool=any($3))`, [userId, app, tools])
    if (n!.n + tools.filter(Boolean).length > 1000) return refuse(409, "too_many_settings")
  }
  if (kept.length < changes.length) await c.query(`delete from mcp_ask where user_id=$1 and app=$2 and tool=''`, [userId, app])
  await c.query(`insert into mcp_ask(user_id,app,tool,ask) select $1,$2,x.tool,x.ask from unnest($3::text[],$4::boolean[]) x(tool,ask)
    on conflict (user_id,app,tool) do update set ask=excluded.ask,at=clock_timestamp()`, [userId, app, tools, kept.map((n) => n.to)])
  for (const { tool, to } of changes) await writeAudit(c, `user:${userId}`, "mcp.ask_changed", { userId, app, ...(tool && { operation: tool }), ask: to })
}

type Session = { user: { id: string }; session: { id: string } }
const App = z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/)
/** One Save: settings of one app, each as it was shown and as it should be. */
const Save = z.strictObject({ app: App, changes: z.array(z.strictObject({ tool: z.string().regex(/^[A-Za-z0-9_.-]{0,128}$/), from: z.boolean().nullable(), to: z.boolean() })
  .refine((x) => x.from !== x.to && (x.tool !== "" || x.from !== null) && !isIP(x.tool))).min(1).max(200) }).refine((x) => new Set(x.changes.map((n) => n.tool)).size === x.changes.length)
/** The apps this person can be asked about: what they hold, and where they already chose something. */
const appsFor = async (c: Reader, userId: string) =>
  [...new Set([...await mcpHeld(userId, "app", c), ...(await c.query<{ app: string }>(`select distinct app||':' app from mcp_ask where user_id=$1`, [userId])).rows.map((r) => r.app)])]
async function current(c: Reader, s: Session, x: z.infer<typeof Save>) {
  if (!(await appsFor(c, s.user.id)).some((p) => p.startsWith(`${x.app}:`))) return refuse(404, "not_found")
  const { rows } = await c.query<{ tool: string; ask: boolean }>(`select tool,ask from mcp_ask where user_id=$1 and app=$2`, [s.user.id, x.app]), now = new Map(rows.map((r) => [r.tool, r.ask]))
  if (x.changes.some(({ tool, from }) => (now.get(tool) ?? (tool === "" ? false : null)) !== from)) return refuse(409, "setting_changed")
}
/** For the step-up routes: the name a passkey challenge gets, so that it confirms these changes and nothing else. */
export async function askBinding(s: Session, ask: unknown) {
  const x = Save.safeParse(ask).data ?? refuse(400, "invalid_request")
  await readSnapshot((c) => current(c, s, x))
  return `ask:${createHash("sha256").update(JSON.stringify([x.app, x.changes.map((n) => [n.tool, n.from, n.to])])).digest("hex")}`
}

/** GET /v1/mcp/asks: the person's saved choices, also for an app they cannot reach any more. */
export const listAsks = (s: Session) => readSnapshot(async (c) => {
  const { rows } = await c.query<{ app: string; tool: string; ask: boolean }>(`select app,tool,ask from mcp_ask where user_id=$1 order by app,tool`, [s.user.id])
  return Response.json((await appsOf(c, await appsFor(c, s.user.id))).map((a) => ({ ...a, every: rows.some((r) => r.app === a.app && r.tool === ""),
    settings: rows.filter((r) => r.app === a.app && r.tool !== "").map(({ tool, ask }) => ({ tool, ask })) })), { headers: noStore })
})

/** PUT /v1/mcp/asks/:app, {changes: [{tool, from, to}]}, and with one that asks less {method, code}. Saved as a whole or not at all.
 *  The confirmation is told all that a call to this app could carry, like the one for a proposal, so a PIN counts here as it does there. */
export async function changeAsk(s: Session, r: Request, app: string) {
  let b: Record<string, unknown> | null = null
  try { b = JSON.parse((await boundedBody(r, 64 * 1024)).toString("utf8")) } catch (e) { if (e instanceof ManifestError) throw e }
  const { method, code, ...rest } = b && typeof b === "object" ? b : {}
  const x = Save.safeParse({ ...rest, app }).data ?? refuse(400, "invalid_request")
  const userId = s.user.id, bound = await askBinding(s, x)
  return asActor({ actor: `user:${userId}`, userId, op: "mcp.ask.change" }, async () => {
    // Told all that a call to this app could carry, like a proposal. Who keeps settings for an app but holds nothing there any more
    // names the app itself: an empty list counts as strong, and the page offers the PIN for this change (P14).
    const carried = await readSnapshot(async (c) => { const held = (await mcpHeld(userId, "app", c)).filter((p) => p.startsWith(`${x.app}:`)); return held.length ? held : [`${x.app}:*`] })
    const verify = x.changes.every((n) => n.to) ? null : await stepUp(userId, s.session.id, carried, method, code, async () => true, { only: bound })
    await transaction(async (c) => { await current(c, s, x); await verify?.(c); await saveSettings(c, userId, x.app, x.changes) })
    return Response.json({ ok: true }, { headers: noStore })
  })
}

/** POST /v1/mcp/asks/:app: the app's actions with their kind, asked through the person's own connections (rule P16).
 *  ponytail: the five newest that reach the app. What an older one says differently does not show. */
export async function askTools(s: Session, app: string) {
  if (!App.safeParse(app).success) return refuse(404, "not_found")
  if (!(await readSnapshot((c) => appsFor(c, s.user.id))).some((p) => p.startsWith(`${app}:`))) return refuse(404, "not_found")
  const userId = s.user.id, tools = new Map<string, { tool: string; title: string; kind: Asks }>()
  const { rows } = await pool.query<{ code: string; client_id: string }>(`select m.code_identifier code,m.client_id from mcp_connection m join "oauthClient" cl on cl."clientId"=m.client_id
    where m.user_id=$1 and cl.metadata->>'noovMcpClient'='app' and not coalesce(cl.disabled,false) and ${mcpInSession} and ${mcpSignedIn}
      and exists (select 1 from unnest(m.permissions) p where starts_with(p,$2)) order by m.created_at desc,m.id limit 50`, [userId, `${app}:`])
  let reached = 0, error: string | null = null
  await asActor({ actor: `user:${userId}`, userId, op: "mcp.ask.tools" }, async () => {
    for (const m of rows) {
      if (reached === 5) break
      const token = { userId, code: m.code, clientId: m.client_id, exp: Math.floor(Date.now() / 1000) + 60 }
      let opens = 0 // one before each page of the list, so from the second on the app has answered
      try {
        for (const t of await toolsOf(userId, app, () => { opens++; return openApp(token, app, false, null) })) {
          const known = tools.get(t.tool)
          tools.set(t.tool, known ? { ...known, kind: joined(known.kind, t.kind) } : t)
        }
      } catch (e) {
        const code = e instanceof ManifestError ? e.code : "unavailable"
        if (opens === 1 && (code === "not_connected" || code === "app_not_granted")) continue
        error = code
        if (opens === 1 && code === "rate_limited") continue // no app was asked
        if (code === "busy") break // nor here, and another connection has the same places
      }
      reached++
    }
    if (reached) await writeAudit(pool, `user:${userId}`, "mcp.actions_read", { userId, app, status: error ?? "ok" })
  })
  if (!reached && error) return refuse(error === "busy" ? 503 : 429, error)
  return Response.json({ connected: reached > 0, error, tools: [...tools.values()] }, { headers: noStore })
}

/** For the page that connects an agent: the apps with an action that runs only because the person said so. */
export const appsUnasked = async (c: Reader, userId: string) =>
  (await c.query<{ app: string }>(`select distinct app from mcp_ask a where user_id=$1 and not ask and not exists (select 1 from mcp_ask e where e.user_id=$1 and e.app=a.app and e.tool='') order by app`, [userId])).rows.map((r) => r.app)
