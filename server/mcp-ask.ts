// What a person chose to be asked about (contract/designs/mcp-gateway.md, "Approval Settings"). Read and changed only in their own
// browser session; an agent only ever meets the effect.
import { createHash, createHmac, randomUUID } from "node:crypto"
import { isIP } from "node:net"
import { z } from "zod"
import { adminTool, TOOLS } from "./admin-tools.ts"
import { decide, kindIn, type Choice } from "../shared/approval-setting.ts"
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

export { decide, type Choice }
type Saved = { tool: string; reads: boolean; setting: Choice; at: string }
export const settings = async (c: Reader, userId: string, app: string) =>
  (await c.query<Saved>(`select tool,reads,setting,at::text at from mcp_setting where user_id=$1 and app=$2`, [userId, app])).rows
/** A destructive call that runs by choice leaves this before it is sent, and takes it away when the app gave a clear answer. What
 *  stays may have happened: a lost answer, or a server that stopped on the way. */
export const sentMark = (hash: string) => `noov:mcp-sent:${hash}`
/** Rule P13, in the transaction that records the call as started: why it may not start, or the mark it left. A choice to run never repeats a call: not one
 *  that waits for its person or is on its way, not one they just denied, not one that may have happened and was not repeated with a yes
 *  since. One they approved and that just ran is not repeated either: the agent asks for its outcome this way, not for a second run. */
export async function mayStart(c: Reader, t: McpToken, app: string, tool: string, change: { kind: Asks; args: string; approved?: boolean }): Promise<{ no: "blocked" | "needs_approval" | "already_ran"; proposal?: string } | { mark?: string }> {
  const ask = { no: "needs_approval" } as const
  const choice = decide(await settings(c, t.userId, app), tool, change.kind)
  if (choice === "block") return { no: "blocked" }
  if (change.approved) return {}
  if (choice === "ask") return ask
  if (change.kind === "reads") return {}
  const { rows: [m] } = await c.query<{ id: string; code_identifier: string }>(`select id,code_identifier from mcp_connection where user_id=$1 and code_identifier=$2 and client_id=$3`, [t.userId, t.code, t.clientId])
  if (!m) return ask
  const hash = callHash(m.code_identifier, app, tool, change.args)
  const { rows: [last] } = await c.query<{ id: string; status: string; recent: boolean }>(`select id,status,finished_at>clock_timestamp()-interval '15 minutes' recent from mcp_proposal where user_id=$1 and connection_id=$2 and call_hash=$3
    and (status in ('running','unknown','done') or (status='open' and expires_at>clock_timestamp())
      or (status in ('denied','failed') and finished_at>clock_timestamp()-interval '15 minutes')) order by created_at desc limit 1`, [t.userId, m.id, hash])
  if (last?.status === "done" && last.recent) return { no: "already_ran", proposal: last.id }
  if (last && last.status !== "done") return ask
  if ((await c.query(`select 1 from verification where identifier=$1 and "expiresAt">clock_timestamp()`, [sentMark(hash)])).rowCount) return ask
  if (change.kind !== "asks") return {}
  await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,'',clock_timestamp()+interval '30 days',now(),now())`, [randomUUID(), sentMark(hash)])
  return { mark: sentMark(hash) }
}
/** The app answered, or nothing was sent: the same call may run again. By its own mark, because the agent can have connected again
 *  since, and the same call there is another one. */
export const settled = (mark: string) => transaction(async (c) => { await c.query(`delete from verification where identifier=$1`, [mark]) })

type Session = { user: { id: string }; session: { id: string } }
const App = z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/)
const Tool = z.string().regex(/^[A-Za-z0-9_.-]{0,128}$/).refine((v) => !isIP(v))
const Value = z.enum(["allow", "ask", "block"])
/** The order of kinds in `kinds`: a fixed order makes the answer the same however the connections answered. */
const ORDER: Asks[] = ["reads", "runs", "asks", "always"]
const Change = z.strictObject({ tool: Tool, reads: z.boolean(), from: Value.nullable(), to: Value,
  shown: z.array(Tool.min(1)).max(1000).optional(), always: z.array(Tool.min(1)).max(1000).optional() }).refine((x) => x.tool || x.to !== "allow" || x.shown?.length)
// Older consoles send booleans. Turning off the group restores defaults, not a blanket allow.
const legacy = z.strictObject({ tool: Tool, from: z.boolean().nullable(), to: z.boolean() }).refine((x) => x.from !== x.to && (!!x.tool || x.from !== null))
  .transform((x) => ({ tool: x.tool, reads: false, from: x.from ? "ask" : x.from === null || !x.tool ? null : "allow", to: x.to ? "ask" : "allow" } as const))
const Save = z.strictObject({ changes: z.array(z.union([Change, legacy])).min(1).max(200), version: z.string().max(64).optional() })
type Change = z.infer<typeof Change>
/** A short hash over an app's stored rows (tool, reads, setting; sorted; without the time): which rows a page showed. */
export const versionOf = (rows: readonly { tool: string; reads: boolean; setting: string }[]) =>
  createHash("sha256").update(JSON.stringify(rows.map(({ reads, tool, setting }) => [reads, tool, setting]).sort((a, b) => (String(a) < String(b) ? -1 : 1)))).digest("hex").slice(0, 12)
const appsFor = async (c: Reader, userId: string) =>
  [...new Set([...await mcpHeld(userId, "app", c), ...(await mcpHeld(userId, "admin", c)).filter((p) => p.startsWith("auth:")),
    ...(await c.query<{ app: string }>(`select distinct app||':' app from mcp_setting where user_id=$1`, [userId])).rows.map((r) => r.app)])]

/** A group to ask or block replaces its exceptions: an exception that asked or blocked takes the group's choice instead of going,
 *  since its action may have moved to the other group, where only that row still holds it. A group to allow lifts only what it
 *  names: its rule and its allows go, a single row that asks or blocks stays unless `shown` names it; without `shown` (an older
 *  console restoring the defaults) the whole group goes (P12). */
export async function saveSettings(c: Reader, userId: string, app: string, changes: Pick<Change, "tool" | "reads" | "to" | "shown">[]) {
  for (const { tool, reads, to, shown } of changes) {
    if (!tool) {
      await c.query(`delete from mcp_setting where user_id=$1 and app=$2 and reads=$3 and ($4 or tool='' or setting='allow')`, [userId, app, reads, to === "allow" && shown === undefined])
      // Never for allow: the rows that stay are rows that ask or block.
      if (to !== "allow") await c.query(`update mcp_setting set setting=$4,at=clock_timestamp() where user_id=$1 and app=$2 and reads=$3`, [userId, app, reads, to])
    }
    const names = tool || to !== "allow" ? [tool] : shown ?? []
    if (names.length) {
      await c.query(`delete from mcp_setting where user_id=$1 and app=$2 and reads<>$3 and tool<>'' and tool=any($4)`, [userId, app, reads, names])
      await c.query(`insert into mcp_setting(user_id,app,reads,tool,setting) select $1,$2,$3,unnest($4::text[]),$5
        on conflict (user_id,app,reads,tool) do update set setting=excluded.setting,at=clock_timestamp()`, [userId, app, reads, names, to])
    }
    await writeAudit(c, `user:${userId}`, "mcp.ask_changed", { userId, app, ...(tool && { operation: tool }), reads, setting: to, ask: to !== "allow" })
  }
  if ((await c.query(`select 1 from mcp_setting where user_id=$1 and tool<>'' offset 1000 limit 1`, [userId])).rowCount) return refuse(409, "too_many_settings")
}

export const listAsks = (s: Session) => readSnapshot(async (c) => {
  const { rows } = await c.query<Saved & { app: string }>(`select app,tool,reads,setting from mcp_setting where user_id=$1 order by app,tool`, [s.user.id])
  return Response.json((await appsOf(c, await appsFor(c, s.user.id))).map((a) => {
    const choices = rows.filter((r) => r.app === a.app).map(({ tool, reads, setting }) => ({ tool, reads, setting }))
    const every = choices.some((r) => !r.reads && !r.tool)
    // For the older console, where turning "every change" off restores the defaults: what is kept below it is not a choice there.
    return { ...a, version: versionOf(choices), choices, every,
      settings: every ? [] : choices.filter((r) => !r.reads && r.tool).map(({ tool, setting }) => ({ tool, ask: setting !== "allow" })) }
  }), { headers: noStore })
})

export async function changeAsk(s: Session, r: Request, app: string) {
  let b: Record<string, unknown> | null = null
  try { b = JSON.parse((await boundedBody(r, 64 * 1024)).toString("utf8")) } catch (e) { if (e instanceof ManifestError) throw e }
  const { method, code, ...rest } = b && typeof b === "object" ? b : {}
  const parsed = Save.safeParse(rest).data ?? refuse(400, "invalid_request")
  const changes: Change[] = parsed.changes
  const version = parsed.version
  if (!App.safeParse(app).success || changes.some((x, i) => (x.shown && (x.tool || x.to !== "allow")) || (x.always && !x.shown) || changes.slice(0,i).some((y) =>
    (x.tool && x.tool === y.tool) || (x.reads === y.reads && (!x.tool || !y.tool))))) return refuse(400, "invalid_request")
  const userId = s.user.id, cookies: string[] = []
  const current = async (c: Reader) => {
    if (!(await appsFor(c, userId)).some((p) => p.startsWith(`${app}:`))) return refuse(404, "not_found")
    const rows = await settings(c, userId, app), permissions = new Set<string>()
    // The page sends the version of the rows it showed; anything else is a different list than the one the person chose on.
    if (version !== undefined && version !== versionOf(rows)) return refuse(409, "setting_changed")
    let locked = false
    for (const { reads, tool, from, to } of changes) {
      const group = rows.filter((r) => r.reads === reads)
      if ((group.find((r) => r.tool === tool)?.setting ?? null) !== from) return refuse(409, "setting_changed")
      if (to === "allow" || (to === "ask" && rows.some((r) => r.setting === "block" && (tool ? r.tool === tool || (!r.tool && r.reads === reads) : r.reads === reads)))) locked = true
      if (app === "auth") {
        const tools = tool ? [adminTool(tool)] : Object.values(TOOLS).filter((t) => !!t.reads === reads)
        for (const t of tools) {
          if (!t || !!t.reads !== reads || (tool && !reads && to === "allow")) return refuse(400, "invalid_request")
          permissions.add(t.permission)
        }
      }
    }
    if (app !== "auth") for (const p of await mcpHeld(userId, "app", c)) if (p.startsWith(`${app}:`)) permissions.add(p)
    return { locked, held: permissions.size ? [...permissions] : [`${app}:*`] }
  }
  return asActor({ actor: `user:${userId}`, userId, op: "mcp.ask.change" }, async () => {
    const before = await readSnapshot(current)
    // The app's own word on what may run comes before any proof: with nothing connected, no code and no attempt is spent and
    // nothing is saved, and a group is never loosened on an empty or failed list.
    if (changes.some((x) => x.to === "allow")) {
      const { connected, error, tools } = await (await askTools(s, app, r.signal)).json() as { connected: boolean; error: string | null; tools: { tool: string; kind: Asks; kinds?: Asks[] }[] }
      if (!connected) return refuse(409, "app_not_connected")
      if (error) return refuse(503, error)
      // Never trust a browser's classification of a tool. An action seen differently by two connections counts in each group
      // it was seen in (P16), and one that always asks on a connection is never allowed in that group.
      for (const x of changes) if (x.to === "allow") {
        const allowed = (name: string) => tools.some((t) => t.tool === name && kindIn(t, x.reads) !== null && kindIn(t, x.reads) !== "always")
        // With a version, an action the app no longer lets the person allow is a change of the rows, not a malformed request:
        // the page reads again and drops a draft that can never be saved. Without one, 400 as before.
        const gone = () => version === undefined ? refuse(400, "invalid_request") : refuse(409, "setting_changed")
        if (x.tool && !allowed(x.tool)) return gone()
        const named = x.shown ?? [], always = x.always ?? []
        if (x.shown) {
          x.shown = [...new Set(x.shown.filter(allowed))]
          if (!x.shown.length) return gone()
        } else if (!x.tool && !tools.length) return refuse(400, "invalid_request")
        // A group allow must name every action of its group, or a block over an unnamed one would go with the group's rule, unseen.
        // What always asks is named apart, in `always`: such a name is never an allow, also not when the app lets it run meanwhile.
        if (version !== undefined && !x.tool && tools.some((t) => {
          const k = kindIn(t, x.reads)
          return k !== null && !named.includes(t.tool) && !(k === "always" && always.includes(t.tool))
        })) return refuse(409, "setting_changed")
      }
    }
    const verify = await stepUp(userId, s.session.id, before.held, { request: r, body: { method, code }, cookies, locked: before.locked }, async () => true)
    // No app request while holding the access lock.
    let choices: { tool: string; reads: boolean; setting: Choice }[] = []
    await transaction(async (c) => {
      await verify(c, await current(c))
      await saveSettings(c, userId, app, changes)
      // The rows stored now, so the page shows what a save did without a second read or a copy of these rules.
      choices = (await settings(c, userId, app)).map(({ tool, reads, setting }) => ({ tool, reads, setting }))
    })
    return Response.json({ ok: true, choices, version: versionOf(choices) }, { headers: { ...noStore, ...(cookies[0] && { "set-cookie": cookies[0] }) } })
  })
}

/** POST /v1/mcp/asks/:app: the app's actions with their kind, asked through the person's own connections (rule P16). It waits for a
 *  place like any agent request, and stops when the browser that asked leaves (`signal`).
 *  ponytail: the five newest that reach the app. What an older one says differently does not show. */
export async function askTools(s: Session, app: string, signal?: AbortSignal) {
  if (!App.safeParse(app).success) return refuse(404, "not_found")
  if (!(await readSnapshot((c) => appsFor(c, s.user.id))).some((p) => p.startsWith(`${app}:`))) return refuse(404, "not_found")
  if (app === "auth") {
    const held = await mcpHeld(s.user.id, "admin", pool)
    return Response.json({ connected: true, error: null, tools: Object.entries(TOOLS).filter(([, t]) => held.includes(t.permission))
      .map(([tool, t]) => ({ tool, title: t.description, kind: t.reads ? "reads" : "always" })) }, { headers: noStore })
  }
  const userId = s.user.id, tools = new Map<string, { tool: string; title: string; kind: Asks; kinds?: Asks[] }>()
  const { rows } = await pool.query<{ code: string; client_id: string }>(`select m.code_identifier code,m.client_id from mcp_connection m join "oauthClient" cl on cl."clientId"=m.client_id
    where m.user_id=$1 and cl.metadata->>'noovMcpClient'='app' and not coalesce(cl.disabled,false) and ${mcpInSession} and ${mcpSignedIn}
      and exists (select 1 from unnest(m.permissions) p where starts_with(p,$2)) order by m.created_at desc,m.id limit 50`, [userId, `${app}:`])
  let reached = 0, error: string | null = null
  await asActor({ actor: `user:${userId}`, userId, op: "mcp.ask.tools" }, async () => {
    for (const m of rows) {
      if (reached === 5) break
      const token = { userId, code: m.code, clientId: m.client_id, exp: Math.floor(Date.now() / 1000) + 60 }
      let asked = false
      const open = async () => ({ ...await openApp(token, app, false, null), sent: () => { asked = true } })
      try {
        for (const t of await toolsOf(userId, app, open, signal)) {
          const known = tools.get(t.tool)
          if (!known) { tools.set(t.tool, t); continue }
          // One optional field for an older console: the joined kind stays as before, and `kinds` says every kind seen.
          const kinds = [...new Set([...(known.kinds ?? [known.kind]), t.kind])].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))
          tools.set(t.tool, { ...known, kind: joined(known.kind, t.kind), ...(kinds.length > 1 && { kinds }) })
        }
      } catch (e) {
        const code = e instanceof ManifestError ? e.code : "unavailable"
        if (!asked && (code === "not_connected" || code === "no_permission")) continue
        error = code
        if (code === "busy" || code === "cancelled") break
        if (!asked && code !== "rate_limited") {
          if (!reached) throw e
          break
        }
      } finally {
        if (asked) reached++ // one per connection, even if the browser left during the first page
      }
    }
    if (reached) await writeAudit(pool, `user:${userId}`, "mcp.actions_read", { userId, app, status: error ?? "ok" })
  })
  if (!reached && error) return refuse(error === "busy" ? 503 : error === "cancelled" ? 499 : 429, error)
  return Response.json({ connected: reached > 0, error, tools: [...tools.values()] }, { headers: noStore })
}

/** For the page that connects an agent: the apps with a change that runs only because the person said so. A read allowed by
 *  choice says nothing about changes. */
export const appsUnasked = async (c: Reader, userId: string) =>
  (await c.query<{ app: string }>(`select distinct app from mcp_setting where user_id=$1 and setting='allow' and not reads order by app`, [userId])).rows.map((r) => r.app)
