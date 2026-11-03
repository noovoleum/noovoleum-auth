import pg from "pg"
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks"

/** Who is writing (CONSOLE §4.2). Set per request / CLI run; written into each mutation's own transaction. */
export type Actor = { actor: string; op: string; userId?: string; system?: boolean }
export const actorCtx = new AsyncLocalStorage<Actor>()
export const asActor = <A>(a: Actor, f: () => Promise<A>) => actorCtx.run(a, f)

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_MAX ?? 10) })
// pg-pool hands a freed client to the next waiter from inside the releasing request's callback, so a waiter's callback
// would run in the RELEASER's AsyncLocalStorage context. Bind callbacks to the caller's context (pool.query uses this).
const connect = pool.connect.bind(pool) as (cb?: (...a: unknown[]) => void) => unknown
;(pool as unknown as { connect: unknown }).connect = (cb?: (...a: unknown[]) => void) => (cb ? connect(AsyncResource.bind(cb)) : connect())

// Every physical mutation runs in a transaction that first runs set_config('noov.actor'/'noov.op', …, true) on the
// SAME connection, so the trigger-written audit row sees this request's actor and a pooled connection can never carry
// it into another request. Explicit transactions (Better Auth/kysely, our own begin/commit) get it right after BEGIN.
// ponytail: string queries only; pg QueryConfig objects pass through unattributed (nothing here writes with them).
const BEGIN = /^\s*(begin|start transaction)\b/i, END = /^\s*(commit|rollback)\b/i, MUTATION = /^\s*(insert|update|delete|with)\b/i
pool.on("connect", (client) => {
  const raw = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>
  let inTx = false
  const setCtx = () => {
    const a = actorCtx.getStore()
    return raw("select set_config('noov.actor', $1, true), set_config('noov.op', $2, true)", [a?.actor ?? "", a?.op ?? ""])
  }
  const run = async (text: string, rest: unknown[]) => {
    if (BEGIN.test(text)) {
      const r = await raw(text, ...rest)
      inTx = true
      await setCtx()
      return r
    }
    if (END.test(text)) {
      inTx = false
      return raw(text, ...rest)
    }
    if (inTx || !MUTATION.test(text)) return raw(text, ...rest)
    await raw("begin")
    try {
      await setCtx()
      const r = await raw(text, ...rest)
      await raw("commit")
      return r
    } catch (e) {
      await raw("rollback").catch(() => {})
      throw e
    }
  }
  ;(client as unknown as { query: unknown }).query = (text: unknown, ...rest: unknown[]) => {
    if (typeof text !== "string") return raw(text, ...rest)
    const cb = typeof rest.at(-1) === "function" ? (rest.pop() as (e: unknown, r?: unknown) => void) : undefined
    const p = run(text, rest)
    if (!cb) return p
    p.then((r) => cb(null, r), (e) => cb(e))
  }
})
