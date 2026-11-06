# Server conformance results — READY FOR TAG

Branch: `feat/conformance`; target: `contract/v1`. No live-demo changes, restarts, tags, merges or publishing.

## Proven slices

- go-jose v4.1.8 (`cfc5544`), single application resource (`b30a8a7`), v1 claims (`5a31c3a`).
- Items 3/4/5 and Q1: bearer org pagination, audience-bound org facts, current-data decisions and consistent read snapshots.
- Item 7: `/v1` problem responses and the existing console typed-client content-type adapter.
- CONTRACT.md §4.4 records Raisal's approved Q1 policy; CONFORMANCE-NOTES.md closes the question with historical red evidence.

## Verified P1–P12 receipt

fxbuilder `~/ws/noov-q1-green.log`, started **2026-11-05T15:06:48Z**:

| Gate | Actual result |
|---|---|
| Runtime | Node **24.21.0**, Bun 1.4.0 |
| Full server/web typecheck | `TC_EXIT 0` |
| Server/CLI/demo server build | `BUILD_EXIT 0` |
| Full real-server P1–P12 proofs | **56 pass / 0 fail**, **338 assertions**, 84.75 s |
| Proof process | `PROOFS_EXIT 0`, `DONE` |

The detached gate survived the Terminus gateway restart; no conformance process remained on recovery. Parsed pass/fail lines match the declared totals. SHA-256 comparisons verified that the tested remote server/db.ts, server/acl.ts, server/guards.ts, server/main.ts, test/proofs.test.ts and web/src/console/data.ts exactly match the local source being committed. The completed run was not repeated.

Coverage added: ancestor suspension retains visibility with `eligible: false`; current membership without effective grants; removed membership despite stale token entries; overflow without embedded entries; unrelated, missing and deleted targets; fixture restoration in `finally`. P3 additionally proves repeatable-read/read-only isolation across a concurrent committed ancestor change, transaction rollback and one-connection pool reuse. Decisions share the read snapshot, and the session lookup binds `sid` to the user subject.

The secret-rotation fixture now uses the newly active Warden credential after explicitly proving the old credential revoked. No client or shared vector was weakened.

## Item 6 — manifest registration proven

`~/ws/noov-registration.log`, START 2026-11-05T16:38:29Z, Node 24.21.0; verified local TMPDIR `/var/tmp/noov-conformance-rpw` on ext2/ext3 (not NFS). Full typecheck 0, server build 0, P1–P13 **57 pass / 0 fail**, **364 assertions**, 57.18 s, PROOFS_EXIT 0, DONE. Red receipt `~/ws/noov-red.log` first failed missing-precondition handling (400 instead of 428).

GET returns normalized stored manifest + strong ETag; conditional PUT serializes on the app row. Equal normalized state preserves ETag and creates no audit row, numeric versions cannot roll back, concurrent writers yield one success/one 412. Removal confirmations, inert retained role grants, audited tombstones and confirmed restoration are covered; optional descriptions survive omission. Demo source, smoke source and typed API/docs now use the manifest protocol; live demo untouched.

## Item 8 — real SDK/server interop proven

`~/ws/noov-interop.log`: Node 24.21.0, verified local ext2/ext3 TMPDIR; full typecheck 0, server build 0, P1–P14 **58 pass / 0 fail**, **391 assertions**, 49.85 s, PROOFS_EXIT 0, DONE. The unchanged TS SDK performs real machine credential grants, NoovAuth.registerPermissions GET/conditional PUT, verifyAccessToken, resolveOrgs (40 overflow memberships), orgFactsClient, can and NoovAuth.decide against the proof server/database. Suspension and foreign-client decisions fail closed. Only network routing uses a loopback ingress adapter; no synthetic responses.

Red interop caught the provider deriving userinfo audience from a serving alias. The signer now canonicalizes only our auth-owned implicit userinfo audience; application audiences remain unchanged. The harness uses an HTTPS issuer without weakening SDK validation. Deleted-org fixture restoration now also restores cascaded memberships. No SDK source or shared vector was changed.

## Item 10 — owner union and package metadata proven

`~/ws/noov-metadata.log`, START 2026-11-05T16:49:28Z, Node 24.21.0/local ext2/ext3 TMPDIR: typecheck 0, server build 0, P1–P15 **59 pass / 0 fail**, **413 assertions**, 53.27 s, PROOFS_EXIT 0, DONE. Red P15 (`~/ws/noov-meta-red.log`) caught missing auth:audit.pii:read in platform_owner. Owner permissions now derive from the union of other platform roles plus its staff-management permission. README reflects ES256/v1 claims and conditional manifests. TS publishing uses clients/ts/vX.Y.Z with the existing version guard; Go retains clients/go/vX.Y.Z. Publication depends on the reusable full contract workflow, package-write restricted to the publishing job. No publishing event was triggered.

## Earlier receipts (not current results)

- Recovered P11-only run: 51 pass / 0 fail, 291 assertions.
- Initial P12 run: 52 pass / 2 fail, 311 assertions; suspension visibility failure plus fixture cascade.
- Expanded Q1 red run: 53 pass / 3 fail, 325 assertions; suspension and zero-grant visibility fail, plus the stale rotation credential fixture.
- An intermediate implementation run caught a shadowed database reader and a type-narrowing error; both were fixed before the green receipt above.
- PATH's Node 22 caused an earlier readiness failure; it was an environment error, not endpoint-test evidence.

## Final full gate — PASS

Verified source revision: `64324e949c3b154f4391964d650a89231b2a5e15`. Final gate `~/ws/noov-final.log`, START **2026-11-05T16:51:13Z**, **FINAL_EXIT 0**, DONE. Node 24.21.0, Go 1.25.0, Bun 1.4.0. Temporary outputs used `/var/tmp/noov-conformance-rpw`, verified ext2/ext3 rather than the NFS-backed home/workspace.

| Gate | Actual result |
|---|---|
| Full repository server/web typecheck | exit 0 |
| Full web + server/CLI/demo build | exit 0 |
| Real-server P1–P15 proofs | **59 pass / 0 fail**, **413 assertions** |
| TS full package suite | **270 pass / 0 fail**, **350 assertions**, 6 files |
| Publishable TS package build | exit 0 |
| Go full suite (`-count=1 -v ./...`) | **17 top-level tests + 256 subtests pass**, 0 failures, 1 package |
| Go formatting and vet | exit 0 |
| Behavioral mutation gate | **21/21 killed**, no compile-only kills |
| Shared TS/Go vector parity | **254 vectors / 94 rules**, both suites complete |
| Regenerated schemas/vectors | byte-identical to pre-generation inputs |
| actionlint (all workflow files) | exit 0 |

Pass/fail totals were parsed from actual logs, not inferred. All **50 source/artifact input hashes** captured before the final run match the local checkout. SDK implementation sources and shared vectors were not weakened or changed to fit the server. Mutation edits were restored by the runner. CI publication was not invoked; workflow validation is local actionlint plus runtime gate execution, not evidence of a release event.

## Delivery and approval boundary

- Item 6 checkpoint: `5f456ff1c7511f49a152a0088a7a7582f3e61c06`.
- Item 8 checkpoint: `46aee14d258ec67993012b4f37cfebd0a4076ed1`.
- Item 10 / verified implementation: `64324e949c3b154f4391964d650a89231b2a5e15`.
- Every checkpoint was pushed only to `feat/conformance` and verified using origin readback.
- No remaining blocker in the assigned conformance brief. **READY FOR TAG** means these assigned implementation gates pass; it does not mean a release has happened.
- Latest user scope forbids PR/tag/merge/publish/live changes. **Tagging requires explicit user approval**; branch integration and release approval remain with the coordinator/user.
