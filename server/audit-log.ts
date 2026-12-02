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
  toExclusive?: boolean
  actor?: string
  action?: string
  q?: string
  limit: number
}
export type AuditRow = { id: string; at: string; actor: string; what: string; detail: unknown }

const bad = (code: string, detail = code): never => { throw new ManifestError(400, code, detail) }
const CONTROL = /[\u0000-\u001f\u007f]/
const days = (year: number, month: number) => [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
const validDate = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= days(y, m)

function iso(value: string, endOfDay: boolean): { value: string; ms: number; exclusive: boolean } | undefined {
  if (value.length > 64) return undefined
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (dateOnly) {
    const [, y, m, d] = dateOnly.map(Number)
    if (!validDate(y!, m!, d!)) return undefined
    const ms = Date.parse(`${value}T00:00:00Z`)
    if (!endOfDay) return { value: new Date(ms).toISOString(), ms, exclusive: false }
    const next = ms + 86_400_000
    return { value: new Date(next).toISOString(), ms: next, exclusive: true }
  }
  const full = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!full) return undefined
  const [, yy, mm, dd, hh, mi, ss, zone] = full
  const [y, m, d, h, min, sec] = [yy, mm, dd, hh, mi, ss].map(Number)
  const offset = zone === "Z" ? 0 : Number(zone!.slice(1, 3))
  if (!validDate(y!, m!, d!) || h! > 23 || min! > 59 || sec! > 59 || offset > 14 || Number(zone?.slice(4) ?? 0) > 59) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? { value, ms, exclusive: false } : undefined
}

const BIGINT_MAX = 9223372036854775807n
const INSTANT_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/
const cursor = (raw: string): AuditCursor => {
  try {
    if (!raw || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw 0
    const text = Buffer.from(raw, "base64url").toString("utf8")
    if (Buffer.from(text, "utf8").toString("base64url") !== raw) throw 0
    const value = JSON.parse(text) as unknown
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || typeof value[1] !== "string") throw 0
    if (!INSTANT_Z.test(value[0]) || !iso(value[0], false) || !/^(0|[1-9]\d*)$/.test(value[1])) throw 0
    const id = BigInt(value[1])
    if (id < 1n || id > BIGINT_MAX) throw 0
    return { at: value[0], id: value[1] }
  } catch { return bad("invalid_cursor") }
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
  const parsed: Partial<Record<"from" | "to", { value: string; ms: number; exclusive: boolean }>> = {}
  for (const name of ["from", "to"] as const) {
    const value = get(name)
    if (value !== undefined && value !== "") {
      const p = iso(value, name === "to")
      if (!p) bad("invalid_time")
      const valid = p!
      parsed[name] = valid
      out[name] = valid.value
      if (name === "to") out.toExclusive = valid.exclusive
    }
  }
  if (parsed.from && parsed.to && parsed.from.ms > parsed.to.ms) bad("invalid_range")
  const actor = get("actor")
  if (actor) {
    if (actor.length > 200 || CONTROL.test(actor)) bad("invalid_actor")
    out.actor = actor
  }
  const action = get("action")
  if (action) {
    if (action.length > 128 || CONTROL.test(action)) bad("invalid_action")
    out.action = action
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
function where(f: AuditFilters, orgId: string | undefined, pii: boolean) {
  if (f.actor && !pii && !PSEUDONYMOUS_ACTOR.test(f.actor)) return { error: new ManifestError(400, "invalid_filter") }
  const sql: string[] = [], values: unknown[] = []
  const add = (expression: (n: number) => string, value: unknown) => {
    values.push(value)
    sql.push(expression(values.length))
  }
  if (orgId) add((n) => `a.detail->>'orgId' = $${n}`, orgId)
  if (f.from) add((n) => `a.at >= $${n}::timestamptz`, f.from)
  if (f.to) add((n) => `a.at ${f.toExclusive ? "<" : "<="} $${n}::timestamptz`, f.to)
  if (f.actor) add((n) => `a.actor = $${n}`, f.actor)
  if (f.action) add((n) => `starts_with(a.what, $${n})`, f.action)
  if (f.q) {
    values.push(f.q)
    const n = values.length
    sql.push(pii ? `(strpos(a.what, $${n}) > 0 or strpos(a.detail::text, $${n}) > 0)` : `strpos(a.what, $${n}) > 0`)
  }
  if (f.before) {
    values.push(f.before.at, f.before.id)
    const at = values.length - 1, id = values.length
    sql.push(`(a.at < $${at}::timestamptz or (a.at = $${at}::timestamptz and a.id < $${id}::bigint))`)
  }
  return { sql: sql.length ? `where ${sql.join(" and ")}` : "", values }
}

const PROJECTION = `a.id::text as id, to_char((a.at at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, a.actor, a.what, a.detail`
export type AuditSelection =
  | { kind: "invalid"; error: ManifestError }
  | { kind: "page"; items: AuditRow[]; next: string | null }
  | { kind: "rows"; rows: AuditRow[] }

export async function selectAuditPage(c: Reader, f: AuditFilters, orgId?: string, pii = false): Promise<AuditSelection> {
  const w = where(f, orgId, pii)
  if ("error" in w) return { kind: "invalid", error: w.error! }
  const { rows } = await c.query<AuditRow>(`select ${PROJECTION} from acl_audit a ${w.sql} order by a.at desc, a.id desc limit ${f.limit + 1}`, w.values)
  const items = rows.slice(0, f.limit)
  return { kind: "page", items, next: rows.length > f.limit ? encodeCursor(items.at(-1)!) : null }
}

export async function selectAuditExport(c: Reader, f: AuditFilters, orgId?: string, pii = false): Promise<AuditSelection> {
  const w = where({ ...f, before: undefined, limit: 10_000 }, orgId, pii)
  if ("error" in w) return { kind: "invalid", error: w.error! }
  const { rows } = await c.query<AuditRow>(`select ${PROJECTION} from acl_audit a ${w.sql} order by a.at desc, a.id desc limit 10001`, w.values)
  return { kind: "rows", rows: rows.slice(0, 10_000) }
}

const EMAIL_TOKEN = /\S+@\S+/g
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g
const IPV6_TOKEN = /\[?[0-9A-Fa-f:.]+(?:%[A-Za-z0-9._-]+)?\]?/g
const maskEmail = (token: string) => {
  const at = token.indexOf("@")
  if (at < 1 || !token.slice(at + 1).includes(".")) return token
  return `${token[0]!}***@${token.slice(at + 1)}`
}
const maskIpToken = (raw: string) => {
  let token = raw
  if (token.startsWith("[") && token.endsWith("]")) token = token.slice(1, -1)
  const leading = token.startsWith(":") && !token.startsWith("::") ? ":" : ""
  const trailing = token.endsWith(":") && !token.endsWith("::") ? ":" : ""
  if (leading) token = token.slice(1)
  if (trailing) token = token.slice(0, -1)
  const address = token.split("%", 1)[0]!
  const version = isIP(address)
  if (!version) return raw
  const mask = version === 4 ? `${address.split(".").slice(0, 3).join(".")}.x` : `${address.split(":", 1)[0]}::x`
  return `${leading}${mask}${trailing}`
}
const maskString = (s: string) => s
  .replace(EMAIL_TOKEN, maskEmail)
  .replace(IPV6_TOKEN, maskIpToken)
  .replace(IPV4, (ip) => isIP(ip) === 4 ? `${ip.split(".").slice(0, 3).join(".")}.x` : ip)
export function maskPii(value: unknown): unknown {
  if (typeof value === "string") return maskString(value)
  if (Array.isArray(value)) return value.map(maskPii)
  if (value && typeof value === "object") {
    const seen = new Map<string, number>()
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, v]) => {
      const base = maskString(key)
      const count = (seen.get(base) ?? 0) + 1
      seen.set(base, count)
      return [count === 1 ? base : `${base}#${count}`, maskPii(v)]
    }))
  }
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
  if (/^(?:[\t\r\n ]*[=+\-@]|[\u0000-\u001f\u007f])/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}
export function auditCsv(rows: AuditRow[], pii: boolean) {
  const body = rows.map((row) => {
    const shown = presentAudit(row, pii)
    return [row.id, shown.at, shown.actor, shown.what, JSON.stringify(shown.detail ?? null)].map(csvCell).join(",")
  })
  return `${["id", "at", "actor", "what", "detail"].join(",")}\n${body.join("\n")}${body.length ? "\n" : ""}`
}

/** Receipt metadata: filter presence and safe structured values, never arbitrary actor/search strings. */
export const auditReceipt = (f: AuditFilters, orgId: string | undefined, rows: number) => Object.fromEntries([
  ["scope", orgId ? "org" : "system"],
  ...(orgId ? [["orgId", orgId] as const] : []),
  ...(f.from ? [["from", f.from] as const] : []),
  ...(f.to ? [["to", f.to] as const] : []),
  ...(f.action ? [["action", f.action] as const] : []),
  ["actorSet", !!f.actor],
  ["qSet", !!f.q],
  ["rows", rows],
])
