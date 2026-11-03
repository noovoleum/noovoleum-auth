# R-clients — consumer packages review (feat/clients @ e501ad9)

Reviewer: Terminus. Static, read-only review. No bun/go/tsc was run on this host (compute guard). Pinned dependency source was read from the registry tarballs in scratch: `jose@6.2.15` dist and `go-jose/v4@v4.1.3`, plus Go 1.25 `fmt/scan.go`.
Snapshot: HEAD `e501ad9683b9198e3364b75321868fa648d0aab0` before and after the review. The tree was clean apart from this report.
Spec: contract/CONTRACT.md DRAFT R1.6.

## Summary
The token-verification core does not accept anything the contract says to reject, in either language, as far as I could find. That covers typ/alg/kid/JWK-alg, iss/aud, leeway, nv/nv_crit, duplicate JSON keys, the §4.3a claim table, `can()`, overflow resolution, webhook MAC checks and decide's fail-closed path. No blockers.

What needs revising:
- **App-side integration layer:** the machine-token audience used for `/v1/decisions`, and registration races between replicas.
- **Secret handling:** `fromEnv` keeps more than it needs and can leak it.
- **Vector suite:** several authorization-relevant mutants survive it.
- **TS/Go divergences:** a set of edge-case differences that no vector covers.

## Findings

### MAJOR-1 — `decide()` uses the registration-audience machine token for `/v1/decisions`, and fetches a new token on every call — VERIFIED
- TS `clients/ts/src/index.ts:100` hardcodes `resource:'https://auth.noovoleum.com/v1/apps'` in `credentials()`. `decide()` (`:116`) and `registerPermissions()` (`:111`) both reuse it.
- Go does the same: `clients/go/integration.go:42`, `:158-163`.
- So every `/v1/decisions` call carries a token whose `aud` is the registration API (§8.1.1). That leaves two outcomes:
  - The server enforces audience. Then every sensitive action is denied (fail-closed, but a production outage of §7.4).
  - The server does not enforce audience. Then `/v1/decisions` accepts tokens minted for another API. That is the cross-API audience confusion §4.3.1 and §8.1.2 exist to prevent.
- The resource is also hardcoded to prod, while `baseURL` comes from `NOOV_AUTH_ISSUER` (`:108`, Go `:127`). Any non-prod issuer will mint against a resource it does not serve.
- No token caching: every `decide()` adds a `/oauth2/token` round-trip. That runs into the per-client token-endpoint rate limits (§6.3), and a rate-limited token request turns straight into a deny.
- Root cause is a contract gap: §7.4 says only "client-authenticated". It names no credential form or audience.
- **Fix:**
  1. Contract: pin the decisions credential. Either (a) a machine token with `resource=https://auth.noovoleum.com/v1/decisions` (scope e.g. `decisions:check`), or (b) `client_secret_basic`/`private_key_jwt` directly on the endpoint.
  2. Contract: derive registration and decisions resources from one configured origin, for example `NOOV_AUTH_API_ORIGIN`, defaulting from the issuer origin.
  3. SDK: request one token per resource and cache it until `exp − 30 s`. Add tests asserting the decisions request's `resource`.

### MAJOR-2 — `registerPermissions` is not idempotent when replicas start at the same time: a 412 race fails the deploy step — VERIFIED
- TS `index.ts:110-114` and Go `integration.go:130-154` do one GET, then one conditional PUT. Only `409 stale_manifest` is swallowed.
- Same-version replicas booting together hit this:
  - First deploy: N pods each GET 404 and PUT `If-None-Match: *`. N−1 of them get 412.
  - Rollout: N pods GET ETag E1 and PUT `If-Match: E1`. N−1 get 412 after the first write.
- That 412 propagates as an error. §8.6 says "any other error fails the deploy step", so a correct, already-converged state reports failure on most multi-replica rollouts. That contradicts "idempotent, so it can run on every boot" (§8.6).
- No test covers concurrent writers.
- **Fix:** on 412, re-GET and retry the conditional PUT, bounded (e.g. 3 attempts with jitter). Treat a converged outcome (200, or 409 `stale_manifest`) as success. Add a two-writer stub test in both languages asserting both calls resolve OK.

### MAJOR-3 — `fromEnv` keeps more secret material than it needs and can expose it — VERIFIED
- **TS (`index.ts:91`, `:96`):** `new NoovAuth({...env}, config)` copies all of `process.env` into the instance. That includes every unrelated secret in the process: DB URLs, other API keys. It is stored on a TypeScript `private` field, which is not private at runtime. `console.log(auth)`, `util.inspect`, or an error reporter that serializes `this` will print every secret in the environment, `NOOV_AUTH_CLIENT_SECRET`/`KEY` included.
- **Go (`integration.go:22-29`):** `Client` holds `secret` and `key` in unexported fields. `fmt.Printf("%+v", client)` / `%#v` still prints unexported field values.
- §8.6 and the brief ("never logged") require the library not to widen secret exposure. The SDK never logs secrets itself; it only makes accidental logging a one-liner.
- **Fix:**
  - TS: copy only the five `NOOV_AUTH_*` values. Hold secret and key in `#private` class fields, which are hard-private and never inspected. Add `toJSON()`/`[util.inspect.custom]` that redact.
  - Go: implement `String()`/`GoString()`/`Format` on `*Client` returning a redacted form.
  - Add one test per language asserting that the formatted or inspected client does not contain the secret.

### MAJOR-4 — Golden vectors leave authorization-relevant mutants alive (§15 release gate) — VERIFIED (mental mutation against gen.ts)
For each area I tried 3–5 mutations and checked whether some vector fails. These survive:

| # | Mutation (either language) | Why no vector kills it | Impact |
|---|---|---|---|
| 1 | Drop `facts.id === org` (TS `index.ts:85`, Go `auth.go:507`) | Every subtree vector uses facts for `o_child` and queries `o_child` (`gen.ts:54,64`) | Facts for an eligible org A would authorize target B, even if B is suspended |
| 2 | `can()` ignores `set.expires_at` (TS `:80`) or Go uses `c.exp` instead of `v.expires` | No vector checks at a time between page `expires_at` and token `exp` | A resolved org list outlives its snapshot bound (§4.4 wire types) |
| 3 | Audience compared after URL normalization (trailing `/`, case) | No reject vector with `https://dashboard.example/` (`gen.ts:38`) | §4.3.1 "byte-for-byte, no normalization" is unenforced by the gate |
| 4 | Machine: drop required `scope`, `sub==azp`, or the forbidden `orgs_overflow`/`email_verified` | C5 loop covers only `orgs,sid,email,name,auth_time` (`gen.ts:66`); no scope-missing or grammar vectors | §4.3a machine column partly ungated |
| 5 | Allow EdDSA without opt-in | `eddsa-not-opted` is already rejected by JWK-alg mismatch (`gen.ts:34`), so the opt-in check is never tested in isolation | §4.1 opt-in ungated |
| 6 | Webhook: drop the `envelope.id == webhook-id` binding; `>300` → `>=300`; `valid = eq` instead of `eq \|\| valid` | No id-mismatch or ±300 boundary vector; the valid signature and secret are both last in their lists (`gen.ts:70`) | Replay or substitution checks ungated |
| 7 | JWKS with duplicate `kid` accepted (`!==1` → `<1`) | Every JWKS has one key | §4.1 step 3 ambiguity ungated |
| 8 | `integer()` → `typeof === 'number'` | Wrong-type vectors use `{}` only (`gen.ts:44-45`); no `1.5` | Fractional `exp`/`nbf` accepted |
| 9 | resolveOrgs: drop the cursor-loop check, or accept a missing `next_cursor` key | No such page vectors | Walk termination and completeness ungated |
| 10 | Drop `pathOK` on facts | No vector with facts `path` not ending in `id` | Malformed ancestry accepted |

Also: the `C4.3-optional-*` accept cases are all "field absent" (`gen.ts:45`). No vector accepts a valid present optional claim such as `nv_crit: []` or `sid`.

What the vectors do kill: alg none/HS256; Go JWK-alg drop (kills); kid selection; signature skip; iss prefix; string-only aud; extra aud; ±1 s leeway on exp and nbf; nv; nv_crit/act/cnf; duplicate and escaped JSON keys; unknown scope as org; merged entries (C4.4-independent); ancestor eligibility; ceiling; facts audience; facts expiry `>`→`>=`; ancestry; missing facts; raw overflow; page revision, duplicate, expiry; first-sig-only and first-secret-only webhook mutants.

**Fix:** add an accept/reject pair for rows 1–10 to `gen.ts`:
- Rows 1–2: facts for `o_other` queried on `o_child`; page `expires_at = now+5` with `can()` at `now+10` (needs a separate `can_now` field).
- Row 3: aud with trailing slash.
- Row 4: machine missing scope, bad scope grammar, `sub≠azp`, `orgs_overflow`, `email_verified`.
- Row 5: EdDSA header with an EdDSA JWK and default options.
- Row 6: envelope id mismatch, `now±300` accept, `now±301` reject, valid signature listed first.
- Rows 7–8: duplicate-kid JWKS; `exp: 1800000300.5`.
- Rows 9–10: missing `next_cursor`; repeated cursor; bad facts path.

Then add these to the §15 mutation set.

### MINOR-1 — Integer claims differ: TS accepts `1.0` / `1e3`, Go rejects — VERIFIED
TS `integer = Number.isSafeInteger` (`index.ts:14`) runs after `JSON.parse`, so `"exp":1800000300.0` and `"exp":1.8e9` pass. Go `number()` (`auth.go:153-160`) uses `json.Number.Int64()`, which rejects any fraction or exponent. The same split applies to `iat`, `nbf`, `auth_time`, `expires_at`, `subject_version`, `schema` and `manifest_version`. The issuer signs these tokens, so this is a parity break, not a forgery path. **Fix:** fix the lexical rule in the contract (integer = `-?(0|[1-9][0-9]*)`). In TS, record number lexemes in `strictJSON` and reject `.`/`e`. Add a vector.

### MINOR-2 — Go webhook timestamp parsed with `fmt.Sscan` (`%v`) reads leading zeros as octal — VERIFIED
`auth.go:706`. Go `fmt/scan.go:651-653,615-633`: under verb `v`, `scanBasePrefix` treats a leading `0` as octal. So `"0123"` becomes 83 (TS reads 123), and `"089"` is an error. The HMAC covers the raw string, so this is not forgeable, but the two languages disagree. **Fix:** `strconv.ParseInt(stamp, 10, 64)`, and reject leading zeros in both languages.

### MINOR-3 — Webhook secret and signature base64 decoding: lenient in TS, strict in Go — VERIFIED
TS `Buffer.from(...,'base64')` (`index.ts:160,162`) silently skips invalid characters and trailing whitespace. Go `base64.StdEncoding` (`auth.go:714,727`) rejects them and then `continue`s silently. A `whsec_…` env value with a trailing newline works in TS and rejects every webhook in Go, with no error to say why. **Fix:** decode strictly in both (TS: round-trip `toString('base64') === input`). Report "no usable secret" as an error when no secret decodes. Add a vector.

### MINOR-4 — Key selection differs on issuer-supplied JWKS edge cases — VERIFIED
- Duplicate `kid` with different `alg`: TS filters by `kid && alg` (`index.ts:58`), finds 1 match and accepts. Go `ks.Key(kid)` (`auth.go:335`) finds 2 and rejects.
- A P-384 key labelled `alg: ES256`: jose checks `crv` (`jwks/local.js:7`, `entry.crv`) and rejects. go-jose's `ecEncrypterVerifier.verifyPayload` (`asymmetric.go:558-590`) never checks the curve, so Go verifies.

**Fix:** select by `kid` alone and require exactly one key (the contract says "selected by kid"). Then require `alg` equality and, in Go, check the key type and curve against `alg`. Covered by MAJOR-4 row 7.

### MINOR-5 — TS `can()` mistakes a Claims object for an OrgSet when the token has an unknown claim named `claims` — VERIFIED
`index.ts:78`: `trusted.has(input) && 'claims' in input`. A verified token carrying `"claims":{…}`, an unknown non-critical claim, is treated as a set. `c` then becomes the nested object, which is untrusted, so `can()` denies everything. That is fail-closed, but it breaks §1.2 ("ignore unknown non-critical claims"). **Fix:** keep a separate `WeakSet` for OrgSets.

### MINOR-6 — Go JWKS refresh: failed fetches are not rate-limited, and the global mutex is held across the HTTP call — VERIFIED
`auth.go:274-296`. `at` only advances on success. During a JWKS outage, every verification issues a fetch (known kid after 5 min, or any unknown kid after 60 s), serialized behind one lock with a 10 s timeout. That amplifies outbound calls and starves legitimate traffic. **Fix:** a negative cache (also record the failed attempt time), fetch outside the lock with singleflight, and keep serving the last good set for known kids until a hard maximum age.

### MINOR-7 — `expires_at` is not clamped to the contract's 300 s ceiling — VERIFIED
§4.4 caps cached facts at ≤ 300 s. TS `factsOK`/`orgFactsClient` (`index.ts:76,145`) and Go `OrgFactsClient` (`auth.go:663-664`) accept any future `expires_at`. Page `expires_at` is bounded by token `exp`; facts are not. **Fix:** treat facts as expired at `min(expires_at, fetched_at + 300)`.

### MINOR-8 — Go Middleware and error surface vs §10 and §1.4 — VERIFIED
- `auth.go:752-766` returns a plain-text 401 with no `WWW-Authenticate` header and no problem+json body (§10).
- The `Bearer` scheme match is case-sensitive.
- All verification failures collapse into `rejected` (`auth.go:22`), so a consumer cannot log an unsupported `nv` as §1.4 requires.

**Fix:** typed errors (e.g. `ErrVersion`, `ErrExpired`), `WWW-Authenticate: Bearer error="invalid_token"`, a problem+json body, and a case-insensitive scheme match.

### MINOR-9 — Go `Claims` exposes only `Subject()` — VERIFIED
`auth.go:53-67`. Go callers cannot read `scope`, `client_id`, `orgs` or `sid`. A Go service verifying machine tokens therefore cannot enforce scope, while TS returns full claims. **Fix:** read-only accessors that return copies: `Scope()`, `ClientID()`, `Orgs()`, `Claim(name)`.

### MINOR-10 — Webhook replay inside the ±5 min window is left entirely to the caller — VERIFIED
§9 requires deduplicating ids for ≥ 72 h. Both `verifyWebhook` implementations accept the same message again within ±300 s, and the API has no hook to plug dedupe in. The README does say it. **Fix:** an optional `seen(id) → bool` (TS callback / Go interface) checked after the MAC.

### MINOR-11 — CI gaps — VERIFIED
`.github/workflows/contract.yml` has no path filters, has job/step timeouts and runs both full suites: good. But:
- No `go vet` and no `gofmt -l` check. The gate script runs `gofmt -w`, which rewrites files instead of checking them (`contract/build/go-gate.sh:6`).
- The server and web code in the same repo has no CI at all.
- Actions are pinned by tag, not SHA.
- The generator step has no step timeout.

**Fix:** add `test -z "$(gofmt -l .)"` and `timeout 120 go vet ./...`, SHA-pin the actions, and add a separate full-repo server job.

### MINOR-12 — Go `Options.Algorithms` accepts any algorithm — VERIFIED
TS restricts the type to `'ES256'|'EdDSA'` (`index.ts:6`). Go takes any `jose.SignatureAlgorithm` (`auth.go:79,317-326`), HS* included. It is masked today by the JWK-alg check and go-jose's verifier types. **Fix:** reject anything outside {ES256, EdDSA}.

### MINOR-13 — TS HTTP response bodies are unbounded — VERIFIED
`request()`/`credentials()` call `r.text()` with no cap (`index.ts:107,120`). Go caps at 4 MiB / 1 MiB (`auth.go:551`, `integration.go:115`). **Fix:** read the stream with a byte cap that matches Go.

## Sound (checked)
- **Verification order and alg pinning:**
  - Both check typ → alg allowlist → kid → JWK `alg` equality, then the signature with the library allowlist enforced as well (jose `algorithms`, go-jose `ParseSigned(token, algs)`).
  - TS local JWKS requires exactly one `kid+alg` match. The TS remote path re-checks the snapshot after jose selects a key, because jose would otherwise accept a JWK with no `alg`.
  - Embedded `jwk`/`jku` headers are never used for key choice. Unknown `crit` is rejected by both libraries.
- **iss / aud:** iss is compared byte-exact (`!==` / interface `!=`). aud is string or non-empty array, every entry `https`, own audience contained byte-exact, exactly one non-userinfo entry. The two languages differ only on malformed entries, and both still reject those through the count rule.
- **Leeway:** reject at `now ≥ exp+30` and at `nbf > now+30`, identically in both. The ±1 s boundary is vectored in both directions. `can()` uses `exp` with no leeway (stricter).
- **nv / critical claims:** `nv` must be `"1"`. Non-empty `nv_crit`, or the presence of `act`/`cnf`, rejects. `nv_crit:null` rejects.
- **Strict JSON:**
  - TS scanner decodes keys before comparing (escaped duplicates caught), keeps a set per object (nested caught), and falls back to `JSON.parse` for syntax.
  - Go uses token-walking with `UseNumber` and requires EOF after the value.
  - Both apply it to header, payload, and every API and webhook body.
- **§4.3a claim table:** required, optional and forbidden rows are enforced in both languages, including present-but-null optional claims, identifier grammar for sub/client_id/azp, `client_id==azp`, the machine `sub==azp`, machine scope grammar, and the full machine forbidden set.
- **Org entries:** required fields, `parent_id` string-or-null, path rules (1–9 ids, unique, last = id, second-to-last = parent), role and permission grammar, strictly sorted permissions, entries strictly sorted by `(id, scope)`.
- **`can()`:**
  - Only verified input counts: a WeakSet plus deep freeze in TS, private fields and a `verified` flag in Go. Forged or plain objects never grant.
  - Unknown scope is skipped. Entries are never merged.
  - The subtree case requires valid facts with matching id, audience equal to the token's application audience, `expires_at > now`, `eligible`, status `active`, P in the ceiling, and the entry id on the facts path.
  - Raw claims with `orgs_overflow` are denied. Org id and permission grammar are checked before evaluation.
- **resolveOrgs:**
  - Single revision across pages.
  - Expiry is `min(token exp, every page expires_at)`, checked before and after each page.
  - Cross-page sort and duplicate check, ≤ 200 items per page, `next_cursor` must be present and null-or-non-empty, repeated cursors rejected, any HTTP error fails closed.
- **Permission grammar:** identical regex in both languages, byte length ≤ 128, no `*`, dotted resources allowed. Contract app id 2–32 characters, matching §2.
- **Webhook:** HMAC-SHA256 over `id.ts.body`. Constant-time compare (`timingSafeEqual` on equal lengths, `hmac.Equal`). Every signature is checked against every secret with OR-accumulation, so ordering does not short-circuit. ±300 s window. Envelope validated and its `id` bound to the header.
- **decide():** argument grammar is checked; non-2xx, malformed JSON, or a non-boolean `allow` / empty `revision` is an error. Both have tests for a malformed `allow`, and TS also for a 503.
- **Registration:** `If-None-Match:*` on 404, `If-Match` on an existing ETag, a missing ETag is an error, only `409 stale_manifest` is swallowed, and `manifest_conflict` propagates (tested).
- **Secrets:** error messages carry variable names only. Neither the SDK's log lines nor HTTPError include secrets or response bodies.
- **Test private key:**
  - `contract/vectors/TEST-ONLY-private.jwk.json` is referenced only by `gen.ts` and the two transport tests.
  - It is excluded from the npm package (`files: ["dist"]`) and sits outside the Go module root, so it is not in the module zip.
  - The Dockerfile copies `dist` only, and no server file references it.
  - It is deterministically derived from a public seed string, which is fine for a fixture.
- **CI:** both full suites run on every push and PR with job and step timeouts. `check.py` enforces accept+reject per rule and that both suites report every vector ID. The ID is logged only after the assertions pass; `pipefail` is set. A determinism regeneration diff runs.
- **Author logs:** `clients-logs/go.log` has 194 `--- PASS` subtest lines (192 vectors + 2 registration) and 0 SKIP/FAIL. `ts.log` has 201 pass, 0 fail. These are the author's logs; I did not re-execute them.

## Contract notes (not counted)
- §7.4 does not specify the decisions credential or audience (root of MAJOR-1).
- §8.1 gives only the prod registration audience; non-prod is undefined.
- §8.3 ("boot-time conflict is logged, never fatal") vs §8.6 ("any other error fails the deploy step"): the SDK follows §8.6, which is reasonable, but the contract should pick one wording.

VERDICT: REVISE (0 blockers, 4 majors, 13 minors)


## Author disposition — R1.7 revision

All rows refer to fix commit `62e1c4b8928e8904f7bef3a987cb0c60153f2240`. Author closure, not an independent re-review verdict. Real evidence: CLIENTS-RESULTS.md and clients-logs/.

| Finding | Fix commit | Implementation / vector evidence |
|---|---|---|
| MAJOR-1 | `62e1c4b` | Origin-derived resource/scopes; per-resource singleflight cache bounded by exp−30; resource/cache tests in both languages. |
| MAJOR-2 | `62e1c4b` | Five jittered 412 retries, reread convergence on equal/higher version; replica-race and retry-budget tests. |
| MAJOR-3 | `62e1c4b` | Selected env only, hard-private TS state; redacted inspect/JSON and Go Format; secret-redaction tests. |
| MAJOR-4 | `62e1c4b` | 254 shared fixtures; 21 behavioral mutants killed. R-facts-id, R-overflow-expiry, R-audience-exact, R-machine-*, R-eddsa-opt-in, R-webhook-*, R-duplicate-kid, R-numeric-integer, R-cursor-*, R-facts-path-*. |
| MINOR-1 | `62e1c4b` | R-numeric-integer decimal/exponent/fractional reject; TS preserves number lexical distinction, Go Int64 matches. |
| MINOR-2 | `62e1c4b` | Canonical decimal timestamp; strconv.ParseInt base 10; R-webhook-decimal. |
| MINOR-3 | `62e1c4b` | Canonical padded base64 in both; no usable secret error; R-webhook-secret-* and signature-base64. |
| MINOR-4 | `62e1c4b` | Unique kid before alg matching; explicit Go key type/curve checks; R-duplicate-kid/different-alg and R-key-curve. |
| MINOR-5 | `62e1c4b` | Separate OrgSet WeakSet; R-unknown-claims accept. |
| MINOR-6 | `62e1c4b` | Per-URL cache/singleflight, failed-attempt cooldown, no registry lock during fetch, hard one-hour stale ceiling; TestJWKSNegativeCache. |
| MINOR-7 | `62e1c4b` | Fetched org facts clamped at fetched_at+300; facts-cache tests in TS/Go. |
| MINOR-8 | `62e1c4b` | ErrVersion/ErrExpired; case-insensitive Bearer; WWW-Authenticate + problem+json; middleware/version tests. |
| MINOR-9 | `62e1c4b` | Scope/ClientID/Orgs/Claim accessors return deep copies; TestReadOnlyClaims. |
| MINOR-10 | `62e1c4b` | Optional authenticated post-envelope seen(id) callback; replay-hook tests both languages; documented atomic durable ≥72h contract. |
| MINOR-11 | `62e1c4b` | SHA-pinned actions, go vet, fail-on-output gofmt, generator timeout, full root server/web job; hosted CI 41610407011 green. |
| MINOR-12 | `62e1c4b` | Go rejects configured algorithms outside ES256/EdDSA before verification; shared EdDSA opt-in fixtures. |
| MINOR-13 | `62e1c4b` | TS streaming body caps: 1MiB token endpoint/4MiB API; oversized response test. |
