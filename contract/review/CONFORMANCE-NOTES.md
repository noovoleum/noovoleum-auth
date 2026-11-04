# Server conformance — blocking contract question

## CONFORMANCE-Q1 — Org-facts visibility after eligibility changes

**Status: implementation paused for clarification, as required by CONFORMANCE-BRIEF.md.**

CONTRACT.md §4.4 specifies bearer authentication, audience binding, and an `eligible` value computed from current ancestor status. It does not specify which target orgs a bearer may query, or whether visibility survives an ancestor suspension. §4.5 also permits overflow tokens without embedded org entries.

The inherited, uncommitted `orgFacts` handler adds a visibility rule not present in the contract: the caller must currently have an effective org entry on the target's path. Suspending an ancestor removes all such entries, so the endpoint returns 404 rather than facts with `eligible: false`.

**Observed on fxbuilder, Node 24.21.0:** `~/ws/noov-conf-p12.log`, run started 2026-11-04T04:46:04Z. Typecheck exit 0; server build exit 0; real-server proofs 52 pass / 2 fail, 311 assertions. The primary P12 failure expects `{status: "active", eligible: false, ceiling: []}` after suspending the target's ancestor, but receives 404. The following decisions test fails to obtain an authorization code because the interrupted facts test leaves that fixture suspended; that second failure is not evidence of a separate decisions defect.

**Decision needed:** Which org-facts visibility policy is normative?

1. Any valid user access token may query any org's audience-limited facts (the endpoint description currently states no additional visibility restriction).
2. Restrict by current membership/ancestry, independently of effective permissions and ancestor eligibility, so suspended paths remain visible to members.
3. Restrict by embedded token org entries, with a specified equivalent for overflow tokens.
4. Retain the inherited current-effective-entry rule and explicitly allow 404 after eligibility loss; then the P12 expectation must change only after contract ratification.

These policies differ in org-tree disclosure and stale-token behavior. No option has been silently selected, and neither clients nor shared vectors have been weakened.

## Other observed acceptance gaps (not policy questions)

- The inherited `chains` comment explicitly defers a consistent read transaction, while §3.3 and §4.4 require one consistent tree/facts revision. That is an implementation gap, not permission to relax the contract.
- Registration item 6, real SDK interop item 8, item 10 and the final full TS/Go gates remain outstanding. No PR, tag, merge or publish is appropriate yet.
- Initial P12 attempt used PATH's Node 22.12.0 and failed during health readiness with an Effect HTTP content-length error. It exercised no endpoint tests. The rerun pinned the verified Node 24.21.0 binary; do not count the Node 22 setup failure as behavioral evidence.

All inherited dirty implementation/test edits are preserved. Only this question and the interim results report are being committed while paused.
