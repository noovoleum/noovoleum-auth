# Server conformance results — in progress

Branch: `feat/conformance`; target: `contract/v1`. No live-demo changes, restarts, tags or publishing.

## Recovered evidence

- Committed slices: go-jose v4.1.8 (`cfc5544`), single application resource (`b30a8a7`), v1 claims (`5a31c3a`).
- Recovered fxbuilder `~/ws/noov-conf.log`: typecheck exit 0; proofs 51 pass / 0 fail, 291 assertions, proofs exit 0, DONE. This receipt includes P11 problem responses but **does not cover the dirty P12 endpoints**.
- Preserved dirty changes in `server/acl.ts`, `server/guards.ts`, `server/main.ts`, `test/proofs.test.ts`, and `web/src/console/data.ts`.

## Current verification and blocker

- Node 24.21.0 P12 run (`~/ws/noov-conf-p12.log`, 2026-11-04T04:46:04Z): typecheck exit 0; server build exit 0; **52 pass / 2 fail**, 311 assertions, 54 tests. No acceptance gate is claimed green for this dirty slice.
- Primary failure: org facts returns 404 after ancestor suspension, whereas the inherited P12 proof expects `eligible: false`. The decisions test then fails at login because the failed facts assertion leaves the fixture suspended; decisions behavior is not yet proven by this run.
- **Paused under the brief's ambiguity rule:** org-facts visibility is unspecified. See `CONFORMANCE-NOTES.md` Q1 for the exact policy choice. No tests or client expectations were relaxed.
- Initial attempt used Node 22 from PATH and failed at health readiness; this is an environment failure, not a behavioral receipt. The pinned Node 24 rerun is the relevant evidence.

## Remaining acceptance gates

- Items 3/4/5: verify P12 org pagination, org facts and decisions against the real server; retain negative/security checks.
- Item 6: conditional manifest registration, normalization, tombstones and confirmation protocol.
- Item 8: unchanged TS SDK against the real server, including registration and decisions.
- Item 10: derived platform-owner union, README example and SDK-specific publish tag.
- Final full typecheck, build, proofs, TS vectors/mutations and Go gates; record actual counts and receipts here.
- Push proven slices by explicit paths; open PR to `contract/v1` only when all acceptance criteria pass. Do not merge.

No claim of completed conformance or release is made by this interim report.
