import { randomUUID } from "node:crypto"
import pg from "pg"
import { asActor, pool } from "./db.ts"
import { SERVICE_NAME, SERVICE_VERSION } from "./telemetry.ts"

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
  leaseSeconds?: number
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
export const OTLP_RETRY_BACKOFF_CAP_MS = 10_000
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const RETRYABLE = new Set([429, 502, 503, 504])

function parseHeaders(input: HeaderInput): Headers {
  const entries: [string, unknown][] = []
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
  const headers = new Headers()
  for (const [name, value] of entries) {
    if (!HEADER_NAME.test(name) || typeof value !== "string" || /[\r\n]/.test(value))
      throw new Error("OTLP_HEADERS has an unsafe header name or value")
    headers.set(name, value)
  }
  headers.set("content-type", "application/json")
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

export function validateOtlpOperatorConfig(endpoint = process.env.OTLP_ENDPOINT, headers = process.env.OTLP_HEADERS) {
  endpointUrl(endpoint)
  parseHeaders(headers)
}

const batchLimit = (value: number | undefined) => {
  const limit = value ?? 1000
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("otlp sink batch limit must be in [1,1000]")
  return limit
}
const attemptsLimit = (value: number | undefined) => {
  const attempts = value ?? 3
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 10) throw new Error("otlp retry attempts must be in [1,10]")
  return attempts
}
const positiveTimeout = (value: number | undefined, fallback: number, cap: number) => {
  const timeout = value ?? fallback
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > cap) throw new Error("otlp timeout outside its bound")
  return timeout
}
const leaseSecondsLimit = (value: number | undefined) => {
  const seconds = value ?? 60
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 3600) throw new Error("otlp cursor lease seconds must be in [1,3600]")
  return seconds
}
const retryDelay = (attempt: number, baseDelayMs: number) => {
  const bounded = Math.min(OTLP_RETRY_BACKOFF_CAP_MS, baseDelayMs * 2 ** (attempt - 1))
  return Math.floor(bounded * (0.5 + Math.random()))
}
const worstCasePassMs = (attempts: number, timeoutMs: number, baseDelayMs: number) => {
  let total = attempts * timeoutMs
  for (let attempt = 1; attempt < attempts; attempt++)
    total += Math.min(OTLP_RETRY_BACKOFF_CAP_MS, baseDelayMs * 2 ** (attempt - 1)) * 1.5
  return total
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
      // Maple's log-retention filter drops INFO records unless an audit clause holds; this is that clause, so an audit event is kept at any level.
      { key: "audit", value: { boolValue: true } },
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
        // The product name; Maple renames the Deployment name it derives for this pod's stdout logs to the same value (shared with the traces from server/telemetry.ts).
        stringAttribute("service.name", SERVICE_NAME),
        stringAttribute("service.version", SERVICE_VERSION),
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
const dateOrNull = (value: Date | string | null) => value === null ? null : value instanceof Date ? value : new Date(value)
const rejectedCount = (value: unknown) => {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const count = Number(value)
    if (Number.isSafeInteger(count)) return count
  }
  return null
}

type CursorRow = {
  seq: string
  retry_count: number | string
  next_retry_at: Date | string | null
  pending_last_seq: string | null
  dead_letters: string
  db_now: Date | string
}
type ReadPhase = {
  lease: boolean
  gated: boolean
  held: boolean
  skip: boolean
  events: OutboxRow[]
  deliverable: OutboxRow[]
  batchFirst: number
  batchLast: number
  databaseNow?: Date
}

/** One OTLP/HTTP logs sink pass. The pinned batch is immutable across retries; a partial or permanent rejection is held, never resent. */
export async function runOtlpSinkOnce(database: Connectable = pool, options: OtlpSinkOptions = {}): Promise<OtlpSinkResult> {
  return asActor({ actor: "system:outbox-sink", op: "outbox.otlp" }, async () => {
    const sink = options.sink ?? "otlp"
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(sink)) throw new Error("otlp sink name outside schema")
    const epoch = options.epoch ?? "1"
    const limit = batchLimit(options.limit)
    const maxAttempts = attemptsLimit(options.maxAttempts)
    const baseDelayMs = positiveTimeout(options.baseDelayMs, 250, OTLP_RETRY_BACKOFF_CAP_MS)
    const timeoutMs = positiveTimeout(options.timeoutMs, 5000, 30_000)
    const leaseSeconds = leaseSecondsLimit(options.leaseSeconds)
    if (worstCasePassMs(maxAttempts, timeoutMs, baseDelayMs) > leaseSeconds * 1000 / 2)
      throw new Error("otlp retry timing worst-case pass exceeds half the cursor lease")
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const url = endpointUrl(options.endpoint ?? process.env.OTLP_ENDPOINT)
    const headers = parseHeaders(options.headers ?? process.env.OTLP_HEADERS)
    const leaseToken: string = options.leaseToken ?? randomUUID()
    const state = {
      cursor: 0,
      retryCount: 0,
      deadLetters: 0,
      nextRetryAt: null as Date | null,
      pendingLastSeq: null as number | null,
    }

    const advance = async (client: pg.PoolClient, next: number, retries: number, dead: number) => {
      const result = await client.query<{ ok: boolean }>(
        `select noov_outbox_advance_cursor($1,$2,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7,$8::integer,$9::bigint) ok`,
        [sink, epoch, state.cursor, leaseToken, next, leaseToken, leaseSeconds, retries, dead],
      )
      return result.rows[0]?.ok === true
    }
    // retryDelayMs: the gate opens that long after the DATABASE clock (clock_timestamp() inside noov_outbox_pin_batch); null keeps it as is.
    const pin = async (client: pg.PoolClient, retries: number, retryDelayMs: number | null, pendingLastSeq: number) => {
      const result = await client.query<{ ok: boolean }>(
        `select noov_outbox_pin_batch($1,$2,$3::bigint,$4::uuid,$5,$6::integer,$7::integer,$8::bigint) ok`,
        [sink, epoch, state.cursor, leaseToken, leaseSeconds, retries, retryDelayMs, pendingLastSeq],
      )
      return result.rows[0]?.ok === true
    }
    const result = (values: Partial<OtlpSinkResult> = {}): OtlpSinkResult => ({
      read: 0,
      acked: 0,
      cursor: state.cursor,
      leaseToken,
      lease: true,
      held: false,
      retrying: false,
      attempts: 0,
      ackLabel: OTLP_ACK_LABEL,
      ...values,
    })

    const readBatch = async (): Promise<ReadPhase> => {
      const phase: ReadPhase = { lease: false, gated: false, held: false, skip: false, events: [], deliverable: [], batchFirst: 0, batchLast: 0 }
      const client = await database.connect()
      try {
        const existing = await client.query<CursorRow>(
          `select seq::text,retry_count,next_retry_at,pending_last_seq::text,dead_letters::text,clock_timestamp() db_now
           from outbox_cursor where sink=$1 and epoch=$2`, [sink, epoch])
        if (existing.rows[0]) {
          state.cursor = Number(existing.rows[0].seq)
          state.retryCount = Number(existing.rows[0].retry_count)
          state.deadLetters = Number(existing.rows[0].dead_letters)
          state.nextRetryAt = dateOrNull(existing.rows[0].next_retry_at)
          state.pendingLastSeq = existing.rows[0].pending_last_seq === null ? null : Number(existing.rows[0].pending_last_seq)
          phase.databaseNow = dateOrNull(existing.rows[0].db_now)!
        }
        if (!await advance(client, state.cursor, state.retryCount, state.deadLetters)) return phase
        phase.lease = true
        if (state.nextRetryAt && phase.databaseNow && state.nextRetryAt.getTime() > phase.databaseNow.getTime()) {
          phase.gated = true
          return phase
        }
        if (state.pendingLastSeq !== null && state.pendingLastSeq <= state.cursor) state.pendingLastSeq = null
        if (state.pendingLastSeq !== null) {
          phase.events = (await client.query<OutboxRow>(
            `select event_id,seq::text,at,class,type,schema,subject,subject_version,org_path,data from event_outbox
             where seq is not null and seq > $1 and seq <= $2 order by event_outbox.seq`,
            [state.cursor, state.pendingLastSeq])).rows
        } else {
          phase.events = (await client.query<OutboxRow>(
            `select event_id,seq::text,at,class,type,schema,subject,subject_version,org_path,data from event_outbox
             where seq is not null and seq > $1 order by event_outbox.seq limit $2`,
            [state.cursor, limit])).rows
          if (phase.events.length) {
            state.pendingLastSeq = Number(phase.events.at(-1)!.seq)
            if (!await pin(client, state.retryCount, null, state.pendingLastSeq)) {
              phase.lease = false
              phase.events = []
              return phase
            }
          }
        }
        if (!phase.events.length) return phase
        phase.batchFirst = Number(phase.events[0]!.seq)
        phase.batchLast = Number(phase.events.at(-1)!.seq)
        const holds = await client.query<{ first_seq: string; last_seq: string; reconciled_at: Date | null }>(
          `select first_seq::text,last_seq::text,reconciled_at from outbox_sink_hold
           where sink=$1 and epoch=$2 and first_seq <= $4 and $3 <= last_seq`,
          [sink, epoch, phase.batchFirst, phase.batchLast])
        const ranges: HoldRange[] = holds.rows.map((row) => ({ first: Number(row.first_seq), last: Number(row.last_seq), reconciled: !!row.reconciled_at }))
        if (ranges.some((range) => !range.reconciled)) {
          phase.held = true
          return phase
        }
        const reconciledRanges = ranges.filter((range) => range.reconciled)
        phase.deliverable = phase.events.filter((row) => row.class === "audit" && !inRanges(Number(row.seq), reconciledRanges))
        phase.skip = phase.deliverable.length === 0
        return phase
      } finally { client.release() }
    }

    const renewLease = async () => {
      const client = await database.connect()
      try { return await advance(client, state.cursor, state.retryCount, state.deadLetters) }
      finally { client.release() }
    }
    const finishAccepted = async (batchLast: number) => {
      const client = await database.connect()
      try {
        if (!await advance(client, batchLast, 0, state.deadLetters)) return false
        state.cursor = batchLast
        state.retryCount = 0
        state.nextRetryAt = null
        state.pendingLastSeq = null
        return true
      } finally { client.release() }
    }
    const finishRetry = async (failedAttempts: number) => {
      const retryCount = state.retryCount + Math.max(1, failedAttempts)
      const client = await database.connect()
      try {
        // The deadline is the database's clock plus this delay (noov_outbox_pin_batch), never the pod's.
        if (!await pin(client, retryCount, Math.ceil(retryDelay(retryCount, baseDelayMs)), state.pendingLastSeq!)) return false
        state.retryCount = retryCount
        return true
      } finally { client.release() }
    }
    const finishHold = async (firstHeld: number, lastHeld: number, deadCount: number, reason: string) => {
      const dead = state.deadLetters + deadCount
      const client = await database.connect()
      try {
        await client.query("begin")
        if (!await advance(client, state.cursor, 0, dead)) {
          await client.query("rollback").catch(() => {})
          return false
        }
        await client.query(`select noov_outbox_record_hold($1,$2,$3,$4,$5)`, [sink, epoch, firstHeld, lastHeld, reason])
        await client.query("commit")
        state.retryCount = 0
        state.nextRetryAt = null
        state.deadLetters = dead
        return true
      } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
      } finally { client.release() }
    }

    const phase = await readBatch()
    if (!phase.lease) return result({ lease: false })
    if (phase.gated) return result({ retrying: true })
    if (!phase.events.length) return result()
    if (phase.held) return result({ read: phase.events.length, held: true })
    if (phase.skip) {
      const finished = await finishAccepted(phase.batchLast)
      return finished
        ? result({ read: phase.events.length, acked: phase.events.length })
        : result({ read: phase.events.length, lease: false })
    }

    const body = requestBody(phase.deliverable, epoch)
    let outcome: { kind: "accepted" } | { kind: "retry"; reason: string } | { kind: "hold"; reason: string } = { kind: "retry", reason: "not attempted" }
    let attempts = 0
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (!await renewLease())
        return result({ read: phase.events.length, lease: false, attempts })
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
            const rejected = rejectedCount("rejectedLogRecords" in partial ? partial.rejectedLogRecords : 0)
            if (rejected === null) outcome = { kind: "hold", reason: "collector returned an invalid rejectedLogRecords count" }
            else if (rejected === 0) outcome = { kind: "accepted" }
            else outcome = { kind: "hold", reason: `partial rejection rejectedLogRecords=${rejected}` }
          }
        } else {
          if (response.body) await response.body.cancel().catch(() => {})
          if (RETRYABLE.has(response.status)) outcome = { kind: "retry", reason: `collector status ${response.status}` }
          else outcome = { kind: "hold", reason: `permanent collector status ${response.status}` }
        }
      } catch {
        outcome = { kind: "retry", reason: "transport error" }
      }
      if (outcome.kind === "accepted" || outcome.kind === "hold") break
      if (attempt < maxAttempts) await sleep(retryDelay(attempt, baseDelayMs))
    }

    if (outcome.kind === "accepted") {
      const finished = await finishAccepted(phase.batchLast)
      return finished
        ? result({ read: phase.events.length, acked: phase.events.length, attempts })
        : result({ read: phase.events.length, lease: false, attempts })
    }
    if (outcome.kind === "retry") {
      const finished = await finishRetry(attempts)
      return finished
        ? result({ read: phase.events.length, retrying: true, attempts })
        : result({ read: phase.events.length, lease: false, attempts })
    }

    const firstHeld = Number(phase.deliverable[0]!.seq)
    const lastHeld = Number(phase.deliverable.at(-1)!.seq)
    const finished = await finishHold(firstHeld, lastHeld, phase.deliverable.length, outcome.reason)
    return finished
      ? result({ read: phase.events.length, held: true, attempts })
      : result({ read: phase.events.length, lease: false, attempts })
  })
}
