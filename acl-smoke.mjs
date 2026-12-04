// ACL spike check against a running server. Setup is done by acl-smoke.sh.
// Proves: runtime app registration, per-org dynamic roles, org ceiling, permissions in the access token, live role edits.
import crypto from "node:crypto";
const B = process.env.AUTH_URL ?? "http://localhost:3999", [cid, cs] = process.argv.slice(2), AUD = "http://localhost:4000";
// §8.0/§8.1: the app's own client (from `cli app create`) gets a machine token for the registration audience.
const machine = async () => (await (await fetch(`${B}/api/auth/oauth2/token`, { method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${cid}:${cs}`).toString("base64") },
  body: new URLSearchParams({ grant_type: "client_credentials", scope: "apps:register", resource: `${B}/v1/apps` }) })).json()).access_token;
let fail = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name} ${extra}`); if (!ok) fail++; };
const J = { "content-type": "application/json", origin: B };
async function signIn(email, password) {
  const r = await fetch(`${B}/api/auth/sign-in/email`, { method: "POST", headers: J, body: JSON.stringify({ email, password }) });
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}
const call = (cookie, path, body) => fetch(`${B}${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...J, cookie }, body: body && JSON.stringify(body) });
const PW = "correct-horse-battery";

// 1. app registration needs the app's machine token, then lands in the catalog with no restart
let r = await fetch(`${B}/v1/apps/nexus`, { method: "PUT", headers: J, body: JSON.stringify({ permissions: {} }) });
check("register without token -> 401", r.status === 401, r.status);
const mt = await machine();
let version = 0;
const reg = async (permissions, confirm_removals) => {
  const headers = { ...J, authorization: `Bearer ${mt}` };
  const current = await fetch(`${B}/v1/apps/nexus`, { headers });
  return fetch(`${B}/v1/apps/nexus`, { method: "PUT", headers: { ...headers,
    ...(current.ok ? { "if-match": current.headers.get("etag") } : { "if-none-match": "*" }) },
    body: JSON.stringify({ manifest_version: ++version, display_name: "Nexus", permissions: Object.fromEntries(Object.entries(permissions).map(([r, actions]) => [r, { actions }])), ...(confirm_removals && { confirm_removals }) }) });
};
r = await reg({ box: ["read", "command"], firmware: ["deploy"] });
check("register nexus -> 200", r.status === 200, JSON.stringify(await r.json()));
r = await reg({ "Box!": ["read"] }); check("bad permission name -> 400", r.status === 400, r.status);
r = await reg({ box: ["read", "command"], firmware: ["deploy"] }); // idempotent re-register

const owner = await signIn("owner@agrinas.test", PW);
const orgs = await (await call(owner, "/api/auth/organization/list")).json();
const agr = orgs.find((o) => o.slug === "agrinas").id;

// 2. partner owner creates a role at runtime from the registered catalog
r = await call(owner, "/api/auth/organization/create-role", { organizationId: agr, role: "site_manager", permission: { "nexus:box": ["read"] } });
check("owner creates site_manager -> 200", r.status === 200, r.status);
r = await call(owner, "/api/auth/organization/create-role", { organizationId: agr, role: "fw", permission: { "nexus:firmware": ["deploy"] } });
check("role outside org ceiling -> 403", r.status === 403, `${r.status} ${(await r.json()).message}`);
r = await call(owner, "/api/auth/organization/create-role", { organizationId: agr, role: "ghost", permission: { "nexus:ghost": ["x"] } });
check("unregistered permission -> 400", r.status === 400, r.status);
r = await fetch(`${B}/v1/orgs/${agr}/ceiling`, { method: "PUT", headers: { ...J, cookie: owner }, body: JSON.stringify({ permissions: { "*": ["*"] } }) });
check("partner owner cannot raise own ceiling -> 403", r.status === 403, r.status);

// 3. assign the dynamic role to a member
const full = await (await call(owner, `/api/auth/organization/get-full-organization?organizationId=${agr}`)).json();
const staff = full.members.find((m) => m.user.email === "staff@agrinas.test");
r = await call(owner, "/api/auth/organization/update-member-role", { organizationId: agr, memberId: staff.id, role: "site_manager" });
check("assign site_manager -> 200", r.status === 200, r.status);

// 4. staff logs into nexus over OAuth; token carries permissions for nexus only, capped by the ceiling
const verifier = crypto.randomBytes(32).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const qs = new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: "https://nexus.test/cb", scope: "openid profile email offline_access", state: "s", code_challenge: challenge, code_challenge_method: "S256", resource: AUD });
r = await fetch(`${B}/api/auth/oauth2/authorize?${qs}`, { redirect: "manual", headers: { accept: "text/html" } });
const signed = new URL(r.headers.get("location") ?? (await r.json()).url, B).search.slice(1);
r = await fetch(`${B}/api/auth/sign-in/email`, { method: "POST", headers: J, body: JSON.stringify({ email: "staff@agrinas.test", password: PW, oauth_query: signed }) });
const code = new URL((await r.json()).url).searchParams.get("code");
const basic = "Basic " + Buffer.from(`${cid}:${cs}`).toString("base64");
const tok = async (body) => (await fetch(`${B}/api/auth/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic }, body: new URLSearchParams(body) })).json();
let t = await tok({ grant_type: "authorization_code", code, redirect_uri: "https://nexus.test/cb", code_verifier: verifier, resource: AUD });
const perms = (at) => JSON.parse(Buffer.from(at.split(".")[1], "base64url")).orgs.find((o) => o.slug === "agrinas");
let p = perms(t.access_token);
check("token: agrinas role + nexus:box:read", JSON.stringify(p.roles) === '["site_manager"]' && JSON.stringify(p.permissions) === '["nexus:box:read"]', JSON.stringify(p));

// 5. edit the role live; next token refresh reflects it, no redeploy
r = await call(owner, "/api/auth/organization/update-role", { organizationId: agr, roleName: "site_manager", data: { permission: { "nexus:box": ["read", "command"] } } });
check("owner edits role -> 200", r.status === 200, r.status);
t = await tok({ grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD });
p = perms(t.access_token);
check("refreshed token has nexus:box:command", JSON.stringify(p.permissions) === '["nexus:box:command","nexus:box:read"]', JSON.stringify(p.permissions));

// 6. app drops a permission at re-registration; it disappears from tokens without touching roles
await reg({ box: ["read"], firmware: ["deploy"] }, ["nexus:box:command"]);
t = await tok({ grant_type: "refresh_token", refresh_token: t.refresh_token, resource: AUD });
p = perms(t.access_token);
check("unregistered permission dropped from token", JSON.stringify(p.permissions) === '["nexus:box:read"]', JSON.stringify(p.permissions));

// 7. audit trail
const admin = await signIn("admin@noov.test", PW);
const audit = await (await fetch(`${B}/v1/audit`, { headers: { cookie: admin } })).json();
check("audit has register + ceiling rows", audit.items.some((a) => a.what === "register") && audit.items.some((a) => a.what === "ceiling"), audit.items.length);
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
