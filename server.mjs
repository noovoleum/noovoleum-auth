import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { toNodeHandler } from "better-auth/node";
import { getMigrations } from "better-auth/db/migration";
import { auth } from "./auth.mjs";

await (await getMigrations(auth.options)).runMigrations();

const handler = toNodeHandler(auth);
const pages = { "/sign-in": "sign-in.html", "/consent": "consent.html" };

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
  res.statusCode = 404;
  res.end();
}).listen(Number(process.env.PORT ?? 3000), () => console.log(`noovoleum-auth on :${process.env.PORT ?? 3000}`));
