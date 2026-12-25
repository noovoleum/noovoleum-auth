// The PIN: six digits that confirm an action inside a signed-in session.
// It never signs anyone in, never counts as strong, and is never logged, traced or audited.
import { createHmac } from "node:crypto"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import { writeAudit } from "./audit-write.ts"
import { pool, type Reader } from "./db.ts"

export const PIN_TRIES = 5, PIN_WRONG = 20
/** No row trigger on this table: it would log each wrong try as a change. */
export const PIN_TABLE = `create table if not exists user_pin (
  user_id text primary key references "user"(id) on delete cascade,
  hash text not null, key_id text not null,
  tries int not null default 0 check (tries between 0 and ${PIN_TRIES}),
  wrong int not null default 0 check (wrong between 0 and ${PIN_WRONG}),
  set_at timestamptz not null default clock_timestamp());`

/** The one meaning of "has a factor": a passkey, a PIN (a locked one too), or the authenticator `stepUp` would accept. */
export const hasFactor = async (c: Reader, userId: string) => (await c.query<{ ok: boolean }>(`select exists(select 1 from passkey where "userId"=$1)
  or exists(select 1 from user_pin where user_id=$1)
  or (exists(select 1 from "user" where id=$1 and "twoFactorEnabled" is true)
    and (select count(*) from "twoFactor" where "userId"=$1 and verified is true)=1) ok`, [userId])).rows[0]!.ok

export const validPin = (pin: unknown): pin is string => typeof pin === "string" && /^\d{6}$/.test(pin)

// Keyed with the server secret, which is not in the database.
const keyed = (secret: string, userId: string, pin: string) =>
  createHmac("sha256", createHmac("sha256", secret).update("noov:pin-key").digest()).update(`${userId}:${pin}`).digest("base64url")
const keyId = (secret: string) => createHmac("sha256", secret).update("noov:pin-key-id").digest("base64url").slice(0, 16)

/** Slow on purpose: call it before the transaction that stores the result, never inside. */
export const hashPin = async (secret: string, userId: string, pin: string) => ({ hash: await hashPassword(keyed(secret, userId, pin)), keyId: keyId(secret) })
/** Sets or resets the PIN and clears both counters. The caller's transaction has checked that this person may. */
export const storePin = async (c: Reader, userId: string, pin: Awaited<ReturnType<typeof hashPin>>) => {
  const { rows: [before] } = await c.query(`select 1 from user_pin where user_id=$1 for update`, [userId])
  await c.query(`insert into user_pin(user_id,hash,key_id) values($1,$2,$3)
    on conflict (user_id) do update set hash=excluded.hash,key_id=excluded.key_id,tries=0,wrong=0,set_at=clock_timestamp()`, [userId, pin.hash, pin.keyId])
  await writeAudit(c, `user:${userId}`, "pin.set", { userId, reset: !!before })
  return !!before
}

/** `reset`: the server secret changed, so the stored PIN cannot be checked; no try is counted. */
export type PinCheck = { ok: string } | { refused: "none" | "locked" | "reset" } | { refused: "wrong"; left: number }
/** One try, counted before it is checked, so tries sent at once never get more than the limit. Outside the ACL lock: the
 *  hash is slow. `ok` is the hash that was checked; the action's transaction looks for it again (`pinStands`). */
export async function checkPin(secret: string, userId: string, pin: string): Promise<PinCheck> {
  const { rows: [row] } = await pool.query<{ hash: string; tries: number; wrong: number }>(`update user_pin set tries=tries+1,wrong=wrong+1
    where user_id=$1 and key_id=$2 and tries<${PIN_TRIES} and wrong<${PIN_WRONG} returning hash,tries,wrong`, [userId, keyId(secret)])
  if (!row) {
    const { rows: [now] } = await pool.query<{ key_id: string }>(`select key_id from user_pin where user_id=$1`, [userId])
    return { refused: !now ? "none" : now.key_id !== keyId(secret) ? "reset" : "locked" }
  }
  if (await verifyPassword({ hash: row.hash, password: keyed(secret, userId, pin) })) {
    // Bound to the hash, and to counters that are still open: a PIN that was reset meanwhile confirms nothing, and a
    // correct try that finishes after the limit was reached by others leaves their lock as it is. A right try that ran
    // beside other right ones is still accepted, since right ones never bring the limit nearer.
    const { rowCount } = await pool.query(`update user_pin set tries=0,wrong=wrong-1 where user_id=$1 and hash=$2
      and (wrong=$3 or (tries<${PIN_TRIES} and wrong<${PIN_WRONG}))`, [userId, row.hash, row.wrong])
    if (rowCount) return { ok: row.hash }
    const { rows: [now] } = await pool.query<{ hash: string }>(`select hash from user_pin where user_id=$1`, [userId])
    return { refused: !now || now.hash !== row.hash ? "reset" : "locked" }
  }
  const left = Math.min(PIN_TRIES - row.tries, PIN_WRONG - row.wrong)
  if (left > 0) return { refused: "wrong", left }
  await writeAudit(pool, `user:${userId}`, "pin.locked", { userId })
  return { refused: "locked" }
}
export const pinStands = async (c: Reader, userId: string, hash: string) =>
  !!(await c.query(`select 1 from user_pin where user_id=$1 and hash=$2 for share`, [userId, hash])).rowCount
