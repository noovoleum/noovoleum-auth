import { constants, createPublicKey, publicEncrypt } from "node:crypto"
import { z } from "zod"
import { platformOrgGrantable } from "../shared/grants.ts"
import { ceiling, ManifestError, replaceCeiling } from "./acl.ts"
import type { Reader } from "./db.ts"
import { addMember, changeMemberRoles, listApps, listAppRoles, PERM, provisionApp, provisionCheck, readApp, readOrg, saveAppRole } from "./engine.ts"
import { byResource } from "./guards.ts"

const refuse = (status: number, code: string): never => { throw new ManifestError(status, code) }
type Tool = { description: string; permission: string; reads?: true; input: z.ZodType<Record<string, unknown>>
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
export const TOOLS: Record<string, Tool> = {
  apps_list: { description: "List the applications registered in Noovoleum Auth.", permission: "auth:app:read", reads: true, input: none, run: (c) => listApps(c) },
  app_get: { description: "Show one registered application.", permission: "auth:app:read", reads: true, input: z.strictObject({ app }),
    run: async (c, _actor, _org, a) => (await c.query(`select 1 from acl_app where app=$1 and client_id is not null`, [a.app])).rowCount ? readApp(c, a.app) : refuse(404, "not_found") },
  app_register: { description: "Register an application. The client secret comes back only encrypted: client_secret_encrypted is base64 RSA-OAEP with SHA-256 under secret_key. Decrypt it on the machine that needs it and never print it.",
    permission: "auth:app:manage",
    input: z.strictObject({ app, audience: z.string().max(2048).describe("The app's own https URL; tokens are issued for it"), redirects: z.array(z.string().max(2048)).max(32).optional().describe("Exact https sign-in callback URLs"),
      registry_url: z.string().max(2048).optional().describe("Where the app publishes its permissions"), secret_key: z.string().max(4096).describe("RSA public key in PEM form, 3072 bits or more. Never send a private key.") }),
    run: async (c, actor, _org, { app: name, secret_key, ...b }) => {
      const key = secretKey(secret_key)
      await provisionCheck(c, name, b)
      const { client_secret, ...out } = await provisionApp(c, actor, name, b)
      return { ...out, client_secret_encrypted: publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(client_secret)).toString("base64") }
    } },
  org_get: { description: "Show the Noovoleum organization and its members (the first 100).", permission: "auth:org:read", reads: true, input: none, run: (c, _actor, org) => readOrg(c, org) },
  allowed_permissions_get: { description: "List the permissions the Noovoleum organization may give out.", permission: "auth:org:read", reads: true, input: none,
    run: async (c, _actor, org) => { const { rows, everything } = await ceiling(org, c); return { everything, permissions: rows.map((r) => `${r.resource}:${r.action}`).sort() } } },
  allowed_permissions_change: { description: "Add or remove app permissions the Noovoleum organization may give out. Everything not named stays. Removing one takes it away from every app role that holds it.",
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
  app_role_save: { description: "Create an app role (version 1), or replace one: send its current version plus 1.", permission: "auth:org:manage",
    input: z.strictObject({ role: roleId, name: z.string().min(1).max(128), permissions: z.array(z.string().max(128)).max(1000).describe("Full names, for example warden:tickets:view"), version: z.int().min(1) }),
    run: (c, actor, org, { role, ...b }) => saveAppRole(c, actor, org, role, b) },
  member_add: { description: "Add an existing user to the Noovoleum organization as a plain member.", permission: "auth:org:manage", input: z.strictObject({ email: z.string().max(254) }),
    run: (c, actor, org, a) => addMember(c, actor, org, { email: a.email, role: "member" }) },
  member_app_roles_change: { description: "Give or take app roles for one member. Only the roles named are changed.", permission: "auth:org:manage",
    input: z.strictObject({ member: id.describe("member_id from org_get"), add: z.array(roleId).max(64).optional(), remove: z.array(roleId).max(64).optional() }),
    run: (c, actor, org, { member, ...b }) => changeMemberRoles(c, actor, org, member, b) },
}
export const adminTool = (name: string) => Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined
