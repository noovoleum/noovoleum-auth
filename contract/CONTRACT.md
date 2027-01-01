# noovoleum-auth contract v1 (DRAFT R1)

Status: DRAFT R1.8 (lexical integer rule, R-clients-delta MINOR-D1). Previously R1.7 (decisions credential + replica race, from R-clients). Previously R1.6 (app onboarding + integration library §8.0, §8.6). Previously R1.5 (claim table + facts audience + wire types, from CLIENTS-Q1..Q3). Previously R1.4 (R4 narrow-delta findings applied; review loop closed, remaining items are spike-proven per §15). It folds in the four R1 reviews (security, evolution, consumers, console); Appendix A
shows where each finding went. It becomes normative once tagged `contract-v1.0.0`, and the tag is gated
on §15. Keywords per RFC 2119.
Companion: `CONSOLE.md` (system console). §11 replaces `REGISTRATION.md`.

## 0. Decisions (user-ratified)

| # | Decision |
|---|---|
| D1 | Own repo `noovoleum/noovoleum-auth`. Packages ship on GitHub Packages: npm `@noovoleum/auth`, Go `github.com/noovoleum/noovoleum-auth/clients/go`. |
| D2 | First production consumers: dashboard.noovoleum.com and traceability, then warden. |
| D3 | Tokens carry each org's parent id and ancestry. |
| D4 | **Login option B.** One shared login template, served by noovoleum-auth itself under each service's own domain: the ingress routes `{service}/auth/*` to noovoleum-auth. Service code never sees credentials. One sign-in works across `*.noovoleum.com`. |
| D5 | ucoapp end users stay in ucollect-backend-go. |
| D6 | An account grants nothing; app access comes only through org membership (§11). |

## 1. Versioning and compatibility

1. **Additive-only within a major.** v1 may add claims, fields, endpoints, error codes, enum values,
   actions and org kinds. It MUST NOT remove, rename, retype or change the meaning of anything.
2. **Unknown data.** Consumers MUST ignore unknown *non-critical* fields, claims and event types.
   Unknown values MUST NEVER grant access:
   - an unknown permission grants nothing;
   - an unknown org `kind` grants no kind-based privilege;
   - an org entry with an unknown `scope` grants nothing (it is ignored for authorization);
   - unknown `status` → not active; unknown registration policy → `closed`.

   Missing, `null` or wrong-type required fields, and JSON objects with duplicate member names,
   invalidate the whole token or response (fail closed). The §15 schemas name the fail-closed
   reading of every enum.
3. **Critical claims.** A token MAY carry `nv_crit`: an array of claim names, like JWS `crit`. A consumer
   MUST reject a token that lists a claim it does not implement. v1 defines `act` and `cnf` as critical
   whenever present. New semantics that restrict or extend authority MUST arrive as critical claims,
   never as silently ignorable ones.
4. **Version claim.** `nv` = `"1"`. An unsupported major → 401, and the consumer logs it.
5. **Majors are opt-in per client.** Each OAuth client records the contract majors it supports, and the
   server never silently switches a client. Retiring a major requires published dates, named client
   owners, and either observed migration or explicit disabling of unmigrated clients. 90 days is a
   minimum.
6. HTTP APIs are path-versioned (`/v1`). Deprecations are announced with `Deprecation` and `Sunset`
   headers and in the CHANGELOG.
7. Packages follow their own semver and declare which wire majors they support. A package API break
   does not force a wire major, and a wire major does not force a package major.

## 2. Identifiers and grammar

| Thing | Rule |
|---|---|
| User id (`sub`), org id, client id | Opaque ASCII, 1–64 bytes, `[A-Za-z0-9_-]`. Never reused. Compared byte-for-byte; never trimmed, case-folded or parsed. Consumers key users by `sub`, never by email. |
| Org slug | `^[a-z0-9][a-z0-9-]{1,62}$`. MAY change (instance admins only); an organization keeps every slug it has had, so an old link still opens it and no other organization can take one. For display and URLs only; **never** an authorization or data key. |
| App id | `^[a-z][a-z0-9_-]{1,31}$`. Never reassigned, even after deletion. |
| Action | `^[a-z][a-z0-9_-]{0,31}$` |
| Resource | One or more dot-separated segments, each `^[a-z][a-z0-9_-]{0,31}$` (`box`, `box.firmware`, `admin.menus`). Dots are a namespace only, never a wildcard. |
| Permission | Exactly `app:resource:action`, ≤ 128 bytes, matched exactly and case-sensitively. Tokens contain exact strings only (no `*`). A permission string never changes meaning; a new meaning needs a new string. |
| Role name | `^[a-z][a-z0-9_-]{0,63}$` (no commas). For display and audit only; never authority. |

Reserved app ids: `auth`, `platform`, `system`. Their permissions can be held only in the platform
org; no other org's ceiling may contain them.

## 3. Organisations

1. **Tree.**
   - `parent_id` is `null` (root) or an existing, non-deleted org.
   - Depth: the root is 0; the cap is 8.
   - `path` lists ids root-first, all distinct, ending with the org itself. Its second-to-last id
     equals `parent_id`.
2. **Who writes it.** `parent_id`, `kind` and `status` are writable only through the platform API
   (Better Auth schema `input: false`). Org-owner endpoints cannot change them.
3. **Re-parenting** is atomic. It validates the whole resulting subtree (depth, cycles) even under
   concurrent writes, and on failure nothing changes. It never creates or removes memberships.
   Deleting an org that has children is rejected. Every token and org-list snapshot uses one
   consistent revision of the tree.
4. **Org attributes.**
   - **Kind:** `platform` | `partner` | `pool` | `self_serve` | `unit`.
   - **Status:** `active` | `pending_review` | `suspended`. An org contributes permissions only if it
     **and every org on its `path`** are `active`. Suspending or soft-deleting an org therefore
     suspends its whole subtree, without rewriting the descendants' stored status.
   - **Origin:** `admin` | `self_serve` | `invite`. For audit and display only.
5. **Effective permissions** of a membership for audience app X =
   (union of its roles' grants) ∩ (X's registered catalog) ∩ (every ceiling on the org's `path`),
   minus everything when an **org-access revocation** exists for (user, org, app). An org admin writes
   that record ("revoke this org's app access") and lifts it by deleting it; both are audited. Token
   `orgs[]` (§4.3.2), `/v1/me/orgs`, `/v1/decisions` and refresh all apply this rule.
   - An absent or empty ceiling grants **nothing**. The only stored wildcards are `*:*` and `<app>:*`.
     They are expanded against the current catalog at evaluation and never include reserved apps
     outside the platform org.
   - **Templates** are named sets of app permissions linked to single members. The console calls the
     platform org's templates **app roles**. They add to the role
     grants above and never carry `auth:*`, `platform:*` or `system:*`. In the platform org they are
     the only source of app permissions and carry no `sso:*` either. That limit is applied both when
     a template is saved and when access is computed. The org's ceiling still applies: a fresh
     installation allows it only the platform owner's `auth:` permissions, so an app is allowed there first.
   - A platform org entry in a token lists in `roles` only what effectively grants something in that audience's app,
     so an app never learns which `platform_*` roles a person holds.
   - There are no deny rules in v1.
6. **Roles.**
   - A member can hold several roles; what they may do is all of them together. One change names the roles
     it adds and removes. Nobody changes their own, and only an owner adds, changes or removes
     an owner. The provider's member, invitation and role writes still require an active owner or admin.
   - In an active non-platform organization, active members can also hold local permissions through custom
     roles. `member:create` adds an existing account, `member:update` changes its roles and `member:delete`
     removes it. `organization:update` changes the name and picture, not the slug. `audit:read` gives the
     organization view of its audit log (including the subtree), not export. `ac:read` permits listing roles
     through the provider and counts as held by every member for delegation. None of these or the following
     `ac` permissions passes to descendants or app tokens. SSO permissions remain catalog grants (§3.5).
   - `PUT /v1/engine/orgs/:org/roles/:role` takes `{permission, was}`. Both fields are required maps of
     resources to lists of actions, except `was: null` means create (`ac:create`). Otherwise `ac:update`
     replaces the grants only if the previous sets match (`409 role_changed`). Empty lists and duplicates
     do not count. Returns `{id}`. No rename. `DELETE` at the same path takes `ac:delete` and returns `{ok:true}`.
     A missing target returns 404. A member or pending invitation carrying the name blocks creation or deletion
     (`409 role_name_in_use` or `role_in_use`). Creation rejects existing names and a 101st role (`409 role_exists`
     or `too_many_roles`). These are same-origin session writes. Invitations, teams and organization deletion
     are not delegable. App grants must be registered, grantable here and within every ceiling on the path.
   - Delegates other than owners and admins cannot change themselves, owners or admins, grant those roles,
     or grant or change a role scoped to descendants. They must hold **all** grants given or changed, including
     the old grants and the affected member's linked app roles, even grants currently outside the ceiling.
     Only effective permissions in this organization count, including linked app roles and both scopes here.
     Instance managers retain their separate authority.
   - Migration 17 adds a unique index on organization and role name. Resolve duplicate names before migration;
     the migration stops rather than choosing a row. Version 16 servers accept this schema and can still write
     unique names. Complete the rollout before delegating access; old servers do not enforce the new rules.
   - Platform roles (CONSOLE §0) are `platform_owner`, `platform_admin`, `platform_security`,
     `platform_auditor` and `platform_support`. They are not Better Auth predefined roles. The
     `platform_` prefix is reserved: role creation, rename, member assignment and invitation
     create/accept reject it in every org except the platform org, at the shared write boundary.
     Only an account with a verified address on a listed domain can hold or use one (CONSOLE §0.4).
     Role names outside the §2 grammar are rejected before Better Auth case-folds them.
   - Tenant roles `owner` / `admin` / `member` stay tenant-only and carry no reserved-app permission.
     A plain `member` of the platform org holds nothing until a template is linked (§3.5),
     and cannot list the other members: only holders of a platform role can.

   - Schema 18 adds `mcp_limit`. Organization owners and admins, or instance staff with `auth:org:manage`
     (only the latter on the platform), may restrict agent actions, never grant permissions or waive confirmation.
     See `designs/mcp-gateway.md` P19–P21. Finish rollout before setting limits: schema 17 servers still run but ignore them.

## 4. Access tokens (users)

### 4.1 Format and verification
Access tokens are JWTs with header `typ: at+jwt` and `alg` **ES256**, the v1 default. A server MAY add
EdDSA, but only for clients that opt in.

Consumers MUST check, in order:
1. `typ`
2. `alg` is in the accepted set and equals the JWK's `alg`
3. the key, selected by `kid`
4. the signature
5. `iss` equals the configured issuer exactly
6. their own audience is in `aud`
7. `exp` and `nbf`, with ≤ 30 s leeway
8. `nv`
9. `nv_crit`

Lifetime is 300 s. Consumers use `exp`, never a constant.

### 4.2 Issuer and keys
- **Production issuer:** `https://auth.noovoleum.com/api/auth`. It is one value, whichever domain served
  the login page.
- **Discovery:** at `{issuer}/.well-known/openid-configuration` and at the origin-root alias.
- **JWKS:** at `{issuer}/jwks`.
- Consumers pin `iss` from their own config, never from the token.
- **Key rotation:** at least every 90 days. A new key is published ≥ 24 h before first use; old keys
  stay published ≥ max token lifetime + 24 h. Implementation (no fork):
  - **Publication:** our own route serves `{issuer}/jwks` from our key table: every retained public
    key, including ones not yet in use. The jwt plugin's `jwks.remoteUrl` points at this route (which
    disables the built-in JWKS endpoint), and `keyPairConfig.alg = ID_TOKEN_ALG` (default `"ES256"`). The provider verifies its
    own tokens and logout hints against the same URL.
  - **Signing:** the custom signer (`jwt.jwt.sign`, BA plugins/jwt/sign.mjs:24–25; it requires
    `remoteUrl`) picks the newest key with `not_before ≤ now`, keeps `typ`, issuer and payload
    unchanged, and fails closed if no key is eligible.
  - Automatic rotation and fallback minting are disabled; bootstrap provisions one eligible key.
    "Rotate key" publishes a new key with `not_before = now + 24 h`. A console request is only an audited pending
    intention; an operator materialises it with `cli key rotate --requests`, or publishes directly with
    `cli key rotate`. The runtime database role can insert and read requests but can never update them or write keys.
  - **Per-profile signing (OIDC-PARITY §2.1):** the signer picks the alg from the token profile, never from a
    caller hint. Access (`at+jwt`) and invalidation tokens always use the newest eligible ES256 key; ID and
    logout tokens use the newest eligible key of `ID_TOKEN_ALG` (`ES256` default, or `RS256`), which is also
    `keyPairConfig.alg`. No eligible key of the required alg fails closed; another alg is never substituted.
    RSA keys live in `signing_key_rsa`, JWKS serves both tables, `cli key rotate --alg RS256` or a processed RS256 rotation request rotates them, and
    bootstrap publishes one RSA key 24 h ahead. `ID_TOKEN_ALG=RS256` refuses to boot without an eligible RSA key.
  - Spike-proven before freeze (§15).

### 4.3 Claims
```json
{
  "iss": "https://auth.noovoleum.com/api/auth",
  "aud": ["https://dashboard.noovoleum.com", "https://auth.noovoleum.com/api/auth/oauth2/userinfo"],
  "sub": "u_8f2c", "azp": "c_dashboard", "client_id": "c_dashboard",
  "iat": 1762140000, "exp": 1762140300, "jti": "t_91a", "auth_time": 1762139000,
  "nv": "1", "sid": "s_41a",
  "email": "staff@nusantara.co.id", "email_verified": true, "name": "Siti A.",
  "orgs": [
    { "id": "o_agr", "slug": "nusantara", "name": "Nusantara", "kind": "partner",
      "parent_id": "o_noov", "path": ["o_noov", "o_agr"], "scope": "org",
      "roles": ["site_manager"],
      "permissions": ["dashboard:box:read", "dashboard:station:restrict"] }
  ]
}
```
1. `aud` is a string or an array. It names exactly one application resource; the OIDC userinfo audience
   MAY also be present. `permissions` belong only to that application. Audiences are absolute HTTPS
   URIs compared byte-for-byte, with no URL normalization. A request naming more than one
   non-userinfo resource is rejected before authorization and before exchange.
2. `orgs[]` lists every `active` org where the user's membership has ≥ 1 effective permission for the
   audience. Entries are sorted by `id`; each `permissions` list is sorted and de-duplicated.
3. `roles` is an array, for display only. **Authorize on `permissions` only.**
4. There is no `platform_admin` claim. Platform-wide powers are ordinary permissions held in the root
   org with `scope: "subtree"` (e.g. `dashboard:org:read` in `noovoleum`).
5. **ID token:** the OIDC Core required and conditional claims, plus `email`, `email_verified`, `name`,
   `sid` and `auth_time`. It never carries `orgs`, roles or permissions. The provider's standard ID-token
   builder is used unchanged; it emits `sid` only for clients with end-session or back-channel logout
   configured (OP:1581, 1594), so **every first-party client registers a back-channel logout URI**.
6. **Impersonation:** v1 servers refuse OAuth issuance from impersonation sessions. If it is ever
   enabled, tokens MUST carry `act: {"sub": <admin sub>}` and list `act` in `nv_crit`.

### 4.3a Claim table (normative; CLIENTS-Q1)
| Claim | User access token | Machine token | Type |
|---|---|---|---|
| `iss`, `sub`, `jti`, `nv` | required | required | non-empty string |
| `aud` | required | required | string, or non-empty array of strings |
| `client_id`, `azp` | required, equal | required, equal (= `sub`) | non-empty string |
| `iat`, `exp` | required | required | integer seconds |
| `nbf`, `auth_time` | optional | optional (`auth_time` absent) | integer seconds |
| `orgs` | required (may be `[]`) | **forbidden** | array of §4.3 org entries |
| `orgs_overflow` | optional | forbidden | boolean |
| `sid` | optional | forbidden | non-empty string |
| `email`, `name` | optional | forbidden | string |
| `email_verified` | optional | forbidden | boolean |
| `scope` | optional | required | space-separated string |
| `act`, `cnf` | optional, critical (§1.3) | optional, critical | object |
| `nv_crit` | optional | optional | array of strings |

"Integer" means a JSON number whose literal matches `-?(0|[1-9][0-9]*)` (no fraction, no exponent, no
leading zeros) and lies within ±(2^53−1). `1.0`, `1e3` and `01` are not integers and invalidate the token.

Org entry: `id`, `slug`, `name`, `kind`, `path`, `scope`, `roles`, `permissions` are required;
`parent_id` is required and is a string or `null`. An optional claim that is present but `null` or of
the wrong type invalidates the token, exactly as a required one does. Unknown non-critical claims are
ignored (§1.2).

### 4.4 Scope across the org tree (staff access to child orgs)
Each org entry has a `scope`:
- `org`: this org only.
- `subtree`: this org and all its descendants.

The scope comes from the role's `applies_to_descendants` flag. It is off by default, and only platform
admins can set it, on roles in `platform` or `partner` orgs. If a membership mixes both kinds of role,
the token carries two entries for the same org id: one `org`, one `subtree`. There is at most one
entry per `(id, scope)`, sorted by `(id, scope)` with `org` before `subtree`. Consumers evaluate each
entry independently and never merge entries.

A consumer authorizes "permission P on org X" iff:
- some entry has `id == X` and contains P; **or**
- some entry with `scope: "subtree"` contains P, its `id` is in X's path, **and** X and every org on
  X's path are `active` and P is within X's effective ceiling (every ceiling on X's path).

For the subtree case the consumer needs X's facts. They come from `GET /v1/orgs/{id}` (bearer token,
audience-bound), which returns `{ id, audience, path, status, eligible, ceiling, revision, expires_at }`:
- `audience` is the application resource the facts were computed for. `can()` rejects facts whose
  `audience` is not the verified token's application audience (CLIENTS-Q2).
- `eligible` is true only if X and every org on its path are `active` and not deleted, all computed
  from one revision. `status` is X's own stored status, for display only.
- `ceiling` is the effective intersection of every ceiling on X's path, limited to this audience.
- Cache it no longer than `expires_at` (≤ 300 s).
- **Visibility (CONFORMANCE-Q1, ratified):** a valid audience-bound user bearer may read X's facts
  only if its subject has a **current server-side membership** in X or an ancestor on X's current
  path. Visibility never comes from token-embedded entries, effective permissions or eligibility;
  the same rule applies to overflow tokens. Ancestor suspension retains visibility and returns
  `eligible: false` with an empty `ceiling` (X's own `status` remains unchanged). Removed membership,
  unrelated trees and missing/deleted targets return 404. Visibility grants no action permission.
  Membership, ancestry, eligibility and ceiling are read from one consistent snapshot/revision.

The packages expose `can(orgSet, X, P, orgFacts)`, which requires `eligible`, P within `ceiling`, and
unexpired facts for this audience. It fails closed if the facts are missing or expired, and it never
falls back to "the user's first org". The server computes ancestor eligibility once per snapshot over
the bounded-depth ancestor set, not with one query per membership.

**Wire types (CLIENTS-Q3).** Every `revision` (org facts, `/v1/me/orgs`, `/v1/decisions`) is a
non-empty opaque string. Every `expires_at` is integer Unix seconds. `next_cursor` is `null` or a
non-empty opaque string. Consumers reject expired facts or pages, discard an org-list walk at
`min(token.exp, every page's expires_at)`, and cache the resolved set no longer than that bound.

### 4.5 Size budget
The complete signed compact JWT MUST be ≤ 6144 bytes. If `orgs` would exceed that, the server emits
`"orgs": []` and `"orgs_overflow": true`. Consumers then resolve the orgs through `GET /v1/me/orgs`:
- Auth is the bearer token; the audience comes from the token, and there is no `aud` parameter.
- Response: `{ items, next_cursor, revision, expires_at }`, in a stable order, page size ≤ 200. Each item
  is exactly a §4.3 org entry.
- `next_cursor` encodes the snapshot `revision`. Every page of one walk carries the same `revision`;
  otherwise the server returns 409 `snapshot_expired` and the client restarts. A walk that does not
  finish before the token's `exp` is discarded.
- The list is complete only when `next_cursor` is null. Cache it no longer than the token's `exp`.
- Errors fail closed.
- Packages expose `resolveOrgs(token) → OrgSet` and `can(OrgSet, X, P, orgFacts)`. With
  `orgs_overflow: true`, `can` over the raw claims fails closed.
- If a token with `orgs: []` still exceeds the budget, issuance fails with `server_error` and an alert.
  Other claims are never truncated.

## 5. Machine tokens (client_credentials)
- `sub` = `client_id` = `azp`.
- `scope` = a space-joined subset of the client's registered machine scopes.
- `nv`, `iss`, `aud`, `exp` as in §4.1; header `typ: at+jwt`; lifetime ≤ 600 s.
- **No** `orgs`, `email` or `sid`. Machine tokens never imply membership.
- Consumers that need per-tenant rules key their own tables by `sub` (traceability's `api_credentials`
  pattern).
- Scope grammar: `^[a-z][a-z0-9_.:-]{0,63}$`, independent of the permission grammar.
- Requests MUST send `resource=<audience>`. A request without it is rejected with `invalid_target`,
  never answered with an opaque token.

## 6. Login (option B)

### 6.1 Routing
- Each service routes `https://{service}/auth/*` to noovoleum-auth **at its ingress** (a Traefik or
  Cloudflare rule with the anchored path `^/auth(/|$)`), not through application code. The service
  never logs or traces bodies on that route.
- noovoleum-auth serves the login template and Better Auth on that path for allow-listed hosts
  (`baseURL.allowedHosts`). The token issuer stays the single value in §4.2.
- Session cookie: `__Secure-`, `HttpOnly`, `SameSite=Lax`, `Domain=noovoleum.com`, so one sign-in covers
  every `*.noovoleum.com` service.
- Hosts outside `noovoleum.com` (e.g. a partner-branded domain) use the standard redirect to
  `auth.noovoleum.com`. Nothing else differs.
- Passkeys use WebAuthn RP ID `noovoleum.com`, so one passkey works on every service. Verification
  checks the RP ID **and** that the origin is one of the exact allow-listed HTTPS service origins;
  other origins use the canonical redirect.

### 6.1a Server configuration (normative, so two implementers build the same thing)
| Setting | Value |
|---|---|
| `jwt.jwt.issuer` | pinned to the §4.2 issuer (never derived from the request) |
| `basePath` | `/api/auth` on the canonical host |
| Service alias | ingress rewrites `{service}/auth/*` → noovoleum-auth `/api/auth/*` (API) and `/auth/ui/*` (template); exact host allow-list, HTTPS only; `Host` is trusted only from the edge |
| Login / consent / onboarding / reset pages | all under `/auth/ui/` (e.g. `/auth/ui/sign-in`), so they stay on the service domain; signed `oauth_query` is carried across every factor step and continuation |
| Token, userinfo, discovery, JWKS | **canonical host only** (`auth.noovoleum.com`). BFFs call them server-to-server, so the userinfo audience is always the canonical one |
| Cookies | `crossSubDomainCookies: { enabled: true, domain: "noovoleum.com" }`, `__Secure-` prefix, `Secure`, `HttpOnly`, `SameSite=Lax` |

Release vector: sign in on service A, authorize and refresh on service B, use one passkey on both;
the issuer is identical everywhere.

### 6.2 Flow
- Authorization code + PKCE (S256), started by the service BFF.
- `redirect_uri` is on the service's own domain; `resource` is the service audience.
- Because the login page sits on the same domain, the user never leaves it.
- Template steps: password, TOTP, passkey, email OTP, password reset, staff SSO (one button →
  `idp=authentik`, or the configured staff IdP, e.g. `zitadel` in dev), and consent. First-party clients skip consent.
- **Forced re-authentication** (OIDC-PARITY §2.2). `prompt=login`, `max_age=0`, or a `max_age` the current
  session does not satisfy needs a fresh **local** sign-in made after the request: an email code, a user-verified
  passkey, or a password with a second factor when enrolled (a trusted device does not count). Federated sign-in
  (Google, Microsoft, or staff SSO) cannot satisfy it: the request returns `error=login_required` and no code, as does
  `prompt=none` when a sign-in would be needed. A positive `max_age` is
  rechecked when consent is accepted and when the code is issued, so a session that ages past it on the consent page
  also gets `login_required` and stores no consent. (Residual: the Accept check and the provider's consent write are not
  atomic; a bound that runs out in the milliseconds between them stores the consent, and the code is still refused.)
  `auth_time` is the local session's creation time. Authorize
  refuses a repeated `client_id`, `redirect_uri`, `state` or `code_challenge` (`invalid_request`), any
  `response_mode` other than `query`, and a POST body that is not `application/x-www-form-urlencoded` (HTTP 400 at
  Auth). The sign-in page's **Back to the app** (`GET /v1/sign-in/cancel?<signed request>`) returns
  `error=login_required` to the registered callback only for a valid signed request.
- **Consent page (OIDC-PARITY §2.5).** When a client needs consent, the provider redirects to `/consent?<signed offer>`.
  The page reads `GET /v1/consent-context?<signed offer>`: the server verifies the offer's signature and expiry and
  needs a live session (401 without one, problem+json 400 for an expired, tampered or unsigned offer). It returns only
  server-held facts: the client name, the exact redirect host, the requested scopes in fixed plain words (signed
  `claims.userinfo` names map onto the same rows), the target app's display name, the signed-in user and an account
  `binding`. An offer that is no longer eligible (callback removed, client disabled, no app access) gets no facts. Allow
  and Deny POST `{accept, oauth_query}` to `/api/auth/oauth2/consent` with `x-noov-consent-user: <binding>` (a switched
  account gets 409 `account_changed` and the page reloads; native callers that omit the header keep the provider's
  contract, still bound to the session and the signed offer) and follow the returned `url`. Stored consent is reused;
  `prompt=consent` always shows the page. Accept is audited as
  `oauth.consent` on the `oauthConsent` row; deny writes one `oauth.consent.denied` attempt row. P1 serves the context
  on the canonical host only; the alias-host page moves with the `/auth/ui/*` template.
- The template is themed per client (logo, product name, accent) from client metadata, and is served
  only on allow-listed Noovoleum hosts.

### 6.3 Protections
- Rate limits live in shared storage, keyed by account, by IP, and globally per client. They use
  progressive delay or a Turnstile challenge, never a hard lockout. An unknown email and a wrong
  password get the same response.
- Login and sign-up POSTs check `Origin` / `Sec-Fetch-Site: same-origin`. The session id is rotated on
  login.
- BFFs authenticate to the token endpoint with `private_key_jwt` (first-party clients) or
  `client_secret_basic`.

## 7. Sessions, refresh, revocation

1. **Lifetimes.** Refresh tokens are opaque and rotate on every use. They have a 30-day sliding idle
   lifetime and a **90-day absolute** lifetime, measured from the original `authTime` that the provider
   already carries through every rotation (OP:2359). The `/oauth2/token` hook refuses refresh when
   `authTime` is older than 90 days, or missing. Vectors gate the release, including a concurrent
   reuse-versus-revoke race.
2. **Reuse.** Presenting an already-rotated refresh token (after a 10 s grace) revokes **all refresh
   tokens of that user for that client**. `sid` is the browser session id, not a token-family id.
   For a client without a secret, which runs on many computers under one client ID, it revokes only the tokens of the
   sign-in it came from, on `/oauth2/token` and `/oauth2/revoke` alike. When that sign-in is not known, the wide rule
   applies. Another client that presents it revokes nothing.
3. **Revocation.** The token endpoint MUST refuse `refresh_token` grants (`invalid_grant`), whatever
   `offline_access` says, when:
   - the user is banned or deactivated, or
   - the session the grant came from has ended (logout, sign-out-everywhere, expiry, admin revoke).
     One exception: an agent that a person connected to use their apps outlives a logout and the expiry. It ends with
     sign-out-everywhere, with an end of that one session, and by Disconnect (`designs/mcp-gateway.md` rule 18).

   Ending a session revokes its refresh tokens. Introspection returns `active:false` in those cases.
4. **Permission changes and sensitive actions.** Authorization changes reach tokens at the next refresh
   (≤ 300 s). **Introspection is not an authorization check.** Sensitive actions (firmware deploy, box
   command, dispatch, approvals) MUST call `POST /v1/decisions`:
   - authenticated with the calling app's **machine token** (§5) whose `aud` is exactly
     `https://auth.noovoleum.com/v1/decisions` and whose `scope` contains `decisions`; the body carries
     the **user's current access token** plus `{org, permission}` (no free-form `sub`);
   - machine tokens are cached per resource until `exp − 30 s`; one token is never sent to another
     resource;
   - the server verifies that the token was issued to this client, that its `sid` session is still
     live, that the user is not banned, that no `act` is present, and that the §11.2 guard holds;
     then it evaluates P on `org` with current data;
   - response `{allow, revision}`; an outage or error means deny.
5. **Logout.** The service:
   1. drops its own session;
   2. revokes its refresh token (RFC 7009);
   3. calls `POST /v1/sessions/{sid}/end` (client-authenticated). The server accepts it only if this
      client holds a grant (refresh token or recent ID token) bound to that `sid`; otherwise → 403.

   That ends the shared session, fires back-channel logout to other clients holding that `sid`, and
   triggers rule 3.

## 8. App registration

### 8.0 Onboarding a new app
1. An instance admin creates the app in the console (page 7) or with `cli app create <app> --audience <url>`.
   This creates the app id, its API audience, and one confidential OAuth client bound to it, with
   machine scopes `apps:register` and `decisions`. The secret is shown once. An instance admin may
   change the API audience later from the Applications page (under step-up); changing it re-points
   the app's client binding, drops old-audience bindings for its agent clients (which must be
   re-provisioned), and leaves already-minted access tokens valid until they expire (default 5 min).
2. The app's operator stores the credential as deployment secrets (§8.6). Nothing else is configured
   by hand: the app pushes its own permission list on deploy.
3. Secret rotation: a client can hold two active secrets, so the new one is deployed before the old one
   is revoked (console "rotate secret", step-up).

### 8.1 Registration API
`PUT /v1/apps/{app}`, body
`{ manifest_version, display_name, permissions: { "<resource>": { actions[], description? } } }`.
`GET /v1/apps/{app}` returns the stored body plus its `ETag`.
`GET /v1/apps` (session-authenticated console catalog) returns each app's active `permissions`,
optional `displayName` (override or manifest `display_name`), and `descriptions` (one published
description per active resource, keyed by `<resource>`).

1. **Auth.** A machine token with scope `apps:register` and audience `https://auth.noovoleum.com/v1/apps`
   (audiences are derived from the configured issuer origin, never hardcoded).
   The server authorizes by the client's own app binding (`azp` ↔ `{app}`), so app A can never
   register app B. Tokens carrying `orgs` or `sid` are rejected.
2. **Audience.** An instance admin sets `audience` when the app is created and may later change it
   on the Applications page (re-pointing the app's client binding and dropping old-audience bindings
   for its agent clients; already-minted access tokens stay valid until they expire (default 5 min). The
   audience is not part of the PUT body.
   Every `PATCH` on an application validates the static body shape after the `auth:app:manage` capability
   check and before step-up, so a malformed request never debits the shared step-up attempt counter: those
   refusals answer `400` (`invalid_request`, `invalid_url`, `invalid_redirects`, `invalid_audience`,
   `invalid_display_name`, `invalid_scopes`, `unsafe_registry`) and consume no proof.
   Creating or changing a client/app binding MUST validate that the app's audience is exactly the
   client's linked OAuth resource and that the binding is unique; mismatches fail before activation.
3. **Concurrency.**
   - Create with `If-None-Match: *`.
   - Updates require `If-Match`: missing → 428, mismatch → 412. A leading `W/` is ignored, because a proxy that
     compresses the answer adds it.
   - Arrays are normalized (sorted, de-duplicated). The same normalized state keeps the same ETag and
     writes no audit row.
   - **Rolling deploys.** `manifest_version` is a non-negative integer (≤ 2^53−1), compared
     numerically (9 < 10). The version and the ETag update atomically, and a version-only advance does
     change the ETag. A PUT
     with a lower version than the stored one → 409 `stale_manifest`, and nothing changes. An equal
     version with different content → 409 `manifest_conflict`. So old pods can never undo new ones,
     and a boot-time conflict is logged, never fatal.
   - Omitted optional fields keep their stored values.
   - Concurrent replicas: on 412 the client re-reads and retries (≤ 5 times, with jitter). If the stored
     manifest already equals its own normalized manifest, or carries a higher `manifest_version`, that is
     success.
4. **Removing and restoring permissions.**
   - Removing a permission tombstones it: tokens drop it at the next refresh, and role grants are kept
     but inert.
   - Removing a permission that roles still grant requires `confirm_removals: ["app:res:act", …]`;
     otherwise → 409 `removal_unconfirmed`, listing the affected permissions.
   - Re-adding a tombstoned permission requires `confirm_restores` (otherwise 409
     `restore_unconfirmed`) and is audited.

### 8.2 App directory
`GET /v1/apps/{app}/directory` returns one complete snapshot of the app's roles and people in the
platform organization. Off by default. An operator runs `cli app directory <app> on|off` to change
that app's machine scopes. Request `directory:read` explicitly with `client_credentials` and resource
`{origin}/v1/apps`; omitting the scope requests all the client's machine scopes.

- `app`, `organization: { id, name }`, `revision` (decimal string, as in `/v1/engine/changes`).
- `roles: [{ id, name, permissions }]`: every app role that gives at least one current permission in
  this app, including unassigned roles. Only published permissions allowed by the platform and the
  organization count. The ID is a UUID, not the word used in tokens. Renaming preserves the ID;
  deleting and recreating a role does not.
- `members: [{ id, user_id, name, email, roles }]`: active members holding at least one listed role.
  `roles` contains IDs from this response. `id` identifies the membership, not the account. Leaving
  and rejoining gives a new ID. Suspension and soft deletion hide a member without changing the ID.

Auth checks the client, binding and current scope in the same snapshot. A missing or invalid machine
access token, missing token scope or disabled client gives 401. A different app, a revoked grant or
`auth` itself gives 403. No published permissions gives 409 `app_not_published`; an unavailable or
inactive platform organization gives 409 `organization_not_active`. Failed reads give 503. No caching
(`Cache-Control: no-store`), pagination or partial success.

Only apply a complete 200 response for the expected app and organization. A valid list can be empty
when no active member holds an effective role. Compare revisions numerically, not as strings; apply
equal revisions too, since a suspension can expire without a write. Serialize reads and reconcile
after a database restore before resuming synchronization.

### 8.6 Integration library (app side)
Both packages ship the same integration entry point, configured only from the environment:

| Variable | Meaning |
|---|---|
| `NOOV_AUTH_ISSUER` | the §4.2 issuer |
| `NOOV_AUTH_APP` | the app id |
| `NOOV_AUTH_CLIENT_ID` | the app's client id |
| `NOOV_AUTH_CLIENT_SECRET` | its secret (or `NOOV_AUTH_CLIENT_KEY` for `private_key_jwt`) |

- TS: `NoovAuth.fromEnv()`; Go: `noovauth.FromEnv()`. Missing variables are a startup error.
- `registerPermissions(manifest)` gets a machine token (`client_credentials`, `resource` =
  registration audience), then `GET` + conditional `PUT` per §8.1 item 3. It is idempotent, so it can run on every
  boot or as a deploy step. `stale_manifest` (an older pod) is logged and ignored; any other error fails
  the deploy step, but never the running app.
- The same client also verifies user tokens and calls `/v1/decisions`, so an app has exactly one
  credential for everything noovoleum-auth does for it.
- **Future (billing, usage, plans):** these arrive as new machine scopes on the same client and new
  `/v1` endpoints. They are additive under §1, so apps upgrade the library, not their credentials.

## 9. Events (webhooks)
- **Writing and delivery.** Events are written atomically with the change (transactional outbox) and
  delivered at least once. Operator audit sinks are outside the app webhook API; CONSOLE §4.4 owns
  `AUDIT_SINKS`, `OUTBOX_WORKER`, `OUTBOX_DETECTIONS`, `OTLP_ENDPOINT` and `OTLP_HEADERS` and the OTLP hold/reconciliation
  rule.
- **Signing.**
  - Standard Webhooks headers: `webhook-id`, `webhook-timestamp`, `webhook-signature`.
  - HMAC-SHA256 over `id.timestamp.raw_body`, with a ±5 min window.
  - Retries stop after 72 h. Consumers dedupe ids for ≥ 72 h and compare signatures in constant
    time.
  - Several signatures are allowed during secret rotation.
- **Envelope:** `{ id, type, schema: 1, subject, subject_version, occurred_at, data }`.
  - `subject` = `<type>:<id>` (`org:o_x`, `user:u_x`, `membership:o_x/u_x`, `app:x`).
  - `subject_version` is a per-subject integer, bumped in the writing transaction.
- **Who receives what.** An app's endpoint receives only events for orgs whose effective ceiling
  includes that app, carrying only that app's permissions. Re-parent and status events on an ancestor
  are delivered once, with `data.affects_descendants: true`. Consumers then drop cached
  `GET /v1/orgs/{id}` facts for every org whose cached `path` contains it.
- **Events are hints.**
  - Consumers re-read state (API or next token) and ignore events with an older `subject_version`.
  - On gaps, they resync from `GET /v1/orgs/{id}` and `GET /v1/me/orgs`.
  - A lost event never keeps a grant alive, because tokens expire anyway.
- **v1 types:** `membership.added|removed|changed`, `role.updated`, `org.ceiling.updated`,
  `org.reparented`, `org.status_changed`, `session.ended`, `user.deactivated`. Unknown types are ignored.

## 10. Errors
`/v1/*` errors use RFC 9457 `application/problem+json`: `{type, title, status, code, detail, errors?}`.
Clients act on the HTTP status plus `code`, never on the text.

| Status | `code` | Notes |
|---|---|---|
| 400 | `invalid_request` | with `errors[]` JSON-pointer locations |
| 401 | `unauthorized` | with `WWW-Authenticate` |
| 403 | `forbidden` | |
| 404 | `not_found` | |
| 409 | `conflict` | |
| 412 | `precondition_failed` | |
| 413 | `too_large` | requests have a size limit: 256 KiB, and 1 MiB for a SAML answer; some routes take less |
| 428 | `precondition_required` | |
| 429 | `rate_limited` | with `Retry-After` |
| 503 | `unavailable` | with `Retry-After` |

An unknown code keeps the meaning of its HTTP class. OAuth endpoints use RFC 6749
`{error, error_description}`, and authorize adds `no_app_access` (§11).

A 503 says nothing about the token, client or request that was sent: keep them and try again. The token,
revocation, introspection and userinfo endpoints answer it with `temporarily_unavailable` and `Retry-After`. A
refresh or code exchange that failed halfway may have used its token or code, so the next try can still answer
`invalid_grant`.

## 11. Accounts, registration, app access

1. **An account is not access.** One identity per person: a verified email and a stable `sub`. Access to
   app X exists only through an `active` org membership with ≥ 1 effective permission for X.
2. **App-access guard.** A server-side guard evaluates current effective membership for the
   provider-validated client and its application resource **before code issuance, before code
   exchange, and before every refresh**. Without such a membership, no tokens are issued:
   - on authorize, the redirect carries `error=access_denied&error_description=no_app_access` plus the
     original `state` and `iss`; `prompt=none` also fails closed;
   - on code exchange and refresh, the response is `invalid_grant`.

   The service shows its own no-access or onboarding screen. Implementation (no fork):
   - **Before any code exists:** a `hooks.before` wrapper on every code-producing route (`/oauth2/authorize`,
     `/oauth2/consent`, `/oauth2/continue`; consent, continue and post-sign-in all re-enter
     `/oauth2/authorize`). It resolves the session and validates client, `redirect_uri` and `resource`
     with our own copy of the provider's checks (the provider's routine is not exported; a vector pins
     equivalence), then runs the membership check before the provider can emit a redirect.
   - **Exchange and refresh:** a `hooks.before` on `/oauth2/token` re-checks the same thing, including
     the refresh-rotation replay path.
   - The claims extension only supplies claims; it is never the gate. `postLogin` may route onboarding
     but is not the gate either, and a cleared continuation never exempts the guard.

   Vectors assert that **no code row was created**, not only that tokens were refused: already signed
   in, direct authorize, continuation, consent, membership removed before code exchange, membership
   removed before refresh.
3. **The apps an org can use are set by its ceiling.** Self-serve orgs are created under the app's
   `pool` org (e.g. `traceability-customers`, ceiling `traceability:*` only). Because ceilings nest
   (§3.5), other apps are structurally unreachable.
4. **Registration policy per client.** An instance admin sets it; the default is `closed`, and an
   unknown value is treated as `closed`.
   - `closed`: invitation only.
   - `self_serve_org`: anyone with a verified email creates their own org under the pool and becomes
     its owner.

   It is enforced server-side, never only in the template, at **one account-creation choke point**:
   the `databaseHooks.user.create.before` hook. Every path that creates a user (email sign-up, social
   or IdP link, admin create, invitation accept) passes through it. A creation is allowed only with
   one of:
   - a valid invitation token;
   - a signed, server-issued sign-up context naming a `self_serve_org` client;
   - the staff IdP (Authentik, or Zitadel as configured; staff JIT, §11.7);
   - a platform-admin action.

   The sign-up context is signed by the server when the template starts the flow; a client id taken
   from the request is never trusted. Vectors cover each path plus a forged context. Initial settings: traceability =
   `self_serve_org`; dashboard, operations, warden and nexus = `closed`.
5. **Invitations** are single-use, expire after 7 days, are bound to the email, revocable and audited.
   People with an existing account accept by signing in, so no second account is created. Accepting
   proves the email.
6. **Self-serve flow:**
   1. Sign-up, with Turnstile and rate limits.
   2. The email is verified before any org exists.
   3. The user creates an org (name, country, company id).
   4. The user becomes its owner.

   Max 3 self-serve orgs per account. New self-serve orgs go live immediately (`active`) with the
   pool's default ceiling (user decision). Data limits (record counts, storage) are enforced by the
   consuming app against its own data, not by noovoleum-auth. Plans will later arrive as an additive
   org attribute and plan-specific pool ceilings; `pending_review` stays available for platform
   admins to apply manually.
7. Staff SSO (the configured staff IdP: Authentik, or Zitadel in dev) creates the account on first login, with no memberships,
   and only for an address the IdP asserts as verified; another is refused and creates nothing.
   An account that already exists is not merged by an email match: that user links SSO once from Account settings, signed
   in, with the same address asserted as verified by the IdP. A rule in the database marks an address which is not
   verified here yet as verified when that link's row is written, in the same commit and for the staff IdP only. The
   link changes neither the account's name nor its address. A staff link that predates that rule, on an account whose
   address is not verified here, is refused on the first sign-in at which the IdP asserts the account's own address as
   verified, and signs in on the next: the library writes the flag on the first attempt, for that address only, and
   checks the copy it loaded before (`oauth2/link-account.mjs:277`, `:365`). While the IdP asserts another address,
   each attempt is refused. Those rows are not backfilled: a link row alone does not show that the IdP asserted the
   address. A later sign-in through the IdP leaves the account's name and address its own; on the account row it
   updates the link's stored tokens. The row is offered for the configured SSO email domains, and a link that already
   exists stays listed there whatever the domains say, so it can be removed like any other provider, never as the last
   way to sign in.
8. `GET /v1/me/apps` returns `{id, title, href}[]` for the signed-in session. It lists active registered apps with an explicit HTTPS launch URL and at least one current effective permission for the user. No match returns `[]`. The launch URL is platform-managed (`auth:app:manage`) in Registered apps, separate from the OAuth audience, callback URLs and permission manifest. Clearing the URL hides the app from the launcher without changing app access. Each destination still enforces its own access.
9. `GET /v1/engine/me/sessions` returns only the signed-in person's live sessions, current first. Each item is
   `{id, created_at, expires_at, browser, current, ip, city, region, country, device_id}`, each of the last five a
   string or null. `browser` is a browser and system label, not a raw user agent. `ip` is the session's stored client
   address as the provider keeps it; an IPv6 address is expanded and cut to its first 64 bits, which places a city and
   keeps the host part private. `city`, `region` and `country` are English place names looked up locally at session creation from the
   offline DB-IP City Lite database (CC BY 4.0, see `NOTICE`; no address leaves the server); a private, shared or local
   address in any spelling, an unknown address or a missing database gives null for all three. `device_id` is a UUID the browser keeps
   in the first-party `noov_device_id` cookie (`__Host-noov_device_id` on HTTPS), read once at session creation; anything
   else is null, and a SAML sign-in, a cross-site POST that carries no same-site cookie, has none. It is a label
   only, never a trust, step-up or permission input. No token is returned. Schema 18 adds the four nullable session
   columns `deviceId`, `city`, `region` and `country`. `POST /v1/engine/me/sessions/:id/end` with `{}` and Auth's `Origin` ends one
   other live session of this person, including the agents approved there (§7). It returns `409 current` for this
   session and the same `404 not_found` for a foreign, expired or unknown id. Both routes accept any live sign-in.
10. Account self-deletion (required by UU PDP) must exist before the public self-serve launch; it is
   designed separately.

## 12. Consumer obligations (what the packages implement)
- Verify tokens per §4.1: cache the JWKS, and refetch on an unknown `kid` at most once per 60 s.
- Implement `can()` per §4.4.
- Scope every query by an org **id** from the request, validated by `can()`.
- Keep tokens server-side (BFF); no browser storage.
- Call `/v1/decisions` for sensitive actions.
- Resolve overflow per §4.5.
- Handle `no_app_access`.

## 13. Migration (informative)
1. **Dual acceptance per app.** For a transition window, the BFF verifies tokens from the legacy issuer
   and from noovoleum-auth side by side.
2. **Tokens move with the cutover.** Tokens move from browser storage to the BFF in the same cutover,
   not before.
3. **backend-go authorization.** Per-token grants are never written into the shared persistent Casbin
   enforcer, because that would mix users. Either the Go package's `can()` replaces the Casbin check on
   migrated routes, or a request-local Casbin adapter is used. Existing catalog names map 1:1
   (`admin.menus:read` → `dashboard:admin.menus:read`). backend-go's `noov` / `noov/<country>` domains
   map to org ids through a table it owns. Subtree data-scope widening replaces `IsSuperadmin` checks.
   Legacy authority stays isolated during dual acceptance.
4. **traceability** changes before it counts as a conforming consumer:
   - add the `typ`, `nv` and `nv_crit` checks;
   - leeway ≤ 30 s;
   - refetch on an unknown `kid` at most once per 60 s;
   - audience = its resource URL (not the string `traceability`).
5. **Email OTP from day one.** It is a supported login step from the start (§6.2).
6. **Demo BFF uses org ids.** It switches from slugs to org ids, so it teaches the right pattern.
7. **Evidence gate.** Items 3, 4 and 6 are evidence gates for claiming a first consumer under §15:
   cross-tenant and concurrent-user vectors must pass. They are not assumed done.

## 14. Open questions
- None. (Q-R1 resolved: self-serve orgs go live immediately.)

## 15. Release gate for `contract-v1.0.0`
The tag requires all of:
- JSON Schemas for the access token, machine token, ID token and all `/v1` bodies.
- A golden-vector manifest mapping every MUST to accept and reject cases. Each vector includes the
  issuer, audience, JWKS, encoded token, verification time, lookups and expected result, written out in
  full (no ellipses).
- CI showing the TS and Go packages agree on every vector.
- Server vectors for **every** MUST whose enforcement point is the server, each with a rule id in the
  manifest, and for the CONSOLE §0–§4 invariants, passing against a real instance.
- A mutation set that every release must kill (in the packages or the server suite): string-only `aud`,
  merged duplicate entries, unknown `scope` treated as `org`, ancestor status ignored, `*:*` including
  reserved apps, a missing `nv_crit` check.
- The manifest records the exact `better-auth` / `@better-auth/*` versions; any version bump re-runs
  the full gate.
- **Spike proofs** (Better Auth integration points that only running code can settle), each a passing
  test in the repo:
  1. Own JWKS route + `remoteUrl` + custom signer with `not_before` (§4.2).
  2. Pre-code app-access guard: no code row is created without membership (§11.2).
  3. Pooled-connection audit attribution under concurrency (CONSOLE §4.2).
  4. Shared cookie + `/auth/*` alias across two hosts with one issuer (§6.1a).
  5. Refresh refusal after ban, session end and 90-day `authTime` (§7.1, §7.3).
  6. Reserved `platform_*` roles rejected outside the platform org (§3.6).

## Appendix A. R1 review disposition
| Finding | Disposition |
|---|---|
| SEC B1, CONSOLE C14 revocation | §7.3, §7.5 |
| SEC B2, EVO E04 login_ticket | removed; option B §6 |
| SEC M1, M11, CONS m6 password relay / passkeys | option B §6.1 |
| SEC M2, EVO E01 aud | §4.3.1 |
| SEC M3, CONS B1, CONSOLE C03 platform_admin / staff scope | removed; §4.3.4, §4.4 |
| SEC M4, CONSOLE C12 impersonation | §4.3.6 |
| SEC M5, EVO E05 unknown claims | §1.2, §1.3 |
| SEC M6, m8 brute force / CSRF | §6.3 |
| SEC M7, EVO E13 webhooks | §9 |
| SEC M8, EVO E07 hierarchy authority / invariants | §3.1–3.3 |
| SEC M9, EVO E11 audience mutation | §8.1 items 2, 4 |
| SEC M10, EVO E03, CONS M2 refresh lifetime / family | §7.1, §7.2 |
| EVO E02 instant cut-off | §7.4 `/v1/decisions` |
| EVO E06, CONS M4 grammar / dotted resources | §2 (+ server regex fix) |
| EVO E08 composition | §3.5 |
| EVO E09, SEC m4, m10 overflow | §4.5 |
| EVO E10 registration concurrency | §8.1 item 3 |
| EVO E12, CONS M3, m5 machine tokens | §5, §8.1 |
| EVO E14 errors | §10 |
| EVO E15 major opt-in / SDK semver | §1.5, §1.7 |
| EVO E16, SEC m1, m2, m5, m6, m12, CONS m2 schema / issuer / keys / typ / leeway | §4.1–4.3 |
| EVO E17 vectors | §15 |
| CONS M1 EdDSA vs traceability | §4.1 ES256 |
| CONS M5, M6 slug BFF / migration | §13 |
| SEC m7 client auth | §6.3 |
| SEC m3, m9, m11, m13; CONS m1, m3, m4 | absorbed in §6, §7.2, §8.1 item 4, §4.5 |
| CONSOLE C01–C15 | CONSOLE.md R1.4 §0–§4 |
