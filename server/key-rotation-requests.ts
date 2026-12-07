import { pool, type Reader } from "./db.ts"
import { writeAudit } from "./audit-write.ts"
import type { Alg } from "./keys.ts"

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
      check (error is null or octet_length(error) <= 256)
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

const errorName = (e: unknown) => ((e as { code?: string })?.code ?? (e instanceof Error ? e.name : "error")).slice(0, 256)

export async function serveOldestKeyRotationRequest(): Promise<{ served: false } | { served: true; id: string; kid: string }> {
  const c = await pool.connect()
  let row: KeyRotationRequest | undefined
  let failure: unknown, committing = false
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    row = (await c.query<KeyRotationRequest>(`select id,requester,alg,created_at,state,step_up_proof,done_at,failed_at,error,kid
      from key_rotation_request where state='pending' order by created_at,id limit 1 for update`)).rows[0]
    if (!row) {
      await c.query("commit")
      return { served: false }
    }
    try {
      const { addKey } = await import("./keys.ts")
      const kid = await addKey(86400, row.alg, c)
      const done = await c.query(`update key_rotation_request set state='done',done_at=clock_timestamp(),kid=$2 where id=$1 and state='pending'`, [row.id, kid])
      if (done.rowCount !== 1) throw new Error("key rotation request changed while being served")
      await writeAudit(c, "system:cli", "key_rotation.completed", { requestId: row.id, alg: row.alg, kid })
      committing = true
      await c.query("commit")
      return { served: true, id: row.id, kid }
    } catch (e) {
      await c.query("rollback").catch(() => {})
      if (committing) throw e // commit outcome is uncertain; leave the row for a later operator run
      failure = e
    }
  } catch (e) {
    await c.query("rollback").catch(() => {})
    throw e
  } finally { c.release() }

  const error = errorName(failure)
  const mark = await pool.connect()
  try {
    await mark.query("begin")
    await mark.query(`select revision from acl_revision where one for update`)
    const failed = await mark.query(`update key_rotation_request set state='failed',failed_at=clock_timestamp(),error=$2 where id=$1 and state='pending'`, [row.id, error])
    if (failed.rowCount) await writeAudit(mark, "system:cli", "key_rotation.failed", { requestId: row.id, alg: row.alg, error })
    await mark.query("commit")
  } catch (e) {
    await mark.query("rollback").catch(() => {})
    throw e
  } finally { mark.release() }
  throw failure
}
