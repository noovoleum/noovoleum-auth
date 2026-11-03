# Review brief: noovoleum-auth contract v1 (R1)

Load these skills with skill_view first: `adversarial-design-review` (follow "Design-document reviews"),
`identity-provider-operations`. Do NOT use delegate_task.

## What you review
`/home/rpw/noovoleum/noovoleum-auth/contract/CONTRACT.md` (branch `contract/v1`, repo `noovoleum/noovoleum-auth`).
It is the token / login / registration contract every Noovoleum service will build against for years.
The user's bar: "everything we build here must be future proof". Ground truth for what the server does today:
`server/auth.ts`, `server/acl.ts`, `server/main.ts`, `shared/api.ts`, `shared/guide.ts`, `demo/bff.ts`.
The Better Auth 1.7.15 + `@better-auth/oauth-provider` 1.7.15 sources are in `node_modules/` — read them to
check every claim about what the stack can do (e.g. whether a login_ticket / back-channel authorize is
possible, how prompt/loginPage work, refresh reuse handling, JWKS/alg). A contract rule the stack cannot
honour without a fork is a finding.

## Your lens: {LENS}

## Rules
- READ-ONLY except your report file `{REPORT}`. No commits, no edits to the contract.
- No tool call may wait more than ~60 s. No builds/tests on this host (compute guard); reading source is fine.
- Every finding: BLOCKER / MAJOR / MINOR, VERIFIED or SUSPECTED, citation (CONTRACT.md §, or file:line in the
  repo / node_modules), concrete fix wording for the contract. Also list what you checked and found sound.
- Answer the contract's §11 open questions with a recommendation each (industry standard + reason).
- Write the report skeleton first, fill as you go (you may be restarted).
- End the report with exactly: `VERDICT: <SHIP|REVISE> (<n> blockers, <m> majors, <k> minors)`
- Final chat message: verdict line, counts, top 5 findings, report path. No filler.
