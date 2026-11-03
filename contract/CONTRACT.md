# noovoleum-auth contract v1 (DRAFT, under review)

Status: DRAFT R0. Normative once tagged `contract-v1.0.0`. Every consumer (dashboard.noovoleum.com,
traceability, warden, then the rest) builds against this file and the test vectors in `contract/vectors/`.

Keywords MUST / SHOULD / MAY per RFC 2119.

## 0. Decisions this contract encodes (user-ratified 2026-11-03)

| # | Decision |
|---|---|
| D1 | noovoleum-auth is its own repo (`noovoleum/noovoleum-auth`); packages ship on GitHub Packages (npm `@noovoleum/auth`, Go module `github.com/noovoleum/noovoleum-auth/clients/go`). |
| D2 | First production consumers: dashboard.noovoleum.com and traceability, then warden. |
| D3 | Tokens carry the **parent organisation id** of every org. |
| D4 | **The login UI lives inside each service** (operations.noovoleum.com, dashboard.noovoleum.com, traceability.noovoleum.com, ...), built from one shared login template. Users never see an auth-server domain. |
| D5 | ucoapp consumers (app users) stay in ucollect-backend-go; noovoleum-auth is for staff and partner-org users. |

## 1. Versioning and compatibility (the future-proofing rules)

1. **Additive-only within a major.** v1 may add claims, fields, endpoints, error codes, permission
   actions and org kinds. It MUST NOT remove or rename them, change a type, or change a meaning.
2. **Consumers MUST ignore unknown** claims, JSON fields, enum values and error codes, and MUST
   NOT fail closed on unknown *additional* data (they fail closed on *missing* required data).
3. A token declares its contract version: claim `nv` (string, `"1"`). A consumer that sees a
   major it does not support MUST reject the token (401) and log it. Breaking changes ship as
   `nv: "2"` with a dual-issue window ≥ 90 days (the auth server can mint either per client).
4. HTTP APIs are path-versioned (`/v1/...`). `/v2` would run beside `/v1` for ≥ 90 days.
5. Deprecations are announced in `CHANGELOG.md` and as a `Deprecation`/`Sunset` header (RFC 9745/8594)
   on the affected endpoint, never silently.
6. The npm and Go packages follow semver; their **major tracks the contract major**.
7. Every normative rule below has at least one test vector; both packages run all vectors in CI.

## 2. Identifiers

| Thing | Format | Stability |
|---|---|---|
| User id (`sub`) | opaque string, ≤ 64 chars | Never reused, never changes. Consumers key users by `sub`, never by email. |
| Org id | opaque string, ≤ 64 chars | Never reused, never changes. |
| Org slug | `^[a-z0-9][a-z0-9-]{1,62}$` | MAY change (rename). Display/URLs only. Never authorise on slug. |
| App id | `^[a-z][a-z0-9_-]{1,31}$` | Fixed at first registration. |
| Permission | `<app>:<resource>:<action>`; each segment `^[a-z][a-z0-9_-]{0,31}$`; resource MAY contain `.` for nesting (`box.firmware`) | A permission string never changes meaning. |

All ids are opaque: consumers MUST NOT parse them or assume a prefix, length or alphabet beyond the above.

## 3. Organisations and hierarchy

- Every org has an optional **parent** (`parent_id`). Depth is unbounded in the model; v1 servers
  MAY cap depth (current cap: 8) and MUST reject cycles.
- Example: `noovoleum` (root, platform) → `agrinas` → `agrinas-west-java` (a region).
- An org has a `kind`: `platform` | `partner` | `unit` (extensible: consumers MUST treat unknown
  kinds as `unit`).
- **Membership is not inherited.** A member of `agrinas` is not a member of `agrinas-west-java`
  unless the org grants it explicitly (v1 has no implicit inheritance; a later minor MAY add an
  opt-in `inherit` flag on a role, signalled by a new claim field).
- **Ceilings nest.** A child's effective ceiling = its own ceiling ∩ its parent's effective ceiling.
  A parent change narrows children at the next token refresh.
- Re-parenting an org is a platform-admin action, audited, and takes effect at the next refresh.

## 4. Access tokens

JWT, signed by the server's current key (JWKS at `{issuer}/jwks`, `alg` in `EdDSA` | `ES256`; v1
servers sign with EdDSA, consumers MUST accept both and reject `none`/HS*). Lifetime 300 s
(server MAY lower; consumers MUST use `exp`, never assume a number).

```json
{
  "iss": "https://auth.noovoleum.com",
  "aud": "https://dashboard.noovoleum.com",
  "sub": "usr_8f2c…",
  "azp": "client_dashboard",
  "iat": 1762140000, "exp": 1762140300, "jti": "…",
  "nv": "1",
  "sid": "ses_41a…",
  "email": "staff@agrinas.co.id", "email_verified": true, "name": "Siti A.",
  "platform_admin": false,
  "orgs": [
    {
      "id": "org_19…", "slug": "agrinas", "name": "Agrinas", "kind": "partner",
      "parent_id": "org_00…",
      "path": ["org_00…", "org_19…"],
      "roles": ["site_manager"],
      "permissions": ["dashboard:box:read", "dashboard:station:restrict"]
    }
  ]
}
```

Rules:

1. `aud` is exactly one string: the app's registered audience. Consumers MUST check `iss`, `aud`,
   `exp` (≤ 60 s leeway), `nbf` if present, signature, and `nv`.
2. `orgs[]` lists every org the user is a member of **that has at least one permission for this
   audience**, plus orgs where the user holds a role and the app opted in to empty memberships
   (registration flag `include_empty_orgs`).
3. `parent_id` is `null` for a root org. `path` is root-first, ends with the org's own id, and is
   the authoritative ancestry (consumers needing "is X under Y" use `path`, never repeated
   lookups).
4. `roles` is an array (multiple roles per membership are allowed; the v0 comma string is gone).
   Role names are display/audit data only. **Authorise on `permissions`, never on role names.**
5. `permissions` contains only permissions of the app named by `aud`, already intersected with
   the registered catalog and the org's effective ceiling. Sorted, de-duplicated.
6. Token size budget: if `orgs` would push the token past 6 KiB the server MUST instead emit
   `"orgs_overflow": true` with `orgs` limited to the user's active org, and consumers MUST fetch
   the full list from `GET /v1/me/orgs?aud=…` with the access token. (Protects header-size limits
   at 10k-box / many-site partners.)
7. `platform_admin: true` means Noovoleum staff with global scope. Consumers MUST still check a
   permission; the flag only lets apps show platform-wide views.

The ID token carries the same identity claims (`sub`, `email`, `name`, `sid`) and NO `orgs`
(ID tokens are for the client UI, not for authorisation).

## 5. Login inside each service (D4)

Each service hosts its own login page from the shared template (`@noovoleum/auth/login`), on its
own domain. The OAuth 2.1 / OIDC authorization-code flow still runs underneath so sessions,
SSO between services, MFA and revocation stay central:

```
browser → https://dashboard.noovoleum.com/login            (service-hosted template)
        → POST https://dashboard.noovoleum.com/auth/login   (service BFF, same origin)
        → BFF → POST {issuer}/v1/login/password             (server-to-server, client-authenticated)
        ← BFF ← { login_ticket }                            (short-lived, one-time, bound to client + PKCE)
        → BFF → {issuer}/oauth2/authorize?…&login_ticket=…  (back-channel, no browser redirect)
        ← BFF ← code → token exchange → app session cookie
```

Rules:

1. Credentials are entered on the service's domain and sent **only** to that service's own
   backend (BFF). The BFF relays them to noovoleum-auth server-to-server over mTLS-or-client-auth.
   The browser never talks to the auth server for password login.
2. This is a **first-party-only** privilege: a client registration flag `first_party_login: true`,
   granted by a platform admin, only to Noovoleum-operated services. Third-party/partner apps MUST
   use the standard redirect flow (the auth server's hosted page), because a third party collecting
   passwords is exactly what OAuth exists to prevent.
3. `login_ticket`: opaque, ≤ 60 s, single use, bound to `client_id` and the PKCE challenge of the
   authorization request it is redeemed in. Replay → `invalid_grant` + audit event.
4. Brute-force controls run in the auth server keyed by account AND by the end-user IP the BFF
   forwards (`X-Noov-Client-IP`, trusted only from authenticated first-party clients).
5. MFA / step-up: `/v1/login/password` MAY answer `{ "next": "totp" | "webauthn" | "password_reset", "challenge": … }`;
   the template renders the step and the BFF calls `/v1/login/{step}`. Unknown `next` values MUST
   make the template fall back to the redirect flow (future-proof against new factors).
6. SSO between services: the BFF sets nothing cross-domain. Each service keeps its own session.
   "Already signed in elsewhere" works only through the redirect flow; embedded login is a fresh
   login per service. (Trade-off accepted: no shared cookie across `*.noovoleum.com` is required,
   so services on other domains, e.g. a partner-branded host, work identically.)
7. Staff SSO (Authentik) button: the template starts the redirect flow with
   `idp_hint=authentik`; the user returns to the service. No credentials touch the service.
8. The template is theme-able per service (logo, product name, accent) but MUST keep: the domain
   shown in the address bar = the service, a visible "Signed in with Noovoleum" mark, no
   remember-password checkbox (session lifetime is the server's), and the error texts from §9.

## 6. Session renewal and logout (unchanged from the published guide, now normative)

1. Refresh tokens are opaque, rotate on every use, 30-day idle lifetime, absolute lifetime 90 days.
2. Reuse after the 10 s grace window revokes the whole token family (`sid`).
3. Refresh is lazy (< 60 s left, or after a 401) and single-flight per app session.
4. Role, permission, ceiling, parent and membership changes are visible at the next refresh
   (≤ access-token lifetime). Actions that need instant cut-off call
   `POST {issuer}/oauth2/introspect` (RFC 7662) or subscribe to §8 events.
5. Logout: revoke refresh token (RFC 7009), drop app session, then front-channel
   `end-session` or back-channel logout (`sid` in the logout token) for other services.
6. Admin "sign out everywhere" / user deactivation revokes all families of the user and emits
   `session.revoked` events.

## 7. App registration (`PUT /v1/apps/{app}`)

```json
{
  "audience": "https://dashboard.noovoleum.com",
  "display_name": "Dashboard",
  "permissions": {
    "box":     { "actions": ["read", "command"], "description": "UCO boxes" },
    "station": { "actions": ["read", "restrict"] }
  },
  "include_empty_orgs": false
}
```

1. Desired-state replace, idempotent. Same body twice = no change, no audit row.
2. Authenticated by the app's own `client_credentials` token with scope `apps:register:{app}`
   (per-app credential; the v0 shared bearer token is removed before production).
3. Removing a permission: tokens drop it at the next refresh; roles keep the stale entry
   (shown as stale in the console) so re-adding restores grants. A registration that removes a
   permission granted to > 0 roles MUST pass `"confirm_removals": ["box:command"]` or get 409.
4. The audience MUST be an https URL (http only for `localhost` in non-production servers).
5. Response: the full registered catalog + `etag`. `If-Match` supported for CI races.

## 8. Events (outbound webhooks, additive)

Signed with HMAC-SHA256 per subscription (`Noov-Signature: t=…,v1=…`), at-least-once, ordered per
`subject`, each with a unique `id` for dedup. v1 event types: `membership.added`, `membership.removed`,
`role.updated`, `org.ceiling.updated`, `org.reparented`, `session.revoked`, `user.deactivated`.
Consumers MUST ignore unknown types.

## 9. Errors

- `/v1/*`: RFC 9457 problem details, `application/problem+json`:
  `{ "type": "https://auth.noovoleum.com/problems/<code>", "title", "status", "code", "detail" }`.
  `code` is stable (`unauthorized`, `forbidden`, `invalid_request`, `conflict`, `rate_limited`, …).
- OAuth endpoints: RFC 6749 `{ "error", "error_description" }`.
- Login template messages are fixed strings keyed by `code` (no account-existence oracle:
  wrong email and wrong password give the same text).

## 10. Consumer obligations (what the packages implement)

1. Verify tokens locally (JWKS cached; refetch on unknown `kid` at most once per 60 s).
2. `can(claims, orgId, "app:resource:action")` — exact string match against
   `orgs[i].permissions`; no wildcards in tokens.
3. Scope every data query by the org id the request acts for, taken from a request parameter and
   validated against `orgs[].id` — never "the user's first org".
4. Hierarchy checks use `path` (`isWithin(claims, orgId, ancestorId)`).
5. Keep tokens server-side (BFF). Browser-only SPAs are not supported clients.

## 11. Open questions (for review)

- Q1: Should membership inheritance down the org tree be in v1 (opt-in per role) or deferred?
- Q2: Is 6 KiB the right overflow threshold, and is `GET /v1/me/orgs` the right fallback?
- Q3: Do we need per-resource-instance scoping (one site within an org) in the token, or is that
  the consuming app's own data (recommended: the app's own data, keyed by org/unit ids)?
- Q4: Embedded login relays passwords through the service BFF. Accept for first-party, or require
  the hosted redirect page and only theme it to look embedded?
