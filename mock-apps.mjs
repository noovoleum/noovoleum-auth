// Mock downstream services (Nexus, Warden, Wellspring, ucoapp admin) for the noovoleum-auth demo.
// Each is a confidential OIDC client: login via noovoleum-auth, verify the JWT, enforce `permissions` per org.
// Run: node mock-apps.mjs (env: PUBLIC_URL, AUTH_INTERNAL, ACL_REGISTER_TOKEN, CLIENT_<APP>_ID/SECRET)
import { createServer } from "node:http";
import crypto from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

const env = process.env, PUB = env.PUBLIC_URL, INT = env.AUTH_INTERNAL ?? "http://127.0.0.1:3999";
const ISS = `${PUB}/api/auth`, JWKS = createRemoteJWKSet(new URL(`${INT}/api/auth/jwks`));

// Each app: its permission list (registered at boot) + fake data keyed by org slug.
const APPS = {
  nexus: { title: "Nexus", tag: "Box fleet", color: "#0a4d99",
    permissions: { box: ["read", "command"], telemetry: ["read"], firmware: ["deploy"] },
    resource: "box", cols: ["id", "site", "fill", "status"],
    actions: [["box:command", "Open door"], ["telemetry:read", "Telemetry"], ["firmware:deploy", "Push firmware"]],
    data: { noovoleum: [["UCB-0001", "Jakarta HQ", "42%", "online"]],
      agrinas: [["AGR-0101", "Karawang depot", "71%", "online"], ["AGR-0102", "Subang mill", "18%", "offline"], ["AGR-0103", "Cikampek", "55%", "online"]],
      bangchak: [["BCP-0007", "Bangkok Sukhumvit", "33%", "online"], ["BCP-0008", "Chonburi", "90%", "full"]] } },
  warden: { title: "Warden", tag: "Offtake", color: "#8a4b00",
    permissions: { run: ["read", "dispatch"], invoice: ["read", "approve"] },
    resource: "run", cols: ["run", "route", "kg", "state"],
    actions: [["run:dispatch", "Dispatch"], ["invoice:read", "Invoice"], ["invoice:approve", "Approve invoice"]],
    data: { noovoleum: [["R-9001", "JKT loop", "1,240", "planned"]],
      agrinas: [["R-2101", "Karawang → Cikampek", "3,880", "planned"], ["R-2102", "Subang → refinery", "5,120", "done"]],
      bangchak: [["R-3301", "Sukhumvit → Chonburi", "2,050", "planned"]] } },
  wellspring: { title: "Wellspring", tag: "Analytics", color: "#5b2a86",
    permissions: { report: ["read", "export"] },
    resource: "report", cols: ["report", "period", "value", "trend"],
    actions: [["report:export", "Export CSV"]],
    data: { noovoleum: [["Network kg", "Oct 2026", "182,400", "+6%"]],
      agrinas: [["Collected kg", "Oct 2026", "41,900", "+12%"], ["Active boxes", "Oct 2026", "2,311", "+3%"]],
      bangchak: [["Collected kg", "Oct 2026", "6,120", "+40%"]] } },
  ucoapp: { title: "ucoapp admin", tag: "Consumers", color: "#0b6b3a",
    permissions: { station: ["read", "restrict"], user: ["read"], payout: ["approve"] },
    resource: "station", cols: ["station", "restricted to", "linked users", "deposits"],
    actions: [["station:restrict", "Set restriction"], ["user:read", "Users"], ["payout:approve", "Approve payouts"]],
    data: { noovoleum: [["ST-JKT-01", "—", "—", "1,204"]],
      agrinas: [["ST-AGR-0101", "Agrinas", "312", "4,410"], ["ST-AGR-0102", "Agrinas", "120", "980"]],
      bangchak: [["ST-BCP-0007", "—", "—", "2,330"]] } },
};
const aud = (app) => `${PUB}/apps/${app}`;

async function register() {
  for (const [app, a] of Object.entries(APPS)) {
    for (let i = 0; ; i++) {
      const r = await fetch(`${INT}/acl/apps`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.ACL_REGISTER_TOKEN}` },
        body: JSON.stringify({ app, audience: aud(app), permissions: a.permissions }) }).catch(() => null);
      if (r?.ok) { console.log(`registered ${app}`); break; }
      if (i > 30) throw new Error(`register ${app} failed`);
      await new Promise((s) => setTimeout(s, 1000));
    }
  }
}

const sessions = new Map(); // ponytail: in-memory sessions, a restart logs everyone out of the mock apps
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cookie = (req, name) => (req.headers.cookie ?? "").split(/; */).find((c) => c.startsWith(name + "="))?.slice(name.length + 1);
const creds = (app) => [env[`CLIENT_${app.toUpperCase()}_ID`], env[`CLIENT_${app.toUpperCase()}_SECRET`]];

async function token(app, body) {
  const [id, secret] = creds(app);
  const r = await fetch(`${INT}/api/auth/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded",
    authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64") }, body: new URLSearchParams({ ...body, resource: aud(app) }) });
  const t = await r.json();
  if (!r.ok) throw new Error(t.error_description ?? t.error ?? r.status);
  const { payload } = await jwtVerify(t.access_token, JWKS, { issuer: ISS, audience: aud(app) }); // what every real service must do
  return { claims: payload, refresh: t.refresh_token ?? body.refresh_token };
}

function page(app, s, org, flash) {
  const a = APPS[app], c = s.claims, orgs = c.orgs ?? [], cur = orgs.find((o) => o.slug === org) ?? orgs[0];
  const perms = new Set(cur?.permissions ?? []), can = (p) => perms.has(`${app}:${p}`);
  const rows = cur && can(`${a.resource}:read`) ? a.data[cur.slug] ?? [] : null;
  const exp = new Date(c.exp * 1000).toLocaleTimeString();
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${a.title} (mock)</title>
<style>body{font:14px system-ui;margin:0;background:#f5f6f8;color:#222}header{background:${a.color};color:#fff;padding:.6rem 1rem;display:flex;gap:1rem;align-items:center}
header b{font-size:16px}header .sp{flex:1}a{color:inherit}main{display:grid;grid-template-columns:2fr 1fr;gap:1rem;padding:1rem}section{background:#fff;border-radius:10px;padding:1rem;box-shadow:0 1px 6px #0001}
table{border-collapse:collapse;width:100%}td,th{padding:.35rem .5rem;border-bottom:1px solid #eee;text-align:left}button{font:inherit;padding:.3rem .6rem;border-radius:6px;border:0;background:${a.color};color:#fff;cursor:pointer;margin:2px}
button.no{background:#ddd;color:#888}.tag{display:inline-block;padding:0 .4rem;border-radius:4px;font-size:12px;margin:2px;background:#e3f0ff;color:#0a4d99}.miss{background:#f3f3f3;color:#aaa;text-decoration:line-through}
.flash{padding:.6rem 1rem;margin:1rem 1rem 0;border-radius:8px}.ok{background:#e6f4ea;color:#0b6b3a}.bad{background:#fde8e8;color:#b00020}select{font:inherit;padding:.2rem}small{color:#777}pre{white-space:pre-wrap;font-size:12px;background:#f7f7f7;padding:.5rem;border-radius:6px}</style>
<header><b>${a.title}</b><span>${a.tag} · mock service</span><span class="sp"></span>
<form method="get"><select name="org" onchange="this.form.submit()">${orgs.map((o) => `<option value="${esc(o.slug)}" ${o.slug === cur?.slug ? "selected" : ""}>${esc(o.slug)} · ${esc(o.role)}</option>`).join("")}</select></form>
<span>${esc(c.email)}</span><a href="/apps/">All apps</a><a href="/apps/${app}/logout">Sign out</a></header>
${flash ? `<div class="flash ${flash.ok ? "ok" : "bad"}">${esc(flash.msg)}</div>` : ""}
<main><section><h3>${esc(a.title)} · ${esc(a.resource)} list ${cur ? `<small>org: ${esc(cur.slug)}</small>` : ""}</h3>
${!cur ? "<p>You are not a member of any organisation.</p>" : rows === null ? `<p class="flash bad">No <code>${app}:${a.resource}:read</code> in your token for ${esc(cur.slug)}. The service filters and refuses on its side.</p>` :
`<table><tr>${a.cols.map((x) => `<th>${x}</th>`).join("")}<th>actions</th></tr>${rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}<td>${a.actions.map(([p, label]) =>
`<form method="post" action="/apps/${app}/do" style="display:inline"><input type="hidden" name="org" value="${esc(cur.slug)}"><input type="hidden" name="p" value="${p}"><input type="hidden" name="id" value="${esc(r[0])}"><button class="${can(p) ? "" : "no"}" title="${app}:${p}">${label}</button></form>`).join("")}</td></tr>`).join("")}</table>
<p><small>Grey buttons are still clickable: the service re-checks the token and refuses (that is the real enforcement, the UI only hints).</small></p>`}</section>
<section><h3>Your access token</h3><p>Org <b>${esc(cur?.slug ?? "-")}</b>, role <b>${esc(cur?.role ?? "-")}</b></p>
<p>${Object.entries(a.permissions).flatMap(([r, acts]) => acts.map((x) => `<span class="tag ${can(`${r}:${x}`) ? "" : "miss"}">${app}:${r}:${x}</span>`)).join("")}</p>
<p><small>Token expires ${exp}. Changes made in <a href="/admin" style="color:${a.color};white-space:nowrap">noovoleum-auth /admin</a> apply on refresh.</small></p>
<form method="post" action="/apps/${app}/refresh"><input type="hidden" name="org" value="${esc(cur?.slug ?? "")}"><button>Refresh token now</button></form>
<details><summary><small>Raw claims</small></summary><pre>${esc(JSON.stringify({ iss: c.iss, aud: c.aud, sub: c.sub, email: c.email, orgs: c.orgs, exp: c.exp }, null, 2))}</pre></details></section></main>`;
}

function landing() {
  const card = ([k, a]) => `<a class="card" href="/apps/${k}/" style="border-top:4px solid ${a.color}"><b>${a.title}</b><small>${a.tag}</small><span>${Object.entries(a.permissions).flatMap(([r, x]) => x.map((y) => `${k}:${r}:${y}`)).join("<br>")}</span></a>`;
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>noovoleum-auth demo</title>
<style>body{font:14px system-ui;margin:0;background:#f5f6f8;color:#222}header{background:#0b6b3a;color:#fff;padding:.8rem 1rem}main{padding:1rem;display:grid;gap:1rem}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:1rem}.card{background:#fff;border-radius:10px;padding:1rem;box-shadow:0 1px 6px #0001;text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:.4rem}
.card span{font:12px ui-monospace,monospace;color:#555}section{background:#fff;border-radius:10px;padding:1rem;box-shadow:0 1px 6px #0001}td,th{padding:.3rem .6rem;text-align:left;border-bottom:1px solid #eee}code{background:#f0f0f0;padding:0 .3rem;border-radius:4px}</style>
<header><b>noovoleum-auth demo</b> · one login for every Noovoleum service; roles and permissions are data</header><main>
<div class="grid"><a class="card" href="/admin" style="border-top:4px solid #222"><b>noovoleum-auth /admin</b><small>Org manager</small><span>members · roles · ceilings<br>registered apps · audit</span></a>${Object.entries(APPS).map(card).join("")}</div>
<section><h3>Demo accounts</h3><p>Password for all: shared privately (<code>PASSWORD</code> in <code>~/.config/noov/noov-auth-demo.env</code>)</p><table style="width:100%">
<tr><th>Account</th><th>Org · role</th><th>Try</th></tr>
<tr><td><code>admin@noovoleum.test</code></td><td>Noovoleum platform admin (owner of every org)</td><td>Set org ceilings, see the audit log</td></tr>
<tr><td><code>owner@agrinas.test</code></td><td>Agrinas · owner</td><td>Create a role, give it to staff, watch Nexus change after refresh</td></tr>
<tr><td><code>staff@agrinas.test</code></td><td>Agrinas · site_manager</td><td>Nexus: can see boxes, cannot push firmware</td></tr>
<tr><td><code>owner@bangchak.test</code></td><td>Bangchak · owner</td><td>Sees only Bangchak data; can only grant what Bangchak's ceiling allows</td></tr></table>
<p><small>Effective permission = role ∩ permissions the app registered ∩ the org's ceiling. Apps register their permission list at start-up; nothing is redeployed when roles change.</small></p></section></main>`;
}

const form = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 1e4) break; } return Object.fromEntries(new URLSearchParams(s)); };
const html = (res, s, code = 200) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'" }); res.end(s); };
const go = (res, to, cookies = []) => { res.writeHead(302, { location: to, "set-cookie": cookies }); res.end(); };

createServer(async (req, res) => {
  try {
    const u = new URL(req.url, PUB), [, , app, act] = u.pathname.split("/");
    if (!app) return html(res, landing());
    const a = APPS[app]; if (!a) return html(res, "not found", 404);
    const base = `/apps/${app}`, sidName = `sid_${app}`, s = sessions.get(cookie(req, sidName));
    const ck = (n, v, age) => `${n}=${v}; Path=${base}; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
    if (act === "cb") {
      const st = cookie(req, `st_${app}`)?.split("."), code = u.searchParams.get("code");
      if (!st || st[0] !== u.searchParams.get("state") || !code) return html(res, "bad state", 400);
      const t = await token(app, { grant_type: "authorization_code", code, redirect_uri: `${PUB}${base}/cb`, code_verifier: st[1] });
      const sid = crypto.randomBytes(24).toString("base64url"); sessions.set(sid, t);
      return go(res, `${base}/`, [ck(sidName, sid, 28800), ck(`st_${app}`, "", 0)]);
    }
    if (act === "logout") { sessions.delete(cookie(req, sidName)); return go(res, "/apps/", [ck(sidName, "", 0)]); }
    if (!s) {
      const state = crypto.randomBytes(16).toString("base64url"), ver = crypto.randomBytes(32).toString("base64url");
      const q = new URLSearchParams({ response_type: "code", client_id: creds(app)[0], redirect_uri: `${PUB}${base}/cb`, scope: "openid profile email offline_access",
        state, code_challenge: crypto.createHash("sha256").update(ver).digest("base64url"), code_challenge_method: "S256", resource: aud(app) });
      return go(res, `${PUB}/api/auth/oauth2/authorize?${q}`, [ck(`st_${app}`, `${state}.${ver}`, 600)]);
    }
    if (act === "refresh" && req.method === "POST") {
      const f = await form(req);
      Object.assign(s, await token(app, { grant_type: "refresh_token", refresh_token: s.refresh }));
      return html(res, page(app, s, f.org, { ok: true, msg: "Token refreshed from noovoleum-auth." }));
    }
    if (act === "do" && req.method === "POST") {
      const f = await form(req), cur = (s.claims.orgs ?? []).find((o) => o.slug === f.org), need = `${app}:${f.p}`;
      const ok = !!cur?.permissions?.includes(need) && (a.data[cur.slug] ?? []).some((r) => r[0] === f.id); // permission AND the row belongs to that org
      return html(res, page(app, s, f.org, ok ? { ok: true, msg: `Allowed: ${need} on ${f.id} (${cur.slug}). Mock only, nothing changed.` }
        : { ok: false, msg: `403 Forbidden: token has no ${need} for ${f.org}.` }), ok ? 200 : 403);
    }
    if (s.claims.exp * 1000 < Date.now()) Object.assign(s, await token(app, { grant_type: "refresh_token", refresh_token: s.refresh }));
    return html(res, page(app, s, u.searchParams.get("org")));
  } catch (e) { html(res, `<pre>${esc(e.message)}</pre><a href="/apps/">back</a>`, 500); }
}).listen(Number(env.MOCK_PORT ?? 4001), () => console.log(`mock apps on :${env.MOCK_PORT ?? 4001}`));

await register();
