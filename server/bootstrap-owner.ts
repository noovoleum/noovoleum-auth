import { randomUUID, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { auth } from "./auth.ts"
import { pathCeiling, PLATFORM_ROLES } from "./acl.ts"
import { asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { origin } from "./keys.ts"

const key = process.env.BOOTSTRAP_SETUP_KEY
const keyFormat = /^[a-f0-9]{64}$/
if (key && !keyFormat.test(key)) throw new Error("BOOTSTRAP_SETUP_KEY must be 32 random bytes encoded as lowercase hex")
export const setupEnabled = !!key
export function validSetupKey(value: string | undefined) {
  return !!key && !!value && keyFormat.test(value) && timingSafeEqual(Buffer.from(key, "hex"), Buffer.from(value, "hex"))
}

const ownerPermissions = PLATFORM_ROLES.platform_owner!
const input = z.strictObject({
  name: z.string().trim().min(1).max(128),
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string(),
})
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
  if (!setupEnabled) return
  await installTransaction(async (c) => {
    if ((await c.query(`select 1 from noov_platform where one`)).rowCount) return
    const populated = () => new Error("existing installation has no platform pin; restore the original pin before setup")
    // Run after schema/catalog creation, before seeding OAuth resources or signing keys.
    // Everything except the revision singleton, system catalog and its insert audit must be empty.
    if ((await c.query(`select 1 where
      exists (select 1 from acl_app where app <> 'auth' or audience <> $1 or
        client_id is not null or manifest is not null or launch_url is not null or registry_url is not null or
        registry_hash is not null or registry_fetched_at is not null) or
      exists (select 1 from acl_permission where app <> 'auth' or not (resource||':'||action=any($2))) or
      exists (select 1 from audit_event where tbl not in ('acl_app','acl_permission') or op <> 'INSERT' or row_id is distinct from 'auth')`,
      [origin, ownerPermissions])).rowCount) throw populated()
    const { rows: tables } = await c.query<{ relation: string }>(`select format('%I.%I',schemaname,tablename) as relation
      from pg_tables where schemaname='public' and tablename not in ('acl_revision','acl_app','acl_permission','audit_event')`)
    for (const { relation } of tables) {
      if ((await c.query(`select 1 from ${relation} limit 1`)).rowCount) throw populated()
    }
    const orgId = randomUUID()
    await c.query(`insert into organization(id,name,slug,"createdAt",kind,status) values($1,'Noovoleum','noovoleum',now(),'platform','active')`, [orgId])
    await c.query(`insert into noov_platform(one,org_id) values(true,$1)`, [orgId])
    await c.query(`insert into acl_org_ceiling(org_id,resource,action)
      select $1,resource,action from acl_permission where app='auth' and resource||':'||action=any($2)`, [orgId, ownerPermissions])
    const coverage = new Set(await pathCeiling([orgId], "auth", c))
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
  return rows.some(({ role }) => role.split(",").some((r) => r.trim() === "platform_owner")) ? null : pin
}

export const setupStatus = () => readSnapshot(setupPlatform)

export async function createFirstOwner(proof: string | undefined, body: unknown) {
  if (!validSetupKey(proof)) throw new SetupError(403, "Invalid installation key.")
  const parsed = input.safeParse(body)
  if (!parsed.success) throw new SetupError(400, "Enter a name, valid email address, and password.")
  const { name, email, password } = parsed.data
  const credential = (await auth.$context).password
  if (password.length < credential.config.minPasswordLength || password.length > credential.config.maxPasswordLength)
    throw new SetupError(400, `Use ${credential.config.minPasswordLength}–${credential.config.maxPasswordLength} characters for the password.`)
  return asActor({ actor: "system:installation", op: "setup.create-owner" }, () => installTransaction(async (c) => {
    const pin = await setupPlatform(c)
    if (!pin) throw new SetupError(404, "First-time setup is not available.")
    const effective = new Set(await pathCeiling([pin.id], "auth", c))
    if (!ownerPermissions.every((p) => effective.has(p))) throw new SetupError(409, "The platform permission ceiling must allow every owner capability.")
    if ((await c.query(`select 1 from "user" where lower(email)=$1`, [email])).rowCount)
      throw new SetupError(409, "That email is already in use. Use a separate local account.")
    const userId = randomUUID(), hash = await credential.hash(password)
    await c.query(`insert into "user"(id,name,email,"emailVerified","createdAt","updatedAt",role) values($1,$2,$3,false,now(),now(),'user')`, [userId,name,email])
    await c.query(`insert into account(id,"accountId","providerId","userId",password,"createdAt","updatedAt") values($1,$2,'credential',$2,$3,now(),now())`, [randomUUID(),userId,hash])
    await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,'platform_owner',now())`, [randomUUID(),pin.id,userId])
    await c.query(`insert into acl_audit(actor,what,detail) values('system:installation','bootstrap-owner',$1)`, [JSON.stringify({orgId: pin.id,userId})])
  }))
}
