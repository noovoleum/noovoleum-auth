import { pool } from "./db.ts"

/** Dense commit-ordered invalidation revision: the row lock is held until commit, not a sequence. */
export async function migrateEngine() {
  await pool.query(`
    alter table acl_app add column if not exists launch_url text;
    alter table acl_app add column if not exists registry_url text;
    alter table acl_app add column if not exists registry_hash text;
    alter table acl_app add column if not exists registry_fetched_at timestamptz;
    create table if not exists acl_template (
      org_id text not null references organization(id) on delete cascade, id text not null,
      name text not null, permissions jsonb not null, version integer not null check(version > 0),
      primary key(org_id,id));
    create table if not exists acl_attachment (
      org_id text not null, template_id text not null, member_id text not null references member(id) on delete cascade,
      primary key(org_id,template_id,member_id),
      foreign key(org_id,template_id) references acl_template(org_id,id) on delete cascade);
    create or replace function noov_attachment_scope() returns trigger language plpgsql as $$
    begin
      if not exists(select 1 from member where id=NEW.member_id and "organizationId"=NEW.org_id) then
        raise exception 'cross-org template attachment'; end if;
      return NEW;
    end $$;
    drop trigger if exists noov_attachment_scope on acl_attachment;
    create trigger noov_attachment_scope before insert or update on acl_attachment for each row execute function noov_attachment_scope();
    create table if not exists acl_revision (one boolean primary key check(one), revision bigint not null);
    insert into acl_revision values(true,0) on conflict do nothing;
    create table if not exists acl_change (
      app text not null, revision bigint not null, kind text not null, at timestamptz not null default clock_timestamp(),
      primary key(app,revision));
    -- ponytail: serialize authorization mutations for a dense commit-ordered feed; shard by app if write throughput requires it.
    create or replace function noov_invalidation_lock() returns trigger language plpgsql as $$
    begin perform revision from acl_revision where one for update; return null; end $$;
    create or replace function noov_invalidate() returns trigger language plpgsql as $$
    declare r bigint; a text; j jsonb;
    begin
      j := case when TG_OP = 'DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end;
      -- Session keepalive changes no authority. All other session transitions do.
      if TG_TABLE_NAME = 'session' and TG_OP = 'UPDATE' and
        (to_jsonb(OLD) - 'updatedAt') = (to_jsonb(NEW) - 'updatedAt') then return null; end if;
      update acl_revision set revision = revision + 1 where one returning revision into r;
      if TG_TABLE_NAME in ('acl_app','acl_permission','acl_tombstone') then a := j->>'app'; end if;
      if TG_TABLE_NAME = 'oauthClient' then
        select app into a from acl_app where client_id = j->>'clientId';
      end if;
      -- ponytail: broad per-app eviction for shared org/user/session changes; narrow subject fanout when scale requires it.
      insert into acl_change(app,revision,kind)
        select app,r,TG_TABLE_NAME from acl_app where client_id is not null and (a is null or app = a);
      for a in select app from acl_change where revision = r loop
        perform pg_notify('noov_authorization_change',a);
      end loop;
      return null;
    end $$;
    -- Runs after the statement-level ACL fence. A provider sign-in that checked
    -- the ban before suspension may not create a session after it commits.
    create or replace function noov_session_active_user() returns trigger language plpgsql as $$
    begin
      if not exists(select 1 from "user" where id=NEW."userId" and
        (not coalesce(banned,false) or "banExpires"<=clock_timestamp())) then
        raise exception 'inactive session subject';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_session_active_user on session;
    create trigger noov_session_active_user before insert on session for each row execute function noov_session_active_user();
    -- OIDC-PARITY C11, review r3 (R2-B1): a satisfied max_age holds to the code row's own insert. Runs after any lock or
    -- pool wait, at the storage boundary; the app's verification hook performs this insert and maps the refusal to
    -- login_required. Same arithmetic as the hook (epoch ms; numeric, so a huge limit, even in JS exponent form, is just
    -- unbounded); a missing or malformed authTime/limit refuses. r4: decoded as json, not jsonb, so only the three policy
    -- fields are converted (a \\u0000 or lone surrogate elsewhere, e.g. in state, cannot fail the cast); any row naming
    -- noov_max_age that still cannot be read refuses. ponytail: DB clock vs app-written authTime; NTP skew applies.
    create or replace function noov_code_fresh() returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
    declare v json; m text; t text;
    begin
      if position('"authorization_code"' in NEW.value) = 0 then return NEW; end if;
      begin
        v := NEW.value::json;
        if v->>'type' is distinct from 'authorization_code' then return NEW; end if;
        m := v->'query'->>'noov_max_age';
        t := v->>'authTime';
      exception when others then
        if position('"noov_max_age"' in NEW.value) = 0 then return NEW; end if;
        raise exception 'noov: authorization code past max_age' using errcode = 'P0001';
      end;
      if m is null then return NEW; end if;
      if t is null or t !~ '^[0-9]+$' or m !~ '^[0-9]+([.][0-9]+)?([eE][+]?[0-9]+)?$'
        or extract(epoch from clock_timestamp()) * 1000 > t::numeric + m::numeric * 1000 then
        raise exception 'noov: authorization code past max_age' using errcode = 'P0001';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_code_fresh on verification;
    create trigger noov_code_fresh before insert on verification for each row execute function noov_code_fresh();
    ${["user", "session", "organization", "member", "organizationRole", "oauthClient", "oauthClientResource", "oauthResource", "acl_app", "acl_permission", "acl_tombstone", "acl_org_ceiling", "acl_template", "acl_attachment"].map((t) => `
      drop trigger if exists noov_invalidation_lock on "${t}";
      create trigger noov_invalidation_lock before insert or update or delete on "${t}" for each statement execute function noov_invalidation_lock();
      drop trigger if exists noov_invalidate on "${t}";
      create trigger noov_invalidate after insert or update or delete on "${t}" for each row execute function noov_invalidate();`).join("\n")}
  `)
}
