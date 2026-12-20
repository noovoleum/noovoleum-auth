import pg from "pg"
import { asActor, pool, type Reader } from "./db.ts"
import { writeAudit } from "./audit-write.ts"

export type ElevationStatus = "pending" | "approved" | "denied" | "cancelled" | "expired"
export type ElevationRequestRow = {
  id: string
  subject_id: string
  requester_id: string
  roles: string[]
  status: ElevationStatus
  created_at: Date
  decision_deadline: Date
  decided_by: string | null
  decided_at: Date | null
  self_approved: boolean | null
  closed_by: string | null
  closed_at: Date | null
}

export async function migrateElevationRequests(c: Reader) {
  await c.query(`
    create table if not exists elevation_request (
      id text primary key,
      subject_id text not null,
      requester_id text not null,
      roles text[] not null check (cardinality(roles) between 1 and 6),
      status text not null default 'pending' check (status in ('pending','approved','denied','cancelled','expired')),
      created_at timestamptz not null default clock_timestamp(),
      decision_deadline timestamptz not null,
      decided_by text,
      decided_at timestamptz,
      self_approved boolean,
      closed_by text,
      closed_at timestamptz,
      check (octet_length(id) between 1 and 128),
      check (octet_length(subject_id) between 1 and 128),
      check (octet_length(requester_id) between 1 and 128),
      check (decided_by is null or octet_length(decided_by) between 1 and 128),
      check (closed_by is null or octet_length(closed_by) between 1 and 128)
    );
    create unique index if not exists elevation_request_subject_pending_key on elevation_request(subject_id) where status = 'pending';
    create index if not exists elevation_request_deadline_pending_idx on elevation_request(decision_deadline) where status = 'pending';
    -- §5 guard with the named deviation: the runtime role keeps UPDATE, so this trigger is the only barrier on writes.
    -- The migration role (table owner) may repair or simulate states; DELETE and TRUNCATE raise for every role.
    create or replace function noov_elevation_request_guard() returns trigger language plpgsql
      set search_path = pg_catalog, pg_temp as $$
    declare owner_role boolean; actor text; actor_user text;
    begin
      if TG_OP = 'TRUNCATE' then raise exception 'elevation_request rows cannot be truncated'; end if;
      if TG_OP = 'DELETE' then raise exception 'elevation_request rows cannot be deleted'; end if;
      if TG_OP = 'INSERT' then
        if NEW.status <> 'pending' or NEW.decided_by is not null or NEW.decided_at is not null
          or NEW.self_approved is not null or NEW.closed_by is not null or NEW.closed_at is not null
          then raise exception 'elevation requests are created pending'; end if;
        -- Always server time: a caller-supplied created_at could backdate the row or set a future one that never lapses.
        NEW.created_at := clock_timestamp();
        -- An attributed insert must come from the requester themselves (an unattributed one is refused by the audit
        -- trigger as before); a system or other user actor cannot file a request with a forged requester_id.
        actor := coalesce(current_setting('noov.actor', true), '');
        actor_user := case when actor like 'user:%' then substr(actor, 6) else null end;
        if actor <> '' and (actor_user is null or actor_user <> NEW.requester_id) then raise exception 'elevation request is filed by its requester'; end if;
        if NEW.decision_deadline is not null and NEW.decision_deadline is distinct from NEW.created_at + interval '24 hours'
          then raise exception 'elevation request decision deadline is created_at + 24 hours'; end if;
        NEW.decision_deadline := NEW.created_at + interval '24 hours';
        if cardinality(NEW.roles) < 1 or not (NEW.roles <@ array['platform_owner','platform_admin','platform_security','platform_auditor','platform_support'])
          then raise exception 'invalid elevation request roles'; end if;
        if 'platform_owner' = any(NEW.roles) and NEW.roles <> array['platform_owner']
          then raise exception 'owner elevation row is exactly platform_owner'; end if;
        return NEW;
      end if;
      owner_role := pg_catalog.pg_has_role(current_user, (select c.relowner from pg_catalog.pg_class c where c.oid = TG_RELID), 'MEMBER') is true;
      if owner_role then return NEW; end if;
      if OLD.status <> 'pending' then raise exception 'elevation request is closed'; end if;
      if NEW.id is distinct from OLD.id or NEW.subject_id is distinct from OLD.subject_id
        or NEW.requester_id is distinct from OLD.requester_id or NEW.roles is distinct from OLD.roles
        or NEW.created_at is distinct from OLD.created_at or NEW.decision_deadline is distinct from OLD.decision_deadline
        then raise exception 'elevation request identity columns never change'; end if;
      actor := coalesce(current_setting('noov.actor', true), '');
      actor_user := case when actor like 'user:%' then substr(actor, 6) else null end;
      if NEW.status = 'approved' then
        if not (clock_timestamp() < NEW.decision_deadline) then raise exception 'elevation request approved after its decision deadline'; end if;
        if NEW.decided_by is null or NEW.decided_at is null then raise exception 'approved elevation request needs a decider and time'; end if;
        if actor_user is null then raise exception 'an approved elevation request is decided by a user'; end if;
        if NEW.decided_by <> actor_user then raise exception 'decided_by must be the deciding actor'; end if;
        NEW.self_approved := (NEW.decided_by = NEW.requester_id or NEW.decided_by = NEW.subject_id);
        if NEW.closed_by is not null or NEW.closed_at is not null then raise exception 'approved elevation request cannot be closed'; end if;
      elsif NEW.status = 'denied' then
        if NEW.decided_by is null or NEW.decided_at is null then raise exception 'denied elevation request needs a decider and time'; end if;
        if actor_user is null then raise exception 'a denied elevation request is decided by a user'; end if;
        if NEW.decided_by <> actor_user then raise exception 'decided_by must be the deciding actor'; end if;
        if NEW.self_approved is not null or NEW.closed_by is not null or NEW.closed_at is not null then raise exception 'denied elevation request carries only decision columns'; end if;
      elsif NEW.status = 'cancelled' then
        if NEW.closed_by is distinct from OLD.requester_id or NEW.closed_at is null then raise exception 'cancelled elevation request is closed by its requester'; end if;
        if actor_user is null or NEW.closed_by <> actor_user then raise exception 'cancelled elevation request is closed by its requester'; end if;
        if NEW.decided_by is not null or NEW.decided_at is not null or NEW.self_approved is not null then raise exception 'cancelled elevation request has no decider'; end if;
      elsif NEW.status = 'expired' then
        if not (clock_timestamp() >= NEW.decision_deadline) then raise exception 'elevation request expired before its decision deadline'; end if;
        if NEW.closed_by is null or NEW.closed_at is null then raise exception 'expired elevation request needs its closer and time'; end if;
        if actor <> 'system:elevation' then raise exception 'expired elevation request is closed by the expiry pass'; end if;
        if NEW.closed_by <> 'system:elevation' then raise exception 'expired elevation request is closed by the expiry pass'; end if;
        if NEW.decided_by is not null or NEW.decided_at is not null or NEW.self_approved is not null then raise exception 'expired elevation request has no decider'; end if;
      else
        raise exception 'invalid elevation request transition';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_elevation_request_guard on elevation_request;
    create trigger noov_elevation_request_guard before insert or update or delete on elevation_request
      for each row execute function noov_elevation_request_guard();
    drop trigger if exists noov_elevation_request_truncate on elevation_request;
    create trigger noov_elevation_request_truncate before truncate on elevation_request
      for each statement execute function noov_elevation_request_guard();`)
}

/** Fenced transaction in the engine's lock order: acl_revision first, then the row. */
async function fenced<T>(database: { connect(): Promise<pg.PoolClient> }, f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await database.connect()
  try {
    await c.query("begin")
    // The pass runs as system:elevation whether the caller's pool carries the actor wrapper or not.
    await c.query(`select set_config('noov.actor','system:elevation',true), set_config('noov.op','elevation.expire',true)`)
    await c.query(`select revision from acl_revision where one for update`)
    const result = await f(c)
    await c.query("commit")
    return result
  } catch (e) {
    await c.query("rollback").catch(() => {})
    throw e
  } finally { c.release() }
}

/** One pending-expiry pass: each due row in its own fenced transaction, compare-and-set on status and deadline. */
export async function expireElevationRequestsOnce(database: { connect(): Promise<pg.PoolClient> } = pool) {
  return asActor({ actor: "system:elevation", op: "elevation.expire" }, async () => {
    const reader = await database.connect()
    let due: { id: string }[]
    try {
      await reader.query("begin isolation level repeatable read read only")
      due = (await reader.query<{ id: string }>(
        `select id from elevation_request where status='pending' and decision_deadline <= clock_timestamp()
         order by decision_deadline, id limit 200`)).rows
      await reader.query("commit")
    } catch (e) { await reader.query("rollback").catch(() => {}); throw e } finally { reader.release() }
    let expired = 0
    for (const { id } of due) {
      const count = await fenced(database, async (c) => {
        const row = (await c.query<ElevationRequestRow>(`select * from elevation_request where id=$1 and status='pending' for update`, [id])).rows[0]
        if (!row) return 0
        const dueNow = (await c.query<{ due: boolean }>(
          `select clock_timestamp() >= decision_deadline due from elevation_request where id=$1`, [id])).rows[0]?.due
        if (!dueNow) return 0
        const pin = (await c.query<{ org_id: string }>(`select org_id from noov_platform where one`)).rows[0]?.org_id
        if (!pin) return 0
        const updated = await c.query(
          `update elevation_request set status='expired', closed_by='system:elevation', closed_at=clock_timestamp()
           where id=$1 and status='pending' and decision_deadline <= clock_timestamp()`, [row.id])
        if (updated.rowCount !== 1) return 0
        await writeAudit(c, "system:elevation", "platform.elevation.expired",
          { requestId: row.id, orgId: pin, userId: row.subject_id, roles: row.roles })
        return 1
      })
      expired += count
    }
    return expired
  })
}

/** Once-a-minute pending-expiry worker; part of correctness, so it has no off switch. */
export function startElevationWorker(database: { connect(): Promise<pg.PoolClient> } = pool) {
  let stopped = false, running = false, timer: NodeJS.Timeout | undefined, current: Promise<void> | undefined
  const tick = async () => {
    if (running || stopped) return
    running = true
    try { await expireElevationRequestsOnce(database) }
    catch (e) { console.warn(`elevation expiry: ${(e as Error).name}`) }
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
