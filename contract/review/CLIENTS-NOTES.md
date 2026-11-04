# Consumer contract ambiguities — DRAFT R1.4

Implementation paused under CLIENTS-BRIEF.md §How: contract ambiguities must be recorded rather than guessed. No server files changed.

## CLIENTS-Q1 — Required token claims are not enumerated

**Clauses:** CONTRACT.md §1.2 (lines 30–32), §4.3 (lines 140–171), §5 (lines 217–225).

§1.2 invalidates tokens with missing/null/wrong-type **required** fields, but §4.3 gives an example rather than an exhaustive required/optional claim table. In particular, it does not say whether `iat`, `jti`, `auth_time`, `sid`, `azp`, `client_id`, `email`, `email_verified`, and `name` are mandatory in a user access token. §5 likewise does not enumerate whether `iat` and `jti` are mandatory. OIDC conditional claims do not supply a required access-token claim list.

This blocks JSON Schemas and the requested missing/null/wrong-type golden vectors: independent implementations can reject different tokens while both following the prose.

**Proposed resolution for ratification:** add an explicit required/optional/type table for each token profile, including relationships such as `azp == client_id` if required. State whether optional claims present with null/wrong types invalidate the token. Do not infer normative requiredness from the example.

## CLIENTS-Q2 — Org-facts audience binding has no wire or provenance rule

**Clauses:** CONTRACT.md §4.4 (lines 189–198).

The facts response is exactly `{ id, path, status, eligible, ceiling, revision, expires_at }`, but `can()` must require unexpired facts **for this audience**. No audience field is in that shape, and no rule specifies how caller-supplied facts are tied to the verified token's audience. A plain serialized facts object cannot demonstrate that binding. Reusing a cached object across audiences must not grant access.

**Proposed resolution for ratification:** keep the response unchanged but require the SDK's `orgFactsClient` to attach local verified audience provenance, keyed by issuer + application audience + org id; `can()` rejects unbound or mismatched facts. Alternatively add explicit `audience` to the response and specify comparison against the verified application's resource. Choose one before fixtures freeze.

## CLIENTS-Q3 — Snapshot field types and page expiry semantics

**Clauses:** CONTRACT.md §4.4 (lines 189–194), §4.5 (lines 205–210), §7.4 (line 298).

`revision`, `expires_at`, and non-null `next_cursor` have no declared JSON types. The org-list page carries `expires_at`, but the text specifies only caching no longer than token `exp`, without stating whether a walk/cache must also expire at each page's `expires_at`.

**Proposed resolution for ratification:** `revision` is a nonempty opaque string, `expires_at` is an integer Unix timestamp in seconds, and `next_cursor` is null or a nonempty opaque string. Reject expired pages and discard walks at `min(token.exp, all page expires_at)`; use the same lower bound for the resolved set's cache expiry. Decision `revision` has the same type.

These are wire/authorization decisions, not issues that running the current prototype can settle. No schemas or SDK behavior have been silently chosen for them.
