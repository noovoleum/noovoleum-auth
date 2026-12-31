// Database-backed ACL: apps register permissions at runtime, orgs get a ceiling, roles are per-org data.
// Effective permission in a token = (member's role permissions) ∩ (registered catalog) ∩ (org ceiling).
import { createAccessControl } from "better-auth/plugins/access"
import { defaultStatements, ownerAc, adminAc, memberAc } from "better-auth/plugins/organization/access"
import { createHash } from "node:crypto"
import { APIError, getSessionFromCtx } from "better-auth/api"
import { activeUser, actorCtx, asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { migrateEngine } from "./engine-store.ts"
import { migrateIdentity } from "./identity.ts"
import { instanceAdmin } from "./instance-admin.ts"
import { ManifestError } from "./manifest-error.ts"
import { FLUSH_OUTBOX_NOW, migrateAudit, writeAudit, type AuditEvent } from "./audit-write.ts"
import { migrateKeyRotationRequests } from "./key-rotation-requests.ts"
import { migrateElevationRequests } from "./elevation-requests.ts"
import { approvalOwnedWrite, platformOrgGrantable, tenantGrantable } from "../shared/grants.ts"

type Perms = Record<string, string[]>
/** Additive migration revision exposed to operators; increment only when this migration gains schema work. */
export const MIGRATION_VERSION = 18

// Better Auth checks role writes against ac.statements and authorizes builtin roles via role.statements.
// Both are plain objects held by reference, so we mutate them in place when the catalog changes (no redeploy).
// ponytail: relies on Better Auth 1.7.x internals; version pinned, acl-smoke.mjs guards it.
const audit = ["read"]
const statements: Perms = { ...defaultStatements, audit } as unknown as Perms
export const ac = createAccessControl(statements as never)
const appGrants: Perms = {}
export const roles = {
  owner: ac.newRole(Object.assign(appGrants, ownerAc.statements, { audit }) as never),
  admin: ac.newRole({ ...adminAc.statements, audit } as never),
  member: ac.newRole({ ...memberAc.statements } as never),
}
const builtin = new Set(Object.keys(statements))
const ORG_PERMISSIONS = new Set(["organization:update", "member:create", "member:update", "member:delete",
  "ac:create", "ac:read", "ac:update", "ac:delete", "audit:read"])
/** Canonical stored member roles: comma-separated exact tokens. Input validation rejects whitespace before storage. */
// Stored roles use exact comma splitting: admission never repairs whitespace or case, and readers never trim tokens.
export const roleTokens = (role: string) => role.split(",").filter(Boolean)
/** The permissions a custom role's stored JSON grants, as `resource:action`. An unreadable or wrong-shaped entry grants
 *  nothing. Shared by the two usage reads (`readAppUsage` and `readOrgUsage`), which never fail a page over one bad row. */
export const rolePermissions = (raw: string | null | undefined): string[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return []
    const out: string[] = []
    for (const [resource, actions] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(actions)) continue
      for (const action of actions) if (typeof action === "string") out.push(`${resource}:${action}`)
    }
    return out
  } catch { return [] }
}

// ---- platform org + platform roles (CONSOLE §0, M7/B1) -------------------------------------------------------------
/** Platform roles are code constants: their exact permission strings, never organizationRole rows. */
export const ELEVATION_REQUEST = "auth:remote.elevation:request"
export const ELEVATION_DECIDE = "auth:remote.elevation:decide"
export const PLATFORM_ROLES: Record<string, string[]> = {
  platform_owner: [], // derived below; never maintain a second permission list
  platform_developer: ["auth:developer.docs:read", "auth:developer.design:read"],
  platform_admin: ["auth:platform:read", "auth:org:read", "auth:org:manage", "auth:org.ceiling:manage", "auth:user:read", "auth:user:manage", "auth:app:read", "auth:app:manage", "auth:session:read", "auth:session:revoke", "auth:audit:read"],
  platform_security: ["auth:platform:read", "auth:settings:read", "auth:settings:manage", "auth:system:read", "auth:system:manage", "auth:session:read", "auth:session:revoke", "auth:audit:read", "auth:audit:export", "auth:audit.pii:read"],
  platform_auditor: ["auth:platform:read", "auth:org:read", "auth:user:read", "auth:app:read", "auth:session:read", "auth:audit:read", "auth:settings:read", "auth:system:read"],
  platform_support: ["auth:user:read", "auth:org:read", "auth:invitation:resend", "auth:session:revoke"],
}
PLATFORM_ROLES.platform_owner = [...new Set(["auth:platform.staff:manage", ELEVATION_REQUEST, ELEVATION_DECIDE, ...Object.values(PLATFORM_ROLES).flat()])].sort()
/** CONSOLE §1: the application precheck uses the same SQL usability predicate as the deferred database trigger;
 *  the trigger remains the final serialized authority at commit. */
export async function assertPlatformOwners(c: Reader) {
  const pin = await platformOrgId(c)
  if (!pin) throw new ManifestError(409, "owner_invariant")
  await c.query(`select id from organization where id=$1 for update`, [pin])
  const { rows: [count] } = await c.query<{ owners: number; usable: number }>(`select owners,usable from noov_count_platform_owners($1)`, [pin])
  const { rows: [state] } = await c.query<{ owner_enrolled: boolean }>(`select owner_enrolled from noov_platform where one`)
  if ((count?.owners ?? 0) > 3 || (state?.owner_enrolled && (count?.usable ?? 0) < 1)) throw new ManifestError(409, "owner_invariant")
}
/** The platform org is pinned by immutable id (one-row config written at bootstrap), never by slug. */
// The pin is write-once (runtime role has no write grant), so a found id is cached; absence never is (N1).
let platformId: string | undefined
export async function platformOrgId(c: Reader = pool) {
  platformId ??= (await c.query<{ org_id: string }>(`select org_id from noov_platform limit 1`)).rows[0]?.org_id
  return platformId ?? null
}
export async function setPlatformOrg(orgId: string) {
  // It stands on its own: nothing done to another organization may reach the instance admins.
  if ((await pool.query(`select 1 from organization where id=$1 and "parentId" is not null`, [orgId])).rowCount) throw new Error("the platform organization must not have a parent")
  await pool.query(`insert into noov_platform (one, org_id) values (true, $1) on conflict (one) do nothing`, [orgId])
  return platformOrgId()
}
/** M6 boot check: the runtime role must not own the audited schema or be superuser (it could drop the triggers).
 *  ALLOW_DB_OWNER=1 is the explicit dev/demo opt-out. */
export async function requireRestrictedRole(allowDevOverride = true) {
  if (allowDevOverride && process.env.ALLOW_DB_OWNER === "1") return
  const { rows: [r] } = await pool.query<{ su: boolean; owns: number }>(
    `select (select rolsuper from pg_roles where rolname = current_user) su,
            (select count(*)::int from pg_tables where schemaname = 'public' and tableowner = current_user and tablename = any($1)) owns`,
    [[...Object.keys(AUDITED), "audit_event", "acl_audit", "acl_audit_pii", "event_outbox", "outbox_counter", "outbox_cursor", "outbox_sink_hold", "outbox_storage_reserve"]])
  if (r!.su || r!.owns) throw new Error("runtime DB role is superuser or owns audited tables: run the server as APP_DB_ROLE (or ALLOW_DB_OWNER=1 for dev)")
}
/** Server boot: refuse to serve without a pinned, existing platform org (N1: no silent fallback to tenant powers). */
/** One current platform authority derivation; system bypass is only explicit host CLI context. */
export async function platformCapability(userId: string, permission: string, c?: Reader): Promise<boolean> {
  if (!c) return readSnapshot((tx) => platformCapability(userId,permission,tx))
  return (await platformPermissions(userId, c)).includes(permission)
}

// Reuse precomputed access only when it came from this same database snapshot.
export async function platformPermissions(userId: string, c: Reader, entries?: OrgEntry[]) {
  const active = await activeUser(userId, c)
  const pin = active ? await platformOrgId(c) : null
  return pin ? (entries ?? await orgAccess(userId, null, c)).filter((o) => o.id === pin).flatMap((o) => o.permissions) : []
}
export async function providerCapability(userId: string, permission: string) {
  return actorCtx.getStore()?.system === true || platformCapability(userId,permission)
}
export async function warnPlatformCeiling() {
  const pid=await platformOrgId()
  if (pid && !(await pool.query(`select 1 from acl_org_ceiling where org_id=$1 limit 1`,[pid])).rowCount)
    console.warn("WARNING platform org ceiling is empty: platform management is disabled; an operator must explicitly configure its ceiling")
}
export async function requirePlatformOrg() {
  const { rows } = await pool.query(`select 1 from noov_platform p join organization o on o.id = p.org_id`)
  if (!rows.length) throw new Error("platform org not pinned (or pinned org missing): run `cli platform <slug>` as the migration role")
}

/** Server start: new code on an older schema would fail one query at a time, and some checks answer a failed query with "no". */
export async function requireSchema() {
  const { rows: [row] } = await pool.query<{ version: number }>(`select version from noov_schema_version where one`)
  if (!row || row.version < MIGRATION_VERSION) throw new Error(`database schema ${row?.version ?? "unknown"} is older than ${MIGRATION_VERSION}: run \`cli migrate\` as the migration role first`)
}

export async function migrate(backfillAudit = false) {
  const client = await pool.connect()
  try {
    await client.query("begin")
    await client.query(`
    -- 17: older servers can still read and write this schema. A conflicting name now fails at the database too.
    lock table "organizationRole" in share row exclusive mode;
    do $$ begin
      if exists (select 1 from "organizationRole" group by "organizationId", role having count(*) > 1) then
        raise exception 'Duplicate role names within an organization. Resolve duplicates before migrating.';
      end if;
    end $$;
    create unique index if not exists organization_role_org_name_key on "organizationRole"("organizationId", role);
    create table if not exists acl_app (app text primary key, audience text unique not null, updated_at timestamptz not null default now());
    create table if not exists acl_permission (app text not null references acl_app on delete cascade, resource text not null, action text not null, primary key (resource, action));
    create table if not exists acl_org_ceiling (org_id text not null, resource text not null, action text not null, primary key (org_id, resource, action));
    create table if not exists acl_audit (at timestamptz not null default now(), actor text not null, what text not null, detail jsonb);
    alter table acl_audit add column if not exists id bigint generated always as identity;
    create unique index if not exists acl_audit_id_key on acl_audit(id);
    create index if not exists acl_audit_at_id_idx on acl_audit(at desc, id desc);
    create index if not exists acl_audit_org_at_id_idx on acl_audit((detail->>'orgId'), at desc, id desc);
    create index if not exists acl_audit_what_at_idx on acl_audit(what, at);
    alter table acl_app add column if not exists client_id text unique;
    alter table acl_app add column if not exists manifest jsonb;
    alter table acl_app add column if not exists display_name_override text;
    alter table acl_app add column if not exists icon_png bytea;
    alter table acl_app add column if not exists custom_permissions jsonb;
    -- One confirmed approval by one person for one MCP client, inside one browser session (contract/designs/auth-mcp.md rule 6).
    create table if not exists mcp_connection (id text primary key, user_id text not null references "user"(id) on delete cascade,
      session_id text not null references session(id) on delete cascade, client_id text not null references "oauthClient"("clientId") on delete cascade,
      code_identifier text not null, permissions text[] not null, created_at timestamptz not null default clock_timestamp(), unique (session_id, client_id));
    -- Where an app client's permissions were held when they were granted: [{id, scope, permissions}] (mcp-gateway.md rule 5).
    alter table mcp_connection add column if not exists orgs jsonb not null default '[]';
    -- New connections of both kinds are independent of the browser session (mcp-gateway.md rule 18).
    -- approved_in is where the person approved it: no foreign key, because that session can be gone.
    alter table mcp_connection alter column session_id drop not null;
    alter table mcp_connection add column if not exists approved_in text;
    alter table mcp_connection add column if not exists approved_on text; -- the User-Agent of the browser that approved it, for Devices
    create unique index if not exists mcp_connection_code on mcp_connection (code_identifier);
    -- Destructive calls waiting for their person's yes (contract/designs/mcp-gateway.md, Proposals). No foreign key to the
    -- connection: a proposal outlives it, to say that it was cancelled.
    create table if not exists mcp_proposal (id text primary key, user_id text not null references "user"(id) on delete cascade,
      connection_id text not null, code_identifier text not null, session_id text not null, client_id text not null, client_name text,
      app text not null, app_name text not null, tool text not null, title text not null, definition text not null, call_hash text not null, digest text not null,
      arguments text, result text, created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null, decided_at timestamptz, finished_at timestamptz,
      status text not null default 'open' check (status in ('open','running','done','failed','unknown','not_sent','tool_changed','denied','expired','cancelled')),
      check (status in ('open','running','unknown') or arguments is null));
    create unique index if not exists mcp_proposal_open_call on mcp_proposal (connection_id, call_hash) where status='open';
    create index if not exists mcp_proposal_person on mcp_proposal (user_id, created_at desc);
    alter table mcp_proposal add column if not exists locked boolean not null default true; -- its tool always asks
    alter table mcp_proposal add column if not exists reads boolean not null default false;
    alter table mcp_proposal add column if not exists kind text not null default 'app' check (kind in ('app','admin')),
      add column if not exists critical boolean, add column if not exists irreversible boolean,
      add column if not exists proof text check (proof in ('plain','window')), add column if not exists facts text,
      add column if not exists first_read_at timestamptz, add column if not exists public_key_hash text;
    -- The previous digest did not cover the classification. Never accept it as a new approval.
    update mcp_proposal set critical=locked, irreversible=locked, proof=case when locked then 'window' else 'plain' end,
      arguments=case when status='open' then null else arguments end, finished_at=case when status='open' then now() else finished_at end,
      status=case when status='open' then 'cancelled' else status end where critical is null;
    create unique index if not exists mcp_registration_key on mcp_proposal(public_key_hash) where public_key_hash is not null;
    create or replace function noov_forget_results() returns trigger language plpgsql
      set search_path = pg_catalog, public, pg_temp as $$
    begin
      update mcp_proposal set result=null where connection_id=old.id and kind='admin' and result is not null;
      return old;
    end $$;
    drop trigger if exists noov_forget_results on mcp_connection;
    create trigger noov_forget_results after delete on mcp_connection for each row execute function noov_forget_results();
    alter table mcp_proposal alter column session_id drop not null; -- not written any more
    -- What a person chose to be asked about, for all their agents (mcp-gateway.md P12). An empty tool is "every change".
    create table if not exists mcp_ask (user_id text not null references "user"(id) on delete cascade, app text not null references acl_app(app) on delete cascade,
      tool text not null, ask boolean not null, at timestamptz not null default clock_timestamp(), primary key (user_id, app, tool), check (tool<>'' or ask));
    do $$ begin
      if to_regclass('public.mcp_setting') is null then
        create table mcp_setting (user_id text not null references "user"(id) on delete cascade,
          app text not null references acl_app(app) on delete cascade, reads boolean not null, tool text not null,
          setting text not null check (setting in ('allow','ask','block') and (tool<>'' or setting<>'allow')),
          at timestamptz not null default clock_timestamp(), primary key (user_id, app, reads, tool));
        insert into mcp_setting select user_id,app,false,tool,case when ask then 'ask' else 'allow' end,at from mcp_ask a
          where tool='' or not exists (select 1 from mcp_ask g where g.user_id=a.user_id and g.app=a.app and g.tool='');
      end if;
    end $$;
    -- 18: additive. Older servers can run but cannot enforce organization limits.
    create table if not exists mcp_limit (
      org_id text not null references organization(id) on delete cascade, app text not null references acl_app(app) on delete cascade,
      reads boolean not null, tool text not null, setting text not null check (setting in ('ask','block') or (tool<>'' and setting='allow')),
      "by" text references "user"(id) on delete set null, at timestamptz not null default clock_timestamp(),
      primary key (org_id, app, reads, tool));
    -- contract/designs/mcp-gateway.md rule 1: a token for an app's MCP address must never be good for another app, so every
    -- audience and MCP address shares one primary key, which also holds between two writes at the same moment.
    alter table acl_app add column if not exists mcp_url text;
    create table if not exists acl_app_uri (uri text primary key, app text not null references acl_app(app) on delete cascade, kind text not null check (kind in ('audience','mcp')));
    create or replace function noov_app_uri() returns trigger language plpgsql as $$
    begin
      if NEW.mcp_url is not null and exists(select 1 from "oauthResource" where identifier=NEW.mcp_url) then
        raise exception 'mcp_url is a registered resource' using errcode='unique_violation';
      end if;
      delete from acl_app_uri where app=NEW.app;
      insert into acl_app_uri(uri,app,kind) values(NEW.audience,NEW.app,'audience');
      if NEW.mcp_url is not null then insert into acl_app_uri(uri,app,kind) values(NEW.mcp_url,NEW.app,'mcp'); end if;
      return null;
    end $$;
    drop trigger if exists noov_app_uri on acl_app;
    create trigger noov_app_uri after insert or update of audience,mcp_url on acl_app for each row execute function noov_app_uri();
    insert into acl_app_uri(uri,app,kind) select audience,app,'audience' from acl_app on conflict do nothing;
    create or replace function noov_resource_uri() returns trigger language plpgsql as $$
    begin
      if exists(select 1 from acl_app_uri where uri=NEW.identifier and kind='mcp') then
        raise exception 'the resource is the MCP address of an app' using errcode='unique_violation';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_resource_uri on "oauthResource";
    create trigger noov_resource_uri before insert or update of identifier on "oauthResource" for each row execute function noov_resource_uri();
    -- An MCP client reaches Auth's own tools or the person's apps, never both: its kind is fixed when it is registered.
    create or replace function noov_mcp_client_kind() returns trigger language plpgsql as $$
    begin
      if NEW.metadata->>'noovMcpClient' is distinct from OLD.metadata->>'noovMcpClient' then
        raise exception 'the kind of an MCP client is fixed' using errcode='check_violation';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_mcp_client_kind on "oauthClient";
    create trigger noov_mcp_client_kind before update on "oauthClient" for each row execute function noov_mcp_client_kind();
    create table if not exists acl_tombstone (app text not null references acl_app, permission text not null, primary key (app, permission));
    -- SSO §2: the connection table itself is Better Auth's (runMigrations creates it from the mounted sso plugin,
    -- before this block, with providerId unique). These are the house constraints: one connection per organization,
    -- one domain per connection, and domains compare case-insensitively because our endpoints store them lowercase.
    create unique index if not exists sso_provider_one_per_org on "ssoProvider"("organizationId") where "organizationId" is not null;
    create unique index if not exists sso_provider_one_per_domain on "ssoProvider"(lower("domain"));
    -- The challenge token column is ours (the plugin's schema carries domainVerified only); without it the
    -- challenge/verify routes have nothing to write (found by the f-sso proof lane). The plugin's migration makes
    -- userId NOT NULL (it assumes the registrar is always a signed-in user); org connections have no owning user,
    -- so the column is nullable here — sign-in resolves by providerId alone.
    alter table "ssoProvider" add column if not exists "domainVerified" boolean;
    alter table "ssoProvider" add column if not exists "domainVerificationToken" text not null default '';
    alter table "ssoProvider" alter column "userId" drop not null;
    create table if not exists noov_platform (one boolean primary key default true check (one), org_id text not null unique);
    create table if not exists noov_schema_version (one boolean primary key default true check (one), version integer not null, updated_at timestamptz not null default now());
    insert into noov_schema_version (one, version) values (true, ${MIGRATION_VERSION})
      on conflict (one) do update set version = greatest(noov_schema_version.version, excluded.version), updated_at = now()
      where noov_schema_version.version < excluded.version;
    -- APPROVALS §8.1/§8.3: one commit-ordered event spine. Producers append seq=NULL in their own transaction;
    -- the owner-owned sequencer is the only path that may assign seq, so consumers never use at as an ordering token.
    create table if not exists event_outbox (
      event_id uuid primary key default gen_random_uuid(),
      seq bigint unique,
      at timestamptz not null default clock_timestamp(),
      class text not null check (class in ('audit','contract','approval')),
      type text not null,
      schema integer not null check (schema = 1),
      subject text not null,
      subject_version bigint not null default 1,
      org_path text[] not null default '{}',
      data jsonb not null default '{}'
    );
    create index if not exists event_outbox_unsequenced_idx on event_outbox(at, event_id) where seq is null;
    create index if not exists event_outbox_seq_idx on event_outbox(seq) where seq is not null;
    create index if not exists event_outbox_contract_subject_idx on event_outbox(subject, subject_version) where class = 'contract';
    create index if not exists event_outbox_type_at_idx on event_outbox(type, at, event_id);
    create index if not exists event_outbox_type_subject_at_idx on event_outbox(type, subject, at, event_id);
    create table if not exists outbox_counter (one boolean primary key default true check (one), next_seq bigint not null default 0 check (next_seq >= 0));
    create table if not exists outbox_cursor (
      sink text not null,
      epoch text not null,
      seq bigint not null check (seq >= 0),
      lease_token uuid not null,
      lease_expires_at timestamptz not null,
      updated_at timestamptz not null default clock_timestamp(),
      retry_count integer not null default 0 check (retry_count >= 0),
      next_retry_at timestamptz,
      pending_last_seq bigint,
      dead_letters bigint not null default 0 check (dead_letters >= 0),
      primary key (sink, epoch)
    );
    alter table outbox_cursor add column if not exists pending_last_seq bigint;
    create table if not exists outbox_sink_hold (
      sink text not null,
      epoch text not null,
      first_seq bigint not null check (first_seq >= 0),
      last_seq bigint not null check (last_seq >= first_seq),
      reason text not null,
      created_at timestamptz not null default clock_timestamp(),
      reconciled_at timestamptz,
      primary key (sink, epoch, first_seq, last_seq)
    );
    create table if not exists outbox_storage_reserve (one boolean primary key default true check (one), reserved_bytes bigint not null default 0 check (reserved_bytes >= 0));

    -- Write-time subtree scope: root-to-leaf, never recomputed from a later parent shape by readers.
    create or replace function noov_org_path(p_org text) returns text[] language sql stable
      set search_path = pg_catalog, public, pg_temp as $$
      with recursive up as (
        select o.id, o."parentId", 0 depth from public.organization o where o.id = p_org
        union all
        select p.id, p."parentId", up.depth + 1 from up join public.organization p on p.id = up."parentId" where up.depth < 8
      ) select coalesce(array_agg(up.id order by up.depth desc), case when p_org is null then '{}'::text[] else array[p_org] end) from up;
    $$;

    create or replace function noov_outbox_immutable() returns trigger language plpgsql
      set search_path = pg_catalog, public, pg_temp as $$
    declare owner_ok boolean;
    begin
      if TG_OP = 'INSERT' then
        if NEW.seq is not null then raise exception 'event_outbox insert with seq refused'; end if;
        return NEW;
      end if;
      owner_ok := pg_catalog.pg_has_role(current_user, (select c.relowner from pg_catalog.pg_class c where c.oid = TG_RELID), 'MEMBER') is true;
      if TG_OP = 'UPDATE' then
        if owner_ok and OLD.seq is null and NEW.seq is not null and (to_jsonb(NEW)-'seq') = (to_jsonb(OLD)-'seq') then return NEW; end if;
        raise exception 'event_outbox is append-only';
      end if;
      if TG_OP = 'DELETE' then
        if owner_ok and coalesce(current_setting('noov.outbox_archive', true), '') = 'on' then return OLD; end if;
        raise exception 'event_outbox is append-only';
      end if;
      raise exception 'event_outbox is append-only';
    end $$;
    drop trigger if exists noov_outbox_immutable on event_outbox;
    create trigger noov_outbox_immutable before insert or update or delete on event_outbox for each row execute function noov_outbox_immutable();
    drop trigger if exists noov_outbox_truncate on event_outbox;
    create trigger noov_outbox_truncate before truncate on event_outbox for each statement execute function noov_outbox_immutable();

    create or replace function noov_outbox_counter_forward() returns trigger language plpgsql
      set search_path = pg_catalog, public, pg_temp as $$
    begin
      if NEW.next_seq < OLD.next_seq then raise exception 'outbox next_seq may only move forward'; end if;
      return NEW;
    end $$;
    drop trigger if exists noov_outbox_counter_forward on outbox_counter;
    create trigger noov_outbox_counter_forward before update on outbox_counter for each row execute function noov_outbox_counter_forward();

    create or replace function noov_outbox_assign_seq(batch_limit integer)
      returns table(assigned integer, first_seq bigint, last_seq bigint)
      language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare n integer := 0; lo bigint; hi bigint;
    begin
      if batch_limit is null or batch_limit < 1 or batch_limit > 1000 then raise exception 'outbox batch limit must be in [1,1000]'; end if;
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('noov_outbox_assign_seq'));
      insert into public.outbox_counter(one,next_seq) values(true,0) on conflict (one) do nothing;
      -- The snapshot for this statement is taken after the lock. That is the serialization point: two sequencers
      -- can never both read the same committed prefix, and the counter moves by exactly the rows assigned here.
      with rows as (
        select e.event_id
        from public.event_outbox e
        where e.seq is null
        order by e.at, e.event_id
        limit batch_limit
        for update
      ), numbered as (
        select r.event_id, c.next_seq + row_number() over (order by e.at, e.event_id) assigned_seq
        from rows r join public.event_outbox e on e.event_id = r.event_id cross join public.outbox_counter c
        where c.one
      ), changed as (
        update public.event_outbox e set seq = n.assigned_seq
        from numbered n where e.event_id = n.event_id
        returning n.assigned_seq
      )
      select count(*)::integer, min(changed.assigned_seq), max(changed.assigned_seq) into n, lo, hi from changed;
      if n > 0 then update public.outbox_counter set next_seq = next_seq + n where one; end if;
      assigned := n; first_seq := lo; last_seq := hi;
      return next;
    end $$;
    revoke all on function public.noov_outbox_assign_seq(integer) from public;

    create or replace function noov_outbox_advance_cursor(
      p_sink text, p_epoch text, p_expected_seq bigint, p_lease_token uuid, p_new_seq bigint,
      p_new_lease_token uuid, p_lease_seconds integer, p_retry_count integer, p_dead_letters bigint
    ) returns boolean language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare cur public.outbox_cursor%rowtype; width bigint; present bigint;
    begin
      if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 3600 then raise exception 'cursor lease seconds out of range'; end if;
      if p_new_seq < p_expected_seq then raise exception 'backwards cursor advance refused'; end if;
      select * into cur from public.outbox_cursor where sink = p_sink and epoch = p_epoch for update;
      if not found then
        if p_expected_seq <> 0 then return false; end if;
        -- A new cursor may start at zero or through a complete prefix only, like an existing one.
        if p_new_seq > 0 and (select count(*) from public.event_outbox where seq > 0 and seq <= p_new_seq) < p_new_seq then
          raise exception 'non-contiguous cursor advance refused';
        end if;
        -- A concurrent first claim loses the lease (false), not with a unique-key error.
        insert into public.outbox_cursor(sink,epoch,seq,lease_token,lease_expires_at,retry_count,next_retry_at,dead_letters)
          values(p_sink,p_epoch,p_new_seq,coalesce(p_new_lease_token,p_lease_token),clock_timestamp() + make_interval(secs => p_lease_seconds),coalesce(p_retry_count,0),null,coalesce(p_dead_letters,0))
          on conflict (sink, epoch) do nothing;
        return found;
      end if;
      if cur.seq is distinct from p_expected_seq then return false; end if;
      if cur.lease_expires_at > clock_timestamp() and cur.lease_token is distinct from p_lease_token then return false; end if;
      if p_new_seq > p_expected_seq then
        width := p_new_seq - p_expected_seq;
        select count(*) into present from public.event_outbox where seq > p_expected_seq and seq <= p_new_seq;
        if present < width then raise exception 'non-contiguous cursor advance refused'; end if;
      end if;
      update public.outbox_cursor
        set seq = p_new_seq,
            lease_token = coalesce(p_new_lease_token, p_lease_token),
            lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
            updated_at = clock_timestamp(),
            retry_count = coalesce(p_retry_count, cur.retry_count),
            dead_letters = coalesce(p_dead_letters, cur.dead_letters),
            next_retry_at = case when p_new_seq > p_expected_seq or p_retry_count = 0 then null else cur.next_retry_at end,
            pending_last_seq = case when p_new_seq > p_expected_seq then null else cur.pending_last_seq end
        where sink = p_sink and epoch = p_epoch;
      return true;
    end $$;
    revoke all on function public.noov_outbox_advance_cursor(text,text,bigint,uuid,bigint,uuid,integer,integer,bigint) from public;

    -- p_retry_delay_ms: the retry gate opens that long after the DATABASE clock, so a skewed pod cannot park a cursor for hours;
    -- null keeps the gate the cursor already has. The timestamptz overload below is a one-release compatibility shim for
    -- pods still running the previous build during the rollout window; drop it after one release.
    create or replace function noov_outbox_pin_batch(
      p_sink text, p_epoch text, p_expected_seq bigint, p_lease_token uuid,
      p_lease_seconds integer, p_retry_count integer, p_retry_delay_ms integer, p_pending_last_seq bigint
    ) returns boolean language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare cur public.outbox_cursor%rowtype;
    begin
      if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 3600 then raise exception 'cursor lease seconds out of range'; end if;
      if p_retry_count is not null and p_retry_count < 0 then raise exception 'outbox retry count cannot be negative'; end if;
      if p_pending_last_seq is null or p_pending_last_seq <= p_expected_seq then raise exception 'invalid pending outbox batch range'; end if;
      select * into cur from public.outbox_cursor where sink = p_sink and epoch = p_epoch for update;
      if not found then return false; end if;
      if cur.seq is distinct from p_expected_seq then return false; end if;
      if cur.lease_expires_at > clock_timestamp() and cur.lease_token is distinct from p_lease_token then return false; end if;
      update public.outbox_cursor
        set lease_token = p_lease_token,
            lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
            updated_at = clock_timestamp(),
            retry_count = coalesce(p_retry_count, cur.retry_count),
            next_retry_at = case when p_retry_delay_ms is null then cur.next_retry_at
              else clock_timestamp() + make_interval(secs => p_retry_delay_ms / 1000.0) end,
            pending_last_seq = p_pending_last_seq
        where sink = p_sink and epoch = p_epoch;
      return true;
    end $$;
    revoke all on function public.noov_outbox_pin_batch(text,text,bigint,uuid,integer,integer,integer,bigint) from public;

    -- Rollout compatibility only (drop after one release): the previous build passes an absolute deadline. Convert it to
    -- a delay against this database's clock and delegate, so the new function remains the only writer of next_retry_at.
    create or replace function noov_outbox_pin_batch(
      p_sink text, p_epoch text, p_expected_seq bigint, p_lease_token uuid,
      -- Untyped callers must cast the deadline argument to timestamptz: with both overloads live, an untyped null is ambiguous.
      p_lease_seconds integer, p_retry_count integer, p_next_retry_at timestamptz, p_pending_last_seq bigint
    ) returns boolean language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    begin
      return public.noov_outbox_pin_batch(p_sink, p_epoch, p_expected_seq, p_lease_token, p_lease_seconds, p_retry_count,
        case when p_next_retry_at is null then null
          else ceil(extract(epoch from (p_next_retry_at - clock_timestamp())) * 1000)::integer end,
        p_pending_last_seq);
    end $$;
    revoke all on function public.noov_outbox_pin_batch(text,text,bigint,uuid,integer,integer,timestamptz,bigint) from public;

    create or replace function noov_outbox_record_hold(p_sink text, p_epoch text, p_first_seq bigint, p_last_seq bigint, p_reason text)
      returns void language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    begin
      if p_first_seq is null or p_last_seq is null or p_last_seq < p_first_seq then raise exception 'invalid outbox hold range'; end if;
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('noov_outbox_hold'));
      if exists(select 1 from public.outbox_sink_hold h
        where h.sink=p_sink and h.epoch=p_epoch and h.reconciled_at is null and h.first_seq <= p_last_seq and p_first_seq <= h.last_seq)
        then raise exception 'overlapping outbox hold refused'; end if;
      insert into public.outbox_sink_hold(sink,epoch,first_seq,last_seq,reason) values(p_sink,p_epoch,p_first_seq,p_last_seq,coalesce(p_reason,'sink rejection'));
    end $$;
    revoke all on function public.noov_outbox_record_hold(text,text,bigint,bigint,text) from public;

    create or replace function noov_outbox_reconcile_hold(p_sink text, p_epoch text, p_first_seq bigint, p_last_seq bigint)
      returns integer language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare n integer;
    begin
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('noov_outbox_hold'));
      update public.outbox_sink_hold
        set reconciled_at = clock_timestamp()
        where sink=p_sink and epoch=p_epoch and reconciled_at is null and first_seq <= p_last_seq and p_first_seq <= last_seq;
      get diagnostics n = row_count;
      return n;
    end $$;
    revoke all on function public.noov_outbox_reconcile_hold(text,text,bigint,bigint) from public;

    create or replace function noov_outbox_reserve_storage(p_bytes bigint)
      returns bigint language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare total bigint;
    begin
      if p_bytes is null or p_bytes < 0 then raise exception 'storage reserve bytes must be non-negative'; end if;
      insert into public.outbox_storage_reserve(one,reserved_bytes) values(true,0) on conflict (one) do nothing;
      update public.outbox_storage_reserve set reserved_bytes = reserved_bytes + p_bytes where one returning reserved_bytes into total;
      return total;
    end $$;
    revoke all on function public.noov_outbox_reserve_storage(bigint) from public;

    create or replace function noov_outbox_release_storage(p_bytes bigint)
      returns bigint language plpgsql security definer
      set search_path = pg_catalog, public, pg_temp as $$
    declare total bigint;
    begin
      if p_bytes is null or p_bytes < 0 then raise exception 'storage release bytes must be non-negative'; end if;
      update public.outbox_storage_reserve set reserved_bytes = reserved_bytes - p_bytes where one returning reserved_bytes into total;
      if total is null then raise exception 'outbox storage reserve is not initialized'; end if;
      if total < 0 then
        update public.outbox_storage_reserve set reserved_bytes = reserved_bytes + p_bytes where one;
        raise exception 'outbox storage reserve cannot become negative';
      end if;
      return total;
    end $$;
    revoke all on function public.noov_outbox_release_storage(bigint) from public;

    create table if not exists signing_key (kid text primary key, public_jwk jsonb not null, private_jwk text not null,
      not_before timestamptz not null, created_at timestamptz not null default now());
    create table if not exists signing_key_rsa (kid text primary key, public_jwk jsonb not null, private_jwk text not null,
      not_before timestamptz not null, created_at timestamptz not null default now());
    -- Review B1/M1, N1: signing keys are written only by the role that owns the table (the migration role: bootstrap,
    -- \`cli key rotate\`). A DB trigger, not just a grant, so an older image's grantRuntime (which re-grants DML on every
    -- table it does not know) cannot reopen it on rollback. Also: one kid namespace, and the published JWK's kid = row kid.
    -- r2 F1: owner comes from the trigger's own relation OID in pg_catalog (no name lookup a session temp object can
    -- shadow), the search path is pinned, and only an explicit true passes (NULL refuses). N1: an RSA kid already used
    -- by an ES256 key is refused. The check runs on RSA writes only, so ES256 rotation never reads the RSA table: after
    -- a pre-A rollback (which re-grants DML on signing_key_rsa) a runtime lock on that table cannot stall ES256 keys (r6).
    -- ponytail: not race-proof against two concurrent owner writes of the same kid, and an ES256 insert is not checked
    -- against RSA kids; writers are the operator CLI and migrate only, kids are random UUIDs. Add a shared reservation if
    -- a writer that chooses or imports kids appears.
    create or replace function noov_key_identity() returns trigger language plpgsql
      set search_path = pg_catalog, pg_temp as $$
    begin
      if pg_catalog.pg_has_role(current_user, (select c.relowner from pg_catalog.pg_class c where c.oid = TG_RELID), 'MEMBER') is not true
        then raise exception 'only the migration role may write %', TG_TABLE_NAME; end if;
      if TG_OP in ('DELETE', 'TRUNCATE') then return OLD; end if;
      if NEW.public_jwk->>'kid' is distinct from NEW.kid then raise exception 'public_jwk kid must equal row kid'; end if;
      if TG_TABLE_NAME = 'signing_key_rsa' and exists (select 1 from public.signing_key where kid = NEW.kid)
        then raise exception 'kid % already used', NEW.kid; end if;
      return NEW;
    end $$;
    drop trigger if exists noov_key_identity on signing_key;
    create trigger noov_key_identity before insert or update or delete on signing_key for each row execute function noov_key_identity();
    drop trigger if exists noov_key_identity on signing_key_rsa;
    create trigger noov_key_identity before insert or update or delete on signing_key_rsa for each row execute function noov_key_identity();
    drop trigger if exists noov_key_truncate on signing_key;
    create trigger noov_key_truncate before truncate on signing_key for each statement execute function noov_key_identity();
    drop trigger if exists noov_key_truncate on signing_key_rsa;
    create trigger noov_key_truncate before truncate on signing_key_rsa for each statement execute function noov_key_identity();
    -- Review B1: no runtime-executable key writer. Drop the one an earlier build of this release line created.
    drop function if exists public.noov_write_signing_key(text,text,jsonb,text,integer);`)
    await migrateKeyRotationRequests(client)
    await migrateElevationRequests(client)
    await asActor({ actor: "system:migration", op: "db.migrate" }, () => migrateEngine(client))
    await migrateIdentity(client)
    await client.query(AUDIT_TRIGGERS)
    await migrateAudit(client, backfillAudit)
    // An old admin approval was for one session only. It cannot authorize a lasting connection.
    await client.query(`with ended as (delete from mcp_connection m using "oauthClient" cl where m.client_id=cl."clientId"
      and cl.metadata->>'noovMcpClient'='admin' and m.session_id is not null returning m.code_identifier)
      delete from "oauthRefreshToken" where "authorizationCodeId" in (select code_identifier from ended)`)
    // Revoke on the membership write itself, including the CLI, even if the role is immediately restored.
    await client.query(`create or replace function noov_staff_agents() returns trigger language plpgsql
      set search_path = pg_catalog, public, pg_temp as $$
      declare retained text[] := '{}';
      begin
        if not exists(select 1 from noov_platform where org_id=old."organizationId") then return null; end if;
        if tg_op='UPDATE' and old."organizationId"=new."organizationId" and old."userId"=new."userId" then retained := string_to_array(new.role,','); end if;
        with lost as (select permission from unnest(string_to_array(old.role,',')) r,
          lateral jsonb_array_elements_text('${JSON.stringify(PLATFORM_ROLES)}'::jsonb->r) permission where not (r=any(retained))),
        ended as (delete from mcp_connection m using "oauthClient" cl where m.user_id=old."userId" and m.client_id=cl."clientId"
          and cl.metadata->>'noovMcpClient'='admin' and m.permissions && array(select permission from lost) returning m.code_identifier)
        delete from "oauthRefreshToken" where "authorizationCodeId" in (select code_identifier from ended);
        return null;
      end $$;
      drop trigger if exists noov_staff_agents on member;
      create trigger noov_staff_agents after delete or update of role,"userId","organizationId" on member for each row execute function noov_staff_agents()`)

  // System-owned capabilities are code-defined, never an application-supplied manifest.
    const systemOrigin = new URL(process.env.ISSUER ?? `${process.env.BETTER_AUTH_URL}/api/auth`).origin
    await client.query(`insert into acl_app(app,audience) values('auth',$1) on conflict(app) do nothing`, [systemOrigin])
    // Decision 1(a): the elevation capabilities are auth-app catalog rows like every other auth:* string (platform org
    // only; no tenant role ever receives them). The owner union carries them and the deployment's ceiling gates them.
    for (const p of PLATFORM_ROLES.platform_owner!) await client.query(`insert into acl_permission(app,resource,action) values('auth',$1,$2) on conflict do nothing`, [p.slice(0,p.lastIndexOf(":")),p.slice(p.lastIndexOf(":")+1)])
    // SSO §5: connection capabilities are grantable to organization roles through the role editor, inside the org
    // ceiling, and held by no role by default (owner decision 2's fail-closed shape). They live under their own 'sso'
    // app because orgAccess resolves effective permissions by app prefix — under 'auth' they would never reach an
    // org role (found by the f-sso proof lane).
    await client.query(`insert into acl_app(app,audience) values('sso',$1) on conflict(app) do nothing`, [`${new URL(process.env.ISSUER ?? `${process.env.BETTER_AUTH_URL}/api/auth`).origin}/sso`])
    for (const p of ["sso:connection:read", "sso:connection:manage"]) await client.query(`insert into acl_permission(app,resource,action) values('sso',$1,$2) on conflict do nothing`, [p.slice(0,p.lastIndexOf(":")),p.slice(p.lastIndexOf(":")+1)])
    // §3.4 org tree columns (Better Auth additionalFields, input: false): DB defaults + backfill for pre-existing rows.
    await client.query(`alter table organization alter column kind set default 'partner', alter column status set default 'active'`)
    await client.query(`update organization set kind = 'partner' where kind is null`)
    await client.query(`update organization set status = 'active' where status is null`)
    await client.query(`update organization set kind = 'platform' where id = (select org_id from noov_platform) and kind is distinct from 'platform'`)
    await client.query(`update "organizationRole" set "appliesToDescendants" = false where "appliesToDescendants" is null`)
    await grantRuntime(client)
    await client.query("commit")
  } catch (e) {
    await client.query("rollback").catch(() => {})
    throw e
  } finally { client.release() }
}

// CONSOLE §4.2: the change and its audit row commit together, by construction. The actor/op come from the
// transaction-local settings db.ts writes on the same connection. Privileged tables refuse unattributed writes.
const AUDITED: Record<string, "privileged" | "open"> = {
  user: "open", session: "open", account: "open", organization: "privileged", member: "privileged", invitation: "privileged",
  organizationRole: "privileged", oauthClient: "privileged", oauthClientResource: "privileged", oauthResource: "privileged",
  oauthConsent: "open", oauthRefreshToken: "open", signing_key: "privileged", signing_key_rsa: "privileged", key_rotation_request: "privileged", elevation_request: "privileged", noov_platform: "privileged",
  acl_template: "privileged", acl_attachment: "privileged", org_template: "privileged", mcp_limit: "privileged", auth_settings: "privileged",
  acl_app: "privileged", acl_permission: "privileged", acl_tombstone: "privileged", acl_org_ceiling: "privileged", acl_registry: "privileged",
  ssoProvider: "privileged",
  passkey: "open", mcp_connection: "open",
}
const AUDIT_TRIGGERS = `
  -- ALTER TABLE refuses while a deferred noov_outbox_flush event is pending on the table: flush what an earlier step of this
  -- migration transaction queued, before the DDL below touches audit_event.
  ${FLUSH_OUTBOX_NOW}
  create table if not exists audit_event (id bigserial primary key, at timestamptz not null default clock_timestamp(),
    tbl text not null, op text not null, actor text, operation text, row_id text);
  -- OIDC-PARITY C10: rows of one transaction share xact. Added without a default first, so pre-existing rows stay null
  -- (an ADD COLUMN default would stamp every old row with this migration's transaction id).
  alter table audit_event add column if not exists xact xid8;
  alter table audit_event alter column xact set default pg_current_xact_id();
  -- AUTH-14 A1c (APPROVALS §8.5): ONE audit-class event_outbox row per audited write. Row triggers (noov_audit) and writeAudit
  -- STAGE entries in the transaction-local setting noov.outbox_stage; the deferred constraint trigger noov_outbox_flush writes
  -- them once, at commit. A semantic event staged by writeAudit in the same transaction claims the raw rows staged before it,
  -- back to the previous semantic event: it is the audit-class row, with the first of their audit_event ids, and those rows are
  -- dropped. Raw rows staged after the last semantic event stand, so a request that writes more after its event gives both.
  -- Without one (Better Auth's own transactions,
  -- operator SQL) each audited row change keeps its own row, derived by noov_audit into the same semantic type where the
  -- caller's writeAudit runs outside the writing transaction (member, organizationRole, invitation, session). Never zero.
  -- Contract-class rows stay a separate class (CONTRACT §9: other recipients, per-subject versions): one per (type, subject)
  -- per transaction, carrying that transaction's final state.
  create or replace function noov_stage(entry jsonb) returns void language plpgsql
    set search_path = pg_catalog, public, pg_temp as $$
  begin
    -- ponytail: the stage is one JSON array rewritten per entry (quadratic in the row changes of one transaction); fine at the
    -- tens of rows a console write touches, move to a temp table if a bulk writer appears.
    perform set_config('noov.outbox_stage',
      (coalesce(nullif(current_setting('noov.outbox_stage', true), ''), '[]')::jsonb || jsonb_build_array(entry))::text, true);
  end $$;
  create or replace function noov_outbox_flush() returns trigger language plpgsql
    set search_path = pg_catalog, public, pg_temp as $$
  declare st jsonb; entry jsonb; first_audit bigint; ver bigint;
  begin
    -- Fires once per audit_event / acl_audit row inserted: the first call at commit flushes, the rest find an empty stage.
    st := coalesce(nullif(current_setting('noov.outbox_stage', true), ''), '[]')::jsonb;
    if jsonb_array_length(st) = 0 then return null; end if;
    perform set_config('noov.outbox_stage', '', true);
    -- CONTRACT §9 versions are per subject, not positions in the global commit sequence. The subject-scoped transaction lock
    -- orders competing writers (taken in subject order, so two writers cannot deadlock on it); after it is acquired every
    -- earlier writer has committed or rolled back.
    for entry in select l.v from (
        select distinct on (t.v->>'t', t.v->>'s') t.v from jsonb_array_elements(st) with ordinality as t(v, n)
        where t.v->>'k' = 'contract' order by t.v->>'t', t.v->>'s', t.n desc) l order by l.v->>'s', l.v->>'t' loop
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(entry->>'s', 0));
      select coalesce(max(pending.subject_version), 0) + 1 into ver
        from public.event_outbox pending where pending.class = 'contract' and pending.subject = entry->>'s';
      insert into public.event_outbox(class,type,schema,subject,subject_version,org_path,data)
        values ('contract', entry->>'t', 1, entry->>'s', ver,
          array(select o.org from jsonb_array_elements_text(coalesce(nullif(entry->'p', 'null'::jsonb), '[]'::jsonb)) with ordinality as o(org, i) order by o.i), entry->'d');
    end loop;
    -- Each semantic entry claims the raw rows before it, back to the previous semantic entry: those are its write, and the first
    -- of them is its audit_event_id. One that staged no raw row of its own (a write named by several events in a row) takes the
    -- transaction's first audit id. A passkey's use counter moves before the action it confirms, and no semantic event describes
    -- a passkey row. Raw rows after the last semantic entry stand: they belong to no event.
    select min((x.v->>'a')::bigint) into first_audit from jsonb_array_elements(st) as x(v) where x.v->>'k' = 'audit' and x.v->>'tbl' is distinct from 'passkey';
    -- Otherwise a typed row noov_audit derived claims only the raw row it was derived
    -- from (same table and row id); raw rows of other rows and other audited tables in the same transaction still stand.
    -- Rows identical but for their audit_event_id are one event (a bulk statement or a catalog seed is one write per row
    -- identity, not per row). Known ceiling: acl_permission (rid falls back to app), acl_org_ceiling (org_id) and
    -- acl_tombstone (app) have no unique id column, so their distinct row writes merge per subject in a transaction;
    -- audit_event keeps every row change, so the durable trail never loses one.
    insert into public.event_outbox(class,type,schema,subject,subject_version,org_path,data)
      select 'audit', w.v->>'t', 1, w.v->>'s', 1,
        array(select o.org from jsonb_array_elements_text(coalesce(nullif(w.v->'p', 'null'::jsonb), '[]'::jsonb)) with ordinality as o(org, i) order by o.i),
        case when w.audit_id is not null then (w.v->'d') || jsonb_build_object('audit_event_id', w.audit_id) else w.v->'d' end
      from (
        select v,n,audit_id from (
          select v,n,coalesce(min((v->>'a')::bigint) filter (where v->>'k'='audit' and v->>'tbl' is distinct from 'passkey') over (partition by batch), first_audit) audit_id
          from (select v,n,count(*) filter (where v->>'k'='semantic') over (order by n rows between unbounded preceding and 1 preceding) batch
            from jsonb_array_elements(st) with ordinality as x(v,n)) staged
        ) linked where v->>'k'='semantic'
        union all
        select u.v, u.n, null::bigint from (
          with unclaimed as (
            select v,n from jsonb_array_elements(st) with ordinality as x(v,n)
            where v->>'k'='audit' and n > (select coalesce(max(i),0) from jsonb_array_elements(st) with ordinality as e(item,i) where item->>'k'='semantic')
          )
          select distinct on (s2.v->>'t', s2.v->>'s', s2.v->>'rid', (s2.v->'d') - 'audit_event_id') s2.v, s2.n
          from unclaimed s2
          where s2.v ? 'x' or not exists (
            select 1 from unclaimed typed where typed.v ? 'x' and typed.v->>'tbl' = s2.v->>'tbl' and typed.v->>'rid' = s2.v->>'rid')
          order by s2.v->>'t', s2.v->>'s', s2.v->>'rid', (s2.v->'d') - 'audit_event_id', s2.n) u
      ) w order by w.n;
    return null;
  end $$;
  create or replace function noov_audit() returns trigger language plpgsql as $$
  declare a text := coalesce(current_setting('noov.actor', true), '');
  declare j jsonb; rid text; audit_id bigint; subj text; opath text[]; orgref text;
  declare ctype text; csubject text; cdata jsonb; perms jsonb; otype text; odata jsonb; op text;
  begin
    -- SSO §5: the sign-in callbacks serialize on the connection row with an UPDATE that sets one column to the value
    -- it already holds. An update that leaves the row exactly as it was is a lock: no audit row, and not refused when
    -- unattributed (a sign-in callback carries no actor until it has a session). A real change is audited as before.
    if TG_TABLE_NAME = 'ssoProvider' and TG_OP = 'UPDATE' and to_jsonb(OLD) = to_jsonb(NEW) then return null; end if;
    if a = '' and TG_ARGV[0] = 'privileged' then raise exception 'unattributed write to %', TG_TABLE_NAME; end if;
    j := case when TG_OP = 'DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end;
    rid := coalesce(j->>'id', j->>'approval_id', j->>'subject', j->>'org_id', j->>'app', j->>'kid');
    insert into public.audit_event (tbl, op, actor, operation, row_id) values (TG_TABLE_NAME, TG_OP, nullif(a, ''),
      nullif(current_setting('noov.op', true), ''), rid) returning id into audit_id;
    -- Both evidence tables feed the same outbox. Raw mutation rows keep only identifiers and operation metadata;
    -- semantic acl_audit rows are written by writeAudit with their own per-type schema.
    orgref := case
      when TG_TABLE_NAME = 'organization' then rid
      else coalesce(nullif(j->>'org_id', ''), nullif(j->>'orgId', ''), nullif(j->>'organizationId', '')) end;
    subj := case
      when nullif(orgref, '') is not null then 'org:' || orgref
      when nullif(j->>'app', '') is not null then 'app:' || (j->>'app')
      when nullif(rid, '') is not null then TG_TABLE_NAME || ':' || rid
      else 'audit_event:' || audit_id::text end;
    opath := case
      when TG_TABLE_NAME = 'organization' and TG_OP = 'DELETE' and nullif(j->>'parentId', '') is not null
        then public.noov_org_path(j->>'parentId') || orgref -- the row is gone: keep its ancestors
      when nullif(orgref, '') is not null then public.noov_org_path(orgref) else '{}'::text[] end;

    -- Better Auth writes member, role, invitation and session rows in its own transaction, so the writeAudit its hooks make
    -- (on the pool, outbox=false) cannot claim them. Those rows get their semantic type here, from the row change itself;
    -- a writeAudit in the SAME transaction (the engine, the CLI) claims the write instead and replaces this row.
    otype := null; odata := null; op := coalesce(current_setting('noov.op', true), '');
    if TG_TABLE_NAME = 'member' then
      if TG_OP = 'INSERT' then otype := 'org.member.added';
      elsif TG_OP = 'DELETE' then otype := 'org.member.removed';
      elsif (to_jsonb(OLD)->>'role') is distinct from (j->>'role') then otype := 'org.member.role_changed'; end if;
      if otype is not null then
        odata := jsonb_build_object('org_id', orgref, 'user_id', j->>'userId', 'role', j->>'role');
        if otype = 'org.member.role_changed' then odata := odata || jsonb_build_object('previous_role', to_jsonb(OLD)->>'role');
        elsif otype = 'org.member.added' and op ~ '/organization/accept-invitation$' then odata := odata || jsonb_build_object('via', 'invitation');
        elsif otype = 'org.member.removed' and op ~ '/organization/leave$' then odata := odata || jsonb_build_object('via', 'leave'); end if;
      end if;
    elsif TG_TABLE_NAME = 'organizationRole' and TG_OP in ('INSERT', 'UPDATE') then
      otype := case TG_OP when 'INSERT' then 'org.role.created' else 'org.role.updated' end;
      odata := jsonb_build_object('org_id', orgref, 'role', j->>'role', 'permission', coalesce(nullif(j->>'permission', '')::jsonb, '{}'::jsonb));
    elsif TG_TABLE_NAME = 'invitation' then
      if TG_OP = 'INSERT' then otype := 'org.invitation.created';
      elsif TG_OP = 'UPDATE' and (to_jsonb(OLD)->>'status') is distinct from 'canceled' and j->>'status' = 'canceled' then otype := 'org.invitation.cancelled'; end if;
      if otype is not null then odata := jsonb_build_object('org_id', orgref, 'role', j->>'role'); end if;
    elsif TG_TABLE_NAME = 'session' and TG_OP = 'DELETE' then
      otype := 'session.ended';
      odata := jsonb_build_object('session_id', rid, 'user_id', j->>'userId');
    end if;
    perform public.noov_stage(jsonb_build_object('k', 'audit', 'tbl', TG_TABLE_NAME, 'rid', rid, 'a', audit_id, 't', coalesce(otype, 'audit.' || TG_TABLE_NAME || '.' || lower(TG_OP)),
      's', subj, 'p', to_jsonb(opath),
      'd', coalesce(odata || jsonb_build_object('audit_event_id', audit_id),
        jsonb_build_object('table', TG_TABLE_NAME, 'operation', lower(TG_OP), 'row_id', rid, 'audit_event_id', audit_id))) ||
      case when otype is null then '{}'::jsonb else '{"x": true}'::jsonb end);

    -- CONTRACT §9 contract-class events are hints produced by the same row transaction. Delivery and recipient
    -- filtering are sink concerns; the row carries only ids and authorization-shaped data, never row content.
    ctype := null; csubject := null; cdata := null;
    if TG_TABLE_NAME = 'member' then
      ctype := case TG_OP when 'INSERT' then 'membership.added' when 'DELETE' then 'membership.removed'
        else case when (to_jsonb(OLD)->>'role') is distinct from (to_jsonb(NEW)->>'role') then 'membership.changed' end end;
      csubject := 'membership:' || orgref || '/' || (j->>'userId');
      cdata := jsonb_build_object('org_id', orgref, 'user_id', j->>'userId', 'role', j->>'role');
    elsif TG_TABLE_NAME = 'organizationRole' then
      ctype := 'role.updated';
      csubject := 'role:' || orgref || '/' || coalesce(nullif(j->>'role', ''), rid, 'unknown');
      cdata := jsonb_build_object('org_id', orgref, 'role', j->>'role', 'permission', coalesce(nullif(j->>'permission', '')::jsonb, '{}'::jsonb));
    elsif TG_TABLE_NAME = 'acl_org_ceiling' then
      ctype := 'org.ceiling.updated';
      csubject := 'org:' || orgref;
      select jsonb_object_agg(resource, actions) into perms from (
        select resource, array_agg(action order by action) actions from public.acl_org_ceiling
        where org_id = orgref group by resource
      ) ceiling_rows;
      cdata := jsonb_build_object('org_id', orgref, 'permissions', coalesce(perms, '{}'::jsonb));
    elsif TG_TABLE_NAME = 'organization' and TG_OP = 'UPDATE' then
      if (to_jsonb(OLD)->>'parentId') is distinct from (to_jsonb(NEW)->>'parentId') then
        ctype := 'org.reparented';
        cdata := jsonb_build_object('org_id', orgref, 'affects_descendants', true);
      elsif (to_jsonb(OLD)->>'status') is distinct from (to_jsonb(NEW)->>'status') then
        ctype := 'org.status_changed';
        cdata := jsonb_build_object('org_id', orgref, 'status', j->>'status', 'previous_status', to_jsonb(OLD)->>'status', 'affects_descendants', true);
      end if;
      csubject := 'org:' || orgref;
    elsif TG_TABLE_NAME = 'session' and TG_OP = 'DELETE' then
      ctype := 'session.ended';
      csubject := 'session:' || rid;
      cdata := jsonb_build_object('session_id', rid, 'user_id', j->>'userId');
    elsif TG_TABLE_NAME = 'user' and (TG_OP = 'DELETE' or (TG_OP = 'UPDATE' and not coalesce((to_jsonb(OLD)->>'banned')::boolean, false) and coalesce((to_jsonb(NEW)->>'banned')::boolean, false))) then
      ctype := 'user.deactivated';
      csubject := 'user:' || rid;
      cdata := jsonb_build_object('user_id', rid);
    end if;

    if ctype is not null then
      perform public.noov_stage(jsonb_build_object('k', 'contract', 't', ctype, 's', csubject, 'p', to_jsonb(opath), 'd', cdata));
    end if;
    return null;
  end $$;
  drop trigger if exists noov_outbox_flush on audit_event;
  create constraint trigger noov_outbox_flush after insert on audit_event deferrable initially deferred for each row execute function noov_outbox_flush();
  drop trigger if exists noov_outbox_flush on acl_audit;
  create constraint trigger noov_outbox_flush after insert on acl_audit deferrable initially deferred for each row execute function noov_outbox_flush();
  -- m4: user.role / banned are the root privileges; their changes must be attributed.
  create or replace function noov_user_priv() returns trigger language plpgsql as $$
  begin
    if coalesce(current_setting('noov.actor', true), '') = '' and (NEW.role is distinct from OLD.role or NEW.banned is distinct from OLD.banned)
      -- N3: the one anonymous transition allowed is Better Auth clearing an already-expired ban at sign-in.
      and not (OLD.banned and not coalesce(NEW.banned, false) and OLD."banExpires" < now() and NEW."banExpires" is null and NEW.role is not distinct from OLD.role) then
      raise exception 'unattributed privilege change on user'; end if;
    return NEW;
  end $$;
  drop trigger if exists noov_user_priv on "user";
  create trigger noov_user_priv before update on "user" for each row execute function noov_user_priv();
  -- CONSOLE §4.3: append-only, enforced in the DB, not by the app.
  create or replace function noov_audit_immutable() returns trigger language plpgsql as $$
  begin raise exception 'audit_event is append-only'; end $$;
  drop trigger if exists noov_audit_immutable on audit_event;
  create trigger noov_audit_immutable before update or delete or truncate on audit_event for each statement execute function noov_audit_immutable();
  drop trigger if exists noov_audit_immutable on acl_audit; -- m4: the console's audit view is append-only too
  create trigger noov_audit_immutable before update or delete or truncate on acl_audit for each statement execute function noov_audit_immutable();
  ${Object.entries(AUDITED).map(([t, k]) => `drop trigger if exists noov_audit on "${t}";
  create trigger noov_audit after insert or update or delete on "${t}" for each row execute function noov_audit('${k}');`).join("\n")}`

/** M6: the runtime role (APP_DB_ROLE) gets DML only. Schema, triggers and functions stay owned by the migration role
 *  that runs migrate(); audit_event is INSERT/SELECT only. Signing keys are read-only to the runtime (review B1: JWKS
 *  publishes every stored row, so an INSERT grant would let runtime SQL authority add a trusted key); only the
 *  migration role writes them (bootstrap in migrate, `cli key rotate`). No-op when the runtime role IS the migration role (dev). */
export async function grantRuntime(c: Reader = pool) {
  const role = process.env.APP_DB_ROLE
  if (!role) return
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error("APP_DB_ROLE: bad role name")
  await c.query(`
    grant usage on schema public to ${role};
    grant select, insert, update, delete on all tables in schema public to ${role};
    grant usage, select on all sequences in schema public to ${role};
    revoke update, delete, truncate on audit_event, acl_audit, acl_audit_pii, acl_change from ${role};
    revoke insert, delete, truncate on acl_revision from ${role};
    revoke update, delete, truncate on key_rotation_request from ${role};
    revoke delete, truncate on elevation_request from ${role};
    revoke insert, update, delete, truncate on noov_platform, instance_admin_domain, signing_key, signing_key_rsa, noov_schema_version from ${role};
    revoke update, delete, truncate on event_outbox from ${role};
    revoke all on outbox_counter, outbox_cursor, outbox_sink_hold, outbox_storage_reserve from ${role};
    grant select on outbox_counter, outbox_cursor, outbox_sink_hold, outbox_storage_reserve to ${role};
    grant execute on function noov_outbox_assign_seq(integer) to ${role};
    grant execute on function noov_outbox_advance_cursor(text,text,bigint,uuid,bigint,uuid,integer,integer,bigint) to ${role};
    grant execute on function noov_outbox_pin_batch(text,text,bigint,uuid,integer,integer,integer,bigint) to ${role};
    grant execute on function noov_outbox_pin_batch(text,text,bigint,uuid,integer,integer,timestamptz,bigint) to ${role};
    grant execute on function noov_outbox_record_hold(text,text,bigint,bigint,text) to ${role};
    grant execute on function noov_outbox_reconcile_hold(text,text,bigint,bigint) to ${role};
    grant execute on function noov_outbox_reserve_storage(bigint) to ${role};
    grant execute on function noov_outbox_release_storage(bigint) to ${role};`)
}

/** Rebuild the in-memory catalog from the DB (boot + before every role write, so all pods agree). */
export async function loadCatalog(c: Reader = pool) {
  const { rows } = await c.query<{ resource: string; action: string }>(`select resource, action from acl_permission`)
  const cat: Perms = {}
  for (const { resource, action } of rows) (cat[resource] ??= []).push(action)
  for (const o of [statements, appGrants, roles.admin.statements as unknown as Perms]) {
    for (const k of Object.keys(o)) if (!builtin.has(k)) delete o[k]
    Object.assign(o, cat)
  }
  return cat
}

/** §8.1 manifest protocol. The app row serializes conditional updates, catalog and tombstones atomically. */
export { ManifestError } from "./manifest-error.ts"
export type Manifest = { manifest_version: number; display_name: string; permissions: Record<string, { actions: string[]; description?: string }> }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const etag = (m: Manifest) => `"${createHash("sha256").update(JSON.stringify(m)).digest("base64url")}"`
const manifestPerms = (app: string, p: Manifest["permissions"]) => Object.entries(p).flatMap(([r, x]) => x.actions.map((a) => `${app}:${r}:${a}`)).sort()
const union = (...lists: string[][]) => [...new Set(lists.flat())].sort()
const bad = (): never => { throw new ManifestError(400, "invalid_request", "invalid manifest") }
/** Incoming-input boundary only (fetched documents, registrations, custom permissions): C0/DEL controls and lone surrogates
 * (jsonb refuses them). Stored manifests are never re-validated with this, so rows the older validator accepted stay readable. */
export const unsafeText = (v: unknown): boolean => typeof v === "string" ? [...v].some((ch) => { const n = ch.codePointAt(0)!; return n < 32 || n === 127 || (n >= 0xd800 && n <= 0xdfff) })
  : Array.isArray(v) ? v.some(unsafeText) : object(v) && Object.entries(v).some(([k, x]) => unsafeText(k) || unsafeText(x))
const checkConfirmations = (body: Record<string, unknown>) => {
  for (const k of ["confirm_removals", "confirm_restores"]) if (k in body && (!Array.isArray(body[k]) || !(body[k] as unknown[]).every((p) => typeof p === "string"))) bad()
}
/** Resource/action name rules shared by app manifests and admin custom permissions. */
function normalizePermissions(body: unknown, previous?: Manifest["permissions"]): Manifest["permissions"] {
  if (!object(body)) return bad()
  const permissions: Manifest["permissions"] = Object.create(null)
  for (const r of Object.keys(body).sort()) {
    const p = body[r]
    if (!/^[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*$/.test(r) || !object(p) || !Array.isArray(p.actions) || !p.actions.every((a) => typeof a === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(a)) || Object.keys(p).some((k) => k !== "actions" && k !== "description") || ("description" in p && typeof p.description !== "string")) return bad()
    const description = p.description ?? previous?.[r]?.description
    permissions[r] = { actions: [...new Set(p.actions as string[])].sort(), ...(description !== undefined && { description: String(description) }) }
  }
  return permissions
}
function normalizeManifest(body: unknown, previous?: Manifest | null): Manifest {
  if (!object(body) || !Number.isSafeInteger(body.manifest_version) || Number(body.manifest_version) < 0 || typeof body.display_name !== "string" || !body.display_name.length || !object(body.permissions)) return bad()
  if (Object.keys(body).some((k) => !["manifest_version", "display_name", "permissions", "confirm_removals", "confirm_restores"].includes(k))) return bad()
  checkConfirmations(body)
  return { manifest_version: Number(body.manifest_version), display_name: body.display_name, permissions: normalizePermissions(body.permissions, previous?.permissions) }
}
export const manifestEtag = (m: unknown) => etag(normalizeManifest(m))
/** True when a fetched candidate would normalize to exactly the manifest already applied. */
export function manifestEquivalent(currentBody: unknown, candidateBody: unknown) {
  if (!currentBody) return false
  const current = normalizeManifest(currentBody)
  return etag(current) === etag(normalizeManifest(candidateBody, current))
}
/** Validate a remotely fetched manifest without accepting operator-only confirmation fields from it. */
export function validateManifest(app: string, body: unknown) {
  if (!object(body) || "confirm_removals" in body || "confirm_restores" in body) return bad()
  // Same full-identifier limit storeManifest enforces at apply: never stage a candidate apply must refuse.
  if (manifestPerms(app, normalizeManifest(body).permissions).some((p) => p.length > 128)) bad()
}
export type RegistryDiff = { current_version: number | null; candidate_version: number; base_etag: string | null; display_name_changed: boolean; candidate_display_name: string
  added: string[]; changed: string[]; changed_descriptions: { permission: string; current: string; candidate: string }[]; removed: string[]; restores: string[] }
/** Permission-level diff shown before a staged registry candidate is applied. */
/** `custom` permissions survive apply (catalog = manifest ∪ custom), so they are never reported as removed. */
export function manifestDiff(app: string, currentBody: unknown, candidateBody: unknown, tombstones: string[] = [], custom: Manifest["permissions"] = {}): RegistryDiff {
  const current = currentBody ? normalizeManifest(currentBody) : null
  const candidate = normalizeManifest(candidateBody, current)
  const flat = (m: Manifest): Map<string, string> => new Map(Object.entries(m.permissions).flatMap(([resource, p]) =>
    p.actions.map((action) => [`${app}:${resource}:${action}`, p.description ?? ""] as const)))
  const before = current ? flat(current) : new Map<string, string>(), after = flat(candidate)
  const added = [...after.keys()].filter((p) => !before.has(p)).sort()
  const kept = new Set(manifestPerms(app, custom))
  const removed = [...before.keys()].filter((p) => !after.has(p) && !kept.has(p)).sort()
  const changed = [...after.keys()].filter((p) => before.has(p) && before.get(p) !== after.get(p)).sort()
  return { current_version: current?.manifest_version ?? null, candidate_version: candidate.manifest_version,
    base_etag: current ? etag(current) : null,
    display_name_changed: current?.display_name !== candidate.display_name, candidate_display_name: candidate.display_name,
    added, changed, changed_descriptions: changed.map((p) => ({ permission: p, current: before.get(p)!, candidate: after.get(p)! })),
    removed, restores: added.filter((p) => tombstones.includes(p)) }
}
export async function getManifest(app: string, clientId: string) {
  if (["auth","platform","system"].includes(app)) throw new ManifestError(403,"reserved_app")
  const row = (await pool.query<{ client_id: string; manifest: Manifest | null }>(`select client_id, manifest from acl_app where app = $1`, [app])).rows[0]
  if (!row || row.client_id !== clientId) throw new ManifestError(403, "forbidden")
  if (!row.manifest) throw new ManifestError(404, "not_found")
  const body = normalizeManifest(row.manifest)
  return { body, etag: etag(body) }
}
type AppManifestRow = { client_id: string; manifest: Manifest | null; custom_permissions: Manifest["permissions"] | null; registry_url: string | null }
type ManifestWrite = { body: Manifest; etag: string; changed: boolean }

/** Validate, version-check and write a manifest inside the caller's acl_revision + acl_app locks. */
async function storeManifest(c: Reader, app: string, row: AppManifestRow, body: unknown, confirmations: Confirmations, actor: string, what: AuditEvent, detail: Record<string, unknown>): Promise<ManifestWrite> {
  const previous = row.manifest ? normalizeManifest(row.manifest) : null
  const m = normalizeManifest(body, previous)
  // Admin-added custom permissions survive every app registration or refetch.
  const want = union(manifestPerms(app, m.permissions), manifestPerms(app, row.custom_permissions ?? {}))
  if (want.some((p) => p.length > 128)) throw new ManifestError(400, "invalid_request", "permission exceeds 128 bytes")
  if (previous && m.manifest_version < previous.manifest_version) throw new ManifestError(409, "stale_manifest")
  if (previous && etag(m) === etag(previous)) return { body: m, etag: etag(m), changed: false }
  if (previous && m.manifest_version === previous.manifest_version) throw new ManifestError(409, "manifest_conflict")
  await c.query(`update acl_app set manifest = $2, updated_at = now() where app = $1`, [app, JSON.stringify(m)])
  await writeCatalog(c, app, want, confirmations, actor, what, { ...detail, manifest: m })
  return { body: m, etag: etag(m), changed: true }
}

export async function registerApp(app: string, clientId: string, body: unknown, headers: Record<string, string | undefined>, expectedSource?: string, authorize?: (c: Reader) => Promise<boolean>) {
  if (["auth","platform","system"].includes(app)) throw new ManifestError(403,"reserved_app")
  if (unsafeText(body)) bad()
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    const row = (await c.query<AppManifestRow>(`select client_id, manifest, custom_permissions, registry_url from acl_app where app = $1 for update`, [app])).rows[0]
    if (!row || row.client_id !== clientId) throw new ManifestError(403, "forbidden")
    if (expectedSource !== undefined && row.registry_url !== expectedSource) throw new ManifestError(412, "registry_changed")
    if (authorize && !await authorize(c)) throw new ManifestError(403,"forbidden")
    const previous = row.manifest ? normalizeManifest(row.manifest) : null
    const match = headers["if-match"], none = headers["if-none-match"]
    if (!match && !none) throw new ManifestError(428, "precondition_required")
    if (match && none) throw new ManifestError(400, "invalid_request", "conflicting preconditions")
    // Compared without `W/`: a proxy that compresses the answer adds it, and the tag names the content, not the bytes sent.
    if (previous ? (none !== undefined || !match?.split(",").map((s) => s.trim()).some((s) => s === "*" || s.replace(/^W\//, "") === etag(previous))) : none !== "*") throw new ManifestError(412, "precondition_failed")
    const result = await storeManifest(c, app, row, body, body as Confirmations, `client:${clientId}`, "register", { app })
    await c.query("commit")
    if (result.changed) await loadCatalog(c)
    return { body: result.body, etag: result.etag }
  } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}

/** Apply the exact staged candidate the administrator reviewed. The base etag makes a direct manifest write meanwhile stale the review. */
export async function applyRegistryCandidate(app: string, clientId: string, candidateHash: string, reviewedBase: string | null, confirmations: Confirmations, expectedSource: string, authorize: (c: Reader) => Promise<boolean>, actor: string) {
  if (["auth","platform","system"].includes(app)) throw new ManifestError(403,"reserved_app")
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    const row = (await c.query<AppManifestRow>(`select client_id, manifest, custom_permissions, registry_url from acl_app where app = $1 for update`, [app])).rows[0]
    if (!row || row.client_id !== clientId) throw new ManifestError(403, "forbidden")
    if (row.registry_url !== expectedSource) throw new ManifestError(412, "registry_changed")
    if (authorize && !await authorize(c)) throw new ManifestError(403,"forbidden")
    const staged = (await c.query<{ candidate: unknown; hash: string | null; base_etag: string | null }>(`select candidate,hash,base_etag from acl_registry where app=$1 for update`, [app])).rows[0]
    if (!staged?.candidate) throw new ManifestError(404, "not_found", "no staged registry candidate")
    const previous = row.manifest ? normalizeManifest(row.manifest) : null
    const base = previous ? etag(previous) : null
    if (staged.hash !== candidateHash || (staged.base_etag ?? null) !== base || reviewedBase !== base) throw new ManifestError(409, "staged_candidate_stale")
    // The staged candidate is cleared with the apply, before the event that names it, so consumers get the one event and no
    // raw row after it. A refusal below rolls the whole transaction back, this with it.
    await c.query(`update acl_registry set candidate=null,base_etag=null,error=null,error_at=null,updated_at=now() where app=$1`, [app])
    const result = await storeManifest(c, app, row, staged.candidate, confirmations, actor, "registry.apply", { app, hash: candidateHash })
    if (!result.changed) await writeAudit(c, actor, "registry.apply", { app, hash: candidateHash, unchanged: true })
    await c.query("commit")
    if (result.changed) await loadCatalog(c)
    return { body: result.body, etag: result.etag }
  } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}

type Confirmations = { confirm_removals?: string[]; confirm_restores?: string[] }
/** The one acl_permission writer for an app: confirms removals still granted and tombstone restores, rewrites the
 *  app's rows, keeps tombstones and audits. Caller holds the acl_revision and acl_app row locks, then commits. */
async function writeCatalog(c: Reader, app: string, want: string[], confirmations: Confirmations, actor: string, what: AuditEvent, detail: Record<string, unknown>) {
  const old = (await c.query<{ p: string }>(`select resource || ':' || action p from acl_permission where app = $1`, [app])).rows.map((r) => r.p)
  const removed = old.filter((p) => !want.includes(p))
  const grants = (await c.query<{ permission: string }>(`select permission from "organizationRole"`)).rows.map((r) => JSON.parse(r.permission) as Perms)
  // Tenant owners/admins grant the catalog implicitly; removal also affects those existing role grants.
  const builtinGranted = !!(await c.query(`select 1 from member where role ~ '(^|,)(owner|admin)(,|$)' limit 1`)).rowCount
  const templates = (await c.query<{ permissions: string[] }>(`select permissions from acl_template`)).rows
  const affected = removed.filter((p) => builtinGranted || templates.some((t) => t.permissions.includes(p)) || grants.some((g) => g[p.slice(0, p.lastIndexOf(":"))]?.includes(p.slice(p.lastIndexOf(":") + 1))))
  if (affected.some((p) => !confirmations.confirm_removals?.includes(p))) throw new ManifestError(409, "removal_unconfirmed", "permissions still granted by roles", { permissions: affected })
  const tombstones = (await c.query<{ permission: string }>(`select permission from acl_tombstone where app = $1`, [app])).rows.map((r) => r.permission)
  const restored = want.filter((p) => tombstones.includes(p))
  if (restored.some((p) => !confirmations.confirm_restores?.includes(p))) throw new ManifestError(409, "restore_unconfirmed", "permissions were tombstoned", { permissions: restored })
  await c.query(`delete from acl_permission where app = $1`, [app])
  for (const p of want) await c.query(`insert into acl_permission values ($1,$2,$3)`, [app, p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1)])
  for (const p of removed) await c.query(`insert into acl_tombstone values ($1,$2) on conflict do nothing`, [app, p])
  for (const p of restored) await c.query(`delete from acl_tombstone where app = $1 and permission = $2`, [app, p])
  await writeAudit(c, actor, what, { ...detail, removed, restored })
}

/** Admin-owned custom permissions: the effective catalog is the app manifest ∪ these. `authorize` runs under the locks. */
export async function setCustomPermissions(app: string, userId: string, body: unknown, authorize: (c: Reader) => Promise<boolean>) {
  if (["auth","platform","system"].includes(app)) throw new ManifestError(403,"reserved_app")
  if (!object(body) || unsafeText(body) || Object.keys(body).some((k) => !["permissions", "confirm_removals", "confirm_restores"].includes(k))) return bad()
  checkConfirmations(body)
  const custom = Object.fromEntries(Object.entries(normalizePermissions(body.permissions)).filter(([, p]) => p.actions.length))
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    const row = (await c.query<{ manifest: Manifest | null; custom_permissions: Manifest["permissions"] | null }>(`select manifest, custom_permissions from acl_app where app = $1 and client_id is not null for update`, [app])).rows[0]
    if (!await authorize(c)) throw new ManifestError(403, "forbidden")
    if (!row) throw new ManifestError(404, "not_found")
    const manifest = row.manifest ? normalizeManifest(row.manifest).permissions : {}
    const want = union(manifestPerms(app, manifest), manifestPerms(app, custom))
    if (want.some((p) => p.length > 128)) throw new ManifestError(400, "invalid_request", "permission exceeds 128 bytes")
    const stored = Object.keys(custom).length ? custom : null
    if (JSON.stringify(stored) !== JSON.stringify(row.custom_permissions && normalizePermissions(row.custom_permissions))) {
      await c.query(`update acl_app set custom_permissions = $2, updated_at = now() where app = $1`, [app, stored && JSON.stringify(stored)])
      await writeCatalog(c, app, want, body as Confirmations, `user:${userId}`, "app.custom_permissions", { app, custom_permissions: stored })
    }
    await c.query("commit")
    await loadCatalog(c)
    return { app, permissions: want, manifest_permissions: manifestPerms(app, manifest), custom_permissions: manifestPerms(app, custom) }
  } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}

/** The write alone: the caller's transaction holds the ACL lock and has checked the capability. */
export async function replaceCeiling(c: Reader, orgId: string, permissions: Perms, actor: string, attribution?: { userId: string; email: string }) {
  await c.query(`delete from acl_org_ceiling where org_id = $1`, [orgId])
  for (const [r, acts] of Object.entries(permissions)) for (const a of acts) await c.query(`insert into acl_org_ceiling values ($1,$2,$3)`, [orgId, r, a])
  await writeAudit(c, actor, "ceiling", { orgId, permissions }, attribution)
}

/** Returns why it was refused, or a conflict when `was` (the list the page loaded) is no longer the stored list, or nothing.
 *  A person (`attribution`) can never take from the platform org what its admins act by: that would lock all of them out at
 *  once. The operator CLI can. The comparison is under the write lock, after the capability check, and writes nothing. */
export async function setCeiling(orgId: string, permissions: Perms, actor: string, attribution?: { userId: string; email: string }, was?: readonly string[]): Promise<{ refused?: string; conflict?: "ceiling_changed" } | undefined> {
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    if (attribution && !await platformCapability(attribution.userId,"auth:org.ceiling:manage",c)) { await c.query("rollback");return { refused: "Current ceiling capability required" } }
    if (was !== undefined) {
      const now = (await ceiling(orgId, c)).rows.map((r: { resource: string; action: string }) => `${r.resource}:${r.action}`)
      if (!sameSet(now, was)) { await c.query("rollback"); return { conflict: "ceiling_changed" as const } }
    }
    const before = attribution && orgId === await platformOrgId(c) ? await ceiling(orgId, c) : undefined
    await replaceCeiling(c, orgId, permissions, actor, attribution)
    const after = before && await ceiling(orgId, c)
    if (before && after && PLATFORM_ROLES.platform_owner!.some((p) => before.allowed(...split(p)) && !after.allowed(...split(p)))) {
      await c.query("rollback")
      return { refused: "This would remove access from the people who run Auth" }
    }
    await c.query("commit")
  } catch (e) {
    await c.query("rollback")
    throw e
  } finally {
    c.release()
  }
}

/** Two lists of names are the same set: order and repeats do not matter. */
export const sameSet = (a: readonly string[], b: readonly string[]) => {
  const x = new Set(a), y = new Set(b)
  return x.size === y.size && [...x].every((v) => y.has(v))
}

export async function ceiling(orgId: string, c: Reader = pool) {
  const { rows } = await c.query<{ resource: string; action: string }>(`select resource, action from acl_org_ceiling where org_id = $1`, [orgId])
  const allowed = (r: string, a: string) => rows.some((x) => (x.resource === "*" || x.resource === r) && (x.action === "*" || x.action === a))
  return { rows, allowed, allowsPermission: (p: string) => allowed(...split(p)), everything: rows.some((x) => x.resource === "*" && x.action === "*") }
}

const split = (p: string) => [p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1)] as const

/** A permission map is compared as sets of actions per resource, including when the previous set is no longer grantable. */
export function permissionMap(value: unknown): Perms | null {
  if (!object(value)) return null
  const entries: [string, string[]][] = []
  for (const resource of Object.keys(value).sort()) {
    const actions = value[resource]
    if (!Array.isArray(actions) || actions.some((x) => typeof x !== "string")) return null
    if (actions.length) entries.push([resource, [...new Set(actions)].sort()])
  }
  return Object.fromEntries(entries)
}

/** Unlike the usage summaries, delegation needs the entire map or a refusal, never a partial list. */
export function storedPermissions(raw: string): Perms | null {
  try { return permissionMap(JSON.parse(raw)) } catch { return null }
}

/** The provider and the engine accept the same grants. Only catalog permissions are subject to ceilings. */
export async function roleRefusal(orgId: string, perm: Perms, c: Reader) {
  const catalog = await loadCatalog(c)
  const path = (await chains([orgId], c)).get(orgId)?.path ?? [orgId]
  const ceilings = await Promise.all(path.map((id) => ceiling(id, c)))
  for (const [r, actions] of Object.entries(perm)) for (const a of actions) {
    const p = `${r}:${a}`
    if (builtin.has(r)) {
      if (!ORG_PERMISSIONS.has(p)) return "forbidden"
    } else {
      if (!Object.hasOwn(catalog, r) || !catalog[r]!.includes(a)) return "unregistered_permission"
      if (!tenantGrantable(p) || !ceilings.every((x) => x.allowed(r, a))) return "forbidden"
    }
  }
}

export async function roleGuard(ctx: any) {
  if (!["/organization/create-role", "/organization/update-role"].includes(ctx.path)) return
  // Exactly the field the provider saves: a decoy in the other place must not be what gets checked.
  const perm = permissionMap((ctx.path === "/organization/create-role" ? ctx.body?.permission : ctx.body?.data?.permission) ?? {})
  if (!perm) throw new APIError("BAD_REQUEST", { message: "Invalid permission map" })
  const session = await getSessionFromCtx(ctx)
  const orgId: string | undefined = ctx.body?.organizationId ?? session?.session.activeOrganizationId ?? undefined
  if (!orgId) return
  const refusal = await roleRefusal(orgId, perm, pool)
  if (refusal === "unregistered_permission") throw new APIError("BAD_REQUEST", { message: "unregistered permission" })
  if (refusal) throw new APIError("FORBIDDEN", { message: "outside org ceiling" })
  let role: unknown = ctx.body?.role ?? ctx.body?.roleName
  if (role === undefined && typeof ctx.body?.roleId === "string") {
    const { rows: [row] } = await pool.query<{ role: string }>(
      `select role from "organizationRole" where id=$1 and "organizationId"=$2`,
      [ctx.body.roleId, orgId],
    )
    role = row?.role
  }
  if (typeof role !== "string" || !role) return
  // Evidence only (outbox=false): this before-hook runs on `pool`, outside the transaction Better Auth writes the role in, and the
  // write may still fail. The organizationRole trigger stages the one org.role.created/updated outbox row when the row lands.
  await writeAudit(pool, session ? `user:${session.user.id}` : "unknown", ctx.path === "/organization/create-role" ? "role.create" : "role.update", {
    orgId, role, permission: perm,
  }, session ? { userId: session.user.id, email: session.user.email } : undefined, false)
}

/** Organization administration belongs only to active people in an eligible, non-platform organization. */
async function tenantRoles(userId: string, orgId: string, c: Reader) {
  if (orgId === await platformOrgId(c) || !(await chains([orgId], c)).get(orgId)?.eligible || !await activeUser(userId, c)) return []
  const [m] = (await c.query<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [orgId, userId])).rows
  return m ? roleTokens(m.role) : []
}
const administers = (names: string[]) => names.includes("owner") || names.includes("admin")
export async function tenantAdmin(userId: string, orgId: string, c: Reader) {
  return administers(await tenantRoles(userId, orgId, c))
}

type CustomRole = { role: string; permission: string; sub: boolean | null }
const customRoles = async (org: string, names: string[], c: Reader) =>
  (await c.query<CustomRole>(`select role, permission, "appliesToDescendants" sub from "organizationRole" where "organizationId" = $1 and role = any($2)`, [org, names])).rows

/** Unlike app grants these rights apply only at the membership itself, regardless of the role's scope. */
export async function orgMay(userId: string, orgId: string, permission: string, c: Reader) {
  if (!ORG_PERMISSIONS.has(permission)) return false
  const names = await tenantRoles(userId, orgId, c)
  if (!names.length) return false
  if (administers(names) || permission === "ac:read") return true
  const rows = await customRoles(orgId, names, c)
  if (new Set(rows.map((r) => r.role)).size !== rows.length) return false
  const [resource, action] = split(permission)
  return rows.some((r) => storedPermissions(r.permission)?.[resource]?.includes(action))
}

/** Compare raw grants (including ones outside today's ceiling) with what the editor can actually use here.
 *  Extra grants are the proposed replacement or a member's linked app roles. */
export async function mayGive(userId: string, orgId: string, names: string[], c: Reader, extra: string[] = []) {
  const mine = await tenantRoles(userId, orgId, c)
  if (!mine.length || (names.includes("owner") && !mine.includes("owner"))) return false
  if (administers(mine)) return true
  if (names.includes("admin")) return false
  const custom = [...new Set(names.filter((n) => n !== "member"))]
  const rows = await customRoles(orgId, custom, c)
  if (rows.length !== custom.length || new Set(rows.map((r) => r.role)).size !== custom.length) return false
  const needed = new Set(extra)
  for (const row of rows) {
    if (row.sub) return false
    const grants = storedPermissions(row.permission)
    if (!grants) return false
    for (const [r, acts] of Object.entries(grants)) for (const act of acts) {
      if (act.includes(":")) return false
      needed.add(`${r}:${act}`)
    }
  }
  let effective: Set<string> | undefined
  for (const p of needed) {
    if (ORG_PERMISSIONS.has(p)) {
      if (!await orgMay(userId, orgId, p, c)) return false
    } else {
      effective ??= new Set((await orgAccess(userId, null, c)).filter((o) => o.id === orgId).flatMap((o) => o.permissions))
      if (!effective.has(p)) return false
    }
  }
  return true
}

export async function mayChange(userId: string, orgId: string, memberId: string, c: Reader) {
  if (await tenantAdmin(userId, orgId, c)) return true
  const [member] = (await c.query(`select role,"userId" from member where id=$1 and "organizationId"=$2`, [memberId, orgId])).rows
  if (!member || member.userId === userId) return false
  const linked = await c.query<{ permissions: string[] }>(`select t.permissions from acl_attachment a
    join acl_template t on t.org_id=a.org_id and t.id=a.template_id where a.org_id=$1 and a.member_id=$2`, [orgId, memberId])
  return mayGive(userId, orgId, roleTokens(member.role), c, linked.rows.flatMap((t) => t.permissions))
}

/** Org kinds (§3.4); `platform` is set only by the bootstrap pin. */
export const ORG_KINDS = ["platform", "partner", "pool", "self_serve", "unit"]
export const ROLE_NAME = /^[a-z][a-z0-9_-]{0,63}$/
export type OrgEntry = { id: string; slug: string; name: string; kind: string; parent_id: string | null; path: string[]; scope: "org" | "subtree"; roles: string[]; permissions: string[] }

/** Root-first ancestor path per org in ONE query (depth cap 8). eligible = rooted within the cap, acyclic, and every org on
 *  the path `active` (§3.4); a broken, cyclic or too-deep chain is never eligible (fail closed). */
export async function chains(ids: string[], c: Reader = pool) {
  const { rows } = await c.query<{ leaf: string; path: string[]; status: string | null; deleted: boolean; active: boolean; rooted: boolean }>(
    `with recursive up as (
       select o.id leaf, o.id, o."parentId" parent, o.status, o.deleted_at, 0 d from organization o where o.id = any($1)
       union all select up.leaf, p.id, p."parentId", p.status, p.deleted_at, up.d + 1 from up join organization p on p.id = up.parent where up.d < 8)
     select leaf, array_agg(id order by d desc) path, (array_agg(status order by d))[1] status,
            coalesce((array_agg(deleted_at is not null order by d))[1], false) deleted,
            bool_and(status is not distinct from 'active' and deleted_at is null) active, bool_or(parent is null) rooted from up group by leaf`, [ids])
  return new Map(rows.map((r) => [r.leaf, { path: r.path, status: r.status ?? "active", deleted: r.deleted, eligible: r.active && r.rooted && new Set(r.path).size === r.path.length }]))
}

/** Effective ceiling of an org for one app: that app's catalog ∩ every ceiling on `path` (§3.5, §4.4). */
export async function pathCeiling(path: string[], app: string, c: Reader) {
  const cs = await Promise.all(path.map((id) => ceiling(id, c)))
  const { rows } = await c.query<{ resource: string; action: string }>(`select resource, action from acl_permission where app = $1`, [app])
  return rows.map((r) => `${r.resource}:${r.action}`).filter((p) => cs.every((c) => c.allowed(...split(p)))).sort()
}

/** Every permission of these apps that somebody could hold in one of the user's organizations: orgAccess without the roles. */
export async function orgReach(userId: string, audiences: string[], c: Reader): Promise<string[]> {
  const pid = await platformOrgId(c), out = new Set<string>()
  const { rows: mem } = await c.query<{ id: string }>(`select "organizationId" id from member where "userId" = $1`, [userId])
  const { rows: cat } = await c.query<{ p: string }>(`select p.resource || ':' || p.action p from acl_permission p join acl_app a on a.app = p.app where a.audience = any($1)`, [audiences])
  const ceilings = new Map<string, Awaited<ReturnType<typeof ceiling>>>()
  for (const [id, { path, eligible }] of await chains(mem.map((m) => m.id), c)) {
    if (!eligible) continue
    for (const x of path) if (!ceilings.has(x)) ceilings.set(x, await ceiling(x, c))
    for (const { p } of cat) if ((id === pid ? platformOrgGrantable : tenantGrantable)(p) && path.every((x) => ceilings.get(x)!.allowed(...split(p)))) out.add(p)
  }
  return [...out].sort()
}

/** The permissions a linked app role gives somebody in the platform organization. One rule for `orgAccess` and for the list an app
 *  reads (the app directory), so the two cannot drift apart: allowed in the platform organization, published, from one of `apps`,
 *  and inside every limit on the organization's path. A template whose result is empty is left out. */
export const platformRoleGrants = <T extends { id: string; permissions: string[] }>(templates: readonly T[], apps: readonly string[], known: ReadonlySet<string>, allowed: (p: string) => boolean) =>
  templates.flatMap((t) => { const mine = t.permissions.filter((p) => platformOrgGrantable(p) && known.has(p) && apps.some((x) => p.startsWith(`${x}:`)) && allowed(p)); return mine.length ? [{ ...t, permissions: mine }] : [] })

/** §4.3.2 / §4.4 org entries for one user: one per (org, scope) with >= 1 effective permission for `audiences`' apps
 *  (null = every app), only when the org and every org on its path are `active`; permissions = role grants ∩ catalog ∩
 *  every ceiling on the path. Sorted by (id, scope). One query resolves every membership's ancestor chain (depth cap 8);
 *  a broken, cyclic or too-deep chain contributes nothing (fail closed). */
export async function orgAccess(userId: string, audiences: string[] | null, c?: Reader): Promise<OrgEntry[]> {
  if (!c) return readSnapshot((tx) => orgAccess(userId, audiences, tx))
  const pid = await platformOrgId(c)
  const { rows: mem } = await c.query<{ id: string; slug: string; name: string; kind: string | null; parent_id: string | null; role: string }>(
    `select o.id, o.slug, o.name, o.kind, o."parentId" parent_id, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1`, [userId])
  const chain = await chains(mem.map((m) => m.id), c)
  const { rows: apps } = audiences === null
    ? await c.query<{ app: string }>(`select app from acl_app`)
    : await c.query<{ app: string }>(`select app from acl_app where audience = any($1)`, [audiences])
  const prefixes = apps.map((a) => `${a.app}:`)
  const { rows: cat } = await c.query<{ resource: string; action: string }>(`select resource, action from acl_permission`)
  const known = new Set(cat.map((x) => `${x.resource}:${x.action}`))
  const ceilings = new Map<string, Awaited<ReturnType<typeof ceiling>>>()
  const onPath = async (path: string[]) => {
    for (const id of path) if (!ceilings.has(id)) ceilings.set(id, await ceiling(id, c))
    return (p: string) => path.every((id) => ceilings.get(id)!.allowsPermission(p))
  }
  const out: OrgEntry[] = []
  for (const m of mem) {
    const ancestry = chain.get(m.id)
    if (!ancestry?.eligible) continue
    const names = roleTokens(m.role).filter((n) => ROLE_NAME.test(n))
    const groups: Record<"org" | "subtree", { roles: string[]; perms: Set<string> }> = { org: { roles: [], perms: new Set() }, subtree: { roles: [], perms: new Set() } }
    const add = (scope: "org" | "subtree", role: string, perms: Iterable<string>) => {
      groups[scope].roles.push(role)
      for (const p of perms) groups[scope].perms.add(p)
    }
    const { rows: linked } = await c.query<{ id: string; permissions: string[] }>(
      `select t.id, t.permissions from acl_attachment a join acl_template t on t.org_id = a.org_id and t.id = a.template_id
       join member m on m.id = a.member_id and m."organizationId" = a.org_id
       where a.org_id = $1 and m."userId" = $2`, [m.id, userId])
    const allowed = await onPath(ancestry.path)
    if (m.id === pid) {
      // B1: in the platform org only code-defined platform roles count (they carry no applies_to_descendants flag), plus
      // app permissions from linked templates. Tenant and custom roles still grant nothing here. Each is listed only where
      // it grants something, so an app never learns who administers Auth. They count only for an account that may be an
      // instance admin now (CONSOLE §0.4): this is where every use of one is decided, whatever wrote the role.
      const grant = (role: string, perms: string[]) => { if (perms.length) add("org", role, perms) }
      const held = names.filter((n) => Object.hasOwn(PLATFORM_ROLES, n))
      if (held.length && await instanceAdmin(userId, c)) for (const n of held) grant(n, PLATFORM_ROLES[n]!.filter((p) => known.has(p) && prefixes.some((x) => p.startsWith(x)) && allowed(p)))
      for (const t of platformRoleGrants(linked, apps.map((a) => a.app), known, allowed)) grant(`template_${t.id}`, t.permissions)
    } else {
      const dyn = await customRoles(m.id, names, c)
      if (new Set(dyn.map((r) => r.role)).size !== dyn.length) continue
      for (const n of names) {
        const st = ({ owner: ownerAc, admin: adminAc, member: memberAc } as Record<string, { statements: Record<string, readonly string[]> }>)[n]?.statements
        if (st) {
          add("org", n, Object.entries(st).flatMap(([r, acts]) => acts.map((a) => `${r}:${a}`)))
          // Current application grants come from this same snapshot, never another process's role cache.
          if (n === "owner" || n === "admin") add("org", n, known)
        }
      }
      for (const d of dyn) add(d.sub ? "subtree" : "org", d.role, Object.entries(JSON.parse(d.permission) as Perms).flatMap(([r, acts]) => acts.map((a) => `${r}:${a}`)))
      for (const t of linked) add("org", `template_${t.id}`, t.permissions.filter((p) => !/^(auth|platform|system):/.test(p)))
    }
    for (const scope of ["org", "subtree"] as const) {
      const permissions = [...groups[scope].perms].filter((p) => known.has(p) && (m.id === pid || tenantGrantable(p)) && prefixes.some((x) => p.startsWith(x)) && allowed(p)).sort()
      if (!permissions.length) continue
      out.push({ id: m.id, slug: m.slug, name: m.name, kind: m.kind ?? "partner", parent_id: m.parent_id, path: ancestry.path, scope, roles: [...new Set(groups[scope].roles)].sort(), permissions })
    }
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : x.scope < y.scope ? -1 : x.scope > y.scope ? 1 : 0))
}
