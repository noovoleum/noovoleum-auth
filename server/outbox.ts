import { randomUUID } from "node:crypto"
import pg from "pg"
import { asActor, pool, type Reader } from "./db.ts"
import { runOtlpSinkOnce, validateOtlpOperatorConfig } from "./outbox-otlp.ts"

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
  "sink", "epoch", "first_seq", "last_seq", "url", "expires_at", "change_id", "detection", "detection_key", "lag_seconds",
  "type_set", "class_set", "subject_set", "group_set", "provider_id", "domain", "issuer", "previous_domain", "domain_verified", "secret_rotated", "certificate_rotated", "links", "account_subject",
  "protocol", "idp_entity_id", "decision_deadline", "slug", "previous_slug", "mcp_client", "mcp_client_name", "mcp_tool", "requests", "ask", "reads", "setting", "asked", "asked_others",
  "reset", "passkeys", "purpose", "method", "fresh", "template_id",
])
const CONTRACT_KEYS = new Set([
  "org_id", "user_id", "role", "permission", "permissions", "status", "previous_status", "affects_descendants", "session_id",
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

type ValueRule = (v: unknown) => boolean
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096
/** A stored role list has no length limit (audit-write.ts memberRoles). */
const roleText = (v: unknown) => typeof v === "string" && v.length > 0
const nullableText = (v: unknown): v is string | null => v === null || text(v)
const textList = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const bool = (v: unknown): v is boolean => typeof v === "boolean"
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const permissionMap = (v: unknown): v is Record<string, string[]> => object(v)
  && Object.entries(v).every(([resource, actions]) => text(resource) && textList(actions))
const customPermissionMap = (v: unknown): boolean => v === null || (object(v) && Object.values(v).every((permission) =>
  object(permission) && textList(permission.actions) && Object.keys(permission).every((key) => key === "actions")))
const instant = text
const url = text
const valueRules: Record<string, ValueRule> = {
  org_id: text,
  user_id: text,
  app: text,
  permission: (v) => text(v) || permissionMap(v),
  permissions: permissionMap,
  role: roleText,
  roles: textList,
  previous_role: roleText,
  previous_roles: textList,
  previous_status: text,
  status: text,
  key: text,
  before: (v) => text(v) || textList(v),
  after: (v) => text(v) || textList(v),
  request_id: text,
  alg: text,
  kid: text,
  scope: text,
  rows: count,
  error: text,
  hash: text,
  unchanged: bool,
  added: textList,
  removed: textList,
  restored: textList,
  restores: textList,
  custom_permissions: customPermissionMap,
  approval_id: text,
  risk: text,
  audit_ids: textList,
  truncated: bool,
  table: text,
  operation: (v) => v === "insert" || v === "update" || v === "delete",
  row_id: nullableText,
  audit_event_id: count,
  version: text,
  via: text,
  actions: textList,
  affects_descendants: bool,
  session_id: text,
  parent_id: nullableText,
  previous_parent_id: nullableText,
  apps: textList,
  from: instant,
  to: instant,
  action_set: bool,
  actor_set: bool,
  q_set: bool,
  sink: text,
  epoch: text,
  first_seq: count,
  last_seq: count,
  url,
  expires_at: instant,
  change_id: text,
  detection: text,
  detection_key: text,
  lag_seconds: count,
  provider_id: text,
  domain: text,
  issuer: text,
  previous_domain: text,
  slug: text,
  previous_slug: text,
  domain_verified: bool,
  secret_rotated: bool,
  certificate_rotated: bool,
  links: textList,
  account_subject: text,
  protocol: text,
  idp_entity_id: text,
  decision_deadline: instant,
  type_set: bool,
  class_set: bool,
  subject_set: bool,
  group_set: bool,
  ask: bool, reads: bool, setting: text,
  asked: permissionMap,
  requests: count,
  asked_others: count,
  mcp_client: text,
  mcp_client_name: text,
  mcp_tool: text,
  reset: bool,
  passkeys: bool,
  purpose: text,
  method: (v) => v === "pin" || v === "passkey" || v === "totp",
  fresh: bool,
  template_id: text,
}

type EventRule = { required?: string[]; values?: Record<string, ValueRule> }
const memberEvent = { required: ["org_id", "user_id", "role"] }
const auditEventRules: Record<string, EventRule> = {
  boot: { required: ["version"] },
  "bootstrap-owner": { required: ["org_id", "user_id"] },
  "org.ceiling.updated": { required: ["org_id", "permissions"] },
  "org_template.create": { required: ["template_id", "permissions"] },
  "org_template.update": { required: ["template_id", "permissions"] },
  "org_template.delete": { required: ["template_id", "permissions"] },
  "org.role.created": { required: ["org_id", "role", "permission"], values: { permission: permissionMap } },
  "org.role.updated": { required: ["org_id", "role", "permission"], values: { permission: permissionMap } },
  "org.member.added": memberEvent,
  "org.member.removed": memberEvent,
  "org.member.role_changed": { required: ["org_id", "user_id", "role", "previous_role"] },
  "org.member.app_roles_changed": { required: ["org_id", "user_id", "added", "removed"] },
  "org.invitation.created": { required: ["org_id", "role"] },
  "org.invitation.cancelled": { required: ["org_id", "role"] },
  "platform.staff.roles_updated": { required: ["org_id", "user_id", "roles"] },
  "confirmation.used": { required: ["operation", "method", "fresh"], values: { operation: text } },
  "user.suspended": { required: ["user_id"] },
  "user.reactivated": { required: ["user_id"] },
  "user.created": { required: ["user_id"] },
  "pin.set": { required: ["user_id", "reset"] },
  "pin.locked": { required: ["user_id"] },
  "pin.reset": { required: ["user_id", "passkeys"] },
  "authenticator.added": { required: ["user_id"] },
  "code.sent": { required: ["user_id", "purpose"] },
  "user.deleted": { required: ["user_id"] },
  "user.restored": { required: ["user_id"] },
  "user.username_changed": { required: ["user_id"] },
  "org.deleted": { required: ["org_id"] },
  "org.restored": { required: ["org_id"] },
  "org.reparented": { required: ["org_id", "parent_id"], values: { affects_descendants: bool } },
  "organization.status_changed": { required: ["org_id", "status"] },
  "organization.renamed": { required: ["org_id"] },
  "session.end_requested": { required: ["session_id", "user_id"] },
  "session.ended": { required: ["session_id", "user_id"] },
  "session.end_failed": { required: ["session_id", "user_id"] },
  "settings.updated": { required: ["key"], values: { before: textList, after: textList } },
  "app.registered": { required: ["app"] },
  "app.created": { required: ["app"] },
  "app.name_changed": { required: ["app"] },
  "app.icon_changed": { required: ["app"] },
  "app.enabled": { required: ["app"] },
  "app.disabled": { required: ["app"] },
  "mcp.connected": { required: ["user_id", "permissions"] },
  "mcp.disconnected": { required: ["user_id"] },
  "mcp.script": { required: ["user_id", "status", "requests"] },
  "mcp.refused": { required: ["user_id", "error"] },
  "mcp.call": { required: ["user_id", "app", "status"], values: { operation: text } },
  "mcp.proposed": { required: ["user_id", "app"], values: { operation: text } },
  "mcp.approved": { required: ["user_id", "app"], values: { operation: text } },
  "mcp.denied": { required: ["user_id", "app"], values: { operation: text } },
  "mcp.expired": { required: ["user_id", "app"], values: { operation: text } },
  "mcp.cancelled": { required: ["user_id", "app"], values: { operation: text } },
  "mcp.outcome": { required: ["user_id", "app", "status"], values: { operation: text } },
  "mcp.actions_read": { required: ["user_id", "app", "status"] },
  "mcp.ask_changed": { required: ["user_id", "app", "ask"], values: { operation: text } },
  "app.directory": { required: ["app", "before", "after"], values: { before: bool, after: bool } },
  "app.mcp_url": { required: ["app"], values: { before: url, after: url } },
  "app.audience": { required: ["app"], values: { before: url, after: url } },
  "app.custom_permissions_updated": { required: ["app"], values: { custom_permissions: customPermissionMap } },
  "registry.pulled": { required: ["app", "hash"] },
  "registry.pull_failed": { required: ["app", "error"] },
  "registry.applied": { required: ["app", "hash"] },
  "audit.exported": { required: ["scope", "rows"] },
  "key_rotation.requested": { required: ["request_id", "alg"] },
  "key_rotation.completed": { required: ["request_id", "alg", "kid"] },
  "key_rotation.failed": { required: ["request_id", "alg", "error"] },
  "audit.pii_erased": { values: { rows: count, audit_ids: textList, truncated: bool } },
  "audit.split": { required: ["rows"] },
  "sink.reconciled": { required: ["sink", "epoch", "first_seq", "last_seq"] },
  "sso.connection.created": { required: ["provider_id", "org_id", "domain", "issuer"] },
  "sso.connection.updated": { required: ["provider_id", "org_id", "domain"], values: { domain_verified: bool, secret_rotated: bool, certificate_rotated: bool } },
  "sso.connection.challenge": { required: ["provider_id", "domain"] },
  "sso.connection.verified": { required: ["provider_id", "domain"] },
  "sso.connection.deleted": { required: ["provider_id", "org_id", "domain"], values: { links: textList } },
  // §3 row 2: account_subject is not required — writeAudit drops address-shaped values from detail, so an IdP using the
  // address as its subject still links; the connection and organization are always recorded.
  "sso.connection.linked": { required: ["provider_id", "org_id"] },
  "platform.elevation.requested": { required: ["request_id", "org_id", "user_id", "roles", "decision_deadline"], values: { decision_deadline: instant } },
  "platform.elevation.approved": { required: ["request_id", "org_id", "user_id", "roles", "previous_roles"] },
  "platform.elevation.self_approved": { required: ["request_id", "org_id", "user_id", "roles", "previous_roles"] },
  "platform.elevation.denied": { required: ["request_id", "org_id", "user_id", "roles"] },
  "platform.elevation.cancelled": { required: ["request_id", "org_id", "user_id", "roles"] },
  "platform.elevation.expired": { required: ["request_id", "org_id", "user_id", "roles"] },
  "auth.login.failed": {},
  "security.alert": { required: ["detection", "detection_key"] },
}
const contractEventRules: Record<string, EventRule> = {
  "membership.added": memberEvent,
  "membership.removed": memberEvent,
  "membership.changed": memberEvent,
  "role.updated": { required: ["org_id", "role", "permission"], values: { permission: permissionMap } },
  "org.ceiling.updated": { required: ["org_id", "permissions"] },
  "org.reparented": { required: ["org_id"], values: { affects_descendants: bool } },
  "org.status_changed": { required: ["org_id", "status"] },
  "session.ended": { required: ["session_id", "user_id"] },
  "user.deactivated": { required: ["user_id"] },
}
const approvalEventRule: EventRule = {
  required: ["approval_id", "org_id", "app", "permission", "risk", "status"],
  values: { permission: text, expires_at: instant, url },
}
const auditRowType = /^audit\.[^\s]+\.(insert|update|delete)$/

function eventRule(cls: OutboxClass, type: string): EventRule {
  if (cls === "approval") return approvalEventRule
  if (cls === "contract") return contractEventRules[type] ?? {}
  if (auditRowType.test(type)) return { required: ["table", "operation", "audit_event_id"] }
  return auditEventRules[type] ?? {}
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
  const keys = input.class === "approval" ? APPROVAL_KEYS : input.class === "contract" ? CONTRACT_KEYS : AUDIT_KEYS
  const unknown = Object.keys(input.data).filter((key) => !keys.has(key))
  if (unknown.length) throw new Error(`outbox ${input.class} payload outside allowlist: ${unknown.join(",")}`)
  const rule = eventRule(input.class, input.type)
  for (const key of rule.required ?? []) {
    if (!(key in input.data)) throw new Error(`outbox ${input.class} ${input.type} payload field ${key} is required`)
  }
  for (const [key, value] of Object.entries(input.data)) {
    const check = rule.values?.[key] ?? valueRules[key]
    if (check && !check(value)) throw new Error(`outbox ${input.class} ${input.type} payload field ${key} outside schema`)
  }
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

/** Evidence event name -> semantic outbox type. Events absent here keep their own name. The audit list's `type` filter and
 *  column are generated from this one table (audit-log.ts), so the two can never disagree. */
export const semanticType: Record<string, string> = {
  "ceiling": "org.ceiling.updated",
  "role.create": "org.role.created",
  "role.update": "org.role.updated",
  "member.add": "org.member.added",
  "member.remove": "org.member.removed",
  "member.role": "org.member.role_changed",
  "member.app_roles": "org.member.app_roles_changed",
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
const topLevelKey: Record<string, string> = {
  orgId: "org_id", userId: "user_id", requestId: "request_id", auditIds: "audit_ids", previousRole: "previous_role",
  previousRoles: "previous_roles", previousStatus: "previous_status", previousSlug: "previous_slug", sessionId: "session_id", parentId: "parent_id",
  previousParentId: "previous_parent_id", actionSet: "action_set", actorSet: "actor_set", qSet: "q_set",
  firstSeq: "first_seq", lastSeq: "last_seq", detectionKey: "detection_key", lagSeconds: "lag_seconds",
  typeSet: "type_set", classSet: "class_set", subjectSet: "subject_set", groupSet: "group_set",
  providerId: "provider_id", organizationId: "org_id", previousDomain: "previous_domain", domainVerified: "domain_verified", secretRotated: "secret_rotated",
  certificateRotated: "certificate_rotated", accountSubject: "account_subject", idpEntityId: "idp_entity_id", decisionDeadline: "decision_deadline",
  mcpClient: "mcp_client", mcpClientName: "mcp_client_name", mcpTool: "mcp_tool", askedOthers: "asked_others", templateId: "template_id",
}
const snakeData = (detail: Record<string, unknown>) => Object.fromEntries(Object.entries(detail).map(([key, value]) => [topLevelKey[key] ?? key, value]))

/** Semantic audit schema v1. The detail object has already passed writeAudit's per-event storage allowlist. */
export function semanticAuditEvent(what: string, detail: Record<string, unknown>): OutboxEventInput {
  const data = snakeData(detail)
  const orgId = typeof data.org_id === "string" ? data.org_id : undefined
  const userId = typeof data.user_id === "string" ? data.user_id : undefined
  const app = typeof data.app === "string" ? data.app : undefined
  const type = semanticType[what] ?? what
  const detection = type === "security.alert" && typeof data.detection === "string" && typeof data.detection_key === "string"
    ? `detection:${data.detection}:${data.detection_key}` : undefined
  return {
    class: "audit",
    type,
    schema: 1,
    subject: detection ?? (orgId ? `org:${orgId}` : userId ? `user:${userId}` : app ? `app:${app}` : "system:auth"),
    subject_version: 1,
    org_path: orgId ? [orgId] : [],
    data,
  }
}

type Connectable = { connect(): Promise<pg.PoolClient> }
const numberOrNull = (v: unknown) => v === null || v === undefined ? null : Number(v)
/** The audit sinks this replica runs (`AUDIT_SINKS`, comma list; `stdout` when unset). The sink watchdog watches the same list. */
export const configuredSinks = () => (process.env.AUDIT_SINKS ?? "stdout").split(",").map((s) => s.trim()).filter(Boolean)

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

const batchLimit = (value: number | undefined) => {
  const limit = value ?? 1000
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("outbox sink batch limit must be in [1,1000]")
  return limit
}

/** One bounded local write. The cursor is acknowledged only after the stream reports this batch flushed. */
async function writeStdoutBatch(lines: string[]) {
  if (!lines.length) return
  const text = `${lines.join("\n")}\n`
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (error?: Error | null) => {
      if (settled) return
      settled = true
      // On a failed write Node calls back first and emits 'error' after; keep the once-listener through that event, then drop it
      // on the next macrotask so a long-lived worker does not accumulate one per failed pass.
      if (error) setTimeout(() => process.stdout.off("error", onError), 0)
      else process.stdout.off("error", onError)
      error ? reject(error) : resolve()
    }
    const onError = (error: Error) => finish(error)
    process.stdout.once("error", onError)
    try {
      process.stdout.write(text, (error?: Error | null) => finish(error ?? undefined))
    } catch (error) {
      finish(error as Error)
    }
  })
}

/** One best-effort stdout sink pass. Audit-class lines are written first and acknowledged only after the batch write completes; other classes are still scanned so this recipient's contiguous cursor can pass them. */
export async function runStdoutSinkOnce(database: Connectable = pool, options: { epoch?: string; leaseToken?: string; limit?: number } = {}): Promise<SinkResult> {
  return asActor({ actor: "system:outbox-sink", op: "outbox.stdout" }, async () => {
    const epoch = options.epoch ?? "1"
    const limit = batchLimit(options.limit)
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
      const lines = events.rows.filter((row) => row.class === "audit").map((row) => JSON.stringify(row))
      await writeStdoutBatch(lines)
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

/** In-process sequencer plus the configured audit sinks. Each loop is guarded independently, so a slow recipient cannot starve the sequencer or another sink. */
export function startOutboxWorker(database: pg.Pool = pool) {
  const workerMode = process.env.OUTBOX_WORKER ?? "on"
  if (workerMode !== "on" && workerMode !== "off") throw new Error("OUTBOX_WORKER must be 'on' or 'off'")
  if (workerMode === "off") return async () => {}
  const sinks = configuredSinks()
  const stdoutEnabled = sinks.includes("stdout")
  const otlpEnabled = sinks.includes("otlp")
  if (otlpEnabled) validateOtlpOperatorConfig()
  let stopped = false
  const leaseTokens: Record<string, string> = { stdout: randomUUID(), otlp: randomUUID() }
  const stoppers: Array<() => Promise<void>> = []
  const lagging = async (sink: string) => {
    const client = await database.connect()
    try {
      return Boolean((await client.query(`select 1 from event_outbox e
        where e.seq is not null and e.seq > coalesce((select c.seq from outbox_cursor c where c.sink=$1 and c.epoch='1'), 0) limit 1`, [sink])).rowCount)
    } finally { client.release() }
  }
  const startLoop = (name: string, pass: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined
    let running = false
    let current: Promise<void> | undefined
    const tick = async () => {
      if (running || stopped) return
      running = true
      try {
        await pass()
      } catch (e) {
        console.warn(`outbox ${name}: ${(e as Error).name}`)
      } finally {
        running = false
        if (!stopped) timer = setTimeout(fire, 1000)
      }
    }
    const fire = () => {
      if (stopped) return
      const active = tick()
      current = active
      active.finally(() => { if (current === active) current = undefined })
    }
    timer = setTimeout(fire, 100)
    stoppers.push(async () => {
      if (timer) clearTimeout(timer)
      if (current) await current.catch(() => {})
    })
  }

  startLoop("sequencer", async () => { await sequenceOutboxOnce(database) })
  if (stdoutEnabled) startLoop("stdout", async () => {
    if (await lagging("stdout")) leaseTokens.stdout = (await runStdoutSinkOnce(database, { leaseToken: leaseTokens.stdout })).leaseToken
  })
  if (otlpEnabled) startLoop("otlp", async () => {
    if (await lagging("otlp")) leaseTokens.otlp = (await runOtlpSinkOnce(database, { leaseToken: leaseTokens.otlp })).leaseToken
  })

  return async () => {
    stopped = true
    await Promise.all(stoppers.map((stop) => stop()))
  }
}
