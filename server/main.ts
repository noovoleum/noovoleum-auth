// noovoleum-auth server: Better Auth (OIDC provider, orgs, dynamic roles) + Effect HttpApi (/v1) + console SPA + docs.
import { NodeHttpServerRequest } from "@effect/platform-node"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { ByteSize, Effect, Layer, Redacted, Stream } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerRespondable, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { getMigrations } from "better-auth/db/migration"
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata, verifyOAuthQueryParams } from "@better-auth/oauth-provider"
import { Api, Conflict, CurrentClient, CurrentUser, Forbidden, InvalidRequest, RegistrationAuth, SessionAuth, Unauthorized } from "../shared/api.ts"
import { auth, accessTokenTtl, emailFrom, refreshTokenTtl, seedResources, socialSignIn, ssoEnabled, ssoProvider, supportedClaims } from "./auth.ts"
import { effectiveSsoDomains } from "./settings.ts"
import { usernameOf } from "./identity.ts"
import { ManifestError, getManifest, ceiling, loadCatalog, migrate, orgAccess, registerApp, requirePlatformOrg, requireRestrictedRole, requireSchema, setCeiling, platformCapability, platformOrgId, platformPermissions, tenantAdmin, orgMay, orgPermissions, roleCeiling, warnPlatformCeiling, roleTokens, ELEVATION_REQUEST, ELEVATION_DECIDE } from "./acl.ts"
import { instanceAdmin, requireInstanceAdminDomains } from "./instance-admin.ts"
import { activeUser, asActor, discoveryPool, pool, readSnapshot, type Actor } from "./db.ts"
import { issuer, jwks, migrateKeys, origin, requireIdTokenKey } from "./keys.ts"
import { openGeo } from "./geo.ts"
import { assertOffer, authorizeWireCheck, evaluate, hasAppAccess, MAX_AUTH_AGE_MS, mcpHeld, mcpKind, nullIfRefused, offerRedirect, verifyClientBasic, verifyMachineToken, verifyUserToken } from "./guards.ts"
import { besideGrants, changeMcpAsk, confirmMcpConnection, decideMcpProposal, endMcpConnection, grantsFor, listMcpAsks, listMcpConnections, listMcpProposals, mcp, mcpAskTools, mcpMetadata } from "./mcp.ts"
import { appsUnasked } from "./mcp-ask.ts"
import { MCP_RESOURCE, mcpHostRefusal, onMcpHost, requireMcpConfig } from "./mcp-resource.ts"
import { confirmationRoute } from "./confirmation.ts"
import { ENROLMENT_ROUTES } from "./enrollment.ts"
import { chains, pathCeiling } from "./acl.ts"
import { appDirectory, confirmPasskeyEnrolment, confirmPasskeyRemoval, engine, stepUp, stepUpEmailCode, stepUpPasskey, stepUpPin } from "./engine.ts"
import { auditActorError, auditCsv, auditFilters, auditReceipt, presentAudits, selectAuditExport, selectAuditPage, type AuditView } from "./audit-log.ts"
import { writeAudit } from "./audit-write.ts"
import { appOverview } from "./my-apps.ts"
import { developer } from "./developer.ts"
import { startRegistryRefresh } from "./registry.ts"
import { startOutboxWorker } from "./outbox.ts"
import { CONNECTION_SIGN_IN, connectionSignIn, trySamlLinkAcs } from "./sso.ts"
import { startDetectionWorker } from "./detections.ts"
import { RedactedQuery, SpanNames, Telemetry } from "./telemetry.ts"
import { startElevationWorker } from "./elevation-requests.ts"
import { sweepProposals } from "./proposals.ts"
import { createHash } from "node:crypto"
import { bootstrapEmail, checkOwnerInvite, createFirstOwner, prepareInstallation, publicSetupStatus, SetupError, setupStatus } from "./bootstrap-owner.ts"

const env = process.env
const webRoot = fileURLToPath(new URL(env.WEB_ROOT ?? "../../web", import.meta.url))

const db = <A>(f: () => Promise<A>) => Effect.promise(f)

// ---- middleware implementations -------------------------------------------------------------

const SessionAuthLive = Layer.succeed(SessionAuth)({
  // The cookie credential only documents the scheme; Better Auth reads the full header set itself.
  session: (httpEffect) =>
    Effect.gen(function*() {
      const req = yield* HttpServerRequest.HttpServerRequest
      const s = yield* db(() => auth.api.getSession({ headers: new Headers(req.headers as Record<string, string>) }))
      if (!s || !(yield* db(() => activeUser(s.user.id)))) return yield* new Unauthorized({ message: "Sign in first" })
      const u = s.user as { id: string; email: string; name: string; role?: string | null }
      return yield* Effect.provideService(httpEffect, CurrentUser, { id: u.id, email: u.email, name: u.name, platformAdmin: yield* db(() => platformCapability(u.id,"auth:platform:read")) })
    }),
})

// §8.1: the app's own machine token (client_credentials, scope apps:register, aud {origin}/v1/apps). No shared token.
const RegistrationAuthLive = Layer.succeed(RegistrationAuth)({
  bearer: (httpEffect, { credential }) =>
    Effect.gen(function*() {
      const clientId = yield* db(() => verifyMachineToken(Redacted.value(credential), `${origin}/v1/apps`, "apps:register"))
      if (!clientId) return yield* new Unauthorized({ message: "Missing or invalid machine token" })
      return yield* Effect.provideService(httpEffect, CurrentClient, { clientId })
    }),
})

// ---- handlers ---------------------------------------------------------------------------------

const MetaLive = HttpApiBuilder.group(Api, "meta", (h) =>
  h.handle("meta", () => db(async () => {
    // A fault in the SSO-domain row or its read hides only the SSO button (fail closed: an empty list would mean
    // everyone); email, social and passkey discovery never depend on that row.
    let sso = ssoEnabled, domains: string[] = []
    try {
      // ponytail: fixed 750 ms budget for the domains read; make it configurable if production latency needs it.
      // A stalled read degrades exactly like a rejected one: SSO hidden for this response, everything else normal.
      let timer: ReturnType<typeof setTimeout>
      domains = await Promise.race([
        effectiveSsoDomains(discoveryPool).finally(() => clearTimeout(timer)),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("sso domains read timed out")), 750) }),
      ])
    }
    catch (e) {
      sso = false
      // A category, never the driver's message: that text can carry SQL or connection detail.
      const code = (e as { code?: unknown })?.code
      const category = e instanceof Error && /timed out|timeout/i.test(e.message) ? "timeout"
        : e instanceof Error && e.message === "invalid stored SSO email domains" ? "invalid stored value"
        : typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? `database ${code}` : "database error"
      console.error("sso email domains unreadable; hiding SSO for this response:", category)
    }
    return { issuer, sso, ssoProvider, emailCode: !!emailFrom, emailMagicLink: !!emailFrom,
      ssoDomains: domains, social: socialSignIn, accessTokenTtlSeconds: accessTokenTtl, refreshTokenTtlSeconds: refreshTokenTtl }
  })))

const requireCapability = (permission: string) => Effect.gen(function*() {
  const me = yield* CurrentUser
  if (! (yield* db(() => platformCapability(me.id,permission)))) return yield* new Forbidden({ message: "You don’t have access to this." })
  return me
})
const flat = (rows: ReadonlyArray<{ resource: string; action: string }>) => rows.map((r) => `${r.resource}:${r.action}`).sort()
const filterInput = (input: Record<string, string | undefined>) => Effect.try({
  try: () => auditFilters(input),
  catch: (e) => e instanceof ManifestError ? new InvalidRequest({ message: e.message, code: e.code }) : new InvalidRequest({ message: "invalid audit filters", code: "invalid_request" }),
})

const ConsoleLive = HttpApiBuilder.group(Api, "console", (h) =>
  h.handleAll({
    me: () =>
      Effect.gen(function*() {
        const user = yield* CurrentUser
        // Console view: every membership (even with no app permission), role string as stored, permissions across all
        // apps (union of the token's org/subtree entries).
        return yield* db(() => readSnapshot(async (c) => {
          const entries = await orgAccess(user.id, null, c)
          const image = (path: string, at: Date | null) => at ? `/v1/engine/${path}/avatar?v=${at.getTime()}` : undefined
          const mine = (await c.query<{ username: string | null; used: number; at: Date | null }>(`select ${usernameOf("$1")} username,
            (select count(*)::int from user_handle where user_id=$1) used,(select updated_at from user_avatar where id=$1) at`,[user.id])).rows[0]!
          const { rows } = await c.query<{ id: string; slug: string; aliases: string[]; name: string; role: string; at: Date | null }>(
            `select o.id, o.slug, array(select a.slug from org_slug_alias a where a.org_id = o.id) aliases, (select updated_at from org_avatar v where v.id = o.id) at, o.name, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1 order by o.name`, [user.id])
          const pin = await platformOrgId(c)
          const chain = await chains(rows.map((o) => o.id), c)
          const orgs = []
          for (const { at, ...o } of rows) orgs.push({ ...o, image: image(`orgs/${o.id}`, at), pinned: o.id === pin,
            eligible: chain.get(o.id)?.eligible === true, may: await orgPermissions(user.id, o.id, c),
            permissions: [...new Set(entries.filter((e) => e.id === o.id).flatMap((e) => e.permissions))].sort() })
          const platform = orgs.find((o) => o.id === pin)
          const instanceRoles = platform && await instanceAdmin(user.id, c) ? roleTokens(platform.role) : []
          const permissions = new Set(await platformPermissions(user.id, c, entries))
          // Membership is a label, not an override for a restricted ceiling.
          // `mfaEnabled` is the account's flag. `authenticator` is what an authenticator step-up needs besides it (engine.ts:
          // exactly one verified factor). The flag without one is a state the console cannot repair itself, so it says so.
          const mfaEnabled = !!(await c.query(`select 1 from "user" where id=$1 and "twoFactorEnabled" is true`,[user.id])).rowCount
          const authenticator = (await c.query(`select 1 from "twoFactor" where "userId"=$1 and verified is true limit 2`,[user.id])).rows.length === 1
          const passkey = !!(await c.query(`select 1 from passkey where "userId"=$1 limit 1`,[user.id])).rowCount
          const hasPin = !!(await c.query(`select 1 from user_pin where user_id=$1`,[user.id])).rowCount
          return { user: { ...user, username: mine.username ?? undefined, usernamesUsed: mine.used, image: image("me", mine.at) }, orgs, mfaEnabled, authenticator, passkey, pin: hasPin, platformOwner: instanceRoles.includes("platform_owner"),
            platformDeveloper: instanceRoles.includes("platform_developer"),
            appRead: permissions.has("auth:app:read"), appManage: permissions.has("auth:app:manage"),
            settingsRead: permissions.has("auth:settings:read"), settingsManage: permissions.has("auth:settings:manage"), auditRead: permissions.has("auth:audit:read"),
            auditExport: permissions.has("auth:audit:export"), auditPiiRead: permissions.has("auth:audit.pii:read"),
            systemRead: permissions.has("auth:system:read"), systemManage: permissions.has("auth:system:manage"),
            orgRead: permissions.has("auth:org:read"), orgManage: permissions.has("auth:org:manage"),
            ceilingManage: permissions.has("auth:org.ceiling:manage"),
            userRead: permissions.has("auth:user:read"), userManage: permissions.has("auth:user:manage"),
            staffManage: permissions.has("auth:platform.staff:manage"),
            elevationRequest: permissions.has(ELEVATION_REQUEST), elevationDecide: permissions.has(ELEVATION_DECIDE),
            sessionRead: permissions.has("auth:session:read"), sessionRevoke: permissions.has("auth:session:revoke"),
            devDocsRead: permissions.has("auth:developer.docs:read"), devDesignRead: permissions.has("auth:developer.design:read"),
            platformRead: permissions.has("auth:platform:read") }
        }))
      }),
    apps: () => Effect.gen(function*() {
      const { id } = yield* CurrentUser
      return yield* db(() => readSnapshot(async (c) => {
        const canEdit = await platformCapability(id, "auth:app:manage", c)
        const { rows } = await c.query<{
          app: string
          display_name: string | null
          audience: string
          updated_at: Date
          perms: string[] | null
          manifest_perms: Record<string, { description?: unknown }> | null
          custom_perms: Record<string, { description?: unknown }> | null
          client_id: string | null
          launch_url: string | null
        }>(
          `select a.app, coalesce(nullif(a.display_name_override, ''), nullif(a.manifest->>'display_name', '')) display_name,
             a.audience, a.updated_at, a.client_id, a.launch_url,
             a.manifest->'permissions' manifest_perms, a.custom_permissions custom_perms,
             array_remove(array_agg(p.resource || ':' || p.action order by p.resource, p.action), null) perms
           from acl_app a left join acl_permission p using (app) group by a.app order by a.app`)
        return rows.map((r) => {
          const perms = r.perms ?? []
          const descriptions: Record<string, string> = {}
          const seen = new Set<string>()
          const prefix = `${r.app}:`
          for (const perm of perms) {
            const fullRes = perm.slice(0, perm.lastIndexOf(":"))
            const res = fullRes.startsWith(prefix) ? fullRes.slice(prefix.length) : fullRes
            if (seen.has(res)) continue
            seen.add(res)
            const fromManifest = r.manifest_perms?.[res]?.description
            const fromCustom = r.custom_perms?.[res]?.description
            const desc = typeof fromManifest === "string" && fromManifest.length ? fromManifest
              : typeof fromCustom === "string" && fromCustom.length ? fromCustom
              : undefined
            if (desc !== undefined) descriptions[res] = desc
          }
          return {
            app: r.app,
            ...(r.display_name ? { displayName: r.display_name } : {}),
            audience: r.audience,
            permissions: perms,
            descriptions,
            updatedAt: r.updated_at.toISOString(),
            ...(canEdit && r.client_id && { launchUrl: r.launch_url }),
          }
        })
      }))
    }),
    ceiling: ({ params }) =>
      Effect.gen(function*() {
        const me = yield* CurrentUser
        const c = yield* db(() => readSnapshot(async (c) => {
          // The organization's members, and platform staff who read organizations. Manage implies read: saving replaces the whole ceiling.
          const readable = (await c.query(`select 1 from member where "organizationId"=$1 and "userId"=$2`, [params.orgId, me.id])).rowCount
            || (await platformPermissions(me.id, c)).some((p) => p === "auth:org:read" || p === "auth:org.ceiling:manage")
          return readable ? await roleCeiling(params.orgId, c) : null
        }))
        // The same answer for an organization that does not exist.
        if (!c) return yield* new Forbidden({ message: "Organization members or platform organization readers only" })
        return { everything: c.everything, permissions: flat(c.rows), blocked: c.blocked }
      }),
    setCeiling: ({ params, payload }) =>
      Effect.gen(function*() {
        const me = yield* requireCapability("auth:org.ceiling:manage")
        const outcome = yield* db(() => asActor({ actor: `user:${me.id}`, op: "orgs.ceiling.set", userId: me.id },
          () => setCeiling(params.orgId, payload.permissions as Record<string, string[]>, `user:${me.id}`, { userId: me.id, email: me.email }, payload.was)))
        if (outcome?.conflict) return yield* new Conflict({ message: "Somebody else changed the apps and features of this organization. Nothing was saved.", code: outcome.conflict })
        if (outcome?.refused) return yield* new Forbidden({ message: outcome.refused })
        const c = yield* db(() => ceiling(params.orgId))
        return { everything: c.everything, permissions: flat(c.rows) }
      }),
    audit: ({ query }) =>
      Effect.gen(function*() {
        const me = yield* requireCapability("auth:audit:read")
        const filters = yield* filterInput(query)
        const result = yield* db(() => readSnapshot(async (c) => {
          const view: AuditView = await platformCapability(me.id, "auth:audit.pii:read", c) ? "full" : "none"
          const selected = await selectAuditPage(c, filters, undefined, view)
          if (selected.kind === "invalid") return selected
          if (selected.kind !== "page") throw new Error("unexpected audit selection")
          return { kind: "ok" as const, items: presentAudits(selected.items, view), next: selected.next }
        }))
        if (result.kind === "invalid") return yield* new InvalidRequest({ message: result.error.message, code: result.error.code })
        return result
      }),
    orgAudit: ({ params, query }) =>
      Effect.gen(function*() {
        const me = yield* CurrentUser
        const filters = yield* filterInput(query)
        const page = yield* db(() => readSnapshot(async (c) => {
          const local = await orgMay(me.id, params.orgId, "audit:read", c)
          if (!local && !await platformCapability(me.id, "auth:audit:read", c)) return null
          // Only an independent platform grant can disclose the stored values.
          const view: AuditView = await platformCapability(me.id, "auth:audit.pii:read", c) ? "full" : local ? "organization" : "none"
          const selected = await selectAuditPage(c, filters, params.orgId, view)
          if (selected.kind === "invalid") return selected
          if (selected.kind !== "page") throw new Error("unexpected audit selection")
          return { kind: "ok" as const, items: presentAudits(selected.items, view), next: selected.next }
        }))
        if (!page) return yield* new Forbidden({ message: "Organization or platform audit permission required" })
        if (page.kind === "invalid") return yield* new InvalidRequest({ message: page.error.message, code: page.error.code })
        return page
      }),
    // CONSOLE §2 page 1: platform facts from one read-only snapshot; a tile whose query fails says "unknown" (C15),
    // never green, and never takes the whole response down — each query runs under its own savepoint.
    overview: () =>
      Effect.gen(function*() {
        yield* requireCapability("auth:platform:read")
        return yield* db(() => readSnapshot(async (c) => {
          const checkedAt = new Date().toISOString()
          let n = 0
          const tile = async <A>(name: string, f: () => Promise<A>): Promise<{ value: A | null; source: string; checkedAt: string; error?: string }> => {
            const sp = `overview_tile_${++n}`
            try {
              await c.query(`savepoint ${sp}`)
              const value = await f()
              await c.query(`release savepoint ${sp}`)
              return { value, source: "database", checkedAt }
            } catch (e) {
              await c.query(`rollback to savepoint ${sp}`).catch(() => {})
              await c.query(`release savepoint ${sp}`).catch(() => {})
              console.error(`Platform overview tile ${name} failed`, e instanceof Error ? e.message : e)
              return { value: null, source: "database", checkedAt, error: "Source unavailable" }
            }
          }
          const count = async (sql: string) => (await c.query<{ n: number }>(sql)).rows[0]!.n
          return {
            users: await tile("users", async () => (await c.query<{ active: number; suspended: number }>(`select
                (count(*) filter (where not coalesce(banned, false) or "banExpires" <= now()))::int active,
                (count(*) filter (where coalesce(banned, false) and ("banExpires" is null or "banExpires" > now())))::int suspended
              from "user"`)).rows[0]!),
            organizations: await tile("organizations", () => count(`select count(*)::int n from organization`)),
            apps: await tile("apps", () => count(`select count(*)::int n from acl_app`)),
            sessions: await tile("sessions", () => count(`select count(*)::int n from session where "expiresAt" > now()`)),
            keys: await tile("keys", async () => {
              // Newest published key across both alg tables; age is its own age, not_before may still be in the future (24 h rotation lead).
              const k = (await c.query<{ alg: string | null; created_at: Date; not_before: Date }>(
                `select public_jwk->>'alg' alg, created_at, not_before from (
                   select public_jwk, created_at, not_before from signing_key
                   union all select public_jwk, created_at, not_before from signing_key_rsa) k
                 order by not_before desc limit 1`)).rows[0]
              return k ? { alg: k.alg, ageDays: Math.floor((Date.now() - k.created_at.getTime()) / 86_400_000), notBefore: k.not_before.toISOString() }
                : { alg: null, ageDays: null, notBefore: null }
            }),
          }
        }))
      }),
  }).handleRaw("appOverview", () => Effect.gen(function*() {
    const { id } = yield* CurrentUser
    // The person's own list: the one answer that says when each app was last used (my-apps.ts appOverview).
    const items = yield* db(() => readSnapshot((c) => appOverview(id, c, true)))
    return HttpServerResponse.jsonUnsafe(items, { headers: { "cache-control": "no-store" } })
  })).handleRaw("myApps", () => Effect.gen(function*() {
    const { id } = yield* CurrentUser
    const apps = yield* db(() => readSnapshot(async (c) => {
      const { rows } = await c.query<{ id: string; title: string; href: string; audience: string }>(
        `select a.app id, a.manifest->>'display_name' title, a.launch_url href, a.audience
         from acl_app a join "oauthClient" cl on cl."clientId"=a.client_id and not coalesce(cl.disabled,false)
         join "oauthClientResource" l on l."clientId"=a.client_id and l."resourceId"=a.audience
         join "oauthResource" r on r.identifier=l."resourceId" and not coalesce(r.disabled,false)
         where a.launch_url is not null and a.manifest is not null
           and exists (select 1 from "user" where id=$1 and (not coalesce(banned,false) or "banExpires"<=now()))
         order by title, a.app`, [id])
      if (!rows.length) return []
      // Same effective grants as the OAuth app-access guard, evaluated once for the whole launcher.
      const grants = await orgAccess(id, rows.map((a) => a.audience), c)
      const allowed = new Set(grants.flatMap((org) => org.permissions.map((permission) => permission.split(":", 1)[0])))
      return rows.filter((app) => allowed.has(app.id)).map(({ id, title, href }) => ({ id, title, href }))
    }))
    return HttpServerResponse.jsonUnsafe(apps, { headers: { "cache-control": "no-store" } })
  })))

const manifestResponse = (result: { body: unknown; etag: string }) => HttpServerResponse.jsonUnsafe(result.body, { headers: { etag: result.etag, "cache-control": "no-store" } })
const manifestError = (e: unknown) => {
  if (e instanceof ManifestError) return problem(e.status, e.code, e.message, e.extra)
  throw e // database failures are not mislabeled as bad client input
}
const RegistryLive = HttpApiBuilder.group(Api, "registry", (h) =>
  h.handleRaw("register", ({ params }) => Effect.gen(function*() {
    const { clientId } = yield* CurrentClient
    const req = yield* HttpServerRequest.HttpServerRequest
    const body = yield* Effect.orElseSucceed(req.json, () => null)
    return yield* db(() => asActor({ actor: `client:${clientId}`, op: "apps.register" },
      () => registerApp(params.app, clientId, body, req.headers).then(manifestResponse).catch(manifestError)))
  })).handle("manifest", ({ params }) => Effect.gen(function*() {
    const { clientId } = yield* CurrentClient
    return yield* db(() => getManifest(params.app, clientId).then(manifestResponse).catch(manifestError))
  })))

// ---- routes outside the typed API -----------------------------------------------------------

// OIDC-PARITY §2.3 / C8: the provider's own document, always built on the canonical issuer URL (never the caller's Host or
// forwarding headers), with one policy applied. No stale-if-error: a cached copy must not outlive a policy change.
const openIdConfig = oauthProviderOpenIdConfigMetadata(auth), authServerConfig = oauthProviderAuthServerMetadata(auth)
const UNADVERTISED = ["dpop_signing_alg_values_supported", "registration_endpoint", "device_authorization_endpoint"]
/** The four public metadata URLs. The bridge also checks this map against the URL-normalized pathname (B1): dot-segment
 *  spellings and HEAD can reach the /api/auth/* catch-all, and the provider's onRequest would answer them unpoliced. */
const METADATA = new Map<`/${string}`, typeof openIdConfig>([
  ["/api/auth/.well-known/openid-configuration", openIdConfig], ["/.well-known/openid-configuration", openIdConfig],
  ["/api/auth/.well-known/oauth-authorization-server", authServerConfig], ["/.well-known/oauth-authorization-server/api/auth", authServerConfig],
])
const metadataResponse = async (handler: (request: Request) => Promise<Response>, method: string) => {
  if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } })
  const doc = await (await handler(new Request(issuer))).json() as Record<string, unknown>
  for (const key of UNADVERTISED) delete doc[key]
  const without = (key: string, drop: (v: string) => boolean) => {
    if (Array.isArray(doc[key])) doc[key] = (doc[key] as string[]).filter((v) => !drop(v))
  }
  without("prompt_values_supported", (p) => p === "select_account") // no account chooser until multi-session
  without("grant_types_supported", (g) => g.endsWith(":device_code"))
  // OIDC-PARITY P2: public native agent clients authenticate at token with `none`; no other endpoint inherits that method.
  doc.token_endpoint_auth_methods_supported = [...new Set([...(Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported as string[] : []), "none"])]
  return new Response(method === "HEAD" ? null : JSON.stringify(doc),
    { headers: { "content-type": "application/json", "cache-control": "public, max-age=300" } })
}
const metadata = (handler: (request: Request) => Promise<Response>) => (req: HttpServerRequest.HttpServerRequest) =>
  db(() => metadataResponse(handler, req.method)).pipe(Effect.map(HttpServerResponse.fromWeb))

// Better Auth owns /api/auth/* (OIDC, sign-in, orgs, roles). Bridge Effect request -> Web Request -> Response.
// Every request runs with its own audit context (CONSOLE §4.2): the session user, or anonymous for sign-in/sign-up.
// The service alias `{service}/auth/*` is the same handler, rewritten to /api/auth/* (§6.1a; the ingress does this in prod).
const betterAuth = (req: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function*() {
    let web = yield* HttpServerRequest.toWeb(req)
    const url = new URL(web.url)
    if (url.pathname.startsWith("/auth/")) {
      // §5/§6.1a: the alias exists only on allow-listed service hosts, and only for public-alias paths (CONSOLE §5, m7).
      if (!aliasHosts.has((req.headers["host"] ?? "").toLowerCase())) return HttpServerResponse.empty({ status: 404 })
      if (!isPublicAlias(url.pathname.slice("/auth".length), web.method)) return HttpServerResponse.empty({ status: 404 })
      url.pathname = `/api${url.pathname}`
      web = new Request(url, web)
    }
    // B1: the URL-normalized path is authoritative; never hand a metadata path to the provider's unpoliced onRequest.
    const meta = METADATA.get(url.pathname.replace(/\/+$/, "") as `/${string}`)
    if (meta) return HttpServerResponse.fromWeb(yield* db(() => metadataResponse(meta, web.method)))
    // OIDC-PARITY §2.2: repeated bound keys and response_mode are refused on the wire, before Better Auth parses anything.
    if (url.pathname === "/api/auth/oauth2/authorize") {
      const refused = yield* db(() => authorizeWireCheck(web))
      if (refused) return HttpServerResponse.fromWeb(refused)
    }
    const res = yield* db(async () => {
      // SSO §3 row 2: a SAML ACS POST answering a link-purpose outstanding request belongs to our signed-in link
      // flow (not the plugin's sign-in pipeline); sign-in responses fall through to Better Auth unchanged.
      if (web.method === "POST" && url.pathname.startsWith("/api/auth/sso/saml2/sp/acs/")) {
        const handled = await trySamlLinkAcs(web, (await auth.$context).secret, async () => {
          const { active } = await auth.api.noovLiveSession({ headers: web.headers })
          return active ? { userId: active.user.id, sessionId: active.session.id } : null
        })
        if (handled) return handled
      }
      const enrollment = web.method === "POST" && ENROLMENT_ROUTES.has(url.pathname.replace(/^\/api\/auth/, ""))
      let enrollmentSession: Awaited<ReturnType<typeof auth.api.noovLiveSession>>["active"] | undefined
      let uid: string | undefined, confirmPasskey: Actor["confirmPasskey"], removePasskey: Actor["removePasskey"]
      if (enrollment) {
        // Origin before the single read-only session decision. An expired cookie is not a pre-session MFA challenge.
        const context = await auth.$context
        if (web.headers.has("cookie") && !context.isTrustedOrigin(web.headers.get("origin") || web.headers.get("referer") || ""))
          return Response.json({ message: "Invalid origin", code: "INVALID_ORIGIN" }, { status: 403, headers: { "cache-control": "no-store" } })
        const { active, carried } = await auth.api.noovLiveSession({ headers: web.headers })
        if (!active && (carried || !url.pathname.endsWith("/two-factor/verify-totp")))
          return Response.json({ message: "Unauthorized", code: "UNAUTHORIZED" }, { status: 401, headers: { "cache-control": "no-store" } })
        enrollmentSession = active
        uid = active?.user.id
      } else {
        const live = await auth.api.getSession({ headers: web.headers, query: { disableRefresh: true } })
        uid = live?.user.id
        if (live) {
          confirmPasskey = (proof) => confirmPasskeyEnrolment(live.user.id, live.session.id, proof)
          removePasskey = (proof) => confirmPasskeyRemoval(live.user.id, live.session.id, proof)
        }
      }
      if (uid && !enrollment && url.pathname !== "/api/auth/sign-out" && !await activeUser(uid)) {
        const headers = { "cache-control": "no-store" }
        return url.pathname === "/api/auth/get-session"
          ? Response.json(null, { headers })
          : Response.json({ error: "forbidden" }, { status: 403, headers })
      }
      // OIDC-PARITY §6 event map: an accepted consent's oauthConsent row carries the event name, not the raw route.
      const op = web.method === "POST" && url.pathname === "/api/auth/oauth2/consent" ? "oauth.consent" : `${web.method} ${url.pathname}`
      const actor: Actor = { actor: uid ? `user:${uid}` : "", op, userId: uid, enrollmentSession, confirmPasskey, removePasskey }
      try {
        return await asActor(actor, async () => {
          const response = CONNECTION_SIGN_IN.test(url.pathname) ? await connectionSignIn(url, () => auth.handler(web)) : await auth.handler(web)
          // The organization plugin answers some last-owner writes before SQL, and reports the deferred invariant after SQL.
          // Both are the same domain conflict outwardly; keep the provider's raw database detail out of the response either way.
          if (web.method === "POST" && /^\/api\/auth\/organization\/(remove-member|update-member-role|leave)$/.test(url.pathname) && [400, 500].includes(response.status)) {
            const text = response.status === 400 ? await response.clone().text().catch(() => "") : ""
            if (actor.databaseConflict === "last_owner" || /only owner|without an owner|last_owner|NO002/i.test(text))
              return Response.json({ message: "last_owner", code: "last_owner" }, { status: 409, headers: { "cache-control": "no-store" } })
          }
          // An error of ours, such as a failed read, says nothing about the token: the client keeps it and tries again. Soon: a renewal
          // that failed halfway has spent its token, and after refreshTokenReuseInterval (auth.ts) showing it again counts as misuse.
          if (/^\/api\/auth\/oauth2\/(token|revoke|introspect|userinfo)$/.test(url.pathname) && response.status === 500)
            return Response.json({ error: "temporarily_unavailable", error_description: "try again" }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "2" } })
          return response
        })
      } catch (e) {
        if ((e as { code?: string })?.code === "NO001") return Response.json({ message: "owner_invariant", code: "owner_invariant" }, { status: 409, headers: { "cache-control": "no-store" } })
        if ((e as { code?: string })?.code === "NO002") return Response.json({ message: "last_owner", code: "last_owner" }, { status: 409, headers: { "cache-control": "no-store" } })
        throw e
      }
    })
    return HttpServerResponse.fromWeb(res)
  }).pipe(Effect.orDie)

const aliasHosts = new Set((env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean))
if ([...aliasHosts].some((h) => h.includes("*"))) throw new Error("ALLOWED_HOSTS: wildcards are not allowed (exact hosts only)")
/** CONSOLE §5 public-alias class: sign-in UI flows + OAuth front-channel. Token/userinfo/discovery/JWKS/admin stay canonical (m7). */
const PUBLIC_ALIAS = [/^\/sign-in\//, /^\/sign-out$/, /^\/get-session$/, /^\/forget-password$/, /^\/reset-password(\/|$)/, /^\/verify-email$/,
  /^\/oauth2\/(authorize|consent|continue)$/, /^\/oauth2\/public-client(-prelogin)?$/, /^\/oauth2\/callback\//, /^\/callback\//]
const isPublicAlias = (p: string, method: string) => PUBLIC_ALIAS.some((r) => r.test(p)) ||
  (method === "POST" && (p === "/two-factor/verify-totp" || p === "/two-factor/verify-backup-code" || p === "/email-otp/send-verification-otp"))
const json = (status: number, body: unknown) => HttpServerResponse.jsonUnsafe(body, { status })

// §7.5.3: client-authenticated; only a client holding a grant bound to that sid may end it.
const endSession = (req: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function*() {
    const sid = decodeURIComponent(new URL(req.url, origin).pathname.split("/")[3] ?? "")
    return yield* db(async () => {
      const clientId = await verifyClientBasic(req.headers["authorization"])
      if (!clientId) return json(401, { error: "invalid_client" })
      const grant = await pool.query(`select 1 from "oauthRefreshToken" where "clientId" = $1 and "sessionId" = $2 limit 1`, [clientId, sid])
      if (!grant.rowCount) return json(403, { error: "forbidden" })
      const s = await pool.query<{ token: string }>(`select token from session where id = $1`, [sid])
      // M3: delete inside a Better Auth endpoint context, so the provider's session.delete hooks run: access/refresh
      // token revocation + back-channel logout to every client holding this sid (§7.5).
      if (s.rows[0]) await asActor({ actor: `client:${clientId}`, op: "sessions.end" }, () =>
        auth.api.noovEndSession({ body: { token: s.rows[0]!.token } }))
      return HttpServerResponse.empty({ status: 204 })
    })
  })

// ---- §4.4 / §4.5 / §7.4 consumer endpoints (bearer tokens) -----------------------------------------------------------
const rev = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("base64url").slice(0, 22)
const now = () => Math.floor(Date.now() / 1000)
const bearer = (req: HttpServerRequest.HttpServerRequest) => /^Bearer\s+(\S+)$/i.exec(req.headers["authorization"] ?? "")?.[1]
const url = (req: HttpServerRequest.HttpServerRequest) => new URL(req.url, origin)
const ID = /^[A-Za-z0-9_-]{1,64}$/
const PERMISSION = /^[a-z][a-z0-9_-]{1,31}:[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*:[a-z][a-z0-9_-]{0,31}$/

/** GET /v1/me/orgs: the token's §4.3 org entries, paged. The revision is a digest of the whole snapshot, so a cursor
 *  (revision + offset) from a changed snapshot is refused with 409 snapshot_expired and the client restarts the walk. */
const meOrgs = (req: HttpServerRequest.HttpServerRequest) => db(async () => {
  const t = await verifyUserToken(bearer(req) ?? "")
  if (!t) return problem(401, "unauthorized", "missing or invalid user access token")
  const items = await orgAccess(t.payload.sub, [t.audience])
  const revision = rev([t.payload.sub, t.audience, items])
  const q = url(req).searchParams
  const limit = Math.min(200, Math.max(1, Number(q.get("limit") ?? 200) || 200))
  let offset = 0
  const cursor = q.get("cursor")
  if (cursor) {
    const [r, o] = cursor.split(".")
    if (!/^\d+$/.test(o ?? "") || !r) return problem(400, "invalid_request", "bad cursor")
    if (r !== revision) return problem(409, "snapshot_expired", "the org list changed; restart the walk")
    offset = Number(o)
  }
  const next = offset + limit < items.length ? `${revision}.${offset + limit}` : null
  return json(200, { items: items.slice(offset, offset + limit), next_cursor: next, revision, expires_at: Math.min(Number(t.payload.exp), now() + 300) })
})

/** §4.4/Q1: current membership on the current path gives visibility, independently of effective access.
 *  Path, membership, eligibility and ceiling share one read-only repeatable-read snapshot. */
const orgFacts = (req: HttpServerRequest.HttpServerRequest) => db(async () => {
  const t = await verifyUserToken(bearer(req) ?? "")
  if (!t) return problem(401, "unauthorized", "missing or invalid user access token")
  return readSnapshot(async (tx) => {
    const id = decodeURIComponent(url(req).pathname.split("/")[3] ?? "")
    const c = ID.test(id) ? (await chains([id], tx)).get(id) : undefined
    const mine = c ? (await tx.query(`select 1 from member where "userId" = $1 and "organizationId" = any($2) limit 1`, [t.payload.sub, c.path])).rowCount : 0
    if (!c || c.deleted || !mine) return problem(404, "not_found", "unknown org")
    const app = (await tx.query<{ app: string }>(`select app from acl_app where audience = $1`, [t.audience])).rows[0]?.app
    const ceiling = app && c.eligible ? await pathCeiling(c.path, app, tx) : []
    const facts = { id, audience: t.audience, path: c.path, status: c.status, eligible: c.eligible, ceiling }
    return json(200, { ...facts, revision: rev(facts), expires_at: Math.min(Number(t.payload.exp), now() + 300) })
  })
})

/** POST /v1/decisions (§7.4): the app's machine token (aud exactly {origin}/v1/decisions, scope decisions) + the user's
 *  current token issued to that same client. Anything not provably allowed is {allow: false}. */
const decisions = (req: HttpServerRequest.HttpServerRequest) => Effect.gen(function*() {
  const body = (yield* Effect.orElseSucceed(req.json, () => null)) as { token?: unknown; org?: unknown; permission?: unknown } | null
  return yield* db(async () => {
    const clientId = await verifyMachineToken(bearer(req) ?? "", `${origin}/v1/decisions`, "decisions")
    if (!clientId) return problem(401, "unauthorized", "missing or invalid machine token")
    if (!body || typeof body.token !== "string" || !body.token || typeof body.org !== "string" || !ID.test(body.org)
      || typeof body.permission !== "string" || body.permission.length > 128 || !PERMISSION.test(body.permission)) return problem(400, "invalid_request", "body must be {token, org, permission}")
    const { org, permission } = body
    const deny = (why: string) => json(200, { allow: false, revision: rev([why, now()]) })
    const t = await verifyUserToken(body.token)
    if (!t || t.payload.azp !== clientId || Number(t.payload.exp)<=now()) return deny("token")
    if (!t.payload.sid) return deny("sid")
    return readSnapshot(async (tx) => {
      const currentClient = await tx.query(`select 1 from "oauthClient" cl join "oauthClientResource" l on l."clientId"=cl."clientId" and l."resourceId"=$2 join "oauthResource" r on r.identifier=l."resourceId" and not coalesce(r.disabled,false) where cl."clientId"=$1 and not coalesce(cl.disabled,false)`,[clientId,t.audience])
      if (!currentClient.rowCount) return deny("client")
      const s = await tx.query(`select 1 from session where id = $1 and "userId" = $2 and "expiresAt" > now()`, [t.payload.sid, t.payload.sub])
      if (!s.rowCount) return deny("session")
      if (!await activeUser(t.payload.sub, tx)) return deny("user")
      // §11.2 guard (membership with >= 1 effective permission for this app) is implied by any allow below.
      const allow = await evaluate(t.payload.sub, t.audience, org, permission, tx)
      return json(200, { allow, revision: rev([t.payload.sub, t.audience, body.org, body.permission, allow, now()]) })
    })
  })
})

const setupUnavailable = () => problem(404, "not_found", "First-time setup is not available.")
const setupPort = Number(env.SETUP_PORT ?? 3997)
if (!Number.isInteger(setupPort) || setupPort < 0 || setupPort > 65535) throw new Error("Invalid SETUP_PORT")
const setupUrl = new URL(`http://127.0.0.1:${setupPort}`)
const setupHost = new URL(origin).host
const setupInfo = (isPublic = false) => db(async () => {
  try {
    const platform = await (isPublic ? publicSetupStatus() : setupStatus())
    const mode = !isPublic ? {} : bootstrapEmail ? { emailInvite: true } : { installer: setupUrl.origin }
    return platform ? HttpServerResponse.jsonUnsafe({ platform: platform.name, ...mode }, { headers: { "cache-control": "no-store" } }) : setupUnavailable()
  } catch {
    console.error("First-time setup status check failed")
    return problem(503, "unavailable", "Could not check first-time setup. Try again.")
  }
})
const setupRequest = (req: HttpServerRequest.HttpServerRequest, mode: "private" | "check" | "invite") => Effect.gen(function*() {
  const expected = mode === "private" ? setupUrl : new URL(origin)
  if (req.headers.host !== expected.host || (mode === "private" ? !!bootstrapEmail : !bootstrapEmail)) return setupUnavailable()
  if (req.method === "GET") return yield* setupInfo()
  if (req.headers.origin !== expected.origin) return problem(403, "invalid_origin")
  const body = req.headers["content-type"]?.split(";", 1)[0] === "application/json" && (yield* Effect.orElseSucceed(req.text, () => "")).length <= 4096
    ? yield* Effect.orElseSucceed(req.json, () => null)
    : null
  return yield* db(async () => {
    try {
      if (mode === "check") {
        const invite = await checkOwnerInvite(body)
        return invite ? HttpServerResponse.jsonUnsafe(invite, { headers: { "cache-control": "no-store" } }) : setupUnavailable()
      }
      await createFirstOwner(body, mode === "invite")
      return HttpServerResponse.empty({ status: 201, headers: { "cache-control": "no-store" } })
    } catch (error) {
      // Do not expose database errors or request bodies (the form carries credentials).
      if (error instanceof SetupError) return problem(error.status, undefined, error.message)
      console.error("First-time setup database operation failed")
      return problem(503, "unavailable", "Could not complete setup. Try again.")
    }
  })
})

/** OIDC-PARITY §2.5 / C7: the consent page's facts, for the signed-in user, on the canonical host only (P1; the alias-host
 *  page waits for the §6.1a template). Every value comes from the verified offer or from our own rows; no remote logos or
 *  URLs. The session lookup does not renew (disableRefresh), as on the /api/auth bridge. `openid` is the "who" row itself. */
const SCOPE_WORDS: Record<string, { title: string; detail: string } | null> = {
  openid: null,
  profile: { title: "See your name and profile", detail: "profile" },
  email: { title: "See your email address", detail: "email" },
  offline_access: { title: "Stay signed in while this browser session lasts", detail: "Sign out here to stop it" },
}
/** Supported UserInfo claims -> the scope row that already words them (sub/sid/auth_time are the "who" row itself). */
const CLAIM_ROWS: Record<string, string> = { email: "email", email_verified: "email", name: "profile", picture: "profile" }
const consentContext = (req: HttpServerRequest.HttpServerRequest) => db(async () => {
  if (req.headers.host !== setupHost) return problem(404, "not_found", "Consent is served on the Auth host only.")
  const s = await auth.api.getSession({ headers: new Headers(req.headers as Record<string, string>), query: { disableRefresh: true } })
  if (!s || !await activeUser(s.user.id)) return problem(401, "unauthorized", "Sign in first")
  const signed = url(req).search.slice(1)
  const expired = () => problem(400, "invalid_request", "This request expired or is not valid.")
  if (!await verifyOAuthQueryParams(signed, (await auth.$context).secret)) return expired()
  const offer = new URLSearchParams(signed)
  const client = (await pool.query<{ name: string | null }>(`select name from "oauthClient" where "clientId"=$1 and not coalesce(disabled,false)`,
    [offer.get("client_id")])).rows[0]
  if (!client) return expired()
  // r1 M1: the same read-only eligibility the authorize re-entry applies (current redirect, linked resource, app access).
  // r3 M1: a disabled resource gets no facts here; authorize leaves it to the provider (invalid_target to the callback).
  const eligible = await assertOffer({ client_id: offer.get("client_id"), redirect_uri: offer.get("redirect_uri"), resource: offer.getAll("resource") })
    .then(async ({ requested }) => {
      const live = await pool.query(`select 1 from "oauthResource" where identifier = any($1) and not coalesce(disabled, false)`, [requested])
      return live.rowCount === requested.length && await hasAppAccess(s.user.id, requested, offer.get("client_id")) ? requested : null
    }, nullIfRefused)
  if (!eligible) return expired()
  const redirect = offer.get("redirect_uri")!
  const app = (await pool.query<{ name: string }>(
    `select coalesce(manifest->>'display_name', app) name from acl_app where audience = any($1) order by app limit 1`, [eligible])).rows[0]?.name
    ?? (URL.canParse(eligible[0]!) ? new URL(eligible[0]!).host : eligible[0])
  // The MCP endpoint: the page offers what the person may grant to this kind of client, and asks for one confirmation after Allow.
  if (eligible[0] === MCP_RESOURCE) return HttpServerResponse.jsonUnsafe({ client: client.name || offer.get("client_id"), redirectHost: new URL(redirect).host,
    user: { name: s.user.name, email: s.user.email }, binding: s.user.id, permissions: [],
    ...await readSnapshot(async (c) => {
      const kind = await mcpKind(offer.get("client_id"), c), held = await mcpHeld(s.user.id, kind, c), { lacking, asked } = await besideGrants(s.user.id, kind, held, offer.get("noov_asked"), c)
      return { kind, grants: await grantsFor(kind, held, c), lacking, asked, until: new Date(new Date(s.session.createdAt).getTime() + MAX_AUTH_AGE_MS), unasked: kind === "app" ? await appsUnasked(c, s.user.id) : [] }
    }) }, { headers: { "cache-control": "no-store" } })
  // r1 M4: signed claims.userinfo names (bounded by claims_supported, as the provider does) disclose the same rows.
  let claimed: string[] = []
  try {
    const u = (JSON.parse(offer.get("claims") ?? "null") as { userinfo?: unknown } | null)?.userinfo
    if (u && typeof u === "object") claimed = Object.keys(u).filter((c) => supportedClaims.includes(c))
  } catch { /* the provider ignores an unparsable claims value too */ }
  const scopes = [...new Set([...(offer.get("scope") ?? "").split(" ").filter(Boolean),
    ...claimed.flatMap((c) => CLAIM_ROWS[c] ? [CLAIM_ROWS[c]] : [])])]
  const line = (s: string) => !Object.hasOwn(SCOPE_WORDS, s) ? [{ scope: s, title: s, detail: "scope" }]
    : SCOPE_WORDS[s] ? [{ scope: s, ...SCOPE_WORDS[s] }] : []
  const permissions = [...scopes.filter((s) => s !== "offline_access").flatMap(line),
    ...(app ? [{ scope: "resource", title: `Act as you in ${app}`, detail: "Only what your organisation roles already allow there" }] : []),
    ...scopes.filter((s) => s === "offline_access").flatMap(line)]
  // r1 M3: `binding` is sent back as x-noov-consent-user on the decision, so a session switched in between is refused.
  return HttpServerResponse.jsonUnsafe({ client: client.name || offer.get("client_id"), redirectHost: new URL(redirect).host,
    user: { name: s.user.name, email: s.user.email }, binding: s.user.id, permissions }, { headers: { "cache-control": "no-store" } })
})

/** OIDC-PARITY §2.2 sign-in page "Back to the app" (review r1 N1): only a verified, unexpired signed offer whose client and
 *  registered redirect still hold gets a redirect, with login_required, state and iss; anything else is a 400 at Auth.
 *  The user cancelled (no server refusal), so no audit row, and an anonymous caller cannot write one. */
const signInCancel = (req: HttpServerRequest.HttpServerRequest) => db(async () => {
  const signed = url(req).search.slice(1)
  const offer = new URLSearchParams(signed)
  const redirect = await verifyOAuthQueryParams(signed, (await auth.$context).secret)
    ? await offerRedirect({ client_id: offer.get("client_id"), redirect_uri: offer.get("redirect_uri") }).catch(nullIfRefused) : null
  if (!redirect) return problem(400, "invalid_request", "This request expired or is not valid.")
  const to = new URL(redirect)
  to.searchParams.set("error", "login_required")
  to.searchParams.set("error_description", "sign-in cancelled")
  if (offer.get("state") !== null) to.searchParams.set("state", offer.get("state")!)
  to.searchParams.set("iss", issuer)
  return HttpServerResponse.redirect(to.toString(), { status: 303, headers: { "cache-control": "no-store" } })
})

const webProblem = (status: number, code: string, detail = code, headers: Record<string, string> = {}) =>
  Response.json({ type: "about:blank", title: detail, status, code, detail }, { status, headers: { "content-type": "application/problem+json", "cache-control": "no-store", ...(status === 401 && { "www-authenticate": `Bearer realm="noovoleum-auth", error="invalid_token"` }), ...headers } })
const smallJson = async (r: Request) => {
  const reader = r.body?.getReader()
  if (!reader) return {}
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 16_384) throw new ManifestError(400, "invalid_request") // a passkey's answer is a few KB
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown
    if (!value || typeof value !== "object" || Array.isArray(value)) throw 0
    return value as Record<string, unknown>
  } catch { throw new ManifestError(400, "invalid_request") }
}

/** Audit CSV export. CONSOLE §3 requires step-up; the existing proof is carried in a JSON action body, so this is POST,
 *  not GET. The capability, live session and target scope are rechecked in the transaction that writes audit.exported. */
const auditExport = async (web: Request, orgId?: string) => {
  try {
    if (web.method === "GET") return webProblem(405, "method_not_allowed", "POST required", { allow: "POST" })
    if (web.method !== "POST") return webProblem(404, "not_found")
    if (web.headers.get("origin") !== origin) throw new ManifestError(403, "invalid_origin")
    const { active } = await auth.api.noovLiveSession({ headers: web.headers })
    if (!active || !await activeUser(active.user.id)) throw new ManifestError(401, "unauthorized")
    const body = await smallJson(web)
    if (Object.keys(body).some((k) => !["method", "code"].includes(k))) throw new ManifestError(400, "invalid_request")
    const filters = auditFilters(new URL(web.url).searchParams)
    const piiPreview = await readSnapshot((c) => platformCapability(active.user.id, "auth:audit.pii:read", c))
    const actorError = auditActorError(filters, piiPreview ? "full" : "none")
    if (actorError) throw actorError
    return await asActor({ actor: `user:${active.user.id}`, userId: active.user.id, op: `audit.export${orgId ? ".org" : ""}` }, async () => {
      const cookies: string[] = []
      const verify = await stepUp(active.user.id, active.session.id, "auth:audit:export", { request: web, body, cookies })
      const c = await pool.connect()
      try {
        await c.query("begin")
        await c.query(`select revision from acl_revision where one for update`)
        if (orgId && !await tenantAdmin(active.user.id, orgId, c) && !await platformCapability(active.user.id, "auth:audit:read", c))
          throw new ManifestError(403, "forbidden", "Organization owner, admin or platform audit reader only")
        await verify(c)
        const view: AuditView = await platformCapability(active.user.id, "auth:audit.pii:read", c) ? "full" : "none"
        const selected = await selectAuditExport(c, filters, orgId, view)
        if (selected.kind === "invalid") throw selected.error
        if (selected.kind !== "rows") throw new Error("unexpected audit selection")
        const rows = selected.rows
        await writeAudit(c, `user:${active.user.id}`, "audit.exported", auditReceipt(filters, orgId, rows.length))
        const csv = auditCsv(rows, view)
        await c.query("commit")
        return new Response(csv, { headers: {
          ...(cookies[0] && { "set-cookie": cookies[0] }),
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${orgId ? "organization-" : "system-"}audit.csv"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        } })
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    })
  } catch (e) {
    if (e instanceof ManifestError) return webProblem(e.status, e.code, e.message)
    console.error("audit export failed", e instanceof Error ? e.name : "unknown")
    return webProblem(503, "unavailable")
  }
}

const Extra = HttpRouter.use(Effect.fn(function*(router) {
  yield* router.add("GET", "/api/auth/jwks", db(jwks).pipe(Effect.map((k) => json(200, k))))
  // OIDC-PARITY §2.3: the bridge owns every public metadata URL (before the /api/auth/* catch-all, which re-checks it).
  for (const [path, handler] of METADATA) yield* router.add("GET", path, metadata(handler))
  yield* router.add("*", "/api/auth/*", betterAuth)
  yield* router.add("*", "/auth/*", betterAuth)
  yield* router.add("GET", "/v1/developer/*", (req) => db(async () => HttpServerResponse.fromWeb(
    await developer(new URL(req.url, origin).pathname, new Headers(req.headers as Record<string, string>)))))
  yield* router.add("GET", "/v1/me/orgs", meOrgs)
  yield* router.add("GET", "/v1/orgs/:id", orgFacts)
  yield* router.add("GET", "/v1/apps/:app/directory", (req) => Effect.gen(function*() {
    const { app } = yield* HttpRouter.params
    return yield* db(() => appDirectory(app!, bearer(req) ?? "").then(
      (body) => HttpServerResponse.jsonUnsafe(body, { headers: { "cache-control": "no-store" } }), manifestError))
  }))
  yield* router.add("POST", "/v1/decisions", decisions)
  yield* router.add("GET", "/v1/consent-context", consentContext)
  yield* router.add("GET", "/v1/sign-in/cancel", signInCancel)
  const systemAuditExport = (req: HttpServerRequest.HttpServerRequest) => db(async () =>
    HttpServerResponse.fromWeb(await auditExport(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req))))))
  const orgAuditExport = (req: HttpServerRequest.HttpServerRequest) => db(async () => {
    const web = new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))
    const parts = new URL(web.url).pathname.split("/")
    return HttpServerResponse.fromWeb(await auditExport(web, decodeURIComponent(parts[3] ?? "")))
  })
  yield* router.add("GET", "/v1/audit/export", systemAuditExport)
  yield* router.add("POST", "/v1/audit/export", systemAuditExport)
  yield* router.add("GET", "/v1/orgs/:orgId/audit/export", orgAuditExport)
  yield* router.add("POST", "/v1/orgs/:orgId/audit/export", orgAuditExport)
  /** Tells the handler when the client went away. */
  const abortable = (req: HttpServerRequest.HttpServerRequest, f: (r: Request) => Promise<Response>) => db(async () => {
    const controller = new AbortController(), response = NodeHttpServerRequest.toServerResponse(req)
    const disconnect = () => controller.abort()
    response.once("close", disconnect)
    try {
      const web = await Effect.runPromise(HttpServerRequest.toWeb(req))
      return HttpServerResponse.fromWeb(await f(new Request(web, { signal: controller.signal })))
    } finally { response.off("close", disconnect) }
  })
  yield* router.add("*", "/v1/engine/*", (req) => abortable(req, engine))
  // Same session and Origin rules as /v1/engine/* (engine.ts checks both itself).
  yield* router.add("POST", "/v1/step-up/email-code", (req) => db(async () =>
    HttpServerResponse.fromWeb(await stepUpEmailCode(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("POST", "/v1/step-up/passkey", (req) => db(async () =>
    HttpServerResponse.fromWeb(await stepUpPasskey(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("POST", "/v1/step-up/pin", (req) => db(async () =>
    HttpServerResponse.fromWeb(await stepUpPin(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("POST", "/v1/mcp/connections", (req) => db(async () =>
    HttpServerResponse.fromWeb(await confirmMcpConnection(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("GET", "/v1/mcp/connections", (req) => db(async () =>
    HttpServerResponse.fromWeb(await listMcpConnections(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("DELETE", "/v1/mcp/connections/:id", (req) => db(async () => {
    const web = await Effect.runPromise(HttpServerRequest.toWeb(req))
    return HttpServerResponse.fromWeb(await endMcpConnection(new Request(web), decodeURIComponent(new URL(web.url).pathname.split("/").at(-1)!)))
  }))
  yield* router.add("GET", "/v1/mcp/proposals", (req) => db(async () =>
    HttpServerResponse.fromWeb(await listMcpProposals(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("POST", "/v1/mcp/proposals/:id", (req) => db(async () => {
    const web = await Effect.runPromise(HttpServerRequest.toWeb(req))
    return HttpServerResponse.fromWeb(await decideMcpProposal(new Request(web), decodeURIComponent(new URL(web.url).pathname.split("/").at(-1)!)))
  }))
  yield* router.add("GET", "/v1/mcp/asks", (req) => db(async () =>
    HttpServerResponse.fromWeb(await listMcpAsks(new Request(await Effect.runPromise(HttpServerRequest.toWeb(req)))))))
  yield* router.add("POST", "/v1/mcp/asks/:app", (req) => abortable(req, (web) =>
    mcpAskTools(web, decodeURIComponent(new URL(web.url).pathname.split("/").at(-1)!))))
  yield* router.add("PUT", "/v1/mcp/asks/:app", (req) => db(async () => {
    const web = await Effect.runPromise(HttpServerRequest.toWeb(req))
    return HttpServerResponse.fromWeb(await changeMcpAsk(new Request(web), decodeURIComponent(new URL(web.url).pathname.split("/").at(-1)!)))
  }))
  const segment = (web: Request, i: number) => decodeURIComponent(new URL(web.url).pathname.split("/")[i] ?? "")
  yield* router.add("GET", "/v1/mcp/limits/:orgId", (req) => abortable(req, (web) => listMcpAsks(web, segment(web, 4))))
  yield* router.add("POST", "/v1/mcp/limits/:orgId/:app", (req) => abortable(req, (web) => mcpAskTools(web, segment(web, 5), segment(web, 4))))
  yield* router.add("PUT", "/v1/mcp/limits/:orgId/:app", (req) => abortable(req, (web) => changeMcpAsk(web, segment(web, 5), segment(web, 4))))
  // The MCP host only (mcpHostRefusal in the Security middleware).
  yield* router.add("POST", "/mcp", (req) => abortable(req, mcp))
  yield* router.add("GET", "/.well-known/oauth-protected-resource/mcp", (req) => Effect.sync(() => HttpServerResponse.fromWeb(mcpMetadata(req.headers.host))))
  yield* router.add("POST", "/v1/sessions/:sid/end", endSession) // server-only class: the ingress does not route it publicly
  yield* router.add("GET", "/v1/setup", (req) => (bootstrapEmail || setupPort) && req.headers.host === setupHost
    ? setupInfo(true) : Effect.sync(setupUnavailable))
  yield* router.add("POST", "/v1/setup", (req) => setupRequest(req, "invite"))
  yield* router.add("POST", "/v1/setup/check", (req) => setupRequest(req, "check"))
  yield* router.add("GET", "/healthz", HttpServerResponse.text("ok"))
  yield* router.add("GET", "/docs", HttpServerResponse.redirect("/dev/api", { status: 302 }))
}))

/** The scheme the visitor used, when Cloudflare says so. It overwrites a visitor's own CF-Visitor, and unlike X-Forwarded-Proto no
 *  proxy inside the cluster adds one: a health check or an internal call has none and is never redirected. */
const visitorScheme = (cfVisitor: string | undefined) => origin.startsWith("https:") ? /"scheme"\s*:\s*"(https?)"/.exec(cfVisitor ?? "")?.[1] : undefined

/** One size limit in front of every route. It counts the bytes that arrive, whatever Content-Length says. A route that needs more is named
 *  here; one that takes less checks that itself. */
const BODY_LIMIT = ByteSize.kibibytes(256), SAML_ANSWER_LIMIT = ByteSize.mebibytes(1)
const readBody = (req: HttpServerRequest.HttpServerRequest, path: string) => req.arrayBuffer.pipe(
  Effect.interruptible, // outside a route nothing else ends the read when the client is gone or the server stops
  Effect.provideService(HttpIncomingMessage.MaxBodySize, path.startsWith("/api/auth/sso/saml2/sp/acs/") ? SAML_ANSWER_LIMIT : BODY_LIMIT),
  Effect.match({
    // The body can be read from the wire only once. `text` and `json` keep what was read; `stream`, which toWeb uses, would start again,
    // and so would a request changed with `modify`: only GET routes do that.
    onSuccess: (body) => void Object.defineProperty(req, "stream", { value: body.byteLength ? Stream.succeed(new Uint8Array(body)) : Stream.empty }),
    onFailure: (e) => e.reason._tag === "RequestParseError" && e.reason.reason === "BodyTooLarge" ? problem(413) : problem(400),
  }))

const Security = HttpRouter.middleware(
  (app) => Effect.gen(function*() {
    const req = yield* HttpServerRequest.HttpServerRequest
    const { pathname: path, search } = new URL(req.url, origin)
    const scheme = visitorScheme(req.headers["cf-visitor"]), onMcp = !!MCP_RESOURCE && onMcpHost(req.headers.host)
    if (scheme === "http") {
      if (req.method !== "GET" && req.method !== "HEAD") return problem(403, "https_required", "Use https.")
      // The host comes from configuration: the request only picks which of the two. no-store: a shared cache must not answer https with this.
      const to = onMcp ? new URL(MCP_RESOURCE!).origin : origin
      return HttpServerResponse.redirect(to + path + search, { status: 301, headers: { "cache-control": "no-store" } })
    }
    // One day, and only for Auth's own hosts: other apps share the domain, and a service alias is another app's host. Raise it once this has run for a while.
    const hsts = scheme === "https" && (onMcp || req.headers.host?.toLowerCase() === new URL(origin).host) && { "strict-transport-security": "max-age=86400" }
    const refused = mcpHostRefusal(req.headers.host, req.method, req.url.split("?")[0]!)
    if (refused) return HttpServerResponse.empty({ status: refused, headers: { "cache-control": "no-store", ...hsts, ...(refused === 405 && { allow: path === "/mcp" ? "POST" : "GET" }) } })
    const unread = req.method === "GET" || req.method === "HEAD" ? undefined : yield* readBody(req, path)
    if (unread) return HttpServerResponse.setHeaders(unread, { ...hsts, "x-content-type-options": "nosniff" })
    // Identify the API using the router's spelling rules, then require an unambiguous route on the wire.
    if (req.method !== "GET" && req.method !== "HEAD") {
      const raw = req.url.split("?")[0]!
      let decoded: string
      try { decoded = decodeURIComponent(raw) } catch { return problem(400, "invalid_request") }
      const api = /^\/+v1(?:[\/;]|$)/i
      if (api.test(decoded) || api.test(path)) {
        const route = raw === path && confirmationRoute(req.method, path)
        if (!route) return problem(404, "not_found")
        if (route.operation === "PUT /v1/orgs/:orgId/ceiling" && req.headers.origin !== origin) return problem(403, "invalid_origin")
      }
    }
    const setupLanding = !!(bootstrapEmail || setupPort) && req.method === "GET" && path === "/" && req.headers.host === setupHost
    const openSetup = setupLanding && (yield* db(async () => {
      try {
        if (!await publicSetupStatus()) return false
        if (!req.headers.cookie) return true
        const live = await auth.api.noovLiveSession({ headers: new Headers(req.headers as Record<string, string>) })
        return !live.active
      } catch {
        console.error("First-time setup landing check failed")
        return false // Setup is optional; keep serving the console shell.
      }
    }))
    // Retired demo URLs must not fall through to the SPA or an OAuth callback.
    const res = openSetup ? HttpServerResponse.redirect("/setup", { status: 302 })
      : /^\/apps(?:\/|$)/.test(path) ? HttpServerResponse.empty({ status: 404 }) : yield* app
    const sensitivePage = /^\/(setup|sign-in)\/?$/.test(path)
    return HttpServerResponse.setHeaders(res, {
      ...hsts,
      ...((setupLanding || sensitivePage || /\/(?:send-)?magic-link\/?$/.test(path)) && { "cache-control": "no-store" }),
      "x-content-type-options": "nosniff",
      "referrer-policy": sensitivePage ? "no-referrer" : "strict-origin-when-cross-origin",
      "x-frame-options": "DENY",
    })
  }),
  { global: true },
)

// §10: every /v1 error is RFC 9457 problem+json {type, title, status, code, detail}; 401 carries WWW-Authenticate.
// Handlers that know a specific code (stale_manifest, snapshot_expired, ...) write problem bodies themselves; anything else
// (typed-API errors, schema failures, raw routes) is rewritten here. `_tag`/`message` stay as unknown extension members so
// the console's typed client keeps decoding them.
const CODES: Record<number, string> = { 400: "invalid_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict",
  412: "precondition_failed", 413: "too_large", 428: "precondition_required", 429: "rate_limited", 503: "unavailable" }
const TITLES: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict",
  412: "Precondition Failed", 413: "Content Too Large", 428: "Precondition Required", 429: "Too Many Requests", 503: "Service Unavailable" }
export const problem = (status: number, code = CODES[status] ?? (status >= 500 ? "unavailable" : "invalid_request"), detail = code, extra: Record<string, unknown> = {}) =>
  HttpServerResponse.text(JSON.stringify({ type: "about:blank", title: TITLES[status] ?? "Error", status, code, detail, ...extra }), {
    status, contentType: "application/problem+json",
    headers: { "cache-control": "no-store", ...(status === 503 && { "retry-after": "10" }), ...(status === 401 && { "www-authenticate": `Bearer realm="noovoleum-auth", error="invalid_token"` }) },
  })
const Problems = HttpRouter.middleware(
  (app) => Effect.gen(function*() {
    const req = yield* HttpServerRequest.HttpServerRequest
    const path = new URL(req.url, origin).pathname, v1 = path.startsWith("/v1/")
    // What a handler did not expect, such as a failed read, is a 503 as in engine.ts. Its message can carry data, so it is not logged.
    const res = yield* !v1 ? app : Effect.catchDefect(app, (e) => {
      if (HttpServerResponse.isHttpServerResponse(e) || HttpServerRespondable.isRespondable(e)) return Effect.die(e)
      console.error("request failed", req.method, path, e instanceof Error ? e.name : "unknown", (e as { code?: unknown } | null)?.code ?? "", e instanceof Error ? e.stack?.split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 6).join("\n") : "")
      return Effect.succeed(problem(503))
    })
    if (res.status < 400 || !v1) return res
    if (res.headers["content-type"]?.startsWith("application/problem+json")) return res.status === 503 && !res.headers["retry-after"] ? HttpServerResponse.setHeader(res, "retry-after", "10") : res
    const text = yield* Effect.promise(() => HttpServerResponse.toWeb(res).text().catch(() => ""))
    let body: Record<string, unknown> = {}
    try { body = JSON.parse(text) ?? {} } catch { /* not JSON */ }
    const detail = String(body.message ?? body.error_description ?? body.error ?? TITLES[res.status] ?? "error")
    return problem(res.status, typeof body.code === "string" ? body.code : undefined, detail, { ...(body._tag !== undefined && { _tag: body._tag }), ...(body.message !== undefined && { message: body.message }) })
  }),
  { global: true },
)

const ApiRoutes = HttpApiBuilder.layer(Api, { openapiPath: "/v1/openapi.json" }).pipe(
  Layer.provide([MetaLive, ConsoleLive, RegistryLive]),
  Layer.provide([SessionAuthLive, RegistrationAuthLive]),
)

const Static = HttpStaticServer.layer({ root: webRoot, spa: true, index: "index.html", cacheControl: "no-cache" })
// Vite content-hashes everything under dist/web/assets, so an edge (Cloudflare) and browsers keep it for a year without
// revalidating through the tunnel; the SPA shell and unhashed files stay no-cache so a deploy is picked up immediately.
// A prefixed route sees the URL without its prefix, so this root is the assets directory itself.
const Assets = HttpStaticServer.layer({ root: `${webRoot}/assets`, prefix: "/assets", cacheControl: "public, max-age=31536000, immutable" })

// The server adapter wraps every request in HttpMiddleware.tracer (W3C traceparent honoured, 5xx marks the span Error, http.* semantic
// attributes; the router adds http.route), so nothing is added here; the span names come from Servers below.
const Main = HttpRouter.serve(Layer.mergeAll(ApiRoutes, Extra, Assets, Static, Security, Problems)).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: Number(env.PORT ?? 3998) })),
)

// Only the loopback listener mounts the installer. Never put it behind the public proxy.
const Installer = HttpRouter.use(Effect.fn(function*(router) {
  yield* router.add("GET", "/", HttpServerResponse.redirect("/setup", { status: 302 }))
  yield* router.add("GET", "/sign-in", HttpServerResponse.redirect(`${origin}/sign-in`, { status: 302 }))
  yield* router.add("GET", "/v1/setup", (req) => setupRequest(req, "private"))
  yield* router.add("POST", "/v1/setup", (req) => setupRequest(req, "private"))
}))
const PrivateSetup = HttpRouter.serve(Layer.mergeAll(Installer, Assets, Static, Security, Problems)).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: setupPort })),
  Layer.fresh,
)

// M6: in production the server runs as the runtime role with RUN_MIGRATIONS=0; `cli migrate` (owner role) did the DDL.
const boot = Effect.promise(async () => {
  const ddl = env.RUN_MIGRATIONS !== "0"
  if (ddl) await (await getMigrations(auth.options)).runMigrations()
  await asActor({ actor: "system", op: "boot", system: true }, async () => {
    if (ddl) { await migrate(); await prepareInstallation(); await migrateKeys(); await seedResources() }
    await requireRestrictedRole()
    await requireSchema()
    await requirePlatformOrg()
    await requireInstanceAdminDomains()
    await requireMcpConfig(pool)
    await requireIdTokenKey()
    await warnPlatformCeiling()
    await loadCatalog()
    await writeAudit(pool, "system", "boot", { version: "0.2.0" })
  })
  await openGeo()
  startRegistryRefresh()
  startOutboxWorker()
  startDetectionWorker()
  startElevationWorker()
  // Always on, also with MCP switched off: what is still open then has to run out too.
  const sweep = () => sweepProposals().catch((e) => console.warn(`mcp proposals: ${(e as Error).name}`)).finally(() => setTimeout(sweep, 60_000).unref())
  setTimeout(sweep, 1000).unref()
})

const Servers = bootstrapEmail || setupPort === 0 ? Main : Layer.merge(Main, PrivateSetup)
boot.pipe(Effect.andThen(Layer.launch(Layer.provide(Servers, Layer.mergeAll(Telemetry, RedactedQuery, SpanNames)))), NodeRuntime.runMain)
