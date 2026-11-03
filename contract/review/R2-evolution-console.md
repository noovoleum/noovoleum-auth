# R2 delta review: evolution + console (contract/v1 @ 32e6fbb)

## Evidence

- Reviewed `CONTRACT.md` and `CONSOLE.md` at **32e6fbb** (DRAFT R1), as the brief specifies. HEAD moved during the review: `599f5f0` (the R2 security/consumers report) and then `dbc9699` ("R1.1"), which edits CONTRACT §4.4, §6.1a, §7.4–7.5, §8.2, §9 and §11.2/§11.4, plus §13. CONSOLE.md is unchanged. None of the R1.1 hunks close a finding below, except the §9 retry horizon and constant-time comparison (noted under N9). Line numbers below are for 32e6fbb.
- Ground truth: `server/{acl,auth,main}.ts`, `web/src/console/{data.ts,pages/*.tsx}`. Pinned versions: `better-auth` 1.7.15 and `@better-auth/oauth-provider` 1.7.15, both read from their package.json.
- Abbreviations: **P** = `node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs`; **BA** = `node_modules/better-auth/dist/`; **ORG** = `BA/plugins/organization/`; **CORE** = `node_modules/@better-auth/core/dist/`.
- The review was static only. Nothing was built, tested or executed against a live system. VERIFIED means the cited text or source establishes the finding.
- Git state: the tree was clean at the start apart from this report. The orchestrator committed the sibling files.

## Closure: R1-evolution vs CONTRACT.md R1

| R1 | Status | Reason |
|---|---|---|
| E01 aud | PARTIAL | §4.3.1 accepts a string or an array, with one app resource plus optional userinfo. Missing: an exact-compare/no-normalization rule for audiences, and an issuance-side rejection of multi-resource requests. P:803–862 happily builds `[A,B,userinfo]`. → m1 |
| E02 instant cut-off | RESOLVED | §7.4 states that introspection is not authz, and adds `/v1/decisions` with deny-on-error. |
| E03 refresh family / absolute life | PARTIAL | §7.2 now names the real `(client,user)` scope, and §7.1 adds a 90-day absolute limit via a token hook. Missing: null-`authTime` handling (P:2359) and the upstream invalidate race (P:1658–1665) recorded as a gate. → m4 |
| E04 login_ticket | RESOLVED | Superseded by ratified option B. |
| E05 unknown data | PARTIAL | `nv_crit`, required-field fail-closed and kind/permission rules all landed. Residue: unknown `scope` → `org` widens authority, duplicate org ids are now legal, and there is no duplicate-JSON-key policy. → N3 |
| E06 grammar | RESOLVED | The §2 table is coherent. The CONSOLE strings violate it. → N2 |
| E07 hierarchy invariants | RESOLVED | §3.1–3.3 cover depth, path, reparent atomicity, delete-with-children and one snapshot. Status inheritance is a new gap. → N4 |
| E08 algebra | PARTIAL | Union ∩ catalog ∩ every path ceiling, with empty meaning nothing. Missing: role rename/delete semantics (a stack hazard) and wildcard forms other than `*:*`. → N5 |
| E09 overflow | PARTIAL | Whole-JWT byte budget, a bearer endpoint, no `aud` parameter, and fail-closed errors all landed. Missing: snapshot consistency across pages, an SDK path that consumes the list, and what happens when the token is still over budget. → N6 |
| E10 registration concurrency | PARTIAL | If-Match/428/412 and normalized no-op landed. Missing: rolling-deploy rollback/flap protection, a GET for the ETag, and omitted-field semantics. → N7 |
| E11 durable identity | PARTIAL | Immutable audience, tombstones, explicit restore and never-reassigned app ids landed. The audience grammar and comparison rule are still missing. → m1 |
| E12 machine tokens | PARTIAL | The §5 profile landed. The registration-API audience is unspecified, and without `resource` the provider issues an **opaque** token. → N8 |
| E13 events | PARTIAL | Outbox, Standard Webhooks bytes, window, dedupe, rotation, envelope and hint semantics landed. Missing: subject grammar, subscription scope, descendant invalidation and named resync endpoints. → N9 |
| E14 errors | RESOLVED | The status/code table, class fallback, Retry-After and JSON pointers landed. The 409 sub-code residue is folded into N7. |
| E15 majors / SDK semver | RESOLVED | §1.5 and §1.7. |
| E16 schema / issuer | PARTIAL | The issuer path, `typ`, check order and leeway landed. The ID-token "only" list drops mandatory OIDC claims. → m2 |
| E17 vectors | PARTIAL | The §15 gate exists, but its server-vector list omits most server-side MUSTs and all of CONSOLE. → N10 |

## Closure: R1-console vs CONSOLE.md R1

| R1 | Status | Reason |
|---|---|---|
| C01 platform roles | PARTIAL | Fixed roles are defined in code. However, BA predefined roles are org-global, and `*:*` expands into the reserved `auth` app. → N1 |
| C02 native endpoints | PARTIAL | The `/v1/admin/*` ground rule landed. Native `/api/auth/*` is still mounted wholesale (`main.ts:117`) and, under option B, is reachable on every service domain. The existing org-admin half calls native routes from the browser. → N12 |
| C03 platform_admin flag | RESOLVED | §0.4 removes the flag and recomputes from the DB, with deny on error. |
| C04 owner quorum / recovery | PARTIAL | The deadlock is removed and the locked 1–3 invariant is stated. Native owner counts are unlocked (ORG/routes/crud-members.mjs:293–302), and the break-glass design is not realistic. → N12, N14 |
| C05 read scope matrix | PARTIAL | The page table has read/write/scope columns. The org-admin scopes on global sessions/audit leak across tenants, and auditor "read everything" does not exclude secrets. → N15, m7 |
| C06 coverage | RESOLVED | The family table plus the CI route-inventory gate landed. The sampling contradiction is m5. |
| C07 audit atomicity | PARTIAL | "Wrap in the same transaction" cannot be done for role CRUD or OAuth-client CRUD on the stack. → N11 |
| C08 tamper evidence | PARTIAL | Signed checkpoints, object lock and a migration role landed. A gap-free `seq` cannot be had from PG sequences under rollbacks, and the row hash is not canonical. → N13 |
| C09 retention / PII | PARTIAL | Archive-before-purge and legal hold landed. PII in 5-year object-locked archives conflicts with erasure, there is no purge identity, and there is no restore drill. → m6 |
| C10 SIEM delivery | PARTIAL | Outbox, no sampling, ack cursor and lag alert landed. One cursor serves two sinks, and shipper liveness needs an external watchdog. → m6 |
| C11 step-up | PARTIAL | The definition, binding, CSRF rule and rate limits landed. The action list still misses staff grants, redirect URI/policy edits, pool ceilings, ban/delete and bulk revoke. → m8 |
| C12 impersonation | PARTIAL | Off by default, 15 minutes, no OAuth, both actors audited. The separate execute permission and target exclusions are dropped, and the native endpoint stays mounted. → m8, N12 |
| C13 deletion / reset | PARTIAL | Soft delete/restore semantics are stated. Native hard-delete and set-password routes are not disabled. → N12 |
| C14 sessions | PARTIAL | IdP sessions vs grants are separated, with residual lifetime and back-channel state. The org-admin scope on shared sessions is new trouble. → N15 |
| C15 settings / system truth | NOT RESOLVED | Pages 10/11 are unchanged in substance. A bare "rotate key" remains. → m3 |

## New findings

### N1 — BLOCKER — VERIFIED — Platform roles leak into every tenant: BA predefined roles are org-global, and `*:*` includes `auth:*`

**Evidence:**
- CONSOLE §0.2 (`:13–24`) defines the platform roles `owner`, `admin`, `security`, `auditor` and `support` in code. It guards only "org-level custom roles cannot hold any `auth:platform.*`".
- BA accepts every key of `orgOptions.roles` as a valid role in **any** org:
  - member role update: ORG/routes/crud-members.mjs:311–312;
  - invitations: ORG/routes/crud-invites.mjs:106–107.
  The current code already shares one `roles` map across all orgs and copies the whole catalog into `admin` (server/acl.ts:16–19, 40–43).
- `owner` and `admin` collide by name with the tenant defaults.
- Effective permissions read role statements without regard to which org the role sits in (acl.ts:136). Contract §3.5 (`:76–79`) expands a stored `*:*` "against the current catalog", which includes the reserved app `auth` (§2 `:57`).
- CONSOLE pages 2/3/8/9 (`:56–63`) deliberately give `auth:*` meaning inside tenant subtrees.

**Impact:** a tenant owner whose org ceiling is `*:*` (a plausible "full partner") can assign the static `security` or `admin` role to themselves or a member, through native `update-member-role` or an invitation. The result is staff-designed `auth:*` powers (org create/reparent/suspend, session revoke, audit read) in their subtree. "Fixed platform roles" reads as isolation, but it is not.

**Fix wording:** "Platform roles are not Better Auth predefined roles. Their names are reserved, and a before-hook on add-member, update-member-role, invitation create/accept and create-role rejects them in every org except the platform org. Tenant defaults (`owner`/`admin`/`member`) carry no `auth:*` permission. Expansion of `*:*` and `<app>:*` excludes reserved apps (`auth`, `platform`, `system`) for every org except the platform org, and no non-platform ceiling may contain a reserved-app permission. Org-admin `auth:*` powers named in CONSOLE §2 come from an explicit, fixed tenant-admin capability set, not from the platform roles."

Vectors:
- a tenant owner assigns `security` (rejected);
- a `*:*` partner ceiling yields no `auth:*`;
- a platform `admin` and a tenant `admin` get disjoint `auth:*` sets.

### N2 — MAJOR — VERIFIED — Every CONSOLE permission string violates contract §2 grammar

**Evidence:** CONSOLE `:15,55–65` uses `auth:platform.read`, `auth:org.manage`, `auth:audit.pii`, `auth:system.manage` and `auth:platform.*`. Contract §2 (`:54`) requires exactly `app:resource:action` with no `*`. The existing parser splits at the last colon (`acl.ts:99`) and would read resource `auth`, action `platform.read`. That action fails the action regex (`:52`; `acl.ts:47,56`).

**Fix:** rewrite them as `auth:platform:read`, `auth:org:manage`, `auth:audit:export`, `auth:audit.pii:read`, and so on. Replace `auth:platform.*` with an explicit list or a "resource prefix" rule defined in §2. Add a vector that validates the CONSOLE catalog against the §2 grammar.

### N3 — MAJOR — VERIFIED — Unknown-value rules contradict themselves, and duplicate org entries are now legal but unspecified

**Evidence:**
- §1.2 (`:24–27`) says "Unknown values MUST NEVER grant access", then says "an unknown `scope` … is treated as `org`". That grants the entry's permissions on its org. A future narrower scope (for example a unit-only or delegated scope) is therefore silently widened by v1 consumers, unless the issuer remembers to list it in `nv_crit`, which nothing requires.
- "most restrictive value" is not defined per enum (kind, status, origin, scope, registration policy).
- §4.4 (`:144–145`) now emits **two entries with the same org id** (`org` + `subtree`). R1 E05's vector "duplicate org entries rejected" now contradicts the contract.
- §4.3.2 (`:130`) sorts by `id` only, so the tie-break is undefined, and no merge rule exists.
- There is still no duplicate-JSON-key policy.

**Impact:** TS `Map`-by-id and Go `map[string]` collapses keep different entries. Byte-level fixtures diverge. Unknown-scope handling differs by implementer.

**Fix wording:**
- "An org entry with an unknown `scope` grants nothing (it is ignored for authorization); a new scope that widens authority is added as a critical claim."
- "At most one entry per `(id, scope)`; entries sort by `(id, scope)` with `org` < `subtree`; consumers evaluate each entry independently (no merge)."
- "A JSON object with duplicate member names is invalid (fail closed)."
- "For each enum, §15 schemas name the fail-closed interpretation." The interpretations are: status → not active; registration policy → `closed`; kind → no kind privilege.

### N4 — MAJOR — VERIFIED — Status of an ancestor is not inherited: suspending a partner leaves its units active

**Evidence:** §3.4 (`:74`): "Only `active` orgs contribute permissions." §3.5 (`:77`) intersects ceilings along the path but says nothing about ancestor *status*. R1.1's §4.4 adds "X is active", which again covers only the target. CONSOLE page 2 offers "suspend".

**Impact:** suspending Agrinas leaves every `unit` child's memberships issuing permissions. One implementer will cascade the suspension and the other will not.

**Fix wording:** "An org contributes permissions only if it **and every org on its `path`** are `active`. Suspending or soft-deleting an org therefore suspends its subtree for issuance, `/v1/decisions`, `/v1/me/orgs` and `GET /v1/orgs/{id}` without rewriting descendants' stored status."

Vectors: a suspended parent with an active child yields no entry; restoring the parent restores the child at the next refresh.

### N5 — MAJOR — VERIFIED — Role rename and delete silently revoke or resurrect grants; wildcard forms are undefined

**Evidence:**
- BA `update-role` with `data.roleName` rewrites only the `organizationRole` row (ORG/routes/crud-access-control.mjs:547–575). Members keep the old comma-joined name in `member.role`.
- Authority is resolved by **name** lookup (acl.ts:132–134). A rename therefore silently strips the role from every holder. Re-creating the old name later silently re-grants it.
- `normalizeRoleName` lowercases (crud-access-control.mjs:9). Contract §2 (`:55`) forbids uppercase without saying input is folded.
- §11.3 (`:296`) uses a `traceability:*` ceiling. §3.5 defines only `*:*`.

**Fix wording:** "Role identity for authorization is the role row id. Rename via the console updates every member reference in the same transaction, or rename is disabled and modeled as create + reassign + delete. Delete is rejected while assigned (BA already does this, crud-access-control.mjs:265–269) and is tombstoned so the name is never re-bound to old memberships. Stored ceiling wildcards are exactly `*:*` and `<app>:*`, both expanded against the current catalog at evaluation and excluding reserved apps outside the platform org (N1)."

### N6 — MAJOR — VERIFIED — §4.5 overflow still cannot be implemented consistently

**Evidence:** §4.5 (`:156–162`) defines `{items,next_cursor,revision,expires_at}`, stable order, and ≤ 200 per page. It still has the following gaps:

1. Nothing binds the cursor to a revision, and nothing says what to do when pages disagree. A membership change mid-walk yields a list that is neither old nor new.
2. `can(claims, X, P, pathOf)` (§4.4 `:152`) has no input for the resolved list. §12 (`:329`) says "resolve overflow" with no API. Each package will graft the list differently.
3. Nothing says what happens when the token is still over 6144 bytes with `orgs:[]` (large name/email, many `aud`).
4. The endpoint knowingly accepts tokens whose `aud` is a *service*, not noovoleum-auth. It needs an explicit acceptance profile: user tokens only, no `act`, issued by self, and audience projected to that one app.
5. The `items` schema is not stated to equal the `orgs[]` entry schema.

**Fix wording:**
- "`next_cursor` encodes the snapshot `revision`. Every page of one walk carries the same `revision`, or the server returns 409 `snapshot_expired` and the client restarts. A walk that does not finish before the token's `exp` is discarded."
- "`items` entries are exactly §4.3 org entries."
- "Packages expose `resolveOrgs(token) → OrgSet` and `can(OrgSet, X, P, orgFacts)`; with `orgs_overflow:true` a `can` over raw claims MUST fail closed."
- "If a token with `orgs:[]` still exceeds the budget, issuance fails with `server_error` and an alert; never truncate other claims."
- "`/v1/me/orgs` accepts only self-issued user access tokens without `act`, and uses the token's single application audience."

### N7 — MAJOR — VERIFIED — Registration is still unsafe across rolling deploys

**Evidence:** §8 (`:234–251`) defines only `PUT`. It has no `GET /v1/apps/{app}` returning the ETag, so a booting app cannot obtain one except by failing first. During a rolling deploy, the old and new pods both fetch the current ETag and PUT their own desired state, one after another, and both succeed. This causes the following:

- permissions not yet granted to roles are tombstoned with no confirmation (§8.4 `:249` requires confirmation only when roles still grant them);
- the next new-pod PUT then needs `confirm_restores`, so it gets 409 and **fails at boot**;
- E10's "manifest revision MUST NOT roll back" was not adopted.

Further gaps:

- `include_empty_orgs?` appears only here and is defined nowhere. Its value when an old client omits it is undefined (reset, or preserved?).
- 409 has a single `conflict` code, so an automated registrar cannot tell "needs confirm_removals" from "needs confirm_restores".
- The current implementation does an unconditional delete+insert with an audit row (acl.ts:59–66).

**Fix wording:**
- "Add `GET /v1/apps/{app}` → body + `ETag`."
- "The PUT body carries a monotonic `manifest_version` (app build version or integer). A PUT whose version is lower than the stored one returns 409 `stale_manifest` and changes nothing. Equal versions with differing content return 409 `manifest_conflict`."
- "Omitted optional fields keep their stored value."
- "Define or delete `include_empty_orgs`."
- "Add 409 sub-codes `removal_unconfirmed`, `restore_unconfirmed`, `stale_manifest`, listing the affected permissions."

Vectors: interleaved old/new PUTs under a rolling deploy end with the new manifest and no boot failure.

### N8 — MAJOR — VERIFIED — Machine tokens are opaque unless `resource` is sent; the registration audience is unspecified

**Evidence:**
- Contract §5 (`:164–171`) promises a JWT with `typ: at+jwt` and `aud`.
- In the provider, `resolveResourcePolicy` returns no audience when no `resource` is requested (P:793–801). `createUserTokens` then issues a JWT only `if audienceClaim` (P:1977); otherwise the token is opaque.
- §8.1 (`:237`) names scope `apps:register` but not the registration API's resource or audience. R1 E12 required it.

**Fix wording:** "Client-credentials requests MUST send `resource=<audience>`. Requests without it are rejected (`invalid_target`) rather than answered with an opaque token. The registration API's audience is `https://auth.noovoleum.com/v1/apps`, registered as an OAuth resource, and only clients bound to an app are linked to it. Registration rejects tokens whose `aud` lacks it, whose `sub` has `orgs`/`sid`, or whose `scope` lacks `apps:register`."

Vector: a client-credentials request without `resource` is rejected.

---


### N9 — MAJOR — VERIFIED — Events: subject grammar, subscription scope, descendant fan-out and resync endpoints are undefined

**Evidence:** §9 (`:253–267`) defines the envelope fields but leaves `subject` and `subject_version` without grammar or scope. It also does not say:
- which consumer receives which events. Every app's webhook could receive every tenant's `membership.*`, which carries user and org identities across tenants and apps;
- whether `org.reparented` and `org.status_changed` are emitted per descendant or once;
- which "`GET /v1/...` state endpoints" are used to resync. None of them are named.

`subject_version` ordering only works if it is per subject and monotonic under concurrent writers. That needs a stated source, such as a row version bumped in the same transaction.

**Fix wording:**
- "`subject` = `<type>:<id>` (`org:o_x`, `user:u_x`, `membership:o_x/u_x`, `app:x`)."
- "`subject_version` is a per-subject integer bumped in the writing transaction."
- "An app's endpoint receives only events for orgs whose effective ceiling includes that app, and only the permissions for that app."
- "Ancestor reparent/status events are delivered once for the ancestor with `data.affects_descendants:true`. Consumers MUST drop cached `GET /v1/orgs/{id}` facts for every org whose cached `path` contains it."
- "Resync endpoints are `GET /v1/orgs/{id}` and `GET /v1/me/orgs`. A consumer with a gap discards all cached org facts."

### N10 — MAJOR — VERIFIED — §15 release gate is not sufficient for the rules it gates

**Evidence:** §15 (`:347–354`) names server vectors for only §7.1, §7.3, §8, §11.2 and §11.4. These server-side MUSTs have no server vector:

| Rule | Location |
|---|---|
| reparent atomicity and cycles under concurrency | §3.3 |
| ceiling and status algebra | §3.5, N4 |
| 6144-byte measurement and overflow pagination | §4.5 |
| `/v1/decisions` | §7.4 |
| sid-bound logout | §7.5 |
| key pre-publication | §4.2, N16 |
| reuse revocation scope | §7.2 |
| invitations | §11.5 |
| refusal to issue OAuth tokens to impersonation sessions | §4.3.6 |

All of CONSOLE is ungated: the owner invariant, the platform-role isolation in N1, audit atomicity, the route-inventory CI test and checkpoint verification. The gate also lacks two requirements:
- a mutation requirement, so that vectors must fail on deliberate defects;
- pinned dependency versions, which matter because acl.ts:12 relies on BA internals.

**Fix wording:**
- "§15 server vectors cover every MUST whose enforcement point is the server, enumerated in the manifest with a rule id."
- "CONSOLE §0–§4 invariants have server vectors under the same gate."
- "Each release runs a mutation set (string-only aud, merged duplicate entries, unknown scope → org, ancestor status ignored, `*:*` including reserved apps, missing nv_crit check). Every mutation must be killed by both packages or the server suite."
- "The manifest records the exact `better-auth`/`@better-auth/*` versions, and a version bump re-runs the full gate."

### N11 — MAJOR — VERIFIED — "Wrap Better Auth writes in the audit transaction" is impossible for role and OAuth-client writes on the pinned stack

**Evidence:** CONSOLE §4.2 (`:111–113`) says the adapter wraps BA's write in the audit transaction, or the action stays disabled until it does. Two stacks rule this out:

- **BA transaction joining.** BA joins an outer transaction only through `runWithTransaction` and `getCurrentAdapter` (CORE/context/transaction.mjs:21–27, 65–84). Writes through `ctx.context.adapter.*` use the base adapter, which bypasses the AsyncLocalStorage transaction:
  - dynamic-role create/update/delete use it directly (ORG/routes/crud-access-control.mjs:131, 271, 567);
  - so do OAuth-client create/update/delete/rotate (P:4039, 5040, 5098, 5143), and P has 55 such call sites.
- **Organization after-hooks** run via `queueAfterTransactionHook`, which is after commit (BA/db/with-hooks.mjs:34).

Under the "stays disabled" clause, role editing (the existing org-admin half, `roles.tsx:85–86`) and all of page 7 client management are disabled. Today's `roleGuard` still writes its audit row before BA authorizes (acl.ts:115). The R1 C07 defect is live in the running console.

**Fix wording:** "Security-state tables written by Better Auth (`member`, `organizationRole`, `invitation`, `organization`, `user`, `session`, `oauthClient`, `oauthClientResource`, `oauthRefreshToken`) carry AFTER INSERT/UPDATE/DELETE triggers that append the audit/outbox row in the same transaction as the change. This makes the change and its audit atomic by construction. Actor and operation attribution come from an `operation_id` that the `/v1/admin/*` adapter records in its attempt row before calling BA, and that the trigger joins via a request-scoped column or a `SET LOCAL` on the same connection. A change with no matching operation is itself an alert. Until the triggers exist, `roleGuard`'s pre-write audit row is relabelled `role.attempted`."

This does not require a fork, and it also covers CLI and native paths.

### N12 — MAJOR — VERIFIED — Native Better Auth endpoints stay reachable, and option B puts them on every service domain

**Evidence:**
- CONSOLE `:5–7` and §3 promise that native admin/org endpoints are never exposed to the browser, that deletion is soft, and that staff never set passwords.
- `main.ts:117` forwards **all** of `/api/auth/*` to BA.
- `admin()` mounts `/admin/set-user-password`, `/admin/remove-user` (hard delete), `/admin/impersonate-user`, `/admin/set-role` and the rest (BA/plugins/admin/routes.mjs:44–863).
- The org plugin mounts `delete-organization` unless `disableOrganizationDeletion` is set (ORG/routes/crud-org.mjs:255).
- The provider mounts client CRUD (P:5218, 5390).
- R1.1 §6.1a routes `{service}/auth/*` → `/api/auth/*` on every service host. Every native mutating route is therefore reachable, with the shared cookie, from every service domain.
- The existing org-admin console calls native routes from the browser (`web/src/console/data.ts:46–49`, `pages/members.tsx:23`, `pages/roles.tsx:85–86`), which contradicts the ground rule.
- Native owner counting is unlocked read-then-write (ORG/routes/crud-members.mjs:293–302), so the §1 "row lock in the same transaction" cannot hold on that path.

**Fix wording:**
- "Better Auth is mounted behind an explicit allow-list of native paths needed for sign-in, factors, OAuth and session self-service. Every other native path is in `disabledPaths`, including all `/admin/*`, organization create/delete/role CRUD/member and invitation mutations, and `/oauth2/*-client*`."
- "Service-domain ingress forwards only the template and sign-in subset."
- "The org-admin half moves to `/v1/*` adapters under the same rules."
- "`disableOrganizationDeletion: true`."
- "The §4.1 route-inventory test also asserts the allow-list (any newly mounted mutating route fails CI)."

### N13 — MAJOR — VERIFIED — Checkpoint design: "gap-free `seq`" is not achievable as written, and the row hash is not defined

**Evidence:** CONSOLE §4.3 (`:121–125`):
- **Gap-free `seq`.** A PG sequence/identity leaves gaps on every rolled-back transaction. §4.2 deliberately rolls back privileged changes whose audit fails, so gaps are guaranteed. A daily "alert on any gap" therefore either alerts constantly or is weakened to ignore gaps, and then a deletion goes undetected. A truly gap-free counter needs a single locked counter row, which serializes every audited write, including logins.
- **Hourly checkpoints.** Commit order ≠ `seq` order. A row with a lower seq can commit after the hourly checkpoint has sealed the range, and is then outside every checkpoint.
- **"sha256 of rows".** No canonical serialization (column order, JSON key order, timestamp precision) is defined, so an independent verifier cannot recompute it.
- **Signing key.** The key "the app does not hold" has no named custodian or runtime. If the checkpoint job runs on the same host with that key, a host compromise defeats it.

**Fix wording:**
- "Rows get a DB identity `id` (gaps allowed)."
- "A single sequencer job, the only writer of `audit_seq`, assigns a dense `seq` post-commit in `id` order, and only for rows older than the longest allowed transaction (e.g. 5 min). Checkpoints cover dense `seq` ranges. Gaps in dense `seq` are then real and alert."
- "Row digest = SHA-256 over RFC 8785 (JCS) canonical JSON of the full row. The checkpoint = Merkle root or hash of the ordered row digests, plus count and range."
- "The checkpoint signer runs under a separate identity (separate host/role, KMS-held key). Verification runs outside the auth runtime."

### N14 — MAJOR — VERIFIED — The owner invariant cannot be satisfied at launch, and break-glass is not independent

**Evidence:**
- **No usable owner at launch.** CONSOLE §1 (`:36–39`) counts an owner as usable only with MFA enrolled. No MFA plugin is configured (`server/auth.ts:40–59`: jwt, admin, openAPI, organization, oauthProvider, genericOAuth). At bootstrap, zero usable owners exist, and every owner change is rejected. Owners federated through Authentik have no local MFA record. Whether IdP-side MFA counts (via `amr`) is undefined.
- **Recovery path.** §1 (`:43–49`) gates recovery on "shell access plus a ticket". Shell on the auth host already yields `BETTER_AUTH_SECRET` and DB credentials (full takeover), so the ticket adds nothing unless something verifies it. Further gaps:
  - the out-of-band alert path (email + Teams) is not independent of the incident;
  - nothing defines who holds the recovery credential, how it is stored, or who rotates it afterwards;
  - "its only power is to appoint one owner" has no enforcement point. Under N12 the native `/admin/*` routes remain, and §0.5 says the recovery identity is the BA global `admin`, which BA treats as all-powerful (BA/plugins/admin/has-permission.mjs).
- **Wrong cross-reference.** §0.5 cites "§3, recovery", but recovery is §1.

**Fix wording:**
- "Usable owner = active and not banned, with MFA satisfied either by a local second factor or by an IdP assertion whose `amr` includes `mfa`. Bootstrap: the CLI seeds the first owner, and the invariant is enforced from the first successful owner MFA enrolment onward."
- "Break-glass requires two people: a sealed credential held by security (vault, split custody) plus host-CLI enablement that records the ticket id and is verified against the ticket system or a second approver."
- "The alert goes to a channel outside Noovoleum's M365/Teams tenant (e.g. SMS/pager)."
- "The recovery identity is not a BA global admin. It is a dedicated principal whose only enabled route is `/v1/admin/recovery/appoint-owner`, and it is disabled automatically after one use or 60 min."
- "Rotation is performed and attested by the appointed owner within 24 h, and audited."

### N15 — MAJOR — VERIFIED — Org-admin scopes on shared sessions and the audit log cross tenant boundaries

**Evidence:**
- **Sessions (page 8, `:62`).** It lets an org admin "end session" for "sessions of their members". Under option B (D4, §6.1), one IdP session spans every `*.noovoleum.com` service and every org the user belongs to. A partner A admin can therefore sign a user out of partner B's apps and the platform console, and can view that session's IP, UA and the grants (apps) it holds.
- **Audit (page 9, `:63`).** It scopes org admins by "events whose `org_path` is within their subtree". Events like `auth.login.*`, `auth.password.*` and `user.*` have no single org. A user in two tenants has events that either leak to both or reach neither. `org_path` is also historical. After a reparent, the old ancestor keeps reading the moved subtree's past events, and the new ancestor sees them all. R1 C08 asked for this to be decided, and it was not.

**Fix wording:**
- "Org admins can only revoke their org's **grants** for apps whose audience is in their ceiling (refresh tokens with that org's membership). Ending an IdP session is platform-only."
- "Session views for org admins show only those grants, with no IP/UA unless `auth:audit.pii`."
- "Org-admin audit visibility is limited to events whose `target_org` is in their current subtree, as stored at write time (`org_path` at event time), and never extends to user-level events. Reparent does not grant the new ancestor visibility into events before the move."

### N16 — MAJOR — VERIFIED — Key pre-publication (§4.2) is not what the jwt plugin does

**Evidence:**
- Contract §4.2 (`:107–108`): "A new key is published ≥ 24 h before first use."
- The jwt plugin signs with the **newest live** key (BA/plugins/jwt/sign.mjs:53–55; adapter.mjs:20–24). It mints a new key and signs with it immediately when the current key expires (sign.mjs:57–59, utils.mjs:59 sets `expiresAt` from `rotationInterval`). Inserting a "future" key row therefore makes it the signing key at once.
- Consumers refetch on an unknown `kid` at most once per 60 s (§12), so up to 60 s plus cache of rejected tokens follows each rotation.
- Expired keys stay in JWKS for `gracePeriod`, which defaults to 30 days (jwt/index.mjs:125). That satisfies the retention side.

**Fix wording:** "Rotation uses the jwt plugin's custom `adapter.getJwks/createJwk` so that a key row carries `not_before`. Keys are published in JWKS from creation, and `getLatestKey` selects only keys with `not_before ≤ now`. `rotationInterval` auto-mint is disabled. The console's 'rotate key' schedules a key with `not_before = now + 24 h`."

This does not require a fork. Release vector: a JWKS fetched at T−24 h verifies the first token signed with the new key.

### m1 — MINOR — VERIFIED — Audience grammar and exact compare (E01/E11 residue)

§4.3.1 and §8.2 never define audience syntax or comparison. The current code accepts `http://` (acl.ts:53), and P:803–862 issues multi-app `aud` when several `resource`s are requested. **Fix:**
- "Audience = absolute `https` URI, no userinfo/query/fragment, compared byte-exact."
- "A request with more than one non-userinfo resource is rejected (`invalid_target`) by a token-endpoint hook."
- Vectors: trailing-slash and case variants do not match.

### m2 — MINOR — VERIFIED — ID-token "only" list drops mandatory OIDC claims

§4.3.5 (`:134`) lists `sub, email, name, sid, auth_time`. That drops `iss`, `aud`, `exp`, `iat`, `nonce`, `azp` and `email_verified`. The live code still emits `orgs` in ID tokens (`auth.ts:53` `customIdTokenClaims: claims`). **Fix:** "ID tokens carry the OIDC Core §2 claims plus `email`, `email_verified`, `name`, `sid`, and never `orgs`/roles/permissions." List the code change under §13.

### m3 — MINOR — VERIFIED — C15 not resolved

Pages 10/11 (`:64–65`) still present editable lifetimes, rate limits and IdP connections that `auth.ts` reads at boot (`:10–12, 36–59`). They also keep a bare "rotate key" action. **Fix:** per setting, state the source of truth, the effective value and whether a restart is needed. Show the rest read-only. Rotate = schedule (N16).

### m4 — MINOR — VERIFIED — Absolute refresh lifetime when `authTime` is null; upstream race not gated

The refresh grant carries `authTime` only if it was stored (P:2359). §7.1 counts from `auth_time` with no fallback. **Fix:** "If `authTime` is absent, the absolute limit counts from the refresh row's original `createdAt` preserved across rotation; if neither exists, refresh is refused." In §15, record P:1658–1665 (non-atomic family invalidation) as a known upstream race with a vector.

### m5 — MINOR — VERIFIED — Sampling contradiction

CONSOLE §4.1 (`:101`) makes `oauth.token.issued` a "sampled payload-free counter". §4.1 (`:95`) says every write path emits an event, and §4.4 (`:131`) says "no sampling for audit records". **Fix:** classify issuance as a metric (not audit), name it as an explicit exemption in the route inventory, and keep refresh reuse and failures as audit events.

### m6 — MINOR — VERIFIED — Retention, PII and sink cursor details

- §4.4 (`:133–139`) keeps 5-year object-locked NDJSON archives, while erasure moves email/name to an erasable table. Archives written before the deletion still contain them, as do IP addresses.
- One "cursor" is advanced by acknowledgements from two sinks (Maple and the SIEM).
- No identity for purging and no restore drill are named (C09).

**Fix:** archive only pseudonymous ids (PII joined at read time from the erasable table), keep one cursor per sink, make purge a separate role, and require a quarterly restore drill.

### m7 — MINOR — VERIFIED — Auditor "read everything" scope

§0.2 (`:23`) gives auditor "read everything, including audit". It does not exclude client secrets, registration credentials, recovery material, webhook secrets or unmasked PII (C05). **Fix:** "Auditor excludes secret material and `auth:audit.pii` unless separately granted, and cannot trigger tests or retries."

### m8 — MINOR — VERIFIED — Step-up list and impersonation residue (C11/C12)

The §3 (`:69–70`) step-up list omits:
- staff role grants (`auth:platform:staff`);
- redirect URI and registration-policy edits;
- pool/partner ceiling changes beyond "partner orgs";
- ban, delete and restore of users;
- bulk session revoke.

Impersonation lacks:
- a separate execute permission distinct from the enable switch;
- target exclusions (platform staff, recovery principal);
- `impersonationSessionDuration: 900` named as the enforcement (BA default 3600, BA/plugins/admin/routes.mjs:599).

**Fix:** add these items to the list, and name the BA option.

## Passed (rechecked against source)

- `nv_crit` / critical-claim mechanism (§1.3). This is sound once N3 is fixed. `cnf` and `act` are AS-owned in the provider (`cnf` is reserved, P:355–368), so listing them as critical is consistent.
- ES256 default (§4.1). The jwt plugin honours `keyPairConfig.alg`, and JWKS emits `alg` per key (jwt/index.mjs:134), so check 2 ("alg equals JWK alg") is implementable.
- `typ: at+jwt` is stamped by the provider (P:1443, 1531). Check 1 is honourable.
- `aud` string-or-array (§4.3.1) matches P:859–862.
- §7.2 reuse scope `(client,user)` matches P:2348. `sid` is correctly described as the browser session.
- §3.5's statement that "absent/empty ceiling grants nothing" matches `ceiling().allowed` on an empty row set (acl.ts:95).
- BA rejects deleting a role that is still assigned (crud-access-control.mjs:265–269). This supports N5's delete rule.
- §1.5/§1.7 (per-client majors, independent package semver) and the §10 error table close E14/E15 cleanly.
- CONSOLE §0.4 (no token flag, DB recompute, deny on error) closes C03.

## Integrity

- Brief SHA 32e6fbb. HEAD at the end was dbc9699 (R1.1).
- The R1.1 diff touches none of the N-findings' cited text, except that §9 now has a 72 h retry horizon and constant-time compare. Those were not counted against N9.
- Only this report was written.
- Closure counts:
  - evolution: 6 RESOLVED, 11 PARTIAL, 0 NOT RESOLVED;
  - console: 2 RESOLVED, 12 PARTIAL, 1 NOT RESOLVED.

VERDICT: REVISE (1 blockers, 15 majors, 8 minors)
