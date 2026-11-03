// Local end-to-end check of the hosted demo, bypassing Cloudflare by mapping the public origin to local ports.
// Usage: set -a; . ~/.config/noov/noov-auth-demo.env; set +a; node demo-check.mjs
const PUB = process.env.PUBLIC_URL, PW = process.env.PASSWORD, A = "http://127.0.0.1:3998", M = "http://127.0.0.1:4001";
const local = (u) => u.replace(`${PUB}/apps`, `${M}/apps`).replace(PUB, A);
let fail = 0;
const check = (n, ok, x = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${n} ${x}`); if (!ok) fail++; };
const jar = (r, old = {}) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); old[kv.slice(0, i)] = kv.slice(i + 1); } return old; };
const ck = (j) => Object.entries(j).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ");

async function login(app, email) {
  const cj = {};
  let r = await fetch(`${M}/apps/${app}/login`, { redirect: "manual" });
  r = await fetch(local(r.headers.get("location")), { redirect: "manual", headers: { accept: "text/html" } });
  const signed = new URL(r.headers.get("location") ?? (await r.json()).url, PUB).search.slice(1);
  r = await fetch(`${A}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: PUB }, body: JSON.stringify({ email, password: PW, oauth_query: signed }) });
  const cb = (await r.json()).url;
  r = await fetch(local(cb), { redirect: "manual", headers: { cookie: ck(cj) } }); jar(r, cj);
  const call = (path, body) => fetch(`${M}/apps/${app}/api/${path}`, { method: body ? "POST" : "GET", headers: { cookie: ck(cj), "content-type": "application/json" }, body: body && JSON.stringify(body) });
  call.json = async (path, body) => { const r = await call(path, body); return [r.status, await r.json()]; };
  call.cb = cb;
  return call;
}

let s = await login("nexus", "staff@agrinas.test");
let [st, ses] = await s.json("session");
const ag = ses.orgs?.find((o) => o.slug === "agrinas");
check("BFF session after OIDC code+PKCE", st === 200 && ses.user?.email === "staff@agrinas.test");
check("token: nexus:box:command yes, firmware:deploy no", ag?.permissions.includes("nexus:box:command") && !ag?.permissions.includes("nexus:firmware:deploy"));
check("token carries only this app's permissions", ag?.permissions.every((p) => p.startsWith("nexus:")));
let [, d] = await s.json("data?org=agrinas"); check("staff sees Agrinas boxes", JSON.stringify(d).includes("AGR-0101") && !JSON.stringify(d).includes("BCP-0007"));
let r = await s("action", { org: "agrinas", permission: "box:command", id: "AGR-0101" }); check("open door allowed", r.status === 200);
r = await s("action", { org: "agrinas", permission: "firmware:deploy", id: "AGR-0101" }); check("push firmware refused 403", r.status === 403);
r = await s("action", { org: "agrinas", permission: "box:command", id: "BCP-0007" }); check("cross-org row refused 403", r.status === 403);
r = await s("data?org=bangchak"); check("other org's data refused 403", r.status === 403);

// session renewal: rotation twice in a row, then logout revokes the family
let [s1, a1] = await s.json("refresh", {}); let [s2, a2] = await s.json("refresh", {});
check("refresh rotates (2 in a row)", s1 === 200 && s2 === 200 && a2.refreshes === a1.refreshes + 1, `refreshes=${a2.refreshes}`);
let [, lo] = await s.json("logout", {}); check("logout returns end-session redirect", String(lo.redirect).includes("/oauth2/end-session"));
r = await s("session"); check("after logout: 401", r.status === 401);

s = await login("warden", "staff@agrinas.test");
// Contract §11.2: no app permission -> no code at all; the callback carries access_denied/no_app_access.
const denied = new URL(s.cb);
check("staff has no Warden access: no_app_access, no code", denied.searchParams.get("error_description") === "no_app_access" && !denied.searchParams.get("code"));
r = await s("data?org=agrinas"); check("staff has no Warden session (401)", r.status === 401);

s = await login("nexus", "owner@bangchak.test");
[, d] = await s.json("data?org=bangchak"); check("bangchak owner sees only Bangchak", JSON.stringify(d).includes("BCP-0007"));
[st, ses] = await s.json("session"); check("bangchak owner has no agrinas org", !ses.orgs.some((o) => o.slug === "agrinas"));

s = await login("ucoapp", "admin@noovoleum.test");
[, d] = await s.json("data?org=agrinas"); check("platform admin sees Agrinas stations", JSON.stringify(d).includes("ST-AGR-0101"));

for (const [p, want] of [["/docs", 200], ["/v1/openapi.json", 200], ["/api/auth/open-api/generate-schema", 200], ["/v1/me", 401], ["/.well-known/openid-configuration", 307]]) {
  r = await fetch(A + p, { redirect: "manual" }); check(`GET ${p} -> ${want}`, r.status === want, `got ${r.status}`);
}
// Through the public edge too: catches tunnel/ingress routing that sends auth paths to the mock BFF (the /apps* regex bug).
if (process.env.CHECK_PUBLIC !== "0") {
  for (const [p, want] of [["/v1/meta", 200], ["/v1/apps", 401], ["/v1/me", 401], ["/docs", 200], ["/apps/_catalog", 200], ["/api/auth/.well-known/openid-configuration", 200]]) {
    const pr = await fetch(PUB + p, { redirect: "manual" }); check(`public GET ${p} -> ${want}`, pr.status === want, `got ${pr.status}`);
  }
}
r = await fetch(`${A}/v1/apps/evil`, { method: "PUT", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body: '{"permissions":{}}' });
check("registry rejects bad token 401", r.status === 401);
console.log(fail ? `${fail} FAILED` : "ALL PASS"); process.exit(fail ? 1 : 0);
