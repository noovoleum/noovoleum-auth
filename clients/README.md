# Consumer packages (wire major 1)

TS package: `@noovoleum/auth` (GitHub Packages). Go module: `github.com/noovoleum/noovoleum-auth/clients/go` (`GOPRIVATE=github.com/noovoleum/*`). Neither is published by this change.

R1.7 integration derives API resources from the configured issuer origin, requests `decisions` scope for decisions and `apps:register` for registration, and caches each machine token until the earlier token `exp`/metadata expiry minus 30 seconds. Concurrent requests share acquisition. Registration retries HTTP 412 at most five times with jitter and treats stored equal-or-higher manifest versions as converged success.

Integer wire fields use decimal integer lexemes (`-?(0|[1-9][0-9]*)`); fractional/exponent spellings are rejected for integer fields even when mathematically integral. Unknown noncritical numeric data remains ignorable. Webhook timestamps use canonical nonnegative decimal without leading zeroes; secrets/signatures require canonical padded base64. Webhook verifiers accept an optional synchronous `seen(id)` callback after MAC/envelope validation; it must atomically check-and-record durably for ≥72 hours (return true for an existing id). Go claim accessors return copies. The SDK formatting/serialization surface redacts credentials.

## Boot registration

Set `NOOV_AUTH_ISSUER`, `NOOV_AUTH_APP`, `NOOV_AUTH_CLIENT_ID`, and either `NOOV_AUTH_CLIENT_SECRET` or `NOOV_AUTH_CLIENT_KEY`. Keys are private JWK JSON (include `alg` and `kid`) or PKCS8 PEM (ES256). Missing configuration fails startup. The integration object obtains a machine token, reads the stored ETag, then conditionally writes the manifest. HTTP 409 `stale_manifest` is logged and ignored; converged manifests are already success. Treat other registration errors as deploy failures, not reasons to kill an already-running service.

```ts
import { NoovAuth, can, resolveOrgs } from '@noovoleum/auth';
const auth = NoovAuth.fromEnv();
await auth.registerPermissions({manifest_version: 1, display_name: 'Dashboard', permissions: {box: {actions: ['read']}}});
const claims = await auth.verifyAccessToken(userAccessToken, 'https://dashboard.noovoleum.com');
const orgs = await resolveOrgs(claims, {baseURL: 'https://auth.noovoleum.com', token: userAccessToken});
if (!can(orgs, requestedOrgID, 'dashboard:box:read', targetOrgFacts)) throw new Error('forbidden');
const decision = await auth.decide(userAccessToken, requestedOrgID, 'dashboard:box:deploy');
```

```go
import noovauth "github.com/noovoleum/noovoleum-auth/clients/go"
auth, err := noovauth.FromEnv()
if err != nil { return err }
err = auth.RegisterPermissions(ctx, manifest)
claims, err := auth.VerifyAccessToken(userAccessToken, "https://dashboard.noovoleum.com")
orgs, err := noovauth.ResolveOrgs(ctx, claims, noovauth.Transport{BaseURL: "https://auth.noovoleum.com", Token: userAccessToken}, nil)
allowed := noovauth.Can(orgs, requestedOrgID, "dashboard:box:read", facts)
```

Do not ignore errors (abbreviated Go fragment above demonstrates signatures only). Scope every data query by the requested org ID after authorization. No browser token storage. Roles and slugs are display data, never authority.

## Verification and authorization

- `verifyAccessToken` / `VerifyAccessToken` and machine counterparts accept pinned issuer, application audience, and local JWKS or canonical JWKS URL. ES256 only by default; EdDSA requires explicit opt-in.
- Remote JWKS refresh on unknown kid is rate-limited to once per 60 seconds. Never derive issuer/JWKS from an untrusted token.
- Returned verified state is immutable (TS) / private (Go). `can` / `Can` rejects unverified or expired input, unknown scopes and unresolved overflow. It never merges org and subtree entries. Child authorization requires fresh audience-matched target facts, eligible ancestry, and ceiling membership.
- `orgFactsClient` / `OrgFactsClient` reads target facts. `resolveOrgs` / `ResolveOrgs` walks a single snapshot; mismatched revisions, duplicate entries/cursors and expired pages fail closed. A failed walk is discarded; caller may retry a fresh walk (no unbounded automatic retry).
- `decide` / `Decide` returns a current decision or an error. Errors must be treated as deny. Use for sensitive actions, not introspection.
- Go `Middleware` stores verified claims in the request context; `FromContext` retrieves them. Middleware authenticates only: handlers still call `Can` for requested org + permission.
- `verifyWebhook` / `VerifyWebhook` accepts raw bytes, Standard Webhooks lowercase headers and a rotating list of `whsec_` secrets. Verification uses constant-time MAC comparison and ±300 seconds. Persist dedupe IDs for at least 72 hours; ignore unknown event types, re-read authoritative state, and invalidate descendant caches on ancestor changes. Verification alone is not event handling or deduplication.

## Reproducible gate

All local-agent builds run on fxbuilder. CI runs both complete package suites over `contract/vectors/vectors.json`, then checks every manifest rule has accepting and rejecting fixtures and both suites report every vector ID. Go uses `-count=1`: fixture files outside its module do not invalidate Go's test cache. `contract/vectors/gen.ts` uses a fixed test-only scalar and RFC6979 deterministic ECDSA; committed private material is exclusively a fixture, never deployment configuration.
