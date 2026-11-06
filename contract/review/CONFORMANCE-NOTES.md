# Server conformance notes

## CONFORMANCE-Q1 — RESOLVED

Option 2 approved by Raisal on 2026-11-05, relayed via the traceability coordinator. CONTRACT.md §4.4 now records the normative rule:

- Current server-side membership in X or an ancestor on X's current path gives visibility.
- Effective grants, eligibility and token-embedded org entries never give visibility; overflow tokens follow the same rule.
- Ancestor suspension retains visibility, returning `eligible: false` and `ceiling: []` without rewriting X's own status.
- Removed membership, unrelated trees and missing/deleted targets return 404.
- Visibility grants no action permission. Membership, ancestry, eligibility and ceiling share one consistent read snapshot.

### Evidence

The inherited implementation derived visibility from current effective org entries. The first Node 24 receipt (`~/ws/noov-conf-p12.log`, 2026-11-04) had 52 pass / 2 fail: suspension caused 404 and left the next test's fixture suspended. The expanded red run (`~/ws/noov-conf-q1-red.log`, 2026-11-05) reproduced suspension and zero-effective-grant visibility failures. A third failure exposed a test fixture using Warden's explicitly revoked credential; the fixture now retains the new credential after the rotation assertions.

The verified green run is `~/ws/noov-q1-green.log`, started 2026-11-05T15:06:48Z on fxbuilder with Node 24.21.0: typecheck 0, server build 0, full P1–P12 proofs 56 pass / 0 fail, 338 assertions, proofs exit 0, DONE. It survived the Terminus gateway restart. Source hashes match the local worktree exactly.

Read-only repeatable-read transactions now cover orgAccess (token claims and org pages), org facts, and decision evaluation. The P3 proof verifies read-only/repeatable-read settings, stable reads across a concurrent committed ancestor mutation, rollback and reuse on a one-connection pool. P12 verifies suspension (restored in `finally`), membership without grants, membership removal despite stale token entries, overflow, unrelated-tree denial and deleted/missing targets.

### Historical environment failure

An earlier attempt selected PATH's Node 22.12.0 and failed health readiness with an Effect HTTP content-length error. It exercised no endpoint tests. Gates pin Node 24.21.0; that setup failure is not behavioral evidence.

## Final disposition

Items 6, 8 and 10 are complete; the full web/server, typecheck, P1–P15 real-server proofs, TS/Go suites, 21 mutation kills, vector parity, deterministic generation and actionlint all passed on implementation `64324e949c3b154f4391964d650a89231b2a5e15`. See CONFORMANCE-RESULTS.md for exact counts and receipts. Q1 has no remaining ambiguity. READY FOR TAG for the assigned conformance scope; integration/tag approval remains with the user/coordinator. No PR, tag, publish, merge or live-demo change has been made.
