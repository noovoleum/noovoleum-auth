import { randomUUID } from "node:crypto"
import pg from "pg"
import { asActor, pool } from "./db.ts"

type Connectable = { connect(): Promise<pg.PoolClient> }
type HeaderInput = string | Record<string, string> | undefined
export type OtlpSinkOptions = {
  sink?: string
  epoch?: string
  leaseToken?: string
  limit?: number
  endpoint?: string
  headers?: HeaderInput
  maxAttempts?: number
  baseDelayMs?: number
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}
export type OtlpSinkResult = {
  read: number
  acked: number
  cursor: number
  leaseToken: string
  lease: boolean
  held: boolean
  retrying: boolean
  attempts: number
  ackLabel: string
}

export const OTLP_ACK_LABEL = "collector hop accepted"
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const RETRYABLE = new Set([429, 502, 503, 504])

function parseHeaders(input: HeaderInput): Record<string, string> {
  const entries: [string, string][] = []
  if (typeof input === "string") {
    for (const part of input.split(",")) {
      if (!part.trim()) continue
      const equals = part.indexOf("=")
      if (equals < 1) throw new Error("OTLP_HEADERS entries must be name=value")
      entries.push([part.slice(0, equals).trim(), part.slice(equals + 1).trim()])
    }
  } else if (input) {
    entries.push(...Object.entries(input))
  }
  const headers: Record<string, string> = {}
  for (const [name, value] of entries) {
    if (!HEADER_NAME.test(name) || /[\r\n]/.test(value)) throw new Error(`OTLP_HEADERS has an unsafe header ${name}`)
    headers[name] = value
  }
  return headers
}

function endpointUrl(raw: string | undefined) {
  if (!raw) throw new Error("OTLP_ENDPOINT is required when the otlp audit sink is enabled")
  let endpoint: URL
  try { endpoint = new URL(raw) } catch { throw new Error("OTLP_ENDPOINT must be an absolute http(s) URL") }
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw new Error("OTLP_ENDPOINT must be an absolute http(s) collector base URL without credentials, query or fragment")
  return `${endpoint.origin}${endpoint.pathname.replace(/\/+$/, "")}/v1/logs`
}

const batchLimit = (value: number | undefined) => {
  const limit = value ?? 1000
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("otlp sink batch limit must be in [1,1000]")
  return limit
}
const attemptsLimit = (value: number | undefined) => {
  const attempts = value ?? 5
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 10) throw new Error("otlp retry attempts must be in [1,10]")
  return attempts
}
const positiveTimeout = (value: number | undefined, fallback: number, cap: number) => {
  const timeout = value ?? fallback
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > cap) throw new Error("otlp timeout outside its bound")
  return timeout
}
const retryDelay = (attempt: number, baseDelayMs: number) => {
  const bounded = Math.min(2000, baseDelayMs * 2 ** (attempt - 1))
  return Math.floor(bounded * (0.5 + Math.random()))
}

const stringAttribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
const intAttribute = (key: string, value: unknown) => ({ key, value: { intValue: String(value) } })

type OutboxRow = {
  event_id: string
  seq: string
  at: Date | string
  class: string
  type: string
  schema: number
  subject: string
  subject_version: string | number
  org_path: string[]
  data: unknown
}

function logRecord(row: OutboxRow, epoch: string) {
  const at = row.at instanceof Date ? row.at : new Date(row.at)
  const millis = at.getTime()
  if (!Number.isFinite(millis)) throw new Error("outbox row has an invalid sequenced time")
  const occurred = at.toISOString()
  return {
    timeUnixNano: (BigInt(Math.trunc(millis)) * 1_000_000n).toString(),
    severityNumber: 9,
    severityText: "INFO",
    body: {
      stringValue: JSON.stringify({
        event_id: row.event_id,
        seq: row.seq,
        at: occurred,
        class: row.class,
        type: row.type,
        schema: row.schema,
        subject: row.subject,
        subject_version: String(row.subject_version),
        org_path: row.org_path,
        data: row.data,
      }),
    },
    attributes: [
      stringAttribute("event_id", row.event_id),
      intAttribute("seq", row.seq),
      stringAttribute("epoch", epoch),
      stringAttribute("class", row.class),
      stringAttribute("type", row.type),
      stringAttribute("subject", row.subject),
      intAttribute("schema", row.schema),
      intAttribute("subject_version", row.subject_version),
      { key: "org_path", value: { arrayValue: { values: row.org_path.map((org) => ({ stringValue: org })) } } },
    ],
  }
}

const requestBody = (rows: OutboxRow[], epoch: string) => JSON.stringify({
  resourceLogs: [{
    resource: {
      attributes: [
        stringAttribute("service.name", "noovoleum-auth"),
        stringAttribute("service.version", "1"),
      ],
    },
    scopeLogs: [{
      scope: { name: "noovoleum-auth.outbox", version: "1" },
      logRecords: rows.map((row) => logRecord(row, epoch)),
    }],
  }],
})

type HoldRange = { first: number; last: number; reconciled: boolean }
const inRanges = (seq: number, ranges: HoldRange[]) => ranges.some((range) => range.first <= seq && seq <= range.last)

/** One OTLP/HTTP logs sink pass. The batch is immutable across retries; a partial or permanent rejection is held, never resent. */
export async function runOtlpSinkOnce(database: Connectable = pool, options: OtlpSinkOptions = {}): Promise<OtlpSinkResult> {
  return asActor({ actor: "system:outbox-sink", op: "outbox.otlp" }, async () => {
    const sink = options.sink ?? "otlp"
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(sink)) throw new Error("otlp sink name outside schema")
    const epoch = options.epoch ?? "1"
    const limit = batchLimit(options.limit)
    const maxAttempts = attemptsLimit(options.maxAttempts)
    const baseDelayMs = positiveTimeout(options.baseDelayMs, 250, 2000)
    const timeoutMs = positiveTimeout(options.timeoutMs, 5000, 30_000)
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const url = endpointUrl(options.endpoint ?? process.env.OTLP_ENDPOINT)
    const headers = { ...parseHeaders(options.headers ?? process.env.OTLP_HEADERS), "content-type": "application/json" }
    const client = await database.connect()
    try {
      const leaseToken: string = options.leaseToken ?? randomUUID()
      const existing = await client.query<{ seq: string; retry_count: number; dead_letters: string }>(
        `select seq::text,retry_count,dead_letters::text from outbox_cursor where sink=$1 and epoch=$2`, [sink, epoch])
      let cursor = existing.rows[0] ? Number(existing.rows[0]!.seq) : 0
      const retryCount = Number(existing.rows[0]?.retry_count ?? 0)
      const deadLetters = Number(existing.rows[0]?.dead_letters ?? 0)
      const advance = (next: number, retries: number, dead: number, token = leaseToken) => client.query<{ ok: boolean }>(
        `select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
        [sink, epoch, cursor, token, next, token, 60, retries, dead])
      const claimed = await advance(cursor, retryCount, deadLetters)
      if (!claimed.rows[0]?.ok) return { read: 0, acked: 0, cursor, leaseToken, lease: false, held: false, retrying: false, attempts: 0, ackLabel: OTLP_ACK_LABEL }

      const events = await client.query<OutboxRow>(
        `select event_id,seq::text,at,class,type,schema,subject,subject_version,org_path,data from event_outbox
         where seq is not null and seq > $1 order by event_outbox.seq limit $2`, [cursor, limit])
      if (!events.rows.length) return { read: 0, acked: 0, cursor, leaseToken, lease: true, held: false, retrying: false, attempts: 0, ackLabel: OTLP_ACK_LABEL }

      const batchFirst = Number(events.rows[0]!.seq)
      const batchLast = Number(events.rows.at(-1)!.seq)
      const holds = await client.query<{ first_seq: string; last_seq: string; reconciled_at: Date | null }>(
        `select first_seq::text,last_seq::text,reconciled_at from outbox_sink_hold
         where sink=$1 and epoch=$2 and first_seq <= $4 and $3 <= last_seq`, [sink, epoch, batchFirst, batchLast])
      const ranges: HoldRange[] = holds.rows.map((row) => ({ first: Number(row.first_seq), last: Number(row.last_seq), reconciled: !!row.reconciled_at }))
      if (ranges.some((range) => !range.reconciled)) {
        return { read: events.rows.length, acked: 0, cursor, leaseToken, lease: true, held: true, retrying: false, attempts: 0, ackLabel: OTLP_ACK_LABEL }
      }
      const reconciledRanges = ranges.filter((range) => range.reconciled)
      const deliverable = events.rows.filter((row) => row.class === "audit" && !inRanges(Number(row.seq), reconciledRanges))
      const finishSkippedOnly = async () => {
        const advanced = await advance(batchLast, 0, deadLetters)
        if (!advanced.rows[0]?.ok) throw new Error("otlp sink cursor lease lost")
        cursor = batchLast
        return { read: events.rows.length, acked: events.rows.length, cursor, leaseToken, lease: true, held: false, retrying: false, attempts: 0, ackLabel: OTLP_ACK_LABEL }
      }
      if (!deliverable.length) return await finishSkippedOnly()

      const body = requestBody(deliverable, epoch)
      let outcome: { kind: "accepted" } | { kind: "retry"; reason: string } | { kind: "hold"; reason: string } = { kind: "retry", reason: "not attempted" }
      let attempts = 0
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        attempts = attempt
        try {
          const response = await fetch(url, {
            method: "POST",
            headers,
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
          })
          if (response.status === 200) {
            const text = await response.text()
            let parsed: unknown = {}
            let malformed = false
            if (text.trim()) {
              try { parsed = JSON.parse(text) } catch { malformed = true }
            }
            if (malformed || !object(parsed) || ("partialSuccess" in parsed && parsed.partialSuccess !== undefined && !object(parsed.partialSuccess))) {
              outcome = { kind: "hold", reason: "collector returned an unreadable success body" }
            } else {
              const partial = object(parsed.partialSuccess) ? parsed.partialSuccess : {}
              const rejected = Number(partial.rejectedLogRecords ?? 0)
              if (!Number.isSafeInteger(rejected) || rejected < 0) outcome = { kind: "hold", reason: "collector returned an invalid rejectedLogRecords count" }
              else if (rejected === 0) outcome = { kind: "accepted" }
              else outcome = { kind: "hold", reason: `partial rejection rejectedLogRecords=${rejected}` }
            }
          } else if (RETRYABLE.has(response.status)) {
            outcome = { kind: "retry", reason: `collector status ${response.status}` }
          } else {
            outcome = { kind: "hold", reason: `permanent collector status ${response.status}` }
          }
        } catch {
          outcome = { kind: "retry", reason: "transport error" }
        }
        if (outcome.kind === "accepted" || outcome.kind === "hold") break
        if (attempt < maxAttempts) await sleep(retryDelay(attempt, baseDelayMs))
      }

      if (outcome.kind === "accepted") {
        const advanced = await advance(batchLast, 0, deadLetters)
        if (!advanced.rows[0]?.ok) throw new Error("otlp sink cursor lease lost")
        cursor = batchLast
        return { read: events.rows.length, acked: events.rows.length, cursor, leaseToken, lease: true, held: false, retrying: false, attempts, ackLabel: OTLP_ACK_LABEL }
      }
      if (outcome.kind === "retry") {
        const renewed = await advance(cursor, retryCount + 1, deadLetters)
        if (!renewed.rows[0]?.ok) throw new Error("otlp sink cursor lease lost")
        return { read: events.rows.length, acked: 0, cursor, leaseToken, lease: true, held: false, retrying: true, attempts, ackLabel: OTLP_ACK_LABEL }
      }

      const firstHeld = Number(deliverable[0]!.seq)
      const lastHeld = Number(deliverable.at(-1)!.seq)
      await client.query(`select noov_outbox_record_hold($1,$2,$3,$4,$5)`, [sink, epoch, firstHeld, lastHeld, outcome.reason])
      const dead = deadLetters + deliverable.length
      const renewed = await advance(cursor, 0, dead)
      if (!renewed.rows[0]?.ok) throw new Error("otlp sink cursor lease lost")
      return { read: events.rows.length, acked: 0, cursor, leaseToken, lease: true, held: true, retrying: false, attempts, ackLabel: OTLP_ACK_LABEL }
    } finally { client.release() }
  })
}
