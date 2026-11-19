// Noovoleum extensions: not CAEP/SSF, not a replacement grant token.
import { randomBytes, randomUUID } from "node:crypto"
import { auth } from "./auth.ts"
import { asActor, pool, readSnapshot, type Reader } from "./db.ts"
import { approvalOwnedWrite, chains, ManifestError, orgAccess, pathCeiling, platformOrgId, registerApp, platformCapability } from "./acl.ts"
import { hashSecret, verifyMachineToken, verifyUserToken } from "./guards.ts"
import { issuer, origin, signNotification } from "./keys.ts"
import { fetchRegistry, registryTarget } from "./registry.ts"
import { authorizationWakeup } from "./wakeup.ts"

const ID = /^[A-Za-z0-9_-]{1,64}$/
const APP = /^[a-z][a-z0-9_-]{1,31}$/
const PERM = /^[a-z][a-z0-9_-]{1,31}:[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*:[a-z][a-z0-9_-]{0,31}$/
const err = (s: number, code: string): never => { throw new ManifestError(s, code) }
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
const appRevision = async (c: Reader, app: string) => String((await c.query(`select coalesce(max(revision),0)::text r from acl_change where app=$1`, [app])).rows[0].r)
const data = async (r: Request) => {
  const reader = r.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader) try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 256 * 1024) { await reader.cancel(); return err(400, "body_limit") }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const text = Buffer.concat(chunks).toString("utf8")
  try { const v = JSON.parse(text); if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, any> } catch { /* invalid */ }
  return err(400, "invalid_request")
}
const transaction = async <T>(f: (c: Reader) => Promise<T>) => {
  const c = await pool.connect()
  try { await c.query("begin"); await c.query(`select revision from acl_revision where one for update`); const r = await f(c); await c.query("commit"); return r }
  catch (e) { await c.query("rollback"); throw e } finally { c.release() }
}
async function activeUser(user: string,c: Reader) {
  return !!(await c.query(`select 1 from "user" where id=$1 and (not coalesce(banned,false) or "banExpires"<=now())`,[user])).rowCount
}
const platform = (user: string,c: Reader,read=false) => platformCapability(user,read?"auth:app:read":"auth:app:manage",c)
async function policyAdmin(user: string, org: string, c: Reader) {
  if (!await activeUser(user,c)) return err(403,"forbidden")
  if (org === await platformOrgId(c) || !(await chains([org], c)).get(org)?.eligible) return err(403, "forbidden")
  if (await platformCapability(user,"auth:org:manage",c)) return
  const m = (await c.query(`select role from member where "organizationId"=$1 and "userId"=$2`, [org, user])).rows[0]
  if (!m?.role.split(",").some((r: string) => r === "owner" || r === "admin")) err(403, "forbidden")
}
const safeURL = (s: unknown) => {
  if (typeof s !== "string" || s.length > 2048) return err(400, "invalid_url")
  let u: URL
  try { u = new URL(s) } catch { return err(400, "invalid_url") }
  if (u.protocol !== "https:" || u.username || u.password || u.hash) err(400, "invalid_url")
  return s
}
const launchUrl = (v: unknown) => {
  if (v === null) return null
  if (typeof v !== "string" || !/^https:\/\/[^/?#]/i.test(v) || /[\\\s]/.test(v)) return err(400, "invalid_url")
  return safeURL(v)
}
const redirects = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 32) return err(400, "invalid_redirects")
  return [...new Set(v.map(safeURL))]
}

/** Shared CLI/HTTP onboarding: caller holds revision lock; no partial resource/client/binding. */
export async function provisionApp(c: Reader,user: string,app: string,b: Record<string,any>) {
  if (!APP.test(app) || ["auth","system","platform"].includes(app)) return err(400,"invalid_app")
  const aud = safeURL(b.audience), rs = redirects(b.redirects ?? [])
  if (new URL(aud).origin === new URL(issuer).origin) return err(400,"invalid_audience")
  if ((await c.query(`select 1 from acl_app where app=$1 or audience=$2`,[app,aud])).rowCount) return err(409,"conflict")
  const resource=(await c.query(`select disabled from "oauthResource" where identifier=$1`,[aud])).rows[0]
  // Reuse explicitly configured application resources, never silently adopt a disabled resource.
  if (resource?.disabled) return err(409,"resource_disabled")
  const source = b.registry_url == null ? null : String(b.registry_url)
  if (source) registryTarget(source)
  const id = randomUUID(), secret = randomBytes(32).toString("base64url")
  await c.query(`insert into "oauthResource"(id,identifier,name,disabled,"dpopBoundAccessTokensRequired","policyVersion","createdAt","updatedAt") values($1,$2,$3,false,false,1,now(),now()) on conflict(identifier) do nothing`,[randomUUID(),aud,app])
  await c.query(`insert into "oauthClient"(id,"clientId","clientSecret","userId",name,"redirectUris","postLogoutRedirectUris",scopes,"clientCredentialsScopes","grantTypes","responseTypes","tokenEndpointAuthMethod","requirePKCE","skipConsent","enableEndSession",disabled,"createdAt","updatedAt")
    values($1,$1,$2,$3,$4,$5,$10,$6,$7,$8,$9,'client_secret_basic',true,true,true,false,now(),now())`,
    [id,hashSecret(secret),user,app,JSON.stringify(rs),JSON.stringify(["openid","profile","email","offline_access"]),JSON.stringify(["apps:register","decisions"]),JSON.stringify(["client_credentials",...(rs.length?["authorization_code","refresh_token"]:[])]),JSON.stringify(rs.length?["code"]:[]),JSON.stringify(rs.map((u)=>new URL("/apps/",u).toString()))])
  for (const resource of [aud,`${origin}/v1/apps`,`${origin}/v1/decisions`]) await c.query(`insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())`,[randomUUID(),id,resource])
  await c.query(`insert into acl_app(app,audience,client_id,registry_url) values($1,$2,$3,$4)`,[app,aud,id,source])
  return { app, audience:aud, client_id:id, client_secret:secret }
}
export const provisionAppFromCLI = (user: string,app: string,b: Record<string,any>) => transaction((c)=>provisionApp(c,user,app,b))

async function consumer(r: Request, parts: string[], u: URL) {
  const machine = /^Bearer\s+(\S+)$/i.exec(r.headers.get("authorization") ?? "")?.[1] ?? ""
  const client = await verifyMachineToken(machine, `${origin}/v1/decisions`, "decisions")
  if (!client) return err(401, "unauthorized")
  const app = (await pool.query(`select app,audience from acl_app where client_id=$1`, [client])).rows[0]
  if (!app) return err(403, "forbidden")
  if (parts[0] === "changes" && r.method === "GET") {
    const after = u.searchParams.get("after") ?? "0"
    if (!/^(0|[1-9][0-9]{0,18})$/.test(after) || BigInt(after) > 9223372036854775807n) return err(400, "invalid_cursor")
    const wait = u.searchParams.get("wait") ?? "0"
    if (!/^[0-8]$/.test(wait)) return err(400,"invalid_wait")
    // Subscribe before rereading the feed: a commit between LISTEN and snapshot is never missed.
    const waiting = Number(wait) ? await authorizationWakeup(app.app,client,Number(wait),r.signal) : undefined
    let result: {app:string;revision:string;reset:boolean;events:any[]}
    const read = () => readSnapshot(async (c) => {
      const current = await appRevision(c, app.app)
      const events = (await c.query(`select revision::text revision,kind from acl_change where app=$1 and revision > $2 order by revision limit 201`, [app.app, after])).rows
      const reset = BigInt(after) > BigInt(current) || events.length > 200
      return { app: app.app, revision: current, reset, events: reset ? [] : events }
    })
    try {
      result = await read()
      if (waiting && !result.reset && result.revision === after && !r.signal.aborted) {
        await waiting.changed
        if (r.signal.aborted) throw r.signal.reason
        result = await read()
      }
    } finally { waiting?.close() }
    if (!await verifyMachineToken(machine, `${origin}/v1/decisions`, "decisions")) return err(401,"unauthorized")
    return reply({ ...result, notification: await signNotification({ ...result, iss: issuer, aud: client,
      iat: Math.floor(Date.now()/1000), exp: Math.floor(Date.now()/1000)+30, jti: randomUUID() }) })
  }
  if (parts[0] !== "authorization" || r.method !== "POST") return err(404, "not_found")
  const b = await data(r)
  if (typeof b.token !== "string" || typeof b.org !== "string" || !ID.test(b.org)) return err(400, "invalid_request")
  const t = await verifyUserToken(b.token)
  if (!t || t.payload.azp !== client || t.audience !== app.audience || !t.payload.sid || !Number.isFinite(t.payload.exp)
    || Number(t.payload.exp) <= Date.now()/1000) return err(401, "unauthorized")
  const started = Math.floor(Date.now()/1000)
  return readSnapshot(async (c) => {
    const valid = (await c.query(`select 1 from session s join "user" u on u.id=s."userId"
      join "oauthClient" cl on cl."clientId"=$3 and not coalesce(cl.disabled,false)
      join "oauthClientResource" link on link."clientId"=cl."clientId" and link."resourceId"=$4
      join "oauthResource" resource on resource.identifier=link."resourceId" and not coalesce(resource.disabled,false)
      where s.id=$1 and s."userId"=$2 and s."expiresAt">now()
      and (not coalesce(u.banned,false) or u."banExpires"<=now())`, [t.payload.sid,t.payload.sub,client,t.audience])).rowCount
    if (!valid) return err(401, "unauthorized")
    const target = (await chains([b.org], c)).get(b.org)
    const entries=await orgAccess(t.payload.sub,[t.audience],c)
    const effective=target?.eligible ? await pathCeiling(target.path,app.app,c) : []
    const permissions=effective.filter((p)=>entries.some((e)=>e.permissions.includes(p) &&
      (e.id===b.org || (e.scope==="subtree" && target!.path.includes(e.id)))))
    return reply({ subject: t.payload.sub, client_id: client, audience: t.audience, org: b.org,
      permissions, revision: await appRevision(c, app.app), expires_at: Math.min(Number(t.payload.exp), started+30) })
  })
}

export async function engine(r: Request) {
  try {
    const u = new URL(r.url), p = u.pathname.slice("/v1/engine/".length).split("/").map(decodeURIComponent)
    if (["authorization", "changes"].includes(p[0]!)) return await consumer(r, p, u)
    const s = await auth.api.getSession({ headers: r.headers })
    if (!s || (s.user as { banned?: boolean }).banned) return err(401, "unauthorized")
    // Cookie writes are same-origin only; no ambient cross-site CSRF or proxy-origin guessing.
    if (r.method !== "GET" && r.headers.get("origin") !== origin) return err(403, "invalid_origin")
    return await asActor({ actor: `user:${s.user.id}`, userId: s.user.id, op: `engine:${r.method}:${u.pathname}` }, async () => {
      const b = r.method === "GET" || r.method === "DELETE" ? {} : await data(r)
      if (p[0] === "apps") {
        if (!await platform(s.user.id, pool,r.method==="GET")) return err(403, "forbidden")
        const app = p[1]
        if (!app && r.method === "GET") return reply({items:(await pool.query(`select a.app,a.audience,a.client_id,a.registry_url,a.registry_hash,a.registry_fetched_at,c.disabled,c."redirectUris" redirects from acl_app a join "oauthClient" c on c."clientId"=a.client_id order by a.app`)).rows})
        if (!app || !APP.test(app) || ["auth","system","platform"].includes(app)) return err(400, "invalid_app")
        if (p[2] === "pull" && r.method === "POST") {
          const a = (await pool.query(`select client_id,registry_url from acl_app where app=$1`, [app])).rows[0]
          if (!a?.registry_url) return err(404, "not_found")
          const fetched = await fetchRegistry(a.registry_url)
          if (!await platform(s.user.id,pool)) return err(403,"forbidden")
          const result = await registerApp(app,a.client_id,{ ...fetched.body, ...(b.confirm_removals && { confirm_removals:b.confirm_removals }), ...(b.confirm_restores && { confirm_restores:b.confirm_restores }) },Object.fromEntries(r.headers),a.registry_url,(c) => platform(s.user.id,c))
          await pool.query(`update acl_app set registry_hash=$2,registry_fetched_at=now() where app=$1 and registry_url=$3`,[app,fetched.hash,a.registry_url])
          return reply(result)
        }
        return transaction(async (c) => {
          if (!await platform(s.user.id,c,r.method==="GET")) return err(403,"forbidden")
          const a = (await c.query(`select client_id from acl_app where app=$1 for update`,[app])).rows[0]
          if (r.method === "POST" && !p[2]) {
            if (a) return err(409,"conflict")
            return reply(await provisionApp(c,s.user.id,app,b),201)
          }
          if (!a) return err(404,"not_found")
          if (r.method === "GET" && !p[2]) return reply((await c.query(`select a.app,a.audience,a.client_id,a.registry_url,a.registry_hash,a.registry_fetched_at,c.disabled,c."redirectUris" redirects from acl_app a join "oauthClient" c on c."clientId"=a.client_id where a.app=$1`,[app])).rows[0])
          if (r.method === "POST" && ["rotate-secret","revoke-old"].includes(p[2]!)) {
            const row = (await c.query(`select "clientSecret" secret from "oauthClient" where "clientId"=$1 for update`,[a.client_id])).rows[0]
            const current = row.secret.split(" ")[0]
            if (p[2] === "rotate-secret" && row.secret.includes(" ")) return err(409,"rotation_pending")
            const secret = p[2] === "rotate-secret" ? randomBytes(32).toString("base64url") : null
            await c.query(`update "oauthClient" set "clientSecret"=$2,"updatedAt"=now() where "clientId"=$1`,[a.client_id,secret ? `${hashSecret(secret)} ${current}` : current])
            return reply(secret ? { client_secret:secret } : { ok:true })
          }
          if (r.method === "PATCH" && !p[2]) {
            if (Object.keys(b).some((k) => !["disabled","redirects","registry_url","launch_url"].includes(k))) return err(400,"invalid_request")
            if ("launch_url" in b) {
              if (!a.client_id) return err(404,"not_found")
              await c.query(`update acl_app set launch_url=$2 where app=$1 and launch_url is distinct from $2`, [app, launchUrl(b.launch_url)])
            }
            if ("disabled" in b) {
              if (typeof b.disabled !== "boolean") return err(400,"invalid_request")
              await c.query(`update "oauthClient" set disabled=$2,"updatedAt"=now() where "clientId"=$1`,[a.client_id,b.disabled])
            }
            if ("redirects" in b) {
              const rs = redirects(b.redirects)
              await c.query(`update "oauthClient" set "redirectUris"=$2,"grantTypes"=$3,"responseTypes"=$4,"postLogoutRedirectUris"=$5,"updatedAt"=now() where "clientId"=$1`,
                [a.client_id,JSON.stringify(rs),JSON.stringify(["client_credentials",...(rs.length?["authorization_code","refresh_token"]:[])]),JSON.stringify(rs.length?["code"]:[]),JSON.stringify(rs.map((u)=>new URL("/apps/",u).toString()))])
            }
            if ("registry_url" in b) {
              if (b.registry_url !== null) registryTarget(String(b.registry_url))
              await c.query(`update acl_app set registry_url=$2,registry_hash=null,registry_fetched_at=null where app=$1`,[app,b.registry_url])
            }
            return reply({ ok:true })
          }
          return err(404,"not_found")
        })
      }
      if (p[0] === "orgs" && ID.test(p[1] ?? "") && p[2] === "templates") return transaction(async (c) => {
        const org = p[1]!, id = p[3]
        await policyAdmin(s.user.id,org,c)
        if (r.method === "GET" && !id) return reply({items:(await c.query(`select id,name,permissions,version from acl_template where org_id=$1 order by id`,[org])).rows})
        if (!id || !/^[a-z][a-z0-9_-]{0,47}$/.test(id)) return err(400,"invalid_template")
        if (p[4] === "members" && ID.test(p[5] ?? "")) {
          const member = p[5]!
          if (!(await c.query(`select 1 from member where id=$1 and "organizationId"=$2`,[member,org])).rowCount) return err(404,"not_found")
          if (r.method === "PUT") await c.query(`insert into acl_attachment values($1,$2,$3) on conflict do nothing`,[org,id,member])
          else if (r.method === "DELETE") await c.query(`delete from acl_attachment where org_id=$1 and template_id=$2 and member_id=$3`,[org,id,member])
          else return err(404,"not_found")
          return reply({ ok:true })
        }
        if (r.method === "GET") return reply({items:(await c.query(`select member_id from acl_attachment where org_id=$1 and template_id=$2 order by member_id`,[org,id])).rows})
        if (r.method === "DELETE") { await c.query(`delete from acl_template where org_id=$1 and id=$2`,[org,id]); return reply({ ok:true }) }
        if (r.method !== "PUT") return err(404,"not_found")
        if (!Array.isArray(b.permissions) || b.permissions.length>512 || !b.permissions.every((p: unknown) => typeof p === "string" && p.length<=128 && PERM.test(p) && !/^(auth|platform|system):/.test(p) && !approvalOwnedWrite(p))
          || typeof b.name !== "string" || !b.name.length || b.name.length>128 || !Number.isSafeInteger(b.version) || b.version<1) return err(400,"invalid_template")
        const ancestry = (await chains([org],c)).get(org)!
        const apps = [...new Set((b.permissions as string[]).map((p) => p.split(":")[0]!))]
        const allowed = new Set((await Promise.all(apps.map((app) => pathCeiling(ancestry.path,app,c)))).flat())
        if (!b.permissions.every((p: string) => allowed.has(p))) return err(403,"outside_ceiling")
        const old = (await c.query(`select version from acl_template where org_id=$1 and id=$2`,[org,id])).rows[0]
        if (old && old.version !== b.version-1) return err(409,"template_version")
        if (!old && b.version !== 1) return err(409,"template_version")
        await c.query(`insert into acl_template values($1,$2,$3,$4,$5) on conflict(org_id,id) do update set name=excluded.name,permissions=excluded.permissions,version=excluded.version`,[org,id,b.name,JSON.stringify([...new Set(b.permissions)].sort()),b.version])
        return reply({ id,version:b.version })
      })
      return err(404,"not_found")
    })
  } catch (e) {
    if (e instanceof ManifestError) return Response.json({ type:"about:blank",title:e.code,status:e.status,code:e.code,detail:e.message,...e.extra },{ status:e.status,headers:{ "content-type":"application/problem+json","cache-control":"no-store",...(e.status===401?{"www-authenticate":"Bearer"}:{}) } })
    if ((e as {code?:string})?.code==="23505") return reply({code:"conflict"},409)
    // Do not serialize DB/provider errors: they may include credential-bearing queries.
    console.error("engine request failed", e instanceof Error ? e.name : "unknown")
    return reply({ code:"unavailable" },503)
  }
}
