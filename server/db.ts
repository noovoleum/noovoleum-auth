import pg from "pg"
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks"

/** Who is writing (CONSOLE §4.2). Set per request / CLI run; written into each mutation's own transaction. */
export type Actor = { actor: string; op: string; userId?: string; system?: boolean }
export const actorCtx = new AsyncLocalStorage<Actor>()
export const asActor = <A>(a: Actor, f: () => Promise<A>) => actorCtx.run(a, f)

const poolMax = process.env.DB_POOL_MAX === undefined ? 10 : Number(process.env.DB_POOL_MAX)
if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 100) throw new Error("DB_POOL_MAX must be an integer in [1, 100]")
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: poolMax })
// An idle or discarded client's late socket error is re-emitted on the pool (pg-pool idleListener); unhandled, it ends the
// process. The pool already drops that client; log the code only (no DSN or query text).
pool.on("error", (e) => console.error(`db: pooled connection error (${(e as { code?: string }).code ?? e.name})`))
export type Reader = Pick<pg.PoolClient, "query">
export async function activeUser(id: string, c: Reader = pool) {
  return !!(await c.query(`select 1 from "user" where id=$1 and (not coalesce(banned,false) or "banExpires"<=now())`, [id])).rowCount
}
/** One tree/ACL revision for a token, org page, facts response or decision. Always release on failure. */
export async function readSnapshot<A>(f: (c: Reader) => Promise<A>): Promise<A> {
  const c = await pool.connect()
  try {
    await c.query("begin isolation level repeatable read read only")
    const result = await f(c)
    await c.query("commit")
    return result
  } catch (e) {
    await c.query("rollback")
    throw e
  } finally { c.release() }
}
// pg-pool hands a freed client to the next waiter from inside the releasing request's callback, so a waiter's callback
// would run in the RELEASER's AsyncLocalStorage context. Bind callbacks to the caller's context (pool.query uses this).
const connect = pool.connect.bind(pool) as (cb?: (...a: unknown[]) => void) => unknown
;(pool as unknown as { connect: unknown }).connect = (cb?: (...a: unknown[]) => void) => (cb ? connect(AsyncResource.bind(cb)) : connect())

// Every physical mutation runs in a transaction that first runs set_config('noov.actor'/'noov.op', …, true) on the
// SAME connection, so the trigger-written audit row sees this request's actor and a pooled connection can never carry
// it into another request. Explicit transactions (Better Auth/kysely, our own begin/commit) get it right after BEGIN.
// ponytail: string queries only; pg QueryConfig objects pass through unattributed (nothing here writes with them).
// One checked-out client is single-flight (pg's own rule); `inTx` is per connection on that basis.
const LEAD = /^(?:\s+|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/ // m3: leading whitespace and comments
const head = (s: string) => s.replace(LEAD, "")
const BEGIN = /^(begin|start transaction)\b/i, END = /^(commit|rollback|end|abort)\b/i
const MUTATION = /^(insert|update|delete|with|merge|truncate|copy|call)\b/i
const MULTI = /;\s*\S/ // a second statement after the first (string literals stripped before testing)
const multi = (s: string) => MULTI.test(s.replace(/'(?:[^']|'')*'/g, "''"))
pool.on("connect", (client) => {
  const raw = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>
  let inTx = false
  const lit = (v: string) => (client as unknown as { escapeLiteral: (s: string) => string }).escapeLiteral(v)
  const ctxSql = () => {
    const a = actorCtx.getStore()
    return `select set_config('noov.actor', ${lit(a?.actor ?? "")}, true), set_config('noov.op', ${lit(a?.op ?? "")}, true)`
  }
  const run = async (text: string, rest: unknown[]) => {
    const h = head(text)
    if (BEGIN.test(h)) {
      if (multi(text)) throw new Error("db: multi-statement text starting a transaction is not allowed")
      const r = await raw(text, ...rest)
      inTx = true
      await raw(ctxSql())
      return r
    }
    if (END.test(h)) {
      inTx = false
      return raw(text, ...rest)
    }
    if (inTx || !MUTATION.test(h)) return raw(text, ...rest)
    if (multi(text)) throw new Error("db: multi-statement mutation text is not allowed")
    await raw(`begin; ${ctxSql()}`) // one round trip for begin + context
    try {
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
