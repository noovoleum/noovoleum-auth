// Admin bootstrap. Usage:
//   PASSWORD=... node cli.mjs user <email> <name> [admin]
//   ADMIN_EMAIL=... PASSWORD=... [RESOURCE=https://api.svc] node cli.mjs client <name> <redirect_uri> [more...]
//   node cli.mjs org <slug> <name> <owner-email>
//   node cli.mjs member <org-slug> <email> <role>
//   node cli.mjs ceiling <org-slug> <json>
import { getMigrations } from "better-auth/db/migration";
import { auth, pool } from "./auth.mjs";
import { migrate, loadCatalog, setCeiling } from "./acl.mjs";

const [cmd, ...a] = process.argv.slice(2);
await (await getMigrations(auth.options)).runMigrations();
await migrate();
await loadCatalog();

if (cmd === "user") {
  if (!process.env.PASSWORD) throw new Error("set PASSWORD env (never pass it as an argument)");
  const { user } = await auth.api.createUser({ body: { email: a[0], name: a[1], password: process.env.PASSWORD, role: a[2] ?? "user" } });
  console.log(user.id);
} else if (cmd === "client") {
  // Clients are owned by a user, so act as an admin session. First-party clients skip consent; secret is shown once.
  const res = await auth.api.signInEmail({ body: { email: process.env.ADMIN_EMAIL, password: process.env.PASSWORD }, asResponse: true });
  if (!res.ok) throw new Error(`admin sign-in failed: ${res.status}`);
  const headers = new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
  console.log(await auth.api.adminCreateOAuthClient({ headers, body: {
    client_name: a[0], redirect_uris: a.slice(1), skip_consent: true, enable_end_session: true,
    token_endpoint_auth_method: "client_secret_basic", grant_types: ["authorization_code", "refresh_token"],
    ...(process.env.RESOURCE && { resources: [process.env.RESOURCE] }), // API audience for JWT access tokens
  } }));
} else if (cmd === "org") {
  const { rows: [owner] } = await pool.query(`select id from "user" where email = $1`, [a[2]]);
  if (!owner) throw new Error(`no user ${a[2]}`);
  console.log(await auth.api.createOrganization({ body: { slug: a[0], name: a[1], userId: owner.id } }));
} else if (cmd === "member") {
  // node cli.mjs member <org-slug> <email> <role>
  const { rows: [o] } = await pool.query(`select id from organization where slug = $1`, [a[0]]);
  const { rows: [u] } = await pool.query(`select id from "user" where email = $1`, [a[1]]);
  if (!o || !u) throw new Error("no such org or user");
  console.log((await auth.api.addMember({ body: { organizationId: o.id, userId: u.id, role: a[2] } })).id);
} else if (cmd === "ceiling") {
  // node cli.mjs ceiling <org-slug> '{"nexus:box":["read"]}'   ('{"*":["*"]}' = everything, for the Noovoleum org)
  const { rows: [o] } = await pool.query(`select id from organization where slug = $1`, [a[0]]);
  if (!o) throw new Error(`no org ${a[0]}`);
  await setCeiling(o.id, JSON.parse(a[1]), "cli");
  console.log("ok");
} else {
  console.log("commands: user | client | org | member | ceiling");
}
await pool.end();
