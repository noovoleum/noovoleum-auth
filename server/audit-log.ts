// Audit log reads: validated filters, (at,id) keyset pages, server-side PII masking and CSV export encoding.
import { isIP } from "node:net"
import { ManifestError } from "./manifest-error.ts"
import type { Reader } from "./db.ts"
import { semanticType } from "./outbox.ts"

export type AuditCursor = { at: string; id: string }
export type AuditFilters = {
  before?: AuditCursor
  beforeRaw?: string
  from?: string
  to?: string
  toExclusive?: boolean
  actor?: string
  actorInvalidSyntax?: boolean
  group?: keyof typeof groups
  action?: string
  type?: string
  class?: string
  subject?: string
  q?: string
  limit: number
}
/** Who may see personal data in an audit read: `none` (masked), `organization` (a member's name and email to that organization),
 *  or `full` (stored copies, with `auth:audit.pii:read`). */
export type AuditView = "none" | "organization" | "full"
export const OUTSIDE_ORGANIZATION = "Someone outside this organization"
export type AuditRow = { id: string; at: string; actor: string; actor_id?: string; what: string; type: string; class: string; subject: string; detail: unknown
  // Organization view only; present when the query ran with it.
  org_actor_uid?: string | null; org_actor_name?: string | null; org_actor_email?: string | null
  org_person_uid?: string | null; org_person_name?: string | null; org_person_email?: string | null
  org_invite_email?: string | null }

// Match evidence names, not prefixes or the text in a record. Unclassified events remain visible under All.
const groups = {
  people: ["bootstrap-owner", "member.add", "member.remove", "member.role", "invitation.create", "invitation.cancel",
    "user.suspended", "user.reactivated", "user.created", "user.deleted", "user.restored", "user.username_changed",
    "confirmation.used", "pin.set", "pin.locked", "pin.reset", "authenticator.added", "code.sent", "auth.login.failed",
    "session.end_requested", "session.ended", "session.end_failed", "oauth.consent.granted", "member.invited"],
  roles: ["role.create", "role.update", "member.app_roles", "staff.roles", "platform.elevation.requested",
    "platform.elevation.approved", "platform.elevation.self_approved", "platform.elevation.denied", "platform.elevation.cancelled",
    "platform.elevation.expired", "role.changed", "permission.updated", "permission.added", "permission.removed"],
  agents: ["mcp.connected", "mcp.disconnected", "mcp.refused", "mcp.script", "mcp.call", "mcp.proposed", "mcp.approved", "mcp.denied",
    "mcp.expired", "mcp.cancelled", "mcp.outcome", "mcp.actions_read"],
  settings: ["ceiling", "org_template.create", "org_template.update", "org_template.delete", "org.deleted", "org.restored", "org.reparented", "organization.status", "organization.rename",
    "settings.updated", "register", "app.created", "app.audience", "app.directory", "app.mcp_url", "mcp.ask_changed",
    "app.custom_permissions", "registry.pull", "registry.pull_error", "registry.apply", "key_rotation.requested",
    "key_rotation.completed", "key_rotation.failed", "sso.connection.created", "sso.connection.updated", "sso.connection.challenge",
    "sso.connection.verified", "sso.connection.deleted", "sso.connection.linked", "org.created", "org.status.changed",
    "app.registered", "app.merged", "launch.updated", "app.name_changed", "app.icon_changed", "app.enabled", "app.disabled"],
}

const bad = (code: string, detail = code): never => { throw new ManifestError(400, code, detail) }
const CONTROL = /[\u0000-\u001f\u007f]/
const days = (year: number, month: number) => [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
const validDate = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= days(y, m)

type ParsedIso = { value: string; micros: bigint; exclusive: boolean }
type IsoResult = { ok: true; parsed: ParsedIso } | { ok: false; code: "invalid_time" | "invalid_filter" }
const DAY_MICROS = 86_400_000_000n
const daysFromCivil = (year: number, month: number, day: number) => {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const mp = (month + 9) % 12
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}
const microsFrom = (y: number, m: number, d: number, h: number, min: number, sec: number, fraction: string, offsetMinutes: number) => {
  const seconds = BigInt(daysFromCivil(y, m, d)) * 86_400n + BigInt(h * 3600 + min * 60 + sec - offsetMinutes * 60)
  return seconds * 1_000_000n + BigInt(fraction.padEnd(6, "0"))
}
const isoFromMicros = (micros: bigint) => new Date(Number(micros / 1_000n)).toISOString().replace(".000Z", ".000000Z")

function iso(value: string, endOfDay: boolean): IsoResult {
  if (value.length > 64) return { ok: false, code: "invalid_time" }
  if (/^\d{5,}-/.test(value) || value.startsWith("-") || value.startsWith("+")) return { ok: false, code: "invalid_filter" }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (dateOnly) {
    const [, y, m, d] = dateOnly.map(Number)
    if (y! < 1 || y! > 9999) return { ok: false, code: "invalid_filter" }
    if (!validDate(y!, m!, d!)) return { ok: false, code: "invalid_time" }
    const midnight = microsFrom(y!, m!, d!, 0, 0, 0, "", 0)
    const at = endOfDay ? midnight + DAY_MICROS : midnight
    return { ok: true, parsed: { value: isoFromMicros(at), micros: at, exclusive: endOfDay } }
  }
  const full = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!full) return { ok: false, code: "invalid_time" }
  const [, yy, mm, dd, hh, mi, ss, fraction = "", zone] = full
  const [y, m, d, h, min, sec] = [yy, mm, dd, hh, mi, ss].map(Number)
  if (y! < 1 || y! > 9999) return { ok: false, code: "invalid_filter" }
  const offsetHours = Number(zone!.slice(1, 3)), offsetMins = Number(zone!.slice(4))
  if (!validDate(y!, m!, d!) || h! > 23 || min! > 59 || sec! > 59 || offsetHours > 14 || offsetMins > 59) return { ok: false, code: "invalid_time" }
  const sign = zone === "Z" || zone![0] === "+" ? 1 : -1
  const micros = microsFrom(y!, m!, d!, h!, min!, sec!, fraction, zone === "Z" ? 0 : sign * (offsetHours * 60 + offsetMins))
  return { ok: true, parsed: { value, micros, exclusive: false } }
}

const BIGINT_MAX = 9223372036854775807n
const INSTANT_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/
const cursor = (raw: string): AuditCursor => {
  if (!raw || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return bad("invalid_cursor")
  const text = Buffer.from(raw, "base64url").toString("utf8")
  if (Buffer.from(text, "utf8").toString("base64url") !== raw) return bad("invalid_cursor")
  let value: unknown
  try { value = JSON.parse(text) } catch { return bad("invalid_cursor") }
  if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || typeof value[1] !== "string") return bad("invalid_cursor")
  const at = iso(value[0], false)
  if (!INSTANT_Z.test(value[0]) || !at.ok) return bad(!at.ok && at.code === "invalid_filter" ? "invalid_filter" : "invalid_cursor")
  if (!/^(0|[1-9]\d*)$/.test(value[1])) return bad("invalid_cursor")
  const id = BigInt(value[1])
  if (id < 1n || id > BIGINT_MAX) return bad("invalid_cursor")
  return { at: value[0], id: value[1] }
}
export const encodeCursor = (row: AuditRow) => Buffer.from(JSON.stringify([row.at, row.id])).toString("base64url")

/** Parse list/export query parameters. Dates are strict ISO; a date-only `to` means the exclusive next UTC midnight. */
export function auditFilters(input: URLSearchParams | Record<string, string | undefined>): AuditFilters {
  const get = (name: string) => input instanceof URLSearchParams ? input.get(name) ?? undefined : input[name]
  const out: AuditFilters = { limit: 50 }
  const limit = get("limit")
  if (limit !== undefined) {
    if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) bad("invalid_limit")
    out.limit = Number(limit)
  }
  const parsed: Partial<Record<"from" | "to", ParsedIso>> = {}
  for (const name of ["from", "to"] as const) {
    const value = get(name)
    if (value !== undefined) {
      if (value === "") bad("invalid_filter")
      const p = iso(value, name === "to")
      if (!p.ok) return bad(p.code)
      const valid = p.parsed
      parsed[name] = valid
      out[name] = valid.value
      if (name === "to") out.toExclusive = valid.exclusive
    }
  }
  if (parsed.from && parsed.to && parsed.from.micros > parsed.to.micros) bad("invalid_range")
  const actor = get("actor")
  if (actor !== undefined) {
    if (actor === "") bad("invalid_filter")
    if (actor.length > 200 || CONTROL.test(actor)) out.actorInvalidSyntax = true
    out.actor = actor
  }
  const group = get("group")
  if (group !== undefined) {
    if (!Object.hasOwn(groups, group)) bad("invalid_filter")
    out.group = group as keyof typeof groups
  }
  const action = get("action")
  if (action) {
    if (action.length > 128 || CONTROL.test(action)) bad("invalid_action")
    out.action = action
  }
  const type = get("type")
  if (type !== undefined) {
    if (!type || type.length > 128 || CONTROL.test(type)) bad("invalid_filter")
    out.type = type
  }
  const cls = get("class")
  if (cls !== undefined) {
    if (!["audit", "contract", "approval"].includes(cls)) bad("invalid_filter")
    out.class = cls
  }
  const subject = get("subject")
  if (subject !== undefined) {
    if (!subject || subject.length > 512 || CONTROL.test(subject)) bad("invalid_filter")
    out.subject = subject
  }
  const q = get("q")
  if (q) {
    if (q.length > 100 || CONTROL.test(q)) bad("invalid_query")
    out.q = q
  }
  const before = get("before")
  if (before !== undefined) {
    out.before = cursor(before)
    out.beforeRaw = before
  }
  return out
}

const PSEUDONYMOUS_ACTOR = /^(user|client|system)(:[A-Za-z0-9._-]+)?$/
export const auditActorError = (f: AuditFilters, view: AuditView) => {
  if (f.actor === undefined) return undefined
  if (f.actor === "") return new ManifestError(400, "invalid_filter")
  const full = view === "full"
  if (f.actorInvalidSyntax) return new ManifestError(400, full ? "invalid_actor" : "invalid_filter")
  if (!full && (!PSEUDONYMOUS_ACTOR.test(f.actor) || !isAuditIdentifier(f.actor))) return new ManifestError(400, "invalid_filter")
  return undefined
}
// The SQL twin of outbox.ts's semanticAuditEvent: same type table, same subject precedence (a detection, then org, user,
// app, else the system). Rows written by writeAudit read the same here as in the sink stream; rows staged by table
// triggers (session.ended) show the staging subject here, while the delivered event carries the trigger's subject.
const sqlName = (s: string) => {
  if (!/^[a-z][a-z0-9._]*$/.test(s)) throw new Error(`audit type mapping is not a plain event name: ${s}`)
  return `'${s}'`
}
const TYPE_SQL = `case a.what ${Object.entries(semanticType).map(([what, type]) => `when ${sqlName(what)} then ${sqlName(type)}`).join(" ")} else a.what end`
const SUBJECT_SQL = `case
  when a.what='security.alert' and a.detail->>'detection' is not null and a.detail->>'detectionKey' is not null
    then 'detection:' || (a.detail->>'detection') || ':' || (a.detail->>'detectionKey')
  when a.detail->>'orgId' is not null then 'org:' || (a.detail->>'orgId')
  when a.detail->>'userId' is not null then 'user:' || (a.detail->>'userId')
  when a.detail->>'app' is not null then 'app:' || (a.detail->>'app')
  else 'system:auth' end`

function where(f: AuditFilters, orgId: string | undefined, view: AuditView, initial: unknown[] = []) {
  const actorError = auditActorError(f, view)
  if (actorError) return { error: actorError }
  const sql: string[] = [], values: unknown[] = [...initial]
  const add = (expression: (n: number) => string, value: unknown) => {
    values.push(value)
    sql.push(expression(values.length))
  }
  const full = view === "full"
  // Tenant scope is the write-time subtree, never user-level rows (org_path null and no org id), and never detection
  // output: an alert about an org is platform-only (APPROVALS §6, CONSOLE page 9), whatever org_path its row carries.
  if (orgId) add((n) => `((coalesce(a.org_path @> array[$${n}]::text[], false) or (a.org_path is null and a.detail->>'orgId' = $${n})) and a.what <> 'security.alert')`, orgId)
  if (f.from) add((n) => `a.at >= $${n}::timestamptz`, f.from)
  if (f.to) add((n) => `a.at ${f.toExclusive ? "<" : "<="} $${n}::timestamptz`, f.to)
  if (f.actor) add((n) => full ? `(a.actor = $${n} or author.pii->>'email' = $${n} or author.pii->>'ip' = $${n})` : `a.actor = $${n}`, f.actor)
  if (f.group) add((n) => `a.what = any($${n}::text[])`, groups[f.group])
  if (f.action) add((n) => `starts_with(a.what, $${n})`, f.action)
  if (f.type) add((n) => `${TYPE_SQL} = $${n}`, f.type)
  if (f.class && f.class !== "audit") sql.push(`false`)
  if (f.subject) add((n) => `${SUBJECT_SQL} = $${n}`, f.subject)
  if (f.q) {
    values.push(f.q)
    const n = values.length
    sql.push(full ? `(strpos(a.what, $${n}) > 0 or strpos(a.detail::text, $${n}) > 0 or strpos(subject.pii::text, $${n}) > 0)` : `strpos(a.what, $${n}) > 0`)
  }
  if (f.before) {
    values.push(f.before.at, f.before.id)
    const at = values.length - 1, id = values.length
    sql.push(`(a.at < $${at}::timestamptz or (a.at = $${at}::timestamptz and a.id < $${id}::bigint))`)
  }
  return { sql: sql.length ? `where ${sql.join(" and ")}` : "", values }
}

const PROJECTION = `a.id::text as id, to_char((a.at at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
  a.actor as actor_id, coalesce(author.pii->>'email', author.pii->>'ip', a.actor) as actor, a.what, ${TYPE_SQL} as type, 'audit' as class, ${SUBJECT_SQL} as subject,
  case when subject.audit_id is null and not (author.audit_id is not null and author.pii is null) then a.detail
    else coalesce(a.detail,'{}'::jsonb) || coalesce(subject.pii,'{}'::jsonb) ||
      case when (author.audit_id is not null and author.pii is null) or (subject.audit_id is not null and subject.pii is null)
        then '{"piiErased":true}'::jsonb else '{}'::jsonb end end as detail`
const FROM = `from acl_audit a
  left join acl_audit_pii author on author.audit_id=a.id and author.slot='actor'
  left join acl_audit_pii subject on subject.audit_id=a.id and subject.slot='detail'`
// Organization view: the page of rows is picked first, then names are joined on those rows only. `actor` is the stored
// pseudonym and `detail` carries no sidecar email or name (IP stays, masked). A person is named only when they are a
// member of THIS organization now, not deleted, joined before the event, and neither erased on the row's copy nor by an
// erasure receipt at or after the event. Invitations show only the address stored on their own row of this organization.
// $1 is the organization id.
const orgQuery = (w: { sql: string; values: unknown[] }, limit: number) => `with erased as (
  select detail->>'userId' as uid, max(at) as last_at from acl_audit
  where what = 'audit.pii_erased' and detail->>'userId' is not null group by 1
), page as (
  select a.* from acl_audit a ${w.sql} order by a.at desc, a.id desc limit ${limit}
)
select a.id::text as id, to_char((a.at at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
  a.actor as actor, a.what, ${TYPE_SQL} as type, 'audit' as class, ${SUBJECT_SQL} as subject,
  coalesce(a.detail,'{}'::jsonb) || case when subject.pii ? 'ip' then jsonb_build_object('ip', subject.pii->>'ip') else '{}'::jsonb end as detail,
  ids.actor_uid as org_actor_uid,
  oa.name as org_actor_name, oa.email as org_actor_email,
  ids.person_uid as org_person_uid,
  case when a.what in ('invitation.create','invitation.cancel') and a.detail->>'orgId' = $1 and subject.pii is not null then subject.pii->>'email' end as org_invite_email,
  op.name as org_person_name, op.email as org_person_email
from page a
  left join acl_audit_pii author on author.audit_id=a.id and author.slot='actor'
  left join acl_audit_pii subject on subject.audit_id=a.id and subject.slot='detail'
  cross join lateral (
    select coalesce(author.user_id, case when a.actor ~ '^user:' then substr(a.actor, 6) end) as actor_uid,
      case when a.what in ('invitation.create','invitation.cancel') then null
        else coalesce(a.detail->>'userId', subject.user_id) end as person_uid
  ) ids
  left join erased ea on ea.uid = ids.actor_uid
  left join erased ep on ep.uid = ids.person_uid
  left join lateral (
    select u.name, u.email from "user" u
    join member m on m."userId" = u.id and m."organizationId" = $1
    where u.id = ids.actor_uid and u.deleted_at is null and m."createdAt" <= a.at
      and (author.audit_id is null or author.pii is not null)
      and (ea.last_at is null or ea.last_at < a.at)
    limit 1
  ) oa on true
  left join lateral (
    select u.name, u.email from "user" u
    join member m on m."userId" = u.id and m."organizationId" = $1
    where u.id = ids.person_uid and u.deleted_at is null and m."createdAt" <= a.at
      and (subject.audit_id is null or subject.pii is not null)
      and (ep.last_at is null or ep.last_at < a.at)
    limit 1
  ) op on true
order by a.at desc, a.id desc`
export type AuditSelection =
  | { kind: "invalid"; error: ManifestError }
  | { kind: "page"; items: AuditRow[]; next: string | null }
  | { kind: "rows"; rows: AuditRow[] }

export async function selectAuditPage(c: Reader, f: AuditFilters, orgId?: string, view: AuditView = "none"): Promise<AuditSelection> {
  const org = view === "organization" && !!orgId
  const w = where(f, orgId, view, org ? [orgId] : [])
  if ("error" in w) return { kind: "invalid", error: w.error! }
  const sql = org ? orgQuery(w, f.limit + 1) : `select ${PROJECTION} ${FROM} ${w.sql} order by a.at desc, a.id desc limit ${f.limit + 1}`
  const { rows } = await c.query<AuditRow>(sql, w.values)
  const items = rows.slice(0, f.limit)
  return { kind: "page", items, next: rows.length > f.limit ? encodeCursor(items.at(-1)!) : null }
}

export async function selectAuditExport(c: Reader, f: AuditFilters, orgId?: string, view: "none" | "full" = "none"): Promise<AuditSelection> {
  const w = where({ ...f, before: undefined }, orgId, view)
  if ("error" in w) return { kind: "invalid", error: w.error! }
  const sql = `select ${PROJECTION} ${FROM} ${w.sql} order by a.at desc, a.id desc limit 10001`
  const { rows } = await c.query<AuditRow>(sql, w.values)
  return { kind: "rows", rows: rows.slice(0, 10_000) }
}

// Every `@` with text after it is an address: its local part is everything back to whitespace, `@` or a list/angle
// delimiter (apostrophes, stars and quotes included) and is masked to its first character. The domain is shown and
// needs no dot, so no Unicode, invisible character or IDN separator can take an address out of the match. A local part
// starts only after a delimiter (lookbehind), so a long miss costs one pass, not one pass per start position.
// The whole value is redacted when an address cannot be bounded: a quote anywhere except as one balanced pair around
// the whole local part (`"john doe"@x`, `"a\"b"@x`, `o'brien@x`), or any `@` no match consumed (`a@x.io:owner=bob@y.io`,
// `alice@`, `a@[x@y.z]`): each match consumes exactly one `@`, so a count mismatch means some local part went unmasked.
const EMAIL = /(?<![^\s<>()[\],;@])([^\s<>()[\],;@]*)@(\[[^\]\s@]+\]|[^\s<>()[\],;@"']+)/gu
const WRAPPED = /^(["'])[^"']*\1$/
const maskEmails = (s: string) => {
  const ats = s.split("@").length - 1
  if (!ats) return s
  let open = false, seen = 0
  const out = s.replace(EMAIL, (_m: string, local: string, domain: string) => {
    seen++
    if (/["']/.test(local) && !WRAPPED.test(local)) open = true
    return local ? `${local[0]}***@${domain}` : `@${domain}`
  })
  return open || seen !== ats ? "[redacted]" : out
}
// In each hex/colon/dot run, every start position is tested for the longest substring (up to 45 chars, the longest
// textual IP) that isIP accepts. Overlapping addresses merge into one span, replaced by the masked form of the address
// it starts with: v4 keeps three octets (`1.2.3.x`), v6 its first group (`2001:x`), and neither form is an address.
// The masked run is checked once more: if any address is still in it (a kept `:` next to `:x` makes `::`), the whole
// run becomes `x`. A run with no `:` or `.` cannot hold an address and is skipped (hashes, hex ids).
// False positives go the safe way (`std::fmt` -> `std:xmt`).
const IP_RUN = /[0-9A-Fa-f:.]+/g
const maskIp = (ip: string) => (budget--, isIP(ip)) === 4 ? `${ip.slice(0, ip.lastIndexOf("."))}.x` : `${ip.split(":", 1)[0]}:x`
const longestIp = (run: string, i: number) => {
  for (let len = Math.min(run.length - i, 45); len > 1; len--) {
    budget--
    if (isIP(run.slice(i, i + len))) return len
  }
  return 0
}
const hasIp = (run: string) => { for (let i = 0; i < run.length; i++) if (longestIp(run, i)) return true; return false }
const maskRun = (run: string) => {
  if (!/[:.]/.test(run)) return run
  let out = "", i = 0
  while (i < run.length) {
    const len = longestIp(run, i)
    if (!len) { out += run[i++]; continue }
    let end = i + len
    for (let j = i + 1; j < end; j++) end = Math.max(end, j + longestIp(run, j))
    out += maskIp(run.slice(i, i + len))
    i = end
  }
  return hasIp(out) ? "x" : out
}
const maskIps = (s: string) => s.replace(IP_RUN, maskRun)
// ponytail: one work budget per response, counted in isIP calls (the dominant cost; the regexes are linear). A string
// met after the budget is spent, or longer than MASK_LIMIT, is redacted unread. 5M calls is about 1 s of CPU; one
// string under the limit costs at most ~1.5M. Ordinary rows (timestamps, ids, short notes) cost tens of calls, so the
// budget only bites on attacker-shaped detail. Raise it only if real exports hit it.
const MASK_LIMIT = 16_384
const RESPONSE_BUDGET = 5_000_000
let budget = RESPONSE_BUDGET
const maskString = (s: string) => s.length > MASK_LIMIT || budget <= 0 ? "[redacted]" : maskIps(maskEmails(s))
export function maskPii(value: unknown): unknown {
  if (typeof value === "string") return maskString(value)
  if (Array.isArray(value)) return value.map(maskPii)
  if (value && typeof value === "object") {
    const used = new Set<string>(), next = new Map<string, number>()
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, v]) => {
      let final = maskString(key)
      const root = final.replace(/#\d+$/, "")
      while (used.has(final)) { const n = next.get(root) ?? 2; next.set(root, n + 1); final = `${root}#${n}` }
      used.add(final)
      return [final, maskPii(v)]
    }))
  }
  return value
}
/** Runs one response's masking under a fresh work budget (synchronous, so the module-level counter is not shared). */
const withBudget = <T>(work: () => T): T => { budget = RESPONSE_BUDGET; try { return work() } finally { budget = RESPONSE_BUDGET } }
export const isAuditIdentifier = (value: string) => withBudget(() => maskString(value) === value)
export type PresentedAudit = { at: string; actor: string; what: string; type: string; class: string; subject: string; detail: unknown
  actorId?: string; actorName?: string; actorEmail?: string; personName?: string; personEmail?: string }
export const presentAudit = (row: AuditRow, view: AuditView): PresentedAudit => {
  const full = view === "full"
  const shown: PresentedAudit = {
    at: row.at,
    actor: full ? row.actor : maskString(row.actor),
    what: row.what,
    type: row.type,
    class: row.class,
    subject: row.subject,
    detail: full ? row.detail : maskPii(row.detail && typeof row.detail === "object" && Object.hasOwn(row.detail, "name")
      ? { ...row.detail, name: "[redacted]" } : row.detail),
  }
  // An email (including a masked one) is not the ID needed to filter the log.
  if (row.actor_id && row.actor_id !== shown.actor && /^user:[A-Za-z0-9_-]+$/.test(row.actor_id)) shown.actorId = row.actor_id
  if (view !== "organization") return shown
  // Organization view: a user row with no name to show always gets the outside label (erased or not); system and client
  // actors keep none. An invitation row shows only its stored address, and only when the row is this organization's.
  if (row.org_actor_uid) {
    if (row.org_actor_email != null) {
      shown.actorName = row.org_actor_name?.trim() || row.org_actor_email
      shown.actorEmail = row.org_actor_email
    } else shown.actorName = OUTSIDE_ORGANIZATION
  }
  if (row.org_person_uid) {
    if (row.org_person_email != null) {
      shown.personName = row.org_person_name?.trim() || row.org_person_email
      shown.personEmail = row.org_person_email
    } else shown.personName = OUTSIDE_ORGANIZATION
  } else if (row.org_invite_email != null) shown.personEmail = row.org_invite_email
  return shown
}

const csvCell = (value: unknown) => {
  let s = String(value ?? "")
  if (/^(?:[\t\r\n ]*[=+\-@]|[\u0000-\u001f\u007f])/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}
export const presentAudits = (rows: AuditRow[], view: AuditView) => withBudget(() => rows.map((row) => presentAudit(row, view)))
export function auditCsv(rows: AuditRow[], view: AuditView) {
  const body = withBudget(() => rows.map((row) => {
    const shown = presentAudit(row, view)
    return [row.id, shown.at, shown.actor, shown.what, JSON.stringify(shown.detail ?? null)].map(csvCell).join(",")
  }))
  return `${["id", "at", "actor", "what", "detail"].join(",")}\n${body.join("\n")}${body.length ? "\n" : ""}`
}

/** Receipt metadata: filter presence and safe structured values, never arbitrary actor/search strings. */
export const auditReceipt = (f: AuditFilters, orgId: string | undefined, rows: number) => Object.fromEntries([
  ["scope", orgId ? "org" : "system"],
  ...(orgId ? [["orgId", orgId] as const] : []),
  ...(f.from ? [["from", f.from] as const] : []),
  ...(f.to ? [["to", f.to] as const] : []),
  ["actionSet", !!f.action],
  ["actorSet", !!f.actor],
  ["qSet", !!f.q],
  ["typeSet", !!f.type],
  ["classSet", !!f.class],
  ["subjectSet", !!f.subject],
  ["groupSet", !!f.group],
  ["rows", rows],
])
