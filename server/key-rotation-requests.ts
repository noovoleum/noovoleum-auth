import { pool, type Reader } from "./db.ts"
import { auditIdentifier, writeAudit } from "./audit-write.ts"
import type { Alg, PreparedKey } from "./keys.ts"

export type KeyRotationRequest = {
  id: string
  requester: string
  alg: Alg
  created_at: Date
  state: "pending" | "done" | "failed"
  step_up_proof: string
  done_at: Date | null
  failed_at: Date | null
  error: string | null
  kid: string | null
}

export async function migrateKeyRotationRequests(c: Reader) {
  await c.query(`
    create table if not exists key_rotation_request (
      id text primary key,
      requester text not null,
      alg text not null check (alg in ('ES256','RS256')),
      created_at timestamptz not null default clock_timestamp(),
      state text not null default 'pending' check (state in ('pending','done','failed')),
      step_up_proof text not null,
      done_at timestamptz,
      failed_at timestamptz,
      error text,
      kid text,
      check (octet_length(id) between 1 and 128),
      check (octet_length(requester) between 1 and 128),
      check (octet_length(step_up_proof) between 1 and 512),
      check (error is null or octet_length(error) <= 128)
    );
    create index if not exists key_rotation_request_pending_idx on key_rotation_request(created_at, id) where state = 'pending';
    create index if not exists key_rotation_request_created_idx on key_rotation_request(created_at desc, id desc);
    create or replace function noov_key_rotation_request_guard() returns trigger language plpgsql
      set search_path = pg_catalog, pg_temp as $$
    begin
      if TG_OP = 'INSERT' then
        if NEW.state <> 'pending' or NEW.done_at is not null or NEW.failed_at is not null or NEW.error is not null or NEW.kid is not null
          then raise exception 'key rotation requests are created pending'; end if;
        return NEW;
      end if;
      if pg_catalog.pg_has_role(current_user, (select c.relowner from pg_catalog.pg_class c where c.oid = TG_RELID), 'MEMBER') is not true
        then raise exception 'only the migration role may change key_rotation_request'; end if;
      if TG_OP = 'TRUNCATE' then return null; end if;
      if TG_OP = 'DELETE' then return OLD; end if;
      if OLD.state <> 'pending' or NEW.state = 'pending'
        or NEW.id is distinct from OLD.id
        or NEW.requester is distinct from OLD.requester
        or NEW.alg is distinct from OLD.alg
        or NEW.created_at is distinct from OLD.created_at
        or NEW.step_up_proof is distinct from OLD.step_up_proof
        then raise exception 'invalid key rotation request transition'; end if;
      if NEW.state = 'done' then
        if NEW.done_at is null or NEW.kid is null or NEW.failed_at is not null or NEW.error is not null
          then raise exception 'invalid done key rotation request'; end if;
      elsif NEW.state = 'failed' then
        if NEW.failed_at is null or NEW.error is null or NEW.done_at is not null or NEW.kid is not null
          then raise exception 'invalid failed key rotation request'; end if;
      else
        raise exception 'invalid key rotation request state';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_key_rotation_request_guard on key_rotation_request;
    create trigger noov_key_rotation_request_guard before insert or update or delete on key_rotation_request
      for each row execute function noov_key_rotation_request_guard();
    drop trigger if exists noov_key_rotation_request_truncate on key_rotation_request;
    create trigger noov_key_rotation_request_truncate before truncate on key_rotation_request
      for each statement execute function noov_key_rotation_request_guard();`)
}

export async function listKeyRotationRequests(c: Reader): Promise<KeyRotationRequest[]> {
  const { rows } = await c.query<KeyRotationRequest>(`select id,requester,alg,created_at,state,step_up_proof,done_at,failed_at,error,kid
    from key_rotation_request order by created_at desc, id desc limit 20`)
  return rows
}

export async function insertKeyRotationRequest(c: Reader, row: { id: string; requester: string; alg: Alg; proof: string }) {
  await c.query(`insert into key_rotation_request(id,requester,alg,step_up_proof) values($1,$2,$3,$4)`, [row.id, row.requester, row.alg, row.proof])
}

export function errorName(e: unknown): string {
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined
  const candidates = [
    typeof code === "string" ? code : typeof code === "number" && Number.isFinite(code) ? String(code) : undefined,
    e instanceof Error ? e.name : undefined,
  ]
  for (const raw of candidates) {
    const safe = auditIdentifier(raw?.trim().slice(0, 128))
    if (safe) return safe
  }
  return "error"
}

export type ServeKeyRotationRequestResult =
  | { served: false }
  | { served: true; id: string; state: "done"; kid: string }
  | { served: true; id: string; state: "failed"; error: "superseded_out_of_band" }

export async function serveOldestKeyRotationRequest(): Promise<ServeKeyRotationRequestResult> {
  const { addKey, keyTable, prepareKey } = await import("./keys.ts")
  const superseded = async (c: Reader, alg: Alg, since: Date) =>
    Boolean((await c.query(`select 1 from ${keyTable(alg)} where created_at > $1 limit 1`, [since])).rowCount)

  let prepared: PreparedKey | undefined
  let row: KeyRotationRequest | undefined
  let failure: unknown

  for (;;) {
    if (!prepared) {
      const peek = (await pool.query<Pick<KeyRotationRequest, "id" | "alg" | "created_at">>(
        `select id, alg, created_at from key_rotation_request where state='pending' order by created_at, id limit 1`,
      )).rows[0]
      if (!peek) return { served: false }
      if (!await superseded(pool, peek.alg, peek.created_at)) {
        try {
          prepared = await prepareKey(peek.alg)
        } catch (e) {
          row = { ...peek, requester: "", state: "pending", step_up_proof: "", done_at: null, failed_at: null, error: null, kid: null }
          failure = e
          break
        }
      }
    }

    const c = await pool.connect()
    let committing = false
    let retryAlg: Alg | undefined
    try {
      await c.query("begin")
      await c.query(`select revision from acl_revision where one for update`)
      row = (await c.query<KeyRotationRequest>(`select id,requester,alg,created_at,state,step_up_proof,done_at,failed_at,error,kid
        from key_rotation_request where state='pending' order by created_at,id limit 1 for update`)).rows[0]
      if (!row) {
        await c.query("commit")
        return { served: false }
      }
      if (await superseded(c, row.alg, row.created_at)) {
        const failed = await c.query(
          `update key_rotation_request set state='failed',failed_at=clock_timestamp(),error=$2 where id=$1 and state='pending'`,
          [row.id, "superseded_out_of_band"],
        )
        if (failed.rowCount !== 1) throw new Error("key rotation request changed while being served")
        await writeAudit(c, "system:cli", "key_rotation.failed", { requestId: row.id, alg: row.alg, error: "superseded_out_of_band" })
        committing = true
        await c.query("commit")
        return { served: true, id: row.id, state: "failed", error: "superseded_out_of_band" }
      }
      if (!prepared || prepared.alg !== row.alg) {
        await c.query("rollback")
        retryAlg = row.alg
      } else {
        try {
          const kid = await addKey(86400, row.alg, c, prepared)
          const done = await c.query(`update key_rotation_request set state='done',done_at=clock_timestamp(),kid=$2 where id=$1 and state='pending'`, [row.id, kid])
          if (done.rowCount !== 1) throw new Error("key rotation request changed while being served")
          await writeAudit(c, "system:cli", "key_rotation.completed", { requestId: row.id, alg: row.alg, kid })
          committing = true
          await c.query("commit")
          return { served: true, id: row.id, state: "done", kid }
        } catch (e) {
          await c.query("rollback").catch(() => {})
          if (committing) throw e // commit outcome is uncertain; leave the row for a later operator run
          failure = e
        }
      }
    } catch (e) {
      await c.query("rollback").catch(() => {})
      throw e
    } finally { c.release() }

    if (retryAlg) {
      try {
        prepared = await prepareKey(retryAlg)
      } catch (e) {
        failure = e
        break
      }
      continue
    }
    break
  }

  const error = errorName(failure)
  const mark = await pool.connect()
  try {
    await mark.query("begin")
    await mark.query(`select revision from acl_revision where one for update`)
    const failed = await mark.query(`update key_rotation_request set state='failed',failed_at=clock_timestamp(),error=$2 where id=$1 and state='pending'`, [row!.id, error])
    if (failed.rowCount) await writeAudit(mark, "system:cli", "key_rotation.failed", { requestId: row!.id, alg: row!.alg, error })
    await mark.query("commit")
  } catch (e) {
    await mark.query("rollback").catch(() => {})
    throw e
  } finally { mark.release() }
  throw failure
}
