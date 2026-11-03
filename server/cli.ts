// Admin bootstrap. Secrets via env only, never argv.
//   PASSWORD=... cli user <email> <name> [admin]
//   ADMIN_EMAIL=... PASSWORD=... RESOURCE=<audience> cli client <name> <redirect_uri>...   -> {"client_id","client_secret"}
//   cli org <slug> <name> <owner-email> | cli member <org-slug> <email> <role> | cli ceiling <org-slug> <json>
import { getMigrations } from "better-auth/db/migration"
import { auth } from "./auth.ts"
import { pool } from "./db.ts"
import { migrate, loadCatalog, setCeiling } from "./acl.ts"

const [cmd, ...a] = process.argv.slice(2)
const env = process.env
await (await getMigrations(auth.options)).runMigrations()
await migrate()
await loadCatalog()
const one = async (sql: string, v: string) => (await pool.query<{ id: string }>(sql, [v])).rows[0]?.id ?? (() => { throw new Error(`not found: ${v}`) })()
const orgId = (slug: string) => one(`select id from organization where slug = $1`, slug)
const userId = (email: string) => one(`select id from "user" where email = $1`, email)

if (cmd === "user") {
  if (!env.PASSWORD) throw new Error("set PASSWORD env")
  const { user } = await auth.api.createUser({ body: { email: a[0]!, name: a[1]!, password: env.PASSWORD, role: (a[2] ?? "user") as "user" } })
  console.log(user.id)
} else if (cmd === "client") {
  // Clients are owned by a user: act as an admin session. First-party clients skip consent; the secret is shown once.
  const res = await auth.api.signInEmail({ body: { email: env.ADMIN_EMAIL!, password: env.PASSWORD! }, asResponse: true })
  if (!res.ok) throw new Error(`admin sign-in failed: ${res.status}`)
  const headers = new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") })
  const c = await auth.api.adminCreateOAuthClient({ headers, body: {
    client_name: a[0]!, redirect_uris: a.slice(1), post_logout_redirect_uris: a.slice(1).map((u) => new URL("/apps/", u).toString()),
    skip_consent: true, enable_end_session: true, token_endpoint_auth_method: "client_secret_basic",
    grant_types: ["authorization_code", "refresh_token"], ...(env.RESOURCE && { resources: [env.RESOURCE] }),
  } as never }) as { client_id: string; client_secret: string }
  console.log(JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret }))
} else if (cmd === "org") {
  console.log((await auth.api.createOrganization({ body: { slug: a[0]!, name: a[1]!, userId: await userId(a[2]!) } }))?.id)
} else if (cmd === "member") {
  console.log((await auth.api.addMember({ body: { organizationId: await orgId(a[0]!), userId: await userId(a[1]!), role: a[2]! as "member" } }))?.id)
} else if (cmd === "ceiling") {
  await setCeiling(await orgId(a[0]!), JSON.parse(a[1]!), "cli")
  console.log("ok")
} else {
  console.log("commands: user | client | org | member | ceiling")
}
await pool.end()
