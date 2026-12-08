import { randomUUID } from "node:crypto"
import pg from "pg"
import { asActor, pool, type Reader } from "./db.ts"

export type OutboxClass = "audit" | "contract" | "approval"
export type OutboxEventInput = {
  event_id?: string
  class: OutboxClass
  type: string
  schema: 1
  subject: string
  subject_version?: number
  org_path: string[]
  data: Record<string, unknown>
  at?: string
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const FORBIDDEN = new Set(["preview", "digest", "reason", "token"])
const AUDIT_KEYS = new Set([
  "org_id", "user_id", "app", "permission", "permissions", "role", "roles", "previous_role", "previous_roles", "previous_status", "status",
  "key", "before", "after", "request_id", "alg", "kid", "scope", "rows", "error", "hash", "unchanged", "added", "removed", "restored", "restores",
  "custom_permissions", "approval_id", "risk", "audit_ids", "truncated", "table", "operation", "row_id", "audit_event_id", "version", "via", "actions",
  "affects_descendants", "session_id", "parent_id", "previous_parent_id", "apps", "from", "to", "action_set", "actor_set", "q_set",
])
const APPROVAL_KEYS = new Set(["approval_id", "org_id", "app", "permission", "risk", "status", "expires_at", "url", "change_id"])

function forbiddenKey(v: unknown): string | null {
  if (Array.isArray(v)) {
    for (const x of v) {
      const found = forbiddenKey(x)
      if (found) return found
    }
    return null
  }
  if (!object(v)) return null
  for (const [key, value] of Object.entries(v)) {
    if (FORBIDDEN.has(key)) return key
    const found = forbiddenKey(value)
    if (found) return found
  }
  return null
}

/** A-C10's storage boundary: every class has a typed schema; no class may carry previews, digests, reasons or tokens. */
export function validateOutboxEvent(input: OutboxEventInput) {
  if (!["audit", "contract", "approval"].includes(input.class)) throw new Error("outbox class outside schema")
  if (input.schema !== 1) throw new Error("outbox schema must be 1")
  if (!/^[a-z][a-z0-9_]*(?:[._-][a-z0-9_]+)*$/.test(input.type)) throw new Error("outbox type outside schema")
  if (!input.subject || input.subject.length > 512) throw new Error("outbox subject outside schema")
  if (!Array.isArray(input.org_path) || input.org_path.some((x) => typeof x !== "string")) throw new Error("outbox org_path outside schema")
  if (!object(input.data)) throw new Error("outbox data must be an object")
  const forbidden = forbiddenKey(input.data)
  if (forbidden) throw new Error(`outbox ${input.class} payload may not carry ${forbidden}`)
  const keys = input.class === "approval" ? APPROVAL_KEYS : AUDIT_KEYS
  const unknown = Object.keys(input.data).filter((key) => !keys.has(key))
  if (unknown.length) throw new Error(`outbox ${input.class} payload outside allowlist: ${unknown.join(",")}`)
}

/** The single application writer for semantic outbox rows. Producers call it inside their existing transaction. */
export async function writeOutboxEvent(c: Reader, input: OutboxEventInput) {
  validateOutboxEvent(input)
  await c.query(
    `insert into event_outbox(event_id,at,class,type,schema,subject,subject_version,org_path,data)
     values(coalesce($1::uuid,gen_random_uuid()),coalesce($2::timestamptz,clock_timestamp()),$3,$4,$5,$6,$7,$8::text[],$9::jsonb)`,
    [input.event_id ?? null, input.at ?? null, input.class, input.type, input.schema, input.subject, input.subject_version ?? 1, input.org_path, JSON.stringify(input.data)],
  )
}

const semanticType: Record<string, string> = {
  "ceiling": "org.ceiling.updated",
  "role.create": "org.role.created",
  "role.update": "org.role.updated",
  "member.add": "org.member.added",
  "member.remove": "org.member.removed",
  "member.role": "org.member.role_changed",
  "invitation.create": "org.invitation.created",
  "invitation.cancel": "org.invitation.cancelled",
  "staff.roles": "platform.staff.roles_updated",
  "user.created": "user.created",
  "organization.status": "organization.status_changed",
  "organization.rename": "organization.renamed",
  "register": "app.registered",
  "app.custom_permissions": "app.custom_permissions_updated",
  "registry.pull": "registry.pulled",
  "registry.pull_error": "registry.pull_failed",
  "registry.apply": "registry.applied",
}
const topLevelKey: Record<string, string> = { orgId: "org_id", userId: "user_id", requestId: "request_id", auditIds: "audit_ids", previousRole: "previous_role", previousRoles: "previous_roles", previousStatus: "previous_status", sessionId: "session_id", parentId: "parent_id", previousParentId: "previous_parent_id", actionSet: "action_set", actorSet: "actor_set", qSet: "q_set" }
const snakeData = (detail: Record<string, unknown>) => Object.fromEntries(Object.entries(detail).map(([key, value]) => [topLevelKey[key] ?? key, value]))

/** Semantic audit schema v1. The detail object has already passed writeAudit's per-event storage allowlist. */
export function semanticAuditEvent(what: string, detail: Record<string, unknown>): OutboxEventInput {
  const data = snakeData(detail)
  const orgId = typeof data.org_id === "string" ? data.org_id : undefined
  const userId = typeof data.user_id === "string" ? data.user_id : undefined
  const app = typeof data.app === "string" ? data.app : undefined
  return {
    class: "audit",
    type: semanticType[what] ?? what,
    schema: 1,
    subject: orgId ? `org:${orgId}` : userId ? `user:${userId}` : app ? `app:${app}` : "system:auth",
    subject_version: 1,
    org_path: orgId ? [orgId] : [],
    data,
  }
}

type Connectable = { connect(): Promise<pg.PoolClient> }
const numberOrNull = (v: unknown) => v === null || v === undefined ? null : Number(v)

/** One sequencer pass. Explicitly one transaction on the writable primary; no acl_revision lock participates. */
export async function sequenceOutboxOnce(database: Connectable = pool, limit = 1000) {
  return asActor({ actor: "system:outbox-sequencer", op: "outbox.sequence" }, async () => {
    const client = await database.connect()
    try {
      const waiting = await client.query(`select 1 from event_outbox where seq is null limit 1`)
      if (!waiting.rowCount) return { assigned: 0, firstSeq: null, lastSeq: null }
      await client.query("begin")
      const { rows: [row] } = await client.query<{ assigned: number; first_seq: string | null; last_seq: string | null }>(`select * from noov_outbox_assign_seq($1)`, [limit])
      await client.query("commit")
      return { assigned: row?.assigned ?? 0, firstSeq: numberOrNull(row?.first_seq), lastSeq: numberOrNull(row?.last_seq) }
    } catch (e) {
      await client.query("rollback").catch(() => {})
      throw e
    } finally { client.release() }
  })
}

export type SinkResult = { read: number; acked: number; cursor: number; leaseToken: string }

/** One best-effort stdout sink pass. Audit-class lines are written first and acknowledged only after the batch write returns; other classes are still scanned so this recipient's contiguous cursor can pass them. */
export async function runStdoutSinkOnce(database: Connectable = pool, options: { epoch?: string; leaseToken?: string; limit?: number } = {}): Promise<SinkResult> {
  return asActor({ actor: "system:outbox-sink", op: "outbox.stdout" }, async () => {
    const epoch = options.epoch ?? "1"
    const limit = options.limit ?? 1000
    const client = await database.connect()
    try {
      const leaseToken: string = options.leaseToken ?? randomUUID()
      const existing = await client.query<{ seq: string }>(`select seq::text from outbox_cursor where sink='stdout' and epoch=$1`, [epoch])
      let cursor = existing.rows[0] ? Number(existing.rows[0]!.seq) : 0
      // Claim or renew the lease at the current cursor before reading: a replica that does not hold it prints nothing,
      // so a second replica cannot duplicate lines that the lease holder will acknowledge.
      const claimed = await client.query<{ ok: boolean }>(`select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
        ["stdout", epoch, cursor, leaseToken, cursor, leaseToken, 60, null, null])
      if (!claimed.rows[0]?.ok) return { read: 0, acked: 0, cursor, leaseToken }
      const events = await client.query<Record<string, unknown> & { seq: string }>(
        `select event_id,seq::text,at,class,type,schema,subject,subject_version,org_path,data from event_outbox
         where seq is not null and seq > $1 order by event_outbox.seq limit $2`, [cursor, limit])
      for (const row of events.rows) if (row.class === "audit") console.log(JSON.stringify(row))
      if (events.rows.length) {
        const last = Number(events.rows.at(-1)!.seq)
        const advanced = await client.query<{ ok: boolean }>(
          `select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
          ["stdout", epoch, cursor, leaseToken, last, leaseToken, 60, null, null])
        if (!advanced.rows[0]?.ok) throw new Error("stdout sink cursor lease lost")
        cursor = last
      }
      return { read: events.rows.length, acked: events.rows.length, cursor, leaseToken }
    } finally { client.release() }
  })
}

/** In-process sequencer plus the configured best-effort JSON-lines mirror: one pass per second while rows wait. */
export function startOutboxWorker() {
  const workerMode = process.env.OUTBOX_WORKER ?? "on"
  if (workerMode !== "on" && workerMode !== "off") throw new Error("OUTBOX_WORKER must be 'on' or 'off'")
  if (workerMode === "off") return () => {}
  const stdoutEnabled = (process.env.AUDIT_SINKS ?? "stdout").split(",").map((s) => s.trim()).includes("stdout")
  let timer: NodeJS.Timeout | undefined, running = false, stopped = false, leaseToken: string = randomUUID()
  const tick = async () => {
    if (running || stopped) return
    running = true
    try {
      const sequenced = await sequenceOutboxOnce(pool)
      const lagging = stdoutEnabled && Boolean((await pool.query(`select 1 from event_outbox e
        where e.seq is not null and e.seq > coalesce((select c.seq from outbox_cursor c where c.sink='stdout' and c.epoch='1'), 0) limit 1`)).rowCount)
      if ((sequenced.assigned || lagging) && stdoutEnabled) await runStdoutSinkOnce(pool, { leaseToken }).then((r) => { leaseToken = r.leaseToken })
    } catch (e) {
      console.warn(`outbox worker: ${(e as Error).name}`)
    } finally {
      running = false
      if (!stopped) timer = setTimeout(tick, 1000)
    }
  }
  timer = setTimeout(tick, 100)
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
