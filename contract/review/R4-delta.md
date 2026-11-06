# R4 delta — noovoleum-auth contract

Reviewed head `42623971` (branch contract/v1); delta `f6b0677..4262397` (commits 4856984, 4262397).
Scope: the 16 R3-closure findings, plus new defects that the R1.3 edits introduced. This is a static
review only: no builds or tests were run. `C` = contract/CONTRACT.md, `S` = contract/CONSOLE.md,
`BA` = node_modules/better-auth/dist, `OP` = node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs.
Both packages are installed at 1.7.15 (package.json:3). RESOLVED means the design disposition is
adequate. It does not mean the behavior is runtime-proven.

## Closure

| ID | Status | One line + citation |
|---|---|---|
| R3-B1 | RESOLVED | C:387–398 puts the guard in `hooks.before` on authorize/consent/continue and token, and vectors assert that no code row exists. This works because consent/continue and the post-sign-in after-hook re-enter `/oauth2/authorize` via `dispatchAuthEndpoint`, which runs before-hooks (OP:7114–7120, 7219, 7285, 7319; BA/api/dispatch.mjs:188–212). The refresh replay at OP:2334–2341 also runs after the before-hook. Wording residue: R4-m1. |
| R3-B2 | PARTIAL | The signing seam is correct (BA/plugins/jwt/sign.mjs:90–103). But `jwt.sign` forces `jwks.remoteUrl`, and that disables the native JWKS endpoint, so "publication via the custom `getJwks` adapter" never publishes. See R4-B1. |
| R3-M1 | RESOLVED | S:150–157 wraps connection acquisition and runs set_config + mutation in one transaction on that connection. It covers base/transaction adapters, CLI and jobs, fails closed, and has a pooled-reuse vector. The mechanics are labelled R4-m7 (prove in spike). |
| R3-M2 | RESOLVED | C:92–97 and S:31–39 use distinct `platform_*` ids, a reserved prefix on create/rename/assign/invite, a grammar check before case-folding, and wildcard expansion that is never stored. §15 "every MUST" covers the vectors. The edit itself opened a new hole: R4-M1. |
| R3-M3 | RESOLVED | C:184–193 adds an `eligible` flag computed over target and ancestors at one revision, an effective `ceiling`, and the `can(orgSet,…)` signature, which now matches C:206. |
| R3-M4 | PARTIAL | S:84 adds a per-user/org/app revocation record and never touches the shared refresh token. But the normative CONTRACT (C:83–86 §3.5, C:156 §4.3.2, C:286–290 §7.4) never mentions that record. See R4-m3. |
| R3-m1 | RESOLVED | C:319–321: integer ≤ 2^53−1, numeric comparison, version and ETag updated atomically, and a version-only advance changes the ETag. |
| R3-m2 | RESOLVED | C:153–155: absolute HTTPS audiences, byte-exact comparison, and more than one non-userinfo resource is rejected before authorization and exchange. |
| R3-m3 | RESOLVED | C:161–163 adds the OIDC Core required/conditional claims and leaves the builder unchanged. Residue: `sid` is conditional in that builder; see R4-m6. |
| R3-m4 | RESOLVED | S:216–219 defines configured, effective and pending values and live / next-sign-in / rolling-restart behavior; controls the stack cannot honor live are read-only. |
| R3-m5 | PARTIAL | C:271–274 picks an immutable `family_created_at` copied on rotation, and the race vector is now named. The stack has no seam that can copy it (R4-m2). |
| R3-m6 | RESOLVED | S:131: OAuth audit events are unsampled; issuance counts are metrics with an explicit route-inventory exemption. |
| R3-m7 | RESOLVED | S:185–192: rows are pseudonymous from creation, PII sits in an erasable join, each sink has its own acked cursor, plus an external watchdog, a separate archive/purge role, readback and a restore drill. |
| R3-m8 | RESOLVED | S:34: auditor reads exclude `audit.pii:read` and secret/recovery material, and auditors cannot run test/retry actions. |
| R3-m9 | PARTIAL | S:197–214 adds the routes.json partition, exact `disabledPaths` and ingress precedence. Three gaps remain: S:12 is stale, `/v1` consumer and console routes are unclassified, and C:244 `/auth/sign-in` collides with that precedence. See R4-m4. |
| R3-m10 | PARTIAL | S:94–97, 107–110 add staff role changes, user delete/restore, registration policy, redirect URIs, `auth:impersonation:execute`, target exclusions and 900 s. Still missing: ban/unban, bulk session revoke and pool-org ceilings. See R4-m5. |

Closure census: 16 rows = 11 RESOLVED, 5 PARTIAL, 0 NOT RESOLVED.

## New findings (introduced by R1.3, or PARTIAL residue promoted)

### R4-B1 — BLOCKER — VERIFIED — The §4.2 key recipe fails at boot and publishes nothing

C:126–133 combines `jwt.jwt.sign` (signing) with the custom `getJwks` adapter (publication). On the
pinned stack:

- `jwt.sign` without `jwks.remoteUrl` throws at plugin construction (BA/plugins/jwt/index.mjs:24).
- `remoteUrl` requires `keyPairConfig.alg` (:25).
- Once `remoteUrl` is set, the native JWKS endpoint returns 404 (:116). The adapter's `getAllKeys` is
  then never served, so prepublication is dead.
- The provider verifies its own JWT access tokens and logout hints by fetching `remoteUrl`
  (OP:2436, OP:3110). Discovery advertises it too (OP:3260).

R3's own fix wording carried this error, and R1.3 copied it in.

**Fix:** "Signing: `jwt.jwt.sign` picks the newest key with not_before ≤ now (unchanged).
Publication: our own JWKS route at the §4.2 `{issuer}/jwks` URL serves every retained public key, and
`jwks.remoteUrl` points at it. `keyPairConfig.alg = ES256`. The native JWKS endpoint and the `getJwks`
adapter are not used. Introspection and logout-hint verification fetch that URL, so it must be
reachable from the auth pods." Add a boot vector and a JWKS-contains-future-key vector.

### R4-M1 — MAJOR — VERIFIED — Tenant `owner`/`admin` inside the platform org can mint platform staff

After the rename, the rule at C:92–97 only rejects the `platform_` prefix *outside* the platform org.
Tenant roles are "tenant-only", but nothing rejects them *inside* it:

- Better Auth gives the creator of any org, the platform org included, `creatorRole || "owner"`
  (BA/plugins/organization/routes/crud-org.mjs:83, 90).
- S:25–27 ties the tenant-admin capability set ("manage members, roles and invitations of their own
  org") to tenant `owner`/`admin` in code.
- So a tenant `owner` of the platform org may assign `platform_owner` there, bypassing
  `auth:platform.staff:manage` (S:82), step-up (S:94) and the owner invariants (S:51–56).

Before R1.3 the shared name `owner` made this the platform owner by construction. The split created
the gap.

**Fix:** "Tenant roles and the tenant-admin capability set never apply in the platform org. The write
boundary rejects them there, platform-org bootstrap assigns `platform_owner` instead of `creatorRole`,
and assigning `platform_*` requires `auth:platform.staff:manage` (`platform_owner` for owner changes)
plus step-up." Add vectors: create platform org; tenant owner/admin present in the platform org; a
platform-org member assigning `platform_*` without the permission.

### R4-m1 — MINOR — VERIFIED — The guard cites a provider validation routine that is not public, and mislabels the replay path

C:389–391 says the before-hook validates client, `redirect_uri` and `resource` "with the provider's own
validation routine". `findRegisteredRedirectUri` / `resolveTrustedRedirectUri` (OP:8172, 8207) are
not exported (oauth-provider index.mjs:231, internal.mjs:1). Only `getOAuthProviderApi().getClient`
is exported (index.d.mts:162).

C:392–393 says "code-replay path", but the replay that bypasses claims is the refresh-rotation replay
(OP:2334–2341).

**Fix:** name the exported pieces: `getClient` plus an exact registered-redirect comparison and
`resource` exact match. Unvalidated requests fall through to the provider without redirecting. Rename
the path to "refresh-rotation replay".

### R4-m2 — MINOR — VERIFIED — `family_created_at` has no write seam

Refresh rows are written with a fixed field set via `ctx.context.adapter.create`, not `createWithHooks`
(OP:1727–1740, 1743, 1773). The rotated row carries no pointer to its parent: the old row is updated
by `incrementOne`, then a separate create follows (OP:1755–1776). Neither databaseHooks nor a DB
trigger can copy the field.

The provider already propagates `authTime` through every rotation (OP:2359, 2370, 1734). That value
is set from session creation at code issuance (OP:8431, 8450).

**Fix:** "The absolute limit uses the propagated `authTime`. The `/oauth2/token` before-hook refuses
refresh when it is missing or older than 90 days." Alternatively, name a real write seam.

### R4-m3 — MINOR — VERIFIED — The org-scoped revocation record is not in the normative contract

S:84 says issuance, refresh, overflow and decisions honor the record. But C:83–86 (effective
permissions), C:156 (`orgs[]` membership) and C:286–290 (decisions) still derive access from
membership alone, so the two documents disagree. S:84 also does not say how the record is lifted
(re-grant, expiry).

**Fix:** add "minus active per-user/org/app revocation records" to §3.5 and §7.4, plus the lift rule
and a vector.

### R4-m4 — MINOR — VERIFIED — The route partition still has three holes

- S:12 still says the alias forwards "only the template and the sign-in subset". S:207–209 now
  forwards consent/continue/sign-up/reset/callbacks too.
- `/v1/orgs/{id}`, `/v1/me/orgs` (consumer bearer), `/v1/admin/*` (console) and the `/v1` invitation
  adapter have no class. S:206 lists only three server-only `/v1` routes, although S:199–200 says
  "every path".
- C:244's example page `/auth/sign-in` falls under S:213's rule "any other `/auth/*` → API", not
  `/auth/ui/*`. It would 404.

**Fix:** align S:12, classify every `/v1` route, and change C:244 to `/auth/ui/sign-in`. The
oauthProvider `loginPage`/`consentPage` must use the same paths.

### R4-m5 — MINOR — VERIFIED — Step-up list residue

S:94–97 still omits user ban/unban (S:80), bulk or end-session revocation (S:84), pool-org ceilings
(only "partner orgs" is listed) and staff add/remove (S:82, which "staff role changes" may not cover).

**Fix:** add those four entries.

### R4-m6 — MINOR — VERIFIED — `sid` in the ID token is conditional in the unchanged builder

C:161–163 lists `sid` unconditionally and also says "builder used unchanged". The builder emits `sid`
only when the client has `enableEndSession` or `backchannelLogoutUri` (OP:1581, 1594). §7.5 logout
(C:293–298) depends on `sid`.

**Fix:** "`sid` is present for clients registered with end-session or back-channel logout. Every
first-party client MUST register one."

### R4-m7 — MINOR — SUSPECTED — prove in spike: pooled attribution wrapper

S:150–157 is a sound design, but only running code can show three things:

- the Kysely/pg wrapper really runs every Better Auth base-adapter write (not only `transaction()`)
  inside BEGIN/set_config/COMMIT on the same client;
- AsyncLocalStorage context survives into `pool.connect`;
- concurrent differently attributed requests never cross.

**Spike:** two concurrent attributed writes plus one unattributed privileged write against a 1-connection
pool. Expect correct actor rows and a fail-closed rejection.

## Checks passed

- The before-hook route set is sufficient. Every code-producing path funnels through the dispatched
  `/oauth2/authorize` (OP:7114–7120). The consent row write (OP:258–276) happens after the
  `/oauth2/consent` before-hook.
- The authorization code grant is the only code grant. The default grants are authorization_code,
  client_credentials and refresh_token (oauth-provider utils-DLD37TTx.mjs:11–15). Device authorization
  is imported, not enabled.
- `impersonationSessionDuration` is a real admin option (BA/plugins/admin/types.d.mts:51).
- All `platform_*` ids fit the §2 role grammar (C:56).

## Integrity

HEAD was `42623971aca0c3068cba7716613ca831632cb7e7` before and after the review. The only working-tree
change is this untracked report. No builds, tests, installs or delegation. Counts were derived from the
finding headings: 1 BLOCKER (R4-B1), 1 MAJOR (R4-M1), 7 MINOR (R4-m1…m7).

VERDICT: REVISE (1 blockers, 1 majors, 7 minors)
