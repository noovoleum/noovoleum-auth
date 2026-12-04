// Database-backed ACL: apps register permissions at runtime, orgs get a ceiling, roles are per-org data.
// Effective permission in a token = (member's role permissions) ∩ (registered catalog) ∩ (org ceiling).
import { createAccessControl } from "better-auth/plugins/access"
import { defaultStatements, ownerAc, adminAc, memberAc } from "better-auth/plugins/organization/access"
import { createHash } from "node:crypto"
import { APIError, getSessionFromCtx } from "better-auth/api"
import { activeUser, actorCtx, asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { migrateEngine } from "./engine-store.ts"
import { ManifestError } from "./manifest-error.ts"

type Perms = Record<string, string[]>
/** Additive migration revision exposed to operators; increment only when this migration gains schema work. */
export const MIGRATION_VERSION = 1
/** Deferred application approval workflows: no tenant role/template implicitly enables these writes. */
export const approvalOwnedWrite = (p: string) => /:(?:[^:]*\.)?(?:stations?|pric(?:e|es|ing))(?:\.[^:]*)?:/.test(p) && !/:(read|list|view)$/.test(p)

// Better Auth checks role writes against ac.statements and authorizes builtin roles via role.statements.
// Both are plain objects held by reference, so we mutate them in place when the catalog changes (no redeploy).
// ponytail: relies on Better Auth 1.7.x internals; version pinned, acl-smoke.mjs guards it.
const statements: Perms = { ...defaultStatements } as unknown as Perms
export const ac = createAccessControl(statements as never)
const appGrants: Perms = {}
export const roles = {
  owner: ac.newRole(Object.assign(appGrants, ownerAc.statements) as never),
  admin: ac.newRole({ ...adminAc.statements } as never),
  member: ac.newRole({ ...memberAc.statements } as never),
}
const builtin = new Set(Object.keys(defaultStatements))
/** Canonical stored member roles: comma-separated exact tokens. Input validation rejects whitespace before storage. */
// Stored roles use exact comma splitting: admission never repairs whitespace or case, and readers never trim tokens.
export const roleTokens = (role: string) => role.split(",").filter(Boolean)

// ---- platform org + platform roles (CONSOLE §0, M7/B1) -------------------------------------------------------------
/** Platform roles are code constants: their exact permission strings, never organizationRole rows. */
export const PLATFORM_ROLES: Record<string, string[]> = {
  platform_owner: [], // derived below; never maintain a second permission list
  platform_developer: ["auth:developer.docs:read", "auth:developer.design:read"],
  platform_admin: ["auth:platform:read", "auth:org:read", "auth:org:manage", "auth:org.ceiling:manage", "auth:user:read", "auth:user:manage", "auth:app:read", "auth:app:manage", "auth:session:read", "auth:session:revoke", "auth:audit:read"],
  platform_security: ["auth:platform:read", "auth:settings:read", "auth:settings:manage", "auth:system:read", "auth:system:manage", "auth:session:read", "auth:session:revoke", "auth:audit:read", "auth:audit:export", "auth:audit.pii:read"],
  platform_auditor: ["auth:platform:read", "auth:org:read", "auth:user:read", "auth:app:read", "auth:session:read", "auth:audit:read", "auth:settings:read", "auth:system:read"],
  platform_support: ["auth:user:read", "auth:org:read", "auth:invitation:resend", "auth:session:revoke"],
}
PLATFORM_ROLES.platform_owner = [...new Set(["auth:platform.staff:manage", ...Object.values(PLATFORM_ROLES).flat()])].sort()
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
    [[...Object.keys(AUDITED), "audit_event", "acl_audit"]])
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

export async function migrate() {
  const client = await pool.connect()
  try {
    await client.query("begin")
    await client.query(`
    create table if not exists acl_app (app text primary key, audience text unique not null, updated_at timestamptz not null default now());
    create table if not exists acl_permission (app text not null references acl_app on delete cascade, resource text not null, action text not null, primary key (resource, action));
    create table if not exists acl_org_ceiling (org_id text not null, resource text not null, action text not null, primary key (org_id, resource, action));
    create table if not exists acl_audit (at timestamptz not null default now(), actor text not null, what text not null, detail jsonb);
    alter table acl_app add column if not exists client_id text unique;
    alter table acl_app add column if not exists manifest jsonb;
    alter table acl_app add column if not exists display_name_override text;
    alter table acl_app add column if not exists icon_png bytea;
    alter table acl_app add column if not exists custom_permissions jsonb;
    create table if not exists acl_tombstone (app text not null references acl_app, permission text not null, primary key (app, permission));
    create table if not exists noov_platform (one boolean primary key default true check (one), org_id text not null unique);
    create table if not exists noov_schema_version (one boolean primary key default true check (one), version integer not null, updated_at timestamptz not null default now());
    insert into noov_schema_version (one, version) values (true, ${MIGRATION_VERSION})
      on conflict (one) do update set version = greatest(noov_schema_version.version, excluded.version), updated_at = now()
      where noov_schema_version.version < excluded.version;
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
    -- Runtime-mediated rotation: the only INSERT path executable by the runtime role. Direct table writes stay owner-only
    -- through noov_key_identity; this SECURITY DEFINER function validates the key shape and refuses a sub-24h delay unless
    -- the session user is the table owner (the migration/CLI role). private_jwk is the already-encrypted text envelope.
    create or replace function public.noov_write_signing_key(alg text, kid text, public_jwk jsonb, private_jwk text, delay_seconds integer)
      returns void language plpgsql security definer
      set search_path = pg_catalog, pg_temp as $$
    declare
      owner oid;
    begin
      if alg not in ('ES256', 'RS256') then raise exception 'unsupported signing key algorithm'; end if;
      if delay_seconds is null or delay_seconds < 0 or delay_seconds > 31536000 then raise exception 'signing key delay out of range'; end if;
      if kid is null or length(kid) < 8 or length(kid) > 128 then raise exception 'invalid signing key kid'; end if;
      if private_jwk is null or length(private_jwk) < 16 or length(private_jwk) > 20000 then raise exception 'invalid encrypted private key envelope'; end if;
      if jsonb_typeof(public_jwk) is distinct from 'object' then raise exception 'public_jwk must be an object'; end if;
      if public_jwk->>'kid' is distinct from kid or public_jwk->>'alg' is distinct from alg or public_jwk->>'use' is distinct from 'sig'
        then raise exception 'public_jwk header mismatch'; end if;
      if public_jwk ? 'd' or public_jwk ? 'p' or public_jwk ? 'q' or public_jwk ? 'dp' or public_jwk ? 'dq' or public_jwk ? 'qi' or public_jwk ? 'oth' or public_jwk ? 'k'
        then raise exception 'public_jwk contains private material'; end if;
      if alg = 'ES256' then
        if public_jwk->>'kty' is distinct from 'EC' or public_jwk->>'crv' is distinct from 'P-256'
           or (select count(*) from pg_catalog.jsonb_object_keys(public_jwk)) <> 7
           or not (public_jwk ?& array['kty','kid','alg','use','crv','x','y'])
           or length(public_jwk->>'x') <> 43 or public_jwk->>'x' !~ '^[A-Za-z0-9_-]+$'
           or length(public_jwk->>'y') <> 43 or public_jwk->>'y' !~ '^[A-Za-z0-9_-]+$'
          then raise exception 'invalid ES256 public_jwk'; end if;
        select c.relowner into owner from pg_catalog.pg_class c where c.oid = 'public.signing_key'::pg_catalog.regclass;
        if delay_seconds < 86400 and pg_catalog.pg_has_role(session_user, owner, 'MEMBER') is not true
          then raise exception 'runtime key rotation requires a 24 hour delay'; end if;
        insert into public.signing_key (kid, public_jwk, private_jwk, not_before)
          values (kid, public_jwk, private_jwk, now() + pg_catalog.make_interval(secs => delay_seconds));
      else
        if public_jwk->>'kty' is distinct from 'RSA'
           or (select count(*) from pg_catalog.jsonb_object_keys(public_jwk)) <> 6
           or not (public_jwk ?& array['kty','kid','alg','use','n','e'])
           or length(public_jwk->>'n') <> 342 or public_jwk->>'n' !~ '^[A-Za-z0-9_-]+$' or public_jwk->>'e' is distinct from 'AQAB'
          then raise exception 'invalid RS256 public_jwk'; end if;
        select c.relowner into owner from pg_catalog.pg_class c where c.oid = 'public.signing_key_rsa'::pg_catalog.regclass;
        if delay_seconds < 86400 and pg_catalog.pg_has_role(session_user, owner, 'MEMBER') is not true
          then raise exception 'runtime key rotation requires a 24 hour delay'; end if;
        insert into public.signing_key_rsa (kid, public_jwk, private_jwk, not_before)
          values (kid, public_jwk, private_jwk, now() + pg_catalog.make_interval(secs => delay_seconds));
      end if;
    end $$;
    revoke all on function public.noov_write_signing_key(text,text,jsonb,text,integer) from public;`)
    await asActor({ actor: "system:migration", op: "db.migrate" }, () => migrateEngine(client))
    await client.query(AUDIT_TRIGGERS)
  // System-owned capabilities are code-defined, never an application-supplied manifest.
    await client.query(`insert into acl_app(app,audience) values('auth',$1) on conflict(app) do nothing`, [new URL(process.env.ISSUER ?? `${process.env.BETTER_AUTH_URL}/api/auth`).origin])
    for (const p of PLATFORM_ROLES.platform_owner!) await client.query(`insert into acl_permission(app,resource,action) values('auth',$1,$2) on conflict do nothing`, [p.slice(0,p.lastIndexOf(":")),p.slice(p.lastIndexOf(":")+1)])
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
  oauthConsent: "open", oauthRefreshToken: "open", signing_key: "privileged", signing_key_rsa: "privileged", noov_platform: "privileged",
  acl_template: "privileged", acl_attachment: "privileged",
  acl_app: "privileged", acl_permission: "privileged", acl_tombstone: "privileged", acl_org_ceiling: "privileged", acl_registry: "privileged",
  passkey: "open",
}
const AUDIT_TRIGGERS = `
  create table if not exists audit_event (id bigserial primary key, at timestamptz not null default clock_timestamp(),
    tbl text not null, op text not null, actor text, operation text, row_id text);
  -- OIDC-PARITY C10: rows of one transaction share xact. Added without a default first, so pre-existing rows stay null
  -- (an ADD COLUMN default would stamp every old row with this migration's transaction id).
  alter table audit_event add column if not exists xact xid8;
  alter table audit_event alter column xact set default pg_current_xact_id();
  create or replace function noov_audit() returns trigger language plpgsql as $$
  declare a text := coalesce(current_setting('noov.actor', true), '');
  begin
    if a = '' and TG_ARGV[0] = 'privileged' then raise exception 'unattributed write to %', TG_TABLE_NAME; end if;
    insert into public.audit_event (tbl, op, actor, operation, row_id) values (TG_TABLE_NAME, TG_OP, nullif(a, ''),
      nullif(current_setting('noov.op', true), ''), (select coalesce(j->>'id', j->>'org_id', j->>'app', j->>'kid') from (select case when TG_OP = 'DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end j) x));
    return null;
  end $$;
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
    grant execute on function public.noov_write_signing_key(text,text,jsonb,text,integer) to ${role};
    revoke update, delete, truncate on audit_event, acl_audit, acl_change from ${role};
    revoke insert, delete, truncate on acl_revision from ${role};
    revoke insert, update, delete, truncate on noov_platform, signing_key, signing_key_rsa, noov_schema_version from ${role};`)
}

export async function audit(actor: string, what: string, detail: unknown) {
  await pool.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, what, JSON.stringify(detail)])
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
async function storeManifest(c: Reader, app: string, row: AppManifestRow, body: unknown, confirmations: Confirmations, actor: string, what: string, detail: Record<string, unknown>): Promise<ManifestWrite> {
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
    if (previous ? (none !== undefined || !match?.split(",").map((s) => s.trim()).some((s) => s === "*" || s === etag(previous))) : none !== "*") throw new ManifestError(412, "precondition_failed")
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
    const result = await storeManifest(c, app, row, staged.candidate, confirmations, actor, "registry.apply", { app, hash: candidateHash })
    await c.query(`update acl_registry set candidate=null,base_etag=null,error=null,error_at=null,updated_at=now() where app=$1`, [app])
    if (!result.changed) await c.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, "registry.apply", JSON.stringify({ app, hash: candidateHash, unchanged: true })])
    await c.query("commit")
    if (result.changed) await loadCatalog(c)
    return { body: result.body, etag: result.etag }
  } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}

type Confirmations = { confirm_removals?: string[]; confirm_restores?: string[] }
/** The one acl_permission writer for an app: confirms removals still granted and tombstone restores, rewrites the
 *  app's rows, keeps tombstones and audits. Caller holds the acl_revision and acl_app row locks, then commits. */
async function writeCatalog(c: Reader, app: string, want: string[], confirmations: Confirmations, actor: string, what: string, detail: Record<string, unknown>) {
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
  await c.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, what, JSON.stringify({ ...detail, removed, restored })])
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

export async function setCeiling(orgId: string, permissions: Perms, actor: string, userId?: string) {
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`select revision from acl_revision where one for update`)
    if (userId && !await platformCapability(userId,"auth:org.ceiling:manage",c)) { await c.query("rollback");return false }
    await c.query(`delete from acl_org_ceiling where org_id = $1`, [orgId])
    for (const [r, acts] of Object.entries(permissions)) for (const a of acts) await c.query(`insert into acl_org_ceiling values ($1,$2,$3)`, [orgId, r, a])
    await c.query(`insert into acl_audit (actor, what, detail) values ($1,'ceiling',$2)`, [actor, JSON.stringify({ orgId, permissions })])
    await c.query("commit")
    return true
  } catch (e) {
    await c.query("rollback")
    throw e
  } finally {
    c.release()
  }
}

export async function ceiling(orgId: string, c: Reader = pool) {
  const { rows } = await c.query<{ resource: string; action: string }>(`select resource, action from acl_org_ceiling where org_id = $1`, [orgId])
  const allowed = (r: string, a: string) => rows.some((x) => (x.resource === "*" || x.resource === r) && (x.action === "*" || x.action === a))
  return { rows, allowed, everything: rows.some((x) => x.resource === "*" && x.action === "*") }
}

const split = (p: string) => [p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1)] as const

/** Role writes: only registered permissions, only within the org ceiling. Better Auth blocks self-escalation itself.
 *  Called from guards.ts beforeHook (the single hooks.before). */
export async function roleGuard(ctx: any) {
  if (!["/organization/create-role", "/organization/update-role"].includes(ctx.path)) return
  await loadCatalog()
  const perm: Perms = ctx.body?.permission ?? ctx.body?.data?.permission ?? {}
  const unknown = Object.entries(perm).flatMap(([r, acts]) =>
    r in statements ? acts.filter((a) => !statements[r]!.includes(a)).map((a) => `${r}:${a}`) : [r])
  if (unknown.length) throw new APIError("BAD_REQUEST", { message: `unregistered permission: ${unknown.join(", ")}` })
  const session = await getSessionFromCtx(ctx)
  const orgId: string | undefined = ctx.body?.organizationId ?? session?.session.activeOrganizationId ?? undefined
  if (!orgId) return
  const { allowed } = await ceiling(orgId)
  const over = Object.entries(perm).flatMap(([r, acts]) => (builtin.has(r) ? [] : acts.filter((a) => !allowed(r, a)).map((a) => `${r}:${a}`)))
  if (over.length) throw new APIError("FORBIDDEN", { message: `outside org ceiling: ${over.join(", ")}` })
  await audit(session?.user.email ?? "unknown", ctx.path === "/organization/create-role" ? "role.create" : "role.update", {
    orgId, role: ctx.body?.role ?? ctx.body?.roleName, permission: perm,
  })
}

/** Tenant owner/admin of an eligible, non-platform org. Platform-org authority is platform_* roles only. */
export async function tenantAdmin(userId: string, orgId: string, c: Reader) {
  if (orgId === await platformOrgId(c) || !(await chains([orgId], c)).get(orgId)?.eligible) return false
  const m = (await c.query<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [orgId, userId])).rows[0]
  return !!m && roleTokens(m.role).some((r) => r === "owner" || r === "admin")
}

/** Org kinds (§3.4); `platform` is set only by the bootstrap pin. */
export const ORG_KINDS = ["platform", "partner", "pool", "self_serve", "unit"]
const ROLE_NAME = /^[a-z][a-z0-9_-]{0,63}$/
export type OrgEntry = { id: string; slug: string; name: string; kind: string; parent_id: string | null; path: string[]; scope: "org" | "subtree"; roles: string[]; permissions: string[] }

/** Root-first ancestor path per org in ONE query (depth cap 8). eligible = rooted within the cap, acyclic, and every org on
 *  the path `active` (§3.4); a broken, cyclic or too-deep chain is never eligible (fail closed). */
export async function chains(ids: string[], c: Reader = pool) {
  const { rows } = await c.query<{ leaf: string; path: string[]; status: string | null; active: boolean; rooted: boolean }>(
    `with recursive up as (
       select o.id leaf, o.id, o."parentId" parent, o.status, 0 d from organization o where o.id = any($1)
       union all select up.leaf, p.id, p."parentId", p.status, up.d + 1 from up join organization p on p.id = up.parent where up.d < 8)
     select leaf, array_agg(id order by d desc) path, (array_agg(status order by d))[1] status,
            bool_and(status is not distinct from 'active') active, bool_or(parent is null) rooted from up group by leaf`, [ids])
  return new Map(rows.map((r) => [r.leaf, { path: r.path, status: r.status ?? "active", eligible: r.active && r.rooted && new Set(r.path).size === r.path.length }]))
}

/** Effective ceiling of an org for one app: that app's catalog ∩ every ceiling on `path` (§3.5, §4.4). */
export async function pathCeiling(path: string[], app: string, c: Reader) {
  const cs = await Promise.all(path.map((id) => ceiling(id, c)))
  const { rows } = await c.query<{ resource: string; action: string }>(`select resource, action from acl_permission where app = $1`, [app])
  return rows.map((r) => `${r.resource}:${r.action}`).filter((p) => cs.every((c) => c.allowed(...split(p)))).sort()
}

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
    return (p: string) => path.every((id) => ceilings.get(id)!.allowed(...split(p)))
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
    if (m.id === pid) {
      // B1: in the platform org only code-defined platform roles count (they carry no applies_to_descendants flag).
      for (const n of names) if (PLATFORM_ROLES[n]) add("org", n, PLATFORM_ROLES[n]!)
    } else {
      const { rows: dyn } = await c.query<{ role: string; permission: string; sub: boolean | null }>(
        `select role, permission, "appliesToDescendants" sub from "organizationRole" where "organizationId" = $1 and role = any($2)`, [m.id, names])
      for (const n of names) {
        const st = ({ owner: ownerAc, admin: adminAc, member: memberAc } as Record<string, { statements: Record<string, readonly string[]> }>)[n]?.statements
        if (st) {
          add("org", n, Object.entries(st).flatMap(([r, acts]) => acts.map((a) => `${r}:${a}`)))
          // Current application grants come from this same snapshot, never another process's role cache.
          if (n === "owner" || n === "admin") add("org", n, known)
        }
      }
      for (const d of dyn) add(d.sub ? "subtree" : "org", d.role, Object.entries(JSON.parse(d.permission) as Perms).flatMap(([r, acts]) => acts.map((a) => `${r}:${a}`)))
      const { rows: linked } = await c.query<{ id: string; permissions: string[] }>(
        `select t.id, t.permissions from acl_attachment a join acl_template t on t.org_id = a.org_id and t.id = a.template_id
         join member m on m.id = a.member_id and m."organizationId" = a.org_id
         where a.org_id = $1 and m."userId" = $2`, [m.id, userId])
      for (const t of linked) add("org", `template_${t.id}`, t.permissions.filter((p) => !/^(auth|platform|system):/.test(p)))
    }
    const allowed = await onPath(ancestry.path)
    for (const scope of ["org", "subtree"] as const) {
      const permissions = [...groups[scope].perms].filter((p) => known.has(p) && (m.id === pid || (!/^(auth|platform|system):/.test(p) && !approvalOwnedWrite(p))) && prefixes.some((x) => p.startsWith(x)) && allowed(p)).sort()
      if (!permissions.length) continue
      out.push({ id: m.id, slug: m.slug, name: m.name, kind: m.kind ?? "partner", parent_id: m.parent_id, path: ancestry.path, scope, roles: [...new Set(groups[scope].roles)].sort(), permissions })
    }
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : x.scope < y.scope ? -1 : x.scope > y.scope ? 1 : 0))
}
