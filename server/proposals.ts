// Destructive calls an agent asks for and its own person approves in the browser (contract/designs/mcp-gateway.md, Proposals).
// `running` is committed before anything is sent and only one request can make that change, so a call runs at most once.
import { createHmac, randomUUID } from "node:crypto"
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto"
import { needsStrong } from "../shared/step-up.ts"
import { adminTool, describeChange, proofFor, keyHash } from "./admin-tools.ts"
import { ManifestError } from "./acl.ts"
import { writeAudit } from "./audit-write.ts"
import { asActor, pool, readSnapshot, type Actor, type Reader } from "./db.ts"
import { boundedBody, stepUp, transaction } from "./engine.ts"
import { mcpConnection, mcpSignedIn, type McpToken } from "./guards.ts"
import { MCP_ADMIN_TOOLS, MCP_RESOURCE } from "./mcp-resource.ts"
import { derivedKey, origin } from "./keys.ts"
import { appsOf } from "./mcp-apps.ts"
import { policy, callHash, saveSettings, sentMark, settings } from "./mcp-ask.ts"

const refuse = (status: number, code: string): never => { throw new ManifestError(status, code) }
const noStore = { "cache-control": "no-store" }
const key = () => derivedKey("mcp-proposals")
const seal = (data: string) => symmetricEncrypt({ key: key(), data }), unseal = (data: string) => symmetricDecrypt({ key: key(), data })
const PER_CONNECTION = 5, PER_PERSON = 10

type Status = "open" | "running" | "done" | "failed" | "unknown" | "not_sent" | "tool_changed" | "denied" | "expired" | "cancelled"
type Row = {
  id: string; user_id: string; connection_id: string; code_identifier: string; client_id: string; client_name: string | null
  app: string; app_name: string; tool: string; title: string; definition: string; call_hash: string; digest: string; arguments: string | null; result: string | null
  kind: "app" | "admin"; critical: boolean | null; irreversible: boolean | null; locked: boolean; proof: "plain" | "window" | null; facts: string | null; reason: string | null
  reads: boolean; status: Status; created_at: Date; expires_at: Date; finished_at: Date | null
}
/** What a person says yes to. The end time is in it, so nothing about a stored proposal can move after it was shown. Keyed, like the
 *  call's own hash: it outlives the arguments, which can be short enough to guess from a plain one. */
const digestOf = (p: Pick<Row, "id" | "user_id" | "connection_id" | "code_identifier" | "client_id" | "app" | "tool" | "definition" | "kind" | "reads" | "critical" | "irreversible" | "proof" | "title" | "app_name" | "client_name">, args: string, expires: Date, facts: string | null, reason?: string | null) =>
  createHmac("sha256", key()).update(JSON.stringify([p.id, p.user_id, p.connection_id, p.code_identifier, p.client_id, p.app, p.tool, p.definition, p.kind, p.reads, p.critical, p.irreversible, p.proof, p.title, p.app_name, p.client_name, facts, args, expires.toISOString(), ...(reason == null ? [] : [reason])])).digest("hex")

const as = (p: Pick<Row, "client_id" | "client_name" | "tool">) => ({ mcp: { client: p.client_id, name: p.client_name, tool: p.tool } })
const record = (c: Reader, p: Pick<Row, "user_id" | "app" | "tool" | "client_id" | "client_name">, event: "proposed" | "approved" | "denied" | "expired" | "cancelled" | "outcome", status?: Status) =>
  asActor({ actor: `user:${p.user_id}`, userId: p.user_id, op: `mcp.proposal.${event}`, ...as(p) },
    () => writeAudit(c, `user:${p.user_id}`, `mcp.${event}`, { userId: p.user_id, app: p.app, operation: p.tool, ...(status && { status }) }))
/** The one way a proposal ends. False when another request ended it first. The arguments go, except when nobody knows whether it
 *  happened: the person has to check that in the app, and needs to see what was asked. */
async function end(c: Reader, p: Row, from: "open" | "running", status: Status, result: string | null = null) {
  const { rowCount } = await c.query(`update mcp_proposal set status=$3,facts=null,arguments=case when $3='unknown' then arguments end,reason=case when $3='unknown' then reason end,result=$4,finished_at=clock_timestamp() where id=$1 and status=$2`, [p.id, from, status, result])
  if (!rowCount) return false
  // The same call, asked again with a yes, ran: that settles one that got lost before (rule P13). A failure says nothing about it.
  if (status === "done" && !p.reads) await c.query(`delete from verification where identifier=$1`, [sentMark(p.call_hash)])
  if (from === "running" || status === "done" || status === "failed") await record(c, p, "outcome", status)
  else await record(c, p, status as "denied" | "expired" | "cancelled")
  return true
}
/** Rule 6 for a request that has no token of its own: the same live connection, person and app as when it was proposed. Gives
 *  what the call would carry in that app, granted and still held; nothing when it may not be sent. */
const denied = { held: [] as string[], asks: [] as string[], canRemember: false }
async function stillAllowed(c: Reader, p: Row) {
  const { rows: [m] } = await c.query(`select 1 from mcp_connection where id=$1 and code_identifier=$2 and user_id=$3`, [p.connection_id, p.code_identifier, p.user_id])
  const live = m ? await mcpConnection(c, tokenOf(p)) : null
  if (!live || live.kind !== p.kind) return denied
  const admin = p.kind === "admin" ? adminTool(p.tool) : undefined
  if (p.kind === "admin" && (!admin || !live.permissions.includes(admin.permission) || !!admin.reads !== p.reads)) return denied
  if (!admin && !live.permissions.some((x) => x.startsWith(`${p.app}:`))) return denied
  const decision = (await policy(c, p.user_id, p.app, live.entries))(p.tool, p.reads ? "reads" : (p.critical ?? p.locked) ? "always" : "runs")
  if (decision.choice === "block") return denied
  return { held: admin ? [admin.permission] : [...new Set(decision.kept.flatMap((e) => e.permissions))],
    asks: decision.asks, canRemember: decision.canRemember }
}
/** Null during renewal: the old token is spent just before the next one exists. */
async function allowedOrRenewing(c: Reader, p: Row) {
  const access = await stillAllowed(c, p)
  if (access.held.length) return access
  const { rows: [t] } = await c.query<{ renewing: boolean | null }>(`select bool_or("rotatedAt">clock_timestamp()-interval '10 seconds') and not bool_or("rotatedAt" is null) renewing from "oauthRefreshToken"
    where "authorizationCodeId"=$1 and "userId"=$2 and "clientId"=$3`, [p.code_identifier, p.user_id, p.client_id])
  return t!.renewing ? null : stillAllowed(c, p) // the new token can have come between the two reads
}
/** Good for a minute, and only inside Auth: it stands for the connection, and is never signed or sent. */
const tokenOf = (p: Row): McpToken => ({ userId: p.user_id, clientId: p.client_id, exp: Math.floor(Date.now() / 1000) + 60, code: p.code_identifier })

/** Rule P1, for the agent: the proposal for exactly this call that is open or on its way, or a new one. */
export async function propose(token: McpToken, call: { app: string; tool: string; title: string; definition: string; args: string; reason?: string; locked: boolean; reads: boolean }) {
  return transaction(async (c) => {
    const live = await mcpConnection(c, token)
    if (live?.kind !== "app") return refuse(401, "not_connected")
    const app = (await appsOf(c, live.permissions)).find((a) => a.app === call.app) ?? refuse(403, "no_permission")
    const decision = (await policy(c, token.userId, call.app, live.entries))(call.tool, call.reads ? "reads" : call.locked ? "always" : "runs")
    if (decision.choice === "block") return refuse(403, "blocked")
    return store(c, token, live.name, { ...call, kind: "app", app_name: app.name, critical: call.locked, irreversible: call.locked,
      proof: call.locked ? "window" : "plain", facts: null })
  })
}

export async function proposeAdmin(c: Reader, token: McpToken, client: string | null, name: string, args: Record<string, unknown>, reason?: string) {
  const tool = adminTool(name) ?? refuse(404, "unknown_tool")
  const facts = JSON.stringify(await describeChange(c, name, args))
  return store(c, token, client, { kind: "admin", app: "auth", app_name: "Noovoleum Auth", tool: name, title: tool.description,
    reads: !!tool.reads, critical: !tool.reads, irreversible: false, proof: proofFor(tool, args), definition: tool.permission,
    args: JSON.stringify(args), facts, reason, keyHash: name === "app_register" ? keyHash(String(args.secret_key)) : undefined })
}

type Call = Pick<Row, "kind" | "app" | "app_name" | "tool" | "title" | "definition" | "reads" | "critical" | "irreversible" | "proof" | "facts"> & { args: string; reason?: string; keyHash?: string }
async function store(c: Reader, token: McpToken, client: string | null, call: Call) {
  const ttl = call.kind === "admin" ? 1440 : 15
  const found = await findOrMake()
  return { status: found.status === "running" ? "running" : "waiting_for_approval", proposal: found.id, approve_at: `${origin}/approvals?id=${found.id}`, expires_at: found.expires_at.toISOString() }

  async function findOrMake() {
    const { rows: [m] } = await c.query<{ id: string; code_identifier: string }>(`select id,code_identifier from mcp_connection where user_id=$1 and code_identifier=$2 and client_id=$3`, [token.userId, token.code, token.clientId])
    if (!m) return refuse(401, "not_connected")
    // A registration's key is not part of what is asked: the same app, address, callbacks and registry is the same call, so a
    // second key gets the open request back unchanged, and a no still counts for the day whatever key comes next. Taken from the
    // facts, where callbacks left out and an empty list are the same.
    const hash = callHash(m.code_identifier, call.app, call.tool, call.kind === "admin" && call.tool === "app_register" ? JSON.stringify({ app: JSON.parse(call.args).app, ...JSON.parse(call.facts!) }) : call.args)
    const { rows: [open] } = await c.query<Row>(`select * from mcp_proposal where connection_id=$1 and call_hash=$2 and status in ('open','running')`, [m.id, hash])
    const late = open !== undefined && open.expires_at.getTime() <= Date.now()
    if (open && (open.status === "running" || (!late && open.definition === call.definition))) return open
    if (open) await end(c, open, "open", late ? "expired" : "cancelled") // cancelled: the app changed the tool since
    // A no counts for a while, so that asking again and again does not wear the person down.
    if ((await c.query(`select 1 from mcp_proposal where user_id=$3 and connection_id=$1 and call_hash=$2 and status='denied' and finished_at>clock_timestamp()-$4*interval '1 minute'`, [m.id, hash, token.userId, ttl])).rowCount) return refuse(409, "denied_recently")
    const { rows: [n] } = await c.query<{ mine: number; all: number }>(`select count(*) filter (where connection_id=$2)::int mine,count(*)::int "all" from mcp_proposal
      where user_id=$1 and status='open' and expires_at>clock_timestamp()`, [token.userId, m.id])
    if (n!.mine >= PER_CONNECTION || n!.all >= PER_PERSON) return refuse(429, "too_many_proposals")
    if (call.keyHash && (await c.query(`select 1 from mcp_proposal where public_key_hash=$1`, [call.keyHash])).rowCount) return refuse(409, "key_already_used")
    const p = { id: randomUUID(), user_id: token.userId, connection_id: m.id, code_identifier: m.code_identifier, client_id: token.clientId, client_name: client,
      app: call.app, app_name: call.app_name, tool: call.tool, title: call.title || call.tool, definition: call.definition,
      kind: call.kind, reads: call.reads, critical: call.critical, irreversible: call.irreversible, proof: call.proof }
    const expires = new Date(Date.now() + ttl * 60_000)
    const { rows: [made] } = await c.query<Row>(`insert into mcp_proposal(id,user_id,connection_id,code_identifier,client_id,client_name,app,app_name,tool,title,definition,
      kind,reads,critical,irreversible,proof,call_hash,digest,arguments,expires_at,locked,facts,public_key_hash,reason)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) returning *`,
    [...Object.values(p), hash, digestOf(p, call.args, expires, call.facts, call.reason), await seal(call.args), expires, p.critical, call.facts && await seal(call.facts), call.keyHash, call.reason && await seal(call.reason)])
    await record(c, p, "proposed")
    return made!
  }
}

/** Rule P7, for the agent: how it ended, on the connection that asked and nowhere else. */
export async function proposalOutcome(token: McpToken, id: string) {
  // Live state once more, with the row: access can end while this waits for its turn.
  return transaction(async (c) => {
    const live = await mcpConnection(c, token) ?? refuse(401, "not_connected")
    const p = (await c.query<Row>(`select p.* from mcp_proposal p join mcp_connection m on m.id=p.connection_id and m.code_identifier=p.code_identifier
      where p.id=$1 and m.user_id=$2 and m.code_identifier=$3 and m.client_id=$4 and p.user_id=m.user_id and p.kind=$5 for update of p`,
    [id, token.userId, token.code, token.clientId, live.kind])).rows[0] ?? refuse(404, "not_found")
    const status = p.status === "open" && p.expires_at.getTime() <= Date.now() ? "expired" : p.status
    const held = p.kind === "admin" ? live.permissions.includes(p.definition) && adminTool(p.tool)?.permission === p.definition
      : live.permissions.some((permission) => permission.startsWith(`${p.app}:`))
    let result = held ? p.result : null
    if (p.kind === "admin") {
      if (result && !(await c.query(`update mcp_proposal set first_read_at=coalesce(first_read_at,clock_timestamp()) where id=$1
        and finished_at>clock_timestamp()-interval '24 hours' and (first_read_at is null or first_read_at>clock_timestamp()-interval '15 minutes')`, [id])).rowCount) result = null
      await writeAudit(c, `user:${token.userId}`, "mcp.call", { userId: token.userId, app: "auth", operation: "proposal_get", status: held ? "ok" : "no_permission" })
    }
    return { app: { app: p.app, name: p.app_name }, status, result: result ? await unseal(result) : null }
  })
}

type Session = { user: { id: string }; session: { id: string } }
const mine = async (c: Reader, s: Session, id: string, lock = false) =>
  (await c.query<Row>(`select * from mcp_proposal where id=$1 and user_id=$2${lock ? " for update" : ""}`, [id, s.user.id])).rows[0] ?? refuse(404, "not_found")
const isOpen = (p: Row, digest: unknown) => {
  if (p.status !== "open" || p.expires_at.getTime() <= Date.now()) return refuse(409, "proposal_closed")
  if (digest !== p.digest) return refuse(409, "proposal_changed")
}
/** What the person chose for this action, as a read and as a change: saving one takes the other away, so a newer one of either counts. */
const chosenFor = async (c: Reader, p: Row) => (await settings(c, p.user_id, p.app)).filter((r) => r.tool === p.tool).sort((a, b) => Number(a.reads) - Number(b.reads))
/** GET /v1/mcp/proposals: this person's own, 30 days. At most 200, but never without one that waits or whose outcome is unknown. Arguments while it can still be decided, and when its outcome is unknown. A row made by a release that knew no critical flag has only its locked one, which says the same. */
export const listProposals = async (s: Session) => {
  const rows = await readSnapshot(async (c) => {
    const { rows } = await c.query<Row & { canRemember?: boolean }>(`select * from (select * from mcp_proposal where user_id=$1 and created_at>now()-interval '30 days'
      order by status in ('open','running','unknown') desc,created_at desc,id limit 200) p order by created_at desc,id`, [s.user.id])
    // Only open requests (at most ten) need the live policy. Release the snapshot before unsealing arguments.
    for (const p of rows) if (p.status === "open" && !(p.critical ?? p.locked) && p.expires_at.getTime() > Date.now()) p.canRemember = (await stillAllowed(c, p)).canRemember
    return rows
  })
  return Response.json(await Promise.all(rows.map(async (p) => {
    const status = p.status === "open" && p.expires_at.getTime() <= Date.now() ? "expired" : p.status
    const critical = p.critical ?? p.locked
    return { id: p.id, app: p.app, app_name: p.app_name, tool: p.tool, title: p.title, agent: p.client_name, status, created_at: p.created_at, expires_at: p.expires_at, finished_at: p.finished_at,
      kind: p.kind, reads: p.reads, critical, irreversible: p.irreversible ?? p.locked, proof: p.proof,
      ...(status === "open" && p.kind === "admin" && p.tool === "app_register" && MCP_RESOURCE && { mcp_host: new URL(MCP_RESOURCE).hostname }),
      locked: critical, ...(status === "open" && { digest: p.digest, ...(p.facts && { facts: JSON.parse(await unseal(p.facts)) }),
        strong: p.kind === "admin" && needsStrong(adminTool(p.tool) ? [adminTool(p.tool)!.permission] : []), can_remember: !!p.canRemember }), ...((status === "open" || status === "unknown") && {
          arguments: await unseal(p.arguments!), ...(p.reason && { reason: await unseal(p.reason) }) }) }
  })), { headers: noStore })
}

/** Sends one approved call. Answers "tool_changed" without sending anything when the app's tool is no longer the one shown. */
export type Runner = (token: McpToken, p: { app: string; tool: string; definition: string; args: string; reads?: boolean; asks?: string[] }) => Promise<{ status: "done" | "failed" | "not_sent" | "tool_changed"; result: string | null }>

/** What a yes spends: the proof the browser gave, checked under the lock. */
type Verify = (c: Reader, decision: { held?: string[]; locked?: boolean }) => Promise<void>

/** An admin request runs here, in the deciding transaction. Everything that can end it without a run comes before the proof,
 *  so that a spent code, and the confirmation window a fresh one writes, always belong to a run (auth-mcp.md, Requests). */
async function decideAdmin(c: Reader, p: Row, args: string, facts: string | null, who: { userId: string; actor: Actor; held: string[]; remember: boolean; verify?: Verify }) {
  const tool = adminTool(p.tool) ?? refuse(409, "unknown_tool")
  const input = tool.input.safeParse(JSON.parse(args)).data ?? refuse(409, "proposal_changed")
  if (tool.permission !== p.definition || proofFor(tool, input) !== p.proof || tool.description !== p.title) return refuse(409, "proposal_changed")
  // What was shown is what runs (4.3), worked out again under the lock.
  const current = await describeChange(c, p.tool, input).catch((e) => {
    if (e instanceof ManifestError) return null
    throw e
  })
  if (!current || JSON.stringify(current) !== facts) {
    await end(c, p, "open", "cancelled")
    return "state_changed" as const
  }
  if (p.expires_at.getTime() <= Date.now()) return refuse(409, "proposal_closed")
  await (who.verify ?? refuse(503, "agent_renewing"))(c, { held: who.held, locked: p.proof === "window" }) // its access came back just now
  await record(c, p, "approved")
  let result: unknown, status: "done" | "failed" = "done"
  await c.query("savepoint agent_action")
  try {
    result = await asActor({ ...who.actor, ...as(p), op: `mcp:${p.tool}` }, () => tool.run(c, who.userId, current.org, input))
  } catch (e) {
    if (!(e instanceof ManifestError)) throw e
    await c.query("rollback to savepoint agent_action")
    status = "failed"; result = { error: e.code }
  }
  await c.query("release savepoint agent_action")
  await end(c, p, "open", status, await seal(JSON.stringify(result)))
  if (who.remember && status === "done") await saveSettings(c, who.userId, p.app, [{ tool: p.tool, reads: p.reads, to: "allow" }])
  return { status, ...(who.remember && { remembered: status === "done" }) }
}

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
    if (p.kind === "admin" && !MCP_ADMIN_TOOLS) return refuse(409, "admin_unavailable")
    const access = await allowedOrRenewing(c, p) ?? refuse(503, "agent_renewing")
    if (remember && !access.canRemember) return refuse(409, "always_asks")
    return { carried: access.held, locked: p.proof === "window" }
  })
  // No access means cancellation below. A plain approval still has a session check to run under the lock.
  const verify: Verify | undefined = !carried.length ? undefined : await asActor(actor, () => stepUp(userId, s.session.id, carried, { request: r, body: b!, cookies, locked }, async () => true))
  const approved = await asActor(actor, () => transaction(async (c) => {
    const p = await mine(c, s, id, true)
    isOpen(p, digest)
    const args = await unseal(p.arguments!)
    const facts = p.facts && await unseal(p.facts)
    if (digestOf(p, args, p.expires_at, facts, p.reason && await unseal(p.reason)) !== p.digest) return refuse(409, "proposal_changed")
    const { held, asks, canRemember } = await allowedOrRenewing(c, p) ?? refuse(503, "agent_renewing") // the proof is not spent, and the person tries again
    if (!held.length) {
      await end(c, p, "open", "cancelled")
      return null // returned, so the end is kept
    }
    if (remember && !canRemember) return refuse(409, "always_asks")
    if (p.kind === "admin") return decideAdmin(c, p, args, facts, { userId, actor, held, remember: !!remember, verify })
    await (verify ?? refuse(503, "agent_renewing"))(c, { held, locked: p.proof === "window" })
    await c.query(`update mcp_proposal set status='running',decided_at=clock_timestamp() where id=$1`, [id])
    await record(c, p, "approved")
    return { p, args, asks, before: await chosenFor(c, p) }
  }))
  const headers = { ...noStore, ...(cookies[0] && { "set-cookie": cookies[0] }) }
  if (!approved) return refuse(409, "proposal_cancelled")
  if (approved === "state_changed") return refuse(409, "state_changed")
  if (!("p" in approved)) return Response.json({ status: approved.status, ...("remembered" in approved && { remembered: approved.remembered }) }, { headers })
  const { p, args, before } = approved
  // From here it may have happened: whatever is not a clear answer is `unknown`, and nothing sends it again.
  const { status, result } = await run(tokenOf(p), { app: p.app, tool: p.tool, definition: p.definition, args, reads: p.reads, asks: approved.asks }).catch((e) => {
    console.error("mcp proposal outcome unknown", e instanceof Error ? e.name : "unknown")
    return { status: "unknown" as const, result: null }
  })
  const kept = result === null ? null : await seal(result)
  // Not ours to end any more: the sweep gave up on it, and what it wrote is what everybody reads.
  const ended = await asActor(actor, () => transaction((c) => end(c, p, "running", status, kept))), shown = ended ? status : "unknown"
  if (!remember) return Response.json({ status: shown }, { headers })
  // On its own, so that it can never undo the record above. Only when it was sent, so for the version of the tool the person saw, and not over what they
  // chose on another page meanwhile, also when that is what it was before, or when every change asks since.
  const remembered = status !== "tool_changed" && status !== "not_sent" && await asActor(actor, () => transaction(async (c) => {
    if (!(await stillAllowed(c, p)).canRemember) return false
    const now = await chosenFor(c, p)
    if (now.length === 1 && now[0]!.setting === "allow" && now[0]!.reads === p.reads) return true // already so, nothing to record
    if (JSON.stringify(now) !== JSON.stringify(before)) return false
    await saveSettings(c, userId, p.app, [{ tool: p.tool, reads: p.reads, to: "allow" }])
    return true
  })).catch((e) => { console.error("mcp choice not saved", e instanceof Error ? e.name : "unknown"); return false })
  return Response.json({ status: shown, remembered }, { headers })
}

/** Rules P5, P6 and P8: ends what ran out or lost its connection or permission, gives up on answers that never came, forgets results. */
export async function sweepProposals() {
  // Due work goes first; long-lived requests cannot crowd out short ones.
  const { rows } = await pool.query<{ id: string }>(`select id from mcp_proposal where (status='open' and (expires_at<=now() or kind='app' or $1))
    or (status='running' and decided_at<clock_timestamp()-interval '2 minutes')
    order by (status='running' or expires_at<=now()) desc,expires_at limit 200`, [MCP_ADMIN_TOOLS])
  for (const { id } of rows) await asActor({ actor: "system:mcp", op: "mcp.proposal.sweep" }, () => transaction(async (c) => {
    const { rows: [p] } = await c.query<Row & { late: boolean }>(`select *,decided_at<clock_timestamp()-interval '2 minutes' late from mcp_proposal where id=$1 for update`, [id])
    if (p?.status === "running" && p.late) await end(c, p, "running", "unknown")
    else if (p?.status === "open") {
      if (p.expires_at.getTime() <= Date.now()) await end(c, p, "open", "expired")
      // A server with MCP switched off knows no connection, so it cannot tell: next to one that has it on, it would end them all.
      else if (MCP_RESOURCE && (p.kind !== "admin" || MCP_ADMIN_TOOLS) && (await allowedOrRenewing(c, p))?.held.length === 0) await end(c, p, "open", "cancelled")
    }
  }))
  await pool.query(`update mcp_proposal set result=null where result is not null and
    (finished_at<=clock_timestamp()-case when kind='admin' then interval '24 hours' else interval '15 minutes' end
      or first_read_at<=clock_timestamp()-interval '15 minutes')`)
  // A server from before schema 20, next to this one during a release, ends a request without knowing its reason.
  await pool.query(`update mcp_proposal set reason=null where reason is not null and status not in ('open','running','unknown')`)
  await pool.query(`delete from mcp_proposal where created_at<now()-interval '30 days' and status not in ('open','running')`)
  await pool.query(`delete from verification where starts_with(identifier,$1) and "expiresAt"<=clock_timestamp()`, [sentMark("")])
  // Rule 18: no session takes an app agent's connection along, so one whose tokens ran out goes here. Not one that is being made or
  // renewed: for a moment those have no working token either.
  await pool.query(`delete from mcp_connection m where m.session_id is null and m.created_at<clock_timestamp()-interval '1 hour' and not ${mcpSignedIn}
    and not exists (select 1 from "oauthRefreshToken" t where t."authorizationCodeId"=m.code_identifier and greatest(t."createdAt",t."rotatedAt")>clock_timestamp()-interval '10 minutes')`)
}
