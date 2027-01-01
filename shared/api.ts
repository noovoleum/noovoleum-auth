// The noovoleum-auth HTTP contract. Shared by the server (handlers), the console (typed client) and the docs.
import { Context, Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSecurity, OpenApi } from "effect/http-api"
import { guide } from "./guide.ts"

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", { message: Schema.String }, { httpApiStatus: 401 }) {}
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", { message: Schema.String }, { httpApiStatus: 403 }) {}
export class InvalidRequest extends Schema.TaggedError<InvalidRequest>()("InvalidRequest", { message: Schema.String, code: Schema.optional(Schema.String) }, { httpApiStatus: 400 }) {}
export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", { message: Schema.String, code: Schema.optional(Schema.String) }, { httpApiStatus: 409 }) {}

/** `{ "<resource>": ["<action>", ...] }`, e.g. `{ "box": ["read", "command"] }`. */
export const PermissionMap = Schema.Record(Schema.String, Schema.Array(Schema.String))

export const Meta = Schema.Struct({
  issuer: Schema.String,
  sso: Schema.Boolean,
  ssoProvider: Schema.String,
  /** Sign-in by emailed code is available. */
  emailCode: Schema.optional(Schema.Boolean),
  emailMagicLink: Schema.optional(Schema.Boolean),
  /** Email domains that see the Noovoleum SSO button; empty = every address. */
  ssoDomains: Schema.optional(Schema.Array(Schema.String)),
  /** Configured social sign-in providers (`google`, `microsoft`); linked accounts only. */
  social: Schema.optional(Schema.Array(Schema.String)),
  accessTokenTtlSeconds: Schema.Number,
  refreshTokenTtlSeconds: Schema.Number,
})
export const OrgAccess = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  /** Slugs it had before; links with one still open it. */
  aliases: Schema.optional(Schema.Array(Schema.String)),
  image: Schema.optional(Schema.String),
  name: Schema.String,
  role: Schema.String,
  /** True only for the pinned platform organization. */
  pinned: Schema.optional(Schema.Boolean),
  /** The organization and every ancestor are active: the condition the member routes check before a change. */
  eligible: Schema.optional(Schema.Boolean),
  /** Organization rights, never app token grants. */
  may: Schema.optional(Schema.Array(Schema.String)),
  /** Effective permissions in this org across every registered app (`app:resource:action`). */
  permissions: Schema.Array(Schema.String),
})
export const Me = Schema.Struct({
  user: Schema.Struct({ id: Schema.String, email: Schema.String, name: Schema.String, username: Schema.optional(Schema.String), usernamesUsed: Schema.optional(Schema.Number), image: Schema.optional(Schema.String), platformAdmin: Schema.Boolean }),
  orgs: Schema.Array(OrgAccess),
  platformOwner: Schema.optional(Schema.Boolean),
  platformDeveloper: Schema.optional(Schema.Boolean),
  appRead: Schema.optional(Schema.Boolean),
  appManage: Schema.optional(Schema.Boolean),
  settingsRead: Schema.optional(Schema.Boolean),
  settingsManage: Schema.optional(Schema.Boolean),
  auditRead: Schema.optional(Schema.Boolean), auditExport: Schema.optional(Schema.Boolean), auditPiiRead: Schema.optional(Schema.Boolean),
  systemRead: Schema.optional(Schema.Boolean),
  systemManage: Schema.optional(Schema.Boolean),
  orgRead: Schema.optional(Schema.Boolean), orgManage: Schema.optional(Schema.Boolean),
  /** May replace an organization's ceiling (`auth:org.ceiling:manage`). */
  ceilingManage: Schema.optional(Schema.Boolean),
  userRead: Schema.optional(Schema.Boolean), userManage: Schema.optional(Schema.Boolean),
  staffManage: Schema.optional(Schema.Boolean),
  /** Priority-ordered elevation request capabilities (Decision 1a). */
  elevationRequest: Schema.optional(Schema.Boolean), elevationDecide: Schema.optional(Schema.Boolean),
  mfaEnabled: Schema.optional(Schema.Boolean),
  /** Exactly one verified authenticator, what an authenticator step-up needs. Off while `mfaEnabled` is on: an account the console cannot repair. */
  authenticator: Schema.optional(Schema.Boolean),
  /** Has a passkey, which can confirm a critical action. */
  passkey: Schema.optional(Schema.Boolean),
  /** Has a PIN, which confirms an action unless that takes a passkey or an authenticator. */
  pin: Schema.optional(Schema.Boolean),
  sessionRead: Schema.optional(Schema.Boolean), sessionRevoke: Schema.optional(Schema.Boolean),
  devDocsRead: Schema.optional(Schema.Boolean), devDesignRead: Schema.optional(Schema.Boolean),
  /** Platform overview page and its `/v1/admin/overview` facts (`auth:platform:read`). */
  platformRead: Schema.optional(Schema.Boolean),
})
export const RegisteredApp = Schema.Struct({
  app: Schema.String,
  /** Display name (`display_name_override` or manifest `display_name`), when set. */
  displayName: Schema.optional(Schema.String),
  audience: Schema.String,
  permissions: Schema.Array(Schema.String),
  /** Published per-resource descriptions (`{ "<resource>": "<description>" }`). */
  descriptions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  updatedAt: Schema.String,
  /** Present only for platform app managers on configurable registrations. */
  launchUrl: Schema.optional(Schema.NullOr(Schema.String)),
})
const LauncherApp = Schema.Struct({ id: Schema.String, title: Schema.String, href: Schema.String })
export const PersonalApp = Schema.Struct({ id: Schema.String, title: Schema.String, href: Schema.NullOr(Schema.String),
  icon: Schema.NullOr(Schema.String), organizations: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** When this person last used the app (ISO): the newest refresh token issued to them through the app's own client,
   *  which not every sign-in writes. Only on the person's own list; an administrator's view of somebody else carries no
   *  such field. */
  last_used: Schema.optional(Schema.NullOr(Schema.String)) })
/** `GET /v1/engine/me/sessions`: the signed-in person's live sessions, current first. `ip`, `city`, `region` and
 *  `country` come from the session's own address; `device_id` is the browser's label, never a trust or permission input. */
export type MySession = {
  id: string; created_at: string; expires_at: string; browser: string; current: boolean
  ip: string | null; city: string | null; region: string | null; country: string | null; device_id: string | null
}
export const RegisterApp = Schema.Struct({
  manifest_version: Schema.Number, display_name: Schema.String,
  permissions: Schema.Record(Schema.String, Schema.Struct({ actions: Schema.Array(Schema.String), description: Schema.optional(Schema.String) })),
  confirm_removals: Schema.optional(Schema.Array(Schema.String)), confirm_restores: Schema.optional(Schema.Array(Schema.String)),
})
export const Ceiling = Schema.Struct({ everything: Schema.Boolean, permissions: Schema.Array(Schema.String),
  blocked: Schema.optional(Schema.Array(Schema.String)) })
export const SetCeiling = Schema.Struct({ permissions: PermissionMap, was: Schema.optional(Schema.Array(Schema.String)) })
export const AuditEntry = Schema.Struct({
  at: Schema.String, actor: Schema.String, what: Schema.String, type: Schema.String, class: Schema.String, subject: Schema.String, detail: Schema.Unknown,
  /** Stable person filter when actor is displayed as an address. */
  actorId: Schema.optional(Schema.String),
  /** Organization view: the actor's name and email from `user`, only for a current member of that organization who joined before the event. */
  actorName: Schema.optional(Schema.String), actorEmail: Schema.optional(Schema.String),
  /** Organization view: the person the event concerns, same rule; an invitation carries only its stored address on its own row. */
  personName: Schema.optional(Schema.String), personEmail: Schema.optional(Schema.String),
})
export const AuditPage = Schema.Struct({ items: Schema.Array(AuditEntry), next: Schema.NullOr(Schema.String) })
export const AuditQuery = Schema.Struct({
  group: Schema.optional(Schema.String),
  before: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.String),
  from: Schema.optional(Schema.String),
  to: Schema.optional(Schema.String),
  actor: Schema.optional(Schema.String),
  action: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  class: Schema.optional(Schema.String),
  subject: Schema.optional(Schema.String),
  q: Schema.optional(Schema.String),
})

/** One overview tile (CONSOLE C15): a value with where it came from and when it was checked, or
 *  `{ value: null, error }` when that query failed — the page shows "unknown", never green. */
const checked = { source: Schema.String, checkedAt: Schema.String, error: Schema.optional(Schema.String) }
export const PlatformOverview = Schema.Struct({
  users: Schema.Struct({ value: Schema.NullOr(Schema.Struct({ active: Schema.Number, suspended: Schema.Number })), ...checked }),
  organizations: Schema.Struct({ value: Schema.NullOr(Schema.Number), ...checked }),
  apps: Schema.Struct({ value: Schema.NullOr(Schema.Number), ...checked }),
  sessions: Schema.Struct({ value: Schema.NullOr(Schema.Number), ...checked }),
  keys: Schema.Struct({ value: Schema.NullOr(Schema.Struct({ alg: Schema.NullOr(Schema.String), ageDays: Schema.NullOr(Schema.Number), notBefore: Schema.NullOr(Schema.String) })), ...checked }),
})

export class CurrentUser extends Context.Service<CurrentUser, {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly platformAdmin: boolean
}>()("noovoleum-auth/CurrentUser") {}

/** Console calls: the Better Auth session cookie set by `/api/auth/sign-in/*`. */
export class SessionAuth extends HttpApiMiddleware.Service<SessionAuth, { provides: CurrentUser }>()("noovoleum-auth/SessionAuth", {
  security: { session: HttpApiSecurity.apiKey({ key: "__Secure-better-auth.session_token", in: "cookie" }) },
  error: Unauthorized,
}) {}

/** The OAuth client behind a verified machine token. */
export class CurrentClient extends Context.Service<CurrentClient, { readonly clientId: string }>()("noovoleum-auth/CurrentClient") {}

/** App deploy (§8.1): the app's own machine token, scope `apps:register`, audience `{issuer origin}/v1/apps`. */
export class RegistrationAuth extends HttpApiMiddleware.Service<RegistrationAuth, { provides: CurrentClient }>()("noovoleum-auth/RegistrationAuth", {
  security: { bearer: HttpApiSecurity.bearer },
  error: Unauthorized,
}) {}

const OrgId = { orgId: Schema.String }

export class MetaGroup extends HttpApiGroup.make("meta")
  .add(HttpApiEndpoint.get("meta", "/v1/meta", { success: Meta }).annotate(OpenApi.Summary, "Issuer and token lifetimes"))
  .annotateMerge(OpenApi.annotations({ title: "Meta", description: "Public, no auth." })) {}

export class ConsoleGroup extends HttpApiGroup.make("console")
  .add(
    HttpApiEndpoint.get("me", "/v1/me", { success: Me }).annotate(OpenApi.Summary, "Signed-in user, orgs, roles and effective permissions"),
    HttpApiEndpoint.get("appOverview", "/v1/me/apps/overview", { success: Schema.Array(PersonalApp) }),
    HttpApiEndpoint.get("myApps", "/v1/me/apps", { success: Schema.Array(LauncherApp) })
      .annotate(OpenApi.Summary, "Launch links for apps the signed-in user can access"),
    HttpApiEndpoint.get("apps", "/v1/apps", { success: Schema.Array(RegisteredApp) })
      .annotate(OpenApi.Summary, "Permission catalog registered by every app")
      .annotate(OpenApi.Description, "Returns every registered app's active permissions, optional display name, and published per-resource descriptions."),
    HttpApiEndpoint.get("ceiling", "/v1/orgs/:orgId/ceiling", { params: OrgId, success: Ceiling, error: Forbidden })
      .annotate(OpenApi.Summary, "What an org may ever grant (its members, or platform staff who can read organizations)"),
    HttpApiEndpoint.put("setCeiling", "/v1/orgs/:orgId/ceiling", { params: OrgId, payload: SetCeiling, success: Ceiling, error: [Forbidden, Conflict] })
      .annotate(OpenApi.Summary, "Replace an org ceiling (instance admin)"),
    HttpApiEndpoint.get("audit", "/v1/audit", { query: AuditQuery, success: AuditPage, error: [Forbidden, InvalidRequest] })
      .annotate(OpenApi.Summary, "Filtered access-control changes, keyset-paged (instance admin)"),
    HttpApiEndpoint.get("orgAudit", "/v1/orgs/:orgId/audit", { params: OrgId, query: AuditQuery, success: AuditPage, error: [Forbidden, InvalidRequest] })
      .annotate(OpenApi.Summary, "Filtered changes in one organization, keyset-paged (its owners and admins, or platform audit readers)"),
    HttpApiEndpoint.get("overview", "/v1/admin/overview", { success: PlatformOverview, error: Forbidden })
      .annotate(OpenApi.Summary, "Platform overview facts: counts, active sessions, newest signing key (auth:platform:read)"),
  )
  .middleware(SessionAuth)
  .annotateMerge(OpenApi.annotations({
    title: "Console",
    description: "Used by the noovoleum-auth console. Find Better Auth's member and role endpoints under Organizations & roles.",
  })) {}

export class RegistryGroup extends HttpApiGroup.make("registry")
  .add(
    HttpApiEndpoint.put("register", "/v1/apps/:app", { params: { app: Schema.String }, payload: RegisterApp, success: RegisterApp, error: [InvalidRequest, Forbidden] })
      .annotate(OpenApi.Summary, "Register (replace) an app's permission list")
      .annotate(OpenApi.Description, "Desired state: the body replaces everything previously registered for `app`. Call it from the app's deploy pipeline with the app's own machine token; an app can only register itself (403 otherwise). A permission the app drops disappears from tokens on the next refresh; roles that still reference it show it as stale."),
  )
  .add(HttpApiEndpoint.get("manifest", "/v1/apps/:app", { params: { app: Schema.String }, success: RegisterApp, error: Forbidden }))
  .middleware(RegistrationAuth)
  .annotateMerge(OpenApi.annotations({ title: "App registry", description: "Called by each app at deploy." })) {}

export class Api extends HttpApi.make("noovoleum-auth")
  .add(MetaGroup)
  .add(ConsoleGroup)
  .add(RegistryGroup)
  .annotateMerge(OpenApi.annotations({ title: "noovoleum-auth", version: "0.2.0", description: guide })) {}
