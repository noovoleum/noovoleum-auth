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

## Current authorization engine extensions

For ordinary protected operations use TS `NoovAuth.authorize(token, audience, org, permission)` or Go `Client.Authorize(ctx, cache, token, audience, org, permission)`. These fetch **current server authority**, then enforce locally for at most 30 seconds from request start and never beyond JWT expiry. They do not rebuild authority from JWT grants. Share one SDK/cache within a service instance; each replica owns its own cache. Start TS `watchAuthorizationChanges(onError)` (returns a shutdown function), or Go `WatchAuthorizationChanges(ctx, cache, onError)` in an application-owned goroutine. Signed app-scoped invalidations use authenticated bounded long-poll (8 seconds) woken by transactional PostgreSQL NOTIFY. Each server shares one ephemeral listener across at most 128 waits (4 per client); excess requests degrade to immediate polling. Explicit five-second polling fallback: TS watcher `{poll:true}` second argument, Go watcher final `true` argument. Sync methods remain immediate by default. Watcher cancellation aborts held requests and listeners close when idle. Changes/reset clear local authority and never renew leases. Restart starts empty. Outages after the hard lease expires return errors, never JWT fallback. Applications must treat errors as deny and scope every database query to the authorized org.

Continue using `decide`/`Decide` for sensitive writes and execution boundaries: cached authorization does not promise immediate partition revocation. `can`/`Can` remains the explicit offline JWT-snapshot API, not a current-revocation API.

Both SDKs expose `CreateApp`/`createApp`, `UpdateApp`/`updateApp`, rotation/revoke-old, template/attachment methods and the `Administer`/`administer` session adapter. Administrative calls require the actual operator session, not app credentials. Registry pull (`POST …/pull`, empty body) only stages the fetched document; apply it with `POST …/pull/apply`, passing the reviewed `candidate_hash`, `base_etag` and explicit removal/restore confirmations through the adapter. Source documents cannot confirm their own removals. Serve `protectedResourceMetadata`/`ProtectedResourceMetadata` on the application's RFC 9728 protected-resource metadata route, compute that canonical route with `protectedResourceMetadataUrl`/`ProtectedResourceMetadataURL`, and use `unauthorized`/`WriteUnauthorized` for RFC 9728 invalid-token responses; serve the separate Noovoleum manifest convention at `/.well-known/permissions.json`.

See [engine interfaces and operator requirements](../contract/ENGINE-IMPLEMENTATION.md). Notifications are a Noovoleum extension, **not CAEP/SSF conformance**. Station/pricing approval workflows and values remain application-owned and deferred; no template bypasses their restriction.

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
