# R1 — system console review

Reviewer: Terminus. Lens: enterprise operability, least privilege, audit integrity. Target: `contract/CONSOLE.md`, DRAFT R0, on `contract/v1`. Static review only; no builds, tests, dependency execution or live-system changes.

## Evidence and scope

Read the complete CONSOLE.md, CONTRACT.md, R1-security.md and R1-evolution.md; server/auth.ts, server/acl.ts, server/main.ts, shared/api.ts; console data, routing, shell and page source; Better Auth admin/organization implementation and relevant OAuth-provider handlers. Installed `better-auth` and `@better-auth/oauth-provider` package metadata both report **1.7.15**. Initial git status was clean. Only this report is authorized for writing.

Abbreviations below:
- **BA** = `node_modules/better-auth/dist/`
- **ORG** = `BA/plugins/organization/`
- **ADMIN** = `BA/plugins/admin/`
- **OP** = `node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs`

VERIFIED means the omission/contradiction is established by the cited text/source, not that an exploit was executed. Proposed acceptance checks are not executed evidence. This reviews the design, not whether every explicitly new feature already exists.

User-ratified login option B in the review brief supersedes CONTRACT.md §5's stale password-relay/ticket proposal: one hosted template proxied at `/auth/*`, shared session across `*.noovoleum.com`. Old ticket findings are not reopened here.

## What is sound

- An immutable designated platform org can hold platform grants using the same catalog/ceiling algebra as tenant grants. This does **not** require a Better Auth fork if a server authorization boundary implements the cross-org operations and closes native bypasses.
- Exact permissions, not display role names, are the right authority. Catalog/ceiling intersection already exists at `server/acl.ts:121–140`.
- Separate owner/admin/security/auditor/support personas are useful; support lacks role/ceiling edits, auditor has no writes, and security changes require re-auth in the proposal.
- Reset by emailed link rather than staff choosing a user's password is the correct boundary. A no-secret audit payload and once-only secret display are good requirements.
- App-role INSERT-only grants plus a mutation-rejecting trigger are useful defense in depth, though not enough against the DB owner or omission.
- Audit export auditing, external detection, visible impersonation, bounded impersonation and off-by-default intent are sound.
- Deferring billing, SCIM until a partner needs it, and a separate profile-management product is sensible. Do not build a generic workflow engine, SIEM rule editor or custom hash-chain service merely to deliver this console.

## Findings

### C01 — BLOCKER — VERIFIED — Ordinary editable platform roles inherit powers expressly forbidden to them

**Evidence:** CONSOLE §0 (`:8–19`) calls the platform org ordinary and its seeded roles editable, while admin must not edit security or ownership. `server/acl.ts:16–19,36–43` shares static owner/admin definitions across every org and copies **every registered app permission into admin**. Registering `auth` therefore grants its security/owner permissions to ordinary org admin roles too (subject to their ceiling). Built-in admin also has `ac:create/update/delete` and member update (`ORG/access/statement.mjs:24–42`). Merely hiding controls does not provide the separation promised. BA dynamic role writers cannot overwrite predefined roles (`ORG/routes/crud-access-control.mjs:51–57`), so “seeded, editable” is also inaccurate for the existing owner/admin definitions.

**Impact:** the proposed security/admin split collapses at the shared role policy layer; an admin permitted to manage platform roles can alter grants to obtain excluded powers unless grant administration is separately protected.

**Concrete fix wording:** “Platform org identity is an immutable server-configured ID, never selected by slug or caller-controlled `kind`. Platform grant administration, staff assignment and its ceiling are protected operations. Ordinary org admin/owner defaults MUST NOT automatically receive `auth:*`; platform admin MUST NOT receive security, ownership or grant-administration capabilities. Seed immutable protected capability boundaries; custom role edits cannot exceed them. A platform principal cannot grant a capability it is not authorized to delegate. Apply these rules to create/update/delete-role, invite/accept, member updates, self-leave and organization deletion, not only the staff page.” Use existing roles/catalog storage, but replace blanket catalog copying and give platform roles an explicit policy. Reject platform-org deletion/reclassification. Prove native endpoints cannot bypass these controls before freeze.

### C02 — MAJOR — VERIFIED — Platform-org permissions do not authorize native admin or cross-org organization endpoints

**Evidence:** CONSOLE §1 pages 2–5/7 cites BA routes as the source, with “new code only where marked new” (`:4`). ADMIN/has-permission.mjs:3–9 authorizes global user roles/adminUserIds, not platform memberships. Organization list returns only memberships (`ORG/routes/crud-org.mjs:438–454`); full-org read requires target membership (`:365–370`); member update requires target membership (`crud-members.mjs:278–285`). OP get-clients filters by owner/reference (`:4989–5022`), and even admin client update ordinarily requires ownership (`:5048–5063`). Setting `auth:*` in another org cannot bypass those checks. Current main.ts:49–52 still uses global admin.

**Concrete fix wording:** “All platform cross-org actions are explicit `/v1/admin/*` server operations, authorized from current effective grants in the designated platform org. Native BA organization routes remain tenant-scoped. Do not auto-enroll platform operators as tenant owners, promote them globally or forge sessions. Reuse supported provider hooks/server APIs where their checks fit; implement narrowly scoped missing operations with the same validation, revocation and audit invariants. OAuth client inventory and cross-owner lifecycle require an explicit ownership strategy/adapter, not a claim that admin endpoints are global CRUD.” Mark these adapters **new**, including all-org listing and org detail. This is achievable without a fork, but not by a permission mapping alone.

### C03 — MAJOR — VERIFIED — Membership-derived `platform_admin` repeats a known authorization contradiction

**Evidence:** CONSOLE §0 `:21–22` makes the flag true for auditor, support and even a zero-grant member. CONTRACT §4.7 `:106–107` uses it for platform-wide views. R1-security MAJOR-3 explicitly rejects that flag for authority; its alternative was a per-application platform permission, not all platform members. Shared session authentication is not permission freshness.

**Concrete fix wording:** “Remove `platform_admin` from service access tokens. Platform-wide reads require that application's exact platform-read permission in the designated platform org. Console navigation and responses use an explicit capability set; membership alone grants nothing. Every platform request recomputes current effective permissions; missing membership/catalog/ceiling or lookup errors deny.” Do not present this as closing R1-security MAJOR-3; it contradicts it.

### C04 — MAJOR — VERIFIED — Owner quorum can deadlock and does not protect recovery or concurrent writes

**Evidence:** CONSOLE §0/page 6 requires 1–3 owners but a second owner's approval to transfer, making the allowed single-owner state unable to transfer. Native member updates count owners without a locked invariant (`ORG/routes/crud-members.mjs:293–302`); remove-member has a similar count (`:195–200`). These do not enforce maximum three, two-party approval, usable-owner availability, global ban/delete, or deletion of the platform org. A named global break-glass user (`CONSOLE:22`) is not a recovery procedure.

**Concrete fix wording:** “Normal operation requires at least two active, MFA-enrolled owners; a temporary single-owner state is degraded and prominently alerted. Ownership changes use an expiring proposal bound to target, operation and membership revision, approved by a distinct active owner with fresh step-up. Lock the platform-org ownership invariant transactionally and enforce 1–3 usable owners across assignment, leave, removal, ban, delete and federation changes. Recovery from loss of quorum uses a separately held, disabled-by-default local recovery path, independently authorized, time-limited, externally alerted and audited, followed by credential rotation and review.” Specify how recovery is available during IdP/MFA failure; do not require the failed SSO provider to unlock it. Reject platform-org deletion. Native default owner checks alone are not sufficient.

### C05 — MAJOR — VERIFIED — Read/export and descendant scope are undefined despite “every write” checks

**Evidence:** CONSOLE:40 specifies checks for writes only; pages disclose cross-org PII, sessions, audit and system information. §2 `:61` gives descendant audit access automatically, while CONTRACT §3 forbids inherited membership and R1-security MAJOR-8 warns against treating path as authority. Existing ceiling read accepts any org ID after authentication only (`main.ts:71`; `shared/api.ts:72–79`). Existing members/roles UI uses `/owner|admin/` and a global boolean (`members.tsx:18–23`; `roles.tsx:24–29`), not exact capabilities. Auditor “everything” is ambiguous for registration credentials, network configuration and linked identities.

**Concrete fix wording:** “Publish the endpoint/action matrix below and enforce it server-side for reads, counts, search, details, exports and writes. Tenant membership never grants platform endpoints. Tenant org X access is explicit; descendants require an explicitly granted descendant-read scope and current validated ancestry, not `path` alone. Bound all target IDs and list filters to that scope. Auditor excludes secrets/recovery material and has no side-effecting tests/retries. Unknown capability, stale/deleted target or unavailable authorization state denies.” Keep existing tenant and new platform detail loaders distinct; UI checks are convenience only.

Minimum matrix to put into the contract:

| Pages | Platform read | Platform mutation | Tenant boundary |
|---|---|---|---|
| 1 overview | stats read | none | no global counts |
| 2–3 orgs/detail | org read | separate create/update/reparent/suspend/delete/restore/ceiling capabilities | own-org membership/roles only; no platform fields/ceiling writes |
| 4–5 users/detail | user read; session read separately | invite/reset/ban/delete/member change/session revoke separately | org-scoped member profile, never all memberships/IdPs/global sessions |
| 6 staff | staff read | protected staff/grant management; ownership workflow | unavailable |
| 7 apps/clients | catalog/client read; no secret values | registration credentials, client policy and rotations separately | no global client lifecycle |
| 8 sessions | session read | revoke own target/bulk separately | explicit user/org/app binding; no unrelated app sessions |
| 9 audit | audit read | export capability (audited) | explicit scoped events and sanitized details |
| 10 security | settings read | security-policy/IdP edit | effective org policy read; no platform policy edit |
| 11 system | system read, redacted | key rotation/webhook retry/sink test separately | unavailable |

### C06 — MAJOR — VERIFIED — “Every event” omits whole reachable write families

**Evidence:** CONSOLE §2 `:55–60` lacks password reset/change, email verification/change, account linking/unlinking, unban, general user updates, global-role edits, invitation state changes, client redirect edits/deletion/key rotation, consent/resource changes, normal refresh/revoke outcomes and failed privileged operations. Sources expose these paths independently of the console. Current auth.ts:39 registers only roleGuard; acl.ts:115–117 audits just role attempts. Disabling signup is good, but rejected signup attempts and federation-created users still need deliberate policy.

**Concrete fix wording:** “Maintain an exhaustive version-pinned endpoint→event/outcome/actor/target/redaction matrix; each mutating route is instrumented or explicitly disabled. Audit committed changes and denied/failed attempts, including non-console, CLI, scheduled, machine and recovery paths. Do not store credentials or token strings. Upgrading BA/provider requires reviewing this matrix.” Required coverage census:

| Family | Source inventory | Missing coverage to specify |
|---|---|---|
| authentication/signup/logout | BA/api/routes/sign-in.mjs:117,240; sign-up.mjs:23; sign-out.mjs:15; callback.mjs:23 | successes/failures/denials, disabled signup, federated auto-provisioning, logout |
| credentials/identity | BA/api/routes/password.mjs:20,92,129; update-user.mjs:14,77,224,342,396; email-verification.mjs:38,125; account.mjs:75,260,440 | reset requested/completed/failed, password/email/profile change, verification, link/unlink, upstream-token renewal, self-delete |
| admin | ADMIN/routes.mjs:44,134,233,450,509,560,631,670,713,756,805 | global-role/update-user/unban/direct password operations, failures/denials in addition to named actions |
| organization | ORG/routes/crud-org.mjs; crud-members.mjs; crud-invites.mjs; crud-access-control.mjs | create/update/delete/restore, add/remove/leave/member roles, invite/resend/accept/reject/cancel, role rename/deletion; team mutations if enabled (otherwise explicitly disabled) |
| OAuth clients/resources/consents | OP:5218,5390,5580–5687,5805–5816,6094–6123,7802 | all CRUD, redirect/security-policy edits, resource links, consent changes, secret/key/registration-credential lifecycle; dynamic registration if enabled |
| OAuth grants | OP:6981,7253,7287,7321,7587,7753 | authorization/consent outcomes, code exchange, refresh success/failure/reuse and explicit revocation, end-session |
| custom/system | server/acl.ts:51–91; main.ts:144–148; CONSOLE pages 6/10/11 | app replacement/removal, ceilings, approvals/recovery, settings, migration/key/archive/sink/export/webhook operations |

This is a coverage requirement, not a request to expose every endpoint in the UI. High-volume issuance events need bounded, credential-free payloads and an explicit storage/volume policy, not silent exclusion.

### C07 — MAJOR — VERIFIED — Append-only rows can still assert successes that failed, or omit committed writes

**Evidence:** CONSOLE:40,47–60 has no commit/attempt distinction or audit-failure behavior. `roleGuard` inserts its role event **before** the BA handler authorizes/commits (`acl.ts:102–117`; ORG/routes/crud-access-control.mjs:58–139). A rejected role write can therefore look like a change. Separate organization after-hooks run after the mutation (`crud-org.mjs:286–290`), so simply adding an after hook cannot prove atomic success+audit.

**Concrete fix wording:** “Successful security-state changes and their audit/outbox row commit in one transaction. Audit-write failure rolls the protected change back. Attempt/denied/failed events are separately typed and never imply a committed change; a stable operation ID correlates attempt and result. Use an adapter/transaction boundary that actually contains the provider mutation; unsupported paths remain disabled until proven. Define emergency audit-unavailable login/recovery policy explicitly; never silently proceed with privileged mutations.” Use the atomic app/ceiling patterns (`acl.ts:61–66,80–84`) as the starting point, not the current roleGuard event.

### C08 — MAJOR — VERIFIED — Append-only enforcement does not establish tamper evidence or trustworthy attribution

**Evidence:** CONSOLE:49–54 gives email snapshots, request/session IDs and app INSERT rights, but no immutable schema version, independent integrity checkpoint or privileged-DB threat model. The same compromised application can omit events or insert fabricated actor/details; the DB owner can disable the trigger/delete rows. `org_path` is historical while later queries may use current ancestry.

**Concrete fix wording:** “Derive actor, effective subject and source identity from authenticated server context, never request payload; record schema version, operation ID, immutable subject IDs, acting org and target org separately, authentication/assurance provenance and historical ancestry revision. Define ordering with a DB-controlled sequence, not ULID/time alone. Independently checkpoint archived batch digests/counts and sequence ranges to immutable storage outside runtime credentials; regularly verify continuity and alert on gaps or mismatches. Record who can alter triggers/storage and audit their access externally.” A signed batch manifest/checkpoint is sufficient initially; an application-owned hash chain alone can be rewritten/truncated and is not a magic solution. Historical-path filters must not expose previously unrelated tenants after reparenting.

### C09 — MAJOR — VERIFIED — Retention and purge contradict append-only operation and omit custody/privacy rules

**Evidence:** CONSOLE:54 denies mutation while :62 proposes configurable hot retention and purging, without naming a maintenance identity or verification gate. Actor email, IP, UA and before/after are personal data (:49–52), including exported copies and immutable archives.

**Concrete fix wording:** “A separate archival identity, unavailable to the runtime, archives closed ranges/partitions, verifies count/digest and an actual restore/readback before detaching/purging hot data. Runtime/console users cannot shorten minimum retention, delete archives or bypass legal hold. Specify archive retention/lock mode, encryption/key custody, access auditing, legal holds and restore procedure. Classify and minimize PII with field allowlists, restrict unmasked IP/email/detail and exports, define deletion/pseudonymization policy and reconcile it with immutable retention. Retention-policy changes cannot retroactively bypass existing holds.” Archive failure keeps hot data and alerts; it never authorizes purge.

### C10 — MAJOR — VERIFIED — “Every event also goes out” has no durable delivery or failure contract

**Evidence:** CONSOLE:63–64 claims database-independent detection from OTel records but defines neither durable enqueue nor retry, sequence/gap reconciliation, sink identity, backpressure or loss alarms. System page (:38) tests/retries destinations without specifying who controls them. R1-evolution E13 already explains why ordinary asynchronous delivery is not reliable revocation; this finding is specifically the console audit/detection copy, not a duplicate webhook-signature review.

**Concrete fix wording:** “Commit durable delivery state with each audit event. Export asynchronously with stable event IDs, at-least-once retries, bounded queues and deduplication. Record sink acknowledgments/checkpoints; reconcile gaps; alert out-of-band on age/lag, queue/disk exhaustion, export failure or disabled/tampered sink. OTel sampling MUST NOT drop security audit records. A SIEM outage must not block all login, but privileged writes fail if local durable capture is unavailable. Sink changes require security permission, fresh step-up, destination allowlisting/SSRF protection and an independent alert.” OTel is transport/observability, not proof of immutable delivery.

### C11 — MAJOR — VERIFIED — Five-minute re-auth lacks an enforceable assurance/binding model

**Evidence:** CONSOLE:40–42 names example destructive actions but omits staff grants, role/ceiling edits, client redirect/secret changes, ban/reset/MFA recovery, bulk revoke, export and sink edits. No challenge/result schema, freshness source, CSRF policy or failed dependency behavior exists. BA admin middleware checks an authoritative session, not recent step-up (`ADMIN/routes.mjs:17–20`). Current auth.ts:40–59 enables no MFA plugin. Shared-session refresh/last-seen is not authentication freshness.

**Concrete fix wording:** “Use a server-issued step-up proof bound to actor, session, required assurance and action class (and to target/revision for irreversible or approved changes), expiring within five minutes. Privileged staff require MFA; high-risk changes require a fresh approved factor. Session renewal, impersonation and remembered-factor cookies do not reset this clock. Recheck permission/target revision at execution, prevent CSRF on every cookie-authenticated mutation including `/v1/*`, rate-limit challenges and invalidate proofs on session/security changes. Unavailable/unknown assurance denies. Enumerate the complete action list and exclude sensitive actions from impersonated sessions.” Define explicit recovery rather than allowing a fallback password to silently satisfy mandatory MFA.

### C12 — MAJOR — VERIFIED — Off-by-default impersonation does not close native issuance or actor-accountability gaps

**Evidence:** CONSOLE:44–45 permits security to enable impersonation but supplies no distinct execute capability/target exclusions. `admin()` currently enables native impersonation (`auth.ts:42`); ADMIN/routes.mjs:597–600 creates a real user session with a default **one hour**, not 15 minutes, and protects only global-admin targets (:588–595), not platform-org owners. R1-security MAJOR-4 requires critical `act` semantics or refusal of OAuth issuance; a console banner/reason does not fulfill it.

**Concrete fix wording:** “v1 refuses token issuance/refresh from impersonation sessions and denies the native start endpoint unless the feature and a separate execute permission are enabled. Never impersonate platform/recovery identities; never allow impersonated sessions to perform security/grant/credential/export operations. Set provider duration to 900 seconds, reject continuation after expiry, require fresh step-up, reason/ticket and immutable original actor plus effective subject on every resulting audit event. Enabling is separate from executing and independently alerted. Any future OAuth support must first implement understood critical `act` claims in all consumers.” Disabling/revoking also invalidates any resulting grants, not just the banner.

### C13 — MAJOR — VERIFIED — Native deletion and reset paths violate advertised lifecycle guarantees

**Evidence:** CONSOLE pages 2/4 promise soft deletion and 30-day org restore but cite BA CRUD. `ORG/adapter.mjs:373–398` physically deletes memberships/invitations/org; ADMIN/routes.mjs:756–784 physically removes user/sessions/accounts. `/admin/set-user-password` sets a password directly (:805–841), contrary to “never sets one.” The emailed reset path needs `sendResetPassword` (`BA/api/routes/password.mjs:50–56`), absent at auth.ts:36. Deletion has no restore action on page 2's action list.

**Concrete fix wording:** “Disable native hard-delete and direct-admin-password routes in normal operation. Implement tombstone/suspend/restore with fixed IDs, explicit restore capability/deadline, dependency checks and audited revocation. Suspended/deleted entities cannot authenticate, refresh, register apps or administer descendants. Restore does not resurrect sessions, credentials, stale grants or pending invites without revalidation. Final purge uses a separate reviewed retention process and never deletes audit evidence. Provision reset email delivery, allowlisted callback origins, delivery failure visibility and abuse controls; staff never receive the reset token or choose the password.” Add restore to the UI actions and name handling for memberships, clients, children and reserved identifiers. This extends rather than repeats the token-revocation defects already owned by R1-security BLOCKER-1.

### C14 — MAJOR — VERIFIED — “Sessions across all services” implies a model BA sessions do not supply

**Evidence:** CONSOLE pages 5/8 promises device/IP/last-seen/service, org/app filters and revoke-all-for-org using “BA sessions + new list-all.” CONTRACT §6 uses one IdP `sid` and client-specific grants; R1-evolution E03 distinguishes session from refresh family. Native admin list returns IdP sessions (`ADMIN/routes.mjs:425–432`), and revoke-user-sessions deletes all user's IdP sessions (:729–738), not one tenant/app's BFF sessions. OP:2824 deliberately preserves offline_access refresh grants on session deletion. Brief option B further makes a shared IdP session span services and orgs.

**Concrete fix wording:** “Label IdP sessions, OAuth grants and application/BFF sessions separately; `service`/device and last-used are known/derived/unknown with source timestamps, never invented from UA. Build org/app views from explicit grant/session bindings. Define whether revoke-org removes grants scoped to that org or terminates whole shared sessions (show affected services/orgs before confirmation). Revoke at the token endpoint and persist status/delivery results; show residual offline-token lifetime and failed back-channel deliveries. Do not claim BA session deletion guarantees token or BFF logout.” Import the revocation hooks/current-authorization gates from R1-security BLOCKER-1 and R1-evolution E02 rather than duplicating a different revocation policy here.

### C15 — MINOR — VERIFIED — Settings/system actions lack capability and operational-state truth

**Evidence:** CONSOLE pages 10/11 presents runtime-editable password/MFA/TTL/rate-limit/IdP settings, migrations, key rotation and sinks without distinguishing configured/effective/pending/error state. auth.ts:10–12,18–26,36–59 reads deployment configuration at initialization. Some settings cannot safely become hot DB settings merely by adding `/settings`.

**Concrete fix wording:** “For each setting name its validation, source of truth, scope, effective value, enforcement component and whether restart/rollout is required. Unsupported controls are read-only, not successful-looking toggles. System health shows degraded/stale/unknown states and checked-at timestamps, backup/restore evidence, mail delivery status, audit delivery lag and pending recovery/approval work. Keep migrations read-only from the console. Key rotation must honor publication/overlap gates; do not expose a bare rotate-now button that invalidates active tokens.” Add these as panels to existing pages, not new products. Defer configurable password-rule designers, tenant IdP self-service and full operational orchestration until a real operator workflow needs them.

## Cross-review conflicts and non-duplication

- **R1-security MAJOR-3:** CONSOLE's platform-membership flag remains contrary to permission-only cross-org authority (C03); normalizing its source does not fix its meaning.
- **R1-security MAJOR-4:** CONSOLE permits impersonation without critical `act`/issuance refusal (C12). Banner/reason is insufficient.
- **R1-security BLOCKER-1 / R1-evolution E02–E03:** page 8 cannot claim that BA revoke means refresh/BFF/permission cut-off (C14). Adopt their one coherent revocation/current-decision design; do not count their token-engine findings again here.
- **R1-security MAJOR-8 / R1-evolution E07–E08:** descendant audit scope needs explicit authorization, not inferred ancestry; platform fields and protected ceilings must have one writer (C01/C05).
- **R1-evolution E13:** use its durable outbox/revision discipline for audit shipping too; OTel delivery is not immediate authorization revocation (C10).
- The brief's ratified option B supersedes old CONTRACT §5 and both reports' decision questions. Shared-cookie domains must be an explicit trusted service allowlist; adding a new service origin/proxy is a security-policy change, not tenant branding. Do not allow tenant/partner-controlled sibling origins into the shared-session trust boundary. Treat that as an implementation acceptance requirement, not reopening the rejected ticket-login design.

## Release checks

No execution was authorized; all items below remain required evidence, not reported passes:

1. Capability matrix negative cases for every page/API, all five personas, a tenant owner, empty platform member, machine and break-glass identities. Include direct native route calls, not just UI.
2. Concurrency/approval cases: two owners demote/remove each other, fourth owner, single-owner recovery, ban/delete last usable owner, rejected/stale/self-approved proposal, protected org deletion and grant escalation.
3. Audit matrix completeness across disabled and enabled BA/provider endpoints; inject mutation/audit failures and require no false committed success or unaudited privileged state. Verify original/effective actor and redaction.
4. Tamper/archival/delivery drills: denied runtime UPDATE/DELETE, privileged mutation detected externally, sink outage and sequence gap, legal hold, archive readback/restore, purge blocked after failed verification, SIEM destinations/exports unable to leak secrets.
5. Fresh step-up/MFA and CSRF bypass cases, unknown assurance, direct admin reset/delete, impersonation feature off/expiry/native start/OAuth issuance, and ban/revoke→refresh/introspection/current-decision outcomes.
6. Source-specific state labels for sessions/settings/health and bounded pagination/export behavior at real operational volume; export filters frozen to an authorized snapshot and CSV values escaped against spreadsheet formula execution.

VERDICT: REVISE (1 blockers, 13 majors, 1 minors)
