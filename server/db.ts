import pg from "pg"
import { CompiledQuery, Kysely, PostgresDialect } from "kysely"
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks"
import type { AuthContext } from "better-auth"
import { APIError } from "better-auth/api"

/** Who is writing (CONSOLE §4.2). Set per request / CLI run; written into each mutation's own transaction.
 *  `enrollmentSession`: the one read-only session decision of an enrolment request (enrollment.ts); null = sign-in MFA.
 *  `confirmPasskey`: spends the confirmation that adding a passkey needs, or finds that none is (guards.ts calls it);
 *  `removePasskey`: checks the one for removing it, spent by the result (signin-lock.ts). Absent = no session. */
export type Actor = { actor: string; op: string; userId?: string; system?: boolean; enrollmentSession?: AuthContext["session"] | null; databaseConflict?: string; confirmPasskey?: (proof: string | null) => Promise<"proved" | "first">
  removePasskey?: (proof: string | null) => Promise<(c: Reader) => Promise<void>>
  /** Set only by server/mcp.ts: the client and tool acting for this person. writeAudit adds them to every event. */
  mcp?: { client: string; name: string | null; tool: string }
  /** Set while this request ends sessions for safety: whose app agents end with them, or only those approved in one session. */
  endAgents?: { userId: string; session: string | null } }
export const actorCtx = new AsyncLocalStorage<Actor>()
export const asActor = <A>(a: Actor, f: () => Promise<A>) => actorCtx.run(a, f)

export const poolMax = process.env.DB_POOL_MAX === undefined ? 10 : Number(process.env.DB_POOL_MAX)
if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 100) throw new Error("DB_POOL_MAX must be an integer in [1, 100]")
/** A request waits at most 30 seconds for a connection, then fails. */
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: poolMax, connectionTimeoutMillis: 30_000 })
/** Unauthenticated discovery reads (/v1/meta) get their own two-connection pool with a server-side statement timeout
 *  and a bounded checkout wait: a stalled read is cancelled by PostgreSQL and can never hold or queue ahead of the
 *  sign-in connections in `pool`. */
export const discoveryPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, application_name: "noov-discovery", max: 2, statement_timeout: 750, connectionTimeoutMillis: 750 })
export type Reader = { query<R extends pg.QueryResultRow = any>(text: string, values?: unknown[]): Promise<Pick<pg.QueryResult<R>, "rows" | "rowCount">> }
/** One transaction under the access lock, which every change of access takes first. */
export const transaction = async <T>(f: (c: Reader) => Promise<T>) => {
  const c = await pool.connect()
  try { await c.query("begin"); await c.query(`select revision from acl_revision where one for update`); const r = await f(c); await c.query("commit"); return r }
  catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}
/** The reader of the Better Auth transaction this async chain runs in. Our reads and writes
 *  inside it use that transaction's own connection, never a second one from the pool. */
export const txReader = new AsyncLocalStorage<Reader>()
/** Our SQL on the connection of a Kysely transaction. */
export const readerOf = (trx: Kysely<any>): Reader => ({ query: async <R>(text: string, values: unknown[] = []) => {
  const result = await trx.executeQuery<R>(CompiledQuery.raw(text, values))
  return { rows: result.rows, rowCount: Number(result.numAffectedRows ?? result.rows.length) }
} })
/** Better Auth's database: `pool`, and every transaction it opens, always with `transaction().execute`, is the `txReader` of the hooks that run in it. */
const kysely = new Kysely<any>({ dialect: new PostgresDialect({ pool }) })
const begin = kysely.transaction.bind(kysely)
kysely.transaction = () => {
  const t = begin(), execute = t.execute.bind(t)
  t.execute = (f) => execute((trx) => txReader.run(readerOf(trx), () => f(trx)))
  return t
}
export const database = { db: kysely, type: "postgres" as const, transaction: true }
export async function activeUser(id: string, c: Reader = txReader.getStore() ?? pool) {
  return !!(await c.query(`select 1 from "user" where id=$1 and deleted_at is null and (not coalesce(banned,false) or "banExpires"<=now())`, [id])).rowCount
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
// it into another request. Explicit transactions (Better Auth/kysely, our own begin/commit) get it right after BEGIN,
// and re-apply it whenever a nested asActor changes the active actor or operation inside an open transaction.
// ponytail: string queries only; pg QueryConfig objects pass through unattributed (nothing here writes with them).
// One checked-out client is single-flight (pg's own rule); `inTx` is per connection on that basis.
const LEAD = /^(?:\s+|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/ // m3: leading whitespace and comments
const head = (s: string) => s.replace(LEAD, "")
const BEGIN = /^(begin|start transaction)\b/i, END = /^(commit|rollback|end|abort)\b/i
const ROLLBACK_TO = /^rollback\s+to\b/i
const MUTATION = /^(insert|update|delete|with|merge|truncate|copy|call)\b/i
const MULTI = /;\s*\S/ // a second statement after the first (string literals stripped before testing)
const multi = (s: string) => MULTI.test(s.replace(/'(?:[^']|'')*'/g, "''"))
// A lost database socket makes pg reject the running query AND emit `error` on the client. While a client is checked out
// pg-pool has taken its own listener off, and an `error` nobody listens to ends the process. The query's rejection reaches
// its caller: this only keeps the server alive for it. The pool's own `error` is that same event of an idle client (which
// the pool then drops); the client's listener below has already said it. Log the code alone; a message can carry the address.
const lost = (e: Error & { code?: string }) => console.error(`database connection lost (${e.code ?? e.name})`)
pool.on("error", () => {})
// An idle discovery client that loses its socket emits `error` on the pool; unheard, it would end the process. The
// pool drops that client itself and the next read opens a replacement. Checked-out clients reject their query instead.
discoveryPool.on("error", lost)
pool.on("connect", (client) => {
  client.on("error", lost)
  const raw = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>
  let inTx = false
  let txCtx: { actor: string; op: string } | null = null
  const lit = (v: string) => (client as unknown as { escapeLiteral: (s: string) => string }).escapeLiteral(v)
  const currentCtx = () => {
    const a = actorCtx.getStore()
    return { actor: a?.actor ?? "", op: a?.op ?? "" }
  }
  const ctxSql = (c = currentCtx()) =>
    `select set_config('noov.actor', ${lit(c.actor)}, true), set_config('noov.op', ${lit(c.op)}, true)`
  const ownerError = (e: unknown) => {
    if ((e as { code?: string })?.code !== "NO001") return e
    const api = new APIError("CONFLICT", { code: "owner_invariant", message: "owner_invariant", cause: e }) as APIError & { code: string }
    api.code = "NO001"
    return api
  }
  const execute = async (text: string, rest: unknown[]) => {
    const h = head(text)
    if (BEGIN.test(h)) {
      if (multi(text)) throw new Error("db: multi-statement text starting a transaction is not allowed")
      const r = await raw(text, ...rest)
      const c = currentCtx()
      inTx = true
      await raw(ctxSql(c))
      txCtx = c
      return r
    }
    if (END.test(h) && !ROLLBACK_TO.test(h)) {
      inTx = false
      txCtx = null
      return raw(text, ...rest)
    }
    if (inTx) {
      if (ROLLBACK_TO.test(h)) {
        const r = await raw(text, ...rest)
        txCtx = null
        return r
      }
      const c = currentCtx()
      if (!txCtx || c.actor !== txCtx.actor || c.op !== txCtx.op) {
        await raw(ctxSql(c))
        txCtx = c
      }
      return raw(text, ...rest)
    }
    if (!MUTATION.test(h)) return raw(text, ...rest)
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
  const run = async (text: string, rest: unknown[]) => {
    try { return await execute(text, rest) } catch (e) { throw ownerError(e) }
  }
  ;(client as unknown as { query: unknown }).query = (text: unknown, ...rest: unknown[]) => {
    if (typeof text !== "string") return raw(text, ...rest)
    const cb = typeof rest.at(-1) === "function" ? (rest.pop() as (e: unknown, r?: unknown) => void) : undefined
    const p = run(text, rest).catch((e) => {
      if ((e as { code?: string })?.code === "NO002") {
        const actor = actorCtx.getStore()
        if (actor) actor.databaseConflict = "last_owner"
      }
      throw e
    })
    if (!cb) return p
    p.then((r) => cb(null, r), (e) => cb(e))
  }
})
