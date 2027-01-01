import { isIP } from "node:net"
import { isAuditIdentifier } from "./audit-log.ts"
import { actorCtx, type Reader } from "./db.ts"
import { semanticAuditEvent, validateOutboxEvent } from "./outbox.ts"

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096 && !/[\p{Cc}\p{Cs}]/u.test(v)
const address = (v: string) => v.includes("@") ? "email" : isIP(v) ? "ip" : undefined
const identifier = (v: unknown) => text(v) && v.length <= 128 && /^[A-Za-z0-9._:*,-]+$/.test(v) && isAuditIdentifier(v) ? v : undefined
export const auditIdentifier = (v: unknown) => text(v) && !address(v) ? identifier(v) : undefined
const id = (v: unknown) => text(v) && /^[A-Za-z0-9_-]+$/.test(v) ? v : undefined
const emailAddress = (v: unknown) => text(v) && /^[^\s@]+@[^\s@]+$/.test(v) ? v : undefined
const list = (v: unknown) => Array.isArray(v) ? v.flatMap((x) => identifier(x) ?? []) : undefined
const idList = (v: unknown) => Array.isArray(v) ? v.flatMap((x) => id(x) ?? []) : undefined
// Value-preserving for strings that are neither ids nor addresses (an issuer URL, an IdP's subject claim): `text` is
// a predicate — storing its result would record the boolean `true` (the f-sso create/link 503s).
const verbatim = (v: unknown) => text(v) && !address(v) ? v : undefined
const map = (v: unknown, project: (x: unknown) => unknown) => object(v)
  ? Object.fromEntries(Object.entries(v).flatMap(([k, x]) => identifier(k) ? [[k, project(x)]] : []).filter(([, x]) => x !== undefined)) : undefined
const permissions = (v: unknown) => map(v, list)
// The descriptions in custom permissions are arbitrary text. Audit the permission IDs, not the descriptions.
const custom = (v: unknown) => v === null ? null : map(v, (p) => object(p) && Array.isArray(p.actions) ? { actions: list(p.actions) } : undefined)
const bool = (v: unknown) => typeof v === "boolean" ? v : undefined
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0 ? v : undefined
const instant = (v: unknown) => text(v) && /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(v) ? v : undefined
const status = (v: unknown) => v === "active" || v === "suspended" || v === "pending" || v === "removed" ? v : undefined
/** An address in a URL after decoding: any '@' in the query (keys or values, %40 included), or an email-shaped path
 *  segment (local@domain.tld). '/users/@me' stays valid; '/users/devi@example.com' and '?email=devi%40example.com' do not. */
const decoded = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, " ")) } catch { return null } }
/** Undecodable input counts as an address: a malformed escape must never let one through. */
export const addressInUrl = (u: URL) => {
  const query = decoded(u.search)
  if (query === null || query.includes("@")) return true
  return u.pathname.split("/").some((seg) => { const d = decoded(seg); return d === null || /^[^@]+@[^@]+\.[^@]+$/.test(d.trim()) })
}
const url = (v: unknown) => {
  if (!text(v) || v.length > 2048 || v.includes("#")) return undefined
  try {
    const u = new URL(v)
    return u.protocol === "https:" && !u.username && !u.password && !u.hash && !addressInUrl(u) ? v : undefined
  } catch { return undefined }
}

type Field = (v: unknown) => unknown
/** A member's stored roles, comma separated (member_role_canonical). Several together outgrow one identifier, and an event
 *  without its role is refused, which would block the change itself. No length limit: what is stored must stay removable. */
const memberRoles = (v: unknown) => typeof v === "string" && /^[a-z][a-z0-9_-]{0,63}(,[a-z][a-z0-9_-]{0,63})*$/.test(v) ? v : undefined
const member = { orgId: id, userId: id, role: memberRoles, via: (v: unknown) => v === "invitation" || v === "leave" ? v : undefined }
const templateIds = (v: unknown) => Array.isArray(v) ? v.filter((x) => typeof x === "string" && /^[a-z][a-z0-9_-]{0,47}$/.test(x)) : undefined
const role = { orgId: id, role: identifier, permission: permissions }
const session = { sessionId: id, userId: id, apps: list }
const organization = { orgId: id, previousStatus: status, status, previousSlug: identifier, slug: identifier }
const orgLifecycle = { orgId: id }
// A null parent is the root move: keep the null so the receipt says where the organization went.
const nullableId = (v: unknown) => (v === null ? null : id(v))
const reparent = { orgId: id, previousParentId: nullableId, parentId: nullableId, affects_descendants: bool }
const registry = { app: id, hash: identifier }
const catalog = { app: id, removed: list, restored: list }
const fields = {
  boot: { version: identifier },
  "bootstrap-owner": { orgId: id, userId: id },
  ceiling: { orgId: id, permissions },
  "org_template.create": { templateId: id, permissions },
  "org_template.update": { templateId: id, permissions },
  "org_template.delete": { templateId: id, permissions },
  "role.create": role,
  "role.update": role,
  "member.add": member,
  "member.remove": member,
  "member.role": { ...member, previousRole: memberRoles },
  "member.app_roles": { orgId: id, userId: id, added: templateIds, removed: templateIds },
  "invitation.create": { orgId: id, role: memberRoles },
  "invitation.cancel": { orgId: id, role: memberRoles },
  "staff.roles": { orgId: id, userId: id, previousRoles: list, roles: list },
  "confirmation.used": { operation: verbatim, method: identifier, fresh: bool },
  "user.suspended": { userId: id },
  "user.reactivated": { userId: id },
  "user.created": { userId: id },
  "pin.set": { userId: id, reset: bool },
  "pin.locked": { userId: id },
  "pin.reset": { userId: id, passkeys: bool },
  "authenticator.added": { userId: id },
  "code.sent": { userId: id, purpose: identifier },
  "user.deleted": { userId: id },
  "user.restored": { userId: id },
  "user.username_changed": { userId: id },
  "org.deleted": orgLifecycle,
  "org.restored": orgLifecycle,
  "org.reparented": reparent,
  "organization.status": organization,
  "organization.rename": organization,
  "session.end_requested": session,
  "session.ended": session,
  "session.end_failed": session,
  "settings.updated": { key: (v: unknown) => v === "signin.sso_email_domains" ? v : undefined, before: list, after: list },
  register: catalog,
  "app.created": { app: id },
  "app.name_changed": { app: id },
  "app.icon_changed": { app: id },
  "app.enabled": { app: id },
  "app.disabled": { app: id },
  "app.audience": { app: id, before: url, after: url },
  "app.directory": { app: id, before: bool, after: bool },
  "app.mcp_url": { app: id, before: url, after: url },
  "mcp.connected": { userId: id, permissions, asked: permissions, askedOthers: count },
  "mcp.disconnected": { userId: id },
  "mcp.script": { userId: id, status: identifier, requests: count },
  "mcp.refused": { userId: id, error: identifier },
  // The tool name is the app's own; gateway.ts only calls names of a fixed pattern. Arguments and results are never stored.
  "mcp.call": { orgId: id, userId: id, app: id, operation: verbatim, status: identifier },
  "mcp.proposed": { userId: id, app: id, operation: verbatim },
  "mcp.approved": { userId: id, app: id, operation: verbatim },
  "mcp.denied": { userId: id, app: id, operation: verbatim },
  "mcp.expired": { userId: id, app: id, operation: verbatim },
  "mcp.cancelled": { userId: id, app: id, operation: verbatim },
  "mcp.outcome": { userId: id, app: id, operation: verbatim, status: identifier },
  "mcp.actions_read": { orgId: id, userId: id, app: id, status: identifier },
  "mcp.ask_changed": { orgId: id, userId: id, app: id, operation: verbatim, ask: bool, reads: bool, setting: identifier },
  "app.custom_permissions": { ...catalog, custom_permissions: custom },
  "registry.pull": registry,
  "registry.pull_error": { app: id, error: identifier },
  "registry.apply": { ...catalog, ...registry, unchanged: bool },
  "audit.exported": { scope: (v: unknown) => v === "org" || v === "system" ? v : undefined, orgId: id, from: instant, to: instant, actionSet: bool, actorSet: bool, qSet: bool, typeSet: bool, classSet: bool, subjectSet: bool, groupSet: bool, rows: count },
  "key_rotation.requested": { requestId: id, alg: identifier },
  "key_rotation.completed": { requestId: id, alg: identifier, kid: id },
  "key_rotation.failed": { requestId: id, alg: identifier, error: identifier },
  "audit.pii_erased": { userId: id, scope: (v: unknown) => v === "unlinked_email" ? v : undefined, auditIds: idList, rows: count, truncated: bool },
  "audit.split": { rows: count },
  "sink.reconciled": { sink: identifier, epoch: identifier, firstSeq: count, lastSeq: count },
  "sso.connection.created": { providerId: id, organizationId: id, domain: identifier, issuer: verbatim, protocol: identifier, idpEntityId: verbatim },
  "sso.connection.updated": { providerId: id, organizationId: id, domain: identifier, previousDomain: identifier, domainVerified: bool, secretRotated: bool, certificateRotated: bool },
  "sso.connection.challenge": { providerId: id, domain: identifier },
  "sso.connection.verified": { providerId: id, domain: identifier },
  "sso.connection.deleted": { providerId: id, organizationId: id, domain: identifier, links: idList },
  // §3 row 2: the signed-in link binds an account row; the subject is opaque and may be any bounded safe text.
  "sso.connection.linked": { providerId: id, organizationId: id, accountSubject: verbatim },
  "platform.elevation.requested": { requestId: id, orgId: id, userId: id, roles: list, decisionDeadline: instant },
  "platform.elevation.approved": { requestId: id, orgId: id, userId: id, roles: list, previousRoles: list },
  "platform.elevation.self_approved": { requestId: id, orgId: id, userId: id, roles: list, previousRoles: list },
  "platform.elevation.denied": { requestId: id, orgId: id, userId: id, roles: list },
  "platform.elevation.cancelled": { requestId: id, orgId: id, userId: id, roles: list },
  "platform.elevation.expired": { requestId: id, orgId: id, userId: id, roles: list },
  "auth.login.failed": { userId: id },
  "security.alert": { detection: identifier, detectionKey: identifier, userId: id, orgId: id, sink: identifier, epoch: identifier,
    lagSeconds: count, firstSeq: count, lastSeq: count, rows: count, added: list },
} satisfies Record<string, Record<string, Field>>
export type AuditEvent = keyof typeof fields
export const auditEvents = Object.keys(fields)

type Pii = Record<string, string>
type Subject = { user_id?: string; pii: Pii }
const piiFields = { email: (v: string) => address(v) === "email", ip: (v: string) => !!isIP(v), name: (_v: string) => true }
const directPii = (input: unknown): Pii => object(input) ? Object.fromEntries(Object.entries(piiFields).flatMap(([key, allows]) => {
  const value = input[key]
  return text(value) && allows(value) ? [[key, value]] : []
})) : {}
const subject = (pii: Pii, user_id?: string): Subject | null => Object.keys(pii).length ? { pii, user_id } : null
const subjectFields: Partial<Record<AuditEvent, readonly (keyof typeof piiFields)[]>> = {
  "bootstrap-owner": ["email", "name"],
  "member.add": ["email"], "member.remove": ["email"], "member.role": ["email"],
  "invitation.create": ["email"], "invitation.cancel": ["email"],
  "session.end_requested": ["ip"], "session.ended": ["ip"], "session.end_failed": ["ip"],
  "auth.login.failed": ["email", "ip"],
}

/** Storage allowlist, including nested shapes. No arbitrary JSON reaches the durable evidence. */
function prepareAudit(what: string, input: unknown, legacy = false) {
  const known = Object.hasOwn(fields, what)
  const source = object(input) ? input : {}
  // The type checker catches a typo. A name that gets past it leaves an honest, payload-free receipt rather than leaking a caller-controlled action or detail.
  const pii = directPii(legacy ? source : Object.fromEntries((known ? subjectFields[what as AuditEvent] ?? [] : []).map((key) => [key, source[key]])))
  const detail = Object.fromEntries(Object.entries(known ? fields[what as AuditEvent] : { orgId: id, userId: id }).flatMap(([key, check]) => {
    const value = source[key]
    // Never re-emit addresses submitted as an identifier (e.g. a role name or an actor filter).
    // URL fields enforce https: without userinfo via the URL parser, so path segments like /@me stay valid while emails fail.
    if (check !== url && text(value) && address(value)) return []
    const safe = check(value)
    return safe === undefined ? [] : [[key, safe]]
  }))
  const safe = known || legacy ? detail : {}
  return { what: known || (legacy && /^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(what) && isAuditIdentifier(what)) ? what : "audit.unknown",
    detail: safe, subject: subject(pii, id(safe.userId)) }
}

function actorId(raw: string, userId?: string) {
  if (id(userId)) return `user:${userId}`
  if (/^(user|client|system)(?::[A-Za-z0-9_-]+)?$/.test(raw)) return raw
  if (raw === "cli" || raw.startsWith("cli:")) return "system:cli"
  return "unknown"
}

const sidecars = (actor: Subject | null, detail: Subject | null) => Object.entries({ actor, detail }).flatMap(([slot, p]) => p ? [{ slot, ...p }] : [])
const storeSidecars = (audit: string) => `select a.id, p.slot, coalesce(p.user_id, (
    select min(u.id) from "user" u where lower(u.email)=lower(p.pii->>'email') having count(*)=1
  )), p.pii from ${audit} a cross join jsonb_to_recordset($1::jsonb) as p(slot text,user_id text,pii jsonb)`

/** One SQL statement: both the pool and a caller's transaction commit the evidence, its sidecar and its outbox row together. */
const storedOrgPath = async (c: Reader, orgId: unknown) => {
  if (!id(orgId)) return null
  const { rows: [row] } = await c.query<{ path: string[] | null }>(`with recursive up as (
      select o.id, o."parentId" parent, 0 d from organization o where o.id=$1
      union all select p.id, p."parentId", up.d+1 from up join organization p on p.id=up.parent where up.d<8
    ) select array_agg(id order by d desc) path from up`, [orgId])
  return row?.path ?? null
}

/** Migration transaction only: ALTER TABLE on audit_event / acl_audit refuses while a deferred noov_outbox_flush event is pending, so
 *  fire what earlier steps queued (immediate) and go back to deferred (a row trigger stages AFTER its audit_event insert, so the
 *  flush must stay at commit). A no-op on the first migration, before the trigger exists. */
export const FLUSH_OUTBOX_NOW = `do $flush$ begin
  if exists (select 1 from pg_trigger where tgname = 'noov_outbox_flush' and not tgisinternal) then
    set constraints noov_outbox_flush immediate; set constraints noov_outbox_flush deferred;
  end if;
end $flush$;`

/** AUTH-14 A1c (APPROVALS §8.5): the evidence row always commits with the caller's transaction; `outbox` decides whether this
 *  event is also the ONE audit-class outbox row of that transaction. `true` (default): it stages the semantic row, which
 *  claims the raw `audit.<table>.<op>` rows the audited tables' triggers staged before it, back to the previous semantic
 *  event (noov_outbox_flush writes the transaction's rows once, at commit; raw rows staged after the last event stand).
 *  `false` is for a caller on `pool` that is NOT in the transaction that wrote
 *  the audited row (Better Auth's own transaction, a provider hook): the trigger of that transaction already staged its single
 *  row, typed from the row change, so this writes the evidence only and the write is never counted twice. */
export async function writeAudit(c: Reader, actor: string, what: AuditEvent, input: Record<string, unknown>, attribution?: { userId: string; email: string }, outbox = true) {
  const event = prepareAudit(what, input)
  const mcp = actorCtx.getStore()?.mcp
  if (mcp) for (const [key, value] of Object.entries({ mcpClient: id(mcp.client), mcpClientName: verbatim(mcp.name), mcpTool: identifier(mcp.tool) }))
    if (value !== undefined) event.detail[key] = value
  const author = attribution && event.what === what ? subject(directPii({ email: attribution.email }), id(attribution.userId)) : null
  const orgPath = await storedOrgPath(c, event.detail.orgId)
  const row = semanticAuditEvent(event.what, event.detail)
  validateOutboxEvent(row)
  await c.query(`with evidence as (
    insert into acl_audit(actor,what,detail,pii_split,org_path) values($2,$3,$4,true,$5) returning id
  ), sidecar as (
    insert into acl_audit_pii(audit_id,slot,user_id,pii) ${storeSidecars("evidence")} returning audit_id
  ), staged as (
    select public.noov_stage(jsonb_build_object('k','semantic','t',$7::text,'s',$8::text,
      'p',to_jsonb(case when $10::jsonb->>'org_id' is null then $9::text[] else public.noov_org_path($10::jsonb->>'org_id') end),'d',$10::jsonb)) from evidence where $6::boolean
  ) select (select count(*)::int from sidecar) sidecars, (select count(*)::int from staged) staged`,
  [JSON.stringify(sidecars(author, event.subject)), actorId(actor, attribution?.userId), event.what, JSON.stringify(event.detail), orgPath,
    outbox, row.type, row.subject, row.org_path, JSON.stringify(row.data)])
}

/** Called inside the migration transaction, before reinstalling the append-only trigger. */
export async function migrateAudit(c: Reader, backfill: boolean) {
  const first = !(await c.query<{ present: boolean }>(`select to_regclass('public.acl_audit_pii') is not null as present`)).rows[0]!.present
  // A deferred noov_outbox_flush event queued by an earlier step of this migration transaction makes ALTER TABLE refuse.
  await c.query(`${FLUSH_OUTBOX_NOW}
    alter table acl_audit add column if not exists pii_split boolean not null default false;
    create table if not exists acl_audit_pii (
      audit_id bigint not null references acl_audit(id), slot text not null check (slot in ('actor','detail')),
      user_id text, pii jsonb, legal_hold boolean not null default false, primary key (audit_id, slot),
      check (not legal_hold or pii is not null)
    );
    create index if not exists acl_audit_pii_user_idx on acl_audit_pii(user_id) where pii is not null;
    -- Reject old application pods still writing the unsplit shape. Only the schema owner can load a historical copy.
    create or replace function noov_audit_split() returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
    begin
      if not NEW.pii_split and pg_has_role(current_user, (select relowner from pg_class where oid=TG_RELID), 'MEMBER') is not true
        then raise exception 'audit write must use the split format'; end if;
      return NEW;
    end $$;
    drop trigger if exists noov_audit_split on acl_audit;
    create trigger noov_audit_split before insert on acl_audit for each row execute function noov_audit_split();
    -- R-pr85 M2: only the owner (migration role) may change or remove sidecar PII. A trigger, not just the grant: an
    -- older image's grantRuntime re-grants DML on every table it does not know, which would let the runtime role
    -- clear a legal hold or erase without a receipt.
    create or replace function noov_audit_pii_owner() returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
    begin
      if pg_catalog.pg_has_role(current_user, (select c.relowner from pg_catalog.pg_class c where c.oid = TG_RELID), 'MEMBER') is not true
        then raise exception 'only the migration role may change %', TG_TABLE_NAME; end if;
      if TG_OP = 'DELETE' then return OLD; end if;
      return NEW;
    end $$;
    drop trigger if exists noov_audit_pii_owner on acl_audit_pii;
    create trigger noov_audit_pii_owner before update or delete on acl_audit_pii for each row execute function noov_audit_pii_owner();
    drop trigger if exists noov_audit_pii_truncate on acl_audit_pii;
    create trigger noov_audit_pii_truncate before truncate on acl_audit_pii for each statement execute function noov_audit_pii_owner();`)
  if (!first && !backfill) return
  await c.query(`${FLUSH_OUTBOX_NOW} alter table acl_audit disable trigger noov_audit_immutable`)
  // ponytail: bounded batches in one migration transaction; split into a resumable offline backfill if volume outgrows the deploy window.
  let last = "0", rewritten = 0
  for (;;) {
    const { rows } = await c.query<{ id: string; actor: string; what: string; detail: unknown; actor_user_id: string | null }>(
      `select a.id::text, a.actor, a.what, a.detail,
        (select min(u.id) from "user" u where lower(u.email)=lower(a.actor) having count(*)=1) as actor_user_id
       from acl_audit a where a.id>$1 and not a.pii_split order by a.id limit 1000`, [last])
    if (!rows.length) break
    for (const row of rows) {
      const email = text(row.actor) && address(row.actor) === "email" ? row.actor : undefined
      const ip = isIP(row.actor) ? row.actor : undefined
      const author = subject(directPii({ email, ip }), row.actor_user_id ?? undefined)
      const event = prepareAudit(row.what, row.detail, true)
      await c.query(`with evidence as (
        update acl_audit set actor=$3, detail=$4, what=$5, pii_split=true where id=$2 returning id
      ) insert into acl_audit_pii(audit_id,slot,user_id,pii) ${storeSidecars("evidence")}`,
      [JSON.stringify(sidecars(author, event.subject)), row.id, actorId(row.actor, row.actor_user_id ?? undefined), JSON.stringify(event.detail), event.what])
    }
    last = rows.at(-1)!.id
    rewritten += rows.length
  }
  // R-pr85 m5: the one-way rewrite of historical rows leaves an ids-only receipt that dates it.
  if (rewritten) await writeAudit(c, "system:migration", "audit.split", { rows: rewritten })
  await c.query(`${FLUSH_OUTBOX_NOW} alter table acl_audit enable trigger noov_audit_immutable`) // the audit.split receipt above queued a flush
}

const MAX_ERASE_RECEIPT_IDS = 1000

/** Operator DB role only. Tombstone the sidecar, not the immutable row; refuse all erasure if any slot is held. */
export async function eraseAuditPii(c: Reader, userId: string) {
  if (!id(userId)) throw new Error("usage: cli audit erase --user <id>")
  // Same lock order as a writer (acl_audit, then the sidecar), so no deadlock with a concurrent write. The sidecar lock
  // is what serializes this rare command with held-slot changes and new sidecars.
  await c.query(`lock table acl_audit in row exclusive mode`)
  await c.query(`lock table acl_audit_pii in share row exclusive mode`)
  // Linked slots, plus unlinked ones carrying this user's current address: an invitation to someone who was not yet a
  // user is stored unlinked (R-pr85 M1). Residual unlinked slots for a former address or an invitee who never joined
  // are handled by eraseAuditPiiByEmail (`cli audit erase --email <addr>`, see CONSOLE §4.4).
  const subjectSlots = `(user_id=$1 or (user_id is null and lower(pii->>'email')=(select lower(email) from "user" where id=$1)))`
  if ((await c.query(`select 1 from acl_audit_pii where ${subjectSlots} and legal_hold and pii is not null limit 1`, [userId])).rowCount)
    throw new Error("Audit PII is under legal hold")
  const updated = await c.query(`update acl_audit_pii set pii=null where ${subjectSlots} and pii is not null`, [userId])
  // The receipt dates the erasure even when nothing was stored: reads stop naming this person for events at or before it.
  await writeAudit(c, "system:cli", "audit.pii_erased", { userId })
  return updated.rowCount ?? 0
}

/** Operator DB role only. Erase residual unlinked sidecar slots holding an address (former address or non-user invitee). */
export async function eraseAuditPiiByEmail(c: Reader, email: string) {
  if (!emailAddress(email)) throw new Error("usage: cli audit erase --email <addr>")
  await c.query(`lock table acl_audit in row exclusive mode`)
  await c.query(`lock table acl_audit_pii in share row exclusive mode`)
  // Fail closed on any held slot carrying this address, or belonging to a user who currently holds it.
  if ((await c.query(
    `select 1 from acl_audit_pii where (lower(pii->>'email')=lower($1) or user_id in (select id from "user" where lower(email)=lower($1))) and legal_hold and pii is not null limit 1`,
    [email],
  )).rowCount) throw new Error("Audit PII is under legal hold")
  const updated = await c.query<{ audit_id: string }>(
    `update acl_audit_pii set pii=null where user_id is null and lower(pii->>'email')=lower($1) and pii is not null returning audit_id::text`,
    [email],
  )
  const rows = updated.rowCount ?? updated.rows.length
  if (rows) {
    const uniqueIds = [...new Set(updated.rows.map((r) => r.audit_id))]
      .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0))
    const truncated = uniqueIds.length > MAX_ERASE_RECEIPT_IDS
    await writeAudit(c, "system:cli", "audit.pii_erased", {
      scope: "unlinked_email",
      auditIds: truncated ? uniqueIds.slice(0, MAX_ERASE_RECEIPT_IDS) : uniqueIds,
      rows,
      ...(truncated && { truncated: true }),
    })
  }
  return rows
}
