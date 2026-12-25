// APPROVALS §8.4 / CONSOLE §4.4: bounded, indexed passes over rows that already exist, run once a minute by their own
// worker, each emitting deduplicated audit-class `security.alert` rows. Deliberately not part of a sink loop: a sink that
// has stopped must not be the thing asked to report that it stopped.
import { createHmac } from "node:crypto"
import pg from "pg"
import { asActor, pool } from "./db.ts"
import { writeAudit } from "./audit-write.ts"
import { configuredSinks } from "./outbox.ts"

type Connectable = { connect(): Promise<pg.PoolClient> }
type DetectionInput = {
  detection: string
  detectionKey: string
  userId?: string
  orgId?: string
  sink?: string
  epoch?: string
  lagSeconds?: number
  firstSeq?: number
  lastSeq?: number
  rows?: number
  added?: string[]
}
export type DetectionOptions = { sinks?: string[]; secret?: string; retentionBytes?: number }
export type DetectionSummary = { failedSigninBursts: number; platformRoleGrants: number; ceilingsWidened: number; sinkLag: number }

/** The same alert about the same subject inside this window is one event, whatever the pass cadence or replica count. */
const DEDUP_WINDOW = "10 minutes"
const BURST_WINDOW = "5 minutes"
const BURST_THRESHOLD = 6
const SCAN_LIMIT = 200
/** Per-subject candidate cap for the window scans: bounds a single flooding org/user without hiding other subjects. */
const EVENT_LIMIT = 50
const SINK_LAG_SECONDS = 10 * 60
/** APPROVALS §8.3 keeps hot spool rows for a lagging sink up to 7 days or 2 GiB and has the watchdog alert at 50 %. */
const RETENTION_BYTES = 2 * 1024 ** 3
const HALF = 0.5
const MAX_SINKS = 32

const key = (secret: string, material: string) => createHmac("sha256", secret).update(material).digest("base64url").slice(0, 32)
const actions = (permissions: unknown) => {
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) return [] as string[]
  return Object.entries(permissions as Record<string, unknown>).flatMap(([resource, acts]) =>
    Array.isArray(acts) ? acts.filter((a): a is string => typeof a === "string").map((action) => `${resource}:${action}`) : [])
}
const subjectOf = (input: DetectionInput) => `detection:${input.detection}:${input.detectionKey}`

/** One candidate, one transaction. The transaction-level advisory lock makes the read-check-write dedup serial across
 *  replicas; a failure is contained to its own candidate, so a row that cannot be written as an alert never blocks the
 *  alerts after it (the sink watchdog is evaluated last and must not be silenced by a bad role or ceiling row). */
async function emitAlerts(c: pg.PoolClient, inputs: DetectionInput[]) {
  let emitted = 0
  for (const input of inputs) {
    await c.query("begin")
    try {
      const subject = subjectOf(input)
      await c.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`security.alert:${subject}`])
      const prior = (await c.query<{ data: { added?: unknown } }>(`select data from event_outbox
        where type='security.alert' and subject=$1 and at >= clock_timestamp() - $2::interval
        order by at desc, event_id desc limit 50`, [subject, DEDUP_WINDOW])).rows as { data: { added?: unknown } }[]
      // A widened ceiling alert is only a duplicate when it already names every permission this pass found added: a later,
      // different widening inside the window is new security evidence, while repeated passes over the same window dedup.
      const duplicate = input.detection === "ceiling_widened"
        ? prior.some((row) => {
            const added = row.data?.added
            return Array.isArray(added) && (input.added ?? []).every((p) => added.includes(p))
          })
        : prior.length > 0
      if (!duplicate) {
        await writeAudit(c, "system:detections", "security.alert", input)
        emitted++
      }
      await c.query("commit")
    } catch (e) {
      await c.query("rollback").catch(() => {})
      console.warn(`outbox detections: alert not written (${(e as Error).name})`)
    }
  }
  return emitted
}

/** Per account and per client IP. The identity is the resolved user id, else the lowercased submitted address - never the
 *  verbatim spelling, so case variants of one address count as one attacker, not many. Rows that resolve to neither (the
 *  address was erased) count towards no identity and raise nothing. The user id takes precedence: a burst whose rows
 *  straddle the resolution boundary (identity added or erased mid-window) splits into per-identity alerts rather than
 *  merging - the attacker-controllable spelling is only the fallback, not the primary key. */
async function failedSigninBursts(c: pg.PoolClient, secret: string) {
  const { rows } = await c.query<{ user_id: string | null; account: string | null; ip: string | null; rows: string }>(
    `select nullif(a.detail->>'userId','') user_id,
            coalesce(nullif(a.detail->>'userId',''), lower(nullif(p.pii->>'email',''))) account,
            nullif(p.pii->>'ip','') ip, count(*)::text rows
     from acl_audit a left join acl_audit_pii p on p.audit_id=a.id and p.slot='detail'
     where a.what='auth.login.failed' and a.at >= clock_timestamp() - $1::interval
       and coalesce(nullif(a.detail->>'userId',''), lower(nullif(p.pii->>'email',''))) is not null
     group by 1,2,3 having count(*) >= $2 order by count(*) desc limit $3`, [BURST_WINDOW, BURST_THRESHOLD, SCAN_LIMIT])
  return rows.map((row) => {
    const account = row.user_id ? `u:${row.user_id}` : `e:${row.account}`
    return {
      detection: "failed_signin_burst",
      detectionKey: key(secret, `${account}|${row.ip ?? "-"}`),
      ...(row.user_id ? { userId: row.user_id } : {}),
      rows: Number(row.rows),
    } satisfies DetectionInput
  })
}

/** A `platform_*` role the staff member did not hold before. Removals and tenant roles are not grants. Every in-window
 *  update is a candidate (EVENT_LIMIT per user, users capped most-recent-first by SCAN_LIMIT) - never a global row cap
 *  (that keeps the OLDEST rows and drops the newest, the 2026-12-15..17 hosted-shard silence) and never only the
 *  newest update per user (a follow-up tenant-role update in the window would hide the grant that precedes it). */
async function platformRoleGrants(c: pg.PoolClient) {
  const { rows } = await c.query<{ data: Record<string, unknown> }>(
    `with windowed as (
       select data, at, event_id from event_outbox
         where type in ('platform.staff.roles_updated','platform.elevation.approved','platform.elevation.self_approved')
         and data->>'user_id' is not null and at >= clock_timestamp() - $1::interval
     ), users as (
       select data->>'user_id' uid from windowed group by 1 order by max(at) desc limit $2
     )
     select w.data from users u
     join lateral (
       select data, at, event_id from windowed w where w.data->>'user_id' = u.uid
       order by at, event_id limit $3
     ) w on true`, [DEDUP_WINDOW, SCAN_LIMIT, EVENT_LIMIT])
  return rows.flatMap(({ data }) => {
    const userId = typeof data.user_id === "string" ? data.user_id : undefined
    const orgId = typeof data.org_id === "string" ? data.org_id : undefined
    if (!userId || !orgId) return []
    const before = new Set(Array.isArray(data.previous_roles) ? data.previous_roles : [])
    const now = Array.isArray(data.roles) ? data.roles : []
    const added = now.filter((role): role is string => typeof role === "string" && role.startsWith("platform_") && !before.has(role)).sort()
    return added.length ? [{ detection: "platform_role_granted", detectionKey: userId, userId, orgId, added } satisfies DetectionInput] : []
  })
}

/** Permissions the ceiling of an org has NOW that it did not have before the dedup window: one NET candidate per org,
 *  its newest in-window event compared with the LAST ceiling before the window (looked up in the FULL history; a subject
 *  with no pre-window history falls back to its earliest in-window event, which is its baseline). No global row cap (that
 *  keeps the OLDEST rows and drops the newest, the 2026-12-15..17 hosted-shard silence) and no per-org candidate cap: a
 *  flood of later updates cannot push a widening out of view because none of them is a candidate of its own, and the net
 *  diff of the newest against the pre-window state names the added permissions however many events carried them. Orgs are
 *  capped most-recent-first by SCAN_LIMIT. A narrowing after a widening back to the pre-window state is net-zero and
 *  raises nothing: the alert reports what the current ceiling allows that it did not before the window. */
async function widenedCeilings(c: pg.PoolClient) {
  const { rows } = await c.query<{ data: Record<string, unknown>; previous: Record<string, unknown> }>(
    `with windowed as (
       select subject, data, at, event_id from event_outbox where type='org.ceiling.updated'
         and at >= clock_timestamp() - $1::interval
     ), subjects as (
       select subject from windowed group by subject order by max(at) desc limit $2
     ), candidate as (
       select distinct on (subject) subject, data, at, event_id from windowed
       order by subject, at desc, event_id desc
     ), baseline as (
       select s.subject, coalesce(
         (select p.data from event_outbox p where p.type='org.ceiling.updated' and p.subject = s.subject
            and p.at < clock_timestamp() - $1::interval
          order by p.at desc, p.event_id desc limit 1),
         (select w0.data from windowed w0 where w0.subject = s.subject order by w0.at, w0.event_id limit 1)
       ) previous
       from subjects s
     )
     select c.data, b.previous from subjects s
     join candidate c on c.subject = s.subject
     join baseline b on b.subject = s.subject
     where b.previous is not null`, [DEDUP_WINDOW, SCAN_LIMIT])
  return rows.flatMap((row) => {
    const orgId = typeof row.data.org_id === "string" ? row.data.org_id : undefined
    if (!orgId) return []
    const before = new Set(actions(row.previous.permissions))
    const added = [...new Set(actions(row.data.permissions).filter((action) => !before.has(action)))].sort()
    return added.length ? [{ detection: "ceiling_widened", detectionKey: orgId, orgId, added }] : []
  })
}

/** Out-of-band sink watchdog (CONSOLE §4.4): each configured sink's acknowledged cursor against the sequencer's last seq.
 *  Lag is the age of the oldest row the sink has not acknowledged. The age half of the retention budget (3.5 days) always
 *  meets the 10-minute rule first, so only the byte half (1 GiB) adds a condition of its own. */
async function laggingSinks(c: pg.PoolClient, sinks: string[], retentionBytes: number) {
  const { rows: [counter] } = await c.query<{ next_seq: string | null }>(`select next_seq::text from outbox_counter where one`)
  const lastSeq = Number(counter?.next_seq ?? 0)
  if (!lastSeq || !sinks.length) return []
  const out: DetectionInput[] = []
  for (const sink of sinks.slice(0, MAX_SINKS)) {
    // A sink without a cursor row has acknowledged nothing: the sinks themselves start it at 0 (outbox.ts).
    const { rows: [cursor] } = await c.query<{ epoch: string; seq: string }>(`select epoch, seq::text from outbox_cursor where sink=$1 and epoch='1'`, [sink])
    const cursorSeq = Number(cursor?.seq ?? 0)
    if (cursorSeq >= lastSeq) continue
    // Order by the table's column: a bare `seq` is the text output column here, where '10' sorts before '9'.
    const { rows: [oldest] } = await c.query<{ seq: string; lag_seconds: number }>(
      `select seq::text, greatest(0, floor(extract(epoch from clock_timestamp() - at)))::int lag_seconds
       from event_outbox where seq is not null and seq > $1 order by event_outbox.seq limit 1`, [cursorSeq])
    if (!oldest) continue // nothing left to deliver: the range was purged under a verified archive
    const lagSeconds = Number(oldest.lag_seconds)
    let estimatedBytes = 0
    if (lagSeconds < SINK_LAG_SECONDS) {
      // pg_column_size(event_outbox.*) is the row's on-disk size, compressed or out-of-line payloads included. The range is
      // extrapolated from its first 10 000 rows; ponytail: sum exactly if real ranges ever need the precision.
      const { rows: [sample] } = await c.query<{ sampled: number; bytes: string | null }>(
        `with sample as (select pg_column_size(event_outbox.*) bytes from event_outbox
          where seq is not null and seq > $1 and seq <= $2 order by seq limit 10000)
        select count(*)::int sampled, coalesce(sum(bytes),0)::float8::text bytes from sample`, [cursorSeq, lastSeq])
      const sampled = sample?.sampled ?? 0
      estimatedBytes = sampled ? Number(sample!.bytes ?? 0) * ((lastSeq - cursorSeq) / sampled) : 0
    }
    if (lagSeconds >= SINK_LAG_SECONDS || estimatedBytes >= retentionBytes * HALF)
      out.push({ detection: "sink_lag", detectionKey: sink, sink, epoch: cursor?.epoch ?? "1", lagSeconds, firstSeq: Number(oldest.seq), lastSeq })
  }
  return out
}

/** One bounded detection pass. Every candidate is scanned first, then each alert commits on its own. */
export async function runDetectionsOnce(database: Connectable = pool, options: DetectionOptions = {}): Promise<DetectionSummary> {
  const secret = options.secret ?? process.env.BETTER_AUTH_SECRET
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required: detection subjects are keyed with it")
  const sinks = options.sinks ?? configuredSinks()
  const client = await database.connect()
  try {
    return await asActor({ actor: "system:detections", op: "outbox.detections" }, async () => {
      const scan = async <T>(label: string, fn: () => Promise<T[]>): Promise<T[]> => {
        try { return await fn() } catch (e) { console.warn(`outbox detections: ${label} scan failed (${(e as Error).name} ${(e as { code?: string }).code ?? ""})`.trimEnd()); return [] }
      }
      const bursts = await scan("failed_signin_burst", () => failedSigninBursts(client, secret))
      const grants = await scan("platform_role_granted", () => platformRoleGrants(client))
      const ceilings = await scan("ceiling_widened", () => widenedCeilings(client))
      // Only a deployment that runs the sink loop watches it (outbox.ts gates on the same variable): a deliberate
      // OUTBOX_WORKER=off replica would otherwise raise sink_lag forever against sinks nobody is draining here.
      const runsSinks = (process.env.OUTBOX_WORKER ?? "on") === "on"
      const lag = runsSinks ? await scan("sink_lag", () => laggingSinks(client, sinks, options.retentionBytes ?? RETENTION_BYTES)) : []
      return {
        failedSigninBursts: await emitAlerts(client, bursts),
        platformRoleGrants: await emitAlerts(client, grants),
        ceilingsWidened: await emitAlerts(client, ceilings),
        sinkLag: await emitAlerts(client, lag),
      }
    })
  } finally { client.release() }
}

/** Once-a-minute detection worker, independent of the outbox worker and its sinks. OUTBOX_DETECTIONS=off disables it; a
 *  failed pass is logged and the next one still runs, so no detection can stop the auth server. Returns its stop function. */
export function startDetectionWorker(database: Connectable = pool) {
  const mode = process.env.OUTBOX_DETECTIONS ?? "on"
  if (mode !== "on" && mode !== "off") throw new Error("OUTBOX_DETECTIONS must be 'on' or 'off'")
  if (mode === "off") return async () => {}
  let stopped = false, running = false, timer: NodeJS.Timeout | undefined, current: Promise<void> | undefined
  const tick = async () => {
    if (running || stopped) return
    running = true
    try { await runDetectionsOnce(database) }
    catch (e) { console.warn(`outbox detections: ${(e as Error).name}`) }
    finally {
      running = false
      if (!stopped) timer = setTimeout(fire, 60_000)
    }
  }
  const fire = () => {
    if (stopped) return
    const active = tick()
    current = active
    active.finally(() => { if (current === active) current = undefined })
  }
  timer = setTimeout(fire, 1000)
  return async () => {
    stopped = true
    if (timer) clearTimeout(timer)
    if (current) await current.catch(() => {})
  }
}
