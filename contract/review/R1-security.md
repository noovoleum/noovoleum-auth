# R1 — Security & OAuth/OIDC correctness review of CONTRACT.md (DRAFT R0)

Reviewer: Terminus. Lens: security and OAuth/OIDC correctness, with the hardest look at embedded login (§5).
Repo `noovoleum/noovoleum-auth`, branch `contract/v1`. I reviewed against `4b030854`. During the review, commit `bfedb19` landed (CONSOLE.md, other R1 reports and my skeleton); it does not change `contract/CONTRACT.md`, so every citation below still holds. This report is the only file I wrote.

## Scope and evidence

- I read the whole contract (`contract/CONTRACT.md`) and the ground truth: `server/auth.ts`, `server/acl.ts`, `server/main.ts`, `server/cli.ts`, `shared/guide.ts` and `demo/bff.ts`.
- Stack sources (pinned 1.7.15):
  - `node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs` (abbreviated **OP:** below) and `utils-DLD37TTx.mjs`
  - `node_modules/better-auth/dist/{api/index.mjs, api/rate-limiter/index.mjs, context/create-context.mjs, api/routes/sign-in.mjs, plugins/admin/*, plugins/jwt/*, oauth2/link-account.mjs}`
  - `@better-auth/core/dist/utils/ip.mjs`
- Standards I compared against: OAuth 2.1 draft, RFC 9700 (Security BCP), RFC 9068 (JWT access tokens), RFC 7009/7662, RFC 8252, RFC 9126 (PAR), RFC 9449 (DPoP), RFC 8693 (`act`), OIDC Back-Channel Logout 1.0, draft-ietf-oauth-first-party-apps (FPA), Standard Webhooks, and SSF/CAEP.
- I built nothing and ran nothing. All evidence comes from reading the source. "VERIFIED" means the cited source settles the point. "SUSPECTED" means it rests on reasoning or on external documents I quote from memory.

## Findings

### BLOCKER-1 — Revocation does not work on this stack: refresh tokens outlive logout, ban and "sign out everywhere" (VERIFIED)

The contract promises (§6.4–§6.6) that logout, admin sign-out-everywhere and deactivation revoke all of a user's token families, and that introspection gives instant cut-off. The pinned stack does none of this for the clients we actually build:

1. **Refresh tokens are only issued with `offline_access`.** See OP:1976 (`isRefreshToken = … scopes.includes("offline_access")`). Every BFF requests it (`demo/bff.ts:96`).
2. **Ending a session keeps `offline_access` refresh tokens.** When a session is deleted, the logout plan revokes only the refresh tokens *without* `offline_access` (OP:2824, `!t.scopes?.includes("offline_access")`; the OP:2775–2785 comment cites BCL §2.7). End-session, back-channel logout and admin `ban-user` all go through this path (`admin/routes.mjs:535-541` → `deleteUserSessions` → session delete hooks, OP:7144-7165). So every BFF refresh token survives.
3. **The refresh grant checks neither the user's ban nor the session.** It only checks that the user row exists (OP:2354). The oauth-provider never reads `banned` (zero grep hits), and the handler at OP:2283-2371 never reads the `session` model.
4. **Introspection then goes blind.** `oauthRefreshToken.sessionId` is `onDelete: "set null"` (OP:6739-6747). Tokens refreshed after the session is gone therefore carry `sid: null`, and introspection skips its session-alive check whenever `sid` is falsy (OP:2462-2468, `if (sessionId) …`). It answers `active: true` for a banned user.
5. Refresh expiry slides on each rotation (OP:1792, `iat + refreshTokenTtl`). A banned or deactivated user's BFF session can therefore keep minting 5-minute tokens **indefinitely**, and introspection says they are active.

**Fix (contract wording, §6):**
- "Revocation is enforced at the token endpoint. The server MUST refuse `grant_type=refresh_token` (`invalid_grant`) when the user is banned or deactivated, or when the IdP session the family belongs to has ended (logout, sign-out-everywhere, expiry, admin revoke). This holds whatever the `offline_access` scope says."
- "Ending a session MUST revoke every refresh token whose family was created from it."
- "Introspection MUST return `active:false` for a banned or deactivated user, and for a token whose family's session has ended."

**Server work (no fork needed):**
- a `session.delete.after` hook that sets `revoked` on all `oauthRefreshToken` rows of that `sessionId`, including `offline_access` ones;
- a ban/deactivate hook that revokes them by `userId`;
- `customAccessTokenClaims` throws (`APIError`) when `user.banned`, which aborts issuance on refresh;
- store the family's originating session id in a column of our own (not the nulled FK), so `sid` stays stable for back-channel logout matching.

Add a test vector: "ban → refresh fails → introspect inactive".

### BLOCKER-2 — §5 `login_ticket` is unbound as written, and the stack cannot do a ticket-based back-channel authorize (VERIFIED)

1. **The binding is circular.** §5.3 binds the ticket to "the PKCE challenge of the authorization request it is redeemed in". The ticket exists before that request does. Whoever presents the ticket creates the request, so it chooses the challenge. That is no binding: a ticket leaked from a BFF log, trace or replica cache is redeemable by anyone holding the client's credentials, and with any `redirect_uri`, `resource` or `nonce`.
2. **The stack has no `login_ticket`.** `/oauth2/authorize` resolves the user only from the browser session cookie (`getSessionFromCtx`, OP:8370-8374). The query schema is passthrough (OP:517-540), so an unknown `login_ticket` parameter is silently ignored. A "back-channel authorize" is only possible in two ways:
   - (a) the BFF signs in, **keeps a full Better Auth session cookie**, and replays it to `/authorize`. That cookie is a bearer credential for the user's whole IdP surface (organization/role admin endpoints, change-password, authorize for other clients — fetch callers get `{url:"…?code="}` back as JSON);
   - (b) a custom plugin.

   Option (a) is unacceptable. Option (b) is real server work the contract does not specify.
3. The two-hop design (ticket, then authorize) adds a second bearer artefact with no security benefit. Better Auth already has the right seam: `extendOAuthProvider` with custom grants or endpoints plus `provider.issueTokens` (`utils-DLD37TTx.mjs:142-160`, OP:1482-1512). Its own comments name FPA and "authorization challenge" as the intended extension (OP:517, OP:548).

**Fix (replace §5.3 and the §5 diagram):** use the draft-ietf-oauth-first-party-apps Authorization Challenge shape.
- `POST {issuer}/oauth2/authorize-challenge`, client-authenticated (`private_key_jwt`).
- Body: `{ username, password | auth_session + factor, code_challenge(S256), redirect_uri, resource, nonce, scope }`.
- Response: either `{ authorization_code }` or `{ error: "insufficient_authorization", auth_session, next, … }`.
- The code is bound **at issuance** to `client_id`, `code_challenge`, `redirect_uri`, `resource` and `nonce`. It is single-use and ≤ 60 s, and is redeemed at the normal `/oauth2/token` with `code_verifier`. Code replay already revokes the issued tokens (OP:1705-1721).
- The endpoint creates a server-side IdP session (it becomes the `sid`) and never returns a cookie to the BFF.
- Drop `login_ticket` and the back-channel authorize entirely.

### MAJOR-1 — Password relay through every service BFF puts one global credential in front of N codebases (VERIFIED by design; decision-level)

§5.1 has every first-party service receive plaintext Noovoleum passwords. One credential unlocks every service, so the weakest BFF — its logs, APM body capture, WAF, crash dumps, a dependency compromise — leaks credentials for all of them.

This is the Resource Owner Password Credentials pattern under another name. RFC 9700 §2.4 says ROPC MUST NOT be used, and OAuth 2.1 removes it.

Industry practice:
- Auth0's "embedded login / cross-origin auth" (where the name `login_ticket` comes from) is officially discouraged in favour of Universal Login.
- Okta and Clerk recommend hosted pages or a CNAME'd auth domain.
- WorkOS does offer server-side `authenticateWithPassword`, but positions AuthKit (hosted) as the default.
- FPA, the standards track for this pattern, targets first-party *native* apps and keeps redirect flows recommended for browser apps (SUSPECTED; that is my reading of the draft's applicability section — check the current revision).

It is also a phishing regression. Users learn to type the Noovoleum password into any page showing the "Signed in with Noovoleum" mark (§5.8), on many domains, including partner-branded ones (§5.6). That mark is trivially copied, so it helps phishers rather than users.

**Fix:** reverse D4 (see Q4). If D4 stands, add to §5, as normative text:
- first-party BFFs MUST NOT log, trace, persist or forward request bodies of the login route;
- BFFs MUST authenticate to the auth server with `private_key_jwt` (the stack supports it, OP:4014);
- passkeys are the primary factor and passwords are a fallback;
- replace the "Signed in with Noovoleum" mark with: "the login template MUST NOT be served on non-Noovoleum domains".

### MAJOR-2 — `aud` "exactly one string" is false on this stack (VERIFIED)

`resolveResourcePolicy` appends `{issuer}/oauth2/userinfo` to the audience whenever `openid` is in scope (OP:859-862), and every BFF requests `openid` (`demo/bff.ts:96`). So every real access token has `aud: [resource, userinfo]`. A consumer that implements §4.1 literally (`aud === string`) rejects every token. Changing this needs a fork, or dropping `openid` and losing ID tokens.

**Fix §4.1:** "`aud` is a string or an array. Consumers MUST check that their registered audience is an element of `aud` (RFC 9068 §4)."

### MAJOR-3 — `platform_admin` is authorization by flag, and it is the Better Auth super-admin role (VERIFIED)

§4.7 says consumers MUST still check a permission, then says the flag "lets apps show platform-wide views". Showing cross-org data *is* an authorization decision, so the two sentences contradict each other.

Today the flag would come from the global `user.role === "admin"` (`server/main.ts:91`; `auth.ts:16` already emits `role`). That same role carries the admin plugin's ban, set-role and impersonate powers (`auth.ts:42`). The flag is also identical in every audience.

**Fix:**
- Remove `platform_admin` from v1.
- Platform-wide access is a normal permission (`<app>:platform:read`), granted through a role in the root `noovoleum` org and limited by that org's ceiling.
- Consumers grant cross-org views only on that permission.
- The IdP's own admin role never appears in service tokens.

### MAJOR-4 — Admin impersonation mints tokens that services cannot tell from the real user (VERIFIED)

The `admin()` plugin is enabled (`auth.ts:42`). `impersonate-user` creates a full session with `impersonatedBy` (`admin/routes.mjs:590-599`). The oauth-provider never looks at `impersonatedBy` (zero grep hits), so tokens minted from that session are indistinguishable from the user's own. The contract says nothing about it.

**Fix (§4):** "Tokens issued from an impersonation session MUST carry `act: { sub: <admin sub> }` (RFC 8693 §4.1). `act` is a critical claim (see MAJOR-5). Platforms MAY disable impersonation for OAuth issuance entirely; v1 servers do."

Server side: `customAccessTokenClaims` cannot see the session, so emit this through an `extendOAuthProvider` claims extension (it receives `sessionId`, OP:407-418), or refuse issuance from impersonation sessions.

### MAJOR-5 — "Consumers MUST ignore unknown claims" turns future security claims into silent downgrades (VERIFIED by contract text)

§1.2 tells consumers to ignore anything they do not recognise. The stack already emits `cnf` for DPoP-bound tokens (OP:1546, OP:1816). A v1 consumer that ignores `cnf` accepts a sender-constrained token as a plain bearer token, which defeats DPoP. A consumer that ignores `act` treats impersonation as the real user. The same applies to any future `acr`/`amr` step-up rule.

**Fix (§1.2):** "Exception: claims listed in `nv_crit` (a token-level array, like JWS `crit`) MUST be understood or the token rejected. v1 defines `cnf` and `act` as critical whenever they are present. Consumers MUST reject a token that carries a critical claim they do not implement."

### MAJOR-6 — Brute-force controls as specified cannot be met by the built-in limiter (VERIFIED)

- Better Auth rate-limits only inside its HTTP router `onRequest` (`better-auth/dist/api/index.mjs:166-174`). A `/v1/login/*` endpoint that calls `auth.api.signInEmail` server-side **bypasses it entirely**.
- Even through the router, the limiter keys on `ip|path` from `x-forwarded-for` (`core/utils/ip.mjs:196-219`), allows `/sign-in*` 3 requests per 10 s (`rate-limiter/index.mjs:305-311`), is enabled only in production, and stores counts in memory per pod (`context/create-context.mjs:172-175`). Behind a BFF, every user of a service shares one egress IP: 3 attempts in 10 s would lock out the whole service.
- If you instead point `ipAddressHeaders` at `X-Noov-Client-IP`, it applies globally, and any internet client can then spoof it on the public endpoints.
- There is no account-keyed password lockout in core (lockout exists only in the two-factor plugin).

**Fix (§5.4):**
- The login endpoint runs its own limiter in shared storage (Postgres or Redis).
- It is keyed by (account), by (forwarded client IP), and by (client_id) as a global cap.
- `X-Noov-Client-IP` is read only on the client-authenticated login endpoint, and only for clients with `first_party_login`.
- Account throttling is progressive delay or CAPTCHA, never a hard lockout, so attackers cannot use it to lock users out (NIST SP 800-63B §5.2.2).
- The login template carries a bot-challenge token (Turnstile) that the auth server verifies.
- Add a vector: "spoofed header on a public endpoint is ignored".

### MAJOR-7 — The webhook signature scheme is under-specified and replayable (VERIFIED by contract text)

§8 gives only the header shape `t=…,v1=…`. It does not say:
- what is signed, so a timestamp outside the signed input could be refreshed on a replayed body;
- the tolerance window;
- constant-time comparison;
- multiple `v1` values during secret rotation;
- how long consumers must keep event ids for deduplication.

"Ordered per subject" combined with at-least-once retries is also a promise consumers will lean on and that is hard to keep.

**Fix:**
- Adopt Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`). The signed input is `id.timestamp.raw_body` with HMAC-SHA256. Allow a ±5 min window, constant-time comparison, and several space-separated signatures for rotation. Keep deduplicated ids ≥ 24 h, at least as long as the retry window.
- Replace "ordered" with: "each event carries `subject_version` (monotonic per subject). Consumers MUST treat events as hints and re-read state through the API (or the next token), discarding events older than the last version they applied."
- Mark `session.revoked`/`user.deactivated` as candidates for SSF/CAEP Security Event Tokens (RFC 8417, signed with JWKS) in a later minor version.

### MAJOR-8 — `parent_id`/`path` authority: who may write it, and what `isWithin` grants, is undefined (SUSPECTED → design gap)

Claims are server-signed, so a consumer cannot forge `path`. The risk is the server-side write path. If `parent_id` is stored as a Better Auth organization field or in its metadata, org owners can change it through `/organization/update`.

Placing a victim org under an attacker org makes the attacker an ancestor. Any consumer that uses `isWithin` (§10.4) to let ancestors see descendants would then leak the victim's data. §3 says "membership is not inherited", yet §10.4 hands every consumer a hierarchy predicate without saying what authority it confers. Consumers will each invent their own inheritance.

**Fix (§3):**
- "`parent_id` and `kind` are writable only through the platform-admin API (`input: false` on the Better Auth schema). Org-owner endpoints MUST NOT change them. Re-parenting is a permission check in the root org."
- §10.4: "`path` is data-scoping input only. A consumer MUST NOT grant access to org X because the caller holds a permission in an ancestor of X, unless a v1.x inheritance flag says so (see Q1)."

### MAJOR-9 — An app's own credential can change its audience (VERIFIED)

`registerApp` upserts `audience = $2` on every call (`server/acl.ts:62`). §7 keeps the audience in the app-authenticated desired-state body and calls only the app id "fixed". An app credential can therefore point its catalog at another service's audience. The `unique` constraint blocks taking an already-registered audience, but not squatting on a future one.

The audience also has no tie to the OAuth resource the client is linked to (`RESOURCES` env, `auth.ts:49`). Today `acl.ts:53` also accepts `http://`.

**Fix (§7):** "`audience` is set once, by a platform admin, when the app is created, and MUST equal an OAuth resource linked to the app's client. `PUT /v1/apps/{app}` with a different `audience` → 409. The registration credential's scope MUST be `apps:register:{app}` with `{app}` equal to the path parameter, and its `aud` equal to the registry resource."

### MAJOR-10 — The 90-day absolute refresh lifetime is not something the stack does (VERIFIED)

Refresh expiry is recomputed as `iat + refreshTokenTtl` on every rotation (OP:1722-1724, OP:1786-1793). There is no maximum family age. `authTime` is copied forward (OP:2355), but nothing compares it to a limit.

**Fix:** keep §6.1 and add: "Enforced by the server: a refresh grant whose family `auth_time` is older than 90 days → `invalid_grant`." Implement it as a `hooks.before` on `/oauth2/token` that looks up the row via `provider.hashToken` (OP:1512), or as an extension grant. Add a test vector.

### MAJOR-11 — WebAuthn/passkeys (listed in §5.5) are undefined for embedded login across domains (VERIFIED by contract text)

A passkey is bound to an RP ID, a registrable domain suffix. With login embedded on `dashboard.noovoleum.com`, `traceability.noovoleum.com` and partner-branded hosts (§5.6), the browser's assertion carries the *service* origin. The auth server must then validate `clientDataJSON.origin` against a list it does not have.

A partner-branded domain cannot use the `noovoleum.com` RP ID unless the server publishes WebAuthn L3 Related Origin Requests (`/.well-known/webauthn`), and browser support for that is limited. "Future-proof against new factors" therefore fails for the strongest factor.

**Fix (§5.5):** "WebAuthn RP ID = `noovoleum.com`. Allowed origins = the origins of clients with `first_party_login`, stored on the client. Non-`*.noovoleum.com` hosts use the redirect flow for passkeys." Or adopt Q4 and the issue disappears.

### MINOR-1 — Consumers are not told to check `typ: at+jwt` (VERIFIED)

Access, ID and logout tokens are all signed with the same key; only `typ` tells them apart (`at+jwt` OP:1443, `logout+jwt` OP:2746). RFC 9068 §4 requires the check.

**Fix §4.1:** add "`typ` header = `at+jwt`" to the mandatory checks, with one vector each for an ID token and a logout token presented as an access token.

### MINOR-2 — The issuer value is wrong in the example (VERIFIED)

The real issuer is `${BETTER_AUTH_URL}/api/auth` (`server/main.ts:77`; guide line 6). The example shows `https://auth.noovoleum.com`. Issuer comparison is exact-string.

**Fix:** state the production issuer literally (for example `https://auth.noovoleum.com/api/auth`) and keep `{issuer}/jwks` and discovery derived from it. Note that D4 ("never see the auth domain") is in any case false for the redirect, fallback, SSO and third-party paths in §5.2, §5.5, §5.6 and §5.7.

### MINOR-3 — "Token family" means something different in the stack (VERIFIED)

The contract says reuse revokes the family (`sid`). The stack deletes **all** refresh tokens for (client, user) (OP:1675-1703). That logs the user out on every device for that service. The stack's own FIXME notes the deletion is not transactional (OP:1665-1673).

**Fix §6.2:** "revokes all refresh tokens of that user for that client". Keep it; the over-revocation is the safe direction.

### MINOR-4 — `GET /v1/me/orgs?aud=…` is a confused deputy (VERIFIED by text)

A dashboard token could ask for another app's permission set.

**Fix:** drop the `aud` parameter. The server uses the presenting token's `aud`. The response is cacheable for no longer than the token's `exp`.

### MINOR-5 — The ID token and userinfo carry `orgs` and `role` today (VERIFIED)

`customIdTokenClaims` and `customUserInfoClaims` both point at `claims` (`auth.ts:53-55`), which contradicts §4 ("NO `orgs`").

**Fix:** keep the contract and change the server. Add a vector asserting the ID token has no `orgs`.

### MINOR-6 — Key rotation is unspecified (VERIFIED)

`jwt()` runs with defaults (`auth.ts:41`): EdDSA (`jwt/adapter.mjs:12`) and no `rotationInterval` (`jwt/utils.mjs:59`).

**Fix:** "Keys rotate at least every 90 days. The new key is published ≥ 24 h before first use. Old keys stay in JWKS ≥ max token lifetime + 24 h. Consumers MUST select keys by `kid` and require the JWK's `alg` to match the header `alg`."

### MINOR-7 — "mTLS-or-client-auth" is vague (VERIFIED by text)

**Fix §5.1:** "Clients with `first_party_login` MUST use `private_key_jwt` (RFC 7523); `client_secret_basic` is allowed for other confidential clients."

### MINOR-8 — The BFF login route needs CSRF and session-fixation rules (SUSPECTED)

**Fix:** "`POST /auth/login` MUST check `Origin`/`Sec-Fetch-Site: same-origin` and issue a new app session id after login. Login CSRF otherwise lets an attacker sign the victim into the attacker's account."

### MINOR-9 — The MFA fallback contradicts D4 and gives a password oracle (VERIFIED by text)

"Unknown `next` → redirect flow" means the hosted page must always exist, be themed and be maintained (D4 then holds only some of the time). A `next: totp` response also confirms that the password was correct before the second factor.

**Fix:** accept that, but state that the auth server rate-limits the password step separately (MAJOR-6), and that a password-reset `next` sends its email link to the auth server's own page, never to a service domain.

### MINOR-10 — The overflow rule's "active org" is not available where claims are built (VERIFIED)

`customAccessTokenClaims` receives `{user, scopes, resources, referenceId, metadata}` and no session (OP:419-425). After BLOCKER-1's session loss there is no active org at all.

**Fix:** "On overflow, `orgs` is empty and `orgs_overflow: true`." The request already carries the org id (§10.3), so the consumer fetches and caches. Or implement it with a claims extension that receives `sessionId`.

### MINOR-11 — Re-adding a removed permission silently restores stale grants (VERIFIED by text)

§7.3 re-adding brings back grants that were last reviewed long ago. That sits uneasily with §2's rule that a permission "never changes meaning".

**Fix:** "Re-adding a permission that still has stale grants requires `confirm_restores` and writes an audit row; the console flags it."

### MINOR-12 — 60 s leeway on a 300 s token is too generous (VERIFIED)

The guide says 30 s (`shared/guide.ts:40`) and the BFF uses 30 (`demo/bff.ts:49`).

**Fix:** "≤ 30 s leeway".

### MINOR-13 — The embedded-login session model is undefined (VERIFIED by text)

Embedded login creates an IdP session that no browser holds. RP-initiated `end-session` from the browser cannot find it. The contract does not say which session "sign out everywhere" ends, or whether back-channel logout fires for it.

**Fix (§6.5):** "Embedded login creates an IdP session (its `sid` is in the tokens). Service logout = revoke + `POST {issuer}/v1/sessions/{sid}/end` (client-authenticated). That fires back-channel logout and the BLOCKER-1 revocation."

## Checked and sound

- **Authorization code and PKCE.** Only S256 is accepted (OP:8360-8363). PKCE is enforced, and so is `invalid_target` for resources not linked to the client (`enforcePerClientResources` defaults to true, OP:958-966). Code replay revokes the issued tokens (OP:1705-1721).
- **Refresh rotation grace.** The 10 s reuse replays the *stored* response only when the request is identical (OP:1880-1925). Reuse after the window invalidates (OP:2348). The grace window needs the client secret, so the residual risk is small.
- **Reserved claims cannot be overridden** by custom claims (`iss/sub/aud/exp/iat/jti/client_id/scope/auth_time/acr/amr/cnf`, OP:355-368). `nv`, `orgs`, `path`, `kind` and `sid` can all be emitted without a fork.
- **Signing.** EdDSA by default. `typ: at+jwt` is set. The JWT plugin's session-to-JWT side door is disabled (`disabledPaths: ["/token"]`, `auth.ts:34`).
- **No account-existence oracle at the password step.** Sign-in hashes a dummy password when the user is not found (`api/routes/sign-in.mjs:320-329`). §9's same-text rule is achievable.
- **Permission math.** Tokens are intersected with the registered catalog and the org ceiling (`acl.ts:139`). The app-prefix match uses `app:`, so `dash` cannot read `dashboard:*`. Roles cannot be written outside the ceiling (`roleGuard`, `acl.ts:102-118`), and the ceiling is re-applied when tokens are minted.
- **Registration auth.** The v0 shared token is compared in constant time (`main.ts:95-98`). §7.2 per-app credentials are the right replacement.
- **Authentik federation.** Implicit account linking needs a verified local email (`oauth2/link-account.mjs:141`), and CLI-created users are not verified, so a staff IdP cannot silently take over partner accounts.
- **DPoP and PAR are present in the stack** (OP:1249-1441, OP:8280-8291). They can be adopted additively later, provided MAJOR-5 lands first.
- **§2 identifiers.** Opaque ids, keyed on `sub` not email, slugs never authorised on: all correct. §10.2 exact-string `can()`, with no wildcards in tokens, is correct.
- **§10.5** (no browser-only SPAs; BFF holds the tokens) matches OAuth for Browser-Based Apps (BCP).

## §11 open questions — recommendations

- **Q1 — inheritance: defer.** v1 has explicit memberships only. Write into §10.4 that consumers MUST NOT infer authority from `path` (MAJOR-8). If inheritance is added later, the *server* expands it: it emits the child org entries with an additive `via: <ancestor id>` field, so consumers stay dumb and the change is additive. Auth0 Organizations, WorkOS and Clerk orgs are all flat. Hierarchical RBAC that consumers compute themselves is where cross-tenant bugs come from.
- **Q2 — 6 KiB / `/v1/me/orgs`.** 6 KiB fits common limits (nginx 8 KiB per header line, Node 16 KiB total). Use 4 KiB to leave room for other headers, `cnf` and `act`. The fallback is fine with MINOR-4/MINOR-10 applied. The scalable answer, as a v1.x additive change, is org-scoped tokens: an optional `org` authorize/refresh parameter producing a token for one org. This is the Auth0 Organizations `org_id` model, and it scales without limit.
- **Q3 — per-instance scoping:** keep it out of the token, as the draft recommends. Instance-level grants (one site, one box) belong to the app's own data keyed by org/unit id, or to a fine-grained authorization service (Zanzibar/OpenFGA) later. Tokens carry coarse, cacheable, 5-minute-stale authority only.
- **Q4 — embedded login: require the hosted redirect page, themed per client.** Serve it on one first-party login domain (for example `login.noovoleum.com`) and theme it per client (`client_id` → logo, name, accent). That gives:
  - real SSO;
  - one passkey RP ID;
  - phishing training that works ("only type it at login.noovoleum.com");
  - no global credential in N BFFs;
  - compliance with RFC 9700 §2.4.

  This is the default at Auth0 (Universal Login), Okta, Clerk and WorkOS (AuthKit). The cost is one domain hop in the address bar. If D4 must stand, implement §5 as BLOCKER-2's FPA-shaped endpoint with every constraint in MAJOR-1, MAJOR-6, MAJOR-11 and MINOR-13, and keep the hosted page for third parties, fallback, SSO and passkeys on non-Noovoleum domains.

## Verdict

2 blockers (revocation is not enforceable on the stack; the §5 ticket design is unbound and not implementable as written), 11 majors, 13 minors. The token, claims and ACL core is sound. The fixes are wording plus small server hooks and extensions; none needs a Better Auth fork.

VERDICT: REVISE (2 blockers, 11 majors, 13 minors)
