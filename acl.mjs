// Database-backed ACL: apps register their permissions at runtime, orgs get a ceiling, roles are per-org data.
// Effective permission in a token = (member's role permissions) ∩ (registered catalog) ∩ (org ceiling).
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements, ownerAc, adminAc, memberAc } from "better-auth/plugins/organization/access";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { pool } from "./db.mjs";

// Better Auth validates role permissions against ac.statements and authorizes via each role's statements object.
// Both are plain objects held by reference, so we mutate them in place when the catalog changes (no redeploy).
// ponytail: relies on Better Auth 1.7.x holding these by reference; pin the version and keep the acl smoke test.
const statements = { ...defaultStatements };
export const ac = createAccessControl(statements);
const appGrants = {}; // owner + admin may hold any registered app permission; the org ceiling narrows it
export const roles = {
  owner: ac.newRole(Object.assign(appGrants, ownerAc.statements)),
  admin: ac.newRole({ ...adminAc.statements }),
  member: ac.newRole({ ...memberAc.statements }),
};
const builtin = new Set(Object.keys(defaultStatements));

export async function migrate() {
  await pool.query(`
    create table if not exists acl_app (app text primary key, audience text unique not null, updated_at timestamptz not null default now());
    create table if not exists acl_permission (app text not null references acl_app on delete cascade, resource text not null, action text not null, primary key (resource, action));
    create table if not exists acl_org_ceiling (org_id text not null, resource text not null, action text not null, primary key (org_id, resource, action));
    create table if not exists acl_audit (at timestamptz not null default now(), actor text not null, what text not null, detail jsonb);`);
}

// Rebuild the in-memory catalog from the DB (called at boot and before every role write, so all pods agree).
export async function loadCatalog() {
  const { rows } = await pool.query(`select resource, action from acl_permission`);
  const cat = {};
  for (const { resource, action } of rows) (cat[resource] ??= []).push(action);
  for (const o of [statements, appGrants, roles.admin.statements]) {
    for (const k of Object.keys(o)) if (!builtin.has(k)) delete o[k];
    Object.assign(o, cat);
  }
  return cat;
}

const NAME = /^[a-z][a-z0-9_-]{1,31}$/;
// Desired-state registration: the app's full permission list replaces its previous one.
export async function registerApp({ app, audience, permissions }) {
  if (!NAME.test(app ?? "")) throw new Error("bad app name");
  if (!/^https?:\/\//.test(audience ?? "")) throw new Error("bad audience");
  const rows = [];
  for (const [res, acts] of Object.entries(permissions ?? {})) {
    if (!NAME.test(res) || !Array.isArray(acts) || !acts.every((a) => NAME.test(a))) throw new Error(`bad permission ${res}`);
    for (const a of acts) rows.push([`${app}:${res}`, a]);
  }
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`insert into acl_app (app, audience) values ($1,$2) on conflict (app) do update set audience = $2, updated_at = now()`, [app, audience]);
    await c.query(`delete from acl_permission where app = $1`, [app]);
    for (const [r, a] of rows) await c.query(`insert into acl_permission values ($1,$2,$3)`, [app, r, a]);
    await c.query(`insert into acl_audit (actor, what, detail) values ($1,'register',$2)`, [`app:${app}`, { audience, permissions }]);
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
  await loadCatalog();
  return rows.length;
}

// Org ceiling: which app permissions an org may ever use. "*" = everything (the Noovoleum platform org).
export async function setCeiling(orgId, permissions, actor) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`delete from acl_org_ceiling where org_id = $1`, [orgId]);
    for (const [r, acts] of Object.entries(permissions)) for (const a of acts) await c.query(`insert into acl_org_ceiling values ($1,$2,$3)`, [orgId, r, a]);
    await c.query(`insert into acl_audit (actor, what, detail) values ($1,'ceiling',$2)`, [actor, { orgId, permissions }]);
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}

async function ceiling(orgId) {
  const { rows } = await pool.query(`select resource, action from acl_org_ceiling where org_id = $1`, [orgId]);
  return (r, a) => rows.some((x) => (x.resource === "*" || x.resource === r) && (x.action === "*" || x.action === a));
}

// Block role writes that exceed the org ceiling (Better Auth already blocks unknown resources and self-escalation).
export const roleGuard = createAuthMiddleware(async (ctx) => {
  if (!["/organization/create-role", "/organization/update-role"].includes(ctx.path)) return;
  await loadCatalog();
  const perm = ctx.body?.permission ?? ctx.body?.data?.permission ?? {};
  const unknown = Object.entries(perm).flatMap(([r, acts]) => (r in statements ? acts.filter((a) => !statements[r].includes(a)).map((a) => `${r}:${a}`) : [r]));
  if (unknown.length) throw new APIError("BAD_REQUEST", { message: `unregistered permission: ${unknown.join(", ")}` });
  const orgId = ctx.body?.organizationId ?? (await getSessionFromCtx(ctx))?.session.activeOrganizationId;
  if (!orgId) return; // Better Auth rejects it itself
  const allowed = await ceiling(orgId);
  const over = Object.entries(perm).flatMap(([r, acts]) => (builtin.has(r) ? [] : acts.filter((a) => !allowed(r, a)).map((a) => `${r}:${a}`)));
  if (over.length) throw new APIError("FORBIDDEN", { message: `outside org ceiling: ${over.join(", ")}` });
});

// Token claims: per org, the role names and the resolved permissions for the app(s) the token is for.
export async function orgClaims(userId, resources = []) {
  const { rows: mem } = await pool.query(
    `select o.id, o.slug, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1`, [userId]);
  const { rows: apps } = await pool.query(`select app from acl_app where audience = any($1)`, [resources]);
  const prefixes = apps.map((a) => `${a.app}:`);
  const { rows: cat } = await pool.query(`select resource, action from acl_permission`);
  const known = new Set(cat.map((x) => `${x.resource}:${x.action}`));
  const out = [];
  for (const m of mem) {
    const names = m.role.split(",").map((s) => s.trim());
    const { rows: dyn } = await pool.query(
      `select role, permission from "organizationRole" where "organizationId" = $1 and role = any($2)`, [m.id, names]);
    const perms = new Set();
    for (const n of names) for (const [r, acts] of Object.entries(roles[n]?.statements ?? {})) for (const a of acts) perms.add(`${r}:${a}`);
    for (const d of dyn) for (const [r, acts] of Object.entries(JSON.parse(d.permission))) for (const a of acts) perms.add(`${r}:${a}`);
    const allowed = await ceiling(m.id);
    const app = [...perms].filter((p) => known.has(p) && prefixes.some((x) => p.startsWith(x)) && allowed(p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1)));
    out.push({ id: m.id, slug: m.slug, role: m.role, ...(prefixes.length && { permissions: app.sort() }) });
  }
  return out;
}

export async function audit(actor, what, detail) {
  await pool.query(`insert into acl_audit (actor, what, detail) values ($1,$2,$3)`, [actor, what, detail]);
}
