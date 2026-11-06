# Spike results: contract §15 proofs (branch `spike/proofs`)

Pins: `better-auth` 1.7.15 and `@better-auth/oauth-provider` 1.7.15. Nothing is forked and nothing under node_modules
is patched; every mechanism below uses hooks, plugin options or our own routes and tables. Every line below comes from
real runs on fxbuilder (bun 1.4.0, node 24.21.0, postgres:16). Nothing is projected.

**Latest recorded base result: P1–P9 PASS, 46 tests, 0 fail** after c2328b1's attributed resource-seed regression (hosted PR #1 checks green). The review-fix round below records the preceding 45-test run. The 21-test transcript is historical P1–P7 evidence, not the current suite count. New conformance evidence is reported separately in CONFORMANCE-RESULTS.md when available.

## How to run

```bash
bun install
NODE_BIN=/path/to/node24 bun run proofs      # = bun run build:server && bun test test/proofs.test.ts
```

`test/proofs.test.ts` starts its own `postgres:16` container on a random port and the built server (`dist/`) on a
random port. Both are removed afterwards. Fixtures go through the real paths:

- users, orgs and ceilings are created by the CLI;
- apps are created with `cli app create`;
- permissions are registered over machine tokens;
- roles are set over HTTP.

Two hosts on one server: `a.localhost:<port>` and `b.localhost:<port>`, with `ALLOWED_HOSTS` and the `Host` header.
No DNS is needed.

`NODE_BIN` is needed on fxbuilder because its PATH `node` is 22.12. On that version the HTTP server throws
`Response body's content-length of 2 byte(s) does not match the content-length of 2 byte(s)` on every response. The
deploy target (Dockerfile) is `node:24`.

### Historical P1–P7 run (fxbuilder, `~/ws/noov-proofs-final.log`)

```
(pass) P1 own JWKS + custom signer + not_before (§4.2) > ES256 tokens verify against our JWKS; a published future key is never used before not_before [3735.63ms]
(pass) P1 own JWKS + custom signer + not_before (§4.2) > no eligible key -> no token (fail closed) [934.48ms]
(pass) P2 pre-code app-access guard (§11.2) > already signed in, no app permission: access_denied/no_app_access, state+iss kept, no code row [1352.55ms]
(pass) P2 pre-code app-access guard (§11.2) > continuation: sign-in carrying oauth_query re-enters authorize; still no code row [930.75ms]
(pass) P2 pre-code app-access guard (§11.2) > consent path: access lost between consent page and consent POST; the re-entry is gated, no code row [3399.14ms]
(pass) P2 pre-code app-access guard (§11.2) > membership removed before code exchange -> invalid_grant [460.23ms]
(pass) P2 pre-code app-access guard (§11.2) > membership removed before refresh -> invalid_grant [543.15ms]
(pass) P3 pooled-connection audit attribution (CONSOLE §4.2) > concurrent, differently attributed writes on a 2-connection pool: every audit row names its own actor [2348.30ms]
(pass) P3 pooled-connection audit attribution (CONSOLE §4.2) > in-process, 1-connection pool: callback (pool.query) and promise (pool.connect) writers interleave; context never leaks [848.37ms]
(pass) P3 pooled-connection audit attribution (CONSOLE §4.2) > privileged write without context fails closed [46.96ms]
(pass) P4 two hosts, one issuer (§6.1a) > sign in on host A's /auth alias, authorize + refresh as host B's client on host B; issuer identical [1538.19ms]
(pass) P4 two hosts, one issuer (§6.1a) > a host outside the allow-list is not served as an alias (404, no cookie) [6.32ms]
(pass) P5 refresh refusal (§7.1, §7.3) > after ban [1275.97ms]
(pass) P5 refresh refusal (§7.1, §7.3) > after POST /v1/sessions/{sid}/end (client-authenticated, grant-bound) [1239.65ms]
(pass) P5 refresh refusal (§7.1, §7.3) > after sign-out [1022.46ms]
(pass) P5 refresh refusal (§7.1, §7.3) > authTime older than 90 days (and missing) [868.93ms]
(pass) P6 reserved platform_* roles (§3.6, CONSOLE §0) > outside the platform org: create-role, rename, update-member-role, invitation, add-member all rejected [1727.87ms]
(pass) P6 reserved platform_* roles (§3.6, CONSOLE §0) > tenant owner of the platform org cannot assign platform_* roles [3014.19ms]
(pass) P7 app onboarding + machine registration (§8.0, §8.1) > cli app create: one confidential client bound to the app with machine scopes apps:register + decisions [1996.80ms]
(pass) P7 app onboarding + machine registration (§8.0, §8.1) > the shared ACL_REGISTER_TOKEN path is gone [434.66ms]
(pass) P7 app onboarding + machine registration (§8.0, §8.1) > secret rotation: two secrets valid at once, old one revocable [1956.08ms]
 21 pass
 0 fail
 131 expect() calls
Ran 21 tests across 1 file. [62.07s]
$ tsc --noEmit
EXIT 0
```

### Each proof fails when its mechanism is removed (mutation runs, `~/ws/noov-mut-summary.log`)

Each mutation was applied to the final code, the full suite was re-run, and the tree was restored. Every mutation is
caught: each one turns at least one test red, and the failing tests are listed in the table.

| Mutation | Result | Failing tests |
|---|---|---|
| M1 signer ignores `not_before` (`where true`) | 19 pass, 2 fail | P1 future key never used early; P1 no eligible key → fail closed |
| M2a no `/oauth2/authorize` guard | 18 pass, 3 fail | P2 already signed in; P2 continuation; P2 consent path |
| M2b no `/oauth2/token` guard | 14 pass, 7 fail | P2 removed before exchange / before refresh; P5 ban, session end, sign-out, 90 days; P7 user token |
| M3 `set_config(..., false)` (session-scoped, leaks across pooled requests) | 20 pass, 1 fail | P3 in-process 1-connection pool |
| M4 no `azp` ↔ app binding check on `PUT /v1/apps/{app}` | 20 pass, 1 fail | P7 app A cannot register app B |
| M5 no `AsyncResource.bind` on `pool.connect` (waiter runs in releaser's context) | 20 pass, 1 fail | P3 in-process 1-connection pool |
| M6 no reserved-role check (`assertAssignable` returns early) | 19 pass, 2 fail | P6 outside platform org; P6 tenant owner of platform org |
| M7 no 90-day `authTime` check | 20 pass, 1 fail | P5 authTime older than 90 days |

M3 and M5 are not caught by the HTTP-level P3 test alone. The server's own requests rarely queue for a connection,
so the dedicated in-process test with a one-connection pool (same `server/db.ts`) is what kills them. Keep it.

## Review fix rounds (R-proofs → R-proofs-delta → R-proofs-delta2)

Commits 7ee6b22 (R-proofs B1, M1–M8, m1–m11) and 5c35cf7 (delta: B1 selector confusion, N1–N3, M5/M6/M8, m4/m7/m9).
The server now runs as a DML-only runtime role (`APP_DB_ROLE`, `RUN_MIGRATIONS=0`) and refuses to boot as owner/superuser
or without a pinned platform org. Suite: **P1–P9, 45 tests, 0 fail**, typecheck clean; acl-smoke ALL PASS; demo-local
demo-check ALL PASS (fxbuilder).

### Guard mutation runs (`~/ws/noov-mut.py`, each guard deleted alone, full suite re-run)

| Mutant | Result | Killing test |
|---|---|---|
| authorize: resource required | KILLED | P8 M1 authorize without resource |
| authorize: machine audience | KILLED | P8 M1 authorize without resource / machine audience |
| authorize: redirect_uri | KILLED | P8 M8 unregistered redirect_uri |
| authorize: client↔resource | KILLED | P8 M8 unlinked resource |
| authorize: POST body branch | KILLED | P8 M8 POST /oauth2/authorize |
| token: client_credentials resource required | KILLED | P8 M5 |
| token: banExpires | KILLED | P8 M8 session expiry / expired ban |
| token: session expiry | KILLED | P8 M8 session expiry / expired ban |
| machine: disabled client | KILLED | P8 M8/m6 |
| machine: orgs / sid / sub≠azp | KILLED | P9 machine token shape (validly signed vectors) |
| platform-org session lock | KILLED | P6 tenant owner of platform org; P9 N2 |
| N2 platform catalog + ceiling | KILLED | P9 N2 |
| N1 boot requires pin | KILLED | P9 N1 |
| M6 boot refuses owner role | KILLED | P9 M6 |
| B1 selector union **and** resolved-org hook removed together | KILLED | P9 B1 conflicting selectors |

Equivalent mutants, removed from the code rather than kept as dead guards:
- token "machine audience" re-checks at exchange/refresh: unreachable; authorize refuses machine audiences and
  `target()` refuses swapping to an ungranted resource (deleted in the follow-up commit; suite re-run 45/45).
- token "requested ?? stored" fallback: identical for single-audience grants (§4.3 rule 1), so it cannot be observed.
- B1's two layers (raw-selector union in the before-hook, resolved-org check in organizationHooks) each cover the other
  alone, by design; the combined mutant is the meaningful one.

## Per proof

| Proof | Status | Test (`describe`) | Mechanism |
|---|---|---|---|
| P1 own JWKS + custom signer + `not_before` (§4.2) | **PASS** | `P1 own JWKS + custom signer + not_before (§4.2)` | `server/keys.ts`. Our own `signing_key` table holds ES256 keys with `not_before`; private keys are encrypted with BA `symmetricEncrypt`. `GET /api/auth/jwks` is our own route in `main.ts` and lists every retained public key. `jwt({ jwks: { remoteUrl: "{issuer}/jwks", keyPairConfig: { alg: "ES256" } }, jwt: { issuer, sign } })`: with `remoteUrl` set, BA's own `/jwks` route returns 404 (`better-auth/dist/plugins/jwt/index.mjs:116`), and `jwt.sign` replaces the key lookup (`plugins/jwt/sign.mjs:25`, `:90`). The signer picks the newest key with `not_before <= now()` and throws when no key qualifies. `cli key rotate [delaySeconds]` publishes a new key (default delay 24 h). |
| P2 pre-code app-access guard (§11.2) | **PASS** | `P2 pre-code app-access guard (§11.2)` | `server/guards.ts` `authorizeGuard` + `tokenGuard`, run from the single `hooks.before`. Consent, continue and post-sign-in all re-enter `/oauth2/authorize` through `dispatchAuthEndpoint` (oauth-provider `authorize-*.mjs:7114`, `:7219`, `:7285`, `:7319`), so one `/oauth2/authorize` hook sees every code-producing path. The guard checks the client, an exact `redirect_uri` match and the client↔resource link itself, then the membership. On denial it redirects with `access_denied` / `no_app_access` plus `state` and `iss`, before `redirectWithAuthorizationCode` (`:8465`, row insert at `:8483`) can run. `/oauth2/token` re-checks the user behind the code (verification row) and behind the refresh token. |
| P3 pooled-connection audit attribution (CONSOLE §4.2) | **PASS** | `P3 pooled-connection audit attribution (CONSOLE §4.2)` | `server/db.ts` + the `acl.ts` triggers. AFTER triggers on `user`, `session`, `organization`, `member`, `invitation`, `organizationRole`, `oauthClient`, `oauthClientResource`, `oauthRefreshToken` and the ACL tables append to `audit_event`. They read `current_setting('noov.actor'/'noov.op')`. Privileged tables raise on an empty actor. Each `pg` client's `query` is wrapped on `connect`: a bare mutation runs as `BEGIN; set_config(..., true); <stmt>; COMMIT` on the same connection, and an explicit `BEGIN` (kysely transactions, our own) gets the `set_config` right after it. The actor comes from `AsyncLocalStorage`, which is set per request in `main.ts` (session user) and per CLI run. `pool.connect` callbacks are bound with `AsyncResource.bind`, because pg-pool hands a released client to the next waiter inside the releaser's async context. |
| P4 two hosts, one issuer (§6.1a) | **PASS** | `P4 two hosts, one issuer (§6.1a)` | `auth.ts`: `baseURL: { allowedHosts, fallback, protocol }`, `jwt.jwt.issuer` pinned, and `advanced.crossSubDomainCookies` (`COOKIE_DOMAIN`). `main.ts` serves `{host}/auth/*` as `/api/auth/*`, only for hosts in `ALLOWED_HOSTS`; any other host gets 404 (in prod the ingress does the rewrite). The test signs in on A's `/auth` alias, then authorizes, exchanges and refreshes as B's client on host B with the same cookie jar. `iss` is the same in the callback, the access token, the ID token and both discovery documents. |
| P5 refresh refusal (§7.1, §7.3) | **PASS** | `P5 refresh refusal (§7.1, §7.3)` | `guards.ts` `tokenGuard` runs before `handleRefreshTokenGrant` (`authorize-*.mjs:2283`) and returns `invalid_grant` when the user is banned, when the session has ended, or when `authTime` is missing or older than 90 days. Ended session: the provider nulls `oauthRefreshToken.sessionId` when the session row is deleted (`onDelete: "set null"`, `:6650`), and the guard also checks expiry. `authTime` is the value the provider carries through rotation (`:2359`). Session end: `POST /v1/sessions/{sid}/end` in `main.ts` uses `client_secret_basic`, returns 403 unless that client holds a refresh token bound to the `sid`, and deletes the session through `internalAdapter.deleteSession`. Ban, sign-out and session-end are real HTTP calls. The 90-day case moves `authTime` in the DB to 91 days (refused) and to 89 days (accepted, the control). |
| P6 reserved `platform_*` roles (§3.6, CONSOLE §0) | **PASS** | `P6 reserved platform_* roles (§3.6, CONSOLE §0)` | `guards.ts`: `roleNameGuard` (in `hooks.before`) covers `create-role` and `update-role` (rename), which must stay inside the role-name grammar so nothing gets case-folded, plus `update-member-role` and `invite-member`. `organizationHooks.beforeAddMember` covers the server-only `addMember` and org creation; `beforeAcceptInvitation` covers invitation accept. All of them use one `assertAssignable(orgId, roles, actor)`: a `platform_*` role is rejected outside the platform org, and inside it only a holder of `platform_owner` (code-fixed `auth:platform.staff:manage`) or a system/CLI actor may assign it. That is why the platform org's own tenant `owner` gets 403 even though Better Auth alone would allow the write. |
| P7 app onboarding + machine registration (§8.0, §8.1, R1.7) | **PASS** | `P7 app onboarding + machine registration (§8.0, §8.1)` | `cli app create <app> --audience <url> [--redirect <uri>]` creates the OAuth resource, one `client_secret_basic` client with `client_credentials_scopes: ["apps:register","decisions"]`, linked to the app audience plus `{origin}/v1/apps` and `{origin}/v1/decisions`, and the `acl_app(app, audience, client_id)` binding. `clientPrivileges` restricts client management to platform admins, which is also what lets machine scopes be set (`authorize-*.mjs:3757`). `RegistrationAuth` verifies the machine token: our JWKS, ES256 only, `aud` = `{origin}/v1/apps`, scope `apps:register`, `sub` = `azp`, no `orgs` or `sid`. The handler returns 403 unless `acl_app.client_id = azp`. `ACL_REGISTER_TOKEN` is removed from the server, the BFF, `deploy-demo.sh`, `acl-smoke` and the guide. The registration body no longer carries `audience`, because it is fixed at create time. |

## Secret rotation: two concurrently valid secrets (§8.0.3)

**Better Auth 1.7.15 has no native support.** The client row has a single `clientSecret` column (oauth-provider
`authorize-*.mjs:6351`). `rotateClientSecretEndpoint` (`:5121`) overwrites it in place (`:5150`), so the old secret
dies the instant the new one is issued. `allowClientKeyRotation` (`:7128`) covers `private_key_jwt` key sets only, not
secrets.

**No-fork mechanism (implemented and tested).** The provider's documented `storeClientSecret: { hash, verify }`
option is called for every secret check (`utils-*.mjs:486` from `validateClientCredentials`, `:683`).

- `hash` = SHA-256 base64url, the same as the provider's default hasher (`utils-*.mjs:451`), so existing rows still
  verify.
- The column stores `"<new hash> <old hash>"`.
- `verify` accepts a match on either hash, compared in constant time.

`cli app rotate-secret <app>` prepends a new hash and prints the new secret once. `cli app revoke-old <app>` drops the
old hash. Test `secret rotation: two secrets valid at once, old one revocable`: both secrets get tokens, then after
revoke-old the old one gets 401 and the new one 200. The console "rotate secret" (step-up) will call the same two
operations. Do not expose BA's own `/oauth2/client/rotate-secret`: it would collapse the pair back to one. It belongs
on the disabled-path list (CONSOLE §5).

## Existing checks

- **acl-smoke** (`PG_IMAGE=postgres:16 PORT_PG=56991 sh acl-smoke.sh`): **13/13 ALL PASS**. It now uses
  `cli app create` plus a machine token (`client_credentials`, `apps:register`) instead of `ACL_REGISTER_TOKEN`, and
  the body has no `audience`.
- **demo-check**: 23/23 ALL PASS against a throwaway local copy of the demo stack (`demo-local.sh`). It uses the same
  bootstrap as `deploy-demo.sh` (now `cli app create` per app), the same public URL mapped to local ports, and
  `CHECK_PUBLIC=0`. The live demo units on Terminus were **not** touched.
  - One check changed with the contract. The old check was "staff has no Warden access → `/data` 403 with a token"; it
    is now "authorize returns `no_app_access`, no code", followed by "no Warden session → 401". Under §11.2 a user
    without permission for the app gets no token at all.
- **Redeploying the hosted demo** with this branch needs a fresh demo DB, or a one-off `cli app create` per app,
  because existing `acl_app` rows have no `client_id` and existing clients have no machine scopes. The BFF now
  registers with the app's own client, and `ACL_REGISTER_TOKEN` is ignored.

## Notes and limits (for the contract, not blockers)

- **Consent row is written before the guard.** On the consent re-entry the provider stores the `oauthConsent` row
  before it calls authorize (`authorize-*.mjs:259`). Our guard then denies, so no code is created, but the consent row
  remains. Consent is not access, so this is harmless, and the test asserts that no code is created on that path.
- **Duplicated provider checks.** `authorizeGuard` repeats the provider's client, `redirect_uri` and resource checks,
  because the provider's routine is not exported. Anything it cannot validate gets a plain 400 with no redirect. A
  shared vector should pin equivalence with the provider routine on every Better Auth bump (§11.2 already requires
  this).
- **Unattributed client writes fail closed.** `oauthClient` is a privileged table. Better Auth's own client-admin
  routes therefore only work inside an attributed context (the CLI today, `/v1/admin/*` later), and an unattributed
  write raises. That is the intended fail-closed behaviour.
- **Key retirement is not built.** `signing_key` rows are never pruned (marked `ponytail:` in `keys.ts`). Retirement
  ("old keys stay ≥ max token lifetime + 24 h") is a scheduled delete to add when rotation is automated.
- **`ponytail:` limit in `db.ts`.** Only string queries are attributed. `pg` `QueryConfig` objects pass through
  unattributed. Nothing in this repo writes with them, and kysely uses strings.
