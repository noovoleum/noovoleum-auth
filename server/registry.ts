import { request } from "node:https"
import { isIP } from "node:net"
import { createHash } from "node:crypto"
import { ManifestError } from "./manifest-error.ts"

/** Operator-controlled pinned egress. No DNS lookup occurs, including at connect time.
 * Private addresses require their own explicit host/IP pin, never an app-provided exception. */
export function registryTarget(source: string) {
  let u: URL
  try { u = new URL(source) } catch { throw new ManifestError(400,"unsafe_registry") }
  const pins = JSON.parse(process.env.REGISTRY_EGRESS_PINS ?? "{}") as Record<string, string>
  const ip = Object.hasOwn(pins, u.host) ? pins[u.host] : undefined
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || isIP(u.hostname)
    || u.pathname !== "/.well-known/permissions.json" || !ip || isIP(ip) !== 4) {
    throw new ManifestError(400, "unsafe_registry", "registry requires exact HTTPS well-known endpoint and operator exact host:port IPv4 egress pin")
  }
  return { u, ip }
}

export async function fetchRegistry(source: string) {
  const { u, ip } = registryTarget(source)
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const req = request(u, { method: "GET", agent: false, servername: u.hostname,
      lookup: (_host, _options, cb) => cb(null, ip, 4),
      family: 4,
      headers: { accept: "application/json", "accept-encoding": "identity" },
    }, (res) => {
      if (res.statusCode !== 200 || !/^application\/(json|[^;]+\+json)(;|$)/i.test(res.headers["content-type"] ?? "")
        || (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")) {
        res.resume(); reject(new ManifestError(400, "registry_response", "registry must return uncompressed JSON 200, redirects forbidden")); return
      }
      let n = 0
      const chunks: Buffer[] = []
      res.on("data", (b: Buffer) => {
        n += b.length
        if (n > 256 * 1024) req.destroy(new ManifestError(400, "registry_too_large"))
        else chunks.push(b)
      })
      res.on("error", reject)
      res.on("end", () => resolve(Buffer.concat(chunks)))
    })
    const deadline = setTimeout(() => req.destroy(new ManifestError(503, "registry_timeout")), 5000)
    req.on("close", () => clearTimeout(deadline))
    req.on("error", reject)
    req.end()
  })
  let body: unknown
  try { body = JSON.parse(bytes.toString("utf8")) } catch { throw new ManifestError(400, "registry_json") }
  // Confirmations must come from the administrator, not a remotely controlled catalog.
  if (!body || typeof body !== "object" || Array.isArray(body) || "confirm_removals" in body || "confirm_restores" in body || unsafeText(body)) throw new ManifestError(400, "registry_json")
  return { body, hash: createHash("sha256").update(bytes).digest("hex") }
}

import { asActor, pool, type Reader } from "./db.ts"
import { unsafeText, validateManifest, manifestDiff, manifestEtag, manifestEquivalent, type RegistryDiff } from "./acl.ts"

export type RegistryStatus = {
  app: string; fetched_at: Date | null; hash: string | null; candidate: Record<string, unknown> | null;
  base_etag: string | null; error: string | null; error_at: Date | null; updated_at: Date
}
/** Registry state. `candidate` is remotely fetched input and is never applied without the explicit reviewed apply endpoint. */
export async function registryStatus(app: string) {
  return (await pool.query<RegistryStatus>(`select * from acl_registry where app=$1`, [app])).rows[0] ?? null
}
async function ensureStatus(c: Reader, app: string) {
  await c.query(`insert into acl_registry(app) values($1) on conflict do nothing`, [app])
}
/** Diff the validated bytes against the catalog as it exists in this transaction. */
async function stagedDiff(c: Reader, app: string, candidate: unknown): Promise<RegistryDiff> {
  const rows = (await c.query<{ manifest: unknown; custom_permissions: Parameters<typeof manifestDiff>[4] | null }>(`select manifest, custom_permissions from acl_app where app=$1`, [app])).rows
  const tombstones = (await c.query<{ permission: string }>(`select permission from acl_tombstone where app=$1`, [app])).rows.map((r) => r.permission)
  return manifestDiff(app, rows[0]?.manifest, candidate, tombstones, rows[0]?.custom_permissions ?? {})
}
const errorCode = (e: unknown) => e instanceof ManifestError ? e.code : "registry_unavailable"
const logCode = (e: unknown) => e instanceof ManifestError ? e.code : e instanceof Error ? e.name : "Error"
/** Stage a successful fetch or record a failure while preserving the last successful hash/candidate. Never writes the catalog. */
export async function stageRegistry(app: string, actor: string, force = false) {
  const c = await pool.connect()
  let inTx = false, locked = false
  try {
    if ((await c.query<{ locked: boolean }>(`select pg_try_advisory_lock(hashtext($1)) locked`, [`registry-pull:${app}`])).rows[0]?.locked !== true)
      throw new ManifestError(409, "registry_pull_in_progress")
    locked = true
    const configured = (await c.query<{ source: string | null }>(`select registry_url source from acl_app where app=$1`, [app])).rows[0]
    if (!configured) throw new ManifestError(404, "not_found")
    if (!configured.source) throw new ManifestError(400, "registry_unconfigured")
    let fetched: Awaited<ReturnType<typeof fetchRegistry>> | undefined, failure: unknown
    // Network I/O happens before the ACL revision and app row locks: a slow registry never stalls authorization writes.
    try {
      fetched = await fetchRegistry(configured.source)
      try { validateManifest(app, fetched.body) } catch { throw new ManifestError(400, "registry_json") }
    } catch (e) { fetched = undefined; failure = e } // an invalid document is recorded as an error, never staged
    await c.query("begin")
    inTx = true
    await c.query(`select revision from acl_revision where one for update`)
    const row = (await c.query<{ source: string | null; manifest: unknown }>(`select registry_url source,manifest from acl_app where app=$1 for update`, [app])).rows[0]
    if (!row || row.source !== configured.source) throw new ManifestError(412, "registry_changed")
    await ensureStatus(c, app)
    const manual = actor !== "system:registry-refresh"
    if (fetched) {
      const prior = (await c.query<RegistryStatus>(`select * from acl_registry where app=$1 for update`, [app])).rows[0]
      let candidateChanged = false
      const base = row.manifest ? manifestEtag(row.manifest) : null
      if (manifestEquivalent(row.manifest, fetched.body)) {
        candidateChanged = !!prior?.candidate
        await c.query(`update acl_registry set fetched_at=clock_timestamp(),hash=$2,candidate=null,base_etag=null,error=null,error_at=null,updated_at=now() where app=$1`, [app, fetched.hash])
      } else if (!force && prior?.candidate && prior.hash === fetched.hash) {
        await c.query(`update acl_registry set fetched_at=clock_timestamp(),base_etag=$2,error=null,error_at=null,updated_at=now() where app=$1`, [app, base])
      } else {
        candidateChanged = true
        await c.query(`update acl_registry set fetched_at=clock_timestamp(),hash=$2,candidate=$3,base_etag=$4,error=null,error_at=null,updated_at=now() where app=$1`,
          [app, fetched.hash, JSON.stringify(fetched.body), base])
      }
      // Recovery from a recorded error is audited once, so the log shows where the failure ended.
      if (manual || candidateChanged || prior?.error != null) await c.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, "registry.pull", JSON.stringify({ app, hash: fetched.hash })])
    } else {
      const code = errorCode(failure)
      const prior = (await c.query<RegistryStatus>(`select * from acl_registry where app=$1 for update`, [app])).rows[0]
      await c.query(`update acl_registry set error=$2,error_at=clock_timestamp(),updated_at=now() where app=$1`, [app, code])
      if (manual || prior?.error !== code) await c.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, "registry.pull_error", JSON.stringify({ app, error: code })])
    }
    await c.query("commit")
    inTx = false
    if (failure) throw failure
  } catch (e) {
    if (inTx) await c.query("rollback").catch(() => {})
    throw e
  } finally {
    if (locked) await c.query(`select pg_advisory_unlock(hashtext($1))`, [`registry-pull:${app}`]).catch(() => {})
    c.release()
  }
  return registryStatus(app)
}
/** Compute the reviewed diff on the caller's connection and snapshot. Never checks out a second pool client. */
export async function registryDiff(c: Reader, app: string) {
  const status = (await c.query<RegistryStatus>(`select * from acl_registry where app=$1`, [app])).rows[0]
  if (!status?.candidate) return null
  const diff = await stagedDiff(c, app, status.candidate)
  // Apply binds to the base stored at staging; after a direct manifest write, say the review is stale instead of offering a refused Apply.
  return { ...diff, stale: (status.base_etag ?? null) !== diff.base_etag }
}
/** Due-apps query. FROM order is lock order: `acl_app` before `acl_registry`, matching every reader and `migrate()`
 * (which holds `acl_app` exclusive first). The reverse order deadlocks a tick against a concurrent migration. */
export const DUE_APPS_SQL = `select r.app from acl_app a join acl_registry r on r.app=a.app
  where a.registry_url is not null and a.client_id is not null
    and (r.fetched_at is null or r.fetched_at < clock_timestamp() - ($1::int8 || ' milliseconds')::interval)`

/** Periodic pull service: jittered ticks, one pull at a time, and no live-catalog writes. */
export function startRegistryRefresh() {
  const enabled = (process.env.REGISTRY_REFRESH ?? "on") === "on"
  if ((process.env.REGISTRY_REFRESH ?? "on") !== "off" && !enabled) throw new Error("REGISTRY_REFRESH must be 'on' or 'off'")
  if (!enabled) return () => {}
  const configured = process.env.REGISTRY_REFRESH_INTERVAL_MS === undefined ? 30 * 60_000 : Number(process.env.REGISTRY_REFRESH_INTERVAL_MS)
  if (!Number.isSafeInteger(configured) || configured < 100) throw new Error("REGISTRY_REFRESH_INTERVAL_MS must be an integer >= 100")
  let timer: NodeJS.Timeout | undefined, running = false, stopped = false
  const tickRefresh = async () => {
    if (running || stopped) return
    running = true
    try {
      // The interval selects due apps; the per-app advisory transaction lock inside stageRegistry keeps pulls single-flight.
      const apps = (await pool.query<{ app: string }>(DUE_APPS_SQL, [configured])).rows
      for (const row of apps) await asActor({ actor: "system:registry-refresh", op: "registry.refresh" }, () => stageRegistry(row.app, "system:registry-refresh")).catch((e) => console.warn(`registry refresh ${row.app}: ${logCode(e)}`))
    } catch (e) { console.warn(`registry refresh: ${logCode(e)}`) } finally {
      running = false
      if (!stopped) timer = setTimeout(tickRefresh, Math.floor(configured * (0.8 + Math.random() * 0.4)))
    }
  }
  timer = setTimeout(tickRefresh, Math.floor(configured * (0.8 + Math.random() * 0.4)))
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
