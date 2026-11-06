# Review revision results — R1.7

Fix commit: `62e1c4b8928e8904f7bef3a987cb0c60153f2240`. The independent delta review closed all 4 majors and 12 of 13 minors at that commit; MINOR-1 remained PARTIAL because the contract lacked its lexical integer rule. CONTRACT.md R1.8 §4.3a subsequently added that rule, closing the wording residue (MINOR-D1); the historical delta report is unchanged. No packages published; no server source modified.

## Current verified evidence

- 254 shared vectors, 94 rules; all IDs reported and passed in TS and Go.
- TS: 270 pass, 0 fail, 350 expectations, 6 files. Publishable JS/declarations compile.
- Go: 17 top-level tests and 256 subtests pass (254 vectors + 2 registration subtests), zero fail; go vet and fail-on-output gofmt gate green.
- Behavioral mutation gate: 21 / 21 killed, no compile-error kills. Includes every MAJOR-4 mutation category. P-384-vs-ES256 fixture rejects in both libraries; dropping only the redundant Go curve guard did NOT produce an acceptance and is not counted as a mutation kill.
- Root server + web full typecheck/build: `REPO_GATE_PASS` on fxbuilder. Initial frozen root install exposed a stale `cn` lockfile entry (absent from package.json); regenerated lock removes only that entry. Root lockfile v2 requires newer Bun; isolated Bun 1.4.4 used for the repository job, no host toolchain replaced.
- Consumer final gate: `FINAL_GATE_PASS`, manifest green, deterministic regeneration SHA lists identical.
- Hosted CI **green** on fix commit: [run 41610407011](https://github.com/noovoleum/noovoleum-auth/actions/runs/41610407011), both `consumers` and `server-web` success. Includes SHA-pinned actions, all suites, go vet/gofmt, mutation gate, manifest and deterministic artifacts.

## Commands and current real tails

`rsync -az --exclude .git --exclude node_modules --exclude dist ./ fxbuilder:ws/noov-auth-clients/`

On fxbuilder:
- `bash ~/ws/noov-auth-clients/contract/build/final-gate.sh`
- `bash ~/ws/noov-auth-clients/contract/build/repo-gate.sh`
- `bash ~/ws/noov-auth-clients/contract/build/mutation-gate.sh`

All subprocesses bounded; no tool call waited more than 60 seconds. Mutation suite runs separately, then restores source bytes in finally blocks. Current logs replace prior-run logs in `clients-logs/`.

TS:
```
(pass) R-webhook-signature-base64-reject [0.13ms]

 270 pass
 0 fail
 350 expect() calls
Ran 270 tests across 6 files. [1137.00ms]
$ tsc -p tsconfig.json
TS_EXIT=0
```
Go:
```
--- PASS: TestMiddleware (0.00s)
=== RUN   TestDuplicateNested
--- PASS: TestDuplicateNested (0.00s)
PASS
ok  	github.com/noovoleum/noovoleum-auth/clients/go	0.542s
GO_EXIT=0
```
Manifest:
```
MANIFEST PASS 254 vectors 94 rules
C1-critical 6
C1-duplicate-json 3
C1-nv 2
C2-permission 4
C4.1-alg 5
C4.1-aud 5
C4.1-exp 2
C4.1-iss 2
C4.1-kid 3
C4.1-nbf 2
C4.1-signature 2
C4.1-typ 2
C4.3-optional-auth_time 3
C4.3-optional-email 3
C4.3-optional-email_verified 3
C4.3-optional-name 3
C4.3-optional-nbf 3
C4.3-optional-nv_crit 3
C4.3-optional-orgs_overflow 3
C4.3-optional-scope 3
C4.3-optional-sid 3
C4.3-org-id 4
C4.3-org-kind 4
C4.3-org-name 4
C4.3-org-parent_id 4
C4.3-org-path 4
C4.3-org-permissions 4
C4.3-org-roles 4
C4.3-org-scope 4
C4.3-org-slug 4
C4.3-permissions-sort 2
C4.3-required-aud 4
C4.3-required-azp 4
C4.3-required-client_id 4
C4.3-required-exp 4
C4.3-required-iat 4
C4.3-required-iss 4
C4.3-required-jti 4
C4.3-required-nv 4
C4.3-required-orgs 4
C4.3-required-sub 4
C4.4-exact 2
C4.4-independent 2
C4.4-scope 2
C4.4-sort 2
C4.4-subtree-ancestry 2
C4.4-subtree-audience 2
C4.4-subtree-ceiling 2
C4.4-subtree-eligible 2
C4.4-subtree-expiry 2
C4.4-subtree-missing 2
C4.4-subtree-status 2
C4.4-unique 2
C4.5-expiry 2
C4.5-pages 3
C4.5-raw 2
C4.5-revision 2
C5-machine-auth_time 2
C5-machine-email 2
C5-machine-name 2
C5-machine-orgs 2
C5-machine-sid 2
C9-rotation 2
C9-signature 2
C9-time 2
R-audience-exact 3
R-cursor-empty 2
R-cursor-loop 2
R-cursor-missing 2
R-duplicate-kid 3
R-eddsa-opt-in 2
R-facts-id 2
R-facts-path-depth 2
R-facts-path-duplicate 2
R-facts-path-ending 2
R-key-curve 2
R-machine-email_verified 2
R-machine-orgs_overflow 2
R-machine-scope 2
R-machine-scope-missing 2
R-machine-sub 2
R-numeric-integer 4
R-optional-present 2
R-overflow-expiry 2
R-unknown-claims 2
R-webhook-boundary--1 2
R-webhook-boundary-1 2
R-webhook-decimal 2
R-webhook-id 2
R-webhook-order 2
R-webhook-secret-invalid 2
R-webhook-secret-newline 2
R-webhook-secret-unpadded 2
R-webhook-signature-base64 2
```
Mutation output:
```
ts-facts-id KILLED
ts-overflow-expiry KILLED
ts-audience-normalized KILLED
ts-machine-scope KILLED
ts-machine-sub KILLED
ts-machine-overflow KILLED
ts-machine-email-verified KILLED
ts-eddsa-opt-in KILLED
ts-webhook-id KILLED
ts-webhook-boundary KILLED
ts-webhook-order KILLED
ts-duplicate-kid KILLED
ts-integer-lexeme KILLED
ts-cursor-loop KILLED
ts-cursor-missing KILLED
ts-facts-path KILLED
go-facts-id KILLED
go-overflow-expiry KILLED
go-webhook-id KILLED
go-webhook-order KILLED
go-facts-path KILLED
MUTATION_GATE_PASS 21
```

---
## Historical initial implementation (superseded counts/logs)

# Consumer release-gate results — R1.6

Status: implemented and locally verified on fxbuilder; independent review and hosted CI pending. No server files changed. No packages published.

## Verified counts

- Shared golden vectors: 192 across 65 rules.
- TS: 201 passing tests, 0 failing; includes every vector plus integration/transport checks. Publishable JS + declaration build passed.
- Go: 192 passing vector subtests plus 7 passing top-level tests (including vector runner) and 2 registration subtests. `go test -count=1 -v ./...` and `go vet ./...` passed.
- Manifest: every listed rule has accept + reject, both suites report every fixture ID.
- Determinism: second generator run produced identical SHA256 lists.
- New contract ambiguities: none. CLIENTS-Q1..Q3 resolved by R1.5.

## Exact execution

Sync (Terminus): `rsync -az --exclude .git --exclude node_modules --exclude dist ./ fxbuilder:ws/noov-auth-clients/`

Launch: `ssh fxbuilder 'nohup bash ~/ws/noov-auth-clients/contract/build/final-gate.sh > ~/ws/noov-auth-clients-final.log 2>&1 < /dev/null &'`

The committed gate scripts set toolchain PATH and execute:

- `timeout 120 bun contract/vectors/gen.ts`
- `timeout 120 bun install` in clients/ts
- `timeout 120 bun test` in clients/ts
- `timeout 120 bun run build` in clients/ts
- `gofmt -w ./*.go` in clients/go
- `timeout 120 go mod tidy`
- `timeout 120 go test -count=1 -v ./...`
- `python3 contract/vectors/check.py <ts-log> <go-log>`
- generator rerun, before/after `sha256sum` comparison
- `timeout 120 go vet ./...`

Go caching was explicitly disabled after discovering that fixtures outside the Go module do not invalidate its test cache. Final gate reran every fixture.

## Real output tails

TS:
```
(pass) strict JSON rejects nested duplicate and escaped keys [0.10ms]

 201 pass
 0 fail
 244 expect() calls
Ran 201 tests across 4 files. [563.00ms]
$ tsc -p tsconfig.json
TS_EXIT=0
```
Go:
```
--- PASS: TestDecisionFailClosed (0.00s)
=== RUN   TestMiddleware
--- PASS: TestMiddleware (0.00s)
=== RUN   TestDuplicateNested
--- PASS: TestDuplicateNested (0.00s)
PASS
ok  	github.com/noovoleum/noovoleum-auth/clients/go	0.225s
GO_EXIT=0
```
Gate:
```
GENERATED 192 vectors 65 rules
FINAL_GATE_PASS
```

Full real logs: `contract/review/clients-logs/`.

## Vector counts per rule

```
MANIFEST PASS 192 vectors 65 rules
C1-critical 6
C1-duplicate-json 3
C1-nv 2
C2-permission 4
C4.1-alg 5
C4.1-aud 5
C4.1-exp 2
C4.1-iss 2
C4.1-kid 3
C4.1-nbf 2
C4.1-signature 2
C4.1-typ 2
C4.3-optional-auth_time 3
C4.3-optional-email 3
C4.3-optional-email_verified 3
C4.3-optional-name 3
C4.3-optional-nbf 3
C4.3-optional-nv_crit 3
C4.3-optional-orgs_overflow 3
C4.3-optional-scope 3
C4.3-optional-sid 3
C4.3-org-id 4
C4.3-org-kind 4
C4.3-org-name 4
C4.3-org-parent_id 4
C4.3-org-path 4
C4.3-org-permissions 4
C4.3-org-roles 4
C4.3-org-scope 4
C4.3-org-slug 4
C4.3-permissions-sort 2
C4.3-required-aud 4
C4.3-required-azp 4
C4.3-required-client_id 4
C4.3-required-exp 4
C4.3-required-iat 4
C4.3-required-iss 4
C4.3-required-jti 4
C4.3-required-nv 4
C4.3-required-orgs 4
C4.3-required-sub 4
C4.4-exact 2
C4.4-independent 2
C4.4-scope 2
C4.4-sort 2
C4.4-subtree-ancestry 2
C4.4-subtree-audience 2
C4.4-subtree-ceiling 2
C4.4-subtree-eligible 2
C4.4-subtree-expiry 2
C4.4-subtree-missing 2
C4.4-subtree-status 2
C4.4-unique 2
C4.5-expiry 2
C4.5-pages 3
C4.5-raw 2
C4.5-revision 2
C5-machine-auth_time 2
C5-machine-email 2
C5-machine-name 2
C5-machine-orgs 2
C5-machine-sid 2
C9-rotation 2
C9-signature 2
C9-time 2
```

## Review handoff

This is consumer-side coverage only, not the server-proof gate or a claim that contract-v1.0.0 can be tagged. Parent agent owns independent review (this build was explicitly prohibited from delegating). The manifest enumerates the implemented consumer fixture rules; server rules remain in the server-proof workstream. CI workflow is committed for push/PR but its hosted run is not yet claimed green.
