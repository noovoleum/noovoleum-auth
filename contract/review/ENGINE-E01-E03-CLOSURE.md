# E01–E03 exact-candidate closure review

## Verdict

**SHIP — E01, E02 and E03 fixed. No new demonstrable security/correctness blocker found in the scoped delta or its induced interactions.** This closes the three blockers in `ENGINE-DELTA-REVIEW.md` for the exact candidate below; it is not a deployment, publication or full-IAM acceptance claim. The original review's other accepted controls, residuals and deferrals stand.

## Candidate integrity and scope

- Reviewer: Terminus, independent review sub-agent. Static source review and retained-evidence inspection only; no test/build execution, subagents, source edits, installs, fixture starts, deployment or commits.
- Checkout: `/home/rpw/noovoleum/.sessions/noovoleum-auth-conformance`; branch `feat/conformance`; HEAD `17f58409b82cc41debfab079485fc0ae099768d1`. Dirty/untracked candidate inputs were included, not replaced by a HEAD-only diff.
- Current manifest: `/home/rpw/.hermes/cache/scratch/auth-delta-green2-inputs.json`, SHA-256 **`0dcf9e1e346deec67b5beca19f433f1457bc6104ba4b2d210defe52a9b6f445c`**. **All 128 source hashes matched before review and at final recheck; zero mismatches.** The retained green2 source archive and Mac source archive also match all 128 entries.
- Baseline: `auth-k3s-job-inputs.json`, SHA-256 **`92881f256c6bb2e5ff54feba6b254abdc0c30a507246db581509924dda414ded`**; its source archive matches all 126 entries. Programmatic manifest comparison confirms exactly six existing inputs changed: `server/acl.ts`, `server/wakeup.ts`, `clients/ts/src/index.ts`, `clients/ts/engine.test.ts`, `clients/go/engine.go`, `test/proofs.test.ts`. Two additions: `test/wakeup.test.ts`, `clients/go/engine_order_test.go`. No removed inputs; the other 120 are unchanged.
- Read the required skills, applicable identity security/evolution references, prior delta review, final receipt, relevant contract clauses and actual source/test delta. Traced the shared ACL callers, wakeup route and pinned dependency seams, SDK fill/invalidation paths, and RED→GREEN evidence. No accepted scaling, UI, pricing or business-approval deferral is reopened.
- Only authored repository artifact is this report. Tool infrastructure generated automatic output spill files during reads; no source/scratch snapshot was authored by the reviewer.

## Original finding dispositions

### E01 — FIXED: builtin grants converge from the authorization snapshot

**Source:** `server/acl.ts:326-341,353-378`; `test/proofs.test.ts:1208-1213,1253-1271`.

Ordinary builtin role evaluation now starts from native `ownerAc` / `adminAc` / `memberAc.statements`, and owner/admin application grants are taken from `known`, built from the catalog read through the same snapshot reader. It no longer depends on another process's mutable application-role statements or delivery of NOTIFY. Catalog additions and removals therefore participate directly in current authorization on either replica.

Native organization statements are not replaced or mutated by this change: provider `roles` creation and role-write catalog reloads remain unchanged. The platform-only role branch, separate org/subtree groups, current-catalog membership, audience prefixes, ancestry eligibility, every path ceiling, reserved-app exclusion outside the platform org, and approval-owned-write suppression still constrain the resulting grants. Tenant `member` does not gain the catalog union.

P17 boots both processes before registering `delta_new` through A, uses the same pre-addition user token for authoritative HTTP checks and the shipping TS SDK against A/B, then confirms removal and denial. The E01 RED archive retains the prior ACL bytes; its real proof log fails the missing-action assertion. Comparison with final P17 shows the E01 body/assertions preserved; the extra final delta is the listener reconnect case, not a weakened E01 oracle.

### E02 — FIXED: LISTEN readiness is bounded and cancellable

**Source:** `server/wakeup.ts:8-55`; unchanged ordering at `server/engine.ts:95-110`; `test/wakeup.test.ts:17-46`; `test/proofs.test.ts:1239-1248`.

The waiter, timer and abort cleanup exist before readiness is awaited. `Promise.race([g.ready, changed])` lets deadline/abort settle a never-ready LISTEN. Expiry/abort of an unready group invokes idempotent disposal, invalidates `active`, wakes/removes all shared waiters and calls `db.end()` without waiting for readiness. Connect rejection and explicit error/end use the same disposal path; a late old completion cannot mark a disposed group listening or clear a replacement group.

Shared cleanup remains bounded by 128 admitted waiters / four per client, removes timers/abort handlers, and disposes the final listener. A healthy group is shared until its last waiter closes; a failed group cannot be reused. Durable feed reads still follow successful readiness on the normal path, reread after wake, and hold no sleeping snapshot/pool connection. Failed readiness falls back to a durable read rather than granting authority from a notification.

Read published `pg@8.23.1` and Better Auth `1.7.15` source in memory and verified both tarballs against frozen lockfile SHA-512 integrity. Pinned pg's non-pipeline `Client.end()` destroys the connection stream when an active LISTEN query is hung (`package/lib/client.js:799-826`); the fix does not merely abandon the readiness promise while waiting for that query to finish. Connect startup retains its two-second connection timeout. This is dependency-source inspection, not executed fault injection by this reviewer.

Focused tests retain the original stalled abort/deadline RED oracles and green replacement/error/end checks. Real P17 additionally terminates only a matching listener in the disposable current database, obtains a response, observes a different replacement PID and verifies a post-reconnect commit response within three seconds. The receipt correctly does not credit the contaminated combined connect-failure RED as an independent reproduction, nor claim PostgreSQL crash coverage.

### E03 — FIXED: older fills cannot overwrite newer per-key authority

**Source:** `clients/ts/src/index.ts:116-119,174-196,199-212`; `clients/go/engine.go:61-81,94-182,288-304`; ordering regressions in `clients/ts/engine.test.ts:7-44` and `clients/go/engine_order_test.go:86-216`.

Both SDKs keep a per-token/org active-fill state containing a reference count and observed revision floor. Every accepted fill compares against that floor together with the existing generation, feed floor and request-start expiry checks. TS checks/updates/inserts without an intervening await; Go performs the check/update/insertion under the same mutex. A completed newer allow or deny raises the shared floor before an older fill can insert. Authorization responses do not advance the global feed cursor.

**Eviction/lifetime interaction checked explicitly:** while an earlier same-key fill remains active, completion of a newer fill cannot delete the floor: its decrement leaves the earlier reference outstanding. Clearing the entry cache at capacity, deleting an expired entry, or feed invalidation does not clear the active-fill map. A later same-key miss reuses that floor. Thus eviction cannot let the already-inflight older response bypass the comparison. The final fill's `finally`/defer removes the active state on success or error; there is no permanent expired-token floor map. Active key states and entry caches are each capped at 1024, failing closed at active-key capacity. The Go authorization context is now bounded to ten seconds (earlier caller cancellation/deadline still wins); TS retains bounded credential/request transport calls. These transport bounds assume the supported transports honor cancellation, not arbitrary caller-supplied transports that ignore it.

Generation invalidation, feed-revision rejection, JWT/server/request-start lease bounds, monotonic hard expiry and fail-closed outage behavior remain. Signed late-cancelled reset responses are rejected before feed/cache mutation. The added tests force both newer-deny/older-allow and newer-allow/older-deny, then check retained newer authority; separate controls cover invalidation during fill and cancelled late signed reset. RED logs show the old fills incorrectly succeeding, not signature/setup failures. RED→final changes retain those ordering assertions; Go formatting and strengthening cancellation from a same-revision no-op to a signed reset are not weakened oracles.

No dedicated executed cache-capacity-eviction/floor-cleanup test is present in the added suites; the eviction and lifetime conclusion above is static inspection, not claimed runtime coverage.

## Evidence binding, not a substitute for review

- Verified the supplied review-binding hashes and every non-private entry in `auth-delta-artifact-hashes.json` (81 artifacts; zero mismatches). Credential-bearing private manifests were not read or printed. RED and green source archives were verified against their own input manifests.
- Recomputed final real proof log SHA-256: **`cd22168e1095bef589a68b79351ec2511dd466d5d5fa06a08952147af6a1f1af`**. Retained output is **64 pass / 0 fail / 820 assertions**, `REAL_PROOFS_EXIT 0 SECONDS 107.431`, `INPUTS_UNCHANGED 128`. P17 passes in 39.196 seconds; actual P16 `TestEngineLive` passes in 0.29 seconds. The earlier prewarm live-test skip is not counted as that pass. Retained Job status is Complete; proof container and PG sidecar terminate with exit 0.
- E01 real RED: 63 pass / 1 fail / 541 assertions; failure is the absent new catalog action with prior ACL bytes. E02 focused RED: stalled abort and deadline fail bounded settlement. E03 TS/Go RED: both old-response ordering cases incorrectly succeed. Setup/compile failures and the contaminated connect case are not relabeled as product reproductions.
- Green2 Mac archive carries the same 128 hashes. All 16 retained phases exit 0 with actual Bun 1.4.0 / Node 24.21.0 / Go 1.26.0 arm64: full repository typecheck/build, TS package build, wakeup/registry suites, full TS suite **276 pass / 0 fail / 376 assertions**, Go vet/full tests/race with `-count=1`, **254 vectors / 94 rules**, **21 mutation kills**, generation and actionlint. Inspected the runner's phase working directories and input checks; no historical partial green is substituted for final gates.
- None of these executions was performed by this reviewer. No deployment/image promotion, live cleanup re-query, production capacity, database crash, or server-process-restart claim is made. Parent owns rollout and its verification; fxbuilder HOLD is unchanged.

**Final: SHIP for the exact E01–E03 delta.**
