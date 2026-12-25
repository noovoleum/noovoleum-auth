import pg from "pg"

// ponytail: one ephemeral LISTEN connection per server, shared by <=128 waits (<=4 per client).
// Durable feed remains authority; notification loss/disconnect merely ends the bounded wait.
type Waiter = { app: string; client: string; wake: () => void }
let active: { db: pg.Client; ready: Promise<void>; listening: boolean; dispose: () => void; waiters: Set<Waiter> } | undefined
const clientEnd = (db: pg.Client) => { void db.end().catch(() => {}) }
export async function authorizationWakeup(app: string, client: string, seconds: number, signal: AbortSignal) {
  if (signal.aborted) throw signal.reason
  let group = active
  if (!group) {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: "noov-authorization-wakeup", connectionTimeoutMillis: 2000 })
    const waiters = new Set<Waiter>()
    const g = { db, waiters, ready: Promise.resolve(), listening: false, dispose: () => {} }
    let disposed = false
    g.dispose = () => {
      if (disposed) return
      disposed = true
      if (active === g) active = undefined
      for (const w of [...waiters]) w.wake()
      clientEnd(db) // Do not await readiness: LISTEN itself may never settle.
    }
    group = active = g
    db.on("notification", (n) => { for (const w of [...waiters]) if (w.app === n.payload) w.wake() })
    db.on("error", g.dispose)
    db.on("end", g.dispose)
    g.ready = db.connect().then(() => { if (!disposed) return db.query("LISTEN noov_authorization_change") }).then(() => { if (!disposed) g.listening = true }).catch(g.dispose)
  }
  const g = group
  if (g.waiters.size >= 128 || [...g.waiters].filter((w) => w.client === client).length >= 4) return undefined
  let resolve!: () => void
  const changed = new Promise<void>((r) => { resolve = r })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener("abort", finish)
    g.waiters.delete(waiter)
    if (!g.waiters.size) g.dispose()
  }
  const finish = () => {
    resolve()
    // A failed readiness group cannot be reused, even while other callers await it.
    if (!g.listening) g.dispose()
    close()
  }
  const waiter = { app, client, wake: finish }
  const timer = setTimeout(finish, seconds * 1000)
  g.waiters.add(waiter)
  signal.addEventListener("abort", finish, { once: true })
  if (signal.aborted) finish()
  await Promise.race([g.ready, changed])
  if (signal.aborted) { close(); throw signal.reason }
  return { changed, close }
}

// scratch: proves that a server-only pull request skips the browser suites
