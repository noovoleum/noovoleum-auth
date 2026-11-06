# R3 closure — noovoleum-auth contract

Reviewed head: `86c9c0015a5f4552d5e3196669acda5a4a5bf451`; delta `32e6fbb..86c9c00`.
Scope: closure and defects introduced by R1.1/R1.2 only. Static source review; no builds/tests. Initial tree clean. `C` = contract/CONTRACT.md, `S` = contract/CONSOLE.md; `BA` = node_modules/better-auth/dist; `OP` = node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs. Installed better-auth and oauth-provider are both 1.7.15. RESOLVED means adequate design disposition, not implemented/runtime-proven behavior.

## Closure

### R2 security/consumers

| ID | Status | One-line reason |
|---|---|---|
| F1 | PARTIAL | C:359–370 fixes the required checks, but the named claims extension does not run before code issuance; R3-B1. |
| F2 | PARTIAL | C:220–231 pins issuer/cookies/origins, but S:12's alias subset lacks the routes needed to resume OAuth; R3-m9. |
| F3 | PARTIAL | C:166–175 requires ancestor eligibility, but the descriptor does not carry its result or ancestor statuses; R3-M3. |
| F4 | RESOLVED | C:267–277 binds decisions to the user's token/client/live session and termination to a client-owned grant; consistency/non-cacheable details belong in endpoint vectors. |
| F5 | RESOLVED | C:380–391 moves creation enforcement to databaseHooks.user.create.before and names signed context and staff/admin exceptions; registration transaction expiry/binding must be represented in §15 vectors. |
| F6 | RESOLVED | C:422–436 explicitly isolates request-local grants, maps IDs, names traceability corrections, and gates the demo/first-consumer claim. |
| F7 | RESOLVED | C:317–321 now specifies constant-time comparison and a matched 72 h retry/dedupe horizon. |
| F8 | RESOLVED | C:291–294 requires unique app/client resource equality before activation. |

### R2 evolution/console (including its minor findings)

| ID | Status | One-line reason |
|---|---|---|
| N1 | PARTIAL | C:59–60,83–94 excludes reserved-app grants, but reserving platform owner/admin contradicts tenant defaults and rename is omitted; R3-M2. |
| N2 | PARTIAL | S:76–86 fixes exact permissions; S:32–38 still says wildcard summary strings obey the no-wildcard grammar; include expansion in R3-M2's fixed catalog. |
| N3 | RESOLVED | C:23–32,162–164 specifies unknown-scope denial, duplicate JSON rejection and independent (id,scope) entries. |
| N4 | RESOLVED | C:77–79 requires every ancestor active; issuance can batch ancestor reads under C:73–74's consistent revision. |
| N5 | RESOLVED | C:87–94 gives ID identity, atomic reference updates, assigned-delete rejection and tombstones; C:83–85 defines wildcards; native rename is not claimed sufficient. |
| N6 | PARTIAL | C:177–191 closes cursor revision, SDK input and residual-size behavior, but omits the explicitly requested user-token/no-act endpoint acceptance profile; see remaining observation below. |
| N7 | PARTIAL | C:284–311 adds GET, subcodes and rollback rejection, but integer-or-build-version ordering is not a total wire rule; R3-m1. |
| N8 | RESOLVED | C:201–202,288–294 requires resource, fixes registration audience and rejects user/session-shaped credentials. |
| N9 | RESOLVED | C:322–334 defines per-subject version, app projection, ancestor invalidation and resync; event loss remains bounded, not instantaneous revocation. |
| N10 | RESOLVED | C:442–455 gates every server MUST, console invariants, mutation kills and exact dependency versions. |
| N11 | PARTIAL | S:135–143 correctly uses transactional triggers, but neither attribution alternative joins the actual pooled write; R3-M1. |
| N12 | PARTIAL | S:6–13 requires adapters and native allow-listing; a concrete route partition is still needed for option B continuations; R3-m9. |
| N13 | RESOLVED | S:154–166 separates identity gaps from dense post-commit sequence, specifies canonical digests and independent signer/verifier; sequencer privileges/settle watermark belong in implementation vectors. |
| N14 | RESOLVED | S:50–70 enables MFA, defines federated assurance/bootstrap, two-person recovery and independent alerts; actual enforcement remains gated, not proven. |
| N15 | PARTIAL | S:83–84 restricts tenant views and historical audit; an org-specific grant does not exist in the specified multi-org OAuth model; R3-M4. |
| N16 | NOT RESOLVED | C:121–125 names a custom key adapter that cannot independently filter signing and publication on this stack; R3-B2. |
| m1 | NOT RESOLVED | C:144–145,291–294 still omits audience comparison/URI profile and a named multi-resource rejection; R3-m2. |
| m2 | NOT RESOLVED | C:151 retains the ID-token “only” list that excludes mandatory OIDC claims; R3-m3. |
| m3 | PARTIAL | S:86–89 fixes scheduled rotation/unknown health, but not effective/pending/restart semantics for settings; R3-m4. |
| m4 | NOT RESOLVED | C:253–257 still has no absent-authTime policy or refresh-family race gate; R3-m5. |
| m5 | NOT RESOLVED | S:119–125 still places sampled issuance in the every-write audit list; R3-m6. |
| m6 | NOT RESOLVED | S:168–178 retains immutable PII archives, ambiguous sink cursor/custody and no restore gate; R3-m7. |
| m7 | PARTIAL | S:34 narrows auditor to read actions but does not exclude secrets or PII permission; R3-m8. |
| m8 | NOT RESOLVED | S:93–108 leaves the step-up omissions and impersonation execute/target exclusions unchanged; R3-m10. |

### R1 items marked PARTIAL / NOT RESOLVED by R2

| R1 ID (lens) | Status | One-line reason |
|---|---|---|
| SEC MAJOR-7 | RESOLVED | C:317–321 closes constant-time/retry horizon residue (F7). |
| SEC MAJOR-9 | RESOLVED | C:291–294 closes resource equality residue (F8). |
| CONS M5 | RESOLVED | C:434–436 explicitly gates the org-ID demo correction. |
| CONS M6 | RESOLVED | C:422–436 names request-local authorization, ID mapping and evidence gates. |
| EVO E01 | PARTIAL | String/array is sound, exact audience profile/multi-resource handling remains m1 → R3-m2. |
| EVO E03 | PARTIAL | C:253–257 fixes scope/lifetime intent, not absent authTime or concurrency residue; R3-m5. |
| EVO E05 | RESOLVED | C:23–32,162–164 closes unknown enums, duplicate keys and duplicate entry semantics. |
| EVO E08 | RESOLVED | C:81–94 closes role retirement/rename and wildcard forms; issuance must implement these new rules. |
| EVO E09 | PARTIAL | C:177–191 closes paging/SDK/size but not N6's token acceptance profile. |
| EVO E10 | PARTIAL | C:295–304 adds monotonic manifests without choosing their comparison type; R3-m1. |
| EVO E11 | PARTIAL | Immutable binding/restoration fixed; audience profile remains R3-m2. |
| EVO E12 | RESOLVED | C:193–202,288–294 defines resource-required machine JWTs and registration audience. |
| EVO E13 | RESOLVED | C:313–334 names envelope/version/fan-out/resync and bounded retry/dedupe. |
| EVO E16 | PARTIAL | C:151 retains the incomplete ID-token list; R3-m3. |
| EVO E17 | RESOLVED | C:442–455 adds exhaustive server/console/mutation/version gates. |
| CONSOLE C01 | PARTIAL | Reserved-app algebra fixed; reserved role-name collision/rename remains R3-M2. |
| CONSOLE C02 | PARTIAL | S:6–13 adopts new cross-org adapters but route partition is incomplete; R3-m9. |
| CONSOLE C04 | RESOLVED | S:50–70 supplies bootstrap, locked owner invariant, nondeadlocking quorum and independent recovery. |
| CONSOLE C05 | PARTIAL | S:74–89 bounds reads but auditor secrets and org-grant semantics remain R3-m8/M4. |
| CONSOLE C07 | PARTIAL | Trigger atomicity is feasible; actor correlation is not yet specified on the real connection; R3-M1. |
| CONSOLE C08 | PARTIAL | Checkpoint mechanism fixed S:154–166, trustworthy actor attribution remains R3-M1. |
| CONSOLE C09 | PARTIAL | Legal hold/archive-before-purge exists S:172–178; immutable PII/custody/restore remains R3-m7. |
| CONSOLE C10 | PARTIAL | Durable outbox and lag alert exist S:169–171; sink-specific acknowledgement/watchdog residue remains R3-m7. |
| CONSOLE C11 | PARTIAL | S:95–102 supplies freshness/CSRF/deny but not the complete dangerous-action list; R3-m10. |
| CONSOLE C12 | PARTIAL | OAuth refusal and disabled native admin paths improve isolation; execute authority/target exclusions remain R3-m10. |
| CONSOLE C13 | RESOLVED | S:9–11,109–114 disables native hard-delete/password-setting and specifies soft lifecycle/reset delivery. |
| CONSOLE C14 | PARTIAL | S:83 separates shared sessions, but scoped grant revocation needs an org-grant model; R3-M4. |
| CONSOLE C15 | PARTIAL | S:86–89 fixes scheduled rotation/checked-at/unknown, not settings enforcement/restart semantics; R3-m4. |

## Findings

### R3-B1 — BLOCKER — VERIFIED — The proposed extension is still not a pre-code app-access guard

**Regression in the fix:** C:359–370 now promises a provider extension using OP:405–417 before code issuance. Those lines are `resolveAccessTokenClaims`, not an authorize lifecycle callback. It runs at token creation (OP:2015–2028) and introspection (OP:2536 onward), not when `redirectWithAuthorizationCode` writes the code (OP:8465–8491). The public extension interface has grants, client authentication, metadata, claims and client discovery, but no authorize guard (`oauth-m0aNFIHP.d.mts:1017–1062`). Replacing postLogin with the named claims contributor therefore still issues codes to ineligible users and cannot produce the specified authorization error at that point. Refresh replay also returns before claims (OP:2333–2342).

**Fix wording:** “Use a server-side authorize/consent/continuation guard (not the claims extension) that resolves the session and validates the requested client, redirect URI and resource before emitting any OAuth redirect; apply it to every code-producing path. Token before-hooks revalidate exchange and refresh, including the replay path. The claims extension supplies claims only.” Name the actual Better Auth hook/wrapper and the validation routine it calls; require the existing vectors to assert **no code** was created, not merely token rejection. A wrapper/custom plugin is possible without a fork; the named extension alone is not.

### R3-B2 — BLOCKER — VERIFIED — One getJwks callback cannot implement the promised publication/signing split

**Regression in the fix:** C:121–125 claims the custom key adapter publishes new keys while selecting only `not_before ≤ now`. BA/plugins/jwt/adapter.mjs:16–24 uses the **same** `options.adapter.getJwks(ctx)` for publication and latest-key selection; selection filters only expiresAt, then sorts createdAt. Algorithm selection does the same (:59–64), and explicit kid lookup ignores not_before (:34–35). JWKS publishes the callback's rows (BA/plugins/jwt/index.mjs:117–139). No custom getLatestKey option exists (BA/plugins/jwt/types.d.mts:190–210).

Returning the future row signs with it immediately; filtering it out prevents prepublication. Disabling rotationInterval does not change that predicate.

**Fix wording:** “Implement the signing/publication split using `jwt.jwt.sign` plus the custom JWKS adapter: publish all retained public keys; the custom signer selects an eligible algorithm/key with not_before ≤ now and rejects future/unknown pinned kids. Preserve provider typ, issuer and payload semantics. Empty/no-eligible signing sets fail closed; bootstrap provisions an eligible initial key. Automatic fallback minting must not bypass the schedule.” The supported custom sign seam is BA/plugins/jwt/sign.mjs:24–25 and types.d.mts:161–167. Alternatively use a separately implemented JWKS endpoint and eligible-only adapter, explicitly disabling the native JWKS endpoint. A fork is not required, but the current adapter-only recipe is false.

### R3-M1 — MAJOR — VERIFIED — Trigger atomicity does not solve actor/operation attribution through the pool

**Regression in the fix:** S:144–147 offers SET LOCAL “on the same connection” or a request-scoped column but names neither a connection-binding adapter nor a column propagation mechanism. server/auth.ts:32 passes the pg pool (server/db.ts:3) to BA. Kysely acquires its own pool connection (node_modules/kysely/dist/dialect/postgres/postgres-driver.js:22–23) and releases it (:88–89). An unrelated adapter SET LOCAL is not inherited. Dynamic-role writes use the base ctx.context.adapter directly (BA/plugins/organization/routes/crud-access-control.mjs:567–575), bypassing the ALS transaction join (node_modules/@better-auth/core/dist/context/transaction.mjs:22–26,77–83). DELETE also has no new request column to supply unless an explicit preceding/write mechanism is defined.

The fallback allows **privileged** writes to commit with unknown actor and an unlinked operation despite S:148–149 promising correlation. This is a security-relevant missing seam, not trigger SQL detail.

**Fix wording:** “Wrap the actual BA database adapter/connection acquisition with authenticated request-local context. Each physical mutation runs in a transaction on the acquired connection that sets transaction-local actor/operation metadata and executes the mutation on that same connection. Cover base-adapter and transaction-adapter writes, deletes, CLI and jobs. Privileged adapters fail closed when context is absent; unknown actor is allowed only for explicitly classified system/anonymous operations. Validate with concurrent differently attributed requests and pooled-connection reuse.” Do not instruct implementers to issue SET LOCAL via pool.query before auth.api calls.

### R3-M2 — MAJOR — VERIFIED — Reserved owner/admin names forbid the tenant roles the same documents require; rename bypass omitted

**Regression in the fix:** C:92–94 and S:21–27 reserve every platform role name outside the platform org, but S:31–35 includes `owner` and `admin` and S:26–27 explicitly requires tenant `owner`/`admin`. C:398–399 also assigns self-serve owner. BA's creator role defaults to owner (BA/plugins/organization/routes/crud-org.mjs:80–100). A literal reserved-name hook rejects normal tenant provisioning. In addition, C:93 lists create-role but not update-role rename; native rename lowercases then writes the new name (crud-access-control.mjs:547–575). A permitted custom role can be renamed to security/support unless the adapter separately rejects it. Disabling browser-native mutations does not constrain a wrapper calling the same server API.

**Fix wording:** “Use distinct protected platform role identifiers (for example platform_owner/platform_admin/platform_security/platform_auditor/platform_support), with immutable code-defined exact permission sets. Tenant owner/admin remain tenant-only. Protect create, rename, membership assignment and invitation/accept paths at the shared write boundary, including platform-owner administration. Reject names outside the §2 grammar before BA case-folding. Console wildcard summaries are documentation shorthand expanded into exact catalog strings, never stored permissions.” Add create-org, self-serve owner, rename-to-reserved and mixed-role assignment vectors.

### R3-M3 — MAJOR — VERIFIED — orgFacts cannot answer the ancestor-status predicate it now requires

**Regression in the fix:** C:168–174 requires X **and every ancestor** active, but returns `{id,path,status,ceiling,revision,expires_at}` with one status. C:77–79 explicitly leaves descendants' stored status active when their ancestor is suspended. Reading status as X's stored status allows the same suspended-ancestor bypass the edit intends to close; interpreting it as effective status is not specified. Both language packages need the same security predicate, not guesses.

**Fix wording:** “The org descriptor contains `eligible: boolean`, computed from target and all ancestors including soft deletion in one declared revision; `status` remains the target's stored status for display. `ceiling` is the effective intersection of all path ceilings, projected to the authenticated app. can() requires eligible, P in effective ceiling and unexpired audience-bound facts.” An ancestor-status map is an alternative, but choose one. Issuance can batch the bounded-depth ancestor set once per snapshot; no requirement for a per-membership/per-ancestor query loop is implied.

### R3-M4 — MAJOR — VERIFIED — “Only their org's grants” has no binding in the multi-org grant model

**Regression in the fix:** S:83 promises tenant-admin revocation of only their org's grants. C:146–147 puts all eligible memberships for an app in one access token; refresh has no selected org input. The provider refresh row binds user/client/session/resources/referenceId (OP:6629–6675), not the per-org membership list, and referenceId is not defined by this contract as a single-org grant. A refresh token for user U/app X can regenerate grants for A and B. Revoking it for A also revokes B; merely filtering the UI by membership does not create isolation.

**Fix wording:** “Tenant-admin revoke removes/suspends the target membership or installs a per-user/org/app revocation record consulted by issuance, refresh, overflow and decisions; it never revokes the shared user/client refresh token or IdP session. Label the action ‘revoke this org's app access’, with residual offline lifetime. Platform-only actions revoke shared OAuth grants/sessions.” Alternatively define explicitly org-bound OAuth grants and redesign token/refresh selection consistently; do not infer them from token orgs[].

## Carried minor residue / new minor precision

### R3-m1 — MINOR — VERIFIED — manifest_version ordering is still undefined

C:300–304 accepts “an integer or the app build version”; lexical, semver and opaque SHA comparisons differ, as do mixed-type values. **Fix:** choose one wire type (prefer a nonnegative monotonic decimal release sequence), bounds and ordering, including atomic version/ETag update; define whether version-only advance changes ETag. Test 9→10, equal-different-content and old/new interleaving. This is N7's remaining residue, not a reason for a manifest framework.

### R3-m2 — MINOR — VERIFIED — R2 m1 audience profile remains

C:144–145,291–294 still lacks URI syntax/exact comparison and the multi-application-resource rejection hook; OP:803–862 supports multiple resources. **Fix:** byte-exact audience equality with no URL normalization; pick the documented absolute HTTPS URI profile, reject >1 non-userinfo resource before authorization/exchange. Trailing slash/case mismatch vectors close this.

### R3-m3 — MINOR — VERIFIED — R2 m2 mandatory ID-token claims remain excluded

C:151 still says identity claims “only” with sub/email/name/sid/auth_time, omitting standard iss/aud/exp/iat and conditional nonce/azp. **Fix:** “OIDC Core required and conditional claims plus email/email_verified/name/sid/auth_time; no orgs/roles/permissions.” Do not override the provider's standard ID-token builder.

### R3-m4 — MINOR — VERIFIED — R2 m3 settings effective/restart semantics remain

S:85–89 adds source/checked-at/unknown, not whether edits are pending a restart or already enforced. server/auth.ts:10–26,36–59 initializes these values at boot. **Fix:** each setting's vector/schema states configured/effective/pending and restart/rollout behavior; unsupported controls are read-only. This can be a compact settings table.

### R3-m5 — MINOR — VERIFIED — R2 m4 absolute-age null/race residue remains

C:253–257 retains an unconditional original-auth_time deadline; OP:2359 permits absence. **Fix:** refuse missing original authentication time, or persist an immutable original creation time across rotation and use it; declare which. Add the concurrent reuse/revoke race vector already requested in R2 rather than implying native family invalidation is serialized.

### R3-m6 — MINOR — VERIFIED — R2 m5 sampling contradiction remains

S:119–125 puts sampled oauth.token.issued in the every-write audit list, while S:169–170 forbids audit sampling. **Fix:** classify token issuance counts as metrics with an explicit route-inventory exemption; keep refresh reuse, failures and protected state changes unsampled audit events.

### R3-m7 — MINOR — VERIFIED — R2 m6 immutable PII/custody/sink residue remains

S:172–178 copies PII-bearing rows to five-year locked archives before later “moving” PII to an erasable table; that does not erase prior copies. S:169–171 still says “a cursor” for two sinks and does not name external liveness monitoring. **Fix:** pseudonymous immutable rows from creation, erasable PII joins; independent acknowledged cursor per sink, external watchdog, separate archive/purge role and restore/readback gate. Preserve legal hold and do not claim an erasure guarantee stronger than the actual retention policy.

### R3-m8 — MINOR — VERIFIED — R2 m7 auditor still implicitly receives PII read

S:34 “every …:read” includes S:33's auth:audit.pii:read, despite S:84's masking gate. Secret material is not explicitly excluded from read surfaces. **Fix:** explicit auditor read catalog excluding secret/recovery material and audit.pii; PII requires a separately authorized grant. No test/retry side effects via read roles.

### R3-m9 — MINOR — VERIFIED — Native allow-list and alias route partition still need one concrete inventory

S:8–13 says native sign-in/factors/OAuth/self-service are allowed but service aliases forward only a “sign-in subset.” C:225–227 sends all API/template paths through one overlapping /auth/* prefix and keeps token/userinfo/JWKS canonical. C:237–238 also needs staff SSO, reset and consent; S:9 disables invitation mutations while C:392–394 needs acceptance. No explicit alias partition decides where consent/continuation, signup/verification/invitation acceptance, federation callback and factors go. This is not a proven impossible option B; it is an endpoint-matrix release detail.

**Fix:** define exact public canonical, public alias, server-only and disabled paths, plus unambiguous /auth/ui/* versus API rewrite precedence. List required continuation/callback routes under the appropriate subset; invitation acceptance can be a guarded /v1 adapter. `disabledPaths` matches exact normalized paths, not glob syntax (BA/api/index.mjs:167–169), so expand /admin/* and /oauth2/*-client* summaries into exact paths from the version-pinned inventory. Gate full template paths, not only password login.

### R3-m10 — MINOR — VERIFIED — R2 m8 step-up / impersonation residue remains

S:93–108 is unchanged: staff grants, redirect URI/policy edits, pool ceilings, user ban/delete/restore and bulk revoke are not all in the step-up list. Enable versus execute and platform/recovery target exclusions remain absent. **Fix:** add those actions, a separate impersonation execute capability, explicit target exclusions, and name 900 s enforcement (or keep impersonation disabled entirely). No new workflow engine is needed.

## Remaining scoped observation / checks passed

- N6 residue: C:180 says bearer/audience-derived but does not explicitly repeat “self-issued user access tokens only, no act, one app audience.” Add that endpoint profile to the schema/vectors. Machine tokens never imply membership (C:197), so fail-closed empty/denied is already required; no additional severity finding counted.
- Ancestor evaluation cost is not a contract defect: depth ≤8 and one consistent snapshot permit a batched ancestor/ceiling query. Avoid the prototype orgAccess loop (server/acl.ts:131–139) when implementing, but do not mandate a cache or speculative performance architecture.
- Overflow revision consistency, complete-walk-only authorization and final token-size failure are now explicit (C:177–191). Cursor encoding/signing details belong in code/vectors; bind the cursor to authenticated subject, app, expiry and revision rather than trusting caller-selected scope.
- Dense sequencing is a valid direction, provided the implementation enforces the transaction lifetime/watermark and uses a separate sequence mapping or narrowly privileged sequencer compatible with S:154's reject-mutation trigger. These are implementation/vector details, not fresh majors.
- F4 is credited as a design fix: no free-form subject and no unowned sid termination. Define recent-ID-token evidence and non-cacheable single-revision decisions in endpoint vectors; the logout order must retain evidence after refresh revocation.
- No re-litigation of option B, account != access, closed/self_serve_org/pool model, separate repository, GitHub Packages or ES256. No prototype-only implementation gap is treated as a design defect where explicitly gated.

## Integrity

Final HEAD remained `86c9c0015a5f4552d5e3196669acda5a4a5bf451`; no diff to CONTRACT.md or CONSOLE.md. Only untracked change is this report. Programmatic census verified 60 closure rows (24 RESOLVED, 29 PARTIAL, 7 NOT RESOLVED) and 16 findings (2 BLOCKER, 4 MAJOR, 10 MINOR), matching the final verdict. Minor carried residues are explicitly identified rather than represented as newly introduced defects. No builds/tests, installs, implementation writes or delegation occurred; no runtime conformance is claimed.

VERDICT: REVISE (2 blockers, 4 majors, 10 minors)
