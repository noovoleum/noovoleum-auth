# R1 review — noovoleum-auth contract v1, consumer-fit lens

Reviewer: Terminus (R1-consumers). Date: 2026-11-03. Basis: `contract/CONTRACT.md` @ `contract/v1` (4b03085).
Ground truth: `server/auth.ts`, `server/acl.ts`, `server/main.ts`, `shared/api.ts`, `shared/guide.ts`, `demo/bff.ts`; `better-auth@1.7.15` and `@better-auth/oauth-provider@1.7.15` read from `node_modules/` (dist sources cited).
Consumers read: ucollect-backend-go `origin/feat/rbac-casbin` (internal/pkg/authz), `origin/feat/trace-r4-signing` (services/traceability), `origin/dev` (dashboard auth module, admin frontend). No secrets/creds dirs touched. Tree clean apart from this file (`contract/review/R1-security.md` is the other reviewer's).

## Findings

### B1 — BLOCKER, VERIFIED — Platform staff cannot act on any org they are not a member of; §10.3 contradicts §4.7 and breaks the first consumer

- CONTRACT.md §10.3: "Scope every data query by the org id the request acts for, taken from a request parameter and **validated against `orgs[].id`**". §10.4 offers `isWithin(claims, orgId, ancestorId)` via `path`.
- §4.7: `platform_admin: true` "means Noovoleum staff with global scope… lets apps show platform-wide views" — but a staff member whose only membership is the root org has exactly one `orgs[]` entry; every request scoped to a child/partner org fails §10.3 validation. The two rules cannot both hold.
- `isWithin` is also uncomputable as (probably) intended: deciding whether request org X is under my member org Y needs **X's** ancestry, which is not in the token (only member orgs carry `path`), and the contract defines no org-directory endpoint to resolve it. Two readers will implement two different directions.
- Consumer reality: backend-go's Casbin domains are exactly this model — `authz.go:99-106` (`domainMatch`: "an assignment made in `assigned` holds in the requested domain: ancestor-or-self"), i.e. a role assigned at root `noov` covers `noov/id`, `noov/th`, … The dashboard (first consumer, D2) is a staff tool whose whole point is platform-wide views. Under §10.3 as written, its primary user class is unauthorized.

**Fix (contract wording):** add to §10 a normative scope rule:
> A request for org X is in scope if (a) `X ∈ orgs[].id`, **or** (b) some org in `orgs[]` is an ancestor of X — decided by the consumer's own org ancestry data (X's `path` is consumer data, per Q3), or, when `platform_admin` is true and the required permission is present in the root org entry, for any X the consumer can resolve. Define `isWithin(claims, orgId, ancestorId)` explicitly as "the member org `orgId`'s `path` contains `ancestorId`" (computable from the token) and keep ancestor-covers-descendant as the separate consumer-side pattern above.

Also state explicitly (ties into Q1): this is authorization *coverage*, not membership inheritance — §3 "membership is not inherited" stays true.

### M1 — MAJOR, VERIFIED — v1 signs EdDSA; the first consumer's token verifier accepts RS256/ES256 only

- CONTRACT.md §4 (line 61-63): "v1 servers sign with EdDSA, consumers MUST accept both".
- Traceability `services/traceability/internal/auth/auth.go:183`: `jwt.WithValidMethods([]string{"RS256", "ES256"})`, and its JWKS parser (auth.go:125-146) only builds RSA/EC keys — an OKP/Ed25519 key is skipped and an EdDSA-only JWKS fails outright ("JWKS has no supported signing keys").
- The current server defaults to EdDSA (`better-auth/dist/plugins/jwt/adapter.mjs`: `DEFAULT_JWK_ALG = "EdDSA"`), so as specified, every v1 token is rejected by the named first consumer's existing code. Not a fork, but the contract's chosen default fails the consumer the contract names.

**Fix:** make **ES256 the v1 default** (config exists: `jwt({ jwks: { keyPairConfig: { alg } } })`; P-256 keygen is supported in the jwt plugin utils), keep EdDSA permitted for servers whose consumers all opt in. One line in §4 + a server config change + a test vector per alg.

### M2 — MAJOR, VERIFIED — §6.1 "absolute lifetime 90 days" is not implementable on the pinned stack

- `@better-auth/oauth-provider` `handleRefreshTokenGrant` → `createRefreshToken`: the rotated token's `expiresAt = iat + refreshTokenExpiresIn` on **every** rotation (dist `authorize-Cmcf5O5Y.mjs`, `createRefreshToken` / `resolveResourceGrantIssuance`: `refreshTokenTtl` is always relative to the new `iat`). The lifetime is purely sliding; there is no hook in the refresh path to cap a family's absolute age (the only TTL knobs are `refreshTokenExpiresIn` and a per-resource `refreshTokenTtl`, both relative).
- A contract rule the stack cannot honour without patching the plugin is exactly what the review brief calls a finding.

**Fix:** change §6.1 to "Refresh tokens are opaque, rotate on every use, **30-day sliding idle lifetime** (each use restarts the window)". If an absolute cap is wanted in v1, the contract must say the server patches the refresh grant (upstream PR: anchor `expiresAt` to the family's first issue) — otherwise defer the absolute cap to a v1.x and say so. Note the security consequence of sliding-only: an active attacker with a stolen token keeps the session alive indefinitely; compensating control = §6.6 instant cut-off on suspicion + short access tokens.

### M3 — MAJOR, VERIFIED — No normative machine-token (client_credentials) section, and the first consumers depend on it

- Traceability's entire auth model is machine tokens: `cmd/traceability/main.go:96-102` looks up `api_credentials (subject, client_id, role, active)` by the JWT `sub`; `auth.go Require()` gates on the `scope` claim (`tenant.Role != "client" || !contains(strings.Fields(scopes), scope)`); migration `0001_intake.sql`: `role IN ('client','warden')`. Warden and §7.2's own app-registration credential (`client_credentials` token with `apps:register:{app}`) are machine clients too.
- CONTRACT.md §4 describes user tokens only. The stack's m2m shape is knowable (`createJwtAccessToken`: `sub = user?.id ?? client.clientId`, `scope` space-joined, `azp`/`client_id` = the client, no user claims, `m2mAccessTokenExpiresIn`) but nothing in the contract pins it: no `sub` semantics, no `scope`, no statement that `orgs`/`email`/`platform_admin` are absent, whether `nv` appears, or which lifetime applies (the `Meta`/§4 300 s is the *user* access-token TTL; m2m has its own knob).
- Downstream risk: traceability maps `sub`→client row; if v1 later "clarifies" `sub` for m2m differently, its table breaks. This is a "build against for years" contract.

**Fix:** add §4.8 "Machine access tokens (client_credentials)": `sub` = the OAuth client id (stable, opaque), `azp`/`client_id` = the same id, `scope` = space-joined subset of the client's registered `client_credentials_scopes`, no `orgs`, `email`, `platform_admin`, `sid`; `nv`, `iss`, `aud`, `exp` per §4.1; lifetime stated (own TTL). Plus one sentence: consumers that need per-tenant semantics key their own tables by `sub` (traceability's `api_credentials` pattern is blessed).

### M4 — MAJOR, VERIFIED — Dotted resources (`admin.users`) are contract-legal but rejected by the server's registration regex today; §2 length wording is ambiguous

- CONTRACT.md §2: "resource MAY contain `.` for nesting (`box.firmware`)". Backend-go's 100+ permission catalog is exactly dotted: `internal/pkg/authz/catalog.go` — `admin.menus:read`, `finance.currency_rates:read`, `compliance.self_declarations:export`, … mapping cleanly to `dashboard:admin.menus:read` etc.
- Today's server rejects them: `server/acl.ts:47` `NAME = /^[a-z][a-z0-9_-]{1,31}$/` applied to resources at acl.ts:56 — no dot alternative. The first dashboard registration PUT 400s on its first permission.
- §2 ambiguity: is the 31-char budget per dot-segment or per whole resource? `compliance.self_declarations` (27 chars) passes whole-string but `marketing.notifications` + future segments may not; two implementations will diverge.

**Fix:** (a) server regex becomes `^[a-z][a-z0-9_-]{1,31}(\.[a-z][a-z0-9_-]{1,31})*$` for resources (one-line change in `acl.ts` + vectors); (b) §2 wording: "each dot-separated segment of resource matches `^[a-z][a-z0-9_-]{0,31}$`; the full resource MAY contain dots; total permission string ≤ 128 chars" (or similar explicit budget).

### M5 — MAJOR, VERIFIED — The reference BFF (the copy-me pattern) authorises by slug, violating §2/§10.3

- `demo/bff.ts:151-156` (`data`): `const slug = …searchParams.get("org")`, `s.claims.orgs.find((o) => o.slug === slug)`, then permission check on the found entry; `bff.ts:162-167` (`act`) the same by body `org`. The file header says "This is THE pattern a real app copies".
- CONTRACT.md §2: org slug "MAY change (rename)… **Never authorise on slug**"; §10.3: scope by org **id**. Slugs are also attacker-chosen request keys here — a rename race or a slug collision across orgs silently retargets authorization.

**Fix:** demo handlers switch the request key to `orgs[].id` (slug only for display labels), and §10.3 gains an example request/response pair showing `org: "org_19…"` ids — so the shipped template and the normative text teach the same thing.

### M6 — MAJOR, VERIFIED — No migration/coexistence story for the named first consumers; several current login behaviours don't map

- The contract defines steady state only. The brief's own questions ("gradual migration path from backend-go's partner_users/brandadmins logins") have no section to live in. Concrete mismatches found in the consumers:
  - Tokens today live in the browser: `internal/modules/auth/handler/dashboard/http/http.go:16-19` ("tokens in the JSON body… **No auth cookies are set**… cookies overwrote each other's sessions") and `admin_login.go:8-10` ("The dashboard keeps them in localStorage"). §10.5 mandates a server-side BFF — the first consumer must re-architect its session model, and the contract gives no dual-mode (legacy bearer + new cookie) guidance or ordering.
  - Partner login is email+password then **email OTP** then token pair, plus `switch-partner` and `/partners` (`http.go:46-60`). §5.5's step-up enum is `"totp" | "webauthn" | "password_reset"` — no `email_otp`, so the partner portal's existing second factor falls back to the redirect flow (worse UX than today) or waits for a minor.
  - Casbin replacement guidance is absent (see "Consumer mapping" below) — consumers must be told: check permissions from the token, keep `routes.go`-style catalogs as the *registration source of truth*, keep roles as audit data. Nothing in the contract steers them away from syncing tokens *into* Casbin (two sources of truth).
- None of this blocks the contract's correctness, but as the document every consumer "builds against for years", shipping v1.0.0 without it guarantees four consumers invent four migrations.

**Fix:** add a short §12 "Migration (informative)": (1) dual-acceptance window per app (legacy issuer + noovoleum-auth issuer verified side by side in the BFF); (2) add `email_otp` to §5.5's enum now (additive-later works, but the first consumer needs it on day one — cheaper before the tag); (3) the Casbin disposition above; (4) tokens move browser→BFF as part of the same cutover, not before.

## Minor findings

### m1 — MINOR, VERIFIED — §6.2 "revokes the whole token family (`sid`)" is narrower than the stack's actual behaviour
`invalidateRefreshFamily` (oauth-provider dist) deletes **all** refresh tokens for `(clientId, userId)` — every session of that user on that client dies, not just the `sid` family. Fail-closed and fine; the contract text should match the behaviour it will be tested against: "reuse after the grace window revokes every refresh token issued to that user and client (all of its sessions)". Otherwise a vector asserting "the other session survives" will fail.

### m2 — MINOR, VERIFIED — Issuer/JWKS URLs and discovery are unpinned; the §4 example contradicts the deployed issuer
§4 example: `"iss": "https://auth.noovoleum.com"` with JWKS at `{issuer}/jwks`. The real issuer is `{BETTER_AUTH_URL}/api/auth` (server/main.ts:17, guide.ts line 6), and consumers need discovery — traceability `auth.go:New` requires `/.well-known/openid-configuration` with same-host `jwks_uri` and exact issuer match before it will even start. **Fix:** one normative paragraph: issuer = `https://auth.noovoleum.com/api/auth` (path included), discovery at both `{issuer}/.well-known/openid-configuration` and the origin-root alias, JWKS `{issuer}/jwks`, and consumers MUST pin `iss` to the configured string (never derive from the token).

### m3 — MINOR, VERIFIED (feasibility) — login_ticket machinery is implementable without a fork, but §5 underspecifies it
Verified in source: the authorize query schema is zod **passthrough** ("tolerate fields added by future extensions", dist `authorizationQuerySchema`) so an extra `login_ticket` param survives; non-navigation authorize requests get JSON, not a 302 (`isBrowserNavigation`, dist) — a back-channel authorize with an injected session cookie returns the code+state URL; the internal `postLogin` endpoint is precedent for resuming authorize server-side. Missing from the contract: the `/v1/login/password` request body (must carry `client_id` + `code_challenge` so §5.3's binding is definable), the required authorize parameter set for the embedded flow (`scope=openid profile email offline_access`, `resource`), and the note that MFA steps need the two-factor/email-OTP plugins (none configured in server/auth.ts today — build item, no fork).

### m4 — MINOR, VERIFIED — §4.6 overflow details undefined; §1.7 references artefacts that don't exist yet
"orgs limited to the user's **active org**" — no definition (client hint? most-recent?). `GET /v1/me/orgs?aud=…` must authenticate with the **access token** (every existing `/v1/me*` endpoint is session-cookie only). `contract/vectors/` does not exist and neither do the npm/Go packages §1.7 says "run all vectors in CI" (present tense). Fix: define active-org (recommend: the org in the request hint, else the first `orgs[]` entry), mark the endpoint Bearer-authed, and reword §1.7 as a v1.0.0-tag deliverable.

### m5 — MINOR, VERIFIED — §7.2's per-app scope strings force provider-config churn
`validateClientCredentialsScopes` checks requested scopes against the provider's static `scopes` option — `apps:register:{app}` per app means every new app edits provider config and redeploys. **Fix:** single scope `apps:register`; the registry authorizes by `azp` (the client's own app) — one scope, zero churn, same security.

### m6 — MINOR, SUSPECTED (design judgement) — Embedded login caps the future auth UX: per-service passwords, no passkey portability
§5.6 accepts no cross-service SSO for password users (fresh login per service, per 30 days — partner users with 3 services will feel this). The bigger ceiling: passkeys/WebAuthn credentials are **domain-bound**; with login hosted on each service domain, a passkey registered on dashboard.noovoleum.com is useless on traceability.noovoleum.com — the phishing-resistant upgrade path the industry is moving to degrades to one credential per service. §5.5 already names `webauthn` as a factor. **Fix (wording, not mechanism):** add to §5.8: "When passwordless (passkey) login ships, it MUST run through the redirect flow (or per-service passkeys are the accepted ceiling); staff sessions SHOULD prefer the Authentik SSO button, which keeps real SSO."

## What was checked and found sound

- **Effective-permission model** (§4 rule 5, §7, guide): role ∩ registered catalog ∩ org ceiling — implemented exactly in `server/acl.ts` `orgAccess` (catalog filter `known`, app-prefix filter, `ceiling().allowed`), and `roleGuard` blocks unregistered permissions + over-ceiling role writes on create/update-role. Sound and matches the contract.
- **Permission syntax vs backend-go catalog**: all `obj:act` pairs in `catalog.go` map onto `<app>:<resource>:<action>` once M4's dot fix lands; actions (`read/write/export/moderate/control/send/settle/reveal/decrypt`) all satisfy the action regex. `write`-implies-`read` becomes explicit expansion at role-definition time — no wildcard needed (§10.2 forbids wildcards in tokens; consistent).
- **Refresh rotation semantics minus the absolute cap**: opaque tokens, rotate-on-use with CAS-style single-rotation guard (`incrementOne … where revoked is null`), 10 s reuse window with encrypted **response replay** only for an identical request (different scopes/resources inside the window → `invalid_grant`) — matches §6.2/§6.3 precisely (server sets `refreshTokenReuseInterval: 10`, auth.ts:52).
- **Token claims plumbing**: `azp`, `client_id`, `scope`, `jti`, `sid` are stamped by the provider on access tokens; `sid`/`nv`/`platform_admin`/`orgs` are emittable — `customAccessTokenClaims` cannot set reserved claims (verified list) but the `extensions` claim contributor receives `sessionId` (verified in `OAuthClaimExtensionInput`), so no fork.
- **Back-channel logout**: logout token is a signed JWT carrying `sid`, POSTed to `backchannel_logout_uri`, per-client flags exist — §6.5 is honoured by the stack as-is.
- **client_credentials grant exists** (confidential clients, per-client `clientCredentialsScopes` ceiling, `m2mAccessTokenExpiresIn`), public clients excluded — §7.2/M3 are a *spec* gap, not a stack gap.
- **Embedded-login feasibility core**: passthrough authorize schema + JSON-for-fetch authorize + server-side session injection (m3) — the §5 flow is buildable as server glue (custom `/v1` endpoints + authorize wrapper), no Better Auth fork.
- **Org model deltas are additive server work, not contract flaws**: `parent_id`/`path`/`kind` and nested ceilings are custom columns + query logic (orgAccess already exists per-membership); `roles[]` array vs Better Auth's single `member.role` string works via the existing comma-string convention (orgAccess already splits on `,`).
- **Versioning rules (§1)**: additive-only + must-ignore-unknown + `nv` major gate + ≥90-day dual-issue windows + path-versioned HTTP + Deprecation/Sunset headers — the right future-proofing core; matches how the stack already passes through unknown authorize params.
- **Consumer fit, warden**: today X-API-Key service keys (guard.go `serviceKeyEnv`) → client_credentials + `apps:register` scope; clean fit under M3's section.
- **Traceability audience**: current literal `"traceability"` audience is not an absolute URI and would be rejected as a resource indicator (dist `ResourceUriSchema`); moving to `https://traceability.noovoleum.com` is a one-constant change — compatible with §7.4 (RFC 8707), no finding.
- **6 KiB token budget sanity**: browser header caps (~16 KiB total) minus app cookies and proxies' 8 KiB defaults leave 6 KiB a sensible trigger — Q2 endorsed.

## Consumer mapping (asked by the brief)

- **dashboard.noovoleum.com (backend-go staff + partner portals)**: maps onto `app:resource:action` + org scoping **after** B1 (ancestor coverage replaces `domainMatch`), M4 (dotted resources), and M6 (localStorage→BFF, email OTP, portal split = two audiences on one domain, `switch-partner` = "just use the other org id in requests" — clean). Casbin: **check permissions from the token, don't sync** — keep `routes.go`/catalog as the registration source of truth feeding `PUT /v1/apps/dashboard`, keep role names for audit, retire the enforcer at cutover (the legacy parity layer only during dual-run). `superadmin`'s `*` grant maps to platform_admin + full permission list in the root-org entry (no wildcards in tokens — consistent).
- **traceability**: per-client `api_credentials` model **coexists** — m2m `sub` = client id (M3 pins it), tenant/poo tables stay consumer-side keyed by client_id; its verifier needs M1 (alg) and its audience becomes an https URL; its 5 s JWKS refresh throttle is stricter than §10.1's 60 s — fine.
- **warden**: covered under M3 (machine client) + `role: warden` stays consumer-side exactly as today.

## §11 open questions — recommendations

- **Q1 (membership inheritance in v1?)**: **Defer the opt-in `inherit` flag** — but adopt B1's ancestor-coverage scope rule now; that is the piece backend-go actually needs and it is consumer-side data logic, not a token-model feature. Reason: flat memberships + consumer-side hierarchy is the industry shape for token-bag IdPs (cf. Auth0 organizations), inheritance-in-token adds refresh-latency and revocation complexity, and §3's additive `inherit` claim later is a clean minor.
- **Q2 (6 KiB / `GET /v1/me/orgs`?)**: **Yes and yes** — with m4's fixes (define "active org", Bearer-auth the endpoint). 6 KiB leaves headroom under browser/proxy header limits once cookies ride along; the fallback keeps many-site partners (10k-box note) unblocked.
- **Q3 (per-instance scoping in token?)**: **App's own data, keyed by org ids — as recommended.** Coarse authz in the token, fine-grained row scoping in the resource server is the standard split (Auth0 RBAC guidance, AWS coarse-token/fine-policy); putting site-level grants in tokens bloats them, couples refresh latency to site edits, and B1's coverage rule already gives apps the org handles they need.
- **Q4 (embedded password relay vs themed hosted page?)**: **Accept the relay for first-party** — D4 is user-ratified and the relay is its honest implementation; first-party credential collection is legitimised for exactly this case (IETF OAuth 2.0 for First-Party Applications direction), and §5's guards (per-client `first_party_login` flag, client-auth/mTLS relay, auth-server-side brute-force keyed on forwarded IP, same-text errors) are the right mitigations. Conditions: ship the login UI as the one versioned shared package (never copy-paste per service) so the "Signed in with Noovoleum" mark and error texts can't drift; default staff to the Authentik redirect button (keeps real SSO); adopt m6's passkey wording so the passwordless future isn't accidentally domain-fragmented; and land m3's spec precision before any BFF is built against it.

## Verdict

VERDICT: REVISE (1 blockers, 6 majors, 6 minors)
