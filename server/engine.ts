// Noovoleum extensions: not CAEP/SSF, not a replacement grant token.
import { createHash, createHmac, randomBytes, randomInt, randomUUID } from "node:crypto"
import type { SAMLConfig } from "@better-auth/sso"
import { verifyAuthenticationResponse, type AuthenticationResponseJSON } from "@simplewebauthn/server"
import { auth, emailFrom, passkeyRp, sendCode, sendMail, ssoEnabled } from "./auth.ts"
import { addressInUrl, writeAudit, type AuditEvent } from "./audit-write.ts"
import { factorEmail, ownerChangeEmail } from "./code-email.ts"
import { activeUser, asActor, pool, readSnapshot, type Reader, transaction } from "./db.ts"
export { transaction }
import { checkPin, hasFactor, hashPin, pinStands, storePin, validPin } from "./pin.ts"
import { device } from "../shared/device.ts"
import { easyPin, needsStrong } from "../shared/step-up.ts"
import { assertPlatformOwners, chains, ELEVATION_DECIDE, ELEVATION_REQUEST, ManifestError, orgAccess, pathCeiling, platformOrgId, platformRoleGrants, ceiling, applyRegistryCandidate, registerApp, setCustomPermissions, platformCapability, platformPermissions, rolePermissions, tenantAdmin, orgMay, mayGive, mayChange, permissionMap, storedPermissions, roleRefusal, ROLE_NAME, PLATFORM_ROLES, roleTokens, unsafeText, sameSet } from "./acl.ts"
import { approvalOwnedWrite, platformOrgGrantable, TEMPLATE_MAX, tenantGrantable } from "../shared/grants.ts"
import { cleanRedirect, endAgents, hashSecret, hasPassword, mailedCode, platformRosterReader, stripLoopbackRedirectPort, tick, totpVerified, verifyMachineToken, verifyUserToken } from "./guards.ts"
import { changelog } from "./changelog.ts"
import { instanceAdmin, storedInstanceAdminDomains } from "./instance-admin.ts"
import { issuer, listKeys, origin, signNotification } from "./keys.ts"
import { isMcpAudience, MCP_ADMIN_TOOLS, MCP_RESOURCE, MCP_SCOPES } from "./mcp-resource.ts"
import { appMcpUrl } from "./outbound.ts"
import { insertKeyRotationRequest, listKeyRotationRequests } from "./key-rotation-requests.ts"
import type { ElevationRequestRow } from "./elevation-requests.ts"
import { parseCookies } from "better-call"
import { confirmationRoute } from "./confirmation.ts"
import { recordId, SLUG, USERNAME, usernameOf } from "./identity.ts"
import { registryDiff, registryTarget, stageRegistry } from "./registry.ts"
import { authorizationWakeup } from "./wakeup.ts"
import { appOverview } from "./my-apps.ts"
import { SSO_DOMAINS_KEY, normalizeSsoDomains, securitySettings, writeSsoDomains } from "./settings.ts"
import { CONNECTION_ID, OIDC_KEYS, RESERVED_PROVIDER_IDS, SAML_KEYS, beginLink, completeOidcConfig, completeSamlConfig, configHash, connectionIdentity, domainClaimable, idpLinkRefusal, linkCount, linkReturn, entryPointUrl, normalizeDomain, providerFetch, presentConnection, readLinkState, requestChallengeToken, samlLinkRequest, samlSigningCerts, spMetadataXml, ssoCapable, ssoReadable, strandedAccounts, verifyChallenge, verifyLinkIdToken } from "./sso.ts"
import { socialSignIn } from "./auth.ts"
import { PNG } from "pngjs"
import { z } from "zod"

const ID = /^[A-Za-z0-9_-]{1,64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INSTANT_US = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/
const validInstantUs = (value: string) => {
  const m = INSTANT_US.exec(value)
  if (!m) return false
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number)
  if (year! < 1000) return false
  const t = new Date(Date.UTC(year!, month! - 1, day, hour, minute, second))
  return t.getUTCFullYear() === year && t.getUTCMonth() === month! - 1 && t.getUTCDate() === day
    && t.getUTCHours() === hour && t.getUTCMinutes() === minute && t.getUTCSeconds() === second
}
const APP = /^[a-z][a-z0-9_-]{1,31}$/
export const PERM = /^[a-z][a-z0-9_-]{1,31}:[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*:[a-z][a-z0-9_-]{0,31}$/
const err = (s: number, code: string): never => { throw new ManifestError(s, code) }
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
// §3 row 2 / §5: the signed-in link's own callback (a browser GET from the IdP) and where its outcome lands — the
// console's Account security page, ?sso=linked or a refusal code. Nothing is echoed but that code.
// The callback is served at `${origin}/v1/engine/...`: `issuer` carries the /api/auth base path (keys.ts), which
// main.ts routes to Better Auth, not here.
const LINK_CALLBACK = `${origin}/v1/engine/sso/link/callback`
const appRevision = async (c: Reader, app: string) => String((await c.query(`select coalesce(max(revision),0)::text r from acl_change where app=$1`, [app])).rows[0].r)
export const boundedBody = async (r: Request, max = 256 * 1024) => {
  const reader = r.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader) try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) { await reader.cancel(); return err(400, "body_limit") }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks)
}
const data = async (r: Request) => {
  const text = (await boundedBody(r)).toString("utf8")
  try { const v = JSON.parse(text); if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, any> } catch { /* invalid */ }
  return err(400, "invalid_request")
}
export function checkedIcon(bytes: Buffer) {
  if (bytes.length < 33 || bytes.subarray(0,8).toString("hex") !== "89504e470d0a1a0a" || bytes.toString("ascii",12,16) !== "IHDR" || bytes.readUInt32BE(8) !== 13) return err(400,"invalid_icon")
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  // Non-interlaced, 8-bit PNG keeps the decoder's allocations bounded by these dimensions.
  if (!width || !height || width>256 || height>256 || bytes[24]!==8 || bytes[28]!==0) return err(400,"invalid_icon")
  // The decoder accepts later IHDR chunks; validate the whole envelope so its
  // dimensions and inflate mode cannot change after the initial bounds check.
  let end = false
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset), type = bytes.toString("ascii",offset+4,offset+8)
    offset += length + 12
    if (offset > bytes.length || type === "IHDR") return err(400,"invalid_icon")
    if (type === "IEND") { end = length === 0 && offset === bytes.length; break }
  }
  if (!end) return err(400,"invalid_icon")
  let encoded: Buffer
  try { encoded = PNG.sync.write(PNG.sync.read(bytes)) } catch { return err(400,"invalid_icon") }
  if (encoded.length>256*1024) return err(400,"invalid_icon")
  return encoded
}
const PICTURE = { "content-type":"image/png", "cache-control":"private, no-store", "x-content-type-options":"nosniff" }
const setAvatar = (c: Reader, table: "user_avatar" | "org_avatar", id: string, png: Buffer | null) => png
  ? c.query(`insert into ${table}(id,png) values($1,$2) on conflict (id) do update set png=excluded.png,updated_at=now()`,[id,png])
  : c.query(`delete from ${table} where id=$1`,[id])
const slugTaken = (e: unknown) => { if ((e as { code?: string }).code === "23505") return err(409, "slug_taken"); throw e }
const appFields = `a.app,a.audience,a.client_id,a.registry_url,reg.hash registry_hash,reg.fetched_at registry_fetched_at,reg.error registry_error,
  case when a.registry_url is not null and (reg.fetched_at is null or reg.fetched_at < clock_timestamp() - interval '2 hours') then true else false end registry_stale,
  reg.candidate is not null registry_candidate,
  a.manifest is not null has_manifest,c.disabled,c."redirectUris" redirects,
  coalesce(a.manifest->'permissions','{}'::jsonb) manifest_permissions,coalesce(a.custom_permissions,'{}'::jsonb) custom_permissions,
  coalesce(a.display_name_override,a.manifest->>'display_name',a.app) display_name,a.display_name_override,a.launch_url,
  a.icon_png is not null has_icon,c.scopes,c."clientCredentialsScopes" machine_scopes,c."grantTypes" grant_types,
  c."tokenEndpointAuthMethod" token_auth_method,c."requirePKCE" require_pkce,c."skipConsent" skip_consent,
  position(' ' in coalesce(c."clientSecret",''))>0 rotation_pending`
const appJoin = `acl_app a join "oauthClient" c on c."clientId"=a.client_id left join acl_registry reg on reg.app=a.app`
/** Public engine shape: never expose the fetched candidate itself, only its reviewed permission diff. */
const withRegistryDiff = async (c: Reader, row: Record<string, any>) => {
  const { registry_candidate: staged, ...out } = row
  return { ...out, registry_diff: staged ? await registryDiff(c, row.app) : null }
}
const platform = (user: string,c: Reader,read=false) => platformCapability(user,read?"auth:app:read":"auth:app:manage",c)
const hasStaffRole = (role: string) => roleTokens(role).some((r) => r.toLowerCase().startsWith("platform_"))
const hasOwnerRole = (role: string) => roleTokens(role).some((r) => r === "platform_owner")
/** Nobody acts on themselves here, nor on anyone who holds an instance role, whatever confirms it. Ask after the permission. */
const protectedUser = async (c: Reader, actor: string, id: string) => {
  if (actor === id || hasStaffRole((await pinnedRole(c, id))?.role ?? "")) return err(403, "protected_user")
}
const pinnedRole = async (c: Reader, user: string) => {
  const {rows} = await c.query<{id: string; role: string}>(`select m.id,m.role from member m join noov_platform p on p.org_id=m."organizationId" where m."userId"=$1 limit 2`,[user])
  if (rows.length > 1) return err(409,"ambiguous_platform_membership")
  return rows[0]
}

type Action = { request: Request; body: Record<string, unknown>; cookies: string[]; locked?: boolean }
type Decision = { ownerChanged?: boolean; held?: string[]; locked?: boolean }
const cookieName = (level: string) => `__Host-noov.confirm.${level}`
const cookieHash = (token: string) => createHash("sha256").update(token).digest("hex")
// Stable across a use, a rename and a pending enrolment. Keep the inputs in the database.
const methodsDigest = `encode(sha256(convert_to(jsonb_build_array(
  (select jsonb_agg(jsonb_build_array(p.id,p."publicKey") order by p.id) from passkey p where p."userId"=$1),
  (select hash from user_pin where user_id=$1),
  (select jsonb_agg(jsonb_build_array(t.id,t.secret) order by t.id) from "twoFactor" t join "user" u on u.id=t."userId"
    where t."userId"=$1 and t.verified is true and u."twoFactorEnabled" is true)
)::text,'UTF8')),'hex')`

/** Check before asking, then again on the action's connection under the access lock. A supplied answer is always checked,
 *  even when a request without one could proceed. Factor changes never read or create a confirmation window. */
export async function stepUp(actor: string, sid: string, required: string | string[], action: Action | "passkey" | "pin",
  authorized?: (c: Reader) => Promise<boolean>, answer?: { method?: unknown; code?: unknown }) {
  const permissions = Array.isArray(required) ? required : [required]
  const check = authorized ?? (async (c: Reader) => {
    const actual = await platformPermissions(actor, c)
    return permissions.every((permission) => actual.includes(permission))
  })
  if (!await readSnapshot(check)) return err(403,"forbidden")
  const purpose = typeof action === "string" ? action : undefined
  const browser = typeof action === "object" ? action : undefined
  const { method, code } = browser?.body ?? answer ?? {}
  const route = (locked?: boolean) => browser && confirmationRoute(browser.request.method, new URL(browser.request.url).pathname, browser.body, locked)
  const rule = route(browser?.locked)?.rule
  const identifier = (level: string) => `noov:step-up-window:${level}:${actor}:${sid}`
  const live = async (c: Reader) => {
    if (!await activeUser(actor,c) || !(await c.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp()`, [sid,actor])).rowCount)
      return err(403,"step_up_required")
  }
  const earlier = async (c: Reader, held: string[]) => {
    const cookies = parseCookies(browser!.request.headers.get("cookie") ?? "")
    for (const level of needsStrong(held) ? ["strong"] : ["strong", "pin"]) {
      const token = cookies.get(cookieName(level))
      if (!token) continue
      const { rows: [row, extra] } = await c.query<{ proof: string; id: string }>(`select id,value::jsonb->>'proof' proof from verification
        where identifier=$2 and "expiresAt">clock_timestamp() and value::jsonb->>'cookie'=$3 and value::jsonb->>'methods'=${methodsDigest} limit 2`,
        [actor, identifier(level), cookieHash(token)])
      if (row && !extra) return row
    }
    return err(403,"step_up_required")
  }
  const supplied = method !== undefined || code !== undefined
  const spend = supplied ? await checkAnswer(actor, sid, permissions, method, code, purpose) : undefined
  const previous = !spend && rule !== "plain" ? await readSnapshot(async (c) => {
    if (rule !== "window") return err(403,"step_up_required")
    await live(c)
    return earlier(c, permissions)
  }) : undefined
  const proof = spend?.proof ?? previous?.proof ?? "plain"
  return Object.assign(async (c: Reader, decision: Decision = {}) => {
    if (!await check(c)) return err(403,"step_up_required")
    const current = route(decision.locked)
    const held = decision.held ?? permissions
    if (method === "pin" && purpose !== "pin" && needsStrong(held)) return err(403,"step_up_strong_required")
    if (spend) await spend(c)
    await live(c)
    if (!browser || !current) {
      if (!purpose || !spend) return err(403,"step_up_required")
      return
    }
    if (!spend) {
      if (current.rule === "plain") return
      if (decision.ownerChanged || !previous || current.rule !== "window" || (await earlier(c, held)).id !== previous.id) return err(403,"step_up_required")
    } else if (current.rule === "window" && !decision.ownerChanged) {
      const level = method === "pin" ? "pin" : "strong", token = randomBytes(32).toString("base64url")
      await c.query(`delete from verification where identifier=$1`, [identifier(level)])
      await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt")
        values($2,$3,jsonb_build_object('proof',$4::text,'cookie',$5::text,'methods',${methodsDigest})::text,
          clock_timestamp()+interval '10 minutes',clock_timestamp(),clock_timestamp())`, [actor, randomUUID(), identifier(level), proof, cookieHash(token)])
      browser.cookies.push(`${cookieName(level)}=${token}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Strict`)
    }
    await writeAudit(c, `user:${actor}`, "confirmation.used", { operation: current.operation, method: proof.split(":")[0], fresh: !!spend }, undefined, false)
  }, { proof })
}

/** A single-use answer. Only a factor change may spend a mailed code. */
async function checkAnswer(actor: string, sid: string, permissions: string[], method: unknown, code: unknown, purpose?: "passkey" | "pin") {
  const started = Date.now()
  const fresh = async (c: Reader) => {
    if (!(await c.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp()`, [sid, actor])).rowCount
      || Date.now()-started>60_000) return err(403,"step_up_required")
  }
  if (method === "pin") {
    // Decided before the PIN is tried, so it costs no try. An action that names no permission is refused as well; only
    // changing the PIN itself takes the old one.
    if (purpose !== "pin" && needsStrong(permissions)) return err(403,"step_up_strong_required")
    if (!validPin(code)) return err(403,"step_up_required")
    // Its own counter: a PIN neither counts on nor clears the limit the other methods share.
    const tried = await checkPin((await auth.$context).secret, actor, code)
    if ("refused" in tried) {
      if (tried.refused === "wrong") throw new ManifestError(403, "step_up_pin_wrong", "step_up_pin_wrong", { left: tried.left })
      return err(403, tried.refused === "none" ? "step_up_required" : `step_up_pin_${tried.refused}`)
    }
    return Object.assign(async (c: Reader) => {
      if (!await pinStands(c, actor, tried.ok)) return err(403,"step_up_required")
      await fresh(c)
    }, { proof: "pin" })
  }
  // A passkey's `code` is the browser's assertion object; the library judges the rest of its shape.
  const credential = method === "passkey" ? (code as { id?: unknown } | null | undefined)?.id : undefined
  const assertion = typeof credential === "string" && /^[\w-]{1,1400}$/.test(credential) ? code as AuthenticationResponseJSON : undefined
  const digits = (method === "totp" || (method === "email" && typeof purpose === "string")) && typeof code === "string" && /^\d{6}$/.test(code) ? code : undefined
  if (!assertion && !digits) return err(403,"step_up_required")
  if (method === "email" && !emailFrom) return err(403,"step_up_email_unavailable")
  const mailed = `noov:step-up-code:${purpose}:${actor}:${sid}`, challenged = `noov:step-up-passkey:${actor}:${sid}`
  // The row the code proves: the one enrolled authenticator, the live mailed issuance (row id + keyed hash), or this
  // session's live challenge together with the account's own passkey that answered it.
  // Exactly one factor row, or none (r1 #1): the provider's own verifier picks any row for the user and can fall back to
  // the sign-in challenge, so the code is checked here against this row, which the transaction recheck binds again.
  type Passkey = { challenge_id: string; challenge: string; passkey_id: string; public_key: string; counter: number }
  const factor = async (c: Reader, lock = false): Promise<({ proof: string; secret?: string } & Partial<Passkey>)[]> => {
    if (assertion) return (await c.query<{ proof: string } & Passkey>(`select v.id||':'||encode(sha256(convert_to(jsonb_build_array(p.id,p."publicKey")::text,'UTF8')),'hex') proof,
        v.id challenge_id,v.value challenge,p.id passkey_id,p."publicKey" public_key,p.counter
      from passkey p join verification v on v.identifier=$3 and v."expiresAt">clock_timestamp()
      join session s on s."userId"=p."userId" and s.id=$2 and s."expiresAt">clock_timestamp()
      where p."userId"=$1 and p."credentialID"=$4${lock ? " for update of p" : ""} limit 2`, [actor, sid, challenged, assertion.id])).rows
    if (method === "email") {
      const { rows } = await c.query<{ proof: string }>(`select v.id||':'||split_part(v.value,':',1) proof from verification v
        join session s on s."userId"=$2 and s.id=$3 and s."expiresAt">clock_timestamp()
        where v.identifier=$1 and v."expiresAt">clock_timestamp()`, [mailed, actor, sid])
      return rows
    }
    return (await c.query<{ proof: string; secret: string }>(`select encode(sha256(convert_to(jsonb_build_array(t.id,t.secret)::text,'UTF8')),'hex') proof,t.secret
      from "twoFactor" t join "user" u on u.id=t."userId" and u."twoFactorEnabled" is true
      join session s on s."userId"=u.id and s.id=$2 and s."expiresAt">clock_timestamp()
      where t."userId"=$1 and t.verified is true${lock ? " for share of t" : ""} limit 2`, [actor, sid])).rows
  }
  const attempt = `noov:step-up-attempt:${actor}`
  /** The mailed code's row id and digest from its proof string `id:digest`. */
  const issuance = (proof: string) => { const id = proof.slice(0, proof.indexOf(":")); return { id, digest: proof.slice(id.length + 1) } }
  // A refusal returns, not throws, wherever a write must survive it (the counted try, the attempt limit).
  type Checked = { proof: string; counter?: number } | { refused: "step_up_required" | "step_up_rate_limit" | "step_up_failed" | "step_up_locked" | "step_up_passkey_failed" }
  const checked = await transaction(async (c): Promise<Checked> => {
    const [row, extra] = await factor(c)
    // No live challenge, or a passkey that isn't this account's: asking again gives a new challenge.
    if (!row || extra) return { refused: assertion ? "step_up_passkey_failed" : "step_up_required" }
    if (!await tick(c, attempt, 5, "5 minutes")) return { refused: "step_up_rate_limit" }
    if (assertion) {
      const answer = await verifyAuthenticationResponse({ response: assertion, expectedChallenge: row.challenge!, expectedOrigin: passkeyRp.origin, expectedRPID: passkeyRp.id,
        credential: { id: assertion.id, publicKey: new Uint8Array(Buffer.from(row.public_key!, "base64")), counter: Number(row.counter) },
        requireUserVerification: true }).catch(() => undefined) // every refusal is a throw; its text can quote the client's data
      return answer?.verified ? { proof: row.proof, counter: answer.authenticationInfo.newCounter } : { refused: "step_up_passkey_failed" }
    }
    if (method === "email") {
      const { id } = issuance(row.proof)
      const verdict = await mailedCode(c, (await auth.$context).secret, id, digits!)
      if (verdict !== "ok") return { refused: verdict === "locked" ? "step_up_locked" : verdict === "gone" ? "step_up_required" : "step_up_failed" }
    } else {
      // The plugin's own encryption and verifier settings (totp/index.mjs): 6 digits, a 30 s period, ±1 period.
      if (!await totpVerified((await auth.$context).secretConfig, row.secret!, digits!)) return { refused: "step_up_failed" }
    }
    return { proof: row.proof }
  })
  if ("refused" in checked) return err(checked.refused==="step_up_rate_limit" ? 429 : 403, checked.refused)
  const replay = `noov:step-up-used:${actor}:${createHmac("sha256",(await auth.$context).secret).update(digits ?? "").digest("base64url")}`
  return Object.assign(async (c: Reader) => {
    const [row, extra] = await factor(c,true)
    if (!row || extra || checked.proof!==row.proof) return err(403,"step_up_required")
    if (assertion) {
      // One challenge confirms one action: locked before it is spent, like the mailed code below.
      if (!(await c.query(`select id from verification where id=$1 and identifier=$2 for update`, [row.challenge_id, challenged])).rowCount) return err(403,"step_up_required")
      await fresh(c)
      if ((await c.query(`delete from verification where id=$1 and identifier=$2 and "expiresAt">clock_timestamp() returning id`, [row.challenge_id, challenged])).rowCount !== 1) return err(403,"step_up_required")
      // Passkeys that count their uses must move forward (a copied key does not); synced ones always say 0.
      if (checked.counter && !(await c.query(`update passkey set counter=$2 where id=$1 and counter<$2`, [row.passkey_id, checked.counter])).rowCount) return err(403,"step_up_required")
    } else if (method === "email") {
      // Lock before spending: the provider's expiry sweep is outside the ACL lock, and a DELETE that waits for a
      // lock-only holder need not re-evaluate its expiry predicate. Check expiry and the current attempt count in the
      // delete, under the row lock. An intervening miss below the limit doesn't change which issuance was checked.
      const { id, digest } = issuance(row.proof)
      if (!(await c.query(`select id from verification where id=$1 and identifier=$2 for update`, [id, mailed])).rowCount) return err(403,"step_up_required")
      await fresh(c)
      if ((await c.query(`delete from verification where id=$1 and identifier=$2 and split_part(value,':',1)=$3
        and split_part(value,':',2) in ('0','1','2') and "expiresAt">clock_timestamp() returning id`, [id, mailed, digest])).rowCount !== 1) return err(403,"step_up_required")
    } else {
      // Good for exactly one action. A code stays verifiable for up to 90 s (±1 period) and a verified request has 60 s to
      // commit, so a replay can arrive 150 s after the first one was spent: the marker outlives that whole window (r1 #2).
      if ((await c.query(`select 1 from verification where identifier=$1 and "expiresAt">clock_timestamp()`,[replay])).rowCount) return err(409,"step_up_replayed")
      await c.query(`delete from verification where starts_with(identifier,$1) and "expiresAt"<=clock_timestamp()`,[`noov:step-up-used:${actor}:`])
      await fresh(c)
      await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,'used',clock_timestamp()+interval '3 minutes',now(),now())`,[randomUUID(),replay])
    }
    await c.query(`delete from verification where identifier=$1`,[attempt])
  }, { proof: assertion ? `passkey:${checked.proof}` : method === "email" ? `email:${checked.proof}` : `totp:${replay}` })
}

/** POST /v1/step-up/passkey: the WebAuthn request options for one confirmation by this session. One live challenge per
 *  session, two minutes; a new one replaces the old. At most ten a minute per user: each is a write under the ACL lock.
 *  It is not a sign-in challenge, and a sign-in's answer is not taken here. */
async function passkeyChallenge(r: Request) {
  if (r.headers.get("origin") !== origin) return err(403, "invalid_origin")
  const { active: s } = await auth.api.noovLiveSession({ headers: r.headers })
  if (!s || !await activeUser(s.user.id)) return err(401, "unauthorized")
  if ((await boundedBody(r)).length) return err(400,"invalid_request")
  const userId = s.user.id, identifier = `noov:step-up-passkey:${userId}:${s.session.id}`, challenge = randomBytes(32).toString("base64url")
  return asActor({ actor: `user:${userId}`, userId, op: "step-up.passkey" }, () => transaction(async (c) => {
    const { rows } = await c.query<{ id: string; transports: string | null }>(`select "credentialID" id,transports from passkey where "userId"=$1 order by "createdAt",id`, [userId])
    if (!rows.length) return err(404,"step_up_passkey_unavailable")
    if (!await tick(c, `noov:step-up-challenge:${userId}`, 10, "1 minute")) return err(429,"step_up_passkey_limit")
    await c.query(`delete from verification where identifier=$1`, [identifier])
    await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,$3,clock_timestamp()+interval '2 minutes',now(),now())`, [randomUUID(), identifier, challenge])
    return reply({ challenge, rpId: passkeyRp.id, timeout: 120_000, userVerification: "required",
      allowCredentials: rows.map(({ id, transports }) => ({ type: "public-key", id, ...(transports && { transports: transports.split(",") }) })) })
  }))
}

/** May this session set the account's first factor with nothing more? Only while there is none, and within ten minutes of
 *  signing in. Ask again in the transaction that writes: another request may have set one meanwhile. */
const firstFactor = async (c: Reader, userId: string, sid: string) => !await hasFactor(c, userId)
  && !!(await c.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp() and "createdAt">clock_timestamp()-interval '10 minutes'`, [sid, userId])).rowCount
const given = (header: string | null) => {
  try { const v = JSON.parse(header ?? "null"); if (v && typeof v === "object") return v as { method?: unknown; code?: unknown } } catch { /* no proof */ }
}

/** The provider's request for registration options, which alone yields a challenge: a confirmation in `x-auth-confirm`
 *  (`{method, code}` as JSON) is spent here, or the account may set its first factor. The answer is stored in that challenge
 *  (guards.ts) and read back when the passkey is saved: "first" is refused once a factor exists. */
export async function confirmPasskeyEnrolment(userId: string, sid: string, header: string | null): Promise<"proved" | "first"> {
  const proof = given(header)
  if (!proof) return await readSnapshot((c) => firstFactor(c, userId, sid)) ? "first" : err(403,"step_up_required")
  await transaction(await stepUp(userId, sid, [], "passkey", async () => true, proof))
  return "proved"
}
/** Removing a passkey: the same proof as adding one, spent in the transaction that deletes it (signin-lock.ts). */
export const confirmPasskeyRemoval = (userId: string, sid: string, header: string | null) => {
  const proof = given(header)
  return stepUp(userId, sid, [], "passkey", async () => true, proof)
}

/** POST /v1/step-up/pin `{pin, method?, code?}`: set, change or reset the PIN of the signed-in person. The code and the new
 *  PIN arrive together, so nothing is left half done, and an easy PIN is refused before a code is spent. */
async function setPin(r: Request) {
  if (r.headers.get("origin") !== origin) return err(403, "invalid_origin")
  const { active: s } = await auth.api.noovLiveSession({ headers: r.headers })
  if (!s || !await activeUser(s.user.id)) return err(401, "unauthorized")
  const b = await data(r), userId = s.user.id, sid = s.session.id
  if (Object.keys(b).some((k) => !["pin", "method", "code"].includes(k)) || !validPin(b.pin)) return err(400,"invalid_pin")
  if (easyPin(b.pin)) return err(400,"easy_pin")
  const pin = b.pin
  return asActor({ actor: `user:${userId}`, userId, op: "step-up.pin" }, async () => {
    const proven = b.method !== undefined
    if (!proven && !await readSnapshot((c) => firstFactor(c, userId, sid))) return err(403,"step_up_required")
    const verify = proven ? await stepUp(userId, sid, [], "pin", async () => true, b) : undefined
    const stored = await hashPin((await auth.$context).secret, userId, pin)
    const reset = await transaction(async (c) => {
      if (verify) await verify(c)
      else if (!await firstFactor(c, userId, sid)) return err(403,"step_up_required")
      return storePin(c, userId, stored)
    })
    if (emailFrom) void sendMail(s.user.email, () => factorEmail(reset ? "pin-changed" : "pin-set"))
    return reply({ ok: true })
  })
}

/** POST /v1/step-up/email-code: mail a code to the signed-in user, for one `purpose`: "pin" to set or reset the PIN, "passkey"
 *  to add or remove one, or "enroll" to enrol an authenticator on an account with no password (enrollment.ts verifies it on
 *  the provider routes). It never confirms an action.
 *  One live code per session and purpose, five minutes, three wrong tries; a new one replaces the old. At most five
 *  mails per user in the trailing 15 minutes, and one per session and purpose every 30 seconds: SES is shared with
 *  sign-in. Each send leaves its own record for both, so the cooldown outlives the code it mailed and the budget does
 *  not reset at a fixed window's edge. The send runs outside the ACL lock; a failed send withdraws the one issuance it
 *  tried to mail and that send's record. */
async function mailStepUpCode(r: Request) {
  if (!emailFrom) return err(404,"step_up_email_unavailable")
  if (r.headers.get("origin") !== origin) return err(403, "invalid_origin")
  const { active: s } = await auth.api.noovLiveSession({ headers: r.headers })
  if (!s || !await activeUser(s.user.id)) return err(401, "unauthorized")
  const b = await data(r), purpose: unknown = b.purpose
  if (Object.keys(b).length !== 1 || (purpose !== "pin" && purpose !== "passkey" && purpose !== "enroll")) return err(400,"invalid_request")
  const enroll = purpose === "enroll", userId = s.user.id, sid = s.session.id
  const identifier = `noov:step-up-${enroll ? "enroll" : `code:${purpose}`}:${userId}:${sid}`
  const sends = `noov:step-up-send:${userId}`
  const code = String(randomInt(1_000_000)).padStart(6,"0")
  const value = `${createHmac("sha256",(await auth.$context).secret).update(code).digest("base64url")}:0`
  const issuance = randomUUID(), sent = randomUUID()
  return asActor({ actor: `user:${userId}`, userId, op: `step-up.email-code${enroll ? ".enroll" : ""}` }, async () => {
    await transaction(async (c) => {
      // An account that has a password proves it with the password, and one already set up has nothing to enrol.
      if (enroll && (await hasPassword(userId,c) || (await c.query(`select 1 from "twoFactor" where "userId"=$1 and verified is true`,[userId])).rowCount)) return err(403,"forbidden")
      // Still this live session when it spends its budget (r2 C5): the lookup above ran before the body arrived.
      if (!(await c.query(`select 1 from session where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp()`, [sid, userId])).rowCount) return err(401, "unauthorized")
      await c.query(`delete from verification where identifier=$1 and "createdAt"<=clock_timestamp()-interval '15 minutes'`, [sends])
      if ((await c.query(`select 1 from verification where identifier=$1 and value=$2 and "createdAt">clock_timestamp()-interval '30 seconds'`, [sends, `${purpose}:${sid}`])).rowCount) return err(429,"step_up_send_limit")
      if (Number((await c.query(`select count(*)::int n from verification where identifier=$1`, [sends])).rows[0]!.n) >= 5) return err(429,"step_up_send_budget")
      await c.query(`delete from verification where identifier=$1`,[identifier])
      await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,$3,clock_timestamp()+interval '5 minutes',now(),now())`,[issuance,identifier,value])
      await c.query(`insert into verification(id,identifier,value,"expiresAt","createdAt","updatedAt") values($1,$2,$3,clock_timestamp()+interval '15 minutes',clock_timestamp(),clock_timestamp())`,[sent,sends,`${purpose}:${sid}`])
    })
    if (!await sendCode(s.user.email, code, "confirmation")) {
      // By their own ids: wrong tries rewrite the code row's value while this send is in flight (r1 #6).
      await pool.query(`delete from verification where id=any($1::text[])`, [[issuance, sent]])
      return err(503,"unavailable")
    }
    await writeAudit(pool, `user:${userId}`, "code.sent", { userId, purpose })
    return reply({ ok: true })
  })
}

async function endSessions(tokens: string[]) {
  // Provider hooks run outside the ACL lock; they can perform network I/O. A hook can also fail after the row is gone,
  // so a caught failure is a failure only when the browser session is still there. Provider error text is never
  // returned or persisted: it can carry query or credential fragments.
  let failed=0
  for (const token of tokens) {
    try { await auth.api.noovEndSession({body:{token}}) }
    catch {
      let remains = true
      try { remains = !!(await pool.query(`select 1 from session where token=$1`, [token])).rowCount } catch { remains = true }
      if (remains) failed++
    }
  }
  return {ok: failed===0, failed}
}

type SessionApp = { id: string; title: string; client_id: string; expires_at: Date | null; grant_ids: string[] }
/** Live OAuth grants hanging off browser sessions, keyed by session id. Generic clients keep their client id as the label. App agents
 *  approved in the session count too: ending it from the console ends them (mcp-gateway.md rule 18). */
async function sessionApps(c: Reader, sids: string[]) {
  const map = new Map<string, SessionApp[]>()
  if (!sids.length) return map
  const { rows } = await c.query<SessionApp & { session_id: string }>(`
    select x.session_id, coalesce(a.app,x.client_id) id,
      coalesce(a.display_name_override,a.manifest->>'display_name',a.app,max(x.agent),x.client_id) title,
      x.client_id, max(x.expires_at) expires_at, array_agg(x.grant_id order by x.grant_id) grant_ids
    from (
      select id grant_id, "sessionId" session_id, "clientId" client_id, "expiresAt" expires_at, null agent from "oauthRefreshToken"
      where "sessionId" = any($1::text[]) and revoked is null and ("expiresAt" is null or "expiresAt" > now())
      union all
      select id grant_id, "sessionId" session_id, "clientId" client_id, "expiresAt" expires_at, null agent from "oauthAccessToken"
      where "sessionId" = any($1::text[]) and revoked is null and ("expiresAt" is null or "expiresAt" > now())
      union all
      select m.id, m.approved_in, m.client_id, (select max(t."expiresAt") from "oauthRefreshToken" t where t."authorizationCodeId"=m.code_identifier), cl.name from mcp_connection m join "oauthClient" cl on cl."clientId"=m.client_id
      where m.approved_in = any($1::text[]) and m.session_id is null
    ) x
    left join acl_app a on a.client_id = x.client_id
    group by x.session_id, x.client_id, a.app, a.display_name_override, a.manifest
    order by x.session_id, title`, [sids])
  for (const row of rows) {
    const { session_id, ...app } = row
    map.set(session_id, [...(map.get(session_id) ?? []), app])
  }
  return map
}

/** Only the self-service route can select own scope. Both platform routes retain their staff and capability checks. */
async function revokeSession(actor: string, operatorSid: string, scope: "own" | { userId: string | null }, sid: string, action: Action, expectedInput?: unknown) {
  const userId = scope === "own" ? actor : scope.userId
  if (expectedInput !== undefined && (!Array.isArray(expectedInput) || expectedInput.length > 200
    || expectedInput.some((id) => typeof id !== "string" || id.length < 1 || id.length > 128))) return err(400, "invalid_request")
  const expected = expectedInput === undefined ? null : [...expectedInput as string[]].sort()
  // Capability first: without it every target answers the same 403, so session ids cannot be probed (r2 N1).
  if (scope !== "own" && !await readSnapshot(async (c) => (await platformPermissions(actor, c)).includes("auth:session:revoke"))) return err(403, "forbidden")
  const inspect = async (c: Reader) => {
    const params = userId !== null ? [sid, userId] : [sid]
    const { rows: [row] } = await c.query<{ token: string; user_id: string; ip: string | null }>(
      `select token,"userId" user_id,"ipAddress" ip from session where id=$1${userId !== null ? ` and "userId"=$2` : ""} and "expiresAt">clock_timestamp()`, params)
    if (!row) return err(404, "not_found")
    if (scope === "own") {
      if (sid === operatorSid) return err(409, "current")
    } else {
      if (actor === row.user_id) return err(409, "current")
      await protectedUser(c, actor, row.user_id)
    }
    const apps = (await sessionApps(c, [sid])).get(sid) ?? []
    const grants = apps.flatMap((app) => app.grant_ids).sort()
    if (expected && (expected.length !== grants.length || expected.some((id, index) => id !== grants[index]))) return err(409, "session_changed")
    return { row, apps }
  }
  // Existence, freshness, ownership, staff protection and the shown grant set are all refusals of the target, so they
  // are decided before a code or one of the operator's five attempts is spent. The locked recheck below catches a race.
  await readSnapshot(inspect)
  const verify = scope === "own"
    ? await stepUp(actor, operatorSid, [], action, async () => true) // inspect binds the target to the actor under the same lock
    : await stepUp(actor, operatorSid, "auth:session:revoke", action)
  const target = await transaction(async (c) => {
    await verify(c)
    const current = await inspect(c)
    // CONSOLE §2 row 8 is stricter than the provider default: offline_access belongs to the browser session here.
    // Mark the refresh rows before deletion nulls their sessionId; the provider delete hook handles access rows.
    await c.query(`update "oauthRefreshToken" set revoked=clock_timestamp() where "sessionId"=$1 and revoked is null`, [sid])
    await endAgents(c, `user:${actor}`, current.row.user_id, sid)
    // The intent commits with the proof spend, so a provider delete whose outcome row is lost still leaves a durable
    // trace: an end_requested with no ended/end_failed after it reads as "outcome unknown".
    await writeAudit(c, `user:${actor}`, "session.end_requested",
      { sessionId: sid, userId: current.row.user_id, apps: current.apps.map((app) => app.id), ip: current.row.ip })
    return current
  })
  const detail = { sessionId: sid, userId: target.row.user_id, apps: target.apps.map((app) => app.id), ip: target.row.ip }
  const ended = await endSessions([target.row.token])
  await transaction((c) => endAgents(c, `user:${actor}`, target.row.user_id, sid)) // one approved in between
  if (!ended.ok) {
    await writeAudit(pool, `user:${actor}`, "session.end_failed", detail)
    return err(502, "end_failed")
  }
  // The provider delete performs network I/O and cannot join the ACL transaction, so the truthful success row follows it.
  // Evidence only: the delete's own transaction already staged the one session.ended outbox row (A1c).
  await writeAudit(pool, `user:${actor}`, "session.ended", detail, undefined, false)
  // The body, not a Response: each route returns reply(…) itself, the success shape the route inventory checker reads.
  return { ok: true, failed: 0 }
}
export async function policyAdmin(user: string, org: string, c: Reader) {
  if (!await activeUser(user,c)) return err(403,"forbidden")
  if (!(await chains([org], c)).get(org)?.eligible) return err(403, "forbidden")
  if (await platformCapability(user,"auth:org:manage",c)) return
  if (org === await platformOrgId(c)) return err(403, "forbidden") // its owner/admin rows grant nothing (CONSOLE §0.2)
  const m = (await c.query(`select role from member where "organizationId"=$1 and "userId"=$2`, [org, user])).rows[0]
  if (!m?.role.split(",").some((r: string) => r === "owner" || r === "admin")) err(403, "forbidden")
}
const auditMember = (c: Reader, actor: string, what: AuditEvent, detail: Record<string, unknown>) =>
  writeAudit(c, `user:${actor}`, what, detail)
/** Links and unlinks templates (app roles) for one member, with one audit event naming what really changed. */
const changeAppRoles = async (c: Reader, actor: string, org: string, member: string, add: string[], remove: string[]) => {
  const removed = (await c.query<{id: string}>(`delete from acl_attachment where org_id=$1 and member_id=$2 and template_id=any($3) returning template_id id`,[org,member,remove])).rows.map((x) => x.id).sort()
  const added = (await c.query<{id: string}>(`insert into acl_attachment(org_id,template_id,member_id) select $1,t,$2 from unnest($3::text[]) t on conflict do nothing returning template_id id`,[org,member,add])).rows.map((x) => x.id).sort()
  if (!added.length && !removed.length) return
  const { userId } = (await c.query<{userId: string}>(`select "userId" from member where id=$1`,[member])).rows[0]!
  await auditMember(c,actor,"member.app_roles",{ orgId:org, userId, added, removed })
}
const permissionsByResource = (perms: string[]) => Object.fromEntries(Object.entries(Object.groupBy(perms, (p) => p.slice(0,p.lastIndexOf(":")))).map(([resource,own]) => [resource,own!.map((p) => p.slice(resource.length+1))]))
const isPlatformRole = (role: string) => Object.hasOwn(PLATFORM_ROLES, role)
/** Staff roles this page assigns. Developer access keeps its own toggle and ceiling check (CONSOLE §3). */
const STAFF_ROLES = Object.keys(PLATFORM_ROLES).filter((role) => role !== "platform_developer")
/** CONSOLE §0.3 for a staff role change, read in the caller's snapshot or transaction: the change's capability, an active
 *  target on an allowed domain (§0.4) for any grant, nobody adding a role to themselves (removing one's own is allowed, so a sole owner who also holds
 *  security can drop it and add a second owner), at most three owners, and owner and security never on one person while
 *  two or more owners remain. An owner adds another owner directly; every owner is told by email (CONSOLE §1).
 *  Returns the member row to write. */
const staffOwnerCounts = async (c: Reader, pin: string, id: string, role: string) => {
  const { rows: [n] } = await c.query<{ after: number; both: number }>(`with m as (
      select role from member where "organizationId"=$1 and "userId"<>$2 union all select $3::text where $3::text<>'')
    select count(*) filter (where 'platform_owner'=any(string_to_array(role,',')))::int after,
      count(*) filter (where string_to_array(role,',') @> array['platform_owner','platform_security'])::int both from m`,[pin,id,role])
  return n!
}
const staffProjectedRole = (currentRole: string | undefined, roles: string[]) =>
  [...roleTokens(currentRole ?? "").filter((r) => !STAFF_ROLES.includes(r)), ...roles].join(",")
async function staffChange(c: Reader, actor: string, id: string, roles: string[], options: { capability?: string; approvedRequest?: boolean } = {}) {
  if (!await platformCapability(actor, options.capability ?? "auth:platform.staff:manage", c)) return err(403,"forbidden")
  const pin = await platformOrgId(c)
  if (!pin) return err(409,"pinned_org_missing")
  const target = await pinnedRole(c,id)
  const current = roleTokens(target?.role ?? "").filter((r) => STAFF_ROLES.includes(r))
  const added = roles.filter((r) => !current.includes(r)), removed = current.filter((r) => !roles.includes(r))
  if (!options.approvedRequest && id===actor && (added.length || !removed.length)) return err(403,"self_grant")
  if (added.length && !await activeUser(id,c)) return err(409,"inactive_user")
  if (added.length && !await instanceAdmin(id,c)) return err(409,"instance_admin_domain")
  const role = staffProjectedRole(target?.role, roles)
  const n = await staffOwnerCounts(c, pin, id, role)
  if (added.includes("platform_owner") && n.after > 3) return err(409,"owner_invariant") // the database's own rule, before a code is spent
  // Only a change that touches owner or security answers for the pair, so an older state never blocks unrelated roles.
  if (n.after >= 2 && n.both && [...added, ...removed].some((r) => r === "platform_owner" || r === "platform_security")) return err(409,"separation_of_duties")
  return { pin, target, role, current, changed: added.length + removed.length > 0, ownerAdded: added.includes("platform_owner"), ownerRemoved: removed.includes("platform_owner") }
}
/** CONSOLE §1: adding an owner, directly or by an approved request, raises an external alert to every owner. Reads who is
 *  told, and about whom, in the transaction that adds the owner, so a later change cannot shorten it; call the result after commit.
 *  ponytail: fire-and-forget like sign-in codes; a pod stopping mid-send drops it, the audit row stays. */
async function ownerAlert(c: Reader, pin: string, addedId: string, actor: string, removed = false) {
  if (!emailFrom) return () => console.error("Owner alert skipped: no email sender configured")
  const { rows: owners } = await c.query<{email: string; name: string; added: boolean; actor: boolean}>(`select u.email,u.name,u.id=$2 added,u.id=$3 actor
      from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 and 'platform_owner'=any(string_to_array(m.role,',')) and (noov_instance_admin(u.id) or u.id=$2)`,[pin,addedId,actor])
  const added = owners.find((o) => o.added), by = owners.find((o) => o.actor)
  return () => { for (const o of owners) void sendMail(o.email, () => ownerChangeEmail(added?.name ?? "", added?.email ?? "", by?.name ?? "", removed)) }
}
/** §6 step 3: the F2b usability predicate plus platform ownership, one row per user. */
const isUsableOwner = async (c: Reader, userId: string) => !!(await c.query(
  `select 1 from member m join noov_platform p on p.org_id=m."organizationId" and p.one
   where m."userId"=$1 and exists(select 1 from unnest(string_to_array(m.role,',')) r where r='platform_owner')
     and noov_user_usable($1) limit 1`, [userId])).rowCount
const elevationRoles = (v: unknown): string[] => {
  if (!Array.isArray(v) || !v.length || v.length > STAFF_ROLES.length
    || !v.every((r) => typeof r === "string" && STAFF_ROLES.includes(r)) || new Set(v).size !== v.length) return err(400, "invalid_roles")
  const roles = STAFF_ROLES.filter((r) => (v as string[]).includes(r))
  if (roles.includes("platform_owner") && roles.length !== 1) return err(400, "invalid_roles")
  return roles
}
/** Request-time checks (§2, §3), run in a read-only snapshot and again under the fence. */
async function elevationRequestCheck(c: Reader, actor: string, subjectId: string, roles: string[]) {
  const pin = await platformOrgId(c)
  if (!pin) return err(409, "pinned_org_missing")
  if (!await platformCapability(actor, ELEVATION_REQUEST, c)) return err(403, "forbidden")
  const target = await pinnedRole(c, subjectId)
  const current = roleTokens(target?.role ?? "").filter((r) => STAFF_ROLES.includes(r))
  if (!await activeUser(subjectId, c)) return err(409, "inactive_user")
  if (!await instanceAdmin(subjectId, c)) return err(409, "instance_admin_domain")
  if (roles.some((r) => current.includes(r))) return err(409, "no_change")
  if ((await c.query(`select 1 from elevation_request where subject_id=$1 and status='pending' limit 1`, [subjectId])).rowCount) return err(409, "request_pending")
  if (roles.includes("platform_owner")) {
    const { rows: [count] } = await c.query<{ owners: number }>(`select owners from noov_count_platform_owners($1)`, [pin])
    if ((count?.owners ?? 0) < 2) return err(409, "no_approval_needed")
    if (!roleTokens((await pinnedRole(c, actor))?.role ?? "").includes("platform_owner")) return err(403, "forbidden")
    if (!await isUsableOwner(c, actor)) return err(409, "requester_ineligible")
  }
  const desired = STAFF_ROLES.filter((r) => current.includes(r) || roles.includes(r))
  const role = staffProjectedRole(target?.role, desired)
  const n = await staffOwnerCounts(c, pin, subjectId, role)
  if (n.after >= 2 && n.both && roles.some((r) => r === "platform_owner" || r === "platform_security")) return err(409, "separation_of_duties")
  return { pin, target, current, role }
}
/** Decide-time checks (§6 step 3), run in a read-only snapshot and again under the fence. */
async function elevationDecideCheck(c: Reader, actor: string, row: ElevationRequestRow) {
  if (!await platformCapability(actor, ELEVATION_DECIDE, c)) return err(403, "forbidden")
  if (row.status !== "pending") return err(409, "request_closed")
  if ((await c.query<{ expired: boolean }>(`select clock_timestamp() >= decision_deadline expired from elevation_request where id=$1`, [row.id])).rows[0]?.expired)
    return err(409, "request_expired")
  if (row.roles.includes("platform_owner")) {
    if (actor === row.requester_id || !await isUsableOwner(c, actor)) return err(409, "second_owner_required")
    if (!await isUsableOwner(c, row.requester_id)) return err(409, "requester_ineligible")
  } else if (!await platformCapability(row.requester_id, ELEVATION_REQUEST, c)) return err(409, "requester_ineligible")
  if (!await instanceAdmin(row.subject_id, c)) return err(409, "instance_admin_domain")
}
async function elevationList(c: Reader, actor: string) {
  if (!await platformCapability(actor, "auth:platform:read", c)) return err(403, "forbidden")
  const canDecide = await platformCapability(actor, ELEVATION_DECIDE, c)
  const canRequest = await platformCapability(actor, ELEVATION_REQUEST, c)
  const callerUsable = canDecide && await isUsableOwner(c, actor)
  const pending = (await c.query<ElevationRequestRow>(`select * from elevation_request where status='pending' order by created_at, id`)).rows
  const closed = (await c.query<ElevationRequestRow>(`select * from elevation_request where status<>'pending'
    order by coalesce(closed_at, decided_at, created_at) desc, id desc limit 20`)).rows
  const rows = [...pending, ...closed]
  const ids = [...new Set(rows.flatMap((row) => [row.subject_id, row.requester_id, ...(row.decided_by ? [row.decided_by] : []), ...(row.closed_by ? [row.closed_by] : [])]))]
  const users = ids.length ? (await c.query<{ id: string; name: string; email: string }>(
    `select id,name,email from "user" where id=any($1::text[])`, [ids])).rows : []
  const byId = new Map<string, { id: string; name: string; email: string }>(users.map((u) => [u.id, u]))
  const person = (uid: string | null, withEmail = false) => {
    if (!uid) return null
    const u = byId.get(uid)
    return u ? (withEmail ? { id: u.id, name: u.name, email: u.email } : { id: u.id, name: u.name }) : { id: uid, name: uid }
  }
  return {
    can_request: canRequest,
    items: rows.map((row) => {
      const pendingRow = row.status === "pending"
      const ownerRow = row.roles.includes("platform_owner")
      const canApprove = pendingRow && canDecide && (!ownerRow || (row.requester_id !== actor && callerUsable))
      return {
        id: row.id,
        subject: person(row.subject_id, true),
        requester: person(row.requester_id),
        roles: row.roles,
        status: row.status,
        created_at: row.created_at,
        decision_deadline: row.decision_deadline,
        decided_by: person(row.decided_by),
        decided_at: row.decided_at,
        self_approved: row.self_approved,
        closed_by: row.closed_by === "system:elevation" ? { id: "system:elevation", name: "System" } : person(row.closed_by),
        closed_at: row.closed_at,
        can_approve: canApprove,
        can_deny: pendingRow && canDecide,
        can_cancel: pendingRow && row.requester_id === actor,
      }
    }),
  }
}
const MEMBER_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const reservedMemberRole = (role: string) => role === "owner" || role.toLowerCase().startsWith("platform_")
const memberRoleName = (role: unknown) => {
  if (typeof role !== "string" || !ROLE_NAME.test(role)) return err(400, "invalid_role")
  if (reservedMemberRole(role)) return err(400, "invalid_role")
  return role
}
const assignableMemberRole = async (c: Reader, org: string, role: unknown) => {
  const name = memberRoleName(role)
  if (["admin", "member"].includes(name)) return name
  if (!(await c.query(`select 1 from "organizationRole" where "organizationId"=$1 and role=$2`, [org, name])).rowCount) return err(400, "invalid_role")
  return name
}
const safeURL = (s: unknown) => {
  if (typeof s !== "string" || s.length > 2048) return err(400, "invalid_url")
  let u: URL
  try { u = new URL(s) } catch { return err(400, "invalid_url") }
  // Mirrors the audit url() validator, so every admitted value reaches the receipt: no raw '#' (an empty fragment
  // included), no control or surrogate code point (the parser strips tabs) and no address in the query string (CONSOLE §4.4: audit rows hold ids, addresses live in the PII table).
  if (/[\p{Cc}\p{Cs}]/u.test(s) || u.protocol !== "https:" || u.username || u.password || u.hash || s.includes("#") || addressInUrl(u)) err(400, "invalid_url")
  return s
}
const launchUrl = (v: unknown) => {
  if (v === null) return null
  if (typeof v !== "string" || !/^https:\/\/[^/?#]/i.test(v) || /[\\\s]/.test(v)) return err(400, "invalid_url")
  return safeURL(v)
}
/** Audiences no app may take: our own origin, and anything on the MCP host. */
const reservedAudience = (aud: string) => new URL(aud).origin === new URL(issuer).origin || isMcpAudience(aud)
const redirects = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 32) return err(400, "invalid_redirects")
  return [...new Set(v.map(safeURL))]
}
const AGENT_SCOPES = ["openid", "profile", "email", "offline_access"]
const agentName = (v: unknown) => {
  if (typeof v !== "string" || !v.trim() || v.length > 100 || /[\u0000-\u001f\u007f]/.test(v)) return err(400, "invalid_name")
  return v.trim()
}
/** OIDC-PARITY C5: loopback http on literal 127.0.0.1/[::1] with any valid port, or exact HTTPS. */
const agentRedirect = (v: unknown) => {
  const uri = cleanRedirect(v)
  if (!uri) return err(400, "invalid_redirect_uri")
  if (uri.startsWith("https://")) return uri
  if (!stripLoopbackRedirectPort(uri)) return err(400, "invalid_redirect_uri")
  return uri
}
const agentRedirects = (v: unknown) => {
  if (!Array.isArray(v) || !v.length || v.length > 32) return err(400, "invalid_redirects")
  const unique = [...new Set(v.map(agentRedirect))]
  if (unique.length !== v.length) return err(400, "invalid_redirects")
  return unique
}
const agentFields = `c."clientId" client_id,c.name,c."redirectUris" redirects,coalesce(c.disabled,false) disabled,
  c."createdAt" created_at,c."updatedAt" updated_at,
  (select case when u.name like '%@%' or u.name=u.id or lower(u.name)=lower(u.email) then null else u.name end
    from "user" u where u.id=c."userId") registered_by` // #76 owner decision: the display name; null once the user is gone, and null when the stored name is email-shaped or the id (R-pr84 B2)
const agentClients = async (c: Reader, app: string) => (await c.query(
  `select ${agentFields} from "oauthClient" c where c.metadata->>'noovAgentClient'=$1 order by c."createdAt",c."clientId"`, [app])).rows
const agentRow = async (c: Reader, app: string, clientId: string, lock = true) => (await c.query(
  `select ${agentFields} from "oauthClient" c where c.metadata->>'noovAgentClient'=$1 and c."clientId"=$2${lock ? " for update" : ""}`, [app, clientId])).rows[0]
/** The agent client an edit changes: decided before step-up, and again under the write lock. */
const liveAgent = async (c: Reader, app: string, clientId: string, lock = true) => {
  const row = await agentRow(c, app, clientId, lock)
  if (!row) return err(404,"not_found")
  if (row.disabled) return err(409,"client_disabled")
}
const insertPublicClient = async (c: Reader, user: string | null, name: string, rs: string[], audience: string, scopes: string[], skipConsent: boolean, metadata: Record<string, unknown>) => {
  const id = randomUUID()
  await c.query(`insert into "oauthClient"(id,"clientId","clientSecret","userId",name,"redirectUris","postLogoutRedirectUris",scopes,"clientCredentialsScopes","grantTypes","responseTypes","tokenEndpointAuthMethod","requirePKCE","skipConsent","enableEndSession",disabled,"applicationType","dpopBoundAccessTokens",metadata,"createdAt","updatedAt")
    values($1,$1,null,$2,$3,$4,'[]',$5,'[]',$6,'["code"]','none',true,$8,true,false,'native',false,$7,now(),now())`,
    [id,user,name,JSON.stringify(rs),JSON.stringify(scopes),JSON.stringify(["authorization_code","refresh_token"]),JSON.stringify(metadata),skipConsent])
  await c.query(`insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())`, [randomUUID(), id, audience])
  return { client_id: id, name, redirects: rs }
}
/** The CLI's `mcp-client create` (contract/designs/auth-mcp.md rule 4): linked to the MCP resource alone, always asks for approval. */
export const provisionMcpClientFromCLI = (name: unknown, uris: unknown, kind: "admin" | "app") => transaction(async (c) => {
  if (!MCP_RESOURCE || (kind === "admin" && !MCP_ADMIN_TOOLS)) return err(400, "mcp_off")
  const n = agentName(name), rs = agentRedirects(uris)
  if (!(await c.query(`select 1 from "oauthResource" where identifier=$1 and not coalesce(disabled,false)`, [MCP_RESOURCE])).rowCount) return err(409, "resource_disabled")
  return insertPublicClient(c, null, n, rs, MCP_RESOURCE, MCP_SCOPES, false, { noovMcpClient: kind })
})
/** Only the operator can change this machine scope. Keep all other client settings as they are. */
export const setAppDirectoryFromCLI = (app: string, on: boolean) => transaction(async (c) => {
  if (app === "auth") return err(403, "forbidden")
  const { rows: [row] } = await c.query<{ client_id: string; scopes: string[] | null }>(
    `select a.client_id,cl."clientCredentialsScopes" scopes from acl_app a join "oauthClient" cl on cl."clientId"=a.client_id where a.app=$1 for update`, [app])
  if (!row) return err(404, "not_found")
  if (!Array.isArray(row.scopes)) return err(409, "scope_policy_unset")
  const before = row.scopes.includes("directory:read")
  if (before !== on) {
    const next = on ? [...row.scopes, "directory:read"] : row.scopes.filter(s => s !== "directory:read")
    await c.query(`update "oauthClient" set "clientCredentialsScopes"=$2,"updatedAt"=now() where "clientId"=$1`, [row.client_id, JSON.stringify(next)])
    await writeAudit(c, "system:cli", "app.directory", { app, before, after: on })
  }
  return { app, directory: on }
})
/** The CLI's `app mcp-url`: where the gateway reaches an app (contract/designs/mcp-gateway.md rule 1), or null to stop. Whoever
 *  answers there gets people's tokens for the app, so no tool and nothing the app publishes can set it. */
export const setAppMcpUrlFromCLI = (app: unknown, value: string | null) => transaction(async (c) => {
  const url = value === null ? null : appMcpUrl(value)
  if (url && reservedAudience(url)) return err(400, "invalid_mcp_url")
  const { rows: [before] } = await c.query<{ mcp_url: string | null }>(`select mcp_url from acl_app where app=$1 and client_id is not null for update`, [app])
  if (!before) return err(404, "not_found")
  await c.query(`update acl_app set mcp_url=$2,updated_at=now() where app=$1`, [app, url])
  await writeAudit(c, "system:cli", "app.mcp_url", { app, ...(before.mcp_url && { before: before.mcp_url }), ...(url && { after: url }) })
  return { app, mcp_url: url }
})
export const disableMcpClientFromCLI = (id: unknown) => transaction(async (c) =>
  (await c.query(`update "oauthClient" set disabled=true,"updatedAt"=now() where "clientId"=$1 and metadata->>'noovMcpClient' is not null`, [id])).rowCount ? { ok: true } : err(404, "not_found"))
/** An agent client's body shape and current state, decided before step-up and again under the write lock (see provisionCheck). */
async function agentCheck(c: Reader, app: string, b: Record<string, any>, lock = false) {
  if (Object.keys(b).some((k) => !["name", "redirects", "method", "code"].includes(k))) return err(400, "invalid_request")
  const name = agentName(b.name), rs = agentRedirects(b.redirects)
  const a = (await c.query<{ audience: string }>(`select audience from acl_app where app=$1 and client_id is not null${lock ? " for update" : ""}`, [app])).rows[0]
  if (!a) return err(404,"not_found")
  if (!(await c.query(`select 1 from "oauthResource" where identifier=$1 and not coalesce(disabled,false)`, [a.audience])).rowCount) return err(409, "resource_disabled")
  return { name, rs, audience: a.audience }
}
/** Pre-approved public native client for a person-operated agent. Exactly one application resource; never a secret. */
async function provisionAgentClient(c: Reader, user: string, app: string, b: Record<string, any>) {
  const { name, rs, audience } = await agentCheck(c, app, b, true)
  return insertPublicClient(c, user, name, rs, audience, AGENT_SCOPES, true, { noovAgentClient: app })
}

/** A create's body shape and current state, decided before step-up so a malformed or conflicting create spends no
 *  code or attempt, and again under the write lock before any row is written (CONTRACT §8.1.2's rule for app writes). */
export async function provisionCheck(c: Reader, app: string, b: Record<string,any>) {
  if (!APP.test(app) || ["auth","system","platform"].includes(app)) return err(400,"invalid_app")
  const aud = safeURL(b.audience), rs = redirects(b.redirects ?? [])
  if (reservedAudience(aud)) return err(400,"invalid_audience")
  if ((await c.query(`select 1 from acl_app where app=$1 or audience=$2`,[app,aud])).rowCount) return err(409,"conflict")
  const resource=(await c.query(`select disabled from "oauthResource" where identifier=$1`,[aud])).rows[0]
  // Reuse explicitly configured application resources, never silently adopt a disabled resource.
  if (resource?.disabled) return err(409,"resource_disabled")
  const source = b.registry_url == null ? null : String(b.registry_url)
  if (source) registryTarget(source)
  return { aud, rs, source }
}

/** Shared CLI/HTTP onboarding: caller holds revision lock; no partial resource/client/binding. */
export async function provisionApp(c: Reader,user: string,app: string,b: Record<string,any>) {
  const { aud, rs, source } = await provisionCheck(c, app, b)
  const id = randomUUID(), secret = randomBytes(32).toString("base64url")
  await c.query(`insert into "oauthResource"(id,identifier,name,disabled,"dpopBoundAccessTokensRequired","policyVersion","createdAt","updatedAt") values($1,$2,$3,false,false,1,now(),now()) on conflict(identifier) do nothing`,[randomUUID(),aud,app])
  await c.query(`insert into "oauthClient"(id,"clientId","clientSecret","userId",name,"redirectUris","postLogoutRedirectUris",scopes,"clientCredentialsScopes","grantTypes","responseTypes","tokenEndpointAuthMethod","requirePKCE","skipConsent","enableEndSession",disabled,"createdAt","updatedAt")
    values($1,$1,$2,$3,$4,$5,$10,$6,$7,$8,$9,'client_secret_basic',true,true,true,false,now(),now())`,
    [id,hashSecret(secret),user,app,JSON.stringify(rs),JSON.stringify(["openid","profile","email","offline_access"]),JSON.stringify(["apps:register","decisions"]),JSON.stringify(["client_credentials",...(rs.length?["authorization_code","refresh_token"]:[])]),JSON.stringify(rs.length?["code"]:[]),JSON.stringify(rs.map((u)=>new URL("/apps/",u).toString()))])
  for (const resource of [aud,`${origin}/v1/apps`,`${origin}/v1/decisions`]) await c.query(`insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())`,[randomUUID(),id,resource])
  await c.query(`insert into acl_app(app,audience,client_id,registry_url) values($1,$2,$3,$4)`,[app,aud,id,source])
  if (source) await c.query(`insert into acl_registry(app) values($1) on conflict do nothing`,[app])
  await writeAudit(c,`user:${user}`,"app.created",{ app })
  return { app, audience:aud, client_id:id, client_secret:secret }
}
export const provisionAppFromCLI = (user: string,app: string,b: Record<string,any>) => transaction((c)=>provisionApp(c,user,app,b))

// Console actions that more than one caller runs. Each takes the caller's open transaction or snapshot and returns the
// body, not a Response. The caller checks the shape of any ID it passes, and for listApps, readApp and readOrg also the
// permission.
export function appDisplayName(name: unknown) {
  if (name === null) return null
  if (typeof name !== "string" || !name.trim() || name.length>100 || /[\u0000-\u001f\u007f]/.test(name)) return err(400,"invalid_display_name")
  return name.trim()
}

export async function changeApp(c: Reader, actor: string, app: string, change: { display_name?: string | null; icon?: Buffer | null; disabled?: boolean }) {
  const { display_name, icon, disabled } = change
  if (display_name !== undefined && (await c.query(`update acl_app set display_name_override=$2 where app=$1 and display_name_override is distinct from $2`, [app, display_name])).rowCount)
    await writeAudit(c, `user:${actor}`, "app.name_changed", { app })
  if (icon !== undefined) {
    // An icon that is already there changes nothing: no event for a write that did not happen.
    const changed = await c.query(`update acl_app set icon_png=$2 where app=$1 and client_id is not null and icon_png is distinct from $2`, [app, icon])
    if (!changed.rowCount && !(await c.query(`select 1 from acl_app where app=$1 and client_id is not null`, [app])).rowCount) return err(404,"not_found")
    if (changed.rowCount) await writeAudit(c, `user:${actor}`, "app.icon_changed", { app })
  }
  if (disabled !== undefined && (await c.query(`update "oauthClient" set disabled=$2,"updatedAt"=now()
    where "clientId"=(select client_id from acl_app where app=$1) and disabled is distinct from $2`, [app, disabled])).rowCount)
    await writeAudit(c, `user:${actor}`, disabled ? "app.disabled" : "app.enabled", { app })
  return { ok: true }
}

export const listApps = async (c: Reader) => {
  const rows = (await c.query(`select ${appFields} from ${appJoin} order by a.app`)).rows
  const items = []
  for (const row of rows) items.push(await withRegistryDiff(c, row))
  return { items }
}
export const readApp = async (c: Reader, app: string) =>
  ({ ...(await withRegistryDiff(c,(await c.query(`select ${appFields} from ${appJoin} where a.app=$1`,[app])).rows[0])), agent_clients: await agentClients(c,app) })

const USAGE_LIMIT = 10
type AppUsageOrg = { id: string; slug: string; name: string; allowed: number; total: number }
type AppUsageRole = { id: string; name: string; kind: "custom" | "template"; org_id: string; org_slug: string; org_name: string; permissions: number }
type AppUsagePerson = { id: string; name: string; email: string; org_name: string; org_count: number }
type AppUsage = {
  organizations?: { total: number; items: AppUsageOrg[] }
  roles?: { total: number; items: AppUsageRole[] }
  people?: { total: number; items: AppUsagePerson[] }
}

type UsageOrg = { id: string; slug: string; name: string; path: string[]; perms: Set<string>; total: number }

/** The organizations a usage read counts, in one query: eligible by the rule of `chains` (every organization on the path
 *  active and present, rooted within the depth cap, acyclic), with the catalog permissions of `app` (of every app when
 *  null) that every ceiling on the path allows, kept only where an organization there may grant them at all (CONTRACT §3.5).
 *  Only the organizations at and below `root` when it is given. */
async function allowedOrgs(c: Reader, app: string | null, root: string | null, pid: string | null): Promise<UsageOrg[]> {
  const { rows } = await c.query<{ org_id: string; slug: string; name: string; path: string[]; perms: string[]; catalog: string[] | null }>(`
    with recursive
      cat as (
        select resource, action, resource || ':' || action as perm
        from acl_permission
        where $1::text is null or app = $1
      ),
      up as (
        select o.id as leaf, o.id, o."parentId" as parent, o.status, o.deleted_at, 0 as d
        from organization o
        where o.deleted_at is null and o.status is not distinct from 'active'
        union all
        select up.leaf, p.id, p."parentId", p.status, p.deleted_at, up.d + 1
        from up
        join organization p on p.id = up.parent
        where up.d < 8
      ),
      elig as (
        select leaf as id, array_agg(id order by d desc) as path
        from up
        group by leaf
        having bool_and(status is not distinct from 'active' and deleted_at is null)
          and bool_or(parent is null)
          and count(distinct id) = count(*)
      ),
      tree as (
        select e.id, e.path from elig e where $2::text is null or $2 = any(e.path)
      )
    select
      t.id as org_id,
      o.slug,
      o.name,
      t.path,
      array_agg(c.perm order by c.perm) as perms,
      case when $1::text is not null then (select array_agg(perm order by perm) from cat) end as catalog
    from tree t
    join organization o on o.id = t.id
    cross join cat c
    where not exists (
      select 1
      from unnest(t.path) as anc(anc_id)
      where not exists (
        select 1
        from acl_org_ceiling ceil
        where ceil.org_id = anc.anc_id
          and (ceil.resource = '*' or ceil.resource = c.resource)
          and (ceil.action = '*' or ceil.action = c.action)
      )
    )
    group by t.id, o.slug, o.name, t.path
    order by o.name, t.id
  `, [app, root])
  const out: UsageOrg[] = []
  for (const row of rows) {
    const grantable = row.org_id === pid ? platformOrgGrantable : tenantGrantable
    const allowed = row.perms.filter(grantable)
    if (!allowed.length) continue
    out.push({ id: row.org_id, slug: row.slug, name: row.name, path: row.path, perms: new Set(allowed), total: (row.catalog ?? []).filter(grantable).length })
  }
  return out
}

/** The roles of these organizations that grant at least one permission their organization allows: the custom roles (the
 *  platform organization has none) and the linked app-role templates, each with the permissions inside today's limit.
 *  When `above` is given, strict ancestor custom roles with `appliesToDescendants` are loaded in the same query, intersected
 *  with `above.rootPerms` (which already carries every limit on the ancestor's path and the edited organization's own). */
async function grantedRoles(
  c: Reader,
  orgs: readonly UsageOrg[],
  pid: string | null,
  above?: { ancestorIds: readonly string[]; rootPerms: ReadonlySet<string> },
) {
  const byId = new Map(orgs.map((o) => [o.id, o]))
  const ancestorIds = above?.ancestorIds ?? []
  const { rows } = await c.query<{
    kind: "custom" | "template"
    org_id: string
    org_slug: string | null
    org_name: string | null
    from_above: boolean
    id: string
    name: string
    raw_perm: string | null
    arr_perm: string[] | null
  }>(`
    select 'custom'::text as kind, r."organizationId" as org_id, null::text as org_slug, null::text as org_name, false as from_above, r.role as id, r.role as name, r.permission as raw_perm, null::jsonb as arr_perm
    from "organizationRole" r
    where r."organizationId" = any($1::text[]) and ($2::text is null or r."organizationId" <> $2)
    union all
    select 'template'::text as kind, t.org_id, null::text as org_slug, null::text as org_name, false as from_above, t.id, t.name, null::text as raw_perm, t.permissions as arr_perm
    from acl_template t
    where t.org_id = any($1::text[])
    union all
    select 'custom'::text as kind, r."organizationId" as org_id, o.slug as org_slug, o.name as org_name, true as from_above, r.role as id, r.role as name, r.permission as raw_perm, null::jsonb as arr_perm
    from "organizationRole" r
    join organization o on o.id = r."organizationId"
    where r."organizationId" = any($3::text[]) and r."appliesToDescendants" is true and ($2::text is null or r."organizationId" <> $2)
    order by name, org_id, id
  `, [[...byId.keys()], pid, ancestorIds])
  const out: { kind: "custom" | "template"; org: { id: string; slug: string; name: string }; from_above: boolean; id: string; name: string; permissions: string[] }[] = []
  for (const row of rows) {
    if (row.from_above) {
      const rootPerms = above?.rootPerms
      if (!rootPerms) continue
      const matched = new Set(rolePermissions(row.raw_perm).filter((p) => tenantGrantable(p) && rootPerms.has(p)))
      if (!matched.size) continue
      out.push({ kind: "custom", org: { id: row.org_id, slug: row.org_slug!, name: row.org_name! }, from_above: true, id: row.id, name: row.name, permissions: [...matched].sort() })
      continue
    }
    const org = byId.get(row.org_id)
    if (!org) continue
    const raw = row.kind === "custom" ? rolePermissions(row.raw_perm) : Array.isArray(row.arr_perm) ? row.arr_perm : []
    const matched = new Set(raw.filter((p) => org.perms.has(p)))
    if (!matched.size) continue
    out.push({ kind: row.kind, org, from_above: false, id: row.id, name: row.name, permissions: [...matched].sort() })
  }
  return out
}

/** Where one application is used: organizations with it in their effective ceiling, roles granting at least one of its
 *  allowed permissions, and active people who hold access (matching orgAccess: tenant owner/admin + custom roles +
 *  linked templates; platform org linked templates only). Each part is included only when the caller holds that kind's
 *  existing staff read capability; app roles (templates) are listed only with auth:org:manage, as in listAppRoles, but the
 *  people who hold one always count. One query per kind, no per-row requests. */
export async function readAppUsage(c: Reader, actor: string, app: string): Promise<AppUsage> {
  const held = new Set(await platformPermissions(actor, c))
  const canOrgs = held.has("auth:org:read")
  const canAppRoles = held.has("auth:org:manage")
  const canPeople = held.has("auth:user:read")
  if (!canOrgs && !canPeople) return {}
  const pid = await platformOrgId(c)
  const orgs = await allowedOrgs(c, app, null, pid)
  const orgList: AppUsageOrg[] = orgs.map(({ id, slug, name, perms, total }) => ({ id, slug, name, allowed: perms.size, total }))
  const out: AppUsage = {}
  if (canOrgs) out.organizations = { total: orgList.length, items: orgList.slice(0, USAGE_LIMIT) }
  if (!orgList.length) {
    if (canOrgs) out.roles = { total: 0, items: [] }
    if (canPeople) out.people = { total: 0, items: [] }
    return out
  }
  const orgIds = orgs.map((o) => o.id)
  const matchedRoles: AppUsageRole[] = []
  const customOrgIds: string[] = [], customRoleNames: string[] = []
  const tplOrgIds: string[] = [], tplRoleIds: string[] = []
  for (const { kind, org, id, name, permissions } of await grantedRoles(c, orgs, pid)) {
    if (kind === "custom" || canAppRoles) matchedRoles.push({ id, name, kind, org_id: org.id, org_slug: org.slug, org_name: org.name, permissions: permissions.length })
    if (kind === "custom") { customOrgIds.push(org.id); customRoleNames.push(id) }
    else { tplOrgIds.push(org.id); tplRoleIds.push(id) }
  }
  if (canOrgs) out.roles = { total: matchedRoles.length, items: matchedRoles.slice(0, USAGE_LIMIT) }
  if (canPeople) {
    const tenantOrgIds = orgIds.filter((id) => id !== pid)
    if (!tenantOrgIds.length && !customOrgIds.length && !tplOrgIds.length) {
      out.people = { total: 0, items: [] }
    } else {
      // Query 3 (people): distinct active users holding access via tenant owner/admin, matching custom role, or matching template.
      const { rows: peopleRows } = await c.query<{ id: string; name: string; email: string; org_name: string; org_count: number; total: number }>(`
        with
          custom_roles(org_id, role_name) as (
            select * from unnest($2::text[], $3::text[])
          ),
          tpl_roles(org_id, template_id) as (
            select * from unnest($4::text[], $5::text[])
          ),
          matched as (
            select m."userId" as user_id, m."organizationId" as org_id
            from member m
            where m."organizationId" = any($1::text[])
              and string_to_array(coalesce(m.role, ''), ',') && array['owner', 'admin']
            union
            select m."userId" as user_id, m."organizationId" as org_id
            from member m
            join custom_roles cr
              on cr.org_id = m."organizationId"
             and cr.role_name = any(string_to_array(coalesce(m.role, ''), ','))
            union
            select m."userId" as user_id, m."organizationId" as org_id
            from member m
            join acl_attachment a
              on a.org_id = m."organizationId"
             and a.member_id = m.id
            join tpl_roles tr
              on tr.org_id = a.org_id
             and tr.template_id = a.template_id
          ),
          active_people as (
            select
              u.id,
              u.name,
              u.email,
              count(distinct m.org_id)::int as org_count,
              (array_agg(o.name order by o.name, o.id))[1] as org_name
            from matched m
            join "user" u on u.id = m.user_id
            join organization o on o.id = m.org_id
            where u.deleted_at is null
              and (not coalesce(u.banned, false) or u."banExpires" <= now())
            group by u.id, u.name, u.email
          )
        select
          id,
          name,
          email,
          org_name,
          org_count,
          count(*) over()::int as total
        from active_people
        order by coalesce(nullif(name, ''), email), id
        limit $6
      `, [tenantOrgIds, customOrgIds, customRoleNames, tplOrgIds, tplRoleIds, USAGE_LIMIT])
      out.people = {
        total: peopleRows[0]?.total ?? 0,
        items: peopleRows.map(({ id, name, email, org_name, org_count }) => ({ id, name, email, org_name, org_count })),
      }
    }
  }
  return out
}

export type OrgUsageRole = { id: string; name: string; kind: "builtin" | "custom" | "template"; org_id: string; org_slug: string; org_name: string; from_above?: boolean; permissions: string[]; holders: string[] }
export type OrgUsage = { app_roles_included: boolean; roles: { total: number; items: OrgUsageRole[] } }

/** Who uses what an organization has: its roles, those of the organizations below it (a limit counts for them too), and any
 *  custom role of a strict ancestor with `appliesToDescendants` (whose effective grants here are inside both limits), each
 *  with the permissions it grants inside today's limit and the people who hold it (user ids, so somebody with two roles
 *  counts once), and the owners and administrators of each organization in the subtree, who hold everything that is allowed.
 *  Caller checks `auth:org:read` first and passes whether `auth:org:manage` lets app roles (templates) be listed.
 *  No name or address of a person. One query per kind, no query per role. */
export async function readOrgUsage(c: Reader, org: string, canAppRoles: boolean): Promise<OrgUsage> {
  const pid = await platformOrgId(c)
  const orgs = await allowedOrgs(c, null, org, pid)
  const out: OrgUsage = { app_roles_included: canAppRoles, roles: { total: 0, items: [] } }
  if (!orgs.length) return out
  const rootOrg = orgs.find((o) => o.id === org)
  const ancestorIds = (rootOrg?.path ?? []).filter((id) => id !== org && id !== pid)
  const granted = (await grantedRoles(c, orgs, pid, rootOrg && ancestorIds.length ? { ancestorIds, rootPerms: rootOrg.perms } : undefined))
    .filter((r) => r.kind === "custom" || canAppRoles)
  const orgIds = orgs.map((o) => o.id)
  // Query 3 (holders): every role word (tree + strict ancestors) and linked template (tree) for people who may act now.
  const { rows } = await c.query<{ org_id: string; kind: "word" | "template"; role_id: string; user_ids: string[] }>(`
    with held as (
      select m."organizationId" as org_id, 'word'::text as kind, unnest(string_to_array(coalesce(m.role, ''), ',')) as role_id, m."userId" as user_id
      from member m join "user" u on u.id = m."userId"
      where m."organizationId" = any($1::text[]) and u.deleted_at is null and (not coalesce(u.banned, false) or u."banExpires" <= now())
      union all
      select a.org_id, 'template'::text, a.template_id, m."userId"
      from acl_attachment a join member m on m.id = a.member_id and m."organizationId" = a.org_id join "user" u on u.id = m."userId"
      where a.org_id = any($2::text[]) and u.deleted_at is null and (not coalesce(u.banned, false) or u."banExpires" <= now())
    )
    select org_id, kind, role_id, array_agg(distinct user_id order by user_id) as user_ids
    from held group by org_id, kind, role_id
  `, [[...orgIds, ...ancestorIds], orgIds])
  const holders = new Map(rows.map((r) => [`${r.org_id}:${r.kind}:${r.role_id}`, r.user_ids]))
  const holding = (orgId: string, kind: "word" | "template", id: string) => holders.get(`${orgId}:${kind}:${id}`) ?? []
  for (const o of orgs) {
    if (o.id === pid) continue // there the words owner and admin give nothing (orgAccess)
    for (const [id, name] of [["owner", "Owners"], ["admin", "Administrators"]] as const) {
      const users = holding(o.id, "word", id)
      if (users.length) out.roles.items.push({ id, name, kind: "builtin", org_id: o.id, org_slug: o.slug, org_name: o.name, permissions: [...o.perms].sort(), holders: users })
    }
  }
  for (const { kind, org: roleOrg, from_above, id, name, permissions } of granted) {
    out.roles.items.push({
      id, name, kind, org_id: roleOrg.id, org_slug: roleOrg.slug, org_name: roleOrg.name,
      ...(from_above ? { from_above: true } : {}),
      permissions, holders: holding(roleOrg.id, kind === "custom" ? "word" : "template", id),
    })
  }
  out.roles.total = out.roles.items.length
  return out
}
const ORG_FIELDS = `id,name,slug,kind,status,deleted_at,"parentId" parent_id`
export const readOrg = async (c: Reader, id: string) => {
  const item = (await c.query(`select ${ORG_FIELDS} from organization where id=$1`,[id])).rows[0]
  if (!item) return err(404,"not_found")
  const members = (await c.query(`select u.id,u.name,u.email,m.id member_id,m.role from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 order by u.name,u.id limit 101`,[id])).rows
  const roles = (await c.query(`select role from "organizationRole" where "organizationId"=$1 order by role limit 101`,[id])).rows
  return { ...item, pinned: id===await platformOrgId(c), eligible: (await chains([id],c)).get(id)?.eligible ?? false,
    members: members.slice(0,100), more_members: members.length>100, roles: roles.slice(0,100).map((r) => r.role) }
}
/** Who may read one organization's member list: its own members, holders of `auth:org:read`, and in the platform organization
 *  only instance admins who hold a platform role (the rule of rosterGuard) — not its plain members. */
async function mayReadRoster(c: Reader, userId: string, org: string) {
  if (await platformCapability(userId, "auth:org:read", c)) return true
  const role = (await c.query<{ role: string }>(`select role from member where "organizationId"=$1 and "userId"=$2`, [org, userId])).rows[0]?.role
  return role !== undefined && (org !== await platformOrgId(c) || platformRosterReader(role, await instanceAdmin(userId, c)))
}
/** Whether somebody may read the member list of an organization this person belongs to: the rule of mayReadRoster, per membership. */
async function sharesRoster(c: Reader, userId: string, person: string) {
  for (const { org } of (await c.query<{ org: string }>(`select "organizationId" org from member where "userId"=$1`, [person])).rows)
    if (await mayReadRoster(c, userId, org)) return true
  return false
}
/** One organization's member list for the console: the people with their picture, and `more` when there are others.
 *  ponytail: one read of up to 1,000 people; server search and paging come when an organization passes it. */
async function readMembers(c: Reader, org: string) {
  const rows = (await c.query<{ id: string; user_id: string; name: string; email: string; role: string; created_at: Date; at: Date | null }>(
    `select m.id,u.id user_id,u.name,u.email,m.role,m."createdAt" created_at,v.updated_at at from member m join "user" u on u.id=m."userId"
     left join user_avatar v on v.id=u.id where m."organizationId"=$1 order by u.name,u.id limit 1001`, [org])).rows
  return { eligible: (await chains([org], c)).get(org)?.eligible ?? false, more: rows.length > 1000,
    items: rows.slice(0, 1000).map(({ at, ...row }) => ({ ...row, ...(at ? { image: `/v1/engine/users/${row.user_id}/avatar?v=${at.getTime()}` } : {}) })) }
}
/** The caller holds the access lock. A pending invitation reserves a name even after expiry. */
async function writeRole(c: Reader, actor: string, org: string, role: string, body: Record<string, unknown> | null) {
  const permission = body && permissionMap(body.permission)
  const was = body && permissionMap(body.was)
  if (body && (!permission || (body.was !== null && !was) || Object.keys(body).some((k) => k !== "permission" && k !== "was")))
    return err(400, "invalid_request")
  const right = !body ? "ac:delete" : was ? "ac:update" : "ac:create"
  if (!await orgMay(actor, org, right, c)) return err(403, "forbidden")
  if (!ROLE_NAME.test(role) || reservedMemberRole(role) || role === "admin" || role === "member") return err(400, "invalid_role")
  if (permission) {
    const refusal = await roleRefusal(org, permission, c)
    if (refusal) return err(refusal === "forbidden" ? 403 : 400, refusal)
  }
  const { rows } = await c.query<{ id: string; permission: string }>(`select id,permission from "organizationRole" where "organizationId"=$1 and role=$2`, [org, role])
  if (rows.length > 1) return err(403, "forbidden")
  const old = rows[0]
  const inUse = async () => !!(await c.query(`select 1 from member where "organizationId"=$1 and $2=any(string_to_array(role,','))
    union all select 1 from invitation where "organizationId"=$1 and status='pending' and $2=any(string_to_array(role,',')) limit 1`, [org, role])).rowCount
  if (right === "ac:create") {
    if (old) return err(409, "role_exists")
    if (await inUse()) return err(409, "role_name_in_use")
    if ((await c.query(`select 1 from "organizationRole" where "organizationId"=$1 offset 99 limit 1`, [org])).rowCount) return err(409, "too_many_roles")
  } else if (!old) return err(404, "not_found")
  const next = permission ? Object.entries(permission).flatMap(([r, acts]) => acts.map((a) => `${r}:${a}`)) : []
  if (!await mayGive(actor, org, old ? [role] : [], c, next)) return err(403, "forbidden")
  if (!permission) {
    if (await inUse()) return err(409, "role_in_use")
    await c.query(`delete from "organizationRole" where id=$1`, [old!.id])
    return { ok: true }
  }
  const id = old?.id ?? randomUUID()
  if (old) {
    if (JSON.stringify(storedPermissions(old.permission)) !== JSON.stringify(was)) return err(409, "role_changed")
    await c.query(`update "organizationRole" set permission=$2,"updatedAt"=now() where id=$1`, [id, JSON.stringify(permission)])
  } else {
    await c.query(`insert into "organizationRole"(id,"organizationId",role,permission,"createdAt","appliesToDescendants")
      values($1,$2,$3,$4,now(),false)`, [id, org, role, JSON.stringify(permission)])
  }
  await writeAudit(c, `user:${actor}`, old ? "role.update" : "role.create", { orgId: org, role, permission })
  return { id }
}

export const addMember = async (c: Reader, actor: string, org: string, b: Record<string,any>) => {
  if (Object.keys(b).some((k) => !["email","role"].includes(k)) || typeof b.email !== "string" || b.email.length > 254 || /[\u0000-\u001f\u007f]/.test(b.email)) return err(400,"invalid_request")
  const email = b.email.trim().toLowerCase()
  if (!MEMBER_EMAIL.test(email)) return err(400,"invalid_request")
  const requestedRole = memberRoleName(b.role)
  const operator = await platformCapability(actor,"auth:org:manage",c)
  if (!operator && (!await orgMay(actor,org,"member:create",c) || !await mayGive(actor,org,[requestedRole],c))) return err(403,"forbidden")
  // The platform org takes plain members here, for app access by template; platform roles go through /staff.
  if (org === await platformOrgId(c) && requestedRole !== "member") return err(403,"forbidden")
  if (!(await chains([org],c)).get(org)?.eligible) return err(409,"inactive_org")
  const role = await assignableMemberRole(c,org,requestedRole)
  const target = (await c.query<{id: string}>(`select id from "user" where lower(email)=$1`,[email])).rows[0]
  if (!target) return err(404,"user_not_found")
  if ((await c.query(`select 1 from member where "organizationId"=$1 and "userId"=$2`,[org,target.id])).rowCount) return err(409,"member_exists")
  const member = randomUUID()
  await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`,[member,org,target.id,role])
  await auditMember(c,actor,"member.add",{ orgId:org, userId:target.id, role })
  return { id: member }
}
export const changeMemberRoles = async (c: Reader, actor: string, org: string, member: string, b: Record<string,any>) => {
  const names = (v: unknown): string[] => v === undefined ? [] : Array.isArray(v) && v.length <= 64 && v.every((x) => typeof x === "string" && ROLE_NAME.test(x)) ? [...new Set(v as string[])] : err(400,"invalid_role")
  const add = names(b.add), remove = names(b.remove)
  if (Object.keys(b).some((k) => !["add","remove","uids"].includes(k)) || !(add.length + remove.length) || add.some((x) => remove.includes(x))) return err(400,"invalid_request")
  const uids = b.uids
  if (uids !== undefined && (!uids || typeof uids !== "object" || Array.isArray(uids) || Object.values(uids).some((v) => typeof v !== "string"))) return err(400,"invalid_request")
  const pinned = org === await platformOrgId(c)
  if (!pinned && uids !== undefined) return err(400,"invalid_request")
  const operator = await platformCapability(actor,"auth:org:manage",c)
  if (!operator && !await orgMay(actor,org,"member:update",c)) return err(403,"forbidden")
  if (!(await chains([org],c)).get(org)?.eligible) return err(409,"inactive_org")
  // The roster is locked and the actor is read from it: two owners removing each other at once leave one. Nobody changes
  // their own role and only an owner changes an owner, so the last one always stays.
  const rows = (await c.query<{id: string; userId: string; role: string}>(`select id,"userId",role from member where "organizationId"=$1 order by id for update`,[org])).rows
  const target = rows.find((row) => row.id === member)
  if (!target) return err(404,"not_found")
  if (pinned) {
    if (uids !== undefined) {
      const changed = [...add, ...remove]
      const rows = (await c.query<{ id: string; uid: string }>(`select id,uid from acl_template where org_id=$1 and id=any($2)`,[org,changed])).rows
      const seen = new Map(rows.map((r: { id: string; uid: string }) => [r.id, r.uid]))
      if (changed.some((id) => !Object.hasOwn(uids, id))) return err(400,"invalid_request")
      if (changed.some((id) => seen.get(id) !== (uids as Record<string, string>)[id])) return err(409,"template_changed")
    }
    if ((await c.query(`select id from acl_template where org_id=$1 and id=any($2)`,[org,add])).rowCount !== add.length) return err(400,"invalid_role")
    await changeAppRoles(c,actor,org,member,add,remove)
    return { ok:true }
  }
  const held = roleTokens(target.role), isOwner = (role: string | undefined) => roleTokens(role ?? "").includes("owner")
  if (hasStaffRole(target.role) || target.userId === actor) return err(403,"protected_member")
  // Only an owner makes an owner, or changes one.
  if ((isOwner(target.role) || add.includes("owner")) && !isOwner(rows.find((row) => row.userId === actor)?.role)) return err(403,"protected_member")
  if (!operator && (!await mayChange(actor,org,member,c) || !await mayGive(actor,org,add,c))) return err(403,"protected_member")
  const custom = add.filter((x) => !["owner","admin","member"].includes(x))
  if (custom.some(reservedMemberRole) || (await c.query(`select distinct role from "organizationRole" where "organizationId"=$1 and role=any($2)`,[org,custom])).rowCount !== custom.length) return err(400,"invalid_role")
  const next = [...held.filter((x) => !remove.includes(x)), ...add.filter((x) => !held.includes(x))]
  const role = next.join(",") || "member"
  // Someone already above the limit can still have roles taken away, a few at a time.
  if (next.length > 50 && next.length >= held.length) return err(400,"too_many_roles")
  if (role !== target.role) {
    await c.query(`update member set role=$2 where id=$1`,[member,role])
    await auditMember(c,actor,"member.role",{ orgId:org, userId:target.userId, previousRole:target.role, role })
  }
  return { ok:true }
}
const APP_ROLE_ID = /^[a-z][a-z0-9_-]{0,47}$/
export const listAppRoles = async (c: Reader, actor: string, org: string) => {
  await policyAdmin(actor,org,c)
  return {items:(await c.query(`select id,uid,name,permissions,version,array(select member_id from acl_attachment a where a.org_id=t.org_id and a.template_id=t.id order by member_id) members from acl_template t where org_id=$1 order by id`,[org])).rows}
}
export const saveAppRole = async (c: Reader, actor: string, org: string, id: string, b: Record<string,any>) => {
  await policyAdmin(actor,org,c)
  if (!APP_ROLE_ID.test(id)) return err(400,"invalid_template")
  if (!Array.isArray(b.permissions) || b.permissions.length>TEMPLATE_MAX || !b.permissions.every((p: unknown) => typeof p === "string" && p.length<=128 && PERM.test(p) && !/^(auth|platform|system):/.test(p) && !approvalOwnedWrite(p))
    || typeof b.name !== "string" || !b.name.length || b.name.length>128 || !Number.isSafeInteger(b.version) || b.version<1
    || (b.uid !== undefined && (typeof b.uid !== "string" || !b.uid.length))) return err(400,"invalid_template")
  if (org === await platformOrgId(c) && !(b.permissions as string[]).every(platformOrgGrantable)) return err(400,"invalid_template")
  const ancestry = (await chains([org],c)).get(org)!
  const apps = [...new Set((b.permissions as string[]).map((p) => p.split(":")[0]!))]
  const allowed = new Set((await Promise.all(apps.map((app) => pathCeiling(ancestry.path,app,c)))).flat())
  if (!b.permissions.every((p: string) => allowed.has(p))) return err(403,"outside_ceiling")
  const old = (await c.query(`select version,uid from acl_template where org_id=$1 and id=$2`,[org,id])).rows[0]
  if (b.uid !== undefined && (!old || old.uid !== b.uid)) return err(409,"template_changed")
  if (old && old.version !== b.version-1) return err(409,"template_version")
  if (!old && b.version !== 1) return err(409,"template_version")
  await c.query(`insert into acl_template values($1,$2,$3,$4,$5) on conflict(org_id,id) do update set name=excluded.name,permissions=excluded.permissions,version=excluded.version`,[org,id,b.name,JSON.stringify([...new Set(b.permissions)].sort()),b.version])
  await writeAudit(c,`user:${actor}`,old ? "role.update" : "role.create",{ orgId:org, role:`template_${id}`, permission:permissionsByResource([...new Set(b.permissions as string[])].sort()) })
  return { id,version:b.version }
}

/** Organization templates (CONSOLE §2 page 3): named sets of features an instance admin copies into an organization's draft.
 *  A template gives nobody access, so its writes never move the access revision; they still take the access lock, so the right,
 *  the version and the limit are checked under it. Nothing that administers Auth, and no `*`: a template names features. */
const ORG_TEMPLATE_MAX = 100
const administers = (p: string) => /^(auth|platform|system):/.test(p)
const featureKey = (xs: readonly string[]) => [...new Set(xs)].sort().join("\n")
/** Every template by name, each with the organizations that allow exactly its registered features now: worked out while
 *  reading, stored nowhere. An organization with everything is left out: what it has grows with every app. An empty set
 *  matches nobody: a template of which nothing is registered any more, and an organization without one registered feature
 *  (no rows, only what administers Auth, only names no app registers), would otherwise all "match" each other. */
export const listOrgTemplates = async (c: Reader) => {
  const { rows } = await c.query<{ id: string; name: string; description: string; permissions: string[]; version: number; updated_at: Date }>(
    `select id::text,name,description,permissions,version,updated_at from org_template order by name,id`)
  const registered = new Set((await c.query<{ p: string }>(`select resource||':'||action p from acl_permission where resource||':'||action !~ '^(auth|platform|system):'`)).rows.map((r) => r.p))
  const { rows: orgs } = await c.query<{ id: string; name: string; slug: string; features: string[] | null }>(`select o.id,o.name,o.slug,(
    select array_agg(p.resource||':'||p.action order by p.resource,p.action) from acl_permission p
    where p.resource||':'||p.action !~ '^(auth|platform|system):' and exists(select 1 from acl_org_ceiling x where x.org_id=o.id
      and (x.resource='*' or x.resource=p.resource) and (x.action='*' or x.action=p.action))) features
    from organization o where o.deleted_at is null and not exists(select 1 from acl_org_ceiling x where x.org_id=o.id and x.resource='*' and x.action='*') order by o.name,o.id`)
  const keyed = orgs.flatMap(({ features, ...org }) => features ? [{ key: featureKey(features), org }] : [])
  return { items: rows.map((t) => {
    const key = featureKey(t.permissions.filter((p) => registered.has(p)))
    return { ...t, updated_at: t.updated_at.toISOString(), organizations: keyed.filter((o) => o.key === key).map((o) => o.org) }
  }) }
}
const templateNameTaken = (e: unknown) => { if ((e as { code?: string }).code === "23505") return err(409, "org_template_name"); throw e }
/** The caller's transaction holds the access lock. New: the console makes the uuid and sends version 1; after that the current version plus 1. */
export const saveOrgTemplate = async (c: Reader, actor: string, id: string, b: Record<string, any>) => {
  if (!UUID.test(id)) return err(400,"invalid_org_template")
  const name = typeof b.name === "string" ? b.name.trim() : "", description = b.description === undefined ? "" : typeof b.description === "string" ? b.description.trim() : null
  if (!name || name.length>80 || description===null || description.length>200 || unsafeText(b)
    || !Array.isArray(b.permissions) || !b.permissions.length || !b.permissions.every((p) => typeof p === "string" && p.length<=128 && !p.includes("*") && !administers(p))
    || !Number.isSafeInteger(b.version) || b.version<1 || Object.keys(b).some((k) => !["name","description","permissions","version"].includes(k))) return err(400,"invalid_org_template")
  if (!await platformCapability(actor,"auth:org.ceiling:manage",c)) return err(403,"forbidden")
  const old = (await c.query<{version:number}>(`select version from org_template where id=$1`,[id])).rows[0]
  if (old ? b.version !== old.version+1 : b.version !== 1) return err(409,"org_template_version")
  if (!old && (await c.query<{n:number}>(`select count(*)::int n from org_template`)).rows[0]!.n >= ORG_TEMPLATE_MAX) return err(409,"too_many_org_templates")
  const permissions = [...new Set(b.permissions as string[])].sort()
  const known = new Set((await c.query<{ p: string }>(`select resource||':'||action p from acl_permission where resource||':'||action=any($1::text[])`,[permissions])).rows.map((r) => r.p))
  if (permissions.some((p) => !known.has(p))) return err(400,"invalid_org_template")
  await c.query(`insert into org_template(id,name,description,permissions,version,updated_at) values($1,$2,$3,$4::jsonb,$5,clock_timestamp())
    on conflict (id) do update set name=excluded.name,description=excluded.description,permissions=excluded.permissions,version=excluded.version,updated_at=clock_timestamp()`,
    [id,name,description,JSON.stringify(permissions),b.version]).catch(templateNameTaken)
  await writeAudit(c,`user:${actor}`,old ? "org_template.update" : "org_template.create",{ templateId:id, permissions:permissionsByResource(permissions) })
  return { id, version:b.version }
}
export const deleteOrgTemplate = async (c: Reader, actor: string, id: string) => {
  if (!UUID.test(id)) return err(400,"invalid_org_template")
  if (!await platformCapability(actor,"auth:org.ceiling:manage",c)) return err(403,"forbidden")
  const old = (await c.query<{permissions:string[]}>(`delete from org_template where id=$1 returning permissions`,[id])).rows[0]
  if (!old) return err(404,"not_found")
  await writeAudit(c,`user:${actor}`,"org_template.delete",{ templateId:id, permissions:permissionsByResource(old.permissions) })
  return { ok:true }
}

/** CONTRACT §8.2. The caller, its live grant and the entire result belong to the same snapshot. */
export const appDirectory = (app: string, token: string) => readSnapshot(async (c) => {
  const client = await verifyMachineToken(token, `${origin}/v1/apps`, "directory:read", c)
  if (!client) return err(401, "unauthorized")
  if (app === "auth" || !(await c.query(`select 1 from acl_app a join "oauthClient" cl on cl."clientId"=a.client_id
    where a.app=$1 and a.client_id=$2 and cl."clientCredentialsScopes" @> '["directory:read"]'::jsonb`, [app, client])).rowCount) return err(403, "forbidden")
  const { rows: [organization] } = await c.query<{ id: string; name: string }>(`select o.id,o.name from organization o
    join noov_platform p on p.org_id=o.id where p.one and o.status='active' and o.deleted_at is null and o."parentId" is null`)
  if (!organization) return err(409, "organization_not_active")
  const { id } = organization
  const { rows: catalog } = await c.query<{ permission: string }>(`select resource||':'||action permission from acl_permission where app=$1`, [app])
  if (!catalog.length) return err(409, "app_not_published")
  const limit = await ceiling(id, c)
  const { rows: templates } = await c.query<{ id: string; name: string; permissions: string[] }>(
    `select uid id,name,permissions from acl_template where org_id=$1 order by uid`, [id])
  const roles = platformRoleGrants(templates, [app], new Set(catalog.map(p => p.permission)), limit.allowsPermission)
    .map(t => ({ id: t.id, name: t.name, permissions: t.permissions.sort() }))
  const { rows: members } = await c.query(`select m.id,u.id user_id,u.name,u.email,array_agg(t.uid::text order by t.uid) roles
    from member m join "user" u on u.id=m."userId"
    join acl_attachment a on a.member_id=m.id and a.org_id=m."organizationId"
    join acl_template t on t.org_id=a.org_id and t.id=a.template_id
    where m."organizationId"=$1 and t.uid=any($2::uuid[]) and u.deleted_at is null and (not coalesce(u.banned,false) or u."banExpires"<=now())
    group by m.id,u.id order by m.id`, [id, roles.map(t => t.id)])
  return { app, organization, revision: await appRevision(c, app), roles, members }
})

async function consumer(r: Request, parts: string[], u: URL) {
  // R-pr84 B1: the forward runs before engine's empty-segment guard (the route checker pins that prologue), so the
  // machine routes apply #66's refusal themselves, first, before any token check: `authorization/` or `changes/` is 404.
  // Same raw-path test as engine's guard: a runtime condition the route checker accepts (a call on `parts` is not).
  if (/(^|\/)(\/|$)/.test(u.pathname.slice("/v1/engine/".length))) return err(404, "not_found")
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
      const events = (await c.query(`select revision::text revision,kind from acl_change where app=$1 and revision > $2 order by acl_change.revision limit 201`, [app.app, after])).rows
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
      where s.id=$1 and s."userId"=$2 and s."expiresAt">now() and u.deleted_at is null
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

type TreeRow = { id: string; parent: string | null; deleted_at: Date | null }
type ReparentCheck = { subtree: string[]; previousParent: string | null }
/** Validate the whole resulting moved subtree against one in-memory tree. The caller reads it inside either the cheap
 *  pre-step-up snapshot or the serialized acl_revision transaction; the transaction re-read decides. */
async function checkReparent(c: Reader, id: string, parentId: string | null): Promise<ReparentCheck> {
  const rows = (await c.query<TreeRow>(`select id,"parentId" parent,deleted_at from organization`)).rows
  const byId = new Map(rows.map((row) => [row.id, row]))
  const moved = byId.get(id)
  if (!moved) return err(404, "not_found")
  if ((moved.parent ?? null) === parentId) err(409, "already_parent")
  if (parentId !== null) {
    const target = byId.get(parentId)
    if (!target || target.deleted_at) return err(404, "parent_not_found")
  }
  const children = new Map<string, string[]>()
  for (const row of rows) if (row.parent) children.set(row.parent, [...children.get(row.parent) ?? [], row.id])
  const subtree = new Set<string>()
  const collect = (at: string) => {
    if (subtree.has(at)) return err(409, "reparent_cycle")
    subtree.add(at)
    for (const child of children.get(at) ?? []) collect(child)
  }
  collect(id)
  if (parentId !== null && subtree.has(parentId)) return err(409, "reparent_cycle")
  const parent = new Map(rows.map((row) => [row.id, row.parent]))
  parent.set(id, parentId)
  for (const node of subtree) {
    const seen = new Set<string>()
    let at: string | null = node, depth = -1
    while (at !== null) {
      if (seen.has(at)) return err(409, "reparent_cycle")
      seen.add(at)
      depth++
      if (depth > 8) return err(409, "org_depth")
      const row = byId.get(at)
      if (!row) return err(409, "org_depth")
      at = parent.get(at) ?? null
    }
  }
  return { subtree: [...subtree], previousParent: moved.parent ?? null }
}

/** Cheap, capability-first target checks shared by the lifecycle routes. The serialized transaction repeats them. */
const platformManage = async (actor: string, permission: string, c: Reader) => {
  if (!await platformCapability(actor, permission, c)) return err(403, "forbidden")
}
const checkUserLifecycle = async (c: Reader, actor: string, id: string, deleting: boolean) => {
  await platformManage(actor, "auth:user:manage", c)
  const target = (await c.query<{ deleted_at: Date | null }>(`select deleted_at from "user" where id=$1`, [id])).rows[0]
  if (!target) return err(404, "not_found")
  if (deleting && target.deleted_at) return err(409, "already_deleted")
  if (!deleting && !target.deleted_at) return err(409, "not_deleted")
  if (deleting && await isUsableOwner(c, id)) return err(409, "owner_invariant")
  await protectedUser(c, actor, id)
}
const checkOrgLifecycle = async (c: Reader, actor: string, id: string, deleting: boolean) => {
  await platformManage(actor, "auth:org:manage", c)
  if (id === await platformOrgId(c)) return err(403, "pinned_org")
  const target = (await c.query<{ parent: string | null; parent_deleted: boolean; deleted_at: Date | null }>(`select o."parentId" parent,p.deleted_at is not null parent_deleted,o.deleted_at
    from organization o left join organization p on p.id=o."parentId" where o.id=$1`, [id])).rows[0]
  if (!target) return err(404, "not_found")
  if (deleting && target.deleted_at) return err(409, "already_deleted")
  if (!deleting && !target.deleted_at) return err(409, "not_deleted")
  if (deleting && (await c.query(`select 1 from organization where "parentId"=$1 limit 1`, [id])).rowCount) return err(409, "org_has_children")
  if (!deleting && target.parent_deleted) return err(409, "parent_deleted")
}

export async function engine(r: Request) {
  const cookies: string[] = []
  const respond = (response: Response) => {
    for (const cookie of cookies) if (response.ok || !cookie.startsWith("__Host-noov.confirm.")) response.headers.append("set-cookie", cookie)
    return response
  }
  try {
    const u = new URL(r.url), p = u.pathname.slice("/v1/engine/".length).split("/").map(decodeURIComponent)
    if (["authorization", "changes"].includes(p[0]!)) return await consumer(r, p, u)
    // Refuse empty segments before any lookup.
    // A runtime test on the raw path after the forward: the shape the route-inventory checker (contract/build/engine-dispatch.ts)
    // accepts. Matches exactly when a segment of p is empty (leading, doubled or trailing slash, or no path at all).
    if (/(^|\/)(\/|$)/.test(u.pathname.slice("/v1/engine/".length))) return err(404, "not_found")
    // Cookie writes are same-origin only; no ambient cross-site CSRF or proxy-origin guessing. Checked before the session
    // lookup. Step-up actions and the device list read the session without renewing it or setting a session cookie
    // (r1 #5); every other route keeps the provider's own lookup, which renews a session that is due (r2 C2: a console
    // used only through the engine must not end seven days after sign-in).
    if (r.method !== "GET" && r.headers.get("origin") !== origin) return err(403, "invalid_origin")
    const rule = confirmationRoute(r.method, u.pathname)?.rule
    const listMine = r.method === "GET" && p[0] === "me" && p[1] === "sessions" && p.length === 2
    const s = listMine || rule === "plain" || rule === "window" ? await auth.api.noovLiveSession({ headers: r.headers }).then(({ active }) =>
      active && { id: active.session.id, userId: active.user.id })
      : await auth.api.getSession({ headers: r.headers, returnHeaders: true }).then(({ response, headers }) => {
        cookies.push(...(headers?.getSetCookie() ?? []))
        return response && { id: response.session.id, userId: response.user.id }
      })
    if (!s || !await activeUser(s.userId)) {
      // Review F11: the link callback is a browser redirect mid-handshake — an expired session redirects like every
      // other refusal of that flow instead of answering JSON.
      if (p[0] === "sso" && p[1] === "link" && p[2] === "callback" && r.method === "GET") return respond(linkReturn("unauthorized"))
      return err(401, "unauthorized")
    }
    return respond(await asActor({ actor: `user:${s.userId}`, userId: s.userId, op: `engine:${r.method}:${u.pathname}` }, async () => {
      if (p[0] === "apps" && p[2] === "icon" && p.length === 3 && APP.test(p[1] ?? "")) {
        const app = p[1]!
        if (r.method === "GET") return readSnapshot(async (c) => {
          if (!await platform(s.userId,c,true) && !(await appOverview(s.userId,c)).some((item) => item.id === app)) return err(403,"forbidden")
          const icon = (await c.query<{ icon_png: Buffer }>(`select icon_png from acl_app where app=$1 and client_id is not null`,[app])).rows[0]?.icon_png
          if (!icon) return err(404,"not_found")
          return new Response(new Uint8Array(icon), { headers: { "content-type":"image/png", "cache-control":"private, no-store", "x-content-type-options":"nosniff" } })
        })
        if (r.method !== "PUT" && r.method !== "DELETE") return err(404,"not_found")
        if (!await platform(s.userId,pool)) return err(403,"forbidden")
        const icon = r.method === "PUT" ? checkedIcon(await boundedBody(r)) : null
        return transaction(async (c) => {
          if (!await platform(s.userId,c)) return err(403,"forbidden")
          await changeApp(c, s.userId, app, { icon })
          return reply({ ok:true })
        })
      }
      if (p[0] === "me" && p[1] === "avatar" && p.length === 2) {
        if (r.method === "GET") return readSnapshot(async (c) => {
          const png = (await c.query<{ png: Buffer }>(`select png from user_avatar where id=$1`,[s.userId])).rows[0]?.png
          if (!png) return err(404,"not_found")
          return new Response(new Uint8Array(png), { headers: PICTURE })
        })
        if (r.method !== "PUT" && r.method !== "DELETE") return err(404,"not_found")
        const png = r.method === "PUT" ? checkedIcon(await boundedBody(r)) : null
        return transaction(async (c) => {
          await setAvatar(c,"user_avatar",s.userId,png)
          await c.query(`update "user" set "updatedAt"=now() where id=$1`,[s.userId]) // the audited row of this change
          return reply({ ok:true })
        })
      }
      if (p[0] === "users" && p[2] === "avatar" && p.length === 3 && ID.test(p[1] ?? "") && r.method === "GET") return readSnapshot(async (c) => {
        const id = p[1]!
        const allowed = id === s.userId || await platformCapability(s.userId,"auth:user:read",c) || await sharesRoster(c, s.userId, id)
        const png = allowed ? (await c.query<{ png: Buffer }>(`select png from user_avatar where id=$1`,[id])).rows[0]?.png : undefined
        // No picture and no right give the same answer, so nobody learns whether an account exists.
        if (!png) return err(404,"not_found")
        return new Response(new Uint8Array(png), { headers: PICTURE })
      })
      if (p[0] === "orgs" && p[2] === "avatar" && p.length === 3 && ID.test(p[1] ?? "")) {
        const org = p[1]!
        if (r.method === "GET") return readSnapshot(async (c) => {
          if (!(await c.query(`select 1 from member where "organizationId"=$1 and "userId"=$2`,[org,s.userId])).rowCount && !await platformCapability(s.userId,"auth:org:read",c)) return err(403,"forbidden")
          const png = (await c.query<{ png: Buffer }>(`select png from org_avatar where id=$1`,[org])).rows[0]?.png
          if (!png) return err(404,"not_found")
          return new Response(new Uint8Array(png), { headers: PICTURE })
        })
        if (r.method !== "PUT" && r.method !== "DELETE") return err(404,"not_found")
        const may = async (c: Reader) => await orgMay(s.userId,org,"organization:update",c) || await platformCapability(s.userId,"auth:org:manage",c)
        if (!await may(pool)) return err(403,"forbidden")
        const png = r.method === "PUT" ? checkedIcon(await boundedBody(r)) : null
        return transaction(async (c) => {
          if (!await may(c)) return err(403,"forbidden")
          // Also the audited row of this change.
          if (!(await c.query(`update organization set name=name where id=$1`,[org])).rowCount) return err(404,"not_found")
          await setAvatar(c,"org_avatar",org,png)
          return reply({ ok:true })
        })
      }
      const b = r.method === "GET" || r.method === "DELETE" ? {} : await data(r)
      const action = { request: r, body: b, cookies }
      if (p[0] === "me" && p[1] === "sessions" && p.length === 2 && r.method === "GET") {
        const { rows } = await pool.query<{ id: string; created_at: Date; expires_at: Date; ua: string | null; ip: string | null;
          city: string | null; region: string | null; country: string | null; device_id: string | null }>(`
          select id, "createdAt" created_at, "expiresAt" expires_at, "userAgent" ua, "ipAddress" ip, city, region, country, "deviceId" device_id from session
          where "userId"=$1 and "expiresAt">clock_timestamp() order by (id=$2) desc, "createdAt" desc, id`, [s.userId, s.id])
        return reply(rows.map(({ id, created_at, expires_at, ua, ip, city, region, country, device_id }) => ({
          id, created_at, expires_at, browser: device(ua).label, current: id === s.id,
          ip: ip || null, city, region, country, device_id,
        })))
      }
      if (p[0] === "me" && p[1] === "sessions" && p.length === 4 && p[3] === "end" && r.method === "POST") {
        const sid = p[2]!
        if (!ID.test(sid)) return err(404, "not_found")
        if (Object.keys(b).length) return err(400, "invalid_request")
        return reply(await revokeSession(s.userId, s.id, "own", sid, action))
      }
      if (p[0] === "me" && p.length === 1 && r.method === "PATCH") {
        if (Object.keys(b).some((k) => k !== "username") || typeof b.username !== "string" || !USERNAME.test(b.username)) return err(400,"invalid_username")
        return transaction(async (c) => {
          // An id wins over a username in an address, so nobody may be called what somebody's id is.
          if ((await c.query(`select 1 from "user" where id=$1`,[b.username])).rowCount) return err(409,"username_taken")
          await c.query(`update "user" set "updatedAt"=now() where id=$1`,[s.userId]) // takes acl_revision, so two changes cannot cross
          // Names are kept for good, so one person cannot collect them without end.
          const had = (await c.query<{ username: string }>(`select username from user_handle where user_id=$1`,[s.userId])).rows
          if (had.length >= 10 && !had.some((h) => h.username === b.username)) return err(409,"username_limit")
          if (!(await c.query(`insert into user_handle(username,user_id) values($2,$1)
            on conflict (username) do update set since=clock_timestamp() where user_handle.user_id=excluded.user_id`,[s.userId,b.username])).rowCount) return err(409,"username_taken")
          // Who and when. The names are personal, so they stay in user_handle and out of the append-only log.
          await writeAudit(c, `user:${s.userId}`, "user.username_changed", { userId: s.userId })
          return reply({ ok:true })
        })
      }
      if (p[0] === "system") {
        if (p.length === 2 && p[1] === "key-rotation-requests" && r.method === "POST") {
          if (Object.keys(b).some((k) => !["alg", "method", "code"].includes(k))) return err(400, "invalid_request")
          if (b.alg !== "ES256" && b.alg !== "RS256") return err(400, "invalid_request")
          if (!await platformCapability(s.userId, "auth:system:manage")) return err(403, "forbidden")
          const verify = await stepUp(s.userId, s.id, "auth:system:manage", action)
          return transaction(async (c) => {
            await verify(c)
            const id = randomUUID()
            await insertKeyRotationRequest(c, { id, requester: s.userId, alg: b.alg, proof: verify.proof })
            await writeAudit(c, `user:${s.userId}`, "key_rotation.requested", { requestId: id, alg: b.alg })
            return reply({ ok: true, id }, 201)
          })
        }
        if (!(p.length === 1 && r.method === "GET")) return err(404, "not_found")
        return readSnapshot(async (c) => {
          if (!await platformCapability(s.userId, "auth:system:read", c)) return err(403, "forbidden")
          // A missing table fails at parse time, so the version is read in its own statement only when the table exists.
          const { present, checked_at } = (await c.query<{ present: boolean; checked_at: Date }>(
            `select to_regclass('public.noov_schema_version') is not null present, now() checked_at`)).rows[0]!
          const version = present ? (await c.query<{ version: number }>(`select version from noov_schema_version where one`)).rows[0]?.version ?? null : null
          const keys = (await listKeys(c)).map(({ public_jwk: _publicJwk, ...key }) => key)
          const rotation_requests = (await listKeyRotationRequests(c)).map(({ step_up_proof: _proof, ...row }) => row)
          return reply({
            image_sha: [process.env.IMAGE_SHA, process.env.GIT_SHA, process.env.SOURCE_SHA].find((v) => v?.trim())?.trim() ?? null,
            migration_version: version,
            checked_at,
            keys,
            rotation_requests,
            changelog,
          })
        })
      }
      if (p[0] === "settings" && p.length === 1) {
        if (r.method === "GET") return readSnapshot(async (c) => {
          if (!await platformCapability(s.userId,"auth:settings:read",c)) return err(403,"forbidden")
          return reply({ items: await securitySettings(c), readAt: new Date().toISOString() })
        })
        if (r.method !== "PATCH") return err(404,"not_found")
        // Validate the setting, the value and the expected list before step-up: a bad request must never spend a code or an attempt.
        if (Object.keys(b).some((k) => !["key","value","expected","method","code"].includes(k))) return err(400,"invalid_request")
        if (b.key !== SSO_DOMAINS_KEY) return err(400,"invalid_setting")
        const value = normalizeSsoDomains(b.value)
        if (!value) return err(400,"invalid_setting_value")
        const expected = normalizeSsoDomains(b.expected)
        if (!expected) return err(400,"invalid_setting_value")
        // Capability before any value read. The remaining race — manage revoked between this snapshot and the value
        // reads — is accepted: it can produce a stale admission decision but can never authorise a write, because the
        // step-up closure re-checks the permission under the lock before anything is spent or written.
        if (!await platformCapability(s.userId,"auth:settings:manage")) return err(403,"forbidden")
        // Decide before step-up, so a conflict or a no-op costs no attempt and no proof. The read happens outside the
        // lock: a race here only moves the decision to the locked re-check below, never weakens it.
        const configured = async (c: Reader) => (await securitySettings(c)).find((item) => item.key === SSO_DOMAINS_KEY)?.configured as string[] | undefined
        const outside = await readSnapshot(configured)
        if (outside !== undefined) {
          if (JSON.stringify(outside) !== JSON.stringify(expected)) throw new ManifestError(409, "setting_changed", "setting_changed", { current: outside })
          if (JSON.stringify(outside) === JSON.stringify(value)) return reply({ unchanged: true })
        }
        if (!ssoEnabled) return err(409,"sso_disabled")
        const verify = await stepUp(s.userId,s.id,"auth:settings:manage", action)
        return transaction(async (c) => {
          const before = await configured(c)
          if (before === undefined) return err(404,"not_found")
          // Re-check both decisions under the lock. Equality first: a concurrent operator may have applied this very
          // edit — then there is nothing to write and nothing to audit, and the proof stays unspent. An attempt
          // charged by the step-up verification that already ran is accepted in this race window.
          if (JSON.stringify(before) === JSON.stringify(value)) return reply({ unchanged: true })
          if (JSON.stringify(before) !== JSON.stringify(expected)) throw new ManifestError(409, "setting_changed", "setting_changed", { current: before })
          await verify(c)
          await writeSsoDomains(c,`user:${s.userId}`,value)
          await writeAudit(c, `user:${s.userId}`, "settings.updated", { key: SSO_DOMAINS_KEY, before, after: value })
          return reply({ ok:true })
        })
      }
      if (p[0] === "sso" && p[1] === "connections") {
        // SSO §5: only these routes write connections (providersLimit: 0 refuses the plugin's own). Critical actions
        // carry sso:connection:manage with step-up; the org gate rides the route (ssoCapable), the capability is
        // re-checked under the lock by the step-up closure, and every write is attributed and audited as usual.
        const configuredIds = socialSignIn
        // READ: one organization's connections, or one row. The client secret is write-only (§2): the present shape
        // drops it; the domain verification token is a protected management read (§4) and stays behind the same gate.
        if (r.method === "GET" && p.length === 2) {
          const orgId = u.searchParams.get("orgId") ?? ""
          if (!orgId) return err(400, "invalid_request")
          return readSnapshot(async (c) => {
            if (!await ssoReadable(c, s.userId, orgId)) return err(403, "forbidden")
            const { rows } = await c.query<Record<string, any>>(`select * from "ssoProvider" where "organizationId"=$1 order by "providerId"`, [orgId])
            return reply({ items: await Promise.all(rows.map(async (row) => presentConnection(row, await linkCount(c, row.providerId), LINK_CALLBACK))) })
          })
        }
        const pid = p[2]
        if (r.method === "GET" && p.length === 3 && pid) {
          return readSnapshot(async (c) => {
            const row = (await c.query(`select * from "ssoProvider" where "providerId"=$1`, [pid])).rows[0]
            if (!row) return err(404, "not_found")
            if (!await ssoReadable(c, s.userId, row.organizationId)) return err(403, "forbidden")
            return reply(await presentConnection(row, await linkCount(c, pid), LINK_CALLBACK))
          })
        }
        // SP METADATA (§5 read row): the XML the IdP admin imports — our SP entity ID, the ACS on the Better Auth mount and
        // the NameID format, exactly the stored document the ACS validates against. Same gate as reading the record.
        if (r.method === "GET" && p.length === 4 && p[3] === "sp-metadata" && pid) {
          return readSnapshot(async (c) => {
            const row = (await c.query(`select "organizationId", "samlConfig" from "ssoProvider" where "providerId"=$1`, [pid])).rows[0]
            if (!row) return err(404, "not_found")
            if (!await ssoReadable(c, s.userId, row.organizationId)) return err(403, "forbidden")
            const xml = spMetadataXml(row.samlConfig)
            if (!xml) return err(404, "not_found")
            return new Response(xml, { headers: { "content-type": "application/samlmetadata+xml", "content-disposition": `attachment; filename="${pid}-sp-metadata.xml"`, "cache-control": "no-store" } })
          })
        }
        if (r.method !== "POST") return err(404, "not_found")
        // CREATE — critical (§5): manage + step-up + confirm gesture. The body is validated, and discovery (network
        // I/O) is resolved, before step-up, so a bad request or a dead IdP never spends a code or an attempt.
        if (p.length === 2) {
          // §6.3: `protocol` picks the configuration a connection carries for its whole life; an update never switches it.
          if (b.protocol !== undefined && b.protocol !== "oidc" && b.protocol !== "saml") return err(400, "invalid_request")
          const saml = b.protocol === "saml"
          if (Object.keys(b).some((k) => ![...(saml ? SAML_KEYS : OIDC_KEYS), "organizationId", "providerId", "domain", "protocol", "confirm", "method", "code"].includes(k))) return err(400, "invalid_request")
          const orgId = b.organizationId, providerId = b.providerId
          if (typeof orgId !== "string" || !orgId || typeof providerId !== "string" || !CONNECTION_ID.test(providerId)) return err(400, "invalid_request")
          if (b.confirm !== true) return err(400, "confirm_required")
          if (RESERVED_PROVIDER_IDS(configuredIds).includes(providerId)) return err(409, "provider_id_reserved")
          const domain = normalizeDomain(b.domain)
          if (!domain) return err(400, "invalid_domain")
          if (!await ssoCapable(pool, s.userId, orgId, "sso:connection:manage")) return err(403, "forbidden")
          const complete = saml ? await completeSamlConfig(b, providerId)
            : await completeOidcConfig({ discoveryUrl: b.discoveryUrl, clientId: b.clientId, clientSecret: b.clientSecret, pkce: b.pkce })
          if (!complete.ok) return err(400, complete.code)
          const verify = await stepUp(s.userId, s.id, "sso:connection:manage", action, (c) => ssoCapable(c, s.userId, orgId, "sso:connection:manage"))
          return transaction(async (c) => {
            await verify(c)
            if (!await domainClaimable(c, domain)) return err(409, "domain_unclaimable")
            // One connection per organization, one domain per connection, unique provider id (§2). The serialized
            // fence makes the pre-reads honest; the unique indexes backstop a create racing a create.
            if ((await c.query(`select 1 from "ssoProvider" where "organizationId"=$1 or lower("domain")=$2 or "providerId"=$3 limit 1`, [orgId, domain, providerId])).rowCount)
              return err(409, "conflict")
            const id = randomUUID()
            await c.query(
              `insert into "ssoProvider" (id, "issuer", "oidcConfig", "samlConfig", "providerId", "organizationId", "domain", "domainVerified", "domainVerificationToken")
               values ($1,$2,$3,$4,$5,$6,$7,false,'')`,
              [id, complete.config.issuer, saml ? null : JSON.stringify(complete.config), saml ? JSON.stringify(complete.config) : null, providerId, orgId, domain])
            await writeAudit(c, `user:${s.userId}`, "sso.connection.created", { providerId, organizationId: orgId, domain, issuer: complete.config.issuer,
              ...("idpEntityId" in complete ? { protocol: "saml", idpEntityId: complete.idpEntityId } : {}) })
            return reply({ ok: true, providerId }, 201)
          })
        }
        if (!pid) return err(404, "not_found")
        // The row's organization decides the gate: read it before step-up for the decision, re-check it under the
        // lock through the step-up closure. The no-op update is the same lock statement the sign-in callbacks use.
        const outside = (await pool.query(`select id, "organizationId" org_id, "domainVerified" verified, "samlConfig" is not null saml from "ssoProvider" where "providerId"=$1`, [pid])).rows[0]
        if (!outside) return err(404, "not_found")
        if (!await ssoCapable(pool, s.userId, outside.org_id, "sso:connection:manage")) return err(403, "forbidden")
        const gate = (c: Reader) => ssoCapable(c, s.userId, outside.org_id, "sso:connection:manage")
        const connection = async (c: Reader, lock: boolean) => {
          const sql = lock ? `update "ssoProvider" set "providerId"=$1 where "providerId"=$1 returning *`
            : `select * from "ssoProvider" where "providerId"=$1`
          const [row] = (await c.query(sql, [pid])).rows
          if (!row) return err(404, "not_found")
          if (row.id !== outside.id || row.organizationId !== outside.org_id) return err(409, "sso_provider_changed")
          return row
        }
        // UPDATE — critical (§5). Identity fields under links are refused with CONFLICT; the domain may change but
        // unverified until its own TXT proof; a protocol the connection did not have, or organizationId/providerId
        // in the body, is refused outright (§5, §3 overrideUserInfo rule).
        if (p.length === 3) {
          // The body carries the fields of the protocol the connection has; the other protocol's are refused (§5).
          const saml = outside.saml === true
          if (Object.keys(b).some((k) => ![...(saml ? SAML_KEYS : OIDC_KEYS), "domain", "confirm", "method", "code"].includes(k))) return err(400, "invalid_request")
          if (b.confirm !== true) return err(400, "confirm_required")
          const nextDomain = b.domain === undefined ? null : normalizeDomain(b.domain)
          if (b.domain !== undefined && !nextDomain) return err(400, "invalid_domain")
          const complete = saml ? await completeSamlConfig(b, pid)
            : await completeOidcConfig({ discoveryUrl: b.discoveryUrl, clientId: b.clientId, clientSecret: b.clientSecret, pkce: b.pkce })
          if (!complete.ok) return err(400, complete.code)
          const next = complete.config as Record<string, unknown>
          // Compare with the current connection before asking for confirmation, and again under the access lock.
          const update = async (c: Reader, lock: boolean) => {
            const locked = await connection(c, lock)
            const storedText = saml ? locked.samlConfig : locked.oidcConfig
            if (!storedText) return err(409, "sso_provider_changed")
            const stored = JSON.parse(storedText) as Record<string, unknown>
            const links = await linkCount(c, pid)
            const certificateRotated = saml && samlSigningCerts(stored).join() !== samlSigningCerts(next).join()
            if (links && (certificateRotated || (!saml && stored.pkce !== false && next.pkce === false))
              && !await platformCapability(s.userId, "auth:org:manage", c) && !await mayGive(s.userId, outside.org_id, ["owner"], c))
              return err(409, "owner_required")
            return { locked, stored, links, certificateRotated }
          }
          await readSnapshot((c) => update(c, false))
          const verify = await stepUp(s.userId, s.id, "sso:connection:manage", action, gate)
          return transaction(async (c) => {
            const { locked, stored, links, certificateRotated } = await update(c, true)
            await verify(c)
            // §5: the IdP's identity does not change under links — OIDC: issuer, any stored endpoint, the discovery URL
            // or the client id; SAML: the IdP's effective entity id and sign-on URL and our SP side. Either is an update
            // of a different IdP: deletion and a new registration. A SAML signing certificate may rotate (§5).
            if (links > 0 && connectionIdentity(stored, saml) !== connectionIdentity(complete.config as Record<string, any>, saml)) return err(409, "identity_conflict")
            if (!await domainClaimable(c, nextDomain ?? locked.domain)) return err(409, "domain_unclaimable")
            const domainChanged = nextDomain !== null && nextDomain !== locked.domain
            if (domainChanged && (await c.query(`select 1 from "ssoProvider" where "organizationId"=$1 and "providerId"<>$2 or lower("domain")=$3 and "providerId"<>$2 limit 1`, [locked.organizationId, pid, nextDomain])).rowCount)
              return err(409, "conflict")
            // The secret rotates without a conflict (it is no identity field, §5). A domain change unverified the
            // connection and voids the old challenge: the token is re-issued for the new domain.
            const token = domainChanged ? await requestChallengeToken() : locked.domainVerificationToken
            await c.query(
              `update "ssoProvider" set "issuer"=$2, ${saml ? `"samlConfig"` : `"oidcConfig"`}=$3, "domain"=$4, "domainVerified"=$5, "domainVerificationToken"=$6 where "providerId"=$1`,
              [pid, complete.config.issuer, JSON.stringify(complete.config), nextDomain ?? locked.domain, domainChanged ? false : locked.domainVerified, token])
            await writeAudit(c, `user:${s.userId}`, "sso.connection.updated", {
              providerId: pid, organizationId: locked.organizationId,
              domain: nextDomain ?? locked.domain, ...(domainChanged ? { previousDomain: locked.domain, domainVerified: false } : {}),
              ...(saml ? { certificateRotated }
                : { secretRotated: stored.clientSecret !== (complete.config as Record<string, unknown>).clientSecret }),
            })
            return reply({ ok: true, providerId: pid, domainVerified: domainChanged ? false : locked.domainVerified })
          })
        }
        // DOMAIN CHALLENGE — critical (§5). Re-issuing the token under links is allowed: it proves the same domain,
        // only fresher. The proof binds to this row and its current domain (§5, re-registration rule).
        if (p[3] === "challenge" && p.length === 4) {
          if (Object.keys(b).some((k) => !["method", "code", "confirm"].includes(k))) return err(400, "invalid_request")
          if (b.confirm !== true) return err(400, "confirm_required")
          const verify = await stepUp(s.userId, s.id, "sso:connection:manage", action, gate)
          const token = await requestChallengeToken()
          return transaction(async (c) => {
            const locked = await connection(c, true)
            await verify(c)
            await c.query(`update "ssoProvider" set "domainVerificationToken"=$2 where "providerId"=$1`, [pid, token])
            await writeAudit(c, `user:${s.userId}`, "sso.connection.challenge", { providerId: pid, domain: locked.domain })
            return reply({ ok: true, domain: locked.domain, txtHost: `_noovoleum-auth.${locked.domain}`, token })
          })
        }
        // DOMAIN VERIFY — critical (§5). DNS is read outside the lock (network I/O, like every other provider call);
        // the locked transaction re-checks the row and the token it was issued for before the flag flips.
        if (p[3] === "verify" && p.length === 4) {
          if (Object.keys(b).some((k) => !["method", "code"].includes(k))) return err(400, "invalid_request")
          const row = (await pool.query(`select "domain", "domainVerificationToken" token from "ssoProvider" where "providerId"=$1`, [pid])).rows[0]
          if (!row) return err(404, "not_found")
          if (!row.token) return err(409, "no_challenge")
          if (!await verifyChallenge(row.domain, row.token)) return err(409, "domain_not_proved")
          const verify = await stepUp(s.userId, s.id, "sso:connection:manage", action, gate)
          return transaction(async (c) => {
            const locked = await connection(c, true)
            await verify(c)
            if (!locked.domainVerificationToken || locked.domainVerificationToken !== row.token) return err(409, "challenge_changed")
            await c.query(`update "ssoProvider" set "domainVerified"=true where "providerId"=$1`, [pid])
            await writeAudit(c, `user:${s.userId}`, "sso.connection.verified", { providerId: pid, domain: locked.domain })
            return reply({ ok: true, providerId: pid, domainVerified: true })
          })
        }
        // DELETE — critical (§5): step-up, and the organization's name typed. One transaction takes the fence and the
        // row (the lock statement), then: the keepSignIn rule refuses when an account would keep no way in (owner
        // decision 6, unanswered, so refuse and name them); the links are deleted with their rows read from the
        // delete itself; the row goes last. Sessions stay valid; nothing else is revoked (§5).
        if (p[3] === "delete" && p.length === 4) {
          if (Object.keys(b).some((k) => !["confirm", "method", "code"].includes(k))) return err(400, "invalid_request")
          if (typeof b.confirm !== "string" || !b.confirm) return err(400, "confirm_required")
          const verify = await stepUp(s.userId, s.id, "sso:connection:manage", action, gate)
          return transaction(async (c) => {
            const locked = await connection(c, true)
            await verify(c)
            const org = (await c.query(`select name from organization where id=$1`, [locked.organizationId])).rows[0]
            if (!org || b.confirm !== org.name) return err(409, "confirm_mismatch")
            // Accounts whose only way in was this link: the deletion is refused until each has another way (§5).
            if (!emailFrom) {
              const stranded = await strandedAccounts(c, pid, configuredIds)
              if (stranded.length) throw new ManifestError(409, "account_stranded", "account_stranded", { accounts: stranded.map((a) => a.email) })
            }
            const removed = (await c.query<{ userId: string }>(`delete from account where "providerId"=$1 returning "userId"`, [pid])).rows
            await c.query(`delete from "ssoProvider" where "providerId"=$1`, [pid])
            await writeAudit(c, `user:${s.userId}`, "sso.connection.deleted", {
              providerId: pid, organizationId: locked.organizationId, domain: locked.domain,
              links: removed.map((r) => r.userId),
            })
            return reply({ ok: true, links: removed.length })
          })
        }
        return err(404, "not_found")
      }
      if (p[0] === "sso" && p[1] === "link") {
        // §3 row 2 / §5: the signed-in user links an existing account to a verified connection; OIDC returns the
        // authorization URL, SAML an AuthnRequest redirect URL whose outstanding request row carries the link state.
        // Nothing is discovered here: the URL comes from the stored config the connection created.
        if (p.length === 2 && r.method === "POST") {
          if (Object.keys(b).some((k) => k !== "providerId")) return err(400, "invalid_request")
          if (typeof b.providerId !== "string" || !CONNECTION_ID.test(b.providerId)) return err(400, "invalid_request")
          const providerId = b.providerId
          const row = (await pool.query<{ id: string; oidcConfig: string | null; samlConfig: string | null; domainVerified: boolean }>(
            `select id, "oidcConfig", "samlConfig", "domainVerified" from "ssoProvider" where "providerId"=$1`, [providerId])).rows[0]
          // §3: a missing connection, or one whose domain nobody has proved yet, signs nobody in and links nobody.
          if (!row || row.domainVerified !== true) return err(404, "not_found")
          const secret = (await auth.$context).secret
          if (row.samlConfig) {
            let cfg: SAMLConfig
            try {
              const parsed = JSON.parse(row.samlConfig)
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid")
              cfg = parsed as SAMLConfig
            } catch { return err(409, "sso_provider_changed") }
            const link = beginLink(secret, { providerId, rowId: row.id, userId: s.userId, sessionId: s.id, cfgHash: configHash(row.samlConfig) })
            let request: { url: string; id: string }
            try { request = samlLinkRequest(cfg, link.state) } catch { return err(409, "sso_provider_changed") }
            const expiresAt = new Date(Date.now() + 5 * 60_000)
            await pool.query(
              `insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values ($1,$2,$3,$4,now(),now())`,
              [randomUUID(), `saml-authn-request:${request.id}`,
                JSON.stringify({ id: request.id, providerId, purpose: "link", linkState: link.state, createdAt: Date.now(), expiresAt: expiresAt.getTime() }),
                expiresAt])
            return reply({ authorizeUrl: request.url })
          }
          if (!row.oidcConfig) return err(404, "not_found")
          let parsed: unknown
          try { parsed = JSON.parse(row.oidcConfig) } catch { return err(409, "sso_provider_changed") }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return err(409, "sso_provider_changed")
          const cfg = parsed as Record<string, unknown>
          if (!entryPointUrl(cfg.authorizationEndpoint) || typeof cfg.clientId !== "string") return err(409, "sso_provider_changed")
          const authorize = new URL(cfg.authorizationEndpoint)
          const link = beginLink(secret, { providerId, rowId: row.id, userId: s.userId, sessionId: s.id, cfgHash: configHash(row.oidcConfig) })
          authorize.searchParams.set("response_type", "code")
          authorize.searchParams.set("client_id", cfg.clientId)
          authorize.searchParams.set("redirect_uri", LINK_CALLBACK)
          authorize.searchParams.set("scope", "openid email profile")
          authorize.searchParams.set("state", link.state)
          authorize.searchParams.set("nonce", link.nonce)
          authorize.searchParams.set("code_challenge", link.challenge)
          authorize.searchParams.set("code_challenge_method", "S256")
          return reply({ authorizeUrl: authorize.toString() })
        }
        if (p.length === 3 && p[2] === "callback" && r.method === "GET") {
          // The IdP's own refusal (error/error_description) becomes one of our codes; the description is dropped.
          if (u.searchParams.has("error")) return linkReturn(idpLinkRefusal(u.searchParams.get("error")))
          const secret = (await auth.$context).secret
          const state = readLinkState(secret, u.searchParams.get("state"))
          if (!state.ok) return linkReturn(state.code)
          const link = state.payload, linkVerifier = state.verifier
          // §3 row 2 / §5: the callback belongs to the session that started the link. Absent = the engine's 401;
          // a switched or ended session writes nothing.
          const { active: live } = await auth.api.noovLiveSession({ headers: r.headers })
          // A browser redirect mid-handshake lands here with no session when it expired: every other refusal of this
          // flow is a redirect, so is this one (review F11) — the engine prologue's own 401 is bypassed for this GET
          // by the early return below, and the arm-level check almost never fires.
          if (!live) return linkReturn("unauthorized")
          if (live.user.id !== link.userId || live.session.id !== link.sessionId) return linkReturn("session_changed")
          const code = u.searchParams.get("code")
          if (!code) return linkReturn("missing_code")
          // §5: the same stored row and config the authorization was built against — id, verified domain and config
          // hash together (review F1): a domain change un-verifies the row, and a delete-and-re-register under the
          // same providerId is a different row. A changed or deleted connection stops here before any network call.
          const row = (await pool.query<{ id: string; oidcConfig: string | null; domainVerified: boolean }>(
            `select id, "oidcConfig", "domainVerified" from "ssoProvider" where "providerId"=$1`, [link.providerId])).rows[0]
          if (!row?.oidcConfig || row.id !== link.rowId || row.domainVerified !== true || configHash(row.oidcConfig) !== link.cfgHash)
            return linkReturn("sso_provider_changed")
          let parsed: unknown
          try { parsed = JSON.parse(row.oidcConfig) } catch { return linkReturn("sso_provider_changed") }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return linkReturn("sso_provider_changed")
          const { tokenEndpoint, clientId, clientSecret, issuer: expectedIssuer, jwksEndpoint } = parsed as Record<string, unknown>
          if (typeof tokenEndpoint !== "string" || !tokenEndpoint || typeof clientId !== "string" || !clientId
            || typeof clientSecret !== "string" || !clientSecret || typeof expectedIssuer !== "string" || !expectedIssuer
            || typeof jwksEndpoint !== "string" || !jwksEndpoint) return linkReturn("sso_provider_changed")
          // §3: code exchange (form POST, PKCE verifier, same redirect_uri as the authorization; JSON or form answer).
          // The address is checked again: the row can be older than the check at save, and a name can point elsewhere by now.
          let tokens: Record<string, unknown> | null = null
          const res = await providerFetch(tokenEndpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: new URLSearchParams({
              grant_type: "authorization_code", code, redirect_uri: LINK_CALLBACK, client_id: clientId,
              client_secret: clientSecret, code_verifier: linkVerifier,
            }),
          })
          if (res.ok) {
            const text = await res.text()
            let body: unknown
            try { body = JSON.parse(text) } catch { body = Object.fromEntries(new URLSearchParams(text)) }
            if (body && typeof body === "object" && !Array.isArray(body)) tokens = body as Record<string, unknown>
          }
          if (!tokens) return linkReturn("token_exchange_failed")
          if (typeof tokens.id_token !== "string" || !tokens.id_token) return linkReturn("id_token_invalid")
          // §3: signature, issuer, audience, expiry and nonce are verified against the stored JWKS and config before any
          // claim is read. Then OUR OWN read of the address (never trustEmailVerified): it must be this account's
          // address, case-insensitively, and the IdP must assert it verified — otherwise email_not_verified.
          const claims = await verifyLinkIdToken({ jwksEndpoint, issuer: expectedIssuer, clientId, idToken: tokens.id_token, nonce: link.nonce })
          if (!claims) return linkReturn("id_token_invalid")
          const sub = claims.sub
          if (typeof sub !== "string" || !sub) return linkReturn("id_token_invalid")
          if (typeof claims.email !== "string" || claims.email.toLowerCase() !== live.user.email.toLowerCase() || claims.email_verified !== true)
            return linkReturn("email_not_verified")
          // §5: bind under the connection's lock in one transaction — lock order acl_revision (transaction) then the row,
          // the sign-in callbacks' own no-op update; compare against the config the link was prepared for; then the
          // link row and its audit row commit together.
          return transaction(async (c) => {
            // Review F1: the fence is row id + verified flag + config hash together — a delete-and-re-register under
            // the same providerId is a different row, and a domain change un-verifies the row; both refuse here.
            const locked = (await c.query<{ id: string; organizationId: string; oidcConfig: string | null; domainVerified: boolean; domain: string }>(
              `update "ssoProvider" set "providerId"=$1 where "providerId"=$1 returning *`, [link.providerId])).rows[0]
            if (!locked?.oidcConfig || locked.id !== link.rowId || locked.domainVerified !== true || configHash(locked.oidcConfig) !== link.cfgHash)
              return linkReturn("sso_provider_changed")
            // Review F2: the connection's trust extends only to its own verified domain — the account's address must
            // live there, or an org admin's IdP could assert a victim's address and link it with one click.
            if ((live.user.email.split("@")[1] ?? "").toLowerCase() !== locked.domain) return linkReturn("email_domain_mismatch")
            const existing = (await c.query<{ userId: string }>(
              `select "userId" from account where "providerId"=$1 and "accountId"=$2`, [link.providerId, sub])).rows[0]
            if (existing) return existing.userId === live.user.id ? linkReturn("linked") : linkReturn("account_taken")
            // Review F10: one link per (connection, user) — a second IdP subject with the same verified address does
            // not add a second row.
            if ((await c.query(`select 1 from account where "providerId"=$1 and "userId"=$2`, [link.providerId, live.user.id])).rowCount)
              return linkReturn("link_conflict")
            await c.query(
              `insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values ($1,$2,$3,$4,now(),now())`,
              [randomUUID(), sub, link.providerId, live.user.id])
            // §3 row 5: the link stores its own row and marks the address verified when the IdP asserted it (we only
            // reach the insert after our own email_verified read).
            await c.query(`update "user" set "emailVerified"=true, "updatedAt"=now() where id=$1 and "emailVerified" is distinct from true`, [live.user.id])
            await writeAudit(c, `user:${live.user.id}`, "sso.connection.linked",
              { providerId: link.providerId, organizationId: locked.organizationId, accountSubject: sub })
            return linkReturn("linked")
          })
        }
        return err(404, "not_found")
      }
      if (p[0] === "apps") {
        if (!await platform(s.userId, pool,r.method==="GET")) return err(403, "forbidden")
        const app = p[1]
        if (!app && r.method === "GET") return readSnapshot(async (c) => reply(await listApps(c)))
        if (!app || !APP.test(app) || ["auth","system","platform"].includes(app)) return err(400, "invalid_app")
        if (p[2] === "usage" && p.length === 3 && r.method === "GET") {
          return readSnapshot(async (c) => {
            if (!await platform(s.userId, c, true)) return err(403, "forbidden")
            const a = (await c.query<{ client_id: string | null }>(`select client_id from acl_app where app=$1`, [app])).rows[0]
            if (!a?.client_id) return err(404, "not_found")
            return reply(await readAppUsage(c, s.userId, app))
          })
        }
        if (p[2] === "pull" && p.length === 3 && r.method === "POST") {
          if (Object.keys(b).length) return err(400,"invalid_request")
          if (!await platform(s.userId,pool)) return err(403,"forbidden")
          const a = (await pool.query(`select client_id,registry_url from acl_app where app=$1`, [app])).rows[0]
          if (!a?.registry_url) return err(404, "not_found")
          const status = await stageRegistry(app, `user:${s.userId}`)
          return reply({ ok: true, hash: status?.hash ?? null })
        }
        if (p[2] === "pull" && p[3] === "apply" && p.length === 4 && r.method === "POST") {
          if (Object.keys(b).some((k) => !["candidate_hash","base_etag","confirm_removals","confirm_restores"].includes(k))
            || typeof b.candidate_hash !== "string" || !/^[a-f0-9]{64}$/.test(b.candidate_hash)
            || (b.base_etag !== null && typeof b.base_etag !== "string")
            || ["confirm_removals","confirm_restores"].some((k) => k in b && (!Array.isArray(b[k]) || !b[k].every((x: unknown) => typeof x === "string")))) return err(400,"invalid_request")
          if (!await platform(s.userId,pool)) return err(403,"forbidden")
          const a = (await pool.query(`select client_id,registry_url from acl_app where app=$1`, [app])).rows[0]
          if (!a?.registry_url) return err(404, "not_found")
          const result = await applyRegistryCandidate(app,a.client_id,b.candidate_hash,b.base_etag,b,a.registry_url,(c) => platform(s.userId,c),`user:${s.userId}`)
          return reply(result)
        }
        if (p[2] === "custom-permissions" && p.length === 3 && r.method === "PUT")
          return reply(await setCustomPermissions(app,s.userId,b,(c) => platform(s.userId,c)))
        if (p[2] === "agent-clients") {
          const clientId = p[3]
          if (clientId !== undefined && !ID.test(clientId)) return err(400, "invalid_client")
          // Creating and changing one ask for the same confirmation as the app itself. Disabling only takes access away.
          if (p.length === 3 && r.method === "POST") {
            await readSnapshot((c) => agentCheck(c,app,b))
            const verify = await stepUp(s.userId,s.id,"auth:app:manage", action)
            return asActor({ actor: `user:${s.userId}`, userId: s.userId, op: "oauth.client.agent.created" }, () => transaction(async (c) => {
              if (!await platform(s.userId,c)) return err(403,"forbidden")
              await verify(c)
              return reply(await provisionAgentClient(c,s.userId,app,b),201)
            }))
          }
          if (!clientId) return err(404,"not_found")
          if (p.length === 4 && r.method === "PATCH") {
            if (Object.keys(b).some((k) => !["name","redirects","method","code"].includes(k)) || !("name" in b || "redirects" in b)) return err(400,"invalid_request")
            const name = "name" in b ? agentName(b.name) : undefined
            const rs = "redirects" in b ? agentRedirects(b.redirects) : undefined
            await readSnapshot((c) => liveAgent(c,app,clientId,false))
            const verify = await stepUp(s.userId,s.id,"auth:app:manage", action)
            return asActor({ actor: `user:${s.userId}`, userId: s.userId, op: "oauth.client.agent.updated" }, () => transaction(async (c) => {
              if (!await platform(s.userId,c)) return err(403,"forbidden")
              await verify(c)
              await liveAgent(c,app,clientId)
              await c.query(`update "oauthClient" set name=coalesce($3,name),"redirectUris"=coalesce($4,"redirectUris"),"updatedAt"=now() where "clientId"=$1 and metadata->>'noovAgentClient'=$2`,
                [clientId,app,name ?? null,rs ? JSON.stringify(rs) : null])
              return reply({ ok:true })
            }))
          }
          if (p.length === 5 && p[4] === "disable" && r.method === "POST") {
            if (Object.keys(b).length) return err(400,"invalid_request")
            return asActor({ actor: `user:${s.userId}`, userId: s.userId, op: "oauth.client.agent.disabled" }, () => transaction(async (c) => {
              if (!await platform(s.userId,c)) return err(403,"forbidden")
              await liveAgent(c,app,clientId)
              await c.query(`update "oauthClient" set disabled=true,"updatedAt"=now() where "clientId"=$1 and metadata->>'noovAgentClient'=$2`, [clientId,app])
              return reply({ ok:true })
            }))
          }
          return err(404,"not_found")
        }
        if (r.method === "PATCH" && p.length === 2) {
          // Validate static body shapes after the auth:app:manage capability check and before step-up, so malformed
          // inputs never debit the shared 5-per-5-minute attempt counter (matching users/settings/staff step-up routes).
          if (Object.keys(b).some((k) => !["disabled","redirects","registry_url","launch_url","display_name","scopes","audience","method","code","was"].includes(k))) return err(400,"invalid_request")
          const nextAud = "audience" in b ? safeURL(b.audience) : undefined
          if (nextAud !== undefined && reservedAudience(nextAud)) return err(400,"invalid_audience")
          const nextDisplayName = "display_name" in b ? appDisplayName(b.display_name) : undefined
          if ("scopes" in b && (!Array.isArray(b.scopes) || b.scopes.length>2 || !b.scopes.every((scope: unknown) => scope === "profile" || scope === "email"))) return err(400,"invalid_scopes")
          const nextLaunchUrl = "launch_url" in b ? launchUrl(b.launch_url) : undefined
          if ("disabled" in b && typeof b.disabled !== "boolean") return err(400,"invalid_request")
          const nextRedirects = "redirects" in b ? redirects(b.redirects) : undefined
          // `was` is the list the page had loaded, compared with what is stored as it is. Not a new list: an address today's
          // rule refuses (or writes differently) must not stop a page from replacing it.
          let nextWas: string[] | undefined
          if ("was" in b) {
            if (!Array.isArray(b.was) || b.was.length > 1000 || !b.was.every((s: unknown) => typeof s === "string" && s.length <= 2048)) return err(400, "invalid_request")
            nextWas = b.was as string[]
          }
          if ("registry_url" in b && b.registry_url !== null) { if (typeof b.registry_url !== "string") return err(400,"invalid_request"); registryTarget(b.registry_url) }
          // A list already out of date costs no confirmation. The comparison under the lock below decides.
          if (nextWas) {
            const now = (await pool.query<{ redirects: string[] | null }>(`select c."redirectUris" redirects from acl_app a join "oauthClient" c on c."clientId"=a.client_id where a.app=$1`,[app])).rows[0]
            if (now && !sameSet(now.redirects ?? [], nextWas)) return err(409,"redirects_changed")
          }
          const verify = await stepUp(s.userId,s.id,"auth:app:manage", action)
          return transaction(async (c) => {
            await verify(c)
            const a = (await c.query<{ client_id: string | null; audience: string }>(`select client_id,audience from acl_app where app=$1 for update`,[app])).rows[0]
            if (!a) return err(404,"not_found")
            if (nextWas !== undefined) {
              if (!a.client_id) return err(404,"not_found")
              const stored = (await c.query<{ redirects: string[] | null }>(`select "redirectUris" redirects from "oauthClient" where "clientId"=$1 for update`,[a.client_id])).rows[0]?.redirects ?? []
              if (!sameSet(stored, nextWas)) return err(409,"redirects_changed")
            }
            if (nextAud !== undefined) {
              if (!a.client_id) return err(404,"not_found")
              if (nextAud !== a.audience) {
                if ((await c.query(`select 1 from acl_app where audience=$1 and app<>$2`,[nextAud,app])).rowCount) return err(409,"conflict")
                // Atomically create or adopt an enabled resource; a disabled row (including one inserted concurrently) returns no row.
                const adopted = await c.query<{ disabled: boolean | null }>(
                  `insert into "oauthResource"(id,identifier,name,disabled,"dpopBoundAccessTokensRequired","policyVersion","createdAt","updatedAt")
                   values($1,$2,$3,false,false,1,now(),now())
                   on conflict(identifier) do update set "updatedAt"=now() where not coalesce("oauthResource".disabled,false)
                   returning disabled`,
                  [randomUUID(),nextAud,app],
                )
                if (adopted.rowCount !== 1 || adopted.rows[0]?.disabled) return err(409,"resource_disabled")
                const linked = !!(await c.query(`select 1 from "oauthClientResource" where "clientId"=$1 and "resourceId"=$2`,[a.client_id,nextAud])).rowCount
                if (linked) {
                  await c.query(`delete from "oauthClientResource" where "clientId"=$1 and "resourceId"=$2`,[a.client_id,a.audience])
                } else {
                  const repointed = await c.query(`update "oauthClientResource" set "resourceId"=$3 where "clientId"=$1 and "resourceId"=$2`,[a.client_id,a.audience,nextAud])
                  if (!repointed.rowCount) await c.query(`insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())`,[randomUUID(),a.client_id,nextAud])
                }
                await c.query(`delete from "oauthClientResource" l using "oauthClient" cl where l."clientId"=cl."clientId" and cl.metadata->>'noovAgentClient'=$1 and l."resourceId"=$2`,[app,a.audience])
                await c.query(`update acl_app set audience=$2,updated_at=now() where app=$1`,[app,nextAud])
                await writeAudit(c,`user:${s.userId}`,"app.audience",{ app, before: a.audience, after: nextAud })
              }
            }
            await changeApp(c, s.userId, app, { display_name: nextDisplayName, disabled: b.disabled })
            if ("scopes" in b) {
              const scopes = (await c.query<{ scopes: string[] | null }>(`select scopes from "oauthClient" where "clientId"=$1 for update`,[a.client_id])).rows[0]?.scopes
              if (!Array.isArray(scopes)) return err(409,"scope_policy_unset")
              const next = [...new Set([...scopes.filter((s) => s!=="profile" && s!=="email"),...(b.scopes as string[])])]
              await c.query(`update "oauthClient" set scopes=$2,"updatedAt"=now() where "clientId"=$1`,[a.client_id,JSON.stringify(next)])
            }
            if (nextLaunchUrl !== undefined) {
              if (!a.client_id) return err(404,"not_found")
              await c.query(`update acl_app set launch_url=$2 where app=$1 and launch_url is distinct from $2`, [app, nextLaunchUrl])
            }
            if (nextRedirects !== undefined) {
              await c.query(`update "oauthClient" set "redirectUris"=$2,"grantTypes"=$3,"responseTypes"=$4,"postLogoutRedirectUris"=$5,"updatedAt"=now() where "clientId"=$1`,
                [a.client_id,JSON.stringify(nextRedirects),JSON.stringify(["client_credentials",...(nextRedirects.length?["authorization_code","refresh_token"]:[])]),JSON.stringify(nextRedirects.length?["code"]:[]),JSON.stringify(nextRedirects.map((u)=>new URL("/apps/",u).toString()))])
            }
            if ("registry_url" in b) {
              const changed = !!(await c.query(`update acl_app set registry_url=$2 where app=$1 and registry_url is distinct from $2 returning app`,[app,b.registry_url])).rowCount
              if (changed) {
                await c.query(`insert into acl_registry(app) values($1) on conflict do nothing`,[app])
                await c.query(`update acl_registry set fetched_at=null,hash=null,candidate=null,base_etag=null,error=null,error_at=null,updated_at=now() where app=$1`,[app])
              }
            }
            return reply({ ok:true })
          })
        }
        // Capability first (above), then the decision, then the code for the three client writes. A malformed or
        // conflicting create and a read-only actor are refused before stepUp and never spend an attempt; rotate and
        // revoke carry no body to validate. The session read for these shapes is the non-renewing one.
        if (r.method === "POST" && !p[2]) await readSnapshot((c) => provisionCheck(c, app, b))
        const stepped = r.method === "POST" && (p.length === 2 || (p.length === 3 && ["rotate-secret", "revoke-old"].includes(p[2]!)))
        const verify = stepped ? await stepUp(s.userId,s.id,"auth:app:manage", action) : undefined
        return transaction(async (c) => {
          if (!await platform(s.userId,c,r.method==="GET")) return err(403,"forbidden")
          if (verify) await verify(c)
          const a = (await c.query<{ client_id: string | null; audience: string }>(`select client_id,audience from acl_app where app=$1 for update`,[app])).rows[0]
          if (r.method === "POST" && !p[2]) {
            if (a) return err(409,"conflict")
            return reply(await provisionApp(c,s.userId,app,b),201)
          }
          if (!a) return err(404,"not_found")
          if (r.method === "GET" && !p[2]) return reply(await readApp(c,app))
          if (r.method === "POST" && p.length === 3 && ["rotate-secret","revoke-old"].includes(p[2]!)) {
            const row = (await c.query(`select "clientSecret" secret from "oauthClient" where "clientId"=$1 for update`,[a.client_id])).rows[0]
            const current = row.secret.split(" ")[0]
            if (p[2] === "rotate-secret" && row.secret.includes(" ")) return err(409,"rotation_pending")
            const secret = p[2] === "rotate-secret" ? randomBytes(32).toString("base64url") : null
            await c.query(`update "oauthClient" set "clientSecret"=$2,"updatedAt"=now() where "clientId"=$1`,[a.client_id,secret ? `${hashSecret(secret)} ${current}` : current])
            return reply(secret ? { client_secret:secret } : { ok:true })
          }
          return err(404,"not_found")
        })
      }
      if (p[0] === "sessions" && p.length === 1 && r.method === "GET") {
        return readSnapshot(async (c) => {
          if (!await platformCapability(s.userId,"auth:session:read",c)) return err(403,"forbidden")
          const after = u.searchParams.get("after")
          let created: string | null = null, afterId: string | null = null
          if (after !== null) {
            try {
              if (after.length > 200 || !/^[A-Za-z0-9_-]+$/.test(after)) throw new Error()
              const text = Buffer.from(after,"base64url").toString("utf8")
              if (Buffer.from(text,"utf8").toString("base64url") !== after) throw new Error()
              const parsed = JSON.parse(text)
              if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || typeof parsed[1] !== "string"
                || !validInstantUs(parsed[0]) || !ID.test(parsed[1])) throw new Error()
              ;[created,afterId] = parsed
            } catch { return err(400,"invalid_cursor") }
          }
          const pii = await platformCapability(s.userId,"auth:audit.pii:read",c)
          const params = created ? [created,afterId] : []
          const where = created ? ` and (s."createdAt" < $1::timestamptz or (s."createdAt" = $1::timestamptz and s.id < $2))` : ""
          const { rows } = await c.query<any>(`
            select s.id, s."userId" user_id, u.name user_name,
              to_char((s."createdAt" at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') created_key, s."createdAt" created_at, s."expiresAt" expires_at
              ${pii ? `,s."ipAddress" ip_address, s."userAgent" user_agent` : ""}
            from session s join "user" u on u.id = s."userId"
            where s."expiresAt" > now()${where}
            order by s."createdAt" desc, s.id desc limit 51`, params)
          const page = rows.slice(0,50)
          const next = rows.length > 50 ? Buffer.from(JSON.stringify([page[49]!.created_key,page[49]!.id])).toString("base64url") : null
          const apps = await sessionApps(c,page.map((row) => row.id))
          const pin = await platformOrgId(c)
          const staff = pin && page.length ? (await c.query<{ userId: string; role: string }>(
            `select "userId",role from member where "organizationId"=$1 and "userId" = any($2::text[])`,
            [pin,page.map((row) => row.user_id)])).rows : []
          const protectedUsers = new Set([s.userId,...staff.filter((row) => hasStaffRole(row.role)).map((row) => row.userId)])
          return reply({ items: page.map((row) => {
            const item: any = { id: row.id, user: { id: row.user_id, name: row.user_name }, created_at: row.created_at,
              expires_at: row.expires_at, apps: apps.get(row.id) ?? [], protected_user: protectedUsers.has(row.user_id), current: row.id === s.id }
            if (pii) { item.ip_address = row.ip_address ?? null; item.user_agent = row.user_agent ?? null }
            return item
          }), next, pii })
        })
      }
      if (p[0] === "sessions" && p.length === 2 && r.method === "GET") {
        const [,sid] = p
        if (!sid || !ID.test(sid)) return err(400,"invalid_request")
        return readSnapshot(async (c) => {
          if (!await platformCapability(s.userId,"auth:session:read",c)) return err(403,"forbidden")
          const pii = await platformCapability(s.userId,"auth:audit.pii:read",c)
          const row = (await c.query<any>(`select s.id,s."userId" user_id,u.name user_name,s."createdAt" created_at,s."expiresAt" expires_at
            ${pii ? `,s."ipAddress" ip_address, s."userAgent" user_agent` : ""}
            from session s join "user" u on u.id=s."userId" where s.id=$1 and s."expiresAt">now()`, [sid])).rows[0]
          if (!row) return err(404,"not_found")
          const apps = (await sessionApps(c,[sid])).get(sid) ?? []
          const pin = await platformOrgId(c)
          const staffRole = pin ? (await c.query<{role: string}>(`select role from member where "organizationId"=$1 and "userId"=$2 limit 2`,[pin,row.user_id])).rows : []
          if (staffRole.length > 1) return err(409,"ambiguous_platform_membership")
          const item: any = { id: row.id, user: { id: row.user_id, name: row.user_name }, created_at: row.created_at, expires_at: row.expires_at,
            apps, protected_user: row.user_id===s.userId || hasStaffRole(staffRole[0]?.role ?? ""), current: row.id === s.id }
          if (pii) { item.ip_address = row.ip_address ?? null; item.user_agent = row.user_agent ?? null }
          return reply(item)
        })
      }
      if (p[0] === "sessions" && p.length === 3 && p[2] === "end" && r.method === "POST") {
        const [,sid] = p
        if (!sid || !ID.test(sid) || Object.keys(b).some((k) => !["method","code","expected"].includes(k))) return err(400,"invalid_request")
        return reply(await revokeSession(s.userId, s.id, { userId: null }, sid, action, b.expected))
      }
      if (p[0] === "users" && p.length === 4 && p[2] === "sessions" && r.method === "POST") {
        const [,id,,sid] = p
        if (!id || !sid || !ID.test(id) || !ID.test(sid) || Object.keys(b).some((k) => !["method","code"].includes(k))) return err(400,"invalid_request")
        return reply(await revokeSession(s.userId, s.id, { userId: id }, sid, action))
      }
      if (p[0] === "users" && p.length === 3 && p[2] === "developer" && r.method === "PATCH") {
        const id = p[1], actor = s.userId
        if (!id || !ID.test(id) || typeof b.enabled !== "boolean" || Object.keys(b).some((k) => !["enabled","method","code"].includes(k))) return err(400,"invalid_request")
        const verify = await stepUp(actor,s.id,"auth:platform.staff:manage", action)
        return transaction(async (c) => {
          await verify(c)
          if (id===actor) return err(403,"protected_user")
          if (b.enabled && !await activeUser(id,c)) return err(409,"inactive_user")
          const pin = await platformOrgId(c)
          if (!pin) return err(409,"pinned_org_missing")
          const target = await pinnedRole(c,id)
          const roles = roleTokens(target?.role ?? "")
          if (roles.some((role) => role==="platform_owner")) return err(403,"protected_user")
          const next = roles.filter((role) => role!=="platform_developer")
          if (b.enabled) {
            if (!await instanceAdmin(id,c)) return err(409,"instance_admin_domain")
            if (!(await pathCeiling([pin],"auth",c)).some((p)=>PLATFORM_ROLES.platform_developer!.includes(p))) return err(409,"developer_ceiling_missing")
            next.push("platform_developer")
          }
          if (next.join(",")!==(target?.role ?? "")) {
            if (!target) await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`,[randomUUID(),pin,id,next.join(",")])
            else if (next.length) await c.query(`update member set role=$2 where id=$1`,[target.id,next.join(",")])
            else await c.query(`delete from member where id=$1`,[target.id])
          }
          return reply({ok:true})
        })
      }
      if (p[0] === "staff" && p.length === 1 && r.method === "GET") return readSnapshot(async (c) => {
        if (!await platformCapability(s.userId,"auth:platform:read",c)) return err(403,"forbidden")
        const pin = await platformOrgId(c)
        if (!pin) return err(409,"pinned_org_missing")
        // ponytail: one page of 200; platform staff is a handful of people. Page it if that ever stops being true.
        const {rows} = await c.query<{id: string; name: string; email: string; role: string; suspended: boolean; eligible: boolean}>(`select u.id,u.name,u.email,m.role,noov_instance_admin(u.id) eligible,
          (coalesce(u.banned,false) and (u."banExpires" is null or u."banExpires">now())) suspended
          from member m join "user" u on u.id=m."userId" where m."organizationId"=$1 and m.role ~ '(^|,)platform_' order by u.name,u.id limit 201`,[pin])
        const {rows:[count]} = await c.query<{owners: number; usable: number}>(`select owners,usable from noov_count_platform_owners($1)`,[pin])
        return reply({ items: rows.slice(0,200).map(({role,...row}) => ({ ...row, roles: roleTokens(role).filter(isPlatformRole) })),
          more: rows.length>200, owners: count?.owners ?? 0, usable_owners: count?.usable ?? 0, domains: await storedInstanceAdminDomains(c) })
      })
      if (p[0] === "staff" && p.length === 2 && r.method === "PATCH") {
        const id = p[1], actor = s.userId, roles: unknown = b.roles
        // Every input refusal comes before step-up, so a bad request never spends a code or an attempt.
        if (!id || !ID.test(id) || Object.keys(b).some((k) => !["roles","method","code"].includes(k)) || !Array.isArray(roles) || roles.length > STAFF_ROLES.length
          || !roles.every((role) => typeof role === "string" && STAFF_ROLES.includes(role)) || new Set(roles).size !== roles.length) return err(400,"invalid_roles")
        const next = STAFF_ROLES.filter((role) => roles.includes(role))
        // State refusals also come first (read-only), so the console can return to the form before asking for a code.
        await readSnapshot((c) => staffChange(c,actor,id,next))
        const verify = await stepUp(actor,s.id,"auth:platform.staff:manage", action)
        const alert = await transaction(async (c) => {
          const change = await staffChange(c,actor,id,next)
          await verify(c, { ownerChanged: change.ownerAdded || change.ownerRemoved })
          const removed = change.ownerRemoved ? await ownerAlert(c, change.pin, id, actor, true) : undefined
          if (change.changed) {
            if (!change.target) await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`,[randomUUID(),change.pin,id,change.role])
            else if (change.role) await c.query(`update member set role=$2 where id=$1`,[change.target.id,change.role])
            else {
              await c.query(`update session set "activeOrganizationId"=null where "userId"=$1 and "activeOrganizationId"=$2`,[id,change.pin])
              await c.query(`delete from member where id=$1`,[change.target.id])
            }
            await auditMember(c,actor,"staff.roles",{ orgId:change.pin, userId:id, previousRoles:change.current, roles:next })
            // CONSOLE §1 through the F2a invariant: the owner quorum is checked after the write and before commit.
            await assertPlatformOwners(c)
          }
          return change.ownerAdded ? ownerAlert(c, change.pin, id, actor) : removed
        })
        alert?.()
        return reply({ok:true})
      }
      if (p[0] === "elevation-requests" && p.length === 1 && r.method === "GET") return readSnapshot(async (c) => {
        const list = await elevationList(c, s.userId)
        return reply(list)
      })
      if (p[0] === "elevation-requests" && p.length === 1 && r.method === "POST") {
        const actor = s.userId, subjectId = b.user_id
        // Decision 4(c): no time-bound elevation, so a duration is an invalid body key (any unknown key is 400).
        if (Object.keys(b).some((k) => !["user_id","roles","method","code"].includes(k))) return err(400,"invalid_request")
        if (typeof subjectId !== "string" || !ID.test(subjectId)) return err(400,"invalid_request")
        const roles = elevationRoles(b.roles)
        await readSnapshot((c) => elevationRequestCheck(c, actor, subjectId, roles))
        const verify = await stepUp(actor, s.id, ELEVATION_REQUEST, action)
        return transaction(async (c) => {
          await verify(c)
          const checked = await elevationRequestCheck(c, actor, subjectId, roles)
          const id = randomUUID()
          const inserted = await c.query<{ decision_deadline: Date }>(
            `insert into elevation_request(id,subject_id,requester_id,roles) values($1,$2,$3,$4::text[]) returning decision_deadline`,
            [id, subjectId, actor, roles]).catch((e: unknown) => {
              if ((e as { code?: string }).code === "23505") return err(409, "request_pending")
              throw e
            })
          await writeAudit(c, `user:${actor}`, "platform.elevation.requested",
            { requestId: id, orgId: checked.pin, userId: subjectId, roles, decisionDeadline: inserted.rows[0]!.decision_deadline.toISOString() })
          return reply({ ok: true, id }, 201)
        })
      }
      if (p[0] === "elevation-requests" && p.length === 3 && p[2] === "approve" && r.method === "POST") {
        const id = p[1]!, actor = s.userId
        if (!id || !ID.test(id) || Object.keys(b).some((k) => !["method","code"].includes(k))) return err(400,"invalid_request")
        await readSnapshot(async (c) => {
          if (!await platformCapability(actor, ELEVATION_DECIDE, c)) return err(403, "forbidden")
          const row = (await c.query<ElevationRequestRow>(`select * from elevation_request where id=$1`, [id])).rows[0]
          if (!row) return err(404, "not_found")
          await elevationDecideCheck(c, actor, row)
        })
        const verify = await stepUp(actor, s.id, ELEVATION_DECIDE, action)
        const alert = await transaction(async (c) => {
          const row = (await c.query<ElevationRequestRow>(`select * from elevation_request where id=$1 for update`, [id])).rows[0]
          if (!row) return err(404, "not_found")
          await elevationDecideCheck(c, actor, row)
          const requested = STAFF_ROLES.filter((r) => row.roles.includes(r))
          const target = await pinnedRole(c, row.subject_id)
          const held = roleTokens(target?.role ?? "").filter((r) => STAFF_ROLES.includes(r))
          if (requested.every((r) => held.includes(r))) return err(409, "no_change")
          const desired = STAFF_ROLES.filter((r) => held.includes(r) || requested.includes(r))
          const change = await staffChange(c, actor, row.subject_id, desired, { capability: ELEVATION_DECIDE, approvedRequest: true })
          await verify(c, { ownerChanged: change.ownerAdded })
          if (change.changed) {
            if (!change.target) await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`,[randomUUID(),change.pin,row.subject_id,change.role])
            else if (change.role) await c.query(`update member set role=$2 where id=$1`,[change.target.id,change.role])
            else {
              await c.query(`update session set "activeOrganizationId"=null where "userId"=$1 and "activeOrganizationId"=$2`,[row.subject_id,change.pin])
              await c.query(`delete from member where id=$1`,[change.target.id])
            }
          }
          const decided = (await c.query<{ self_approved: boolean }>(
            `update elevation_request set status='approved', decided_by=$2, decided_at=clock_timestamp()
             where id=$1 and status='pending' returning self_approved`, [row.id, actor])).rows[0]
          if (!decided) return err(409, "request_closed")
          await writeAudit(c, `user:${actor}`, decided.self_approved ? "platform.elevation.self_approved" : "platform.elevation.approved",
            { requestId: row.id, orgId: change.pin, userId: row.subject_id, roles: requested, previousRoles: change.current })
          // CONSOLE §1 through the F2a invariant: the owner quorum is checked after the write and before commit.
          await assertPlatformOwners(c)
          return change.ownerAdded ? ownerAlert(c, change.pin, row.subject_id, actor) : undefined
        })
        alert?.()
        return reply({ ok: true })
      }
      if (p[0] === "elevation-requests" && p.length === 3 && p[2] === "deny" && r.method === "POST") {
        const id = p[1]!, actor = s.userId
        if (!id || !ID.test(id) || Object.keys(b).length) return err(400,"invalid_request")
        return transaction(async (c) => {
          if (!await platformCapability(actor, ELEVATION_DECIDE, c)) return err(403, "forbidden")
          const pin = await platformOrgId(c)
          if (!pin) return err(409, "pinned_org_missing")
          const row = (await c.query<ElevationRequestRow>(`select * from elevation_request where id=$1 for update`, [id])).rows[0]
          if (!row) return err(404, "not_found")
          if (row.status !== "pending") return err(409, "request_closed")
          const done = await c.query(`update elevation_request set status='denied', decided_by=$2, decided_at=clock_timestamp() where id=$1 and status='pending'`, [row.id, actor])
          if (done.rowCount !== 1) return err(409, "request_closed")
          await writeAudit(c, `user:${actor}`, "platform.elevation.denied", { requestId: row.id, orgId: pin, userId: row.subject_id, roles: row.roles })
          return reply({ ok: true })
        })
      }
      if (p[0] === "elevation-requests" && p.length === 3 && p[2] === "cancel" && r.method === "POST") {
        const id = p[1]!, actor = s.userId
        if (!id || !ID.test(id) || Object.keys(b).length) return err(400,"invalid_request")
        return transaction(async (c) => {
          const pin = await platformOrgId(c)
          if (!pin) return err(409, "pinned_org_missing")
          const row = (await c.query<ElevationRequestRow>(`select * from elevation_request where id=$1 for update`, [id])).rows[0]
          if (!row) return err(404, "not_found")
          if (row.requester_id !== actor) return err(403, "forbidden")
          if (row.status !== "pending") return err(409, "request_closed")
          const done = await c.query(`update elevation_request set status='cancelled', closed_by=$2, closed_at=clock_timestamp() where id=$1 and status='pending'`, [row.id, actor])
          if (done.rowCount !== 1) return err(409, "request_closed")
          await writeAudit(c, `user:${actor}`, "platform.elevation.cancelled", { requestId: row.id, orgId: pin, userId: row.subject_id, roles: row.roles })
          return reply({ ok: true })
        })
      }
      if (p[0] === "users" && p.length === 3 && ["delete","restore"].includes(p[2] ?? "") && r.method === "POST") {
        const id = p[1], actor = s.userId, deleting = p[2] === "delete"
        if (!id || !ID.test(id) || Object.keys(b).some((k) => !["method","code"].includes(k))) return err(400,"invalid_request")
        await readSnapshot((c) => checkUserLifecycle(c, actor, id, deleting))
        const verify = await stepUp(actor,s.id,"auth:user:manage", action)
        return transaction(async (c) => {
          await verify(c)
          await checkUserLifecycle(c, actor, id, deleting)
          if (deleting) {
            await c.query(`update "oauthRefreshToken" set revoked=clock_timestamp() where "userId"=$1 and revoked is null`, [id])
            await c.query(`update "oauthAccessToken" set revoked=clock_timestamp() where "userId"=$1 and revoked is null`, [id])
            await endAgents(c, `user:${actor}`, id)
            await c.query(`delete from session where "userId"=$1`, [id])
            await c.query(`update "user" set deleted_at=clock_timestamp(),"updatedAt"=now() where id=$1`, [id])
          } else {
            await c.query(`update "user" set deleted_at=null,"updatedAt"=now() where id=$1`, [id])
          }
          await writeAudit(c, `user:${actor}`, deleting ? "user.deleted" : "user.restored", { userId: id })
          return reply({ ok:true })
        })
      }
      if (p[0] === "orgs" && p.length === 3 && ["delete","restore"].includes(p[2] ?? "") && r.method === "POST") {
        const id = p[1], actor = s.userId, deleting = p[2] === "delete"
        if (!id || !ID.test(id) || Object.keys(b).some((k) => !["method","code"].includes(k))) return err(400,"invalid_request")
        await readSnapshot((c) => checkOrgLifecycle(c, actor, id, deleting))
        const verify = await stepUp(actor,s.id,"auth:org:manage", action)
        return transaction(async (c) => {
          await verify(c)
          await checkOrgLifecycle(c, actor, id, deleting)
          await c.query(`update organization set deleted_at=${deleting ? "clock_timestamp()" : "null"} where id=$1`, [id])
          await writeAudit(c, `user:${actor}`, deleting ? "org.deleted" : "org.restored", { orgId: id })
          return reply({ ok:true })
        })
      }
      if (p[0] === "orgs" && p.length === 3 && p[2] === "reparent" && r.method === "POST") {
        const [,id] = p, actor = s.userId
        if (!id || !ID.test(id) || Object.keys(b).some((k) => !["parent_id","method","code"].includes(k))
          || (b.parent_id !== null && (typeof b.parent_id !== "string" || !ID.test(b.parent_id)))) return err(400,"invalid_request")
        const parentId = b.parent_id as string | null
        await readSnapshot(async (c) => {
          await platformManage(actor, "auth:org:manage", c)
          if (id === await platformOrgId(c)) return err(403, "pinned_org")
          await checkReparent(c, id, parentId)
        })
        const verify = await stepUp(actor,s.id,"auth:org:manage", action)
        return transaction(async (c) => {
          await verify(c)
          await platformManage(actor, "auth:org:manage", c)
          if (id === await platformOrgId(c)) return err(403, "pinned_org")
          const checked = await checkReparent(c, id, parentId)
          await c.query(`update organization set "parentId"=$2 where id=$1`, [id,parentId])
          await writeAudit(c, `user:${actor}`, "org.reparented", { orgId:id, previousParentId:checked.previousParent, parentId, affects_descendants:true })
          return reply({ ok:true, subtree: checked.subtree })
        })
      }
      if ((p[0] === "users" || p[0] === "orgs") && p.length <= 2) {
        const isUser = p[0] === "users", id = p[1], actor = s.userId
        if (id && !ID.test(id)) return err(400,"invalid_id")
        if (r.method === "GET") return readSnapshot(async (c) => {
          if (!await platformCapability(actor,isUser ? "auth:user:read" : "auth:org:read",c)) return err(403,"forbidden")
          const q = (u.searchParams.get("q") ?? "").trim().slice(0,100), after = u.searchParams.get("after") ?? ""
          if (after && !ID.test(after)) return err(400,"invalid_cursor")
          const fields = isUser ? `id,name,email,${usernameOf('"user".id')} username,deleted_at,(coalesce(banned,false) and ("banExpires" is null or "banExpires">now())) suspended,noov_instance_admin(id) instance_admin_allowed`
            : ORG_FIELDS
          const table = isUser ? `"user"` : `organization`
          const deleted = u.searchParams.get("deleted")
          if (deleted !== null && deleted !== "true") return err(400,"invalid_filter")
          if (!id) {
            const search = isUser ? "email" : "slug"
            const rows = (await c.query(`select ${fields} from ${table} where id>$1 and ${deleted === "true" ? "true" : "deleted_at is null"} and
              (strpos(lower(name),lower($2))>0 or strpos(lower(${search}),lower($2))>0) order by id limit 51`,[after,q])).rows
            return reply({ items: rows.slice(0,50), next: rows.length>50 ? rows[49]!.id : null })
          }
          const found = await recordId(c, isUser ? "users" : "orgs", id)
          if (!found) return err(404,"not_found")
          if (!isUser) return reply(await readOrg(c,found))
          const item = (await c.query(`select ${fields} from ${table} where id=$1`,[found])).rows[0]
          if (!item) return err(404,"not_found")
          const memberships = (await c.query(`select o.id,o.name,m.role from member m join organization o on o.id=m."organizationId" where m."userId"=$1 order by o.name,o.id limit 101`,[item.id])).rows
          const sessions = await platformCapability(s.userId,"auth:session:read",c) ? (await c.query(`select id,"createdAt" created_at,"expiresAt" expires_at from session where "userId"=$1 and "expiresAt">now() order by "expiresAt" desc limit 50`,[item.id])).rows : null
          const staffRole = (await pinnedRole(c,item.id))?.role ?? ""
          const protected_user = item.id===actor || hasStaffRole(staffRole)
          return reply({ ...item, protected_user, developer: roleTokens(staffRole).some((role)=>role==="platform_developer"),
            developer_editable: item.id!==actor && !item.suspended && !hasOwnerRole(staffRole), memberships: memberships.slice(0,100), more_memberships: memberships.length>100, apps: await appOverview(item.id,c), sessions })
        })
        if (isUser && !id && r.method === "POST") {
          if (Object.keys(b).some((k) => !["email","name","method","code"].includes(k))) return err(400,"invalid_request")
          const email = z.string().trim().toLowerCase().max(254).email().safeParse(b.email)
          if (!email.success) return err(400,"invalid_email")
          const name = typeof b.name === "string" ? b.name.trim() : ""
          if (!name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) return err(400,"invalid_name")
          // R-pr66 M2: the created account signs in by email only; with no sender it could never sign in. Refuse before any
          // proof is spent (capability first, so the refusal reveals nothing to callers without it).
          if (!emailFrom) return await platformCapability(actor,"auth:user:manage") ? err(409,"email_sign_in_unavailable") : err(403,"forbidden")
          const verify = await stepUp(actor,s.id,"auth:user:manage", action)
          return transaction(async (c) => {
            await verify(c)
            if ((await c.query(`select 1 from "user" where lower(email)=$1`,[email.data])).rowCount) return err(409,"email_taken")
            const userId = randomUUID()
            // Passwordless by construction: no credential account, no Better Auth role, no organization membership.
            await c.query(`insert into "user"(id,name,email,"emailVerified","createdAt","updatedAt") values($1,$2,$3,false,now(),now())`,[userId,name,email.data])
            await writeAudit(c, `user:${actor}`, "user.created", { userId }) // R-pr66 B1: the email stays behind auth:user:read
            return reply({ ok:true, id:userId },201)
          })
        }
        if (isUser) {
          if (!id || r.method !== "PATCH" || typeof b.suspended !== "boolean" || Object.keys(b).some((k) => !["suspended","method","code"].includes(k))) return err(400,"invalid_request")
          const needs = b.suspended ? ["auth:user:manage", "auth:session:revoke"] : ["auth:user:manage"]
          await readSnapshot(async (c) => {
            for (const permission of needs) await platformManage(actor, permission, c)
            await protectedUser(c, actor, id)
          })
          const verify = await stepUp(actor,s.id,needs, action)
          const tokens = await transaction(async (c) => {
            await verify(c)
            await protectedUser(c, actor, id)
            const target = (await c.query(`select banned,"banExpires" from "user" where id=$1`,[id])).rows[0]
            if (!target) return err(404,"not_found")
            const tokens = (await c.query<{token: string}>(`select token from session where "userId"=$1`,[id])).rows.map((row) => row.token)
            // Never revive sessions if the earlier suspension only partially ended them.
            if (!b.suspended && target.banned && tokens.length) return err(409,"sessions_remain")
            const changed = await c.query(`update "user" set banned=$2,"banExpires"=null,"banReason"=null,"updatedAt"=now()
              where id=$1 and (banned is distinct from $2 or "banExpires" is not null)`,[id,b.suspended])
            if (changed.rowCount) await writeAudit(c, `user:${actor}`, b.suspended ? "user.suspended" : "user.reactivated", { userId: id })
            if (b.suspended) await endAgents(c, `user:${actor}`, id)
            return b.suspended ? tokens : []
          })
          return reply(await endSessions(tokens))
        }
        if ((!id && r.method !== "POST") || (id && r.method !== "PATCH")) return err(404,"not_found")
        const verify = id ? await stepUp(actor, s.id, "auth:org:manage", action) : undefined
        return transaction(async (c) => {
          if (verify) await verify(c)
          if (!await platformCapability(actor,"auth:org:manage",c)) return err(403,"forbidden")
          const name: unknown = b.name
          if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length>100 || /[\u0000-\u001f\u007f]/.test(name))) return err(400,"invalid_name")
          if (!id) {
            if (Object.keys(b).some((k) => !["name","slug"].includes(k)) || typeof name !== "string" || typeof b.slug !== "string" || !SLUG.test(b.slug)) return err(400,"invalid_org")
            const newId = randomUUID()
            await c.query(`insert into organization(id,name,slug,"createdAt",kind,status) values($1,$2,$3,now(),'partner','active')`,[newId,name.trim(),b.slug]).catch(slugTaken)
            // A cross-tenant operator doesn't become a tenant member by creating the org.
            return reply({ id: newId },201)
          }
          if (Object.keys(b).some((k) => !["name","slug","status","method","code"].includes(k)) || (name===undefined && b.slug===undefined && b.status===undefined) ||
            (b.slug!==undefined && (typeof b.slug !== "string" || !SLUG.test(b.slug))) ||
            (b.status!==undefined && b.status!=="active" && b.status!=="suspended")) return err(400,"invalid_org")
          if (id===await platformOrgId(c)) return err(403,"pinned_org")
          const row = (await c.query(`select name,slug,status from organization where id=$1 for update`,[id])).rows[0]
          if (!row) return err(404,"not_found")
          if (b.status!==undefined && !["active","suspended"].includes(row.status)) return err(409,"invalid_transition")
          const nextName = typeof name === "string" ? name.trim() : row.name
          const nextStatus = b.status ?? row.status
          const nextSlug = b.slug ?? row.slug // the old one keeps answering: trigger noov_org_slug
          if (nextName!==row.name || nextSlug!==row.slug || nextStatus!==row.status) {
            await c.query(`update organization set name=$2,slug=$4,status=$3 where id=$1`,[id,nextName,nextStatus,nextSlug]).catch(slugTaken)
            await writeAudit(c, `user:${actor}`, nextStatus!==row.status ? "organization.status" : "organization.rename", { orgId:id, previousStatus:row.status, status:nextStatus,
              ...(nextSlug!==row.slug && { previousSlug:row.slug, slug:nextSlug }) })
          }
          return reply({ ok:true })
        })
      }
      if (p[0] === "orgs" && p[2] === "members" && p.length === 3 && r.method === "GET") return readSnapshot(async (c) => {
        const ref = p[1]
        if (!ref || !ID.test(ref)) return err(400,"invalid_id")
        const org = await recordId(c, "orgs", ref)
        if (!org) return err(404,"not_found")
        if (!await mayReadRoster(c, s.userId, org)) return err(403,"forbidden")
        return reply(await readMembers(c, org))
      })
      if (p[0] === "orgs" && p[2] === "members" && p.length === 3 && r.method === "POST") return transaction(async (c) => {
        const org = p[1]
        if (!org || !ID.test(org)) return err(400,"invalid_id")
        return reply(await addMember(c,s.userId,org,b),201)
      })
      if (p[0] === "orgs" && p[2] === "members" && p.length === 4 && (r.method === "PATCH" || r.method === "DELETE")) return transaction(async (c) => {
        const [,org,,member] = p
        if (!org || !member || !ID.test(org) || !ID.test(member)) return err(400,"invalid_id")
        const operator = await platformCapability(s.userId,"auth:org:manage",c)
        const tenant = r.method === "DELETE" && await tenantAdmin(s.userId,org,c)
        if (r.method === "PATCH" ? !operator || org === await platformOrgId(c) : !operator && !await orgMay(s.userId,org,"member:delete",c)) return err(403,"forbidden")
        if (!(await chains([org],c)).get(org)?.eligible) return err(409,"inactive_org")
        const role: unknown = b.role
        if (r.method === "PATCH") {
          if (Object.keys(b).length !== 1) return err(400,"invalid_role")
          await assignableMemberRole(c,org,role)
        }
        const target = (await c.query<{role: string; userId: string}>(`select role,"userId" from member where id=$1 and "organizationId"=$2`,[member,org])).rows[0]
        if (!target) return err(404,"not_found")
        const owner = roleTokens(target.role).includes("owner")
        // Only an owner removes an owner; an operator from outside changes neither owners nor themselves.
        const mine = owner && tenant ? (await c.query<{role: string}>(`select role from member where "organizationId"=$1 and "userId"=$2`,[org,s.userId])).rows[0]?.role : undefined
        if (hasStaffRole(target.role) || (operator && !tenant && target.userId === s.userId) || (owner && !roleTokens(mine ?? "").includes("owner"))) return err(403,"protected_member")
        if (r.method === "DELETE") {
          if (!operator && !await mayChange(s.userId,org,member,c)) return err(403,"protected_member")
          if (owner) {
            const rows = (await c.query<{role: string}>(`select role from member where "organizationId"=$1 for update`,[org])).rows
            const owners = rows.filter((row) => row.role.split(",").some((token) => token === "owner")).length
            if (owners <= 1) return err(409,"last_owner")
          }
          await c.query(`update session set "activeOrganizationId"=null where "userId"=$1 and "activeOrganizationId"=$2`,[target.userId,org])
          await c.query(`delete from member where id=$1`,[member])
          await auditMember(c,s.userId,"member.remove",{ orgId:org, userId:target.userId, role:target.role })
        } else if (target.role !== role) {
          await c.query(`update member set role=$2 where id=$1`,[member,role])
          await auditMember(c,s.userId,"member.role",{ orgId:org, userId:target.userId, previousRole:target.role, role })
        }
        return reply({ ok:true })
      })
      // Several roles per person: a change names what it adds and what it takes away, so two editors never undo each other
      // from an old copy. In the platform org a role here is an app role (a linked template); platform roles go through /staff.
      if (p[0] === "orgs" && p[2] === "members" && p.length === 5 && p[4] === "roles" && r.method === "PATCH") return transaction(async (c) => {
        const [,org,,member] = p
        if (!org || !member || !ID.test(org) || !ID.test(member)) return err(400,"invalid_id")
        return reply(await changeMemberRoles(c,s.userId,org,member,b))
      })
      if (p[0] === "orgs" && p[2] === "roles" && p.length === 4 && (r.method === "PUT" || r.method === "DELETE")) return transaction(async (c) => {
        const [,org,,role] = p
        if (!org || !role || !ID.test(org)) return err(400,"invalid_id")
        return reply(await writeRole(c, s.userId, org, role, r.method === "PUT" ? b : null))
      })
      if (p[0] === "orgs" && p[2] === "usage" && p.length === 3 && r.method === "GET") return readSnapshot(async (c) => {
        const org = p[1]
        if (!org || !ID.test(org)) return err(400,"invalid_id")
        const perms = await platformPermissions(s.userId, c)
        if (!perms.includes("auth:org:read")) return err(403,"forbidden")
        const found = await recordId(c,"orgs",org)
        if (!found) return err(404,"not_found")
        return reply(await readOrgUsage(c, found, perms.includes("auth:org:manage")))
      })
      if (p[0] === "orgs" && ID.test(p[1] ?? "") && p[2] === "templates") return transaction(async (c) => {
        const org = p[1]!, id = p[3]
        if (r.method === "GET" && !id) return reply(await listAppRoles(c,s.userId,org))
        await policyAdmin(s.userId,org,c)
        if (!id || !APP_ROLE_ID.test(id)) return err(400,"invalid_template")
        if (p[4] === "members" && ID.test(p[5] ?? "")) {
          const member = p[5]!
          if (!(await c.query(`select 1 from member where id=$1 and "organizationId"=$2`,[member,org])).rowCount) return err(404,"not_found")
          if (r.method === "PUT") await changeAppRoles(c,s.userId,org,member,[id],[])
          else if (r.method === "DELETE") await changeAppRoles(c,s.userId,org,member,[],[id])
          else return err(404,"not_found")
          return reply({ ok:true })
        }
        if (r.method === "GET") return reply({items:(await c.query(`select member_id from acl_attachment where org_id=$1 and template_id=$2 order by member_id`,[org,id])).rows})
        if (r.method === "DELETE") { await c.query(`delete from acl_template where org_id=$1 and id=$2`,[org,id]); return reply({ ok:true }) }
        if (r.method !== "PUT") return err(404,"not_found")
        return reply(await saveAppRole(c,s.userId,org,id,b))
      })
      if (p[0] === "org-templates" && ID.test(p[1] ?? "") && p.length === 2 && (r.method === "PUT" || r.method === "DELETE")) return transaction(async (c) => {
        if (r.method === "DELETE") return reply(await deleteOrgTemplate(c,s.userId,p[1]!))
        return reply(await saveOrgTemplate(c,s.userId,p[1]!,b))
      })
      if (p[0] === "org-templates" && p.length === 1 && r.method === "GET") return readSnapshot(async (c) => {
        if (!await platformCapability(s.userId,"auth:org:read",c)) return err(403,"forbidden")
        return reply(await listOrgTemplates(c))
      })
      return err(404,"not_found")
    }))
  } catch (e) {
    return respond(failure(e))
  }
}
/** POST /v1/step-up/email-code, /v1/step-up/passkey and /v1/step-up/pin (routed by main.ts). */
export const stepUpPin = (r: Request) => setPin(r).catch(failure)
export const stepUpEmailCode = (r: Request) => mailStepUpCode(r).catch(failure)
export const stepUpPasskey = (r: Request) => passkeyChallenge(r).catch(failure)
function failure(e: unknown) {
  if (e instanceof ManifestError) return Response.json({ type:"about:blank",title:e.code,status:e.status,code:e.code,detail:e.message,...e.extra },{ status:e.status,headers:{ "content-type":"application/problem+json","cache-control":"no-store",...(e.status===401?{"www-authenticate":"Bearer"}:{}) } })
  if ((e as {code?:string})?.code==="NO001") return reply({code:"owner_invariant"},409)
  if ((e as {code?:string})?.code==="NO004") return reply({code:"instance_admin_domain"},409)
  if ((e as {code?:string})?.code==="NO002") return Response.json({ type:"about:blank",title:"last_owner",status:409,code:"last_owner",detail:"last_owner" },{ status:409,headers:{ "content-type":"application/problem+json","cache-control":"no-store" } })
  if ((e as {code?:string})?.code==="23505") return reply({code:"conflict"},409)
  // Do not serialize DB/provider errors: they may include credential-bearing queries.
  console.error("engine request failed", e instanceof Error ? e.name : "unknown")
  return reply({ code:"unavailable" },503)
}
