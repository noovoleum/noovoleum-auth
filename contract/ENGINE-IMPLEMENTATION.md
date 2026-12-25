# Authorization engine implementation

Implementation owner: this checkout only; no publication or deployment. Existing dirty federation/critical-claim/regression/deploy/draft changes are inherited and preserved.

## Concrete vertical slices

- `server/engine.ts`: authenticated administrative app lifecycle, credential rotation, registry pull, policy templates/attachments and current authorization snapshot/change-feed APIs. Platform operations require current `auth:app:manage` in the pinned platform org, not `user.role`. Organization policy operations require current owner/admin membership in that exact eligible org; platform operators may administer it. No partner system ownership.
- `server/acl.ts`: additive PostgreSQL schema, transactional authorization revision/outbox triggers (including native Better Auth mutations), linked template grants integrated into `orgAccess`, existing catalog and all ancestor ceilings. Templates contain explicit permissions only and cannot contain auth/platform/system powers; attachments target exact members of their owning org, org scope only.
- `server/registry.ts`: operator-pinned exact HTTPS destination/IP egress; verified TLS hostname, no redirects, bounded bytes/deadline, no caller credentials. Sources are fixed at administrative registration. Fetches only stage a validated candidate and content hash; applying that exact candidate is a separate reviewed write with caller base-CAS/removal/restore confirmations, never grants. Convention `/.well-known/permissions.json` is a Noovoleum extension, not a registered standard. RFC 9728 resource metadata is separate.
- `clients/ts` and `clients/go`: administrative interfaces and instance-local current authorization cache. Every cache fill fetches authoritative server state (never JWT grants), expires at min(JWT expiry, fixed 30 seconds from request start); replays and outages cannot extend it. Durable app-scoped feed revision causes local eviction; each replica maintains its own cursor and resets after restart/gap. Strict `/v1/decisions` remains required for sensitive writes.

## Interfaces

Engine extension namespace `/v1/engine` (all responses `no-store`):

| Method/path | Input/output | Authority |
|---|---|---|
| GET `/apps` | `{items: App[]}` without secrets | Current platform `auth:app:read` |
| POST `/apps/{app}` | `{audience,redirects,registry_url?}` plus step-up `{method,code}` → `{app,audience,client_id,client_secret}` once. The static shape and the app/audience conflict are decided before step-up, so a malformed or conflicting create spends no code. | Current platform `auth:app:manage` + step-up, transaction |
| GET/PATCH `/apps/{app}` | Read metadata; patch `{disabled?,redirects?,registry_url?,launch_url?,display_name?,scopes?,audience?}` with step-up `{method,code}`. Set `launch_url` to an HTTPS URL or `null` to hide the launcher entry; changing `audience` re-points the client binding and drops old-audience agent bindings. | Current platform `auth:app:manage` + step-up; client ID immutable |
| POST `/apps/{app}/rotate-secret` | `{}` plus step-up `{method,code}` → new secret once; previous remains valid | Current platform `auth:app:manage` + step-up; serialized, pending rotation rejects |
| POST `/apps/{app}/revoke-old` | `{}` plus step-up `{method,code}` → `{ok:true}` | Current platform `auth:app:manage` + step-up |
| POST `/apps/{app}/agent-clients`, PATCH `/apps/{app}/agent-clients/{client_id}` | `{name,redirects}` (either one in a PATCH) plus step-up `{method,code}`. Shape and current state are decided before step-up, so a refused request spends no code | Current platform `auth:app:manage` + step-up |
| POST `/apps/{app}/agent-clients/{client_id}/disable` | `{}` → `{ok:true}`; permanent | Current platform `auth:app:manage` |
| POST `/apps/{app}/pull` | `{}` → `{ok:true,hash}` after fetching and staging (or recording) the registry candidate. Single-flight per app; concurrent pull → `409 registry_pull_in_progress` | Current platform `auth:app:manage` |
| POST `/apps/{app}/pull/apply` | `{candidate_hash,base_etag,confirm_removals?,confirm_restores?}` → `{body,etag}`. `base_etag` is the reviewed diff's current-manifest etag (`null` before first apply); any direct write or newer staged candidate makes it `409 staged_candidate_stale`; audited as `registry.apply` | Current platform `auth:app:manage` rechecked under write lock |
| PUT `/apps/{app}/custom-permissions` | `{permissions:{resource:{actions,description?}},confirm_removals?,confirm_restores?}` → `{app,permissions,manifest_permissions,custom_permissions}`. Effective catalog = app manifest ∪ custom; registration and refetch never remove custom permissions | Same; audited as `app.custom_permissions` |
| PATCH `/orgs/{org}/members/{member}/roles` | `{add?:string[],remove?:string[]}` | Exact-org owner/admin or `auth:org:manage`. Only an owner adds or changes an owner, the last owner stays, and nobody changes their own. Platform org: `auth:org:manage` only, and the names are template ids |
| GET `/orgs/{org}/templates` | `{items:[{id,name,permissions,version,members:string[]}]}` | Exact-org owner/admin or current platform operator (`auth:org:manage`); platform org: operator only |
| PUT `/orgs/{org}/templates/{id}` | `{name,permissions:string[],version}`; create=1, update=previous+1 | Same, within every ceiling, no reserved or approval-owned write permissions; the platform org also refuses `sso:` |
| GET/DELETE `/orgs/{org}/templates/{id}` | Explicit attachment list / delete template and cascade attachments | Same |
| PUT/DELETE `/orgs/{org}/templates/{id}/members/{member}` | Explicit linked attachment to an existing exact-org member | Same; DB trigger also rejects cross-org links |
| POST `/authorization` | `{token,org}` → `{subject,client_id,audience,org,permissions,revision,expires_at}` | Existing decisions machine audience/scope plus same-client user token; live session/user/client/resource binding |
| GET `/changes?after=N` | `{app,revision,reset,events,notification}` | Existing decisions machine audience/scope, bound app only |

The same confidential client authenticates the app backend for the OIDC authorization-code exchange and for OAuth `client_credentials`. To publish its permission manifest, the backend requests a short-lived token scoped to `apps:register` for the Auth `/v1/apps` resource and sends the token, not the secret, to `PUT /v1/apps/{app}`. Auth binds the token to that app; the manifest declares available permissions, not grants. Store the secret server-side and keep it out of frontend configuration. The launcher URL is separate from the audience and OIDC callback URLs.

Cookie writes require the exact canonical Origin. System `auth` catalog is migration-owned and has no app machine client. All platform permissions still intersect catalog and the pinned org ceiling. Templates never assign role names or subtree authority. Station/pricing write capabilities are suppressed for tenant grants while business approvals remain unimplemented; applications must independently gate business mutations, including differently named actions.

`permissions` in `/authorization` is computed for the requested org using existing effective grants and descendant ceilings, not copied from JWT claims. SDK `authorize`/`Authorize` caches that result for 30 seconds maximum from request start and JWT expiry; both monotonic elapsed time and wall-clock expiry bound the lease. Start TS `watchAuthorizationChanges()` once per replica (returns stop function), or Go `WatchAuthorizationChanges(ctx,cache,onError)` in an application-owned goroutine; authenticated 8-second long-polls use transactional PostgreSQL NOTIFY wakeups by default (explicit five-second poll fallback available). Sync APIs are also exposed for deterministic request-boundary invalidation. Restart loses all local grants/cursors; an overflowed (>200 events) or reset feed clears cache and fetches fresh authority on use. Replayed notifications do not extend grants. A cache fill concurrent with invalidation is refused; a response older than the local feed revision is refused.

Changes are PostgreSQL-triggered in the same transactions as native Better Auth and wrapper writes. A locked revision row, not a sequence, orders committed changes. The durable per-app feed is append-only to the runtime role. Shared org/user/session changes currently invalidate all apps conservatively; app/catalog/client changes target their app. Each replica reads independently, so one reader cannot consume another replica's invalidations. The feed carries no subject/session data and never replaces grants. Event signatures reuse ES256 provider keys and a dedicated `noov-invalidation+jwt` type, issuer/client binding and 30-second validity. This is a **Noovoleum extension, not CAEP/SSF**; existing OIDC backchannel logout remains unchanged.

Registry operator configuration: `REGISTRY_EGRESS_PINS` is required JSON mapping exact `hostname[:port]` to IPv4 address, e.g. `{"catalog.example.com":"203.0.113.10"}`. Every destination requires a pin (private addresses require explicit operator pin too). The connector uses that address directly with original TLS hostname verification, never resolves DNS and never follows redirects. Only HTTPS `/.well-known/permissions.json`, without credentials/query/fragment, is accepted. Limit: 256 KiB, five-second absolute deadline, JSON 200 only, no compression. Source changes are checked again under the manifest write lock. Successful pulls never write the catalog; they stage the fetched document as parsed (validated, hashed over the raw bytes, normalized at diff and apply) plus the current base etag, or clear the candidate when the bytes are equivalent to the applied manifest while still updating `fetched_at`. Failure (including a document that is not a valid manifest, `registry_json`) is recorded as the error and never empties the catalog or replaces the previous successful candidate; removal/restoration must be confirmed by the operator, not the fetched document. Detail/list responses expose only the reviewed permission diff (`registry_diff`: versions, `base_etag`, `candidate_display_name`, `changed_descriptions`, and `stale: true` when the live manifest moved since staging, which apply refuses until the next pull), never the raw candidate. Control characters and lone surrogates are refused on incoming documents only; stored manifests are not re-validated on read. The jittered single-flight periodic refresher is on by default (`REGISTRY_REFRESH=off` disables it; interval default 30 minutes, tunable with `REGISTRY_REFRESH_INTERVAL_MS`). Periodic unchanged candidates/errors do not append audit noise; manual pulls, changed candidates, changed error states and the first success after an error are audited. Unexpected removals remain blocked until apply.

SDK `protectedResourceMetadata`/`ProtectedResourceMetadata` generates RFC 9728 metadata for the **application resource origin** to serve; it is not the permission manifest. SDK administrative adapters (`administer`/`Administer`) accept the operator session headers, method/path/payload and explicit manifest preconditions. They never substitute app credentials for operator authority.

## Acceptance inventory

Run existing full repository typecheck/build, TS+Go shared vectors, Go vet, complete real-server proofs and interoperability checks on approved isolated Mac/k3s fixture compute (fxbuilder HOLD remains active). Extend runnable real-server checks for lifecycle/rotation, pinned egress rejection, manifest CAS/removal/restore, org isolation/ceiling/template linkage, native-write revision, old-token cache revocation, replay/outage/expiry and cross-client refusal. Record commands, exact receipts and unrun checks below; no gate claim without execution.

## Exact delta blockers E01–E03 (implementation disposition)

The independent `ENGINE-DELTA-REVIEW.md` remains **REVISE** until fresh reviewer acceptance. All three enumerated Medium blockers now have observed behavioral RED and passing corrected gates; prior accepted 92881f126 evidence remains historical, unmodified.

| ID | Disposition / regression |
|---|---|
| E01 Medium | `orgAccess` uses immutable native builtin org statements plus its own snapshot catalog for owner/admin application grants. No dependence on other process's `loadCatalog`; ancestry ceilings/reserved and approval-owned filtering unchanged. Real A/B RED63/1 omitted newly registered action on B. Amended P17 uses old token, new action through A after both boot, authoritative+shipping SDK allow on A/B then removal denies both, no role edit/restart/relogin. |
| E02 Medium | Install waiter cleanup before bounded/abortable readiness race; idempotent group invalidation closes without awaiting stalled LISTEN, handles connect failure/error/end, next registration replaces it. Focused stalled LISTEN abort/deadline actual RED, GREEN3/0 with closure/replacement assertions. Real P17 disconnects exact disposable-DB listener, reconnects then commit wakes replacement. LISTEN-before-feed and durable authority retained. |
| E03 Medium | Both SDKs atomically check per-key observed fill revision alongside existing generation/feed floor/request-start lease. Active-key floor retained while any older call is inflight even across cache eviction; removed on last completion, max1024 keys, no forever-token map and no naive global cursor advance. Go authorize context bounded10s. Deferred newer-deny/older-allow AND newer-allow/older-deny RED in TS+Go; green retains newer authority. Invalidation-during-fill and cancelled late signed reset feed controls pass, Go race passes. |

### Corrected fresh freeze / phase receipt

`/home/rpw/.hermes/cache/scratch/auth-delta-green2-inputs.json`: **128 inputs**, SHA-256 **0dcf9e1e346deec67b5beca19f433f1457bc6104ba4b2d210defe52a9b6f445c**. Eight-file delta from earlier126 freeze (six changed, two added); all local/Mac/k3s hashes match. Disposition docs outside executable freeze, separately hashed. Full corrected real suite **64/0/820 assertions,107.39s**, live Go0.29s, P17 additions/removal+listener-reconnect+partition/load and P18 pass. Fresh Mac16 phases all exit0: Bun1.4 frozen install, full typecheck/build and SDK build, wakeup3/0, TS276/0, full Go vet/tests/race,254 vectors/94 rules,21 mutation kills,generation/actionlint. First readonly-typecheck failure retained; final complete lanes reran. No unchanged historical green substituted for requested phases.

Exact receipt: `/home/rpw/.hermes/cache/scratch/auth-delta-final-receipt.md`; source archive, runnable fixture adapters/manifests, command/exits, hashes and full logs beside it. Mac20 built outputs hashed separately. Final owned Job namespace `noov-auth-proof-9d7dd64b6dcd`, UID `391f0c52-ccd7-4560-b763-88196eda8822`, both containers exit0. All4 namespaces this round explicitly removed after logs/known exit/UID-label checks and read back absent, owned pods0; Mac runner PIDs absent/task lock free. Same bounded nonroot emptyDir/quotas/network isolation, no public ingress/live DB writes. fxbuilder HOLD unchanged. No deployment/commit/push/publication; source stopped for exact independent delta review.

## Deliberate limits

No UI (requires separate mockup approval; backend security convergence does not), no station/pricing approval engine or pricing values, no implicit partner write grants, no competing IAM language, no CAEP/SSF certification, no zero-latency partition revocation. The maximum stale positive authorization window is 30 seconds, bounded additionally by JWT expiry; long-running/queued sensitive work rechecks strict decisions at execution. No deployment, commits, push, tags or package publication by this implementation owner.

## Verification receipt

Reproducible full gate: `contract/build/engine-gate.sh`, run in the isolated fxbuilder checkout `~/ws/noov-engine-20261109` under the existing shared gate lock (never deleted or interrupted). Entrypoint: `~/ws/auth-engine-final.sh`; Node 24 is explicitly pinned, Bun 1.4 precedes the older host Bun, Go temporary storage is verified local with ≥3 GiB available. `PROOFS_HOST_NETWORK=1` uses loopback-only throwaway PostgreSQL because this builder's `docker0` is absent; it does not modify Docker daemon configuration. Runtime fixture processes/containers are cleaned by the proof harness.

### Historical pre-review receipt (e50623b0; NOT current acceptance)

### Outage recovery reconciliation

- The earlier `~/ws/noov-engine-20261109-full5.log` was green, but **does not certify later bytes**. The interrupted final run `~/ws/noov-engine-20261109-final.log` failed: **61 pass / 1 fail**, 470 assertions, Go `TestEngineLive`: `outage resurrected expired authority`.
- Reconciled local Go files against the remote formatted versions: `engine.go`, `engine_live_test.go`, `integration.go` were byte-identical after formatting only. No code was discarded after the failed disk-full rsync. Owned engine processes/throwaway PostgreSQL containers were absent before relaunch.
- Root cause: cached Go machine credentials retained the previous HTTP client/transport. After transport replacement, an expired authorization entry could still refill through the old live transport. `clients/go/integration.go` now rebinds cached credentials to the current transport. `clients/go/engine_cache_test.go` exercises this shared acquisition path without a live server; `engine_live_test.go` retains the actual expired-authority/outage proof. Transport changes are startup/quiescent configuration, not a promise of concurrent configuration mutation safety.
- First resumed attempt `~/ws/noov-engine-20261109-resume1.log` stopped at formatting (exit 1); source was formatted on fxbuilder. Its runtime also exposed older Bun winning PATH; the checked-in runner now selects Bun 1.4 first.
- Current frozen rerun: `~/ws/noov-engine-20261109-resume2.log` → **`ENGINE_GATE_PASS`, `FINAL_EXIT_0`**. Local evidence: `contract/review/engine-logs/{resume2.log,ts.log,go.log,mutations.json,inputs.json}`. All **59 frozen input hashes matched the historical implementation at that freeze**, and remained unchanged through mutation restoration and deterministic generation. SHA-256 of `inputs.json`: `e50623b01d3cd5b413f6801a5020e826c26aebc80058eccf48c9a1dbfcd761e8`.

| Current gate | Actual output |
|---|---|
| Runtime | Node 24.21.0, Bun 1.4.0, Go 1.25.0; local ext4 temporary storage |
| Full repository typecheck and web/server/CLI/demo build | exit 0 (existing >500 KiB web-chunk warning only) |
| Shipping TS package build | exit 0 |
| Go formatting + full-package vet | exit 0 |
| Real-server/PostgreSQL proofs + pinned registry rejection check | **62 pass / 0 fail**, **485 assertions**, **69.46 s** |
| Go SDK against the live proof server | `TestEngineLive` **PASS**, 0.17 s; expired cache + outage now refuses |
| Full TS SDK suite | **271 pass / 0 fail**, **356 assertions**, 7 files |
| Full Go SDK suite (`-count=1 -v ./...`) | **18 top-level tests + 256 subtests pass**, 0 failures; live-only test skipped here because it already ran inside the real-server proof |
| Shared vector coverage | `MANIFEST PASS 254 vectors 94 rules` |
| Behavioral mutations | `MUTATION_GATE_PASS 21` — **21/21 behavioral kills** |
| Schema/vector regeneration and mutation restore | `INPUTS_UNCHANGED 59` |
| All GitHub workflow actionlint | exit 0 |
| Terminal result | `ENGINE_GATE_PASS`, `FINAL_EXIT_0` |

The P16 live test exercises app creation, invalid redirects, current platform-vs-partner authority, both secrets during rotation, pending-rotation refusal, revoke-old, client disable/enable, issuer-origin audience refusal, fixed pinned HTTPS registry fetch, version rollback rejection, removal/restore confirmation, redirects/oversize/timeout retaining catalog, reserved/outside-ceiling templates, linked attachment removal/addition with the same old JWT, native Better Auth revision changes, ancestor suspension, ban/unban, disabled-client strict refusal, rollback preserving revision, session end, cross-client refusal and attributed audit. The HTTPS fixture keeps certificate verification enabled using a generated test-only CA. TS hard-lease/outage regression and Go cached-credential transport regression run in their full suites.

Not executed: a live multi-replica/partition chaos test, a sustained throughput/load test, deployment migration against the existing fxcluster database, a real consumer station/pricing approval workflow, or UI/browser acceptance. These are not implied by green unit/interoperability gates. Independent review disposition and live deployment verification remain with the coordinator. No packages were published and no commits, pushes, tags or deployment changes were made.

## Independent review disposition (F-01..F-12)

The original report's headline says two Medium; its enumerated findings contain **three Medium** (F-01, F-02, F-03), five Low and four Info. Track the IDs below, not that headline. Original review remains REVISE until the coordinator independently delta-reviews the new exact freeze; implementation changes alone do not change its verdict.

| ID | Severity | Disposition / concrete source |
|---|---|---|
| F-01 | Medium | Implemented current platform `platformCapability` in `server/acl.ts`, shared by console and engine, with ban/eligibility/catalog/ceiling checks. Console ceiling writes recheck under the revision lock; audit requires `auth:audit:read`, ceiling mutation `auth:org.ceiling:manage`, app reads `auth:app:read`, writes `auth:app:manage`, org creation `auth:org:manage`. `auth.ts` pinned provider hooks use actual user IDs; no global-role promotion or fabricated session. Explicit host CLI system actor is bootstrap only. P18 covers global admin refusal, actual owner without global admin access, auditor least privilege, ceiling removal. |
| F-02 | Medium | Implemented shared transactional `provisionApp`: duplicate app/audience → 409 before side effects, issuer-origin (including issuer/userinfo) → 400. CLI uses the same path. Configured app OAuth resources can be reused; disabled resource cannot be silently adopted. Generic machine resources remain supported separately. P16 V-B. |
| F-03 | Medium | Implemented one `orgAccess`, one target `chains`, one target `pathCeiling` pass in the authorization snapshot, then local set intersection preserving org/subtree independence. No per-catalog `evaluate` call. Bounded local concurrent read/write evidence is P17; not an Internet capacity/SLO claim. Per-client request rate limiting remains deployment-owned; held long-polls are explicitly bounded. |
| F-04 | Low | Accepted/documented: revision strings are global commit ordinals, not per-app contiguous sequences. App-specific gaps are normal. Unknown/future cursor and >200 backlog reset local grants; no retention pruning implemented. Any future pruning must add explicit reset watermark semantics before deletion. |
| F-05 | Low | Fixed both SDKs: semantic ordered comparison of validated `{revision,kind}` event identities; key order and unknown noncritical fields ignored, revision/kind mismatch refused. Focused TS/Go regressions. |
| F-06 | Low | Accepted residual: resource-name suppression is defense-in-depth, **not business approval enforcement**. No pricing schema/precedence invented. Applications MUST gate every business mutation, including differently named actions such as `fuel:update-price`; permissions alone cannot approve/apply station/pricing writes. No partner approval bypass is enabled by this engine. |
| F-07 | Low | Boot warns when the pinned platform ceiling has no rows. Never seeds/widens a live ceiling. Existing missing/dangling platform pin still refuses boot. Operator must explicitly configure ceiling; actual owner grants remain intersected with catalog and ceiling. |
| F-08 | Info | Accepted metadata-only limitation: fetched hash/time is updated after manifest commit with a source-URL predicate; may lag on failure. Never input to permission enforcement/CAS/grant decisions. |
| F-09 | Info | Fixed onboarding divergence: CLI and HTTP share `provisionApp`, validation, HTTPS/pin checks, transaction, client/resource/binding and two machine links. CLI gains `--registry-url`. Existing generic `client` command is intentionally distinct and retains machine-resource support. |
| F-10 | Info | Accepted confidentiality boundary: feed exposes app-local change timing and watched-table `kind`, no user/org/session identity or grants. NOTIFY contains app ID only. |
| F-11 | Low | Accepted documented limit: egress pins are IPv4-only. IPv6-only sources require an operator IPv4 egress endpoint; do not weaken DNS pinning or TLS to accommodate them. |
| F-12 | Info | Fixed trigger fanout excludes every app with `client_id IS NULL`, including seeded system `auth`. Existing historical rows are not destructively deleted. Retention remains explicit operational work. P18 proves no further system-feed growth. |

### Pinned Better Auth hook trace

Installed `better-auth` / `@better-auth/oauth-provider` **1.7.15**, no fork. `authorize-Cmcf5O5Y.mjs` `assertClientPrivileges` requires an actual session+headers and passes `{user,session,action,clientId}`; `assertResourcePrivileges` passes equivalent resource actions. Read/list map to app-read, create/update/delete/rotate/configure-scopes/link/unlink to app-manage. `organization/routes/crud-org.mjs` resolves the actual session user (or explicit server-only `body.userId`), calls `allowUserToCreateOrganization(user)`, and permits its server-only no-session system action. HTTP never receives the host CLI `system` context. The CLI authenticates the actual owning user before shared app provisioning; bootstrap org provisioning remains the explicit attributed host path. No silent global `user.role` upgrade.

### Wakeup invariants and acceptance map

| ID | Implementation / runnable vector |
|---|---|
| D-01 | `pg_notify` is in the same row trigger transaction as the durable feed. P17 commit wakes both processes; rollback does not wake or advance revision. |
| D-02 | One ephemeral dedicated `pg.Client` per process, outside the 2/10-connection request pool; ≤128 total waits, ≤4/client; excess degrades to immediate feed read. Wait ≤8 seconds, no held snapshot/DB lock while asleep. P17 checks listener count, excess latency and actual cancellation cleanup. |
| D-03 | Await LISTEN readiness before reading the feed; attach in-memory waiter before readiness to avoid the register/read window; reread durable feed after wake/timeout. Listener failure wakes waiters, later requests reconnect. No signal carries authority. |
| D-04 | Signed envelope remains issuer/client/app bound and can only evict. Cache fills still call current authorization; no replay, wake or outage renews a lease. V-H captured cross-app envelope refused. |
| D-05 | Mutation cores acquire revision lock before watched row locks. Native statement triggers acquire the same lock. Long-poll read-only snapshots end before sleeping. P17 runs simultaneous local mutation/read workers. |
| D-06 | TS stop aborts current HTTP request; Go passes cancellation context through request and checks before state mutation. Node response disconnect bridges into the Web Request signal. Every SDK/cache owns independent cursor/generation. P17 multiple TS caches, restart/reset, partition; Go live multiple cache/watchers/cancellation. |
| D-07 | New full frozen gate and actual contention receipt required below. Historical e50623b0 image/gate certifies none of the review/wakeup delta. |
| V-A | P18: legacy global admin/no membership refused, actual platform owner/global user allowed, auditor read-only, revoked ceiling denied. |
| V-B | P16: duplicate audience 409, issuer/userinfo/issuer-origin 400; CLI same rejection and no partial client. |
| V-C | TS engine regression independently moves wall clock backwards with elapsed monotonic ≥30 seconds and server-ahead expiry; Go hardUntil proof runs in live SDK check. |
| V-D | P16 rejects unsafe PATCH URLs immediately; registry regression removes pin after valid resolution and refuses it. Server operator env is immutable until restart, so removing a pin means new process configuration. Catalog retention on pull failures covered by P16. |
| V-E | P16 template reference blocks manifest removal; catalog/removal checks remain the shared registerApp implementation. |
| V-F | P17: independent caches across actual processes, stopped network after cache fill rejects after 30.1 seconds, fresh SDK restart begins empty. This is a SDK-network partition, not a deployed-cluster chaos claim. |
| V-G | P17: open repeatable-read retains pre-commit view intentionally; post-commit authorization snapshot denies suspension. In-flight old reads are permitted semantics, never zero-latency partition revocation. |
| V-H | P17: app-specific write does not change other app feed; captured app-A envelope rejected by app-B SDK binding. |

### Current candidate verification

Latest executed full gate `~/ws/noov-engine-review4.log` terminated **FINAL_EXIT_1**: **62 pass / 2 fail**, **533 assertions**, **64 tests / 2 files**, **289.90 seconds**. The two failures were P17's direct in-process evaluator snapshot check (`Expected true; Received false`) and P16's Go live SDK check (`peer retained old JWT authority noovauth: expired`). P18 capability convergence passed. The gate stopped at real-server proofs; subsequent full TS/Go suites, vectors/mutations and final unchanged-input/actionlint checks did not run in this attempt. Do not reuse historical green results for these bytes.

Source-only corrections prepared locally under the capacity hold (NOT executed): P17 initializes the test process's builtin ACL role statements using `loadCatalog(snapshot)`, matching real-server boot without changing the permission assertions. Go live proof initializes feed cursors before cache fills (first sync intentionally evicts); asserts both caches are populated; waits for both watchers to observe at least the committed removal revision and evict; cancels/joins watchers before requiring a deterministic error-free denial. Original denial, addition, replay and outage assertions remain. Runtime generation/revision race guards remain unchanged and fail closed; no `ErrExpired` is converted to an allow or ignored in a stable-state assertion.

Local static `git diff --check` only; no build, formatting tool, test or load execution after corrections. Capacity HOLD remains until chief confirms Stellarc's frozen inherited-store regression slot finished AND a quiet capacity window. No builder resync, cleanup, restart, resource change, deployment/commit/push/tag/publication or fanout. Coordinator owns independent delta-review/deployment after a fresh exact freeze and complete gate.

### MacBook non-Docker verification (later than the failed fxbuilder gate)

Approved isolated MacBook job completed using **Bun1.4.0** frozen install/build/TS tests, **Node24.21.0** runtime and Go1.26.0 arm64. Full typecheck/web+server+CLI+demo/TS build, Go vet/tests/race, registry unit checks, **273 TS tests / 363 assertions**, **19 top-level +256 Go subtests**, **254 vectors /94 rules**, **21/21 mutations**, schema/vector regeneration and actionlint passed. One Go live fixture test skipped; not counted as a pass. Final **126 input hashes match local source**, manifest SHA-256 `ecc4bc9960ea92b6610b998ab307cec7883484f790bc52ebbf71d22ee508ef78`; only Go formatting was reconciled locally after review.

Two initial adapter ENOENT failures (vectors/check + generation: omitted `contract/CONTRACT.md`) are retained, not erased. After adding its exact hash, only those blocked phases plus race checks completed under the released private task lock; `NON_DOCKER_COMPLETION_EXIT 0`, `INPUTS_UNCHANGED 126`. All real-server/PostgreSQL P16/P17/P18 and remaining integration checks are **NOT RUN** on this candidate: MacBook has no available Docker engine and no service start was authorized. This is not a full engine green receipt, independent review approval or deployment. fxbuilder HOLD/Stellarc order unchanged.

Detailed actual receipts: `/home/rpw/.hermes/cache/scratch/auth-mac-ci-receipt.md` and `/home/rpw/.hermes/cache/scratch/auth-mac-receipts/`. Adapter differences: Python timed subprocess/private fcntl task lock/local macOS disk checks instead of GNU timeout/flock/findmnt; fresh arm64 frozen Bun deps, no Linux node_modules. Production runtime is not migrated to Bun.

### Real-server verification completed in owned k3s fixture

Full real PostgreSQL17/Node24 HTTP gate: **64 pass /0 fail**, **797 assertions**, **107.49s**, `REAL_PROOFS_EXIT 0`, `INPUTS_UNCHANGED 126`. P16 both shipping SDK boundaries passed (`TestEngineLive` 0.34s); P17 actual two-server/caches, notifications/cancellation, >30s partition expiry and six-worker contention passed; P18 capability convergence passed. Typecheck/server build reran after the only source delta: external owned-disposable-PG fixture guard in `test/proofs.test.ts`; Docker default remains. No assertion or deadline relaxed.

Final source manifest SHA-256 **92881f256c6bb2e5ff54feba6b254abdc0c30a507246db581509924dda414ded**, all126 inputs match local bytes. Prior Mac non-Docker gates reconcile on unchanged125 inputs. Separate fixture/adapter/log hashes retained. Earlier Mac relay failure (51/13), direct-forward setup failure and cold Go compile timeout (63/1) retained; final warm preparatory Go suite separates compilation from P16's original60s deadline and full suite reran.

Successful namespace `noov-auth-proof-fe0fcab5aeb2`, UID `8b567afa-b38c-4ae9-bcb7-583d712bd317`, Job/PG exits0. Explicit quotas/limits, emptyDir, nonroot, no public ingress, task NetworkPolicy. All3 owned namespaces read back absent after evidence collection, owned pods0 and Mac task lock free. Full receipt `/home/rpw/.hermes/cache/scratch/auth-k3s-final-receipt.md`, logs/status/artifact hashes beside it. SDK-instance restart is tested; DB crash/server mid-workload restart is NOT claimed. No deployable binary hash/promotion or production capacity claim. No deployment/commit/push/publication; independent exact delta review remains parent-owned.

### Deliberate operational ceilings

The global authorization-write row lock favors correctness and commit ordering over write throughput; shared org/user/session events conservatively evict all apps. The event log is retained indefinitely (no unreviewed pruning/gap retention policy); add operator retention/checkpoints before high-volume operation. No push-webhook worker is installed: transactional PostgreSQL NOTIFY wakes authenticated bounded long-poll requests, with durable replay/feed authority and a fixed 30-second maximum lease. Registry pulls are explicit/on-deploy, not periodic by default. UI, live fxcluster rollout and independent review acceptance remain coordinator-owned.
