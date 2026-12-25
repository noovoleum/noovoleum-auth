import { randomBytes, randomUUID } from "node:crypto"
import { z } from "zod"
import { auth } from "./auth.ts"
import { ELEVATION_DECIDE, ELEVATION_REQUEST, pathCeiling, PLATFORM_ROLES, roleTokens } from "./acl.ts"
import { asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { issuer, origin } from "./keys.ts"
import { writeAudit } from "./audit-write.ts"
import { hashSecret } from "./guards.ts"
import { instanceAdminEmail, storedInstanceAdminDomains } from "./instance-admin.ts"

const ownerPermissions = PLATFORM_ROLES.platform_owner!
// The connection catalog rides its own 'sso' acl_app row (orgAccess resolves by app prefix); prepareInstallation's
// fresh-install check must know this seed exactly, or no fresh deployment can ever bootstrap.
const ssoPermissions = ["sso:connection:read", "sso:connection:manage"]
const ssoAudience = `${origin}/sso`
// Decision 1(a): the elevation capabilities are auth-app catalog rows (owner-list seed), optional for a deployment
// whose owner ceiling predates them; no tenant role holds them.
const elevationPermissions = [ELEVATION_REQUEST, ELEVATION_DECIDE]
const emailField = z.string().trim().toLowerCase().max(254).email()
const input = z.strictObject({
  name: z.string().trim().min(1).max(128),
  email: emailField,
  password: z.string(),
})
const tokenField = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const inviteInput = input.omit({ email: true }).extend({ token: tokenField })
const inviteCheck = z.strictObject({ token: tokenField })
export const bootstrapEmail = process.env.BOOTSTRAP_EMAIL ? emailField.parse(process.env.BOOTSTRAP_EMAIL) : undefined
// Separate from Better Auth identifiers; reuse its existing expiring verification storage.
const inviteIdentifier = "noov:bootstrap-owner"
const inviteHash = (token: string, email: string) => hashSecret(JSON.stringify([issuer, email, token]))
export class SetupError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function installTransaction<A>(run: (c: Reader) => Promise<A>) {
  const c = await pool.connect()
  try {
    await c.query("begin isolation level read committed")
    await c.query("set local lock_timeout = '5s'")
    await c.query("set local statement_timeout = '10s'")
    // Same fence as organization/member/user/ceiling writes. Recheck eligibility after taking it.
    if (!(await c.query(`select revision from acl_revision where one for update`)).rowCount) throw new Error("missing ACL revision")
    const result = await run(c)
    await c.query("commit")
    return result
  } catch (error) {
    await c.query("rollback").catch(() => {})
    throw error
  } finally { c.release() }
}

// Schema provisioning only. The HTTP runtime cannot write the platform pin.
export async function prepareInstallation() {
  await installTransaction(async (c) => {
    if ((await c.query(`select 1 from noov_platform where one`)).rowCount) return
    const populated = () => new Error("existing installation has no platform pin; restore the original pin before setup")
    // Run after schema/catalog creation, before seeding OAuth resources or signing keys.
    // Everything except the revision and schema-version singletons, system catalog and its insert audit must be empty.
    if ((await c.query(`select 1 where
      exists (select 1 from acl_app where not (((app = 'auth' and audience = $1) or (app = 'sso' and audience = $3))
        and client_id is null and manifest is null and launch_url is null and registry_url is null and
        registry_hash is null and registry_fetched_at is null)) or
      exists (select 1 from acl_permission where not ((app = 'auth' and resource||':'||action = any($2))
        or (app = 'sso' and resource||':'||action = any($4)))) or
      exists (select 1 from audit_event where tbl not in ('acl_app','acl_permission') or op <> 'INSERT' or row_id not in ('auth','sso')) or
      exists (select 1 from event_outbox where (
        class = 'audit' and data->>'operation' = 'insert' and data->>'row_id' in ('auth','sso') and data ? 'audit_event_id' and (
          (type = 'audit.acl_app.insert' and data->>'table' = 'acl_app') or
          (type = 'audit.acl_permission.insert' and data->>'table' = 'acl_permission')
        )
      ) is not true)`,
      [origin, ownerPermissions, ssoAudience, ssoPermissions])).rowCount) throw populated()
    const { rows: tables } = await c.query<{ relation: string }>(`select format('%I.%I',schemaname,tablename) as relation
      from pg_tables where schemaname='public' and tablename not in ('acl_revision','noov_schema_version','instance_admin_domain','acl_app','acl_app_uri','acl_permission','audit_event','event_outbox')`)
    for (const { relation } of tables) {
      if ((await c.query(`select 1 from ${relation} limit 1`)).rowCount) throw populated()
    }
    const orgId = randomUUID()
    await c.query(`insert into organization(id,name,slug,"createdAt",kind,status) values($1,'Noovoleum','noovoleum',now(),'platform','active')`, [orgId])
    await c.query(`insert into noov_platform(one,org_id) values(true,$1)`, [orgId])
    await c.query(`insert into acl_org_ceiling(org_id,resource,action)
      select $1,resource,action from acl_permission where app='auth' and resource||':'||action=any($2)`, [orgId, ownerPermissions])
    const coverage = new Set(await pathCeiling([orgId], "auth", c))
    // The fresh ceiling is seeded from the auth catalog's owner list, the elevation capabilities included.
    if (!ownerPermissions.every((p) => coverage.has(p))) throw new Error("incomplete system permission catalog")
  })
}

async function setupPlatform(c: Reader) {
  const { rows: [pin] } = await c.query<{ id: string; name: string }>(`
    select o.id,o.name from noov_platform p join organization o on o.id=p.org_id
    where p.one and o.kind='platform' and o.status='active' and o."parentId" is null
      and not exists (select 1 from acl_audit where what='bootstrap-owner')`)
  if (!pin) return null
  const { rows } = await c.query<{ role: string }>(`
    select role from member where "organizationId"=$1 and strpos(role, 'platform_owner') > 0`, [pin.id])
  return rows.some(({ role }) => roleTokens(role).some((r) => r === "platform_owner")) ? null : pin
}

async function hasOwnerCeiling(id: string, c: Reader) {
  const effective = new Set(await pathCeiling([id], "auth", c))
  // Developer reads and the elevation capabilities are optional for setup; preserve an existing owner ceiling on upgrade.
  return ownerPermissions.every((p) => PLATFORM_ROLES.platform_developer!.includes(p) || elevationPermissions.includes(p) || effective.has(p))
}

export const setupStatus = () => readSnapshot(setupPlatform)
export const publicSetupStatus = () => readSnapshot(async (c) => {
  const pin = await setupPlatform(c)
  return pin && await hasOwnerCeiling(pin.id, c) ? pin : null
})

/** The first owner is an instance admin like any other (CONSOLE §0.4). */
async function requireListedEmail(c: Reader, email: string) {
  if (!await instanceAdminEmail(email, c)) throw new SetupError(400, `Use an address on ${(await storedInstanceAdminDomains(c)).join(" or ")}. Only those can be instance admins.`)
}
async function findInvite(c: Reader, token: string, email: string) {
  return (await c.query<{ id: string }>(`select id from verification where identifier=$1 and value=$2 and "expiresAt">clock_timestamp()`,
    [inviteIdentifier, inviteHash(token, email)])).rows[0]
}

export async function checkOwnerInvite(body: unknown) {
  const parsed = inviteCheck.safeParse(body), email = bootstrapEmail
  if (!email || !parsed.success) return null
  return readSnapshot(async (c) => {
    const pin = await setupPlatform(c)
    return pin && await hasOwnerCeiling(pin.id, c) && await findInvite(c, parsed.data.token, email) ? { email } : null
  })
}

export async function sendOwnerInvite(send: (email: string, link: string) => Promise<void>) {
  const email = bootstrapEmail
  if (!email) throw new SetupError(400, "Configure BOOTSTRAP_EMAIL before sending a setup link.")
  const url = new URL("/setup", origin)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    throw new SetupError(400, "First-time setup requires an HTTPS issuer.")
  await installTransaction(async (c) => {
    const pin = await setupPlatform(c)
    if (!pin) throw new SetupError(404, "First-time setup is not available.")
    if (!await hasOwnerCeiling(pin.id, c)) throw new SetupError(409, "The platform permission ceiling must allow every required setup capability.")
    await requireListedEmail(c, email)
    if ((await c.query(`select 1 from "user" where lower(email)=$1`, [email])).rowCount)
      throw new SetupError(409, "BOOTSTRAP_EMAIL must be unused in Auth.")
    const token = randomBytes(32).toString("base64url")
    url.hash = new URLSearchParams({ token }).toString()
    await c.query(`delete from verification where identifier=$1`, [inviteIdentifier])
    await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt")
      values($1,$2,$3,clock_timestamp()+interval '30 minutes',now(),now())`, [randomUUID(),inviteIdentifier,inviteHash(token,email)])
    // ponytail: one bounded SES call under the existing ACL lock. Split issuance/transport only if operator sends become frequent.
    await send(email, url.href)
  })
}

export async function createFirstOwner(body: unknown, invited = false) {
  const parsed = (invited ? inviteInput : input).safeParse(body)
  // Misses must never take the shared ACL write lock. Recheck under the lock before consuming.
  if (invited && !await checkOwnerInvite(body && typeof body === "object" && "token" in body ? { token: body.token } : null))
    throw new SetupError(404, "This setup link is invalid or expired.")
  if (!parsed.success) throw new SetupError(400, invited ? "Enter a name and password." : "Enter a name, valid email address, and password.")
  const { name, password } = parsed.data
  const email = "email" in parsed.data ? parsed.data.email : bootstrapEmail!
  const credential = (await auth.$context).password
  if (password.length < credential.config.minPasswordLength || password.length > credential.config.maxPasswordLength)
    throw new SetupError(400, `Use ${credential.config.minPasswordLength}–${credential.config.maxPasswordLength} characters for the password.`)
  return asActor({ actor: "system:installation", op: "setup.create-owner" }, () => installTransaction(async (c) => {
    const pin = await setupPlatform(c)
    if (!pin) throw new SetupError(404, "First-time setup is not available.")
    if (!await hasOwnerCeiling(pin.id, c)) throw new SetupError(409, "The platform permission ceiling must allow every required setup capability.")
    await requireListedEmail(c, email)
    if ((await c.query(`select 1 from "user" where lower(email)=$1`, [email])).rowCount)
      throw new SetupError(409, "That email is already in use. Use a separate local account.")
    if ("token" in parsed.data) {
      const invite = await findInvite(c, parsed.data.token, email)
      if (!invite || !(await c.query(`delete from verification where id=$1 and "expiresAt">clock_timestamp()`, [invite.id])).rowCount)
        throw new SetupError(404, "This setup link is invalid or expired.")
    }
    const userId = randomUUID(), hash = await credential.hash(password)
    // Verified by the emailed link, or vouched for by the operator: the other form is only on the host's loopback listener.
    await c.query(`insert into "user"(id,name,email,"emailVerified","createdAt","updatedAt",role) values($1,$2,$3,true,now(),now(),'user')`, [userId,name,email])
    await c.query(`insert into account(id,"accountId","providerId","userId",password,"createdAt","updatedAt") values($1,$2,'credential',$2,$3,now(),now())`, [randomUUID(),userId,hash])
    await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(),pin.id,userId])
    await writeAudit(c, "system:installation", "bootstrap-owner", { orgId: pin.id, userId, email, name })
  }))
}
