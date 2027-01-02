import { createHash, constants, createPublicKey, publicEncrypt } from "node:crypto"
import { z } from "zod"
import { platformOrgGrantable, TEMPLATE_MAX, type AdminChange } from "../shared/grants.ts"
import { platformOrgId, ceiling, ManifestError, replaceCeiling } from "./acl.ts"
import { confirmationRoute } from "./confirmation.ts"
import type { Reader } from "./db.ts"
import { appDisplayName, changeApp, checkedIcon, addMember, changeMemberRoles, listApps, listAppRoles, PERM, provisionApp, provisionCheck, readApp, readOrg, saveAppRole } from "./engine.ts"
import { byResource } from "./guards.ts"

const refuse = (status: number, code: string): never => { throw new ManifestError(status, code) }
type Tool = { route?: string; description: string; permission: string; reads?: true; input: z.ZodObject
  run: (c: Reader, actor: string, org: string, a: any) => Promise<unknown> }
const none = z.strictObject({})
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const app = z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/), roleId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)

/** The caller's public key, checked before the transaction. A private key is refused: it must never be sent here. */
const secretKey = (pem: string) => {
  const m = pem.length <= 4096 && /^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(pem)
  let key: ReturnType<typeof createPublicKey> | undefined
  if (m) try { key = createPublicKey(pem) } catch { /* refused below */ }
  const d = key?.asymmetricKeyDetails
  return key?.asymmetricKeyType === "rsa" && d!.modulusLength! >= 3072 && d!.modulusLength! <= 8192 && d!.publicExponent === 65537n ? key : refuse(400, "invalid_secret_key")
}

/** Every tool acts on the platform organization. The functions are the console's own (rule 9); what they leave to their
 *  caller is done here: the shape of each ID, the permission, and that an app exists. */
const tools = {
  apps_list: { description: "List the applications registered in Noovoleum Auth.", permission: "auth:app:read", reads: true, input: none, run: (c) => listApps(c) },
  app_get: { description: "Show one registered application.", permission: "auth:app:read", reads: true, input: z.strictObject({ app }),
    run: async (c, _actor, _org, a) => (await c.query(`select 1 from acl_app where app=$1 and client_id is not null`, [a.app])).rowCount ? readApp(c, a.app) : refuse(404, "not_found") },
  app_register: { route: "POST /v1/engine/apps/:app", description: "Register an application. The client secret comes back only encrypted: client_secret_encrypted is base64 RSA-OAEP with SHA-256 under secret_key. Decrypt it on the machine that needs it and never print it.",
    permission: "auth:app:manage",
    input: z.strictObject({ app, audience: z.string().max(2048).describe("The app's own https URL; tokens are issued for it"), redirects: z.array(z.string().max(2048)).max(32).optional().describe("Exact https sign-in callback URLs"),
      registry_url: z.string().max(2048).optional().describe("Where the app publishes its permissions"), secret_key: z.string().max(4096).describe("RSA public key in PEM form, 3072 bits or more. Use a new pair for each request. Never send the private key; delete it after decryption.") }),
    run: async (c, actor, _org, { app: name, secret_key, ...b }) => {
      const key = secretKey(secret_key)
      const { client_secret, ...out } = await provisionApp(c, actor, name, b)
      return { ...out, client_secret_encrypted: publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(client_secret)).toString("base64") }
    } },
  app_change: { route: "PATCH /v1/engine/apps/:app", description: "Change the name or PNG icon shown for an application. Send null to reset either override.", permission: "auth:app:manage",
    input: z.strictObject({ app, display_name: z.string().max(100).nullable().optional(), icon: z.string().describe("Base64 PNG, up to 40 KiB decoded").nullable().optional() })
      .refine((a) => a.display_name !== undefined || a.icon !== undefined),
    run: (c, actor, _org, a) => changeApp(c, actor, a.app, { display_name: a.display_name, icon: a.icon == null ? a.icon : Buffer.from(a.icon, "base64") }) },
  app_disable: { route: "PATCH /v1/engine/apps/:app", description: "Switch an application off or back on.", permission: "auth:app:manage",
    input: z.strictObject({ app, disabled: z.boolean() }), run: (c, actor, _org, a) => changeApp(c, actor, a.app, { disabled: a.disabled }) },
  org_get: { description: "Show the Noovoleum organization and its members (the first 100).", permission: "auth:org:read", reads: true, input: none, run: (c, _actor, org) => readOrg(c, org) },
  allowed_permissions_get: { description: "List the permissions the Noovoleum organization may give out.", permission: "auth:org:read", reads: true, input: none,
    run: async (c, _actor, org) => { const { rows, everything } = await ceiling(org, c); return { everything, permissions: rows.map((r) => `${r.resource}:${r.action}`).sort() } } },
  allowed_permissions_change: { route: "PUT /v1/orgs/:orgId/ceiling", description: "Add or remove app permissions the Noovoleum organization may give out. Everything not named stays. Removing one takes it away from every app role that holds it.",
    permission: "auth:org.ceiling:manage",
    input: z.strictObject({ add: z.array(z.string().max(128)).max(200).optional(), remove: z.array(z.string().max(128)).max(200).optional() }),
    run: async (c, actor, org, { add = [], remove = [] }: { add?: string[]; remove?: string[] }) => {
      // Exact app permissions only. Auth's own could lock out everyone who runs it, so they are not reachable from here.
      if (!(add.length + remove.length) || add.some((p) => remove.includes(p)) || ![...add, ...remove].every((p) => PERM.test(p) && platformOrgGrantable(p))) return refuse(400, "invalid_permission")
      const { rows, everything } = await ceiling(org, c)
      if (everything) return { changed: false, everything: true, note: "This organization already allows every permission. Nothing was changed." }
      const before = new Set(rows.map((r) => `${r.resource}:${r.action}`)), after = new Set([...before, ...add].filter((p) => !remove.includes(p)))
      const changed = after.size !== before.size || [...after].some((p) => !before.has(p))
      if (changed) await replaceCeiling(c, org, byResource(after), `user:${actor}`)
      const now = await ceiling(org, c)
      return { changed, everything: false, still_allowed_by_wildcard: remove.filter((p) => now.allowed(p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1))) }
    } },
  app_roles_list: { description: "List the app roles of the Noovoleum organization, with their permissions, version and members.", permission: "auth:org:manage", reads: true, input: none,
    run: (c, actor, org) => listAppRoles(c, actor, org) },
  app_role_save: { route: "PUT /v1/engine/orgs/:org/templates/:id", description: "Create an app role (version 1), or replace one: send its current version plus 1.", permission: "auth:org:manage",
    input: z.strictObject({ role: roleId, name: z.string().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u), permissions: z.array(z.string().max(128)).max(TEMPLATE_MAX).describe("Full permission names"), version: z.int().min(1) }),
    run: (c, actor, org, { role, ...b }) => saveAppRole(c, actor, org, role, b) },
  member_add: { route: "POST /v1/engine/orgs/:org/members", description: "Add an existing user to the Noovoleum organization as a plain member.", permission: "auth:org:manage", input: z.strictObject({ email: z.string().max(254) }),
    run: (c, actor, org, a) => addMember(c, actor, org, { email: a.email, role: "member" }) },
  member_app_roles_change: { route: "PATCH /v1/engine/orgs/:org/members/:member/roles", description: "Give or take app roles for one member. Only the roles named are changed.", permission: "auth:org:manage",
    input: z.strictObject({ member: id.describe("member_id from org_get"), add: z.array(roleId).max(64).optional(), remove: z.array(roleId).max(64).optional() }),
    run: (c, actor, org, { member, ...b }) => changeMemberRoles(c, actor, org, member, b) },
} satisfies Record<string, Tool>
type Change = { [K in keyof typeof tools]: typeof tools[K] extends { reads: true } ? never : K }[keyof typeof tools]
// The console explains every change: one that is missing in the shared list, or left over there, fails the type check.
true satisfies [Change, AdminChange] extends [AdminChange, Change] ? true : false
export const TOOLS: Record<string, Tool> = tools
export const adminTool = (name: string) => Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined
export const keyHash = (pem: string) => createHash("sha256").update(secretKey(pem).export({ type: "spki", format: "der" })).digest("hex")

/** Normalize media before entering the transaction. Stored bytes are the only bytes the approver sees or installs. */
export function prepareAdmin(name: string, args: Record<string, unknown>) {
  if (name === "app_register") keyHash(String(args.secret_key))
  if (name !== "app_change") return
  if (args.display_name !== undefined) args.display_name = appDisplayName(args.display_name)
  if (typeof args.icon === "string") {
    const png = Buffer.from(args.icon, "base64")
    if (png.length > 40 * 1024 || png.toString("base64") !== args.icon) return refuse(400, "invalid_icon")
    args.icon = checkedIcon(png).toString("base64")
  }
}

/** Look up the console rule, including its body-dependent branches. No implicit write route. */
export function proofFor(t: Tool, args: Record<string, unknown>) {
  if (t.reads) return "plain"
  const { app: _, icon, ...body } = args
  const route = t === TOOLS.app_change && body.display_name === undefined ? `${icon === null ? "DELETE" : "PUT"} /v1/engine/apps/:app/icon` : t.route
  const [method, path] = route?.split(" ") ?? []
  const rule = method && path && confirmationRoute(method, path, body)?.rule
  if (rule === "session" || rule === "plain") return "plain"
  return rule === "window" ? rule : refuse(409, "unknown_tool")
}

/** Only facts relevant to the requested change. Deterministic order matters: these bytes are checked again before execution. */
export async function describeChange(c: Reader, tool: string, a: any) {
  const org = await platformOrgId(c) ?? refuse(503, "unavailable")
  if (adminTool(tool)?.reads) return { org }
  if (tool === "app_register") {
    if (a.app === "sso") return refuse(400, "invalid_app")
    const { aud, rs, source } = await provisionCheck(c, a.app, a)
    return { org, audience: aud, redirects: rs, registry: source }
  }
  if (tool === "app_change" || tool === "app_disable") {
    if (a.app === "auth" || a.app === "sso") return refuse(400, "invalid_app")
    const { rows: [app] } = await c.query(`select a.app,a.client_id,coalesce(a.display_name_override,a.manifest->>'display_name',a.app) name,
      coalesce(a.manifest->>'display_name',a.app) original_name, a.display_name_override, cl.disabled, encode(sha256(a.icon_png),'hex') icon_hash,
      encode(a.icon_png,'base64') icon from acl_app a join "oauthClient" cl on cl."clientId"=a.client_id where a.app=$1`, [a.app])
    if (!app) return refuse(404, "not_found")
    return { org, app }
  }
  const { add = [], remove = [] } = a as { add?: string[]; remove?: string[] }
  const named = [...add, ...remove]
  if (tool === "allowed_permissions_change" && (!named.length || add.some((p) => remove.includes(p)) || !named.every((p) => PERM.test(p) && platformOrgGrantable(p)))) return refuse(400, "invalid_permission")
  if (tool === "member_app_roles_change" && (!named.length || add.some((p) => remove.includes(p)))) return refuse(400, "invalid_request")
  if (tool === "app_role_save" && !a.permissions.every((p: string) => PERM.test(p) && platformOrgGrantable(p))) return refuse(400, "invalid_template")
  // Only a change to a role itself moves its other holders, so only then are they, and their number, part of what is sealed;
  // giving a role to one member seals that member and the role as it stands.
  const holders = tool !== "member_app_roles_change"
  const roles = (await c.query<{ id: string; permissions: string[] }>(`select t.id,t.uid,t.name,t.version,t.permissions${holders ? ",(select count(*)::int from acl_attachment where org_id=t.org_id and template_id=t.id) members" : ""}
    from acl_template t where t.org_id=$1 and (t.id=any($2) or t.permissions ?| $3) order by t.id`,
  [org, tool === "app_role_save" ? [a.role] : tool === "member_app_roles_change" ? named : [], tool === "allowed_permissions_change" ? named : []])).rows
  if (tool === "member_app_roles_change" && add.some((id) => !roles.some((r) => r.id === id))) return refuse(400, "invalid_role")
  const people = (await c.query(`select u.id,u.name,u.email,m.id member,u.deleted_at is null and (not coalesce(u.banned,false) or coalesce(u."banExpires"<=now(),false)) active,
      array(select template_id from acl_attachment where member_id=m.id and template_id=any($4) order by template_id) roles
    from "user" u left join member m on m."userId"=u.id and m."organizationId"=$1
    where lower(u.email)=$2 or m.id=$3${holders ? " or exists(select 1 from acl_attachment where member_id=m.id and template_id=any($4))" : ""} order by u.id,m.id`,
  [org, a.email?.trim().toLowerCase(), a.member, roles.map((r) => r.id)])).rows
  if (tool === "member_add" && people.length > 1) return refuse(409, "ambiguous_user")
  if (tool === "member_add" && !people.length) return refuse(404, "user_not_found")
  if (tool === "member_app_roles_change" && !people.some((p) => p.member === a.member)) return refuse(404, "not_found")
  const permissions = [...new Set<string>([...roles.flatMap((r) => r.permissions), ...(a.permissions ?? []), ...(tool === "allowed_permissions_change" ? named : [])])].sort()
  const limit = await ceiling(org, c)
  const catalog = (await c.query<{ permission: string }>(`select resource||':'||action permission from acl_permission where resource||':'||action=any($1) order by 1`, [permissions])).rows.map((r) => r.permission)
  const apps = (await c.query(`select a.app,coalesce(a.display_name_override,a.manifest->>'display_name',a.app) name,
      encode(sha256(a.icon_png),'hex') icon_hash,cl.disabled from acl_app a left join "oauthClient" cl on cl."clientId"=a.client_id
      where a.app=any($1) order by a.app`, [permissions.map((p) => p.split(":")[0])])).rows
  // Taking away an exact entry changes nothing while a wildcard entry covers it: that has to be said before the yes, not after.
  const covered = (p: string) => { const at = p.lastIndexOf(":"), resource = p.slice(0, at), action = p.slice(at + 1)
    return limit.rows.some((r) => (r.resource === "*" || r.action === "*") && (r.resource === "*" || r.resource === resource) && (r.action === "*" || r.action === action)) }
  return { org, people, roles, apps, catalog, allowed: permissions.filter(limit.allowsPermission), everything: limit.everything,
    ...(tool === "allowed_permissions_change" && { still_allowed: remove.filter(covered) }) }
}
