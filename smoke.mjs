import crypto from "node:crypto";
// End-to-end check: authorize -> sign-in -> code+PKCE -> JWT verified via JWKS -> userinfo; plus negative cases.
// Usage: AUTH_URL=http://localhost:3999 node smoke.mjs <client_id> <client_secret>
// Expects user ops@partner.test / correct-horse-battery, client redirect https://nexus.test/cb, RESOURCE=http://localhost:4000.
const B = process.env.AUTH_URL ?? "http://localhost:3999", [cid, cs] = process.argv.slice(2);
const verifier = crypto.randomBytes(32).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const qs = new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: "https://nexus.test/cb", scope: "openid profile email offline_access", state: "s1", code_challenge: challenge, code_challenge_method: "S256", resource: "http://localhost:4000" });
let r = await fetch(`${B}/api/auth/oauth2/authorize?${qs}`, { redirect: "manual", headers: { accept: "text/html" } });
const loc = r.headers.get("location") ?? (await r.json()).url; console.log("1 authorize ->", r.status, loc.split("?")[0]);
const signed = new URL(loc, B).search.slice(1);
const page = await fetch(`${B}/sign-in?${signed}`); console.log("2 sign-in page", page.status);
// wrong password must fail
r = await fetch(`${B}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: B }, body: JSON.stringify({ email: "ops@partner.test", password: "nope-nope-nope", oauth_query: signed }) });
console.log("3 bad password ->", r.status);
// tampered query must fail
r = await fetch(`${B}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: B }, body: JSON.stringify({ email: "ops@partner.test", password: "correct-horse-battery", oauth_query: signed.replace("nexus.test", "evil.test") }) });
console.log("4 tampered query ->", r.status, (await r.json()).error);
r = await fetch(`${B}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: B }, body: JSON.stringify({ email: "ops@partner.test", password: "correct-horse-battery", oauth_query: signed }) });
const j = await r.json(); console.log("5 sign-in ->", r.status, j.url?.split("?")[0]);
const cb = new URL(j.url); console.log("  state ok:", cb.searchParams.get("state") === "s1", "iss:", cb.searchParams.get("iss"));
r = await fetch(`${B}/api/auth/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${cid}:${cs}`).toString("base64") },
  body: new URLSearchParams({ grant_type: "authorization_code", code: cb.searchParams.get("code"), redirect_uri: "https://nexus.test/cb", code_verifier: verifier, resource: "http://localhost:4000" }) });
const t = await r.json(); console.log("6 token ->", r.status, Object.keys(t).join(","));
const dec = (x) => JSON.parse(Buffer.from(x.split(".")[1], "base64url"));
const at = dec(t.access_token), it = dec(t.id_token);
console.log("  access_token:", JSON.stringify({ iss: at.iss, aud: at.aud, sub: at.sub, role: at.role, orgs: at.orgs, scope: at.scope }));
console.log("  id_token:", JSON.stringify({ aud: it.aud, email: it.email, role: it.role, orgs: it.orgs }));
// verify access token signature against JWKS like a downstream service would
const { createRemoteJWKSet, jwtVerify } = await import("jose");
const v = await jwtVerify(t.access_token, createRemoteJWKSet(new URL(`${B}/api/auth/jwks`)), { issuer: `${B}/api/auth`, audience: "http://localhost:4000" });
console.log("7 JWKS verify ok, alg", v.protectedHeader.alg);
r = await fetch(`${B}/api/auth/oauth2/userinfo`, { headers: { authorization: `Bearer ${t.access_token}` } }); console.log("8 userinfo", r.status, JSON.stringify(await r.json()));
// self sign-up must be closed
r = await fetch(`${B}/api/auth/sign-up/email`, { method: "POST", headers: { "content-type": "application/json", origin: B }, body: JSON.stringify({ email: "x@y.z", password: "whatever-12345", name: "x" }) });
console.log("9 sign-up ->", r.status);
