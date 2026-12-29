// Destructive calls an agent asks for and its own person approves in the browser (contract/designs/mcp-gateway.md, Proposals).
// `running` is committed before anything is sent and only one request can make that change, so a call runs at most once.
import { createHmac, randomUUID } from "node:crypto"
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto"
import { ManifestError } from "./acl.ts"
import { writeAudit } from "./audit-write.ts"
import { asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { boundedBody, stepUp, transaction } from "./engine.ts"
import { mcpConnection, mcpSignedIn, type McpToken } from "./guards.ts"
import { MCP_RESOURCE } from "./mcp-resource.ts"
import { derivedKey, origin } from "./keys.ts"
import { appsOf } from "./mcp-apps.ts"
import { decide, callHash, saveSettings, sentMark, settings } from "./mcp-ask.ts"

const refuse = (status: number, code: string): never => { throw new ManifestError(status, code) }
const noStore = { "cache-control": "no-store" }
const key = () => derivedKey("mcp-proposals")
const seal = (data: string) => symmetricEncrypt({ key: key(), data }), unseal = (data: string) => symmetricDecrypt({ key: key(), data })
const PER_CONNECTION = 5, PER_PERSON = 10

type Status = "open" | "running" | "done" | "failed" | "unknown" | "not_sent" | "tool_changed" | "denied" | "expired" | "cancelled"
type Row = {
  id: string; user_id: string; connection_id: string; code_identifier: string; client_id: string; client_name: string | null
  app: string; app_name: string; tool: string; title: string; definition: string; call_hash: string; digest: string; arguments: string | null; result: string | null
  reads: boolean; locked: boolean; status: Status; created_at: Date; expires_at: Date; finished_at: Date | null
}
/** What a person says yes to. The end time is in it, so nothing about a stored proposal can move after it was shown. Keyed, like the
 *  call's own hash: it outlives the arguments, which can be short enough to guess from a plain one. */
const digestOf = (p: Pick<Row, "id" | "user_id" | "connection_id" | "code_identifier" | "client_id" | "app" | "tool" | "definition">, args: string, expires: Date) =>
  createHmac("sha256", key()).update(JSON.stringify([p.id, p.user_id, p.connection_id, p.code_identifier, p.client_id, p.app, p.tool, p.definition, args, expires.toISOString()])).digest("hex")

const as = (p: Pick<Row, "client_id" | "client_name" | "tool">) => ({ mcp: { client: p.client_id, name: p.client_name, tool: p.tool } })
const record = (c: Reader, p: Pick<Row, "user_id" | "app" | "tool" | "client_id" | "client_name">, event: "proposed" | "approved" | "denied" | "expired" | "cancelled" | "outcome", status?: Status) =>
  asActor({ actor: `user:${p.user_id}`, userId: p.user_id, op: `mcp.proposal.${event}`, ...as(p) },
    () => writeAudit(c, `user:${p.user_id}`, `mcp.${event}`, { userId: p.user_id, app: p.app, operation: p.tool, ...(status && { status }) }))
/** The one way a proposal ends. False when another request ended it first. The arguments go, except when nobody knows whether it
 *  happened: the person has to check that in the app, and needs to see what was asked. */
async function end(c: Reader, p: Row, from: "open" | "running", status: Status, result: string | null = null) {
  const { rowCount } = await c.query(`update mcp_proposal set status=$3,arguments=case when $3='unknown' then arguments end,result=$4,finished_at=clock_timestamp() where id=$1 and status=$2`, [p.id, from, status, result])
  if (!rowCount) return false
  // The same call, asked again with a yes, ran: that settles one that got lost before (rule P13). A failure says nothing about it.
  if (status === "done" && !p.reads) await c.query(`delete from verification where identifier=$1`, [sentMark(p.call_hash)])
  await record(c, p, from === "running" ? "outcome" : status as "denied" | "expired" | "cancelled", from === "running" ? status : undefined)
  return true
}
/** Rule 6 for a request that has no token of its own: the same live connection, person and app as when it was proposed. Gives
 *  what the call would carry in that app, granted and still held; nothing when it may not be sent. */
async function stillAllowed(c: Reader, p: Row): Promise<string[]> {
  const { rows: [m] } = await c.query(`select 1 from mcp_connection where id=$1 and code_identifier=$2 and user_id=$3`, [p.connection_id, p.code_identifier, p.user_id])
  const live = m ? await mcpConnection(c, tokenOf(p)) : null
  if (live?.kind !== "app" || !(await appsOf(c, live.permissions)).some((a) => a.app === p.app)) return []
  if (decide(await settings(c, p.user_id, p.app), p.tool, p.reads ? "reads" : "runs") === "block") return []
  return live.permissions.filter((x) => x.startsWith(`${p.app}:`))
}
/** The same before a proposal is ended for it. Null = the agent is renewing its token right now: the old one is spent just before the
 *  new one is there, so for a moment nothing looks connected. A token that was never exchanged for a new one means that this is over. */
async function allowedOrRenewing(c: Reader, p: Row): Promise<string[] | null> {
  const held = await stillAllowed(c, p)
  if (held.length) return held
  const { rows: [t] } = await c.query<{ renewing: boolean | null }>(`select bool_or("rotatedAt">clock_timestamp()-interval '10 seconds') and not bool_or("rotatedAt" is null) renewing from "oauthRefreshToken"
    where "authorizationCodeId"=$1 and "userId"=$2 and "clientId"=$3`, [p.code_identifier, p.user_id, p.client_id])
  return t!.renewing ? null : stillAllowed(c, p) // once more: the new token can have come between the two reads
}
/** Good for a minute, and only inside Auth: it stands for the connection, and is never signed or sent. */
const tokenOf = (p: Row): McpToken => ({ userId: p.user_id, clientId: p.client_id, exp: Math.floor(Date.now() / 1000) + 60, code: p.code_identifier })

/** Rule P1, for the agent: the proposal for exactly this call that is open or on its way, or a new one. */
export async function propose(token: McpToken, call: { app: string; tool: string; title: string; definition: string; args: string; locked: boolean; reads: boolean }) {
  const sealed = await seal(call.args)
  const found = await transaction(async (c) => {
    const live = await mcpConnection(c, token)
    if (live?.kind !== "app") return refuse(401, "not_connected")
    const app = (await appsOf(c, live.permissions)).find((a) => a.app === call.app) ?? refuse(403, "no_permission")
    if (decide(await settings(c, token.userId, call.app), call.tool, call.reads ? "reads" : "runs") === "block") return refuse(403, "blocked")
    const { rows: [m] } = await c.query<{ id: string; code_identifier: string }>(`select id,code_identifier from mcp_connection where user_id=$1 and code_identifier=$2 and client_id=$3`, [token.userId, token.code, token.clientId])
    const hash = callHash(m!.code_identifier, call.app, call.tool, call.args)
    const { rows: [open] } = await c.query<Row>(`select * from mcp_proposal where connection_id=$1 and call_hash=$2 and status in ('open','running')`, [m!.id, hash])
    const late = open !== undefined && open.expires_at.getTime() <= Date.now()
    if (open && (open.status === "running" || (!late && open.definition === call.definition))) return open
    if (open) await end(c, open, "open", late ? "expired" : "cancelled") // cancelled: the app changed the tool since
    // A no counts for a while, so that asking again and again does not wear the person down.
    if ((await c.query(`select 1 from mcp_proposal where user_id=$3 and connection_id=$1 and call_hash=$2 and status='denied' and finished_at>clock_timestamp()-interval '15 minutes'`, [m!.id, hash, token.userId])).rowCount) return refuse(409, "denied_recently")
    const { rows: [n] } = await c.query<{ mine: number; all: number }>(`select count(*) filter (where connection_id=$2)::int mine,count(*)::int "all" from mcp_proposal
      where user_id=$1 and status='open' and expires_at>clock_timestamp()`, [token.userId, m!.id])
    if (n!.mine >= PER_CONNECTION || n!.all >= PER_PERSON) return refuse(429, "too_many_proposals")
    const p = { id: randomUUID(), user_id: token.userId, connection_id: m!.id, code_identifier: m!.code_identifier, client_id: token.clientId, client_name: live.name,
      app: call.app, app_name: app.name, tool: call.tool, title: call.title || call.tool, definition: call.definition }
    const expires = new Date(Date.now() + 15 * 60_000)
    const { rows: [made] } = await c.query<Row>(`insert into mcp_proposal(id,user_id,connection_id,code_identifier,client_id,client_name,app,app_name,tool,title,definition,call_hash,digest,arguments,expires_at,locked,reads)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`, [...Object.values(p), hash, digestOf(p, call.args, expires), sealed, expires, call.locked, call.reads])
    await record(c, p, "proposed")
    return made!
  })
  return { status: found.status === "running" ? "running" : "waiting_for_approval", proposal: found.id, approve_at: `${origin}/approvals?id=${found.id}`, expires_at: found.expires_at.toISOString() }
}

/** Rule P7, for the agent: how it ended, on the connection that asked and nowhere else. */
export async function proposalOutcome(token: McpToken, id: string) {
  // Live state once more, with the row: access can end while this waits for its turn.
  const { p, held } = await readSnapshot(async (c) => {
    const live = await mcpConnection(c, token) ?? refuse(401, "not_connected")
    const p = (await c.query<Row>(`select p.* from mcp_proposal p join mcp_connection m on m.id=p.connection_id and m.code_identifier=p.code_identifier
      where p.id=$1 and m.user_id=$2 and m.code_identifier=$3 and m.client_id=$4`, [id, token.userId, token.code, token.clientId])).rows[0] ?? refuse(404, "not_found")
    return { p, held: (await appsOf(c, live.permissions)).some((a) => a.app === p.app) }
  })
  const status = p.status === "open" && p.expires_at.getTime() <= Date.now() ? "expired" : p.status
  return { app: { app: p.app, name: p.app_name }, status, result: held && p.result ? await unseal(p.result) : null }
}

type Session = { user: { id: string }; session: { id: string } }
const mine = async (c: Reader, s: Session, id: string, lock = false) =>
  (await c.query<Row>(`select * from mcp_proposal where id=$1 and user_id=$2${lock ? " for update" : ""}`, [id, s.user.id])).rows[0] ?? refuse(404, "not_found")
const isOpen = (p: Row, digest: unknown) => {
  if (p.status !== "open" || p.expires_at.getTime() <= Date.now()) return refuse(409, "proposal_closed")
  if (digest !== p.digest) return refuse(409, "proposal_changed")
}
/** Rule P15: "don't ask again" is not there for a tool that always asks, nor while every change asks. */
const canRemember = async (c: Reader, p: Row) => !p.locked && !(await settings(c, p.user_id, p.app)).some((r) => !r.tool && r.reads === p.reads || r.tool === p.tool && r.setting === "block")
/** GET /v1/mcp/proposals: this person's own, 30 days. At most 200, but never without one that waits or whose outcome is unknown. Arguments while it can still be decided, and when its outcome is unknown. */
export const listProposals = async (s: Session) => {
  const { rows } = await pool.query<Row & { every: boolean }>(`select p.*,exists(select 1 from mcp_setting a where a.user_id=$1 and a.app=p.app and ((a.tool='' and a.reads=p.reads) or (a.tool=p.tool and a.setting='block'))) every from (select * from mcp_proposal where user_id=$1 and created_at>now()-interval '30 days'
    order by status in ('open','running','unknown') desc,created_at desc,id limit 200) p order by created_at desc,id`, [s.user.id])
  return Response.json(await Promise.all(rows.map(async (p) => {
    const status = p.status === "open" && p.expires_at.getTime() <= Date.now() ? "expired" : p.status
    return { id: p.id, app: p.app, app_name: p.app_name, tool: p.tool, title: p.title, agent: p.client_name, status, created_at: p.created_at, expires_at: p.expires_at, finished_at: p.finished_at,
      locked: p.locked, ...(status === "open" && { digest: p.digest, can_remember: !p.locked && !p.every }), ...((status === "open" || status === "unknown") && { arguments: await unseal(p.arguments!) }) }
  })), { headers: noStore })
}

/** Sends one approved call. Answers "tool_changed" without sending anything when the app's tool is no longer the one shown. */
export type Runner = (token: McpToken, p: { app: string; tool: string; definition: string; args: string; reads?: boolean }) => Promise<{ status: "done" | "failed" | "not_sent" | "tool_changed"; result: string | null }>

/** POST /v1/mcp/proposals/:id, {decision, digest} and for a yes {method, code}, with `remember: true` to not be asked again. */
export async function decideProposal(s: Session, r: Request, id: string, run: Runner) {
  let b: Record<string, unknown> | null = null
  try { b = JSON.parse((await boundedBody(r, 16 * 1024)).toString("utf8")) } catch (e) { if (e instanceof ManifestError) throw e }
  if (!b || typeof b !== "object" || Object.keys(b).some((k) => !["decision", "digest", "method", "code", "remember"].includes(k)) || (b.decision !== "approve" && (b.decision !== "deny" || b.remember !== undefined))) return refuse(400, "invalid_request")
  const { digest, remember } = b, userId = s.user.id, actor = { actor: `user:${userId}`, userId, op: "mcp.proposal.decide" }
  if (b.decision === "deny") {
    await asActor(actor, () => transaction(async (c) => { const p = await mine(c, s, id, true); isOpen(p, digest); await end(c, p, "open", "denied") }))
    return Response.json({ status: "denied" }, { headers: noStore })
  }
  if (remember !== undefined && remember !== true) return refuse(400, "invalid_request")
  const cookies: string[] = []
  const { carried, locked } = await readSnapshot(async (c) => {
    const p = await mine(c, s, id)
    isOpen(p, digest)
    if (remember && !await canRemember(c, p)) return refuse(409, "always_asks")
    return { carried: await allowedOrRenewing(c, p) ?? refuse(503, "agent_renewing"), locked: p.locked }
  })
  // No access means cancellation below. A plain approval still has a session check to run under the lock.
  const verify = !carried.length ? undefined : await asActor(actor, () => stepUp(userId, s.session.id, carried, { request: r, body: b!, cookies, locked }, async () => true))
  const approved = await asActor(actor, () => transaction(async (c) => {
    const p = await mine(c, s, id, true)
    isOpen(p, digest)
    const args = await unseal(p.arguments!)
    if (digestOf(p, args, p.expires_at) !== p.digest) return refuse(409, "proposal_changed")
    const held = await allowedOrRenewing(c, p) ?? refuse(503, "agent_renewing") // the proof is not spent, and the person tries again
    if (!held.length) {
      await end(c, p, "open", "cancelled")
      return null // returned, so the end is kept
    }
    if (remember && !await canRemember(c, p)) return refuse(409, "always_asks")
    await (verify ?? refuse(503, "agent_renewing"))(c, { held, locked: p.locked }) // its access came back just now
    await c.query(`update mcp_proposal set status='running',decided_at=clock_timestamp() where id=$1`, [id])
    await record(c, p, "approved")
    return { p, args, before: (await settings(c, userId, p.app)).find((r) => r.tool === p.tool) }
  }))
  if (!approved) return refuse(409, "proposal_cancelled")
  const { p, args, before } = approved
  // From here it may have happened: whatever is not a clear answer is `unknown`, and nothing sends it again.
  const { status, result } = await run(tokenOf(p), { app: p.app, tool: p.tool, definition: p.definition, args, reads: p.reads }).catch((e) => {
    console.error("mcp proposal outcome unknown", e instanceof Error ? e.name : "unknown")
    return { status: "unknown" as const, result: null }
  })
  const kept = result === null ? null : await seal(result)
  // Not ours to end any more: the sweep gave up on it, and what it wrote is what everybody reads.
  const ended = await asActor(actor, () => transaction((c) => end(c, p, "running", status, kept))), shown = ended ? status : "unknown"
  const headers = { ...noStore, ...(cookies[0] && { "set-cookie": cookies[0] }) }
  if (!remember) return Response.json({ status: shown }, { headers })
  // On its own, so that it can never undo the record above. Only when it was sent, so for the version of the tool the person saw, and not over what they
  // chose on another page meanwhile, also when that is what it was before, or when every change asks since.
  const remembered = status !== "tool_changed" && status !== "not_sent" && await asActor(actor, () => transaction(async (c) => {
    const now = (await settings(c, userId, p.app)).find((r) => r.tool === p.tool)
    if (now?.setting === "allow" && now.reads === p.reads) return true // already so, nothing to record
    if (now?.at !== before?.at || !await canRemember(c, p)) return false
    await saveSettings(c, userId, p.app, [{ tool: p.tool, reads: p.reads, to: "allow" }])
    return true
  })).catch((e) => { console.error("mcp choice not saved", e instanceof Error ? e.name : "unknown"); return false })
  return Response.json({ status: shown, remembered }, { headers })
}

/** Rules P5, P6 and P8: ends what ran out or lost its connection or permission, gives up on answers that never came, forgets results. */
export async function sweepProposals() {
  // ponytail: every open one, each under the access lock. Above 200 at once the newest wait until older ones end, 15 minutes at most.
  const { rows } = await pool.query<{ id: string }>(`select id from mcp_proposal where status='open'
    or (status='running' and decided_at<clock_timestamp()-interval '2 minutes') order by created_at limit 200`)
  for (const { id } of rows) await asActor({ actor: "system:mcp", op: "mcp.proposal.sweep" }, () => transaction(async (c) => {
    const { rows: [p] } = await c.query<Row & { late: boolean }>(`select *,decided_at<clock_timestamp()-interval '2 minutes' late from mcp_proposal where id=$1 for update`, [id])
    if (p?.status === "running" && p.late) await end(c, p, "running", "unknown")
    else if (p?.status === "open") {
      if (p.expires_at.getTime() <= Date.now()) await end(c, p, "open", "expired")
      // A server with MCP switched off knows no connection, so it cannot tell: next to one that has it on, it would end them all.
      else if (MCP_RESOURCE && (await allowedOrRenewing(c, p))?.length === 0) await end(c, p, "open", "cancelled")
    }
  }))
  await pool.query(`update mcp_proposal set result=null where result is not null and finished_at<clock_timestamp()-interval '15 minutes'`)
  await pool.query(`delete from mcp_proposal where created_at<now()-interval '30 days' and status not in ('open','running')`)
  await pool.query(`delete from verification where starts_with(identifier,$1) and "expiresAt"<=clock_timestamp()`, [sentMark("")])
  // Rule 18: no session takes an app agent's connection along, so one whose tokens ran out goes here. Not one that is being made or
  // renewed: for a moment those have no working token either.
  await pool.query(`delete from mcp_connection m where m.session_id is null and m.created_at<clock_timestamp()-interval '1 hour' and not ${mcpSignedIn}
    and not exists (select 1 from "oauthRefreshToken" t where t."authorizationCodeId"=m.code_identifier and greatest(t."createdAt",t."rotatedAt")>clock_timestamp()-interval '10 minutes')`)
}
