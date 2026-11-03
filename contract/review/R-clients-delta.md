# R-clients delta — re-review of fix commit 62e1c4b (feat/clients @ 12656b4)

Reviewer: Terminus. Static, read-only. No bun/go/tsc run on this host (compute guard); hosted CI run 41610407011 was verified via `gh` instead.
Base of diff: e501ad9 (reviewed in R-clients.md). Fix commit: 62e1c4b. Head: 12656b4 (docs-only on top: dispositions + logs). Tree clean before and after except this report; HEAD unchanged.
Spec: contract/CONTRACT.md R1.7 (§7.4 decisions credential, §8.3 replica retry, §8.6 fromEnv). Diff inspected: `git diff e501ad9..12656b4 -- clients contract .github`.

Method notes: TS/Go sources, harnesses, tests, gen.ts, vectors.json (254 vectors parsed programmatically), manifest.json, CI workflow and gate scripts were read at head; every R-* vector cited by the disposition table was confirmed present and its kill-mechanism traced by hand against the exact mutated expression in `contract/build/mutations.py`. Suite logs (go.log 273 `--- PASS` subtests / 0 FAIL / 0 SKIP; ts.log 270 pass / 0 fail; every R-* ID present in both) are the author's; CI run 41610407011 (`success`, headSha 62e1c4b8, jobs `consumers` + `server-web` green) is the hosted execution proof.

## Closure table (prior findings → status at 12656b4)

| Finding | Status | Evidence |
|---|---|---|
| MAJOR-1 | RESOLVED | Contract pins the credential: machine token, `aud` exactly issuer-origin `/v1/decisions`, scope `decisions`, cached per resource until `exp − 30 s` (CONTRACT.md:322-327, §8.1.1 origin-derived audiences). TS: resource derived from issuer origin (index.ts:118), per-resource `#tokens` map + `#pending` singleflight (105-122), cache bound `min(expires_in, token exp) − 30` (136-138), `decide()` uses `/v1/decisions` (157). Go: integration.go:54-64 (origin-derived resource + `decisions` scope), 150-170 (per-resource cache, exp−30), Decide→/v1/decisions (237-242). Tests: review_test.go:36-88 (one token per resource), TestTokenExpiryCache (exp−30 boundary → 2 calls), cache.test.ts:5-10, review.test.ts:8. |
| MAJOR-2 | RESOLVED | Contract §8.3: on 412 re-read and retry ≤ 5 with jitter; equal-or-higher stored `manifest_version` = success. TS index.ts:143-154 (6 attempts, 10-50 ms jitter, convergence on `>=`, only `stale_manifest` swallowed). Go integration.go:190-231 (same, ctx-cancellable). Tests: two-writer concurrent race in both languages (review_test.go:36-67, review.test.ts:8), retry budget = 6 PUTs then error (TestRegistrationRetryBound, cache.test.ts:12). |
| MAJOR-3 | RESOLVED | TS `fromEnv` copies only the five `NOOV_AUTH_*` keys (index.ts:114), state in `#` hard-private fields (103-107), `toJSON` + `util.inspect.custom` redact (108-109). Go `FromEnv` reads exactly five vars (integration.go:36-46), `String`/`GoString`/`Format` redacted (48-50). Tests: TestSecretRedaction (%v/%+v/%#v/%s), review.test.ts:7 asserts `inspect(c,{showHidden:true})` and `JSON.stringify` contain neither the secret nor `UNRELATED_SECRET` — proves the env copy is selective. |
| MAJOR-4 | RESOLVED | 29 new R-* rules / 254 shared vectors covering all 10 surviving-mutant rows plus the "present optional claims" gap (`R-optional-present-accept` carries `sid`/`nv_crit:[]`/… and allows). 21/21 behavioral mutants KILLED (mutations.json, mutations.log, and the mutation-gate step inside green CI run 41610407011). Manifest R1.7 in sync (94 rules, no missing/extra). Spot-checks below. |
| MINOR-1 | PARTIAL | Code + vectors closed: TS `strictJSON` preserves number lexemes and boxes non-`-?(0|[1-9][0-9]*)` forms so `Number.isSafeInteger` fails (index.ts:28-31); Go `json.Number.Int64()` + safe-integer bound (auth.go:203-210); `R-numeric-integer` decimal/exponent/fractional reject in both suites. Residue: CONTRACT.md still has no lexical integer rule (grep `-?(0|[1-9]` = 0 hits); the rule lives only in clients/README.md:7 and the vectors. → new MINOR-D1. |
| MINOR-2 | RESOLVED | TS rejects non-canonical stamps by regex `^(0|[1-9][0-9]*)$` (index.ts:200); Go `strconv.ParseInt(stamp,10,64)` after the same regex (auth.go:796-801). `R-webhook-decimal-reject` (stamp `01800000000`, MAC over the raw string) kills a lenient/octal parse in either language. |
| MINOR-3 | RESOLVED | Canonical padded base64 both sides: TS `strictBase64` regex + round-trip (index.ts:197), Go `StdEncoding.Strict()` + round-trip (auth.go:851-857); `no_usable_secret` surfaced as an error (index.ts:206, auth.go:829-831). Vectors `R-webhook-secret-{newline,invalid,unpadded}` reject; `R-webhook-signature-base64-reject` gates the signature side. |
| MINOR-4 | RESOLVED | Kid-only selection requiring exactly one key, then `alg` equality: TS local (index.ts:65) and remote (67); Go (auth.go:416-419). Go adds explicit key-type/curve checks: ES256→`ecdsa` P-256, EdDSA→`ed25519` (auth.go:420-429). Vectors: `R-duplicate-kid-reject` (identical dup), `R-duplicate-kid-different-alg` (kid dup, alg ES384), `R-key-curve-reject` (P-384 key labelled ES256, genuinely P-384-signed token). |
| MINOR-5 | RESOLVED | Separate `orgSets` WeakSet (index.ts:10,85) — `trusted` no longer doubles as the set marker. `R-unknown-claims-accept`: token with unknown `claims:{…}` claim verifies AND `can()` allows on real orgs. |
| MINOR-6 | RESOLVED | auth.go:308-375: per-URL `cacheEntry` with its own mutex (registry lock never held across fetch), 60 s negative cache via `attempt` timestamp (failed fetches rate-limited to 1/60 s/URL), last-good set served for known kids up to 1 h, redirect-refusing client, 1 MiB body cap. TestJWKSNegativeCache: 10 concurrent goroutines → exactly 1 outbound call. |
| MINOR-7 | RESOLVED | Facts clamped to fetched_at+300: TS index.ts:186, Go auth.go:758-760. Tests: cache.test.ts `org facts expire within five minutes` (expires_at now+1000 → returns now+300), TestFactsCacheBound. |
| MINOR-8 | RESOLVED | `ErrVersion`/`ErrExpired` typed (auth.go:27-28, returned at 469-479); `strings.EqualFold(parts[0],"Bearer")` (866); `WWW-Authenticate: Bearer error="invalid_token"` + `application/problem+json` body (872-875). Tests: TestMiddlewareProblem, TestVersionError (asserts `errors.Is(e, ErrVersion)` on C1-nv-reject). |
| MINOR-9 | RESOLVED | `Scope()`/`ClientID()`/`Orgs()`/`Claim(name)` returning deep copies (auth.go:75-117). TestReadOnlyClaims mutates every returned copy and asserts the internals are unchanged (incl. nested maps and `ParentID` aliasing). |
| MINOR-10 | RESOLVED | Optional authenticated `seen(id)` callback invoked after MAC + envelope validation: TS index.ts:198,208; Go auth.go:794,845-847. Both tests assert ordering — with `secrets:[]` the hook is NOT called (`no_usable_secret` fires first) — and README:8 documents the atomic durable ≥72 h check-and-record contract. |
| MINOR-11 | RESOLVED | Actions SHA-pinned (checkout@11d5960a…, setup-bun@0c5077e5…, setup-go@40f1582b…); `test -z "$(gofmt -l .)"` + `timeout 120 go vet` step; behavioral mutation gate step (`timeout 240`, 5 min step timeout); `timeout-minutes: 3` on the generator step; new `server-web` job (full typecheck+build, per-step timeouts). Local go-gate switched from `gofmt -w` to fail-on-output (go-gate.sh:6). Proof by run: CI 41610407011 = success on 62e1c4b8, both jobs green. |
| MINOR-12 | RESOLVED | Configured algorithms outside {ES256, EdDSA} rejected before verification (auth.go:399-407). `R-eddsa-opt-in-accept` (options `['ES256','EdDSA']`) / `-reject` (default) gates the opt-in in both languages; `eddsa-not-opted` still gates JWK-alg mismatch independently. |
| MINOR-13 | RESOLVED | TS streaming body caps: `boundedText` reader loop with cancel-on-overflow (index.ts:97-101); 1 MiB token endpoint (133), 4 MiB API responses (161) — matching Go's 1 MiB/4 MiB. Test: `HTTP body limit rejects oversized response` (review.test.ts:11). |

Count: 16 RESOLVED, 1 PARTIAL (MINOR-1).

## Vector spot-checks (all against contract/vectors/vectors.json @ 12656b4)

Every rule named in the disposition exists; 254 vectors, 94 manifest rules, R1.7, no drift. Kill-mechanism traced for each mutant family in `contract/build/mutations.py` (21 cases, all reported KILLED, hosted gate green):

- `ts/go-facts-id` — `R-facts-id-reject`: token orgs = [`o_root` scope subtree], query `o_child`, facts `{id:o_other, path:[o_root,o_other]}`. Real code denies via `facts.id===org`; with the check dropped, path still contains the entry id `o_root` → allow → vector fails. KILLED in both languages.
- `ts-overflow-expiry` / `go-overflow-expiry` — `R-overflow-expiry`: page `expires_at=now+5`; harness evaluates `can()` at `can_now` (now+4 allow / now+10 deny — new `can_now` field is consumed by both harnesses: vectors.test.ts:10, auth_test.go:84-88). Mutant (expiry check disabled / OrgSet expiry = token exp) flips the reject case. KILLED.
- `ts-audience-normalized` — `R-audience-exact-reject` (trailing `/`) + `R-audience-exact-case` (`https://DASHBOARD.example`) cover both normalization mutants. KILLED.
- `ts-machine-*` — `R-machine-scope-missing/-scope/-sub/-orgs_overflow/-email_verified` reject vectors each remove exactly one enforcement. KILLED.
- `ts-eddsa-opt-in` — genuinely EdDSA-signed token + EdDSA JWK; accept only under explicit opt-in. KILLED.
- `ts-webhook-id` — reject vector's MAC is computed over the header id, so the signature verifies and ONLY the envelope-id binding rejects; dropping the binding accepts. KILLED (same anchor in Go).
- `ts-webhook-boundary` — accept at exactly ±300 s, reject at ±301 s (confirmed now/stamp values). Kills `>`→`>=`. KILLED.
- `ts-webhook-order` — accept vector's matching secret is listed FIRST; `||valid` drop loses it. KILLED.
- `ts-duplicate-kid` / `ts-integer-lexeme` / `ts-cursor-*` / `ts-facts-path` — confirmed against vector payloads (dup-kid JWKS; `exp:1800000300.0`/`1.8000003e9`/`.5` raw lexemes; repeated cursor `again` across 3 pages; 10-deep and duplicate and non-terminating facts paths). KILLED.

Harness integrity: the pre-existing tests were adapted, not weakened — integration tests now assert the origin-derived resource (`resource=…issuer.example/v1/apps`) instead of the old hardcoded prod URL, and stored manifest versions in fixtures were lowered (2→0 / client's own 1→2) precisely so the PUT paths stay exercised under the new convergence rule; convergence-on-higher has its own new tests.

## New defects introduced by 62e1c4b

- **MINOR-D1 — CONTRACT.md never received MINOR-1's lexical integer rule — VERIFIED.** The fix asked the contract to pin integer claims to `-?(0|[1-9][0-9]*)`; grep of CONTRACT.md @ 12656b4 finds no such rule (0 hits for the pattern, "lexical", or "exponent"). Both SDKs and the vectors enforce it (index.ts:30, auth.go:203-210, R-numeric-integer), and clients/README.md:7 states it, but the normative contract a third implementation would be written from still permits `1.0`/`1e3`. Fix: one sentence in the §4 claim-format section ("integer claims are encoded as decimal integer lexemes `-?(0|[1-9][0-9]*)`; fractional or exponent spellings are invalid even when mathematically integral").

Observations (un-numbered, non-blocking):
- `mutations.py:31` keeps a special-case for a `go-key-curve` case that is no longer in the list — dead branch, acknowledged in CLIENTS-RESULTS.md (dropping only the redundant Go curve guard produced no acceptance because go-jose rejects the fixture, so it was honestly not counted as a kill).
- Per-mutant `mutation-*.log` files written by mutations.py are not committed (only mutations.log/mutations.json); the hosted green mutation-gate step plus this review's static kill-tracing covers the gap.
- Go-side mutation coverage is 5/21 cases; the remaining mutants are TS-anchored. Acceptable because the 254 vectors are shared and both suites must pass every ID — a Go-side behavioral change still fails the vector suite.
- Non-issue resolved during review: `index.ts:160` renders as `Authorization:*** ${t.token}` through tooling; byte-level ord check confirms the file contains `` Authorization:`Bearer ${t.token}` `` — output-layer redaction, valid TypeScript.

## Verdict

All four majors and twelve of thirteen minors are closed with code + vectors + tests verified at head; the single residue is a one-line contract wording gap (MINOR-D1), non-blocking.

VERDICT: SHIP (0 blockers, 0 majors, 1 minors)
