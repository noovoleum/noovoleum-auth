# AuthZ interface: AuthZEN representation of the existing authorization surfaces

**Status:** draft r2 — review pending (r1 REVISE at 8a8c07e; this revision answers it). **Measured on:** main @ 91fc11d — every citation re-measured at this commit. **Owner decision (2026-12-11):** follow existing open standards — AuthZEN, RFC 9396 (RAR), continuous-access-evaluation posture — instead of a private authorization interface or an engine swap.

## Decision

**AuthZEN is adopted as a standard representation of the authorization surfaces that already exist.** No new decision machinery, no third policy engine, no token-format change in v1 (RAR is deferred — §5). Concretely: the engine exposes the standard AuthZEN evaluation endpoint(s) and metadata document, sharing the exact authentication, binding, and evaluation path of the normative `POST /v1/decisions` (CONTRACT §7.4). The revision feed (`GET /v1/engine/changes`) stays the propagation channel.

Explicitly rejected (measured, r1): a Zanzibar engine (OpenFGA/SpiceDB/Keto), an all-in-one IdP swap, OPA/Cerbos sidecars, and a parallel `/v1/authz/*` decision path next to `/v1/decisions`.

**Standards posture (owner, 2026-12-11): these standards are references, not conformance targets.** We adopt their shapes and vocabulary so integrators meet a familiar contract, and we deviate wherever our own contract or security model requires it — every deliberate deviation in this doc (the `execute_all`-only profile, the `context.token` subject binding, coarse denials without `reason_admin`) is called out inline. Passing a spec-conformance suite is not a goal; matching the AuthZEN/RFC 9396 *shapes* is.

## Measured today (what already exists)

- **`POST /v1/decisions`** (server/main.ts:443–466; CONTRACT §7.4, :356–374): the calling app's machine token (aud exactly `{origin}/v1/decisions`, scope `decisions`) authenticates the PEP; the body carries the **user's current access token** plus `{org, permission}`; the server binds `token.azp === clientId`, requires a live `sid` session and `activeUser`, then evaluates with current data. Deny is `200 {allow:false, revision}` with a coarse reason code (`token`/`sid`/`client`/`session`/`user`); an outage means deny (fail closed).
- **`evaluate(userId, audience, org, permission, tx?)`** (server/guards.ts:621–629): direct org entry holding the permission, or a subtree entry on the org's path (org eligible) with the permission within `pathCeiling`. Fail closed.
- **`orgAccess(userId, audiences)`** (server/acl.ts:981–1041): the **single ordinary projection** — memberships → eligible chains → role grants + dynamic roles + per-user template attachments → catalog ∩ ceilings ∩ path, with the APPROVALS gated-permission exclusion (acl.ts:16 floor, enforced in the projection). Every authorization surface shares it, so they cannot disagree (APPROVALS.md §0, :21–35).
- **`POST /v1/engine/authorization` + `GET /v1/engine/changes`** (server/engine.ts:457–475 consumer, 491–513 projection, 465–490 `/changes` handler): machine-token-authenticated per-app authorization projection and its **revision long-poll feed** (`wait` 0–8 s, LISTEN/NOTIFY wakeup via `authorizationWakeup`), backed by the `acl_change` trigger feed (table at server/engine-store.ts:91–93; insert + `pg_notify` at 110–113). This is the existing CAE propagation channel.
- **Machine tokens** (CONTRACT §5, :264–268): `sub = client_id = azp`; **`orgs` and `sid` forbidden** — "Machine tokens never imply membership." `M2M_TOKEN_TTL` integer 60–600 s, default 300 (server/auth.ts:189–190).
- **User access tokens** (CONTRACT §4.3a, :189): `orgs` required; `ACCESS_TOKEN_TTL` default 300 s (server/auth.ts:34); "Authorization changes reach tokens at the next refresh (≤ 300 s). **Introspection is not an authorization check.**" (CONTRACT §4.4).
- **Freshness mechanics**: user delete removes `session` rows **inside** the delete transaction (engine.ts:1049); suspend ends sessions via `endSessions(tokens)` **after** commit (engine.ts:1155–1161 — reactivate returns none, engine.ts:1159; provider I/O cannot join the ACL transaction, engine.ts:313–318); per-request re-check is `activeUser` only (main.ts:340–345); ancestry is re-checked **per authorization query** inside `orgAccess` → `chains` (acl.ts:990–1005).

## The gap the standards fill

`/v1/decisions` works but is a private wire shape. An RP integrating "ask the IdP" today reads CONTRACT §7.4 and hand-codes our body. AuthZEN (OpenID Foundation, Authorization API 1.0) defines that exact interaction as a standard: subject/resource/action/context in, decision out, batch envelope, metadata discovery, error table. **The design: expose the AuthZEN-shaped endpoint that runs the same path as `/v1/decisions`, and publish the metadata document.** Existing consumers keep `/v1/decisions` unchanged; new integrations use the standard.

## AuthZEN representation (v1)

- **Paths**: the standard defaults — `POST /access/v1/evaluation` and `POST /access/v1/evaluations`. Discovery via `GET /.well-known/authzen-configuration` publishing `policy_decision_point`, `access_evaluation_endpoint`, and `access_evaluations_endpoint` (AuthZEN §9). Custom paths only via this metadata; defaults chosen so a compliant PEP needs none.
- **Authentication**: identical to `/v1/decisions` — machine token, aud exactly `{origin}/v1/decisions`, scope `decisions`, verified by the same `verifyMachineToken` (guards.ts:578–589: `orgs`/`sid` forbidden, `sub = azp`). App identity is the authenticated client (`azp` → `acl_app` binding, engine.ts:457–475), **never** a request field.
- **Subject binding**: the AuthZEN request carries the user's current access token in `context.token` (the `/v1/decisions` body shape, moved into the standard `context` object). The server binds `token.azp === clientId`, live `sid`, `activeUser` — exactly as `/v1/decisions` does. A machine token cannot assert an arbitrary `subject.id`: the subject is always the user whose token was issued to that client.
- **Resource/action**: `resource.type = "org"`, `resource.id = org`; `action.name = permission` (matches the `PERMISSION` grammar, `app:resource:action`). `action.name` outside the **caller's own catalog** (`acl_permission` entries for the caller's app) evaluates to `decision: false` — an RP cannot probe another app's permission space, and `context.app` does not exist (the app is the authenticated client).
- **Semantics**: identical to `evaluate()` over `orgAccess` — direct org entry with the permission, or a subtree entry on an eligible path with the permission inside `pathCeiling`. Fail closed. Gated permissions are excluded by construction because the projection is `orgAccess` (APPROVALS §0).
- **Response**: `200 {"decision": boolean, "context": {"revision": "…"}}` — same coarse-deny discipline as `/v1/decisions`: no `reason_admin`, no ancestry/state detail (an app must not learn org existence/state it has no grant for). Deny is 200 with `decision: false`; protocol refusals (bad token/body/out-of-scope client) are the API errors below, not decisions.
- **Batch**: `POST /access/v1/evaluations` with `{"evaluations": [ … ]}` → `{"evaluations": [ … ]}` in the same order, per AuthZEN §7. Per-item failure (bad token/permission) is `decision: false` + `context` error code, not a batch failure. `options.evaluations_semantic`: the spec (§7.1.2.1) defines three values; this profile deliberately supports only the default `execute_all` — any other value is `400`. Cap: 50 queries, over = `400`.
- **Errors**: 400 invalid body/envelope; 401 missing/invalid machine token; 403 machine token valid but the client is not an `acl_app` (no grant relationship); 500 DB failure — the PEP must deny. `X-Request-ID` echoed when sent. `cache-control: no-store` on all responses.
- **Non-goals (v1)**: AuthZEN Search APIs (§8); `evaluations_semantic` beyond `execute_all`; subject types beyond user tokens issued to the calling client; an event-push channel (the `/changes` long-poll exists).

**No step-up interaction**: the handler runs in a `readSnapshot` with the same no-refresh discipline as `/v1/decisions` (no-refresh comes from bearer verification + `readSnapshot`, main.ts:457) and never touches `stepUp()` — acceptance test asserts no `verification`/`session` row changes across PDP calls (step-up counters live in `verification`, ticked only inside `stepUp()`, engine.ts:137–144).

**No new audit rows in v1**: PDP evaluations carry no audit events (matching `/v1/decisions`, CONTRACT §7.4); no rate limiting exists today on `/v1/decisions` or `/v1/engine/*` and v1 adds none — enumeration is bounded by the azp binding (an RP only ever sees answers about users who authenticated to it); consider a per-client limit later with a real consumer.

## RAR — deferred out of v1 (honest scoping, not a design)

RFC 9396 `authorization_details` on **machine tokens** would reverse a normative claim: CONTRACT §5 says machine tokens never carry `orgs` and "never imply membership" (verifier enforces it, guards.ts:578–589) — per-org permission payloads require amending CONTRACT §4.3a/§5, the verifier, and every consumer's assumptions. And a machine token has no user to answer the PDP's subject about: the PDP answers about a **user**, via the user token; the two projections cannot be "the same intersection".

Deferred with its obligations recorded for the adopting ticket: RFC 9396 §7 (`authorization_details` returned in the token response), §10 (`authorization_details_types_supported` in server metadata), §5 (`invalid_authorization_details` — the authorization error; §6 invokes the same code for client-sent token-request parameters; the RFC defines no truncation field, and §5's unknown-field rejection is exactly why the type definition must own one — a partial RAR must never authorize more than the full set; failing the mint is the fail-closed default), and the §2.1 collision-resistant type URI (RECOMMENDED, not mandated). Until adopted: token payloads stay as CONTRACT §4.3a/§5 define them; freshness = TTL + the `/changes` feed + `/v1/decisions`.

## CAE posture (corrected)

- **Propagation channel exists**: `GET /v1/engine/changes` — per-app `acl_change` revision long-poll (LISTEN/NOTIFY wakeup, `wait` 0–8 s, 200-event pages — the 201st row triggers a reset flag). RPs subscribe, and on revision change re-pull the authorization projection or re-call evaluation. This is the CAE "propagate now" mechanism, already shipped.
- **Freshness, measured**: user delete removes session rows in-transaction (engine.ts:1049); suspend ends sessions post-commit via `endSessions` (engine.ts:1155–1161; provider I/O stays outside the transaction, engine.ts:313–318, `502 end_failed` on provider failure); authorization queries re-check ancestry per call (acl.ts:990–1005); the per-request check is `activeUser` (main.ts:340–345). Token payloads refresh at ≤ 300 s (CONTRACT §4.4).
- **Contract to RPs**: token payload is a cache; authoritative checks are engine-side re-validation or this AuthZEN endpoint; policy/grant changes propagate immediately to engine answers, within one TTL to token payloads, and in real time to feed subscribers.

## Gated permissions

APPROVALS.md §0 binds every surface: an active gated permission never appears in any ordinary projection. The AuthZEN endpoint evaluates through `orgAccess` and therefore inherits the exclusion by construction — the design adds no second projection.

## Operations

- Failure modes: 401 (missing/invalid machine token), 400 (invalid body, envelope, or `evaluations_semantic`), 403 (valid token, client has no `acl_app` binding), 500 (DB failure — PEP must deny), deny always 200 `decision:false`.
- Rate limiting: none exists today on `/v1/decisions` or `/v1/engine/*`; v1 adds none (enumeration bounded by the azp binding; consider a per-client limit later).
- Audit/metrics: none new in v1 (matching `/v1/decisions`); revisit with a real consumer.
- Test matrix for the build ticket: single + batch envelope conformance vectors, metadata document shape, scope-confinement negatives (another client's user token, foreign org, foreign-app permission, deleted/suspended subject, ineligible ancestry), no-step-up-debit, `X-Request-ID` echo, `no-store`, and the **route inventory**: classification entries in `contract/routes.json` + the CI allow-list for the three new routes (`POST /access/v1/evaluation`, `POST /access/v1/evaluations`, `GET /.well-known/authzen-configuration`) — CONSOLE §5 pins the inventory and CI fails on diff.

## Interaction with pending designs

The elevated-request design (queued after this lands) uses the capability vocabulary and the AuthZEN/`/changes` surface defined here, plus APPROVALS.md and the CONSOLE §2 page 6 pending-approvals promise — not a parallel ACL.

## Glossary

- **PEP**: relying party / resource server enforcing a decision. **PDP**: this engine's AuthZEN endpoint.
- **Ordinary projection**: `orgAccess()` — the one permission computation every surface shares; gated permissions never appear in it.
- **Eligible org**: path with every ancestor `active`, rooted, and acyclic (depth cap 8 edges, ≤ 9 nodes) — acl.ts:965–971.
- **Org status**: `active` / `suspended` plus soft-delete (`deleted_at`); permission vocabulary is `app:resource:action`; machine scopes are a separate vocabulary (`apps:register`, `decisions`).

## References

- AuthZEN Authorization API 1.0 (OpenID Foundation; the published 1.0 spec, January 2026, is the relied-on version).
- RFC 9396 — OAuth 2.0 Rich Authorization Requests.
- CONTRACT §4.3 (user tokens), §4.4 (changes + decisions MUST), §5 (machine tokens), §7.4 (`/v1/decisions`), §10 (problem+json); APPROVALS §0 (gated-permission projection rule); CONSOLE §1–§2.
