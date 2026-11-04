# Release-gate hardening

Scope: follow-up PR #1 review findings, independent of the conformance writer. This is NOT the full contract-v1 release verdict.

## Changes
- Client gate stops before tests when vector generation, directory setup or frozen dependency install fails.
- Go gate stops before tests when tidy fails.
- Final gate records fixture hashes before the first regeneration, rejecting stale checked-in artifacts.
- Publishing calls the full contract workflow at the same revision and depends on every job succeeding. Package-tag decoupling remains owned by feat/conformance.
- Manifest derives current contract revision and exact provider pins from repository sources; checker rejects stale provenance.
- Schemas explicitly document lexical integer limitations; Python text I/O uses UTF-8.
- Corrected stale contract/console references and historical client/proof evidence summaries without rewriting historical reviewer verdicts.

## Executed evidence
On fxbuilder, `~/ws/auth-release-gates.log`:
- RED: shell regression probe demonstrated vector-generation, install and tidy failures each returned exit 0, and stale regenerated fixtures also returned 0. Accepting control returned 0.
- GREEN: `vectors: PASS (exit=42)`, `install: PASS (exit=43)`, `tidy: PASS (exit=44)`, `stale: PASS (exit=1)`, `ok: PASS (exit=0)`.
- Manifest checker rejected original R1.7 provenance against R1.8 before generator correction.
- Generator: 254 vectors / 94 rules. Manifest checker passed after correction.
- Both generators run twice; before/after hashes identical for schemas and vectors.
- actionlint `.github/workflows/*.yml`: exit 0.
- Terminal marker: `RELEASE_GATE_HARDENING_PASS`.

The shell regression probe deliberately substitutes tool executables; it proves failure propagation, NOT the TS/Go suites. Full repository hosted CI is required separately. Publishing itself is intentionally NOT invoked before the full release gate.
