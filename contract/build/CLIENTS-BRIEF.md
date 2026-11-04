# Build brief: schemas, golden vectors, TS + Go client packages (branch `feat/clients`)

Worktree: `/home/rpw/noovoleum/.sessions/noovoleum-auth-clients` (branch `feat/clients`, pushed; commit + push as you go).
Load skills first with skill_view: `terminus-fxbuilder-offload`, `test-driven-development`, `identity-provider-operations`.
Do NOT use delegate_task.

## Goal
Implement the consumer side of `contract/CONTRACT.md` (DRAFT R1.4) §15 release gate, minus the server proofs
(another agent does those on `spike/proofs`; do not touch `server/`).

1. `contract/schema/`: JSON Schema (2020-12) for the user access token, machine token, ID token, org entry,
   `GET /v1/me/orgs`, `GET /v1/orgs/{id}` (org facts), `POST /v1/decisions` request/response, `PUT/GET /v1/apps/{app}`,
   problem+json, webhook envelope. Enum fail-closed readings per §1.2 documented in each schema.
2. `contract/vectors/`: golden vectors. A fixed ES256 test JWKS (private key committed, clearly marked test-only),
   a `manifest.json` mapping every consumer-side MUST (rule id like `C4.1-typ`, `C4.4-subtree-eligible`, …) to vectors.
   Each vector: `{id, rule, now, issuer, audience, jwks, token (compact, fully encoded, no ellipses), org_facts?,
   orgs_pages?, query: {org, permission}?, expect: {valid, error?, allow?}}`. Cover accept AND reject for: typ,
   alg (none/HS256/EdDSA-not-opted/alg≠JWK alg), kid, signature, iss exact, aud string+array+userinfo-extra+wrong,
   exp/nbf ±30 s leeway boundaries, nv, nv_crit (act/cnf/unknown), duplicate JSON keys, missing/null/wrong-type
   required fields, unknown scope grants nothing, (id,scope) uniqueness/sort, org vs subtree can(), subtree requires
   eligible + ceiling, overflow (orgs_overflow → raw can fails closed; resolveOrgs over pages; snapshot revision
   mismatch), permission grammar (dotted resources, 128-byte limit, case-sensitive), machine token profile (no orgs/sid),
   webhook signature (Standard Webhooks, ±5 min, rotation, constant-time).
   A generator script `contract/vectors/gen.ts` produces them deterministically from a seed; commit its output.
3. `clients/ts` → npm package `@noovoleum/auth` (publishConfig to GitHub Packages `https://npm.pkg.github.com`,
   scope @noovoleum). Exports: `verifyAccessToken`, `verifyMachineToken`, `resolveOrgs`, `can`, `orgFactsClient`,
   `decide` (calls /v1/decisions), `verifyWebhook`, `registerPermissions` (PUT with manifest_version + If-Match/
   If-None-Match). Use `jose` only. Runs all vectors in its test.
4. `clients/go` → module `github.com/noovoleum/noovoleum-auth/clients/go`, package `noovauth`. Same surface
   (`VerifyAccessToken`, `ResolveOrgs`, `Can`, `Decide`, `VerifyWebhook`, `RegisterPermissions`) + `net/http`
   middleware. Use stdlib + `github.com/go-jose/go-jose/v4` only. `go test -v ./...` runs all vectors.
5. CI: `.github/workflows/contract.yml` — on PR/push: TS `bun test` in clients/ts, Go `go test -v ./...` in clients/go,
   both over the same vectors; plus a vector-manifest check (every rule id has ≥1 accept and ≥1 reject vector, and both
   suites report every vector id). Full-repo checks, no changed-files shortcuts, timeouts on every job.

## How
- **All builds/tests run on fxbuilder** (Terminus compute guard blocks bun/go/tsc locally; exit 126). fxbuilder has
  bun 1.3.5, go 1.25, node. Sync the worktree there (rsync excluding node_modules/dist), run detached with logs, poll.
  Every tool call ≤ ~60 s of waiting; `timeout` on long commands.
- The two packages must agree on every vector; a disagreement is a bug in one of them or an ambiguity in the contract —
  if the latter, write it in `contract/review/CLIENTS-NOTES.md` with the exact clause and stop guessing.
- Smallest correct code. No framework beyond the named deps.
- Write `contract/review/CLIENTS-RESULTS.md`: vector counts per rule, TS and Go pass counts, exact commands + log tails.
  Real output only — never fabricate.

## Done
Both suites green on all vectors, manifest check green, CI workflow committed, pushed on `feat/clients`. Do not publish
packages. Final chat message: vector count, TS/Go pass counts, open contract ambiguities, commit hash. No filler.
