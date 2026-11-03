# R-proofs: adversarial review of the server spike proofs (spike/proofs @ bd73237)

- Reviewer: Terminus (opus). Read-only, so nothing was executed. Every claim below comes from reading the source.
- Base: `origin/contract/v1` f3f6ae0. Reviewed: `git diff origin/contract/v1...HEAD` (19 files).
- Better Auth source: this worktree has no `node_modules`. The pinned 1.7.15 sources were read from
  `/home/rpw/noovoleum/noovoleum-auth/node_modules`. `better-auth` and `@better-auth/oauth-provider` are both 1.7.15, the
  same as `package.json`.
- `OP` means `@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs`. `BA` means `better-auth/dist`.
- Spec: CONTRACT R1.7 §3.6, §4.2, §5, §6.1a, §7.1–7.5, §8.0–8.1, §11.2, and CONSOLE §0, §4.1–4.3, §5.

## Findings

### B1. BLOCKER (VERIFIED): a tenant `owner` of the platform org keeps every native power, and P6 blesses it
CONSOLE §0.2 says platform roles are "fixed, not editable", their `auth:*` permissions are "defined in code", and
"tenant roles never apply in the platform org (R4-M1) … that membership grants nothing". The implementation does
the opposite:

- `guards.ts:136` checks the platform org only for *outside* orgs, so a reserved name is allowed inside the
  platform org. The platform-org tenant owner can therefore `create-role` or `update-role` the rows `platform_owner`,
  `platform_admin`, … with any permission set inside the catalog and ceiling. `orgAccess` resolves non-builtin role
  names from `organizationRole` rows (`acl.ts:163-167`), so these rows *define* what every current and future
  platform-staff holder gets. The test asserts this as correct: `test/proofs.test.ts` P6 #2,
  `expect(r.status).not.toBe(403) // the NAME is legal in the platform org`.
- The same owner can create any non-reserved role (`staff_x`) with any catalog permission and assign it. Only the
  `platform_` prefix is gated (`guards.ts:123`).
- The builtin `owner` role *is* the whole registered catalog: `roles.owner = ac.newRole(appGrants)`
  (`acl.ts:17`), and `loadCatalog` copies every permission into `appGrants` (`acl.ts:63-65`). `orgAccess` applies
  builtin statements in every org, including the platform org (`acl.ts:166`). The creator of the platform org
  (`cli org noovoleum … owner@`) therefore gets every registered permission the platform ceiling allows.
- `ownerAc` includes `organization: ["update","delete"]` (BA `plugins/organization/access/statement.mjs:44-45`).
  `disableOrganizationDeletion` is not set, so this owner can rename the platform org's slug or delete the
  platform org (BA `routes/crud-org.mjs:171-230, 239-290`).

**Fix:**
1. In `roleNameGuard`, reject `create-role`, `update-role` and `delete-role` for any `platform_*` name in *every*
   org. Platform roles are code constants and are never `organizationRole` rows.
2. In `orgAccess`, when `m.id` is the platform org, ignore tenant roles (`owner`/`admin`/`member`/dynamic) and
   resolve only the code-defined platform roles.
3. In the platform org, reject every native org/role/member mutation by a session actor. Use `disabledPaths` or the
   before-hook, and keep only the system/`/v1/admin` adapter.
4. Flip the P6 assertion to `403`, and add a vector for "platform-org owner token carries no permissions".

### M1. MAJOR (VERIFIED by source trace): a resource chosen at code exchange escapes the §11.2 guard
- **Authorize without `resource`.** `authorizeGuard` checks the *union* of the client's linked audiences, so the
  user passes with access to any one of them (`guards.ts:31-33, 64`). The provider then stores the code with
  `resource: []` (OP:8426-8433).
- **Exchange with `resource=B`.** `toResourceList([])` returns `undefined` (`utils:354-357`), so
  `checkVerificationValue` skips its subset check and accepts B (OP:2113-2121). `tokenGuard` evaluates
  `arr(val.resource ?? …)`. Since `[]` is not nullish, the result is `[]`, the guard falls back to the union
  again (`guards.ts:83`), and it never reads `b.resource`.
- **Refresh is safe.** The refresh row stores `resources=[B]` (OP:1794), and `tokenGuard` refresh then checks B
  (`guards.ts:96`). The leak is one access token (plus ID token) per code.

Impact: for a client linked to two app audiences, a user with access to A alone gets an `aud=B` token. Its B
permissions in `orgs[]` are empty, but §11.2 says "no tokens are issued". The same path yields a user token for
`{origin}/v1/apps` or `/v1/decisions`, because every `cli app create` client is linked to both (`cli.ts:236`). Then
the only barrier is `verifyMachineToken`'s `orgs`/`sub` checks, which are themselves untested (M8).

**Fix:**
- `tokenGuard`: use `arr(b.resource)` when present, else the stored list. Refuse an empty effective list with
  `invalid_target` (this also closes M5b).
- `authorizeGuard`: treat a missing `resource` as `invalid_target` (§6.2 already requires `resource`).
- Vector: authorize with no resource, then exchange with a sibling or machine resource → refused.

### M2. MAJOR (VERIFIED): the jwt plugin still mints session JWTs on every `get-session`. This is a second token path with no gate
`disabledPaths: ["/token"]` (`auth.ts:42`) removes the endpoint but not the plugin's after-hook:

- The hook runs on `/get-session` and sets `set-auth-jwt` unless `disableSettingJwtHeader` is set
  (BA `plugins/jwt/index.mjs:193-205`).
- The token is signed by our `keys.ts sign` with the production key (`sign.mjs:88-103`).
- `payload` = the full `session.user`, and `typ` is absent.
- `aud` = `options.jwt.audience ?? baseURLOrigin` (`sign.mjs:80-82`). With dynamic `baseURL`, that is the
  *request host's origin* (BA `context/helpers.mjs` `resolveRequestContext`: `options.baseURL = getOrigin(…)`). So
  `https://dashboard.noovoleum.com/auth/get-session` yields `iss` = issuer, `aud` = `https://dashboard.noovoleum.com`,
  and `sub` = the user.

There is no §11.2 check and no audit. Only consumer-side `typ` and required-`orgs` checks reject this token.
Hand-rolled verifiers often skip `typ`. The `main.ts:197` bridge calls `auth.api.getSession` before *every*
`/api/auth/*` request, and that call is dispatched through the same after-hooks. The result is one DB read,
decrypt and ES256 sign per request, discarded.

**Fix:** set `jwt({ disableSettingJwtHeader: true, … })`. In `keys.ts sign`, refuse a payload whose header `typ` is
not one we issue (`at+jwt`, `JWT` for ID tokens, `logout+jwt`). Add a test: `get-session` returns no
`set-auth-jwt`.

### M3. MAJOR (VERIFIED): `POST /v1/sessions/{sid}/end` does not fire back-channel logout or revoke access tokens; the code comment says it does
- `main.ts:217-219` calls `internalAdapter.deleteSession` from plain Effect code.
- `deleteWithHooks` passes `context = tryGetCurrentAuthEndpointContext()`, which is `undefined` outside an endpoint
  (BA `db/with-hooks.mjs:116-117`).
- The provider's `session.delete.before` returns at `if (!hookCtx) return;` (OP:7158-7160), so there is no logout
  plan, no access-token revocation and no back-channel delivery.
- §7.5 requires "fires back-channel logout to other clients holding that `sid`".
- P5 only proves refresh refusal, which the guard's session lookup provides. The comment at `main.ts:217` is false.

**Fix:** delete the session inside an endpoint context. Options: a tiny server-only plugin endpoint called
through `auth.api.*`, or `runWithEndpointContext`. Then add a test with a stub `backchannel_logout_uri` that asserts
the logout token arrives.

### M4. MAJOR (VERIFIED): BA's `/oauth2/client/rotate-secret` stays mounted, on every alias host
SPIKE-RESULTS says "Do not expose BA's own `/oauth2/client/rotate-secret` … It belongs on the disabled-path list".
`auth.ts:42` disables only `/token`, so the route is live (OP:5647-5657, handler OP:5121-5153).

It writes a *single* `storeClientSecret(new)` hash, so the old secret dies at once and the §8.0.3 overlap is
gone. It is gated only by admin session + client ownership. Under option B, that session cookie is valid on every
`*.noovoleum.com` host.

**Fix:** add `/oauth2/client/rotate-secret` (plus `/oauth2/update-client` and `/admin/oauth2/update-client`) to
`disabledPaths` now. Add a route-inventory assertion that it returns 404.

### M5. MAJOR (VERIFIED): §5 machine-token rules are not enforced
- **(a) Lifetime is 3600 s, not ≤ 600 s.** `createUserTokens` uses `opts.m2mAccessTokenExpiresIn ?? 3600` for
  user-less grants (OP:1959). `auth.ts:64` sets only `accessTokenExpiresIn`.
- **(b) Missing `resource` is not refused.** §5 says "a request without it is rejected with `invalid_target`,
  never answered with an opaque token". With no resource, `resolveResourcePolicy` returns `audienceClaim: undefined`
  (OP:793-802), and `createUserTokens` issues an opaque token (OP:1979, OP:2030-2038). `tokenGuard` has no
  `client_credentials` branch (`guards.ts:77-98`). The same holds for `authorization_code` without a resource.
- P7 asserts neither `exp` nor the no-resource case.

**Fix:** set `m2mAccessTokenExpiresIn: 300` (or 600). In `tokenGuard`, for every grant, throw `invalid_target`
when the effective resource list is empty. Add vectors for both.

### M6. MAJOR (VERIFIED): the app role owns the audit triggers and `audit_event`, so it can disable, alter or rewrite them
- `migrate()` runs as the runtime `DATABASE_URL` role on every boot (`main.ts:267-273`, `acl.ts:23-31`). That role
  creates `noov_audit()`, the triggers and `audit_event`, and BA's `runMigrations` makes it the owner of every
  audited table.
- A table owner can `ALTER TABLE … DISABLE TRIGGER`, `CREATE OR REPLACE FUNCTION noov_audit`, and
  `UPDATE/DELETE audit_event`.
- `set_config('noov.actor', …)` is callable by any session, so a forged actor is one statement away.
- CONSOLE §4.3 requires: an append-only table, with no UPDATE/DELETE grant plus a reject-mutation trigger, and
  "who can alter the triggers or schema is limited to the migration role".

P3 proves attribution only; nothing proves integrity.

**Fix:**
- Run schema migrations as a separate owner role in a deploy job.
- Give the runtime role DML on the BA/ACL tables, `INSERT` only on `audit_event` (no ownership), and no ownership of
  the audited tables or the function.
- Add a `BEFORE UPDATE OR DELETE` reject trigger on `audit_event`.
- Add a test that runs as the runtime role and expects `permission denied` on `ALTER TABLE member DISABLE TRIGGER`,
  `UPDATE audit_event` and `DROP TRIGGER`.

### M7. MAJOR (VERIFIED): the platform org is identified by a mutable slug
- `isPlatformOrg` and `canManageStaff` key on `slug = PLATFORM_ORG_SLUG` (`guards.ts:101, 109-118`).
- Slug is writable via `/organization/update` by anyone holding `organization:update` (owner/admin of that org;
  BA `crud-org.mjs:196-216`).
- Renaming the platform org breaks every staff check: fail-closed DoS. It also frees `noovoleum` for another org,
  which then passes `isPlatformOrg`, so that org's owner may create `platform_*` role rows.
- CONSOLE §0.1 says the platform org "cannot be deleted or re-classified".

**Fix:** pin the platform org by immutable id (an env var or a one-row config table written at bootstrap). Reject
slug/delete on that id in the before-hook (or disable those routes). Add a test: rename attempt → 403.

### M8. MAJOR (VERIFIED by reading tests): load-bearing guard branches survive deletion with all 21 tests green
Each of these mutants survives the current suite:

| Mutant | Why it survives |
|---|---|
| Remove `authorizeGuard`'s redirect_uri check (`guards.ts:58-59`) | No test sends an unregistered `redirect_uri`. A denial then 302s to an attacker URI: an open redirect. |
| Remove the client↔resource check (`guards.ts:61-63`) | No test sends an unlinked resource. |
| Always read `ctx.query` (drop the POST-body branch, `guards.ts:52`) | Every test uses GET. With the mutant, a `POST /oauth2/authorize` with a form body gives the guard an empty `q` → `return` (`guards.ts:54`). The provider reads the body (OP:8072) → **code issued with no access check**. |
| Drop `"orgs" in payload`, `"sid" in payload` or `sub !== azp` in `verifyMachineToken` (`guards.ts:160`) | The "user access token rejected" assertion in P7 #2 is masked: that token has `aud=https://nexus.test`, so `jwtVerify` rejects it on audience before these checks run. |
| Drop `s.expiresAt <= new Date()` (`guards.ts:94`) | P5 only deletes sessions; it never expires one. |
| Drop the `banExpires` branch (`guards.ts:91`) | Untested in both directions. |
| Replace `prompt=none` handling | §11.2 explicitly requires `prompt=none` to fail closed; it is untested. |

**Fix:** add the vectors listed in "Proposed missing mutations" and record each kill in SPIKE-RESULTS.

### Minors

- **m1. MINOR (VERIFIED): `tokenGuard` fails open on a lookup miss** (`guards.ts:81, 89`). It re-implements the
  provider's token hashing (`sha`). If `storeTokens`, `prefix` or `formatRefreshToken` are ever configured, the row
  is not found and the guard `return`s while the provider still finds its row. Fix: when `grant_type` is
  code/refresh and no row is found, throw `invalid_grant`. This is safe because the provider would refuse an
  unknown token anyway.
- **m2. MINOR (VERIFIED): `arr()` calls `JSON.parse` on attacker input** (`guards.ts:15`). `resource=[x` →
  `SyntaxError` → 500 instead of a 400. Fix: use JSON parsing only for DB columns, and `Array.isArray`/string for
  request input.
- **m3. MINOR (VERIFIED): rough edges in the `db.ts` query wrapper.**
  - `MUTATION` misses `merge`, `copy … from`, `truncate`, and comment-prefixed or `select fn()` writes
    (`db.ts:251`). Privileged tables still fail closed; open tables lose attribution.
  - A multi-statement string starting `begin; insert …` runs before `setCtx`, and it leaves `inTx = true`
    after its own commit, so later bare mutations on that connection skip wrapping (`db.ts:260-270`).
  - `inTx` is per connection, not per checkout. A caller that uses one checked-out client concurrently outside a
    transaction can interleave two auto-wraps, so B's `set_config` overwrites A's inside A's transaction.
  - Each bare mutation costs 4 round trips (begin, set_config, stmt, commit) on hot paths (session, refresh
    rows). You can make it 3 by sending `begin; select set_config('noov.actor', <escapeLiteral>, true), …` as one
    simple query.
  - Fix: tighten the regexes (`^\s*(?:--[^\n]*\n|/\*.*?\*/|\s)*`), refuse multi-statement text in the wrapper,
    and document single-flight use per client.
- **m4. MINOR (VERIFIED): audit coverage gaps.**
  - `account` (passwords, IdP links), `oauthResource` (audience config), `signing_key` (`key.rotated`),
    `oauthConsent` and `acl_audit` have no trigger (`acl.ts:35-39`).
  - `user` is `open`, yet `user.role` (the root privilege: `clientPrivileges`, `requireAdmin`) and `banned` live
    there, so an unattributed role write is allowed.
  - Fix: add the tables, and add a column-conditional raise on `user` when `role` or `banned` changes without an
    actor.
- **m5. MINOR (VERIFIED): key-management rough edges.**
  - Private keys are encrypted with raw `BETTER_AUTH_SECRET` (`keys.ts:8, 20, 37`), not BA's versioned
    `secretConfig`. Rotating the cookie/HMAC secret makes every signing key undecryptable: a fail-closed outage.
  - `cli key rotate <n>` accepts `0` or negative values (`cli.ts:256`), which breaks "published ≥ 24 h before
    first use".
  - `sign()` reads the DB, decrypts and imports a key on every token (`keys.ts:34-38`).
  - The provider's self-verification fetches `remoteUrl` over the public edge.
  - Fix: use a dedicated `KEY_ENCRYPTION_SECRET` (or versioned secrets), require `delay ≥ 86400` unless `--force`,
    cache the imported key per kid, and point `remoteUrl` at an internal address only if discovery is overridden.
- **m6. MINOR (VERIFIED): `verifyMachineToken` gaps** (`guards.ts:156-165`). It does not check `typ: at+jwt`,
  accepts an array `aud` (R1.7 says decisions `aud` is "exactly" the value), and keeps accepting tokens of a
  since-disabled client until `exp` (3600 s today, M5). Fix: check `typ`, require `aud === expected` or a
  single-element array, and check `oauthClient.disabled` for the `azp`.
- **m7. MINOR (VERIFIED): the `/auth/*` alias in `main.ts` is broader than CONSOLE §5.**
  - It forwards *every* BA path, including canonical-only token/userinfo/discovery and `/admin/*`
    (`main.ts:190-195`). CONSOLE §5 requires public-alias paths only, with everything else 404.
  - `aliasHosts` is an exact set, while BA's `allowedHosts` accepts wildcards (BA `utils/url.mjs:184-189`), so
    the two lists can silently diverge.
  - `/v1/sessions/{sid}/end` is served on every host, although it is classed "server-only".
  - Host spoofing is not a bypass today: BA ignores `X-Forwarded-Host` while `trustedProxyHeaders` is unset, and
    `main.ts` reads only `Host`. Keep both in lockstep if either changes.
  - Fix: add a public-alias path allow-list in the bridge, and reject `*` in `ALLOWED_HOSTS`.
- **m8. MINOR (VERIFIED): `no_app_access` denials write no audit event** (`guards.ts:65-73`). CONSOLE §4.1 lists
  `oauth.denied.no_app_access` as unsampled. Fix: insert one `audit_event` row in the deny branch.
- **m9. MINOR (VERIFIED): machine scopes are requestable in user flows.** `cli app create` leaves `client.scopes`
  unset, so authorize validates against `opts.scopes`, which includes `apps:register` and `decisions` (OP:8322,
  `auth.ts:61`). A user can obtain a user token carrying `scope=apps:register`. `verifyMachineToken` still rejects
  it on `orgs`/`sub`. Fix: set the client `scope` to the user scopes at create time, or set `allowedScopes` on the
  machine resources.
- **m10. MINOR (VERIFIED): `ACL_REGISTER_TOKEN` is gone from the code but still in the docs** (`README.md:19, 33`).
  Fix: update the README.
- **m11. MINOR (VERIFIED): `verifyClientBasic` can 500 on malformed input.** `decodeURIComponent` throws `URIError`
  on a malformed `%`, which surfaces as a 500 defect on `/v1/sessions/{sid}/end` (`guards.ts:174`). Fix: wrap it
  and return `null`.

Observation, not numbered (owned by the ACL/§3.5 ticket): `orgAccess` intersects only the member org's own ceiling.
It ignores ceilings on ancestor paths, org `status`, and org-access revocations (`acl.ts:151-172`), so the §11.2
guard's "current effective membership" is the v0 rule, not §3.5.

## Sound (verified)

- **Every user code path goes through the guard.** Consent (OP:291), continue selected/created/postLogin
  (OP:313, 324, 337) and the post-sign-in after-hook (OP:7219, which also covers Authentik callbacks via the
  set-cookie matcher) all call `runOAuth2Authorize` → `dispatchAuthEndpoint`, which runs `hooks.before`
  (BA `api/dispatch.mjs:188-212`). The hook sees `path` = `endpoint.path`, so trailing slashes and the alias cannot
  dodge it.
- **No other code-producing grant is enabled.** Device and CIBA are not enabled. Default grants are only
  code/client_credentials/refresh (`utils:11-15`). `request_uri` fails without `requestUriResolver` (OP:8268-8277).
  Request objects are refused. Dynamic registration is off (OP:6927).
- **The guard's parameter source matches the provider's** (`getAuthorizationRequestParameters`, OP:8071-8073), and
  it shares the provider's cached `ctx.context.session`.
- **Redirect-uri check is equal or stricter.** The guard uses exact `includes`; the provider adds loopback-port
  leniency (OP:8172-8191). Denial redirects only to a registered URI.
- **The refresh guard runs before the rotation-replay fast path** (OP:2343-2356), so ban, session and 90-day checks
  cover replays. `authTime` propagation through rotation is confirmed.
- **Two-secret rotation.** `verifySecret` is constant-time per hash, uses the provider's hash format
  (`utils:451-454`), and is called from `validateClientCredentials` (`utils:486`). `revoke-old` keeps only the
  newest hash.
- **Signing keys.**
  - `not_before` selection uses the DB clock for both insert and select, so pod clock skew is irrelevant
    (`keys.ts:23, 35-36`).
  - No eligible key → throw (fail closed).
  - The JWKS holds only `exportJWK(publicKey)` plus kid/alg/use.
  - `typ: at+jwt` is preserved through the custom signer.
  - `remoteUrl` disables BA's `/jwks` (BA `jwt/index.mjs:116`); our route wins because static beats wildcard.
- **`set_config(…, true)` is transaction-local; error paths roll back.**
  - The auto-wrap rolls back on any failure (`db.ts:271-280`).
  - `END` clears `inTx` before executing, so a failed commit cannot leave the flag set.
  - Kysely's `begin`/`commit` strings are recognized (kysely `postgres-driver.js:49-55`).
  - `AsyncResource.bind` on the callback path, plus promise continuations on the promise path, is correct. The
    in-process 1-connection test is the right oracle (mutants M3 and M5).
- **Reserved-name write paths outside the platform org are all covered**: create-role, update-role rename (with the
  grammar check before BA's `normalizeRoleName`), update-member-role (string/array/comma), invite-member,
  `beforeAddMember` (server-only `addMember` plus the org-create creator path, BA `crud-org.mjs:85-90`) and
  `beforeAcceptInvitation` (inviter's *current* role). The `??` vs BA's `||` difference on `organizationId` fails
  closed.
- **`ACL_REGISTER_TOKEN` is gone from server, BFF, deploy and smoke.** Registration binds `azp` to `acl_app.client_id`
  and `audience` is immutable.
- **`/v1/sessions/{sid}/end` authentication is correct**: client_secret_basic via the same `verifySecret`, 403
  unless that client holds a refresh row for the sid, tested for 401/403/204.

## Proposed missing mutations (each must turn a test red)

1. `authorizeGuard` reads `ctx.query` only. Vector: `POST /oauth2/authorize` with a form body for a no-access user
   → `no_app_access`, and no code row.
2. Drop the redirect_uri check. Vector: no-access user plus an unregistered `redirect_uri` → 400, and no
   `Location` to that URI.
3. Drop the client↔resource check. Vector: unlinked resource → 400.
4. `tokenGuard` ignores `b.resource` (current code = mutant). Vector: authorize with no resource, then exchange and
   refresh with a sibling or machine resource → `invalid_grant`/`invalid_target` (M1).
5. Drop each of the `orgs`/`sid`/`sub===azp` checks in `verifyMachineToken`. Vector: a user token with
   `aud={origin}/v1/apps`, obtained via (4) before the fix or minted directly with the signer in-process →
   `PUT /v1/apps/*` 401.
6. Drop `s.expiresAt <= now`. Vector: set `session."expiresAt"` in the past → refresh `invalid_grant`.
7. Ban with `banExpires` in the past → refresh 200; with a future `banExpires` → `invalid_grant`.
8. `prompt=none` with an existing session and no access → `access_denied`/`no_app_access`, and no code row.
9. Remove `disableSettingJwtHeader` (after the M2 fix). Vector: `get-session` carries no `set-auth-jwt`.
10. Back-channel: `/v1/sessions/{sid}/end` → the stub `backchannel_logout_uri` receives a logout token (M3).
11. Platform-org tenant owner: create-role/update-role `platform_*`, org update slug, org delete → 403. Their token
    carries no permissions in the platform org (B1, M7).
12. Runtime DB role: `ALTER TABLE member DISABLE TRIGGER`, `UPDATE audit_event` → permission denied (M6).
13. Machine token `exp − iat ≤ 600`. `client_credentials` without `resource` → `invalid_target` (M5).
14. `POST /api/auth/oauth2/client/rotate-secret` → 404 (M4).

## Snapshot

`git rev-parse HEAD` = `bd73237904963d426fc2e96e9e554cd3a6826165` at the start and at the end of the review. The
worktree was clean except for this report.

VERDICT: REVISE (1 blockers, 8 majors, 11 minors)
