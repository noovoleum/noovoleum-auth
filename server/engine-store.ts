import { pool, type Reader } from "./db.ts"
import { migrateInstanceAdminDomains, requireListedOwner } from "./instance-admin.ts"
import { PIN_TABLE } from "./pin.ts"

/** Dense commit-ordered invalidation revision: the row lock is held until commit, not a sequence. */
export async function migrateEngine(c: Reader = pool) {
  await c.query(`
    select set_config('noov.actor','system:migration',true), set_config('noov.op','db.migrate',true);
    do $$
    declare r record; normalized text; over_cap int; pin text; bad_orgs text;
    begin
      select org_id into pin from public.noov_platform where one;
      select string_agg(org, ', ') into bad_orgs
      from (
        select m."organizationId" org
        from public.member m
        where pin is null or m."organizationId"<>pin
        group by m."organizationId"
        having bool_or(exists(select 1 from unnest(string_to_array(m.role,',')) x where x<>'owner' and regexp_replace(lower(x),'[^a-z0-9_-]','','g')='owner'))
          and not bool_or(exists(select 1 from unnest(string_to_array(m.role,',')) x where x='owner'))
      ) lost;
      if bad_orgs is not null then
        raise exception 'owner invariant migration refuses tenant owner loss in orgs: %; repair non-canonical owner roles before migrating', bad_orgs;
      end if;
      for r in select id,role from public.member loop
        select string_agg(token, ',' order by ord) into normalized
        from (
          select part token, min(ord) ord
          from unnest(string_to_array(r.role, ',')) with ordinality as pieces(part, ord)
          where part ~ '^[a-z][a-z0-9_-]{0,63}$'
          group by part
        ) pieces;
        normalized := coalesce(normalized, 'member');
        if normalized <> r.role then
          update public.member set role=normalized where id=r.id;
          raise warning 'member.role canonicalized: id=% before=% after=%', r.id, r.role, normalized;
        end if;
      end loop;
      select count(distinct m."userId") into over_cap
      from public.member m join public.noov_platform p on p.org_id=m."organizationId" and p.one
      where exists(select 1 from unnest(string_to_array(m.role,',')) x where x='platform_owner');
      if over_cap > 3 then
        raise exception 'owner invariant migration refuses over-cap install: % platform owners remain; repair memberships before migrating', over_cap;
      end if;
    end $$;
  `)
  // Flush deferred owner/tenant trigger events from the role backfill before ALTER TABLE; PostgreSQL refuses DDL
  // on a table with pending trigger events even though the whole migration is one transaction.
  await c.query("set constraints all immediate")
  await migrateInstanceAdminDomains(c)
  await c.query(`
    select set_config('noov.actor','system:migration',true), set_config('noov.op','db.migrate',true);
    alter table organization add column if not exists deleted_at timestamptz;
    alter table "user" add column if not exists deleted_at timestamptz;
    alter table acl_audit add column if not exists org_path text[];
    create index if not exists acl_audit_org_path_idx on acl_audit using gin (org_path);
    alter table acl_app add column if not exists launch_url text;
    alter table acl_app add column if not exists registry_url text;
    alter table acl_app add column if not exists registry_hash text;
    alter table acl_app add column if not exists registry_fetched_at timestamptz;
    create table if not exists acl_registry (
      app text primary key references acl_app(app) on delete cascade,
      fetched_at timestamptz,
      hash text,
      candidate jsonb,
      base_etag text,
      error text,
      error_at timestamptz,
      updated_at timestamptz not null default clock_timestamp());
    insert into acl_registry(app,fetched_at,hash) select app,registry_fetched_at,registry_hash from acl_app where registry_url is not null on conflict do nothing;
    create table if not exists acl_template (
      org_id text not null references organization(id) on delete cascade, id text not null,
      name text not null, permissions jsonb not null, version integer not null check(version > 0),
      primary key(org_id,id));
    -- A role word can be reused after deletion. Its directory identity cannot.
    alter table acl_template add column if not exists uid uuid not null default gen_random_uuid();
    create unique index if not exists acl_template_uid on acl_template(uid);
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
    -- A named set of features an instance admin copies into an organization's draft. It gives nobody access, so nothing
    -- here moves the access revision; the row is audited all the same.
    create table if not exists org_template (
      id uuid primary key,
      name text not null check (char_length(name) between 1 and 80),
      description text not null default '' check (char_length(description) <= 200),
      permissions jsonb not null check (jsonb_typeof(permissions) = 'array' and jsonb_array_length(permissions) > 0),
      version integer not null check (version > 0),
      updated_at timestamptz not null default clock_timestamp());
    create unique index if not exists org_template_name on org_template (lower(name));
    create table if not exists auth_settings (
      key text primary key check (key ~ '^[a-z0-9][a-z0-9_.-]{0,99}$'),
      value jsonb not null,
      updated_at timestamptz not null default clock_timestamp(),
      updated_by text);
    create table if not exists acl_revision (one boolean primary key check(one), revision bigint not null);
    ${PIN_TABLE}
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
      -- SSO §5: a connection-row update that changes nothing is the sign-in lock, not an authority change.
      if TG_TABLE_NAME = 'ssoProvider' and TG_OP = 'UPDATE' and to_jsonb(OLD) = to_jsonb(NEW) then return null; end if;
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
        deleted_at is null and (not coalesce(banned,false) or "banExpires"<=clock_timestamp())) then
        raise exception 'inactive session subject';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_session_active_user on session;
    create trigger noov_session_active_user before insert on session for each row execute function noov_session_active_user();
    -- AUTH-6/CONSOLE §1: the owner quorum is data integrity, not a caller remember-to-check rule. Constraint triggers
    -- cover provider adapter writes and runtime-role SQL; deferring to commit sees the whole transaction's post-write state.
    alter table noov_platform add column if not exists owner_enrolled boolean not null default false;
    alter table member drop constraint if exists member_role_no_whitespace;
    do $$
    begin
      if not exists(select 1 from pg_constraint where conname='member_role_canonical' and conrelid='public.member'::regclass) then
        alter table public.member add constraint member_role_canonical check(role ~ '^[a-z][a-z0-9_-]{0,63}(,[a-z][a-z0-9_-]{0,63})*$');
      end if;
    end $$;
    -- F2b/§6 step 3: the usability predicate for one user. Used here and by the elevation request checks.
    create or replace function noov_user_usable(uid text) returns boolean language sql stable
      set search_path = pg_catalog, public, pg_temp as $$
      -- An owner whose address is off the list, or not verified, has no owner powers, so never counts as the last one.
      select public.noov_instance_admin(uid) and exists(select 1 from public."user" u where u.id=uid and u.deleted_at is null
        and (not coalesce(u.banned,false) or u."banExpires"<=clock_timestamp())
        and (exists(select 1 from public.passkey p where p."userId"=u.id) or
          (u."twoFactorEnabled" is true
            and (select count(*) from public."twoFactor" t where t."userId"=u.id)=1
            and (select t.verified from public."twoFactor" t where t."userId"=u.id limit 1) is true
            and exists(select 1 from public.account a where a."userId"=u.id and
              a."providerId"='credential' and a."accountId"=u.id and a.password is not null and a.password<>''))))
    $$;
    create or replace function noov_count_platform_owners(pin text, out owners int, out usable int)
      language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
      select count(distinct m."userId")::int, count(distinct case when noov_user_usable(m."userId") then m."userId" end)::int
      from public.member m
      where m."organizationId"=pin and exists(select 1 from unnest(string_to_array(m.role,',')) r where r='platform_owner')
    $$;
    create or replace function noov_assert_platform_owners() returns trigger language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare pin text; enrolled boolean; uid_new text; uid_old text; org_new text; org_old text; owners int; usable int; bumped int; touches boolean;
    begin
      update public.acl_revision set revision=revision+1 where one;
      get diagnostics bumped = row_count;
      if bumped=0 then raise exception 'owner_invariant' using errcode='NO001'; end if;
      select org_id,owner_enrolled into pin,enrolled from public.noov_platform where one;
      if pin is null then return null; end if;
      if TG_TABLE_NAME = 'member' then
        if TG_OP <> 'DELETE' then org_new := NEW."organizationId"; end if;
        if TG_OP <> 'INSERT' then org_old := OLD."organizationId"; end if;
        touches := (org_new=pin and exists(select 1 from unnest(string_to_array(NEW.role,',')) r where r='platform_owner'))
          or (org_old=pin and exists(select 1 from unnest(string_to_array(OLD.role,',')) r where r='platform_owner'));
      else
        if TG_TABLE_NAME = 'user' then
          if TG_OP <> 'DELETE' then uid_new := NEW.id; end if;
          if TG_OP <> 'INSERT' then uid_old := OLD.id; end if;
        else
          if TG_OP <> 'DELETE' then uid_new := NEW."userId"; end if;
          if TG_OP <> 'INSERT' then uid_old := OLD."userId"; end if;
        end if;
        touches := exists(select 1 from public.member m where m."organizationId"=pin and m."userId" in (uid_new,uid_old)
          and exists(select 1 from unnest(string_to_array(m.role,',')) r where r='platform_owner'));
      end if;
      if not touches then return null; end if;
      select c.owners,c.usable into owners,usable from public.noov_count_platform_owners(pin) c;
      if owners>3 or (enrolled and usable<1) then raise exception 'owner_invariant' using errcode='NO001'; end if;
      if not enrolled and usable>=1 then
        if coalesce(current_setting('noov.actor',true),'')='' then perform set_config('noov.actor','system:owner-invariant',true); end if;
        update public.noov_platform set owner_enrolled=true where one;
      end if;
      return null;
    end $$;
    update public.noov_platform p set owner_enrolled=true where not p.owner_enrolled and (select usable from public.noov_count_platform_owners(p.org_id))>=1;
    drop trigger if exists noov_owner_invariant on member;
    create constraint trigger noov_owner_invariant after insert or delete or update of "organizationId","userId",role on member deferrable initially deferred for each row execute function noov_assert_platform_owners();
    drop trigger if exists noov_owner_invariant on "user";
    create constraint trigger noov_owner_invariant after insert or delete or update of id,email,"emailVerified",banned,"banExpires","twoFactorEnabled",deleted_at on "user" deferrable initially deferred for each row execute function noov_assert_platform_owners();
    drop trigger if exists noov_owner_invariant on passkey;
    create constraint trigger noov_owner_invariant after insert or delete or update of "userId" on passkey deferrable initially deferred for each row execute function noov_assert_platform_owners();
    drop trigger if exists noov_owner_invariant on "twoFactor";
    create constraint trigger noov_owner_invariant after insert or delete or update of "userId",verified on "twoFactor" deferrable initially deferred for each row execute function noov_assert_platform_owners();
    drop trigger if exists noov_owner_invariant on account;
    create constraint trigger noov_owner_invariant after insert or delete or update of "userId","providerId","accountId",password on account deferrable initially deferred for each row execute function noov_assert_platform_owners();
    -- A link to the staff IdP verifies an address that is not verified here yet (an invited account is, until it signs in
    -- by email). Better Auth writes that link row only after it has checked the session, the IdP's verified address and its
    -- equality with the signed-in account's address (oauth2/link-account.mjs:47-72), so the verification holds with the
    -- link, in one commit, and never without it. Only for the staff IdP: the two ids are those of ssoProvider in
    -- server/auth.ts. A first login reaches that row only for an address the IdP asserts as verified: validateUserInfo
    -- refuses the others before any row is written. Without this rule Better Auth verifies the address one sign-in later,
    -- and refuses that sign-in first.
    create or replace function noov_sso_link_verifies() returns trigger language plpgsql as $$
    begin
      update public."user" set "emailVerified" = true, "updatedAt" = now()
      where "id" = NEW."userId" and "emailVerified" is distinct from true;
      return null;
    end $$;
    drop trigger if exists noov_sso_link_verifies on account;
    create trigger noov_sso_link_verifies after insert on account for each row
      when (NEW."providerId" in ('authentik', 'zitadel')) execute function noov_sso_link_verifies();
    -- ponytail: every factor or account write now serializes on this one fence row and advances its revision,
    -- including non-owner writes, so RR handoffs cannot reuse a stale snapshot. If sign-in throughput ever shows
    -- contention, replace this with a per-user advisory fence that still shares one quorum version.
    ${["passkey","twoFactor","account"].map((t) => `
      drop trigger if exists noov_invalidation_lock on "${t}";
      create trigger noov_invalidation_lock before insert or update or delete on "${t}" for each statement execute function noov_invalidation_lock();`).join("\n")}
    -- ponytail: keep this invariant in the database because Better Auth's member writers bypass the engine route.
    create or replace function noov_assert_tenant_owner() returns trigger language plpgsql as $$
    declare org text; pin text;
    begin
      org := OLD."organizationId";
      select org_id into pin from noov_platform limit 1;
      if org is distinct from pin and exists(select 1 from unnest(string_to_array(OLD.role,',')) as token(value) where token.value='owner') then
        perform revision from acl_revision where one for update;
        if exists(select 1 from organization where id=org) and not exists(
          select 1 from member m cross join lateral unnest(string_to_array(m.role,',')) as token(value)
          where m."organizationId"=org and token.value='owner') then
          raise exception using errcode='NO002', message='last_owner';
        end if;
      end if;
      return null;
    end $$;
    drop trigger if exists noov_tenant_owner on member;
    create constraint trigger noov_tenant_owner after update or delete on member deferrable initially deferred for each row execute function noov_assert_tenant_owner();
    ${["user", "session", "organization", "member", "organizationRole", "oauthClient", "oauthClientResource", "oauthResource", "ssoProvider", "acl_app", "acl_permission", "acl_tombstone", "acl_org_ceiling", "acl_template", "acl_attachment"].map((t) => `
      drop trigger if exists noov_invalidation_lock on "${t}";
      create trigger noov_invalidation_lock before insert or update or delete on "${t}" for each statement execute function noov_invalidation_lock();
      drop trigger if exists noov_invalidate on "${t}";
      create trigger noov_invalidate after insert or update or delete on "${t}" for each row execute function noov_invalidate();`).join("\n")}
    drop trigger if exists noov_invalidation_lock on key_rotation_request;
    create trigger noov_invalidation_lock before insert or update or delete on key_rotation_request for each statement execute function noov_invalidation_lock();
    drop trigger if exists noov_invalidation_lock on elevation_request;
    create trigger noov_invalidation_lock before insert or update or delete on elevation_request for each statement execute function noov_invalidation_lock();
  `)
  await requireListedOwner(c)
}
