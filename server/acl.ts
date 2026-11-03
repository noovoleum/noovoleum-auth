// Database-backed ACL: apps register permissions at runtime, orgs get a ceiling, roles are per-org data.
// Effective permission in a token = (member's role permissions) ∩ (registered catalog) ∩ (org ceiling).
import { createAccessControl } from "better-auth/plugins/access"
import { defaultStatements, ownerAc, adminAc, memberAc } from "better-auth/plugins/organization/access"
import { APIError, getSessionFromCtx } from "better-auth/api"
import { pool } from "./db.ts"

type Perms = Record<string, string[]>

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

export async function migrate() {
  await pool.query(`
    create table if not exists acl_app (app text primary key, audience text unique not null, updated_at timestamptz not null default now());
    create table if not exists acl_permission (app text not null references acl_app on delete cascade, resource text not null, action text not null, primary key (resource, action));
    create table if not exists acl_org_ceiling (org_id text not null, resource text not null, action text not null, primary key (org_id, resource, action));
    create table if not exists acl_audit (at timestamptz not null default now(), actor text not null, what text not null, detail jsonb);
    alter table acl_app add column if not exists client_id text unique;`)
  await pool.query(AUDIT_TRIGGERS)
}

// CONSOLE §4.2: the change and its audit row commit together, by construction. The actor/op come from the
// transaction-local settings db.ts writes on the same connection. Privileged tables refuse unattributed writes.
const AUDITED: Record<string, "privileged" | "open"> = {
  user: "open", session: "open", organization: "privileged", member: "privileged", invitation: "privileged",
  organizationRole: "privileged", oauthClient: "privileged", oauthClientResource: "privileged", oauthRefreshToken: "open",
  acl_app: "privileged", acl_permission: "privileged", acl_org_ceiling: "privileged",
}
const AUDIT_TRIGGERS = `
  create table if not exists audit_event (id bigserial primary key, at timestamptz not null default clock_timestamp(),
    tbl text not null, op text not null, actor text, operation text, row_id text);
  create or replace function noov_audit() returns trigger language plpgsql as $$
  declare a text := coalesce(current_setting('noov.actor', true), '');
  begin
    if a = '' and TG_ARGV[0] = 'privileged' then raise exception 'unattributed write to %', TG_TABLE_NAME; end if;
    insert into audit_event (tbl, op, actor, operation, row_id) values (TG_TABLE_NAME, TG_OP, nullif(a, ''),
      nullif(current_setting('noov.op', true), ''), (select coalesce(j->>'id', j->>'org_id', j->>'app') from (select case when TG_OP = 'DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end j) x));
    return null;
  end $$;
  ${Object.entries(AUDITED).map(([t, k]) => `drop trigger if exists noov_audit on "${t}";
  create trigger noov_audit after insert or update or delete on "${t}" for each row execute function noov_audit('${k}');`).join("\n")}`

export async function audit(actor: string, what: string, detail: unknown) {
  await pool.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, what, JSON.stringify(detail)])
}

/** Rebuild the in-memory catalog from the DB (boot + before every role write, so all pods agree). */
export async function loadCatalog() {
  const { rows } = await pool.query<{ resource: string; action: string }>(`select resource, action from acl_permission`)
  const cat: Perms = {}
  for (const { resource, action } of rows) (cat[resource] ??= []).push(action)
  for (const o of [statements, appGrants, roles.admin.statements as unknown as Perms]) {
    for (const k of Object.keys(o)) if (!builtin.has(k)) delete o[k]
    Object.assign(o, cat)
  }
  return cat
}

const NAME = /^[a-z][a-z0-9_-]{1,31}$/
export class AclInputError extends Error {}

/** Create the app binding (§8.0): immutable audience, exactly one client. Called by `cli app create`. */
export async function createApp(app: string, audience: string, clientId: string) {
  if (!NAME.test(app)) throw new AclInputError("bad app name")
  if (!/^https?:\/\//.test(audience)) throw new AclInputError("audience must be an http(s) URL")
  await pool.query(`insert into acl_app (app, audience, client_id) values ($1,$2,$3)`, [app, audience, clientId])
}

/** Desired-state registration: the app's full permission list replaces its previous one. The app must exist (§8.0). */
export async function registerApp(app: string, permissions: Perms) {
  const rows: Array<[string, string]> = []
  for (const [res, acts] of Object.entries(permissions)) {
    if (!NAME.test(res) || !acts.every((a) => NAME.test(a))) throw new AclInputError(`bad permission ${res}`)
    for (const a of acts) rows.push([`${app}:${res}`, a])
  }
  const c = await pool.connect()
  try {
    await c.query("begin")
    const { rowCount } = await c.query(`update acl_app set updated_at = now() where app = $1`, [app])
    if (!rowCount) throw new AclInputError(`unknown app ${app}`)
    await c.query(`delete from acl_permission where app = $1`, [app])
    for (const [r, a] of rows) await c.query(`insert into acl_permission values ($1,$2,$3)`, [app, r, a])
    await c.query(`insert into acl_audit (actor, what, detail) values ($1,'register',$2)`, [`app:${app}`, JSON.stringify({ permissions })])
    await c.query("commit")
  } catch (e) {
    await c.query("rollback")
    throw e
  } finally {
    c.release()
  }
  await loadCatalog()
  return rows.length
}

export async function setCeiling(orgId: string, permissions: Perms, actor: string) {
  const c = await pool.connect()
  try {
    await c.query("begin")
    await c.query(`delete from acl_org_ceiling where org_id = $1`, [orgId])
    for (const [r, acts] of Object.entries(permissions)) for (const a of acts) await c.query(`insert into acl_org_ceiling values ($1,$2,$3)`, [orgId, r, a])
    await c.query(`insert into acl_audit (actor, what, detail) values ($1,'ceiling',$2)`, [actor, JSON.stringify({ orgId, permissions })])
    await c.query("commit")
  } catch (e) {
    await c.query("rollback")
    throw e
  } finally {
    c.release()
  }
}

export async function ceiling(orgId: string) {
  const { rows } = await pool.query<{ resource: string; action: string }>(`select resource, action from acl_org_ceiling where org_id = $1`, [orgId])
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

/** Per org: role names and effective permissions. `audiences` limits permissions to those apps (tokens); null = all apps. */
export async function orgAccess(userId: string, audiences: string[] | null) {
  const { rows: mem } = await pool.query<{ id: string; slug: string; name: string; role: string }>(
    `select o.id, o.slug, o.name, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1 order by o.name`, [userId])
  const { rows: apps } = audiences === null
    ? await pool.query<{ app: string }>(`select app from acl_app`)
    : await pool.query<{ app: string }>(`select app from acl_app where audience = any($1)`, [audiences])
  const prefixes = apps.map((a) => `${a.app}:`)
  const { rows: cat } = await pool.query<{ resource: string; action: string }>(`select resource, action from acl_permission`)
  const known = new Set(cat.map((x) => `${x.resource}:${x.action}`))
  const out = []
  for (const m of mem) {
    const names = m.role.split(",").map((s) => s.trim())
    const { rows: dyn } = await pool.query<{ permission: string }>(
      `select permission from "organizationRole" where "organizationId" = $1 and role = any($2)`, [m.id, names])
    const perms = new Set<string>()
    for (const n of names) for (const [r, acts] of Object.entries((roles as Record<string, { statements: Perms }>)[n]?.statements ?? {})) for (const a of acts) perms.add(`${r}:${a}`)
    for (const d of dyn) for (const [r, acts] of Object.entries(JSON.parse(d.permission) as Perms)) for (const a of acts) perms.add(`${r}:${a}`)
    const { allowed } = await ceiling(m.id)
    const permissions = [...perms].filter((p) => known.has(p) && prefixes.some((x) => p.startsWith(x)) && allowed(...split(p))).sort()
    out.push({ id: m.id, slug: m.slug, name: m.name, role: m.role, permissions })
  }
  return out
}
