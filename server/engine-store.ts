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
    -- AUTH-6/CONSOLE §1: the owner quorum is data integrity, not a caller remember-to-check rule. Constraint triggers
    -- cover provider adapter writes and runtime-role SQL; deferring to commit sees the whole transaction's post-write state.
    update member set role=(select string_agg(regexp_replace(x,'^\\s+|\\s+$','','g'),',') from unnest(string_to_array(role,',')) x where regexp_replace(x,'^\\s+|\\s+$','','g')<>'') where role ~ '\\s';
    alter table member drop constraint if exists member_role_no_whitespace;
    alter table member add constraint member_role_no_whitespace check(role !~ '\\s');
    create or replace function noov_assert_platform_owners() returns trigger language plpgsql
      set search_path = pg_catalog, pg_temp as $$
    declare pin text; uid text; org text; owners int; usable int;
    begin
      select org_id into pin from public.noov_platform where one;
      if pin is null then return null; end if;
      if TG_TABLE_NAME = 'member' then
        org := coalesce(case when TG_OP <> 'DELETE' then NEW."organizationId" end, case when TG_OP <> 'INSERT' then OLD."organizationId" end);
        if org is distinct from pin or not exists(
          select 1 from unnest(string_to_array(coalesce(case when TG_OP <> 'DELETE' then NEW.role end,''),',')) r where r='platform_owner'
          union select 1 from unnest(string_to_array(coalesce(case when TG_OP <> 'INSERT' then OLD.role end,''),',')) r where r='platform_owner') then return null; end if;
      else
        if TG_TABLE_NAME = 'user' then
          uid := coalesce(case when TG_OP <> 'DELETE' then NEW.id end, case when TG_OP <> 'INSERT' then OLD.id end);
        else
          uid := coalesce(case when TG_OP <> 'DELETE' then NEW."userId" end, case when TG_OP <> 'INSERT' then OLD."userId" end);
        end if;
        if uid is null or not exists(select 1 from public.member m where m."organizationId"=pin and m."userId"=uid
          and exists(select 1 from unnest(string_to_array(m.role,',')) r where r='platform_owner')) then return null; end if;
      end if;
      perform revision from public.acl_revision where one for update;
      select count(distinct m."userId"), count(distinct case when
        (not coalesce(u.banned,false) or u."banExpires"<=clock_timestamp()) and
        ((u."twoFactorEnabled" is true and (select count(*) from public."twoFactor" t where t."userId"=u.id and t.verified is true)=1)
          or exists(select 1 from public.passkey p where p."userId"=u.id)) then m."userId" end)
      into owners, usable
      from public.member m join public."user" u on u.id=m."userId"
      where m."organizationId"=pin and exists(select 1 from unnest(string_to_array(m.role,',')) r where r='platform_owner');
      if owners=1 and usable=0 and current_setting('noov.op',true)='setup.create-owner' then return null; end if;
      if usable<1 or owners>3 then raise exception 'owner_invariant' using errcode='NO001'; end if;
      return null;
    end $$;
    ${["member","user","passkey","twoFactor","account"].map((t) => `
      drop trigger if exists noov_owner_invariant on "${t}";
      create constraint trigger noov_owner_invariant after insert or update or delete on "${t}" deferrable initially deferred for each row execute function noov_assert_platform_owners();`).join("\n")}
    ${["user", "session", "organization", "member", "organizationRole", "oauthClient", "oauthClientResource", "oauthResource", "acl_app", "acl_permission", "acl_tombstone", "acl_org_ceiling", "acl_template", "acl_attachment"].map((t) => `
      drop trigger if exists noov_invalidation_lock on "${t}";
      create trigger noov_invalidation_lock before insert or update or delete on "${t}" for each statement execute function noov_invalidation_lock();
      drop trigger if exists noov_invalidate on "${t}";
      create trigger noov_invalidate after insert or update or delete on "${t}" for each row execute function noov_invalidate();`).join("\n")}
  `)
}
