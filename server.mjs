import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { toNodeHandler } from "better-auth/node";
import { getMigrations } from "better-auth/db/migration";
import { timingSafeEqual } from "node:crypto";
import { auth } from "./auth.mjs";
import { migrate, loadCatalog, registerApp, setCeiling } from "./acl.mjs";
import { pool } from "./db.mjs";

await (await getMigrations(auth.options)).runMigrations();
await migrate();
await loadCatalog();

const handler = toNodeHandler(auth);
const pages = { "/sign-in": "sign-in.html", "/consent": "consent.html", "/admin": "admin.html" };

const body = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 1e5) throw new Error("too big"); } return JSON.parse(s || "{}"); };
const send = (res, code, v) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(v)); };
// ponytail: one shared registration token; per-app client_credentials tokens when more than our own CI registers.
const tokenOk = (h) => { const a = Buffer.from(h ?? ""), b = Buffer.from(`Bearer ${process.env.ACL_REGISTER_TOKEN ?? ""}`);
  return !!process.env.ACL_REGISTER_TOKEN && a.length === b.length && timingSafeEqual(a, b); };

async function acl(req, res, path) {
  if (path === "/acl/apps" && req.method === "POST") {
    if (!tokenOk(req.headers.authorization)) return send(res, 401, { error: "unauthorized" });
    try { return send(res, 200, { registered: await registerApp(await body(req)) }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  const user = await auth.api.getSession({ headers: new Headers(req.headers) }).then((s) => s?.user);
  if (!user) return send(res, 401, { error: "sign in" });
  if (path === "/acl/catalog" && req.method === "GET") {
    const { rows } = await pool.query(`select a.app, a.audience, p.resource, p.action from acl_app a join acl_permission p using (app) order by 1,3,4`);
    return send(res, 200, rows);
  }
  const m = path.match(/^\/acl\/orgs\/([^/]+)\/ceiling$/);
  if (m && req.method === "GET") {
    const { rows } = await pool.query(`select resource, action from acl_org_ceiling where org_id = $1`, [m[1]]);
    return send(res, 200, rows);
  }
  if (m && req.method === "PUT") {
    if (user.role !== "admin") return send(res, 403, { error: "platform admin only" });
    await setCeiling(m[1], await body(req), user.email);
    return send(res, 200, { ok: true });
  }
  if (path === "/acl/audit" && req.method === "GET") {
    if (user.role !== "admin") return send(res, 403, { error: "platform admin only" });
    return send(res, 200, (await pool.query(`select * from acl_audit order by at desc limit 100`)).rows);
  }
  send(res, 404, { error: "not found" });
}

createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  if (path === "/healthz") return res.end("ok");
  if (pages[path]) {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("content-security-policy", "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    return res.end(await readFile(new URL(`./public/${pages[path]}`, import.meta.url)));
  }
  // OIDC discovery at the root too, for clients that ignore the /api/auth issuer path.
  if (path === "/.well-known/openid-configuration") req.url = "/api/auth/.well-known/openid-configuration";
  if (req.url.startsWith("/api/auth")) return handler(req, res);
  if (path.startsWith("/acl/")) return acl(req, res, path).catch((e) => send(res, 500, { error: e.message }));
  res.statusCode = 404;
  res.end();
}).listen(Number(process.env.PORT ?? 3000), () => console.log(`noovoleum-auth on :${process.env.PORT ?? 3000}`));
