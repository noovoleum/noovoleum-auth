// P25 disposable subprocess: use the real enrolment endpoint after its bridge's session lookup.
import assert from "node:assert/strict"
import type { PoolClient } from "pg"
import { auth } from "../server/auth.ts"
import { asActor, pool } from "../server/db.ts"
import { authenticator } from "../server/enrollment.ts"

const mode = process.env.PROOF_ENROLL_MODE
const headers = new Headers({ cookie: process.env.PROOF_ENROLL_COOKIE!, "x-auth-enroll-code": process.env.PROOF_ENROLL_CODE! })
const { active } = await auth.api.noovLiveSession({ headers })
if (!active) throw new Error("fixture session did not resolve")
const uid = active.user.id
const context = await auth.$context
const enable = () => asActor({ actor: `user:${uid}`, op: "POST /api/auth/two-factor/enable", userId: uid, enrollmentSession: active },
  () => authenticator.endpoints.enableTwoFactor({ context, headers, body: {}, asResponse: true }))
const outcome = async (r: Response) => [r.status, (await r.json()).code]

try {
  if (mode === "saturated") {
    const holders = [await pool.connect(), await pool.connect()]
    let first: Promise<Response> | undefined, second: Promise<Response> | undefined
    try {
      first = enable()
      for (let n = 0; pool.waitingCount !== 1 && n < 100; n++) await Bun.sleep(10)
      assert.equal(pool.waitingCount, 1)
      second = enable()
      assert.deepEqual(await Promise.race([second.then(outcome), Bun.sleep(1000).then(() => "still waiting for the pool")]), [503, "enroll_busy"])
      assert.equal(pool.waitingCount, 1)
    } finally {
      for (const holder of holders) holder.release()
      await Promise.allSettled([first, second])
    }
    assert.equal((await first!).status, 200)
  } else {
    const client = await pool.connect()
    const pid = (await client.query("select pg_backend_pid() pid")).rows[0].pid
    const query = client.query.bind(client) as (sql: string, ...args: unknown[]) => Promise<{ rows: { ok?: boolean }[] }>
    let injected = false, unlock = false, rollback = false
    client.query = (async (sql: string, ...args: unknown[]) => {
      if (injected && sql === "rollback") {
        rollback = true
        if (mode === "rollback-ack") await query(sql, ...args)
        throw new Error("fixture: rollback did not complete at the driver")
      }
      const result = await query(sql, ...args)
      if (sql.startsWith("select pg_advisory_unlock")) unlock = result.rows[0]?.ok === true
      if (!injected && (mode === "begin" ? sql === "begin" : /^insert into "twoFactor"/i.test(sql))) {
        injected = true // BEGIN including its actor setup failed to return, or a write succeeded before the failure
        throw Object.assign(new Error("fixture: original statement was cancelled"), { code: "57014" })
      }
      return result
    }) as PoolClient["query"]
    client.release()
    const result = await enable().then(outcome, () => "driver error escaped")
    assert.deepEqual([injected, unlock, rollback], [true, true, mode !== "begin"])
    const next = await pool.connect()
    try {
      const { rows: [replacement] } = await next.query("select pg_backend_pid() pid, nullif(current_setting('noov.actor', true), '') actor")
      assert.notEqual(replacement.pid, pid, "pool reused the backend after unconfirmed cleanup")
      assert.equal(replacement.actor, null)
    } finally { next.release() }
    assert.deepEqual(result, [503, "enroll_busy"])
  }
  console.log("PASS")
} finally { await pool.end() }
