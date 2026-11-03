// Seed the hosted demo over HTTP (needs the server running and the users/orgs created by the cli, see deploy-demo.sh).
// Creates Agrinas/Bangchak dynamic roles and assigns them. Idempotent enough for a demo: existing roles are updated.
const B = process.env.AUTH_INTERNAL ?? "http://127.0.0.1:3998", PW = process.env.PASSWORD, ORIGIN = process.env.BETTER_AUTH_URL;
const J = { "content-type": "application/json", origin: ORIGIN };
async function as(email) {
  const r = await fetch(`${B}/api/auth/sign-in/email`, { method: "POST", headers: J, body: JSON.stringify({ email, password: PW }) });
  if (!r.ok) throw new Error(`sign-in ${email}: ${r.status}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return async (path, body) => {
    const x = await fetch(`${B}/api/auth${path}`, { method: body ? "POST" : "GET", headers: { ...J, cookie }, body: body && JSON.stringify(body) });
    const j = await x.json().catch(() => ({}));
    if (!x.ok) throw new Error(`${path}: ${x.status} ${j.message ?? ""}`);
    return j;
  };
}
async function role(call, orgId, name, permission) {
  try { await call("/organization/create-role", { organizationId: orgId, role: name, permission }); }
  catch { await call("/organization/update-role", { organizationId: orgId, roleName: name, data: { permission } }); }
}
async function assign(call, orgId, email, r) {
  const full = await call(`/organization/get-full-organization?organizationId=${orgId}`);
  const m = full.members.find((x) => x.user.email === email);
  await call("/organization/update-member-role", { organizationId: orgId, memberId: m.id, role: r });
}
for (const [owner, slug, roles, members] of [
  ["owner@agrinas.test", "agrinas", {
    site_manager: { "nexus:box": ["read", "command"], "nexus:telemetry": ["read"], "ucoapp:station": ["read"], "wellspring:report": ["read"] },
    logistics: { "warden:run": ["read", "dispatch"], "warden:invoice": ["read"], "nexus:box": ["read"] } },
    [["staff@agrinas.test", "site_manager"]]],
  ["owner@bangchak.test", "bangchak", { viewer: { "nexus:box": ["read"], "wellspring:report": ["read"] } }, []],
]) {
  const call = await as(owner);
  const org = (await call("/organization/list")).find((o) => o.slug === slug);
  for (const [n, p] of Object.entries(roles)) await role(call, org.id, n, p);
  for (const [e, r] of members) await assign(call, org.id, e, r);
  console.log(`seeded ${slug}`);
}
