// Audit log reads: validated filters, (at,id) keyset pages, server-side PII masking and CSV export encoding.
import { isIP } from "node:net"
import { ManifestError } from "./manifest-error.ts"
import type { Reader } from "./db.ts"

export type AuditCursor = { at: string; id: string }
export type AuditFilters = {
  before?: AuditCursor
  beforeRaw?: string
  from?: string
  to?: string
  actor?: string
  action?: string
  q?: string
  limit: number
}
export type AuditRow = { id: string; at: string; actor: string; what: string; detail: unknown }

const bad = (code: string, detail = code): never => { throw new ManifestError(400, code, detail) }
const iso = (value: string, endOfDay: boolean) => {
  if (value.length > 64) return undefined
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const ms = Date.parse(dateOnly && endOfDay ? `${value}T23:59:59.999Z` : value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}
const cursor = (raw: string): AuditCursor => {
  try {
    if (raw.length > 200) throw 0
    const value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || typeof value[1] !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value[0]) || !iso(value[0], false) || !/^\d{1,20}$/.test(value[1])) throw 0
    return { at: value[0], id: value[1] }
  } catch { return bad("invalid_cursor") }
}
export const encodeCursor = (row: AuditRow) => Buffer.from(JSON.stringify([row.at, row.id])).toString("base64url")

/** Parse list/export query parameters. Dates are ISO; a date-only `to` means the end of that UTC day, matching the console's date input. */
export function auditFilters(input: URLSearchParams | Record<string, string | undefined>): AuditFilters {
  const get = (name: string) => input instanceof URLSearchParams ? input.get(name) ?? undefined : input[name]
  const out: AuditFilters = { limit: 50 }
  const limit = get("limit")
  if (limit !== undefined) {
    if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) bad("invalid_limit")
    out.limit = Number(limit)
  }
  for (const name of ["from", "to"] as const) {
    const value = get(name)
    if (value !== undefined && value !== "") {
      const parsed = iso(value, name === "to")
      if (!parsed) bad("invalid_time")
      out[name] = parsed
    }
  }
  const actor = get("actor")
  if (actor) {
    if (actor.length > 200) bad("invalid_actor")
    out.actor = actor
  }
  const action = get("action")
  if (action) {
    if (action.length > 128 || /[\u0000-\u001f\u007f]/.test(action)) bad("invalid_action")
    out.action = action
  }
  const q = get("q")
  if (q) {
    if (q.length > 100) bad("invalid_query")
    out.q = q
  }
  const before = get("before")
  if (before) {
    out.before = cursor(before)
    out.beforeRaw = before
  }
  return out
}

function where(f: AuditFilters, orgId?: string) {
  const sql: string[] = [], values: unknown[] = []
  const add = (expression: (n: number) => string, value: unknown) => {
    values.push(value)
    sql.push(expression(values.length))
  }
  if (orgId) add((n) => `detail->>'orgId' = $${n}`, orgId)
  if (f.from) add((n) => `at >= $${n}::timestamptz`, f.from)
  if (f.to) add((n) => `at <= $${n}::timestamptz`, f.to)
  if (f.actor) add((n) => `actor = $${n}`, f.actor)
  if (f.action) add((n) => `starts_with(what, $${n})`, f.action)
  if (f.q) {
    values.push(f.q)
    const n = values.length
    sql.push(`(strpos(what, $${n}) > 0 or strpos(detail::text, $${n}) > 0)`)
  }
  if (f.before) {
    values.push(f.before.at, f.before.id)
    const at = values.length - 1, id = values.length
    sql.push(`(at < $${at}::timestamptz or (at = $${at}::timestamptz and id < $${id}::bigint))`)
  }
  return { sql: sql.length ? `where ${sql.join(" and ")}` : "", values }
}

export async function selectAuditPage(c: Reader, f: AuditFilters, orgId?: string) {
  const w = where(f, orgId)
  const { rows } = await c.query<AuditRow>(`select id::text, to_char((at at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, actor, what, detail from acl_audit ${w.sql} order by at desc, id desc limit ${f.limit + 1}`, w.values)
  const items = rows.slice(0, f.limit)
  return { items, next: rows.length > f.limit ? encodeCursor(items.at(-1)!) : null }
}

export async function selectAuditExport(c: Reader, f: AuditFilters, orgId?: string) {
  const w = where({ ...f, before: undefined, limit: 10_000 }, orgId)
  const { rows } = await c.query<AuditRow>(`select id::text, to_char((at at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, actor, what, detail from acl_audit ${w.sql} order by at desc, id desc limit 10001`, w.values)
  return rows.slice(0, 10_000)
}

const EMAIL = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g
const IPV6 = /(?<![0-9A-Fa-f:])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![0-9A-Fa-f:])/g
const maskString = (s: string) => s
  .replace(EMAIL, (email) => `${email[0]!}***@${email.slice(email.indexOf("@") + 1)}`)
  .replace(IPV4, (ip) => isIP(ip) === 4 ? `${ip.split(".").slice(0, 3).join(".")}.x` : ip)
  .replace(IPV6, (ip) => isIP(ip) === 6 ? `${ip.split(":", 1)[0]}::x` : ip)
export function maskPii(value: unknown): unknown {
  if (typeof value === "string") return maskString(value)
  if (Array.isArray(value)) return value.map(maskPii)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [maskString(k), maskPii(v)]))
  return value
}
export const presentAudit = (row: AuditRow, pii: boolean) => ({
  at: row.at,
  actor: pii ? row.actor : maskString(row.actor),
  what: row.what,
  detail: pii ? row.detail : maskPii(row.detail),
})

const csvCell = (value: unknown) => {
  let s = String(value ?? "")
  if (/^[\t\r ]*[=+\-@]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}
export function auditCsv(rows: AuditRow[], pii: boolean) {
  const body = rows.map((row) => {
    const shown = presentAudit(row, pii)
    return [row.id, shown.at, shown.actor, shown.what, JSON.stringify(shown.detail ?? null)].map(csvCell).join(",")
  })
  return `${["id", "at", "actor", "what", "detail"].join(",")}\n${body.join("\n")}${body.length ? "\n" : ""}`
}

export const auditFilterSummary = (f: AuditFilters) => Object.fromEntries(
  (["from", "to", "actor", "action", "q"] as const).flatMap((k) => f[k] ? [[k, f[k]]] : []),
)
