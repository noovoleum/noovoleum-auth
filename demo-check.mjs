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
  let r = await fetch(`${M}/apps/${app}/`, { redirect: "manual" }); jar(r, cj);
  r = await fetch(local(r.headers.get("location")), { redirect: "manual", headers: { accept: "text/html" } });
  const signed = new URL(r.headers.get("location") ?? (await r.json()).url, PUB).search.slice(1);
  r = await fetch(`${A}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: PUB }, body: JSON.stringify({ email, password: PW, oauth_query: signed }) });
  const cb = (await r.json()).url;
  r = await fetch(local(cb), { redirect: "manual", headers: { cookie: ck(cj) } }); jar(r, cj);
  return (path, body) => fetch(`${M}/apps/${app}/${path}`, { method: body ? "POST" : "GET", headers: { cookie: ck(cj), "content-type": "application/x-www-form-urlencoded" }, body: body && new URLSearchParams(body) });
}

let s = await login("nexus", "staff@agrinas.test");
let h = await (await s("")).text();
check("staff sees Agrinas boxes in Nexus", h.includes("AGR-0101") && !h.includes("BCP-0007"));
check("token has nexus:box:command, not firmware:deploy", h.includes('class="tag ">nexus:box:command') && h.includes('class="tag miss">nexus:firmware:deploy'));
let r = await s("do", { org: "agrinas", p: "box:command", id: "AGR-0101" }); check("open door allowed", r.status === 200);
r = await s("do", { org: "agrinas", p: "firmware:deploy", id: "AGR-0101" }); check("push firmware refused 403", r.status === 403);
r = await s("do", { org: "agrinas", p: "box:command", id: "BCP-0007" }); check("cross-org row refused 403", r.status === 403);

s = await login("warden", "staff@agrinas.test");
h = await (await s("")).text(); check("staff has no Warden access (role lacks it)", h.includes("No <code>warden:run:read</code>"));

s = await login("nexus", "owner@bangchak.test");
h = await (await s("")).text(); check("bangchak owner sees only Bangchak", h.includes("BCP-0007") && !h.includes("AGR-0101"));

s = await login("ucoapp", "admin@noovoleum.test");
h = await (await s("?org=agrinas")).text(); check("platform admin sees Agrinas stations", h.includes("ST-AGR-0101"));
console.log(fail ? `${fail} FAILED` : "ALL PASS"); process.exit(fail ? 1 : 0);
