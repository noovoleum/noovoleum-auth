# noovoleum-auth approvals and audit (contract v1.1 addition, DRAFT R7.2)

Status: design, not implemented. Builds on CONTRACT.md R1.8 and CONSOLE.md R1.4. Nothing changes for
existing permissions, tokens, `/v1/decisions` answers or SDK checks **until a platform admin activates
a gated action** (§2.1), and activation is a deliberate, reviewed migration of that one action.
The MCP gateway design (MCP.md, kept outside this repository) keeps its gateway, encryption, claim and execution rules for
agent tool calls; §9 fixes how MCP approvals share this store. Reviewed through rounds R0–R7
(R0 BLOCK 6/8/1, R1 BLOCK 5/4/1, R2 BLOCK 16 partial 0/1/1, R3 BLOCK 10 partial 0/1/1, R4 BLOCK
4 partial 0/1/0, R5 BLOCK 4 partial 1/0/1, R6 BLOCK 3 partial 1/0/0, R7 **SHIP** with D1 Minor
fixed in R7.1; review reports archived out of tree, dispositions in the changelogs below). Code
citations below are checked against `main` (`cffea0ab`).

Owner decisions (2026-11-19, binding):
- **O1.** One approvals inbox for application business changes **and** agent tool calls. An agent is
  another kind of requester.
- **O2.** Opt-in and cheap. Nothing costs anything until a deployment, an app and an org turn it on.
- **O3.** Audit sinks are pluggable. Auth keeps its own audit trail and some security monitoring visible
  in the console. It feeds an external SIEM and does not replace one.

## 0. The model in one paragraph
A gated action is an app permission that needs approval. **An active gated permission never appears in
any ordinary projection**: access-token `orgs` ([server/auth.ts:48–49](../server/auth.ts#L48-L49)),
`/v1/me/orgs` ([server/main.ts:405–422](../server/main.ts#L405-L422)), `/v1/me/apps`
([server/main.ts:233–251](../server/main.ts#L233-L251)), `/v1/orgs/{id}` facts (`pathCeiling`
included, [server/main.ts:426–439](../server/main.ts#L426-L439),
[server/acl.ts:517–521](../server/acl.ts#L517-L521)), `/v1/decisions` allows
([server/main.ts:443–466](../server/main.ts#L443-L466),
[server/guards.ts:620–629](../server/guards.ts#L620-L629)), or `/v1/engine/authorization` and the
authorization feed ([server/engine.ts:487–509](../server/engine.ts#L487-L509)). All of these share one
ordinary projection function (`orgAccess`, [server/acl.ts:527–583](../server/acl.ts#L527-L583)), so
they cannot disagree. The legacy `approvalOwnedWrite` regex
([server/acl.ts:16](../server/acl.ts#L16), enforced in [server/acl.ts:577](../server/acl.ts#L577) and
templates at [server/engine.ts:1057](../server/engine.ts#L1057)) stays as a permanent floor (as
today). An app may *declare* more gated actions in its manifest, but a declaration does nothing to the
ordinary projection until a platform admin **activates** it (§2.1). Only the approvals endpoints
evaluate gated permissions, in an **approval-eligibility** projection kept separately. The app freezes
the change and submits a request. Humans decide in auth's inbox. At the moment of the effect, the app
makes one **live, single-use consume** call that rechecks everything and returns the approved digest. No
offline receipt and no new token type exist. MCP profiles keep their own tool-grant projection (§9).

## 1. Cost (O2)
| State | Cost |
|---|---|
| `APPROVALS` unset (default) | `/v1/approvals*` and `/approvals` return 404. No tables are read or written, no worker runs, no badge request is made. Token issuance and `/v1/decisions` are byte-for-byte today's code paths. **Unsetting the flag never reopens an activated action**: activation moves the permission out of the ordinary catalog (§2.1), so it stays absent from every ordinary projection whatever the flag says, and in every older auth binary too. |
| Enabled, app has no gated actions or org not opted in | Submit returns 403 `approvals_not_enabled` after reading only the manifest row and org setting. Nothing else changes. |
| Enabled and in use | Per request: 1 insert at submit, 1 insert per vote, 1 update at consume, 1 at outcome, each with its audit row. One deadline worker (§5.3) that sleeps when nothing is due. Outstanding work is capped (§5.3). |
| Never affected | Token issuance, `/v1/decisions`, SDK caches and the authorization feed do no approval work and read no approval table: an activated permission is simply no longer in the catalog they already load. |
Auth stores an app-derived preview (≤ 4 KiB) and the digest. **The app keeps the full change.** Agent
calls pay MCP's encryption cost only when the MCP gateway is enabled. A1 (audit outbox) has its own
always-on cost, budgeted separately in §8.5.

## 2. Declaring gated actions (manifest, additive)
```json
{ "permissions": { "station": { "actions": ["read","update","delete"],
    "approval": { "update": { "risk": "change", "approver": "platform" },
                  "delete": { "risk": "destructive", "approver": "platform" } } } } }
```
- `risk`: `change` needs 1 human approval, `destructive` needs 2 distinct humans. Policy can raise a
  quorum, never lower it.
- `approver`: `org`, `platform` or `both` (§6).
- **A declaration is inert, and old auth pods refuse it.** Old pods reject a manifest that contains the
  `approval` field (`normalizeManifest` / `normalizePermissions` only allow known keys,
  [server/acl.ts:272–288](../server/acl.ts#L272-L288)), so an app must not send it until every
  replica supports it. A declared action keeps its current behaviour until it is activated.
- **Every decision-relevant change bumps the generation.** That means any change to risk, approver
  scope (for example `both → org`), quorum, retire/restore or activation of a gated action, tightening
  as well as loosening. The generation is bumped for that `(app, permission)` app-wide, under
  `acl_revision`. Outstanding requests carry the generation pair they were created under (§5.1), so
  they are dead at once; the worker later marks them `invalidated` in batches. A stricter rule
  therefore never inherits an approval granted under a weaker one.
- **Loosening needs a human.** An app's machine credential can add gating or raise risk. Lowering risk,
  reducing the required quorum or the required buckets (for example `both → org`), ungating or retiring
  a gated action is applied only when a platform admin confirms it with a step-up proof bound to that
  exact change (§7). Until then the manifest write is stored as pending and the old rule stays in force.

### 2.1 Activation (per app action, a migration)
A platform admin with `auth:approvals:manage` activates `(app, permission)` with a step-up proof bound
to that activation (§7):
1. **Preview.** Auth lists every org and member who holds the permission today. It also lists members
   who would be left with **no** ordinary permission for that app, because they would then fail the
   §11.2 app-access guard and could not sign in to the app to submit a request.
2. **Refusal.** Auth refuses to activate while any such member exists, unless the app grants an
   ordinary, non-effect permission (for example `station:read`) that keeps them signed in. Eligibility
   mode is never used to pass §11.2.
3. **Evidence, not just a statement.** The app's CI runs the auth-provided **consume conformance kit**
   (TS/Go) against the exact app revision that is deployed. The kit checks that the action's API, job
   and import entry points refuse to apply without a successful consume, including while a direct
   grant is still present in a token or cache. The admin records that run, the deployed revision SHA
   and the operator's attestation that no other effect path exists. Auth cannot see inside the app; this
   is the strongest evidence it can require (§10).
4. **Cutover.** Under `acl_revision`, auth re-evaluates steps 1–3, moves the permission from
   `acl_permission` ([server/acl.ts:108](../server/acl.ts#L108), the ordinary catalog) into
   `acl_gated_permission`, and bumps the revision so the
   authorization feed invalidates SDK caches. Role grants of the permission stay stored but inert.
   Existing access tokens keep it until they expire, at most `ACCESS_TOKEN_TTL` (300 s,
   [server/auth.ts:34](../server/auth.ts#L34)); the evidenced
   app revision already refuses the direct path during that window.
   **Database invariant, independent of any binary:** a migration-owned trigger on `acl_permission`
   refuses an insert of any `(resource, action)` present in `acl_gated_permission`. Every writer of the
   ordinary catalog is blocked the same way, whether it is an old or new binary, manifest registration,
   a registry pull or the CLI. Only the deactivation path deletes the gated row first, in the same
   transaction. Restores are covered by §8.1, which fences the whole database history and re-applies
   gates from the restore-independent gate ledger (below).
   **Gate ledger, outside the database, two-phase.** Each activation or deactivation writes two records
   to a write-once ledger in R2 (object lock), keyed by a change id:
   - `prepare {change id, app, permission, op, policy generation, actor, proof id}`, appended
     **before** the eligibility lock is taken (no remote I/O under the lock, §5.2). If the append fails,
     the change is refused.
   - `commit {change id, outbox seq}`, appended by the sequencer **only after the sequencer's SQL
     transaction commits** (never before `COMMIT`, so a rolled-back sequencer transaction never
     publishes a `seq` that was not committed). Each activation and deactivation outbox row carries
     `change_id` in `data` (in the §8.2 `approval`-class allowlist), so the sequencer reads the
     change id directly from the sequenced row without a side channel. That proves both the policy
     change and its `seq` assignment committed. If the sequencer crashes between its SQL commit and
     the R2 append, the `prepare` remains without a `commit`, leaving the action gated and alerting
     the operator until retried idempotently by `change id` or reconciled.
   Reading the ledger fails closed. Every activation gets a fresh **activation id**, and every
   deactivation names the exact activation id it supersedes; under `acl_revision` the deactivation
   checks that this activation is still the current one, otherwise it is refused. On replay:
   - an activation counts as **active** from its `prepare` record;
   - a deactivation clears **only the activation it names**, and only once its own `commit` record
     exists. It never clears a later activation, whatever order the records arrived in;
   - a `prepare` without a `commit` therefore leaves the action gated and raises an operator alert.
   This ledger, not the restored database, is the authority on which actions
   are gated (§8.1 step 1b).
   **App revisions:** every app revision that serves the action must be covered by a recorded
   conformance run. Rolling an app back to an uncovered revision requires turning that action's entry
   points off in the app first (the kit checks that a kill switch exists), or deactivating it in auth.
5. **Deactivation** is a separate, stepped-up policy change, not a deploy rollback. It bumps the
   generation and moves the permission back into the catalog. Rolling auth back to an older binary never
   deactivates anything.
Orgs that never opt in (§2.2) lose the direct write once the action is active. The preview shows which
orgs those are, and the activation record says the loss was deliberate.

### 2.2 Org opt-in
Per `(app, org)`, set by a platform admin with a step-up proof bound to that change:
`approvals.enabled`. It has its own counter, `optin_generation(app, org)`, which every request of that
app and org records. Turning opt-in off bumps it once, which kills every outstanding request of that
app in that org across all of its actions. Turning it back on never revives them. Vote and consume
recheck both the live opt-in and that counter.

### 2.3 Machine credential
Enabling approvals for an app (console page **12, Approval policies**, a new Platform page that also
holds activation (§2.1) and org opt-in (§2.2); owner decision 2026-11-19) links that app's client, and only that client, to
the resource `{origin}/v1/approvals` with the `client_credentials` scope `approvals`. It requires a
platform admin with a step-up proof (purpose `enable_app`, bound to the app, its client and the current
client-binding revision), spent in the same transaction. There is no CLI path. Default deny: no other
client gets it, and user-flow grants never include it (added to `MACHINE_AUDIENCES`,
[server/guards.ts:47](../server/guards.ts#L47), alongside `configuredResources` / `scopes` in
[server/auth.ts:25](../server/auth.ts#L25), [server/auth.ts:305](../server/auth.ts#L305)).
Every approvals machine route checks, live, that the token's client is still enabled, still linked to
that resource and scope, and still the client bound to the app. The machine routes are **server-only**
(CONSOLE §5 class): the ingress does not route them publicly, exactly like `/v1/sessions/:sid/end`
([server/main.ts:683](../server/main.ts#L683)), and the route-inventory diff checks that
classification ([contract/build/routes.ts:108–111](../contract/build/routes.ts#L108-L111)). The TS and Go SDKs request this audience and scope
for approvals calls only.

## 3. Requesters (O1)
| Kind | Phase | Submit credentials | Identity recorded |
|---|---|---|---|
| `user` | A2 | The app's machine token (aud `{origin}/v1/approvals`, scope `approvals`) **and** the user's current access token issued to that same client, with a live `sid` (same checks as `/v1/decisions`, [server/main.ts:443–466](../server/main.ts#L443-L466)). | `user_id` from the verified user token. |
| `agent` | A3 | Through the MCP gateway only (MCP.md §3.1). | Derived principal and delegated human from the verified consent/actor chain. |
| `service` | Later | Not in this revision. It needs a separate job identity with explicit default-deny `(client, org, permission)` grants. | — |
A missing or invalid user token is refused. It never falls back to a service request.

## 4. App contract
### 4.1 Frozen intent and digest
The app stores the exact change before submitting: its `intent` record. The digest is
`SHA-256(UTF-8(JCS(envelope)))` over this versioned, domain-separated envelope (RFC 8785, duplicate
keys and non-I-JSON values rejected):
```json
{ "v": "noov-approval-1", "app": "...", "client_id": "...", "request_key": "...", "user": "<sub>",
  "org": "<org id>", "permission": "app:resource:action", "target": {"type": "...", "id": "..."},
  "expected_version": "<record version/etag the change applies to>",
  "operation": "<handler name>@<schema revision>", "input": { "...fully resolved, defaults applied..." } }
```
Go/TS SDK helpers build the envelope from shared vectors. The app derives the `preview` from the same
frozen intent in its trusted backend, never from requester text. It shows the target, the before and
after values and the effect, with secrets replaced by labelled placeholders. If redaction would hide
something an approver needs, the app must not submit.

### 4.2 API (machine token + live binding, `cache-control: no-store`)
| Call | Rule |
|---|---|
| `POST /v1/approvals` `{org, permission, user_token, request_key, digest, title, preview, expires_in?}` | The body is capped at 16 KiB before parsing (as the engine reader does); `request_key` is 1–128 printable ASCII characters; `title` is 1–120 characters of plain text, derived by the app from the same frozen intent as the preview (§4.1), shown as the inbox row title and labelled as app-provided. It is part of the preview for retention (purged with it) and is not covered by the digest. Auth verifies the user token exactly as `/v1/decisions` does (`azp` = this client, exact app audience, live `sid` owned by `sub`) and stores the immutable binding `(sub, sid, client_id, audience)`. It never stores the token. Then it checks: the action is active and approvals are enabled for (app, org); the user holds the permission **now** in the target org in approval-eligibility mode (path, ceiling, catalog, org status, CONTRACT §3.5 org-access revocation). Idempotency key `(client_id, sub, org, request_key)` with the digest as fingerprint. A replay returns the stored request only if the full stored binding, `sid` included, matches; a different session gets 409 `different_session`, and a different digest gets 409. `expires_in` 5–1440 min, default 60. |
| `GET /v1/approvals/{id}` | Submitting client only, authenticated before any lookup. Status, votes count, `expires_at`. |
| `GET /v1/approvals?consumed_since=<ts>` | The app's current client, for its app: consumed approvals of every client ever bound to that app since `ts` (id, digest, `consumed_at`, outcome), as a stable paginated cut, up to the request retention (90 days). Used for app-side restore (§4.3). |
| `POST /v1/approvals/{id}/cancel` | Submitting client, while pending, with a current user token matching the full stored binding. |
| `POST /v1/approvals/{id}/consume` `{digest, request_key, user_token}` | **The effect gate.** The machine token's client must equal the row's client. `user_token` must match the full stored tuple `(sub, sid, client_id, audience)`; a refresh of the original session is fine, a different session is not. §5.2. 200 `{approval_id, digest, org, permission, consumed_at}` exactly once; afterwards 409 `already_consumed`. If the requester's session has ended, consume fails and a new request is needed: approvals do not outlive the requester's login. |
| `POST /v1/approvals/{id}/outcome` `{result: applied\|not_applied\|unknown, code?}` | Submitting client, after consume. This is the app's own evidence, never an end-user action. Transitions are monotonic: `unknown` may become `applied` or `not_applied` (audited); a known result never changes, and a repeat of it is idempotent. `{restore_uncertain: true}` is a separate, audited annotation that never changes a known result; the app's current client may set it on any row of its app (§4.3). |
Every human-facing operation the app proxies (status, cancel, retry) must reauthorize its own end user
against the request's requester and org before calling auth, because these routes authenticate the
app's client and not the person.

### 4.3 Applying (app obligations)
Order inside one local database transaction:
1. **Reserve and check.** Insert `(issuer, approval_id)` into a unique applied-approvals table, check the
   target still matches `expected_version`, check that the frozen `operation@revision` is the handler
   revision now deployed, recompute the digest from the stored intent, and stage the change. Nothing
   may leave the app at this step (no external calls). If the handler revision changed, roll back
   without consuming and record the incompatibility locally. The request is left to expire or to be
   cancelled with the requester's token; it never runs under different code than the one it froze.
2. **Consume.** Call consume with the current user token. Check that the response's `approval_id` and
   `digest` match the local record. On any failure, roll back.
3. **Commit**, then report `applied`.
If the consume response is lost, the app must not apply. It rolls back, sees `consumed` with `GET`, and
reports `not_applied`, because nothing was committed locally. If the local commit result is lost, the
app first resolves its own transaction on the same database history: wait for the old transaction to
finish (for example `pg_xact_status` on its recorded transaction id), then read the applied-approvals
row from the primary. A present row means `applied`, a resolved and absent row means `not_applied`, and
anything unresolved means `unknown`. Absence alone, a lagging replica or restored app data never prove
`not_applied`.

External effects (calls to another system) follow the same reserve and consume steps, then send with
`approval_id` as the destination's dedup key, or persist one attempt and never resend automatically
after an uncertain send. Report `unknown` honestly. **An uncertain outcome is never retried with a fresh
approval automatically.**

**App-side restore.** The app keeps its applied-approvals rows for at least its backup retention, so a
restore brings back the dedup history up to the restore point. Auth's `consumed` rows are the
authoritative list of what the app may have applied. After an app restore:
1. The app keeps every gated action's entry points off and quiesces its writers first.
2. It lists every approval auth shows as consumed for its app (any client ever bound to it) with
   `consumed_at >= restore_point − 15 minutes`, whatever their current status or outcome. The margin
   covers consumes in flight when the snapshot was taken (consume precedes commit by at most the app's
   transaction timeout, which the conformance kit checks is under 10 minutes) plus 5 minutes for clock
   and snapshot uncertainty (the kit also checks the app's clock is within 1 minute of auth's). The
   listing is a stable, paginated cut taken once, after quiescing. Auth returns 409 `cut_incomplete` if
   the window starts before its retained history; the app then treats the cut as incomplete.
3. For each one missing from the restored table it records a **restore uncertainty** (`POST .../outcome`
   with `restore_uncertain: true`). The app's **current** client may do this for any row of its app,
   including rows submitted by a client it replaced. This annotation is the only write it may make on
   another client's row; it is audited and never overwrites a known outcome.
4. The action stays off until every listed approval is reconciled.
If the restore point is unknown, or known only to within more than 4 minutes (the margin left after the
clock allowance), the cut is incomplete, or auth itself was restored over the same window
(so its consumed list may be incomplete), the action stays off until an operator reconciles it by hand.

## 5. Store, locking, expiry
### 5.1 Tables (migration-owned; runtime gets INSERT/SELECT only on votes and audit, plus the minimum UPDATE on requests)
```
approval_request(id, kind, app, client_id, audience, org_id, org_path, permission, risk, approver_scope,
  required_votes, org_generation, app_generation, optin_generation, epoch, requester_id, requester_sid,
  on_behalf_of, request_key, digest, status, revision, created_at, expires_at, decided_at, consumed_at,
  outcome, restore_uncertain, outcome_at, mcp_call_id)
  unique(client_id, requester_id, org_id, request_key)
approval_preview(approval_id, title, preview, reason_texts, purge_after)   -- erasable; purged by the worker, never copied
approval_vote(approval_id, voter_id, bucket, decision, digest, revision, stepup_id, at)
  unique(approval_id, voter_id)   -- append-only trigger (as audit_event) + AUDITED privileged (§8.4)
approval_generation(app, permission, org_id, generation)   -- policy; org_id '*' = the app-wide row
approval_optin(app, org_id, enabled, optin_generation)    -- per (app, org), shared by all its actions
acl_gated_permission(app, resource, action, activated_at, evidence)   -- activated actions; a trigger keeps them out of acl_permission
```
Status: `pending → approved | denied | expired | cancelled | invalidated`;
`approved → consumed | expired | invalidated`; `consumed → applied | not_applied | outcome_unknown`.
`outcome_unknown` is set when no report arrives within 24 h of consume. `org_path` is stored at write
time for audit scoping. Vote reasons live in `approval_preview`, so they are erasable. Trigger
membership (`AUDITED`, `noov_invalidation_lock`, and `requireRestrictedRole`) for every new table in
§5.1, §7, and §8 is specified in §8.4.

### 5.2 One lock order, live rechecks
Every write that can change eligibility already takes `acl_revision` via statement-level
`noov_invalidation_lock` triggers ([server/engine-store.ts:91–92](../server/engine-store.ts#L91-L92),
[server/engine-store.ts:213–215](../server/engine-store.ts#L213-L215),
[server/engine-store.ts:234–238](../server/engine-store.ts#L234-L238)), alongside the deferred
`noov_owner_invariant` ([server/engine-store.ts:149–193](../server/engine-store.ts#L149-L193)) and
`noov_tenant_owner` ([server/engine-store.ts:217–233](../server/engine-store.ts#L217-L233)) triggers
and the engine/CLI transaction wrappers ([server/engine.ts:88–92](../server/engine.ts#L88-L92),
[server/cli.ts:170–176](../server/cli.ts#L170-L176)). Platform role assignments (`member`) are
already on that lock; each new eligibility writer joins that list: activation, opt-in, generation
bumps, and the CONTRACT §3.5 org-access revocation record (which the approval-eligibility
evaluator reads). The approval paths take the **same lock, in this order: `acl_revision` → request
row → votes**, then read `clock_timestamp()` after acquiring them for every deadline check. Signature
verification and other expensive work happen **before** taking the lock; only mutable state is
rechecked under it, and no network call is made while holding it. Under that lock:
- **Vote:** the voter is eligible now (§6), the step-up proof is valid (§7), the opt-in is still on, the
  request's generations and epoch are current, and the digest and revision match. One deny ends the
  request.
- **Quorum vote:** additionally re-evaluates every counted voter's current eligibility and the
  requester's current permission. **If any counted voter has lost eligibility, the request becomes
  `invalidated`.** Votes are never deleted or ignored, and a fresh request collects fresh votes.
- **Consume:** the request is `approved` and not expired. Its `(org_generation, app_generation,
  optin_generation)` equals the current values and its `epoch` is the current one. The opt-in is still on. The stored
  `(sub, sid, client_id, audience)` binding is live and the presented token matches it. The requester
  still holds the permission in approval-eligibility mode. Every counted voter is still eligible
  (otherwise `invalidated`). The client is still bound, enabled and linked (§2.3). The current policy's
  quorum and buckets are met by the recorded votes, and the digest and `request_key` match. Then it
  sets `consumed` atomically.
A generation bump (§2) is a single-row update, so it never fans out under the lock. Stale rows are dead
immediately because vote and consume compare generations; the worker marks them `invalidated` later in
bounded batches. Re-enabling never revives them. Revocation before consume wins. A committed consume does
not undo an effect already in flight; this is the residual boundary.

**Admission control and lock budget.** A2 requires **PostgreSQL 17 or later**: auth refuses to enable
approvals at boot on an older server (QA runs 18.3; CI on `main` now runs PostgreSQL 18 only, and the
PG 16 proof matrix leg has been removed).
- Concurrency: approval transactions are capped at 4 per pod and 16 cluster-wide, using an
  advisory-lock semaphore.
- **Wait bound:** `lock_timeout = 200ms`, so an approval waits at most 200 ms for `acl_revision`.
- **Total bound:** `transaction_timeout = 500ms` covers wait and hold together. The hold is therefore at
  most 500 ms, and in practice the work under the lock is a handful of indexed reads. Because this
  500 ms transaction bound covering wait, lock acquisition, and up to 5 eligibility evaluations is the
  tightest number in the design, measuring it under load on real PostgreSQL 18 is the first A1
  measurement (carried forward into the A2 A-C11 gate).
- **Statement bound:** `statement_timeout = 250ms`.
- On any timeout or error the transaction is rolled back **explicitly**, the connection is discarded
  from the approvals pool rather than reused, and the request gets 503.
- Quorum is capped at 4 votes, so a quorum recheck is at most 5 eligibility evaluations.
- Connections: approvals use their own pool of 2. The main pool stays reserved for login and the
  authorization feed.
- **A-C11 pass bounds:** `acl_revision` held by approval transactions p99 < 50 ms and max < 500 ms;
  session writers' wait on `acl_revision` p99 < 100 ms under approval load; revocation-to-feed delay
  p95 < 2 s; sign-in and token p95 within 10 % of the disabled baseline.

### 5.3 Deadline worker
One worker, run when `APPROVALS` is set. It holds a Postgres advisory lock, so any replica can run it but
only one does at a time.
- **Wake-ups.** It sleeps until the earliest due time, found from partial indexes on each state's due
  column (`expires_at` where pending or approved, `consumed_at` where consumed, `purge_after` on
  previews). A `pg_notify` on insert or generation bump, or a 5-minute recovery scan, also wakes it.
  With nothing due, a wake-up costs one indexed lookup and makes no row transitions.
- **Each pass** runs inside `asActor({ actor: "system:approvals-deadline", op: "approvals.deadline.<transition>" })`
  (§8.4) and takes at most 100 rows by `(due_at, id)` from those indexes. It moves them with
  compare-and-set under the §5.2 lock order:
  - pending or approved → `expired`;
  - stale generation or epoch → `invalidated`;
  - consumed with no report after 24 h → `outcome_unknown`;
  - previews past `purge_after` → purged.
  It emits one terminal event per row. Reads never mutate.
- **Admission limits.**
  - Outstanding (pending + unconsumed approved) requests: at most 100 per (client, org) and 10 000 per
    deployment, beyond which submit returns 429.
  - Size: 4 KiB per preview, 512 bytes per reason.

## 6. Who may see and decide
| Action | Who |
|---|---|
| Enable approvals for (app, org) | Platform: `auth:approvals:manage` (platform_owner / platform_security), step-up. |
| Submit | The user, through the app (§3), holding the gated permission in approval-eligibility mode. |
| Vote, bucket `org` | An active human with a live, non-impersonated session who is a **direct member** of the target org with builtin role `owner` or `admin` (checked on `member`, as `tenantAdmin` does at [server/acl.ts:493–497](../server/acl.ts#L493-L497), not inferred from ACL output). They must also hold the gated permission there in approval-eligibility mode. Templates and delegated roles do not count. |
| Vote, bucket `platform` | Directly assigned platform-org role **`platform_approver`** (permission `auth:approvals:decide`), plus the platform org's live ceiling allowing it, a human non-impersonated session, and step-up. **Owners do not inherit it.** In code: `PLATFORM_ROLES` ([server/acl.ts:36–44](../server/acl.ts#L36-L44), which also holds `platform_developer`) gains a separate `PLATFORM_VOTING` set excluded from the `platform_owner` union. The **catalog seed** ([server/acl.ts:166](../server/acl.ts#L166)) is the union of *all* code-defined permissions (`PLATFORM_ROLES` ∪ `PLATFORM_VOTING`), not the owner list, so the permission exists and can be ceilinged. Assignment needs `auth:platform.staff:manage` + a step-up proof bound to that assignment (§7) and no self-assignment, with no exception for the host CLI (`cli member` at [server/cli.ts:160–179](../server/cli.ts#L160-L179) refuses `platform_approver`); CONSOLE §0 and CONTRACT §3.6 are amended: "owner has every management permission; named voting roles are assigned, not inherited". |
| `both` | At least two distinct people, one counted in each bucket; `destructive` needs 2 in each. One person never fills two slots. |
| Never votes | The requester, the delegated human, or the agent's owner on their own agent's request. |
| See queue and detail | Eligible voters for that request (current path); the requester (own requests, read-only); direct owners/admins of the target org (metadata + preview); `auth:approvals:read`, held by `platform_auditor` and above (metadata only, **no preview**). Every list, count, badge and detail query applies the same row predicate; anything else returns 404. |
| History and audit | By **write-time** `org_path` (CONSOLE page 9), so a re-parent never grants access to earlier history. **Org owners and admins get the full audit log for their own subtree** (owner decision 2026-11-19): events and filters (export stays for instance staff), under the CONSOLE page 9 org-admin rule (write-time `org_path` within their current subtree, never user-level events; the organization view names a current member who joined before the event from `user`, everyone else is "Someone outside this organization" without an address, an invitation shows only its stored address on its own row of that organization, IP always masked, and erasure wins). On `main`, `GET /v1/orgs/:orgId/audit` ([server/main.ts:168–184](../server/main.ts#L168-L184)) and `POST /v1/orgs/:orgId/audit/export` ([server/main.ts:602–645](../server/main.ts#L602-L645)) already expose single-org audit filtered by `a.detail->>'orgId'` ([server/audit-log.ts:149](../server/audit-log.ts#L149)); A1 widens this to write-time `org_path` subtree scoping. Sinks, detections, storage and recovery status stay platform-only. Previews and reasons are purged at `purge_after` (30 days) and are never copied into audit or the outbox. |
If no eligible voter exists in a bucket, the request stays pending until it expires, and the detail page
says so. There is no fallback to self-approval or emergency approval.

## 7. Step-up (votes and sensitive configuration)
**Ceremony.** A custom WebAuthn ceremony is used. It is not Better Auth's passkey sign-in, which
generates its own challenge, creates a session and does not bind the assertion to an approval
decision or configuration change.
- `@better-auth/passkey@1.7.29` (matching the `better-auth@1.7.29` pin on `main`) is already mounted
  ([server/auth.ts:184–187](../server/auth.ts#L184-L187), [server/auth.ts:322](../server/auth.ts#L322))
  for passwordless passkey sign-in (`userVerification: "required"`) and self-service credential
  management (`signInLock` at [server/signin-lock.ts:88–105](../server/signin-lock.ts#L88-L105),
  Account security at
  [web/src/console/pages/account-security.tsx:130–141](../web/src/console/pages/account-security.tsx#L130-L141)),
  and `passkey` rows already participate in `noov_count_platform_owners` / `noov_owner_invariant`
  ([server/engine-store.ts:139](../server/engine-store.ts#L139),
  [server/engine-store.ts:188–189](../server/engine-store.ts#L188-L189)) and `AUDITED`
  ([server/acl.ts:189](../server/acl.ts#L189)). Its sign-in routes are enabled on `main` (used as a
  `LOCAL_SIGN_IN` method for OIDC forced re-auth at [server/guards.ts:120](../server/guards.ts#L120),
  not in `disabledPaths` [server/auth.ts:244–260](../server/auth.ts#L244-L260)). For approvals
  step-up, `@better-auth/passkey` is used **only** as the credential store; native passkey sign-in
  assertions are never accepted as step-up proofs (reconciliation with `main`'s enabled passkey
  sign-in and self-service registration is an A2 prerequisite before A2 builds §7).
- Assertions are verified directly with `@simplewebauthn/server` (13.x, within the plugin's tested
  range):
  - `generateAuthenticationOptions` receives a random server challenge;
  - `verifyAuthenticationResponse` checks the exact expected challenge, RP ID and origin, the user's
    own registered credential, and `requireUserVerification: true`.
- Every proof is an immutable challenge row
  `(purpose, subject, payload_digest, revision, decision, user_id, sid, expires_at)`:

  | `purpose` | `subject` | `payload_digest` covers | `revision` |
  |---|---|---|---|
  | `vote` | approval id | the request digest | the request revision |
  | `activate`, `deactivate` | `(app, permission)` | the JCS change | the current policy generation |
  | `relax_policy` | `(app, permission)` | the pending manifest change | the current policy generation |
  | `opt_in`, `opt_out` | `(app, org)` | the JCS change | the current `optin_generation` |
  | `enable_app` | `(app, client_id)` | the JCS link change | the current client-binding revision |
  | `assign_role`, `revoke_role` | `(assignee, role)` | the JCS change | the current member row version |
  | `enrol` | the account being given an enrolment code | the code's digest | the account's passkey count |
  | `recovery_enrol` | the replacement owner's account | the code's digest | the recovery appointment id |

  `decision` is `approve` or `deny` for votes, so a deny proof cannot be replayed as an approve. The
  row expires after 2 minutes.
- **Every privileged write spends its own proof in the same transaction as the write**, after the live
  recheck. It checks that `purpose`, `subject`, `payload_digest` and `revision` match exactly what is
  being written, then spends the challenge and updates the credential counter. A proof for one change
  can never authorize another. Requests must pass the Origin and `Sec-Fetch-Site` checks on the
  canonical host and are rate-limited per user.

**Enrolment.** The first passkey on an account is enrolled with a **single-use enrolment code**. A
platform admin issues it with their own step-up proof (purpose `enrol`, bound to that account), or for
the very first owner the host CLI issues it (`cli passkey-code <email>`, system actor,
audited). It is delivered out of band to the account's verified email, expires after 15 minutes, and
works only for a session of that account. Further passkeys are confirmed with an existing passkey. An
Authentik sign-in or a fresh session never enrols a passkey by itself, because it cannot prove fresh MFA
for that account. Credential insertion enforces the same rule server-side, not just the UI.

**Recovery when no admin can step up.** This uses the CONSOLE §1 split-custody recovery. The recovery
identity appoints one replacement owner, and that **same** audited recovery action also issues exactly
one `recovery_enrol` code for that owner's account (purpose bound to the appointment id). It cannot
reset factors for anyone else or issue a second code. The bootstrap CLI code (`cli passkey-code`) is a
**one-way, one-time** path, governed by a state machine in OpenBao, outside the database:
- `bootstrap_state = open` is written **once, at install**, by the operator. Any other value, a
  missing value or an unreadable OpenBao means the CLI refuses and split custody is the only path.
- **Issuance:** compare-and-set `open → issued(code digest)` in OpenBao **before** the code is sent.
- **Redemption:** the credential is inserted **inactive**; then compare-and-set
  `issued(that code digest) → completed` in OpenBao; only then is the credential activated. If the
  compare-and-set fails or its result is uncertain, the credential stays inactive and is removed. A code
  from before the fence cannot be redeemed.
A database restore therefore cannot reopen the CLI. A2 stays disabled until this recovery handoff has
been rehearsed once, including a restore taken from before the first owner's first key and a crash
between the OpenBao write and credential activation.

**Not accepted:** staff IdP (Authentik/Zitadel, [server/auth.ts:37–38](../server/auth.ts#L37-L38))
login freshness, `auth_time`, the console's TOTP or emailed-code step-up
([server/engine.ts:106–178](../server/engine.ts#L106-L178)) alone, native Better Auth passkey
sign-in assertions, remembered devices and refreshed sessions. The routes stay disabled until
real-browser negatives pass:
- UV false;
- cross-decision, cross-purpose, cross-challenge and cross-session replay;
- a proof for one config change presented for another;
- stale challenge and a replay race;
- an impersonated session;
- enrolment without a code, with an expired code, or by a different account;
- a native `/passkey/verify-authentication` assertion presented as a step-up proof.

## 8. Events, outbox and audit (A1, independent of approvals)
### 8.1 Commit-ordered delivery sequence
`event_outbox(event_id uuid, seq bigint unique null, at, class, type, schema, subject, subject_version,
org_path, data)`, plus `outbox_counter(one, next_seq)`. Producers insert with `seq` null in the same
transaction as the change. The **sequencer** runs on the writable primary. In one transaction it:
1. takes a transaction-level advisory lock;
2. reads committed rows `where seq is null` with a fresh snapshot taken after the lock (at most 1000,
   ordered by `at, event_id`; this order is deterministic, not commit order);
3. assigns consecutive `seq` values from `outbox_counter` (never `nextval`, so a gap always means loss);
4. commits.
Consumers read `seq > cursor` and advance the cursor with compare-and-set on **both** the previous value
and their lease token, so a stale lease holder is refused. They ack only a contiguous prefix. Consumers
may rely on `seq` order only; `at` is not monotonic in `seq` (for example when a longer producer
transaction commits after a shorter one). Rollbacks publish nothing; a sequencer crash leaves rows
unsequenced until the next run. Delivery IDs (`event_id`) stay stable across retries.

**Append-only enforcement on `event_outbox` (single runtime role, `SECURITY DEFINER` writes).**
`main`'s `noov_audit_immutable` trigger ([server/acl.ts:218–223](../server/acl.ts#L218-L223)) raises
for every role on `UPDATE`, `DELETE`, or `TRUNCATE` and stays unchanged on `audit_event` and
`acl_audit`. A blind copy of that trigger on `event_outbox` would block both the sequencer and archive
purges, so `event_outbox` uses a dedicated row-level trigger (`noov_outbox_immutable`) instead of an
insert-only sequence side table: keeping `seq` on `event_outbox` is the smaller correct option because
it avoids an extra table, extra index maintenance, and a join on every consumer batch and hourly
archive scan while preserving a single `seq`-indexed read path.

A1 adds **no second or third database login role, credential, or role membership**: the service runs
as one database role (`APP_DB_ROLE`, `grantRuntime` at
[server/acl.ts:231–242](../server/acl.ts#L231-L242)). `APP_DB_ROLE` is never a member of the
migration/owner role and nothing uses `SET ROLE`. Every privileged outbox write that is not a plain
producer `INSERT` goes through a `SECURITY DEFINER` function owned by the migration role — the pattern
this repo already uses (`noov_count_platform_owners` at
[server/engine-store.ts:135–148](../server/engine-store.ts#L135-L148) and
`noov_assert_platform_owners` at
[server/engine-store.ts:149–150](../server/engine-store.ts#L149-L150)) — with `EXECUTE` revoked from
`PUBLIC`, granted to `APP_DB_ROLE`, and `set search_path = pg_catalog, public, pg_temp`. Inside such a
function `current_user` is the migration/owner role (resolved from `pg_catalog.pg_class` by `TG_RELID`
with a pinned `search_path`, as in `noov_key_identity` at
[server/acl.ts:140–144](../server/acl.ts#L140-L144)), so `noov_outbox_immutable`'s
`current_user`/owner check is true by construction inside those functions and false for direct DML from
`APP_DB_ROLE`:
- `BEFORE INSERT` (`FOR EACH ROW`) raises unless `NEW.seq IS NULL`, preventing any producer or runtime
  writer from pre-claiming or forging a `seq`.
- `BEFORE UPDATE` (`FOR EACH ROW`) admits **only** when `current_user` is the table owner (true by
  construction inside `noov_outbox_assign_seq`), `OLD.seq IS NULL`, `NEW.seq IS NOT NULL`, and every
  other column is unchanged (`(to_jsonb(NEW) - 'seq') = (to_jsonb(OLD) - 'seq')`). Every other
  `UPDATE` — modifying any column other than `seq`, rewriting an already-assigned `seq`, or updating
  directly from `APP_DB_ROLE` or any non-owner role — raises.
- `BEFORE DELETE` (`FOR EACH ROW`) admits **only** when `current_user` is the table owner (for §8.3
  verified-archive purge and CONSOLE §4.4 retention purge); every other `DELETE` raises.
- `BEFORE TRUNCATE` (`FOR EACH STATEMENT`) always raises for every role.

The migration-owned `SECURITY DEFINER` functions are:
- `noov_outbox_assign_seq` — takes the transaction-level advisory lock, advances `outbox_counter`, and
  assigns consecutive `seq` values on `event_outbox`;
- `noov_outbox_purge` — deletes verified-archived, non-held `event_outbox` rows. CONSOLE §4.4's
  **Sinks** sentence ("archiving/purging runs under a separate role") already covers running the
  archiver/purger outside `APP_DB_ROLE` under the existing migration/owner role (with no new A1 login
  role); where archive purge instead runs inside the single-role service, it follows this same
  migration-owned `SECURITY DEFINER` mechanism (`noov_outbox_purge`, `EXECUTE` revoked from `PUBLIC`
  and granted to `APP_DB_ROLE`, verifying recorded archive-readback and no-hold preconditions);
- operational-table mutations: `noov_outbox_advance_cursor` (`outbox_cursor` lease-fenced CAS cursor
  advance, lease updates, retry state, and dead-letter counts), `noov_outbox_pin_batch` (the pending
  retry range upper bound and inter-pass retry gate), `noov_outbox_record_hold` and
  `noov_outbox_reconcile_hold` (`outbox_sink_hold`), and `noov_outbox_reserve_storage` and
  `noov_outbox_release_storage` (`outbox_storage_reserve`). `outbox_counter` is mutated only inside
  `noov_outbox_assign_seq` (and offline reseed during §8.1 step-3 recovery).

Every other planned write lives in its own separate table and never mutates `event_outbox`:
`outbox_counter` (sequencer counter), `outbox_cursor` (per-sink/recipient lease-fenced `(epoch, seq)`
cursors, leases, retry state, and dead-letter counts), `outbox_sink_hold` (OTLP partial/permanent
rejection hold rows, §8.3), and `outbox_storage_reserve` (emergency-allowance reservation counter,
§8.3). For §8.1 step-3 offline restore recovery (clearing or replacing divergent post-prefix rows and
reseeding `outbox_counter`), the migration/owner role disables `noov_outbox_immutable` for that offline
step, runs the recovery writes after saving the provenance map, re-enables `noov_outbox_immutable`, and
records the disable/re-enable step outside the database (CONSOLE §4.3).

**This `seq` is the CONSOLE §4.3 sequence.** CONSOLE §4.3 is amended: the age-based rule ("rows older than
5 minutes, in id order") is replaced by this commit-safe sequencer with the `noov_outbox_immutable`
trigger carve-out above, and the hourly checkpoint covers `(epoch, seq range, row digest root)`.

**Database history boundary.** Ordering and the single-use consume (§5.2) are only as durable as the
database history.
- QA today is a single RDS instance (`nexus-qa-v2`, not Multi-AZ). Its async read replica is never
  promoted automatically.
- Any restore or promotion is treated as a **possible history loss**. Recovery runs in this order:
  1. **Fence the old history first.** Before anything new opens:
     - every auth pod still running against the old primary is scaled to zero, and the old primary (if
       it exists) is **stopped**. If it cannot be stopped, it is isolated: its security group is cut so
       nothing reaches it, and every backend is terminated (`pg_terminate_backend`). Then the operator
       proves the fence by showing that no session from the old history can still commit. A read-only
       setting or a password rotation alone is not a fence;
     - the auth database role's password is rotated so nothing new can authenticate;
     - a new `epoch` is written to OpenBao, outside the database. Every lease and challenge from the old
       epoch is void.
     New auth then starts in **recovery mode**: approvals, consume, vote and all consumers are off, and
     so is **every §0 ordinary projection** for every app (step 1b): token issuance, `/v1/me/orgs`,
     `/v1/me/apps`, `/v1/orgs/{id}` facts, `/v1/decisions`, `/v1/engine/authorization` and the feed
     ([server/acl.ts:527–583](../server/acl.ts#L527-L583)). These routes return
     503 even to a still-valid access token issued before the restore.
  1b. **Re-apply gates from the ledger.** Auth reads the **whole** gate ledger and replays it over the
     restored database, using the fail-closed reading of §2.1. Every action the ledger shows as active,
     or whose deactivation lacks a `commit` record, is moved back into `acl_gated_permission` with its
     policy generation bumped, even if the restore predates its activation. Until the whole ledger has
     been read and applied, recovery mode does not end and every §0 ordinary projection stays closed for
     **any** app. The affected apps are never inferred from the restored database.
  2. **Fence every actionable approval.** Every restored request in `pending`, `approved` or `consumed`
     carries the old epoch, so vote and consume refuse it. The worker moves pending and approved rows to
     `invalidated` and consumed rows to `outcome_unknown`. Nothing restored can reach quorum or consume
     again; a fresh request is needed. Apps switch off each gated action's entry points while auth is in
     recovery mode, which the conformance kit checks, so effects already authorized before the loss are
     drained or reconciled rather than repeated.
  3. **Verify a contiguous prefix.** Walk the archived checkpoints from the oldest forward. Each one must
     either match the restored rows of its `seq` range by count and digest root, or, if those rows were
     already purged under §8.3, be an authenticated archive object that chains to the previous one. No
     gap is allowed. The last checkpoint where this holds, with every earlier one holding too, ends the
     verified prefix. Restored rows after that point that carry a `seq` are divergent. Before touching
     them, their `(old epoch, seq) ↔ event_id` mapping is saved to the archive, so provenance survives.
     For this offline restore step, the migration/owner role disables `noov_outbox_immutable`, clears
     or replaces the divergent rows so they can be re-sequenced as new rows and reseeds
     `outbox_counter` to one past the verified prefix, then re-enables `noov_outbox_immutable` and
     records the disable/re-enable step outside the database (CONSOLE §4.3). If a gate-ledger `commit`
     record (§2.1) names an `outbox seq` that no longer maps
     to its change in the restored history (for example, a divergent row re-sequenced with a new `seq`),
     recovery resolves that `commit` through the archived `(old epoch, seq) ↔ event_id` provenance map
     or the archived event itself; if the `seq` cannot be traced to a committed change in the verified
     prefix or archive, the `commit` is treated as unverified (fail-closed: activation stays active,
     deactivation does not clear it) and an operator alert is raised.
  4. **Account for the suffix, honestly.** Events after the prefix that exist in the archive but not in
     the restore are replayed to sinks from the archive, marked as replay. For what cannot be seen:
     - if a surviving watermark exists (the old primary's last `seq`, or the highest `seq` any sink
       acknowledged), the range between the last known event and that watermark is recorded as
       `audit.unrecoverable` with its bounds;
     - **in every case**, an `audit.possible_loss` event is recorded for the window between the restore
       point and the fence, with **unknown** size. Committed events that never got a `seq` may be lost
       too, so this is recorded even when no gap is visible.
     The System page shows both. Nothing is silently renumbered or dropped, and the absence of a visible
     gap is never reported as "no loss".
  5. **Reconcile, then reopen.** Apps reconcile consumed approvals from the lost window against their own
     effect records (§4.3), and the operator reopens with an audited `recovery.closed` event.
- Cursors carry the epoch, so a cursor from the old history is never reused against a new one.
- Transparent failover needs synchronous replication with old-primary fencing (Multi-AZ). That is a
  production prerequisite before approvals go live there.

### 8.2 Event classes and recipients
| Class | Recipients | Rule |
|---|---|---|
| `contract` (CONTRACT §9 types) | App webhook endpoints | CONTRACT §9 unchanged: signing, `schema`, `subject_version`, the org/app projection, and recipients re-checked at delivery time. |
| `approval` | The submitting app's endpoint; the target org's approved notification bridge | Allowlisted data only: `{approval_id, change_id, org_id, app, permission, risk, status, expires_at, url}` (activation and deactivation rows carry the §2.1 gate-ledger `change_id` in `data` so `commit {change id, outbox seq}` is readable from the sequenced row). Never preview, digest, reason or token. Signed and bounded like CONTRACT §9 (±5 min window, retries stop after 72 h). At **delivery** time the recipient must still be authorized: an app endpoint must still be bound to that app; a bridge must still be approved **for that target org**; the org must still be opted in and still on the event's path. Otherwise the event is dropped for that recipient and audited. |
| `audit` | Audit sinks only | Ids, codes and write-time `org_path`. PII lives in a separate erasable table, joined only for authorized viewers (CONSOLE §4.4). |
Each recipient (app endpoint, bridge, sink) has its own checkpoint, lease and retry state. A dropped or
exhausted delivery advances only that recipient's contiguous checkpoint, with an audit record. It never
affects another recipient.

### 8.3 Pluggable sinks (O3)
`AUDIT_SINKS` is a comma list. Each sink has its own cursor, lease and dead-letter count.
| Sink | Guarantee |
|---|---|
| `stdout` (default) | Best-effort JSON-lines mirror into the cluster log pipeline. It acks on write and is **not** durable delivery. |
| `otlp` | OTLP/HTTP logs to a collector (Maple/ClickStack or a SIEM's OTel endpoint). The response body is parsed: <ul><li>200 with no `partialSuccess`, or with `rejectedLogRecords = 0` (a warning), counts as accepted and advances the cursor.</li><li>429, 502, 503 and 504 (the OTLP retryable set) and transport errors retry the same pinned batch with bounded, jittered exponential backoff capped at 10 seconds. Every other 4xx/5xx is permanent.</li><li>A partial or permanent rejection is persisted as a **hold** row (range, reason). It survives worker takeover and raises an out-of-band alert. The batch is not resent, because the collector has no deduplication, and the cursor moves only after an operator records an audited `sink.reconciled` event for the range. A held range stays held when the sink later catches up from the archive; changing the source never makes it retryable.</li></ul> **What a collector ACK means.** By default it means the collector **hop accepted** the batch, nothing more. A sink may be labelled **durable collector ingest** only when its pipeline is configured, and tested, to write each batch to a persistent queue before it ACKs. Even then the ACK is never treated as delivery to the final SIEM. The sink's System-page row shows which label applies. |
| `webhook` | CONTRACT §9-signed POST for SIEMs that ingest webhooks. |
Lag over 10 minutes or a stopped sink is detected by the out-of-band watchdog (CONSOLE §4.4), not by the
failing sink. A new sink starts from the current verified checkpoint unless an operator chooses an
earlier one.

**Retention on the primary is bounded.**
- **Hourly archive of the hot spool.** Every hour the archiver writes the newly sequenced outbox rows to
  R2 (object lock) and reads them back to verify them. This is in addition to CONSOLE §4.4's monthly
  archive. So the hot prefix is normally covered within an hour, whatever any sink is doing.
- **Budget.** Hot rows are kept while any durable sink still needs them, up to **7 days or 2 GiB**,
  whichever comes first. The watchdog alerts at 50 %.
- **At the budget,** rows are purged from the primary only if all of these hold:
  1. they are covered by a verified hourly archive;
  2. no legal hold applies;
  3. an audited `sink.lagging_range` event names the sink and the `(epoch, seq)` range it has not
     received.
  That sink later catches up by replaying from the archive, and its cursor is never advanced silently.
- **High-water mark, when purge is illegal or unavailable** (archive failing, or a legal hold on the
  rows), so the outbox keeps growing. At **4 GiB** of outbox, auth sheds load in a fixed order:
  1. it stops admitting new approval requests (429);
  2. it pauses the audit sinks;
  3. it stops non-essential audited writes that are not security-critical: registry pulls and template
     edits.
  Sign-in, token issuance, refresh, logout, revocation, `/v1/decisions` and the authorization feed keep
  working, and their audit rows are still written.
- **Storage floors, final and fail-closed.** The database's free space is measured every minute. Two
  floors are set:
  - **soft floor:** max(10 GiB, 20 % of allocated storage);
  - **hard minimum:** max(5 GiB, 10 %), which covers WAL, vacuum and in-flight writes.
  The trigger is "**verified space cannot be reclaimed in time**": purge is impossible because the
  archive is failing, **or** because rows are under a hold even with a healthy archive.
  - **At the soft floor** every write that would produce evidence is refused (503): sign-in, refresh,
    role and org changes. A security change without its audit row must not happen (CONSOLE §4.2).
    Logout and revocation still succeed, because they only reduce access. They draw on an **emergency
    allowance** that is metered conservatively, against one shared reservation counter in the database
    that both replicas use. Before writing, each admitted write reserves its worst-case physical size:
    a per-route bound measured in the A-C12 load test (audit row, state rows, every refresh grant the
    session links to, their indexes and WAL), with a 2× safety factor. It releases the reservation once
    it has committed. A write is admitted only if its reservation fits under the smaller of:
    - what is left of the 1 GiB emergency allowance;
    - the last free-space sample, minus the hard minimum, minus the worst-case growth since that sample,
      minus all outstanding reservations.
    The same check runs above the soft floor once free space is within 2 GiB of it, so work admitted
    before a sample cannot spend the reserve. If any of these bounds is unknown (stale sample, counter
    unavailable, route without a measured bound), the write is refused.
  - **When the allowance is spent, or the hard minimum is reached,** every write is refused, logout and
    revocation included. Access tokens still expire within `ACCESS_TOKEN_TTL` (300 s), and the operator
    is paged.
  - **Read paths:** `/v1/decisions` keeps its live read (CONTRACT §7.4) while the database can serve it.
    If the live read fails, it answers deny or 503 and **never** falls back to a cached allow. JWKS and
    offline token verification are unaffected.
  Evidence is never deleted to make room.

### 8.4 Audit page and detections
The audit page is CONSOLE page 9 (`GET /v1/audit` [server/main.ts:154–167](../server/main.ts#L154-L167),
`GET /v1/orgs/:orgId/audit` [server/main.ts:168–184](../server/main.ts#L168-L184), CSV export at
[server/main.ts:602–645](../server/main.ts#L602-L645)). On `main`, the CONSOLE §4.4 PII split and
allowlist normalization of `acl_audit` already shipped in place via `acl_audit_pii` and the sole
audit writer ([server/audit-write.ts:107–175](../server/audit-write.ts#L107-L175)), with server-side
PII masking and CSV export in [server/audit-log.ts:167–292](../server/audit-log.ts#L167-L292);
`audit_event` ([server/acl.ts:192–225](../server/acl.ts#L192-L225)) runs alongside it with `xact`
grouping and row triggers on `AUDITED` tables ([server/acl.ts:183–190](../server/acl.ts#L183-L190)).
A1 adds semantic events, write-time `org_path` subtree scoping, the outbox and detections on top of
this store. Volume note for capacity planning: every handled password failure writes three durable rows
(`acl_audit`, `acl_audit_pii`, `event_outbox`) from an unauthenticated endpoint, bounded only by the
per-IP sign-in limit, and they live the full 400-day retention - a credential-stuffing run shows up as
audit growth at roughly three rows per attempt; if A1 folds `acl_audit` rows into a single table before dropping `acl_audit`, the
migration is verified by count, a hash over the normalized rows, a sanitization scan (no email, name,
IP or raw manifest in any normalized row) and archive readback first. Exports follow CONSOLE §4.4
(scope frozen to the caller, audited, CSV-escaped, holds respected). Each detection is emitted from a
named source:
| Detection | Source |
|---|---|
| Failed sign-in burst (per account, per client IP) | A Better Auth `after` hook ([server/guards.ts:653–674](../server/guards.ts#L653-L674)) on the provider's handled sign-in failures, and the inactive-account refusal in the `before` hook (a thrown `before` hook never reaches an `after` hook), each write `auth.login.failed`: the user id on the evidence row, the submitted address and IP only in the erasable sidecar. A burst is 6 or more such rows for one account from one client address inside 5 minutes. Rejections that happen before dispatch (rate limit, malformed request) have no observer on the pinned stack, so they are **deferred** too. Client IP is used only where `CLIENT_IP_HEADER` ([server/auth.ts:275](../server/auth.ts#L275)) is configured and the ingress check of §12 A1 passed. |
| Refresh-token reuse | **Deferred.** The pinned oauth-provider returns the same `invalid_grant` for terminal reuse as for other failures and exposes no callback. It needs an upstream hook or an observer at that branch before it can ship. |
| Platform role granted / ceiling widened | Existing `platform.staff.roles_updated` and `org.ceiling.updated` outbox rows; the detector diffs `previous_roles`/`roles` and the previous ceiling event for the same subject rather than adding a parallel write |
| Approval abuse: request volume per requester, resubmission after deny | **Deferred to A2** with the approval submit path |
| Sink lag / stopped | Out-of-band watchdog in the detection worker, comparing each sink cursor with the sequencer high-water mark |
Each detection is a bounded indexed query run once a minute, with deduplicated audit-class `security.alert` events.
The detection worker is controlled by `OUTBOX_DETECTIONS` (`on` by default; `off` only for proofs/development) and is not
part of any sink loop. An alert is one evidence row written by `system:detections` and one audit-class outbox row, subject
`detection:<name>:<key>`, deduplicated per subject for 10 minutes whatever the pass cadence or replica count.
The sink alert carries the sink name, whole-second lag (the age of the oldest row the sink has not acknowledged) and the
`(epoch, seq)` range, and also fires when the sink's unacknowledged range is estimated at 1 GiB, half of §8.3's 2 GiB
hot-spool budget (the budget's age half always meets the 10-minute lag rule first). Failed-sign-in alert subjects use a
keyed HMAC of the account and client-IP identity, never the email or IP itself. Alerts are platform-only in the console
(§6): an org admin's audit list and export never show `security.alert`, whatever org the alert is about.
People are notified through Microsoft Teams and email only (no Discord or Telegram; break-glass recovery
keeps CONSOLE §1's out-of-band SMS/pager plus email). Detecting decisions made outside a voter's usual
hours is deferred until there is data to define "usual hours".

**Trigger membership and runtime grants for new tables.** Every new table joins `requireRestrictedRole`
([server/acl.ts:68–75](../server/acl.ts#L68-L75), alongside `AUDITED`, `audit_event`, `acl_audit` and
`acl_audit_pii`) so `APP_DB_ROLE` cannot own them or drop their triggers. Their membership in `AUDITED`
([server/acl.ts:183–190](../server/acl.ts#L183-L190), enforced by `noov_audit` at
[server/acl.ts:198–205](../server/acl.ts#L198-L205)) and `noov_invalidation_lock`
([server/engine-store.ts:91–92](../server/engine-store.ts#L91-L92),
[server/engine-store.ts:213–215](../server/engine-store.ts#L213-L215),
[server/engine-store.ts:234–238](../server/engine-store.ts#L234-L238)) is fixed as follows:

| New table | `AUDITED` class | `noov_invalidation_lock` | `requireRestrictedRole` |
|---|---|---|---|
| `approval_request` | `privileged` | yes (lock only) | yes |
| `approval_preview` | `privileged` (row id only; preview/reason text never copied) | yes (lock only) | yes |
| `approval_vote` | `privileged` | yes (lock only) | yes |
| `approval_generation` | `privileged` | yes (lock only) | yes |
| `approval_optin` | `privileged` | yes (lock only) | yes |
| `acl_gated_permission` | `privileged` | yes (lock + `noov_invalidate`) | yes |
| `approval_stepup_challenge` (§7) | `privileged` | yes (lock only) | yes |
| `event_outbox` | none | no | yes |
| `outbox_counter` | none | no | yes |
| `outbox_cursor` (sink/recipient cursors, leases, retry state, and dead-letter counts) | none | no | yes |
| `outbox_sink_hold` (OTLP hold rows, §8.3) | none | no | yes |
| `outbox_storage_reserve` (emergency-allowance counter, §8.3) | none | no | yes |

Rules enforced by this table:
- **Fail-closed attribution on approval tables:** every approval table is `privileged` in `AUDITED`, so
  an unattributed write is refused by `noov_audit` (`raise exception 'unattributed write to %'`) the same
  way it is for `member`. `noov_audit` records `(tbl, op, actor, operation, row_id)` only and never
  copies `approval_preview` text or vote reasons into `audit_event` or `event_outbox`; `noov_audit`'s
  `row_id` expression ([server/acl.ts:202–203](../server/acl.ts#L202-L203)) gains `j->>'approval_id'`
  and `j->>'subject'` (`coalesce(j->>'id', j->>'approval_id', j->>'subject', j->>'org_id', j->>'app',
  j->>'kid')`) so `approval_preview`, `approval_vote`, and `approval_stepup_challenge` always carry a
  non-null `row_id` ("row id only" holds). Every pool that writes `privileged` tables (the §5.2
  approvals pool and any sequencer/sink pool writing audited tables) attaches the same `asActor` /
  transaction-local `set_config('noov.actor', …, true)` + `set_config('noov.op', …, true)` hook as
  `pool` ([server/db.ts:10](../server/db.ts#L10), [server/db.ts:66–69](../server/db.ts#L66-L69)), and
  every writer supplies an explicit actor and `noov.op`:
  - **Approvals API writes:** inside `asActor` with the authenticated requester or voter
    (`actor: "user:<id>"`, `op: "approvals.submit" | "approvals.cancel" | "approvals.consume" |
    "approvals.vote" | "approvals.stepup" | "approvals.activate" | "approvals.deactivate" |
    "approvals.relax_policy" | "approvals.opt_in" | "approvals.opt_out" | "approvals.enable_app"`,
    and `actor: "client:<client_id>"` with `op: "approvals.outcome" | "approvals.restore_uncertain"`
    for client-only outcome/annotation calls, matching
    [server/main.ts:263](../server/main.ts#L263));
  - **§5.3 deadline worker:** each pass inside `asActor({ actor: "system:approvals-deadline", op:
    "approvals.deadline.<transition>" })` (`expire`, `invalidate`, `outcome_unknown`, `purge_preview`);
  - **Sequencer and sink pool:** `asActor({ actor: "system:outbox-sequencer", op:
    "outbox.sequencer.<op>" })` and `asActor({ actor: "system:outbox-sink", op: "outbox.sink.<op>" })`
    wherever they write audited tables (following the `system:cli` and `system:owner-invariant`
    precedent at [server/engine-store.ts:178](../server/engine-store.ts#L178) and CONSOLE §4.2).
  Because `noov.actor` and `noov.op` are transaction-local GUCs settable by `APP_DB_ROLE`, this rule
  defends against a missing context, not a hostile one.
- **Consistent lock order:** every writer of an audited approval table takes `acl_revision` first through
  the statement-level `noov_invalidation_lock` trigger, then its own rows (preserving §5.2's
  `acl_revision → request → votes` order). Only `acl_gated_permission` also attaches `noov_invalidate`,
  because only activation/deactivation changes the ordinary catalog projection; the other approval tables
  attach `noov_invalidation_lock` alone (as `passkey`, `twoFactor` and `account` do at
  [server/engine-store.ts:213–215](../server/engine-store.ts#L213-L215)) so ordinary approval traffic
  never triggers authorization-feed invalidation.
- **No recursion and no `acl_revision` hold on the outbox:** `event_outbox` (and its internal operational
  tables `outbox_counter`, `outbox_cursor`, `outbox_sink_hold`, `outbox_storage_reserve`) is in neither
  `AUDITED` nor `noov_invalidation_lock`: `noov_audit` itself inserts into `event_outbox` (putting it in
  `AUDITED` would recurse, and auditing cursor/reserve ticks would self-amplify), and a sequencer batch
  or sink poll must never hold `acl_revision` (§8.5, A-C11). `event_outbox` integrity comes from the
  `noov_outbox_immutable` trigger and the sequencer (§8.1).
- **External gate ledger:** the §2.1 gate ledger lives in write-once R2 object-lock storage outside
  PostgreSQL, so it has no database triggers or `requireRestrictedRole` entry.
- **CONTRACT §3.5 org-access revocation record:** owned by its own ticket (not introduced in §5.1, §7,
  or §8); because §5.2 already names it an eligibility writer, its table inherits `AUDITED` class
  `privileged`, `noov_invalidation_lock` (the invalidation-lock list), and `requireRestrictedRole`.
- **Role grants (`grantRuntime`, [server/acl.ts:231–242](../server/acl.ts#L231-L242)):** A1 runs the
  service under one runtime role (`APP_DB_ROLE`, never a member of the migration/owner role, nothing
  uses `SET ROLE`; no second or third login role or credential). Because `grantRuntime` begins with a
  blanket `grant select, insert, update, delete on all tables in schema public`, every new table's
  revokes are explicit and exhaustive:
  - `audit_event`, `acl_audit`, `approval_vote`, `event_outbox`: `revoke update, delete, truncate …
    from APP_DB_ROLE` (`INSERT`/`SELECT` only);
  - `outbox_counter`, `outbox_cursor`, `outbox_sink_hold`, `outbox_storage_reserve`: `revoke all …
    from APP_DB_ROLE` (the `acl_revision` explicit-revoke shape at
    [server/acl.ts:240](../server/acl.ts#L240)), with `SELECT` granted back **only** where a read is
    named (`outbox_counter` for the gap detector and `/system` status; `outbox_cursor` for sink
    polling, lag checks, and `/system` status; `outbox_sink_hold` for hold checks and `/system` status;
    `outbox_storage_reserve` for storage-headroom checks and `/system` status). All mutations on these
    four tables — as well as `event_outbox.seq` assignment and (unless run under the separate
    owner/archive role already covered by CONSOLE §4.4's **Sinks** sentence) verified-archive purge —
    go exclusively through the migration-owned `SECURITY DEFINER` functions of §8.1
    (`noov_outbox_assign_seq`, `noov_outbox_purge`, `noov_outbox_advance_cursor`,
    `noov_outbox_record_hold`, `noov_outbox_reconcile_hold`, `noov_outbox_reserve_storage`,
    `noov_outbox_release_storage`), each with `set search_path = pg_catalog, public, pg_temp`,
    `EXECUTE` revoked from `PUBLIC` and granted to `APP_DB_ROLE`;
  - `approval_request`, `approval_generation`, `approval_optin`: `revoke delete, truncate … from
    APP_DB_ROLE` (`SELECT`/`INSERT`/`UPDATE` only);
  - `approval_preview`, `acl_gated_permission`, `approval_stepup_challenge`: `revoke truncate … from
    APP_DB_ROLE` (`SELECT`/`INSERT`/`UPDATE`/`DELETE` for §5.3 preview purge, §2.1 deactivation, and
    challenge cleanup; all writes are `AUDITED` `privileged` and guarded by `noov_invalidation_lock`).

### 8.5 A1 cost budget
- Per audited write: one extra audit-class `event_outbox` row in the same transaction (A1c, AUTH-14). One logical write
  is one row, never the row-trigger row plus a semantic row plus a second semantic row:
  - **The merge happens at commit.** The row triggers (`noov_audit`) and `writeAudit` stage entries in the
    transaction-local setting `noov.outbox_stage`; the deferred constraint trigger `noov_outbox_flush` (on `audit_event` and
    `acl_audit`) writes them once, when the transaction commits. A semantic event staged by `writeAudit` in the same
    transaction claims the raw rows staged before it, back to the previous semantic event: its row, with the first `audit_event_id`
    of those rows added (the transaction's first when it staged none of its own), is the audit-class row and the claimed raw
    `audit.<table>.<op>` rows are dropped (`audit_event` still records every row change). Raw rows staged after the last semantic
    event stand, one per distinct row write, so a request that writes more after its event, such as a name and a launch address in
    one `PATCH`, gives the event and the raw row. Without a semantic event, the raw rows all stand,
    one per distinct row write, so a write that reaches an audited table by operator SQL or a path with no `writeAudit`
    still produces exactly one row, never zero.
  - **`writeAudit` outside the writing transaction** (`outbox=false`: the Better Auth member / invitation / role hooks, the
    `roleGuard` before-hook, `session.ended` after the provider delete) writes the evidence row only. The trigger of the
    transaction that wrote the row derives the semantic type itself (`org.member.added|removed|role_changed`,
    `org.invitation.created|cancelled`, `org.role.created|updated`, `session.ended`), so the one row does not depend on
    which caller wrote it. Console-initiated writes keep their own semantic type from `writeAudit` in the writing transaction.
    `accept-invitation` is two provider transactions and yields two rows: the invitation row, then the member row. `cli org`
    is the general rule in action: one audit-class row per provider transaction - the org insert and creator member insert
    (Better Auth), then the CLI's own `organization` update, and `--platform` adds a `noov_platform` row. The derived
    `session.ended` carries ids only; `apps` stays in `acl_audit`.
    Known ceiling: three audited tables (`acl_permission`, `acl_org_ceiling`, `acl_tombstone`) have no unique `id` column,
    so their staged `row_id` falls back to a non-unique column and distinct row writes to one subject merge within a
    transaction; `audit_event` keeps every row change, so the durable trail never loses one. During a mixed-version
    rollout, consumers dedupe on `(type, subject, data - audit_event_id)`: pods on the previous build write their own
    semantic row while the new trigger also stages the write's row.
  - **Amended for the contract class only.** `contract`-class rows (CONTRACT §9) go to different recipients and carry
    per-subject versions, so they cannot be folded into the audit row. The budget is one audit-class row per audited
    write plus one contract-class row per `(type, subject)` the write changes (membership, role, ceiling, re-parent, status,
    session end, user deactivation), written by the same flush. Every other kind stays at one row.
- Sequencer: one transaction per second while rows are waiting, otherwise idle (at most 1000 rows per
  batch, which sets an A1 throughput ceiling of about 1000 events per second; if sustained event rate
  approaches that ceiling, adjust cadence or batch size before scaling past it).
- Each durable sink: one HTTP batch per second while there is lag, except inside its recorded retry backoff window; sequencer and sink loops are independent so one recipient cannot starve another.
- `stdout`: one log line per event.
Release thresholds, measured before A1 is enabled on QA (with §5.2's 500 ms `transaction_timeout` bound
measured first on real PostgreSQL 18):
- p95 sign-in and token latency within 10 % of the disabled baseline;
- `/v1/decisions` p95 unchanged;
- no pool waits at 10 sign-ins per second with the sequencer running.

## 9. MCP approvals on the same store
**Changed by the owner on 2026-12-25:** for a call an agent makes on behalf of a person, that person approves it alone. The
rules are in `designs/mcp-gateway.md`, "Proposals"; the votes below and in §6 apply only to agents with an identity of their own.

An MCP approval is an `approval_request` with `kind = 'agent'` and `mcp_call_id` set. Its digest is
MCP's full-call digest. The rules split as follows:
| Topic | Which rule wins for MCP rows |
|---|---|
| Risk floors | MCP's per-tool floors; the app manifest cannot lower them |
| Expiry | MCP: 5–60 min, default 15 |
| Org voters | MCP's fixed tenant capability `mcp_approval_decide` + exact tool permission in the target org. **Amended to this doc's rule** that the agent's owner never votes on their own agent's request |
| Step-up | This doc's §7 passkey ceremony (MCP.md §5.1 is amended to match) |
| Platform voters | `platform_approver` may vote on MCP rows **only in addition to** MCP's target-org quorum, never instead of it. MCP's org floor always stands |
| Execution | MCP only: worker claim and exchange. MCP rows **never** use `/consume` |
| Lock order | MCP: `call → acl_revision → request → votes`. Generation bumps never lock calls; the MCP claim path rechecks the generation and fails the call, so no lock cycle exists |
| Projection | MCP token profiles carry their own tool-grant projection through the common evaluator. §0's stripping applies to ordinary app tokens only |
| Opt-in | Both the MCP gateway flag and §2.2 must be on. With either off, a call that requires approval is **blocked** (`approval_unavailable`); it is never run without approval |
| Collection and status | MCP's caller-bound, read-only collection (`approvals.wait`) and its status mapping are kept. Shared-store states map: pending → `waiting_approval`, approved → `approved_queued`, invalidated/expired → `expired`, denied → `denied` |
The inbox, vote API and event classes are shared. MCP.md is amended to reference this table before A3.

## 10. Trust limits (stated, not solved)
Auth cannot check that an app's preview faithfully describes its change, or that an app actually calls
consume on every effect path. The activation evidence (§2.1: conformance kit on the deployed revision,
plus the operator's attestation) is the strongest proof auth can require. A non-conforming app weakens
approvals only for itself.

## 11. Flow, controls, join map
```mermaid
sequenceDiagram
  participant U as User
  participant A as App backend
  participant N as noovoleum-auth
  participant H as Approver (browser)
  U->>A: change station price
  A->>A: freeze intent, digest, preview
  A->>N: POST /v1/approvals (machine token + user token)
  N-->>A: 201 {id, pending}
  N-)H: approval.requested (badge, bridge)
  H->>N: passkey challenge (approval, digest, revision)
  H->>N: vote + assertion
  N-)A: approval.decided (hint)
  A->>A: BEGIN, reserve approval_id, check version and handler, recompute digest, stage (no external calls)
  A->>N: POST /consume {digest, request_key, user_token}
  N-->>A: 200 consumed (live rechecks passed)
  A->>A: match id + digest, COMMIT
  A->>N: POST /outcome {applied}
```
```mermaid
flowchart LR
  subgraph AppZone[App trust zone]
    App[App backend] --- Intent[(frozen intent + applied-approvals)]
  end
  subgraph AuthZone[noovoleum-auth]
    API[/approvals API: submit, consume, outcome/]
    Decide[/decision API + passkey step-up/]
    ACL[ACL evaluator: approval-eligibility mode]
    Store[(approval_request, approval_vote, approval_generation)]
    Outbox[(event_outbox)] --> Seq[sequencer] --> Sinks[stdout / OTLP / webhook]
  end
  Browser[Approver browser] -- session + passkey --> Decide
  App -- machine token + user token --> API
  Gateway[MCP gateway] -- gateway token --> API
  API --> ACL
  Decide --> ACL
  API --> Store
  Decide --> Store
  Store --> Outbox
  Sinks --> SIEM[Maple / SIEM]
```
Control ids below use the `A-C1`–`A-C12` namespace so they never collide with `CONSOLE.md`'s `C01`–`C15` review finding ids.

| # | Control | Enforced at | Proof (A1/A2 gate) |
|---|---|---|---|
| A-C1 | Active gated permissions absent from every ordinary projection (tokens, facts, decisions, feed) | one ordinary projection function | Old TS/Go SDKs, retained JWTs, stale caches, subtree facts, mixed auth versions, an all-gated user through authorize/exchange/refresh |
| A-C2 | Requester holds the permission now; consume presents a token for the stored `sid` | submit, consume | Logout, revoked membership, ceiling, session or client negatives; different-session token refused |
| A-C3 | Distinct humans; requester/delegate excluded; bucket provenance | vote, quorum | Self-vote, dual-bucket, ownership-only negatives |
| A-C4 | Passkey assertion bound to approval/digest/revision/session | vote | Replay, stale, wrong-session, impersonation negatives |
| A-C5 | Single-use live consume with generation, voter and requester rechecks | consume | Parallel consume on 2 replicas → exactly one 200 |
| A-C6 | App applies in one transaction with applied-approvals, version and handler-revision check; refuses without consume | app + conformance kit | Conformance kit run on the **actual deployed app revision** (§2.1): direct grant in token/cache still refused, crash points, stale version, lost consume response, lost commit ACK, an app snapshot taken between consume and commit, app transaction timeout under 10 minutes, app clock within 1 minute, a rotated client annotating its predecessor's row, a cut window older than retention → `cut_incomplete`, a restore point uncertain by more than 4 minutes → action stays off |
| A-C7 | Every decision-relevant change (tighten or loosen, scope change, activation, opt-out) invalidates pending and approved; no revival; flag-off and older binaries never reopen an active action | generation pair, catalog move | Raise risk while approved; `both → org` while approved; disable while pending and approved; loosening without a bound proof refused; flag off and old binary after activation |
| A-C8 | State change + audit + outbox in one transaction (A1); votes append-only and approval tables fail closed on unattributed writes (A2) | DB triggers, grants | A1: rollback proof and runtime role cannot UPDATE audit or outbox; A2: runtime role cannot UPDATE votes and unattributed write to any `privileged` approval table (§8.4) is refused |
| A-C9a (A1) | Outbox commit-ordered; append-only with `SECURITY DEFINER` owner carve-out; ack only a contiguous prefix; lease-fenced cursors; old history fenced; contiguous-prefix recovery | sequencer (`noov_outbox_assign_seq`), `noov_outbox_immutable`, recovery mode | Inverted-XID test on PG 18, two writers, sequencer death before/after commit, stale lease holder. Negative trigger/grant proofs on `event_outbox` and operational tables: an `INSERT` with a non-null `seq`, an `UPDATE` of any column other than `seq`, an `UPDATE` overwriting an already-assigned `seq`, a direct `UPDATE` or `DELETE` from `APP_DB_ROLE` outside the migration-owned `SECURITY DEFINER` functions, any `TRUNCATE`, direct DML from `APP_DB_ROLE` on `outbox_counter`/`outbox_cursor`/`outbox_sink_hold`/`outbox_storage_reserve`, and `SET ROLE` to the owner role are all refused (`APP_DB_ROLE` is not a member of the owner role). An actual restore: an old pod left running is fenced; the migration/owner role disables `noov_outbox_immutable` for the offline step, saves provenance, clears/replaces and re-sequences divergent `seq` rows and reseeds `outbox_counter`, re-enables `noov_outbox_immutable` (recording the step), and subsequent mutations are refused again; archive-only suffix replayed; a lost primary with **no** surviving watermark still records `audit.possible_loss` |
| A-C9b (A2) | Restore never reopens a gate or an approval | gate ledger, epoch | Restored pending/approved/consumed rows all refused; a restore from **before an activation** re-gates from the ledger before any token is issued; a deactivation with `prepare` but no `commit` stays gated and raises an alert; a gate-ledger `commit` whose `outbox seq` diverges across a restore resolves through the §8.1 step-3 provenance map or fails closed with an alert; an unreadable ledger keeps recovery mode on for every app, and a still-valid pre-restore access token gets 503 from `/v1/me/orgs`, `/v1/orgs/{id}`, `/v1/decisions` and `/v1/engine/authorization`; deactivate A, reactivate as B, restore between them with A's `commit` arriving after B's `prepare` → B stays gated and all ordinary projections for the permission stay closed; combined auth + app restore keeps the action off. (A3 keeps MCP's own restore gate.) |
| A-C10 | Outbox carries allowlisted fields only | producers | Schema test: no preview, digest, reason or token in any class |
| A-C11 | Bounded approval transactions never starve sign-in | admission control, timeouts | §5.2 pass bounds under sustained approvals + a conflicting writer on a second replica (500 ms `transaction_timeout` bound measured first in A1) |
| A-C12 | Bounded hot retention; a stalled sink, failed archive or hold degrades in a fixed order and never exhausts storage; no cached allow after revocation | hourly archive, budget, high-water mark, floors | Stalled sink past the budget: verified-archive purge with `sink.lagging_range`, later archive replay. Run twice, (a) archive failing and (b) healthy archive plus a hold, each with sustained sign-in, refresh and logout traffic: shedding at 4 GiB, evidence-producing writes 503 at the soft floor, logout/revocation until the 1 GiB allowance is spent, then all writes refused before the hard minimum, including with both replicas writing concurrently, a stale free-space sample, and a fresh sample just above the hard minimum with writes in flight; a logout of a session with many refresh grants stays within its measured bound. Negative: a request allowed before the soft floor, then a successful revocation, never gets `allow` afterwards, even when the live read then fails |

Join map: `approval_request.id` ↔ `approval_vote.approval_id` ↔ `event_outbox.subject = approval:{id}` ↔
`audit_event.row_id` · `approval_request.(client_id, requester_id, org_id, request_key)` ↔ the app's
intent record ↔ the app's applied-approvals `(issuer, approval_id)` · `approval_vote.stepup_id` ↔ the
challenge row `(purpose, subject)` · `approval_request.(org_generation, app_generation)` ↔
`approval_generation` · `approval_request.epoch` ↔ OpenBao epoch ↔ sink cursor `(epoch, seq)` ↔
archive checkpoint `(epoch, seq range)` · gate-ledger `commit.outbox seq` ↔ archive checkpoint (or
§8.1 step-3 `(old epoch, seq) ↔ event_id` provenance map across restores) · `mcp_call_id` ↔ `mcp_call.id`
(MCP.md) · activation ↔ `acl_gated_permission.evidence` (conformance run + app revision SHA).

## 12. Delivery plan and gates
| Phase | Scope | Release-blocking evidence |
|---|---|---|
| A0 | Client-IP rate limit (**shipped**: PR #32 + infra #45; live probe showed the external bucket at 429 while an in-cluster call still got 401, which proves separate buckets, not spoof resistance). Owner `platform_owner` + platform ceiling on QA. | Live `/v1/me` `platformAdmin: true`; `/v1/audit` 200 |
| A1 | Outbox + sequencer, `stdout`/`otlp` sinks, semantic events, Audit page, detections. Normative CONSOLE §4.3/§4.4 patch lands first. | A-C8 (outbox half only), A-C9a, A-C10 and A-C12 on real PG with 2 auth replicas; §8.5 thresholds (with §5.2's 500 ms transaction bound measured first); `acl_audit` migration verification; sink outage, partial OTLP and restart replay. **Ingress check before any IP-based detection:** the auth Service has no external exposure (ClusterIP only, no LoadBalancer or NodePort, no other Ingress), a request with a forged `cf-connecting-ip` sent from inside the cluster to the Service is keyed as `no-trusted-ip`, and one sent through the tunnel is keyed by Cloudflare's value |
| A2 | Approvals for `user` requesters: manifest field (all replicas first), tables, API, passkey step-up, console inbox/detail, activation flow, machine credential linking, SDK digest helpers + TS/Go vectors, consume conformance kit, reference app | Mockups approved by the owner; A-C1–A-C7, A-C8 (approval-table half), A-C9b and A-C11 runtime proofs on pinned SHA; normative CONTRACT/CONSOLE patch + route inventory diff; off-by-default and rollback tested |
| A3 | `agent` requesters via MCP (§9) | MCP.md §9 gates |
All runtime gates stay open until evidence exists for the exact SHA.

## 13. Not in scope
Auth never executes or stores the full business change, never runs multi-step workflows, has no
`service` requesters in this revision, and is not a general-purpose SIEM (no ingestion from other
systems, no user-defined rules).

## Changelog R7.1 → R7.2 (owner decisions on the mockups, 2026-11-19)
| # | Decision | Change |
|---|---|---|
| M1 | Where activation lives | New Platform console page 12 **Approval policies**: activation, org opt-in, app enablement (§2.3) |
| M2 | Inbox title | Submit carries `title` (1–120 chars, app-derived from the frozen intent, labelled app-provided, purged with the preview) (§4.2, §5.1) |
| M3 | Audit for org owners/admins | Full audit log for their own subtree under the CONSOLE page 9 org-admin rule; sinks/detections/storage stay platform-only (§6) |
| M4 | Phone voting | Approve/Deny sit after the preview, no sticky bar, so nobody votes without the change on screen (mockups) |

## Changelog R7 → R7.1 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| D1 | Allowance not bounded by physical free space; 4× not a proven bound | Admit only under min(remaining allowance, free − hard minimum − growth − outstanding reservations); per-route bounds measured in A-C12 ×2; check starts 2 GiB above the soft floor; unknown bound → refuse; A-C12 near-hard-sample case (§8.3) |

## Changelog R6 → R7 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Recovery fence omitted facts and engine authorization | Recovery closes every §0 ordinary projection, incl. `/v1/me/orgs`, `/v1/orgs/{id}`, `/v1/engine/authorization`, even for pre-restore tokens; A-C9b checks them (§8.1) |
| H1 | Delayed deactivation receipt clears a later activation | Activation ids; deactivation names and rechecks its predecessor under `acl_revision`; replay clears only the named activation; A-C9b interleaving (§2.1) |
| R0-7 | Restore-point uncertainty | > 4 min uncertainty → stays off; A-C6 case (§4.3) |
| D1 | Meter vs physical space | Shared DB counter, worst-case physical charge, sample-age deduction, refuse if headroom unknown; A-C12 case (§8.3) |

## Changelog R5 → R6 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Ledger append before an uncertain commit | Two-phase ledger: `prepare` outside the lock, `commit` by the sequencer; activation counts from `prepare`, deactivation only from `commit`; recovery reads the whole ledger before serving any app; A-C9b cases (§2.1, §8.1 1b) |
| R0-7 | Rotated client can't annotate; cut bounds | Current client may annotate any row of its app (annotation only); 15-min margin incl. clock/snapshot; `cut_incomplete` 409; A-C6 cases (§4.2, §4.3) |
| D1 | Hold with healthy archive; allowance unbounded | Trigger = space not reclaimable in time (failure or hold); soft floor + 1 GiB metered allowance + hard minimum, all writes refused before it; A-C12 runs both cases (§8.3) |
| F1 | Marker written after use | OpenBao state machine `open → issued → completed`, positively initialized at install; credential inactive until CAS succeeds; ambiguity → split custody (§7) |
| G1 | Cached allow after revocation | No cached allow: live read or deny/503; A-C12 negative (§8.3) |
| G2 | A-C9 straddles phases | Split into A-C9a (A1) and A-C9b (A2); A3 keeps MCP's gate (§11, §12) |

## Changelog R4 → R5 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Restore from before activation reissues ordinary authority | Write-once gate ledger in R2, appended before commit; recovery re-gates from it before serving tokens/decisions; unreadable ledger keeps projections closed; A-C9 case (§2.1, §8.1 step 1b) |
| N8 | Read-only isn't a fence; unobserved tail | Old primary stopped or network-isolated + backends terminated + proof no old session commits; archived prefix accepted after purge; provenance saved before clearing `seq`; watermark range when one survives, `audit.possible_loss` of unknown size always; A-C9 case with no watermark (§8.1) |
| R0-7 | Restore window incomplete | Quiesce first; window starts 10 min before restore point (kit-checked app transaction timeout); all clients ever bound; 90-day stable cut; auth+app restore or unknown point → stays off; A-C6/A-C9 cases (§4.2, §4.3) |
| D1 | Producers continue at high water | Free-space floor max(5 GiB, 10 %); at the floor evidence-producing writes fail closed, logout/revocation/read-only stay; A-C12 sustained-traffic pass (§8.3) |
| F1 | Zero-passkey count is not a one-time fence | `bootstrap_completed` in OpenBao, restore-independent; CLI refuses after it or if unreadable; rehearsal covers restore before first key (§7) |

## Changelog R3 → R4 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Old writers could re-register; app rollback | DB trigger keeps activated permissions out of `acl_permission` for every writer; §2 "ignore" corrected to "refuse"; every serving app revision covered or its entry points off (§2, §2.1) |
| N4 | `transaction_timeout` on PG 16; wait vs hold | A2 requires PG 17+ with a boot check; explicit wait/total/statement bounds; explicit rollback + connection discard; writer-wait pass bound (§5.2) |
| N6 | App enablement proof | `enable_app` purpose bound to app, client and binding revision; CLI path removed (§2.3, §7) |
| N8 | Old history not fenced; prefix | Old pods scaled down, old primary stopped, DB password rotated before reopen; contiguous-prefix walk, divergent `seq` cleared, archive replay, `audit.unrecoverable` ranges; A-C9 cases (§8.1) |
| N9 | WAL conflation; holds vs archive | Default "hop accepted"; "durable collector ingest" only for a tested persistent queue, never final delivery; holds survive archive replay (§8.3) |
| R0-3 | Opt-out fence; quorum wording | `optin_generation(app, org)` shared by all actions; loosening wording explicit (§2, §2.2, §5.1) |
| R0-7 | App restore | Dedup kept for backup retention; auth's consumed list is authoritative; `restore_uncertain` annotation never overwrites; action stays off until reconciled (§4.3) |
| R0-8 | Server-only vs public | Machine routes are server-only, checked by the route diff (§2.3) |
| R0-10 | Body / key bounds; "no work" | 16 KiB body cap before parsing, `request_key` ≤ 128; idle wake = one indexed lookup (§4.2, §5.3) |
| D1 | Purge is not a bound | Hourly verified hot archive; 4 GiB high-water shedding order with named surviving operations; A-C12 headroom pass (§8.3) |
| E1 | No recovery after last passkey | Split-custody recovery issues one bound `recovery_enrol` code; bootstrap CLI only before any passkey exists; A2 off until rehearsed (§7) |
| E2 | Outcome before consume | Pre-consume incompatibility rolls back and is recorded locally; the request expires or is cancelled (§4.3) |

## Changelog R2 → R3 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Cutover enforcement | Conformance kit on the deployed app revision recorded as activation evidence; preconditions rechecked under the fence; activation **moves** the permission out of the ordinary catalog, so flag-off and older binaries deny; deactivation is a separate stepped-up change (§1, §2.1, A-C6, A-C7) |
| N3 | Single generation vs two rows; handler revision | Generation pair stored and compared; scope relaxations count; handler revision checked at apply (§2, §4.3, §5.1, §5.2) |
| N4 | Lock hold time | `statement_timeout`/`transaction_timeout`, quorum cap 4, single-row bumps with batch invalidation, A-C11 pass bounds (§5.2) |
| N6 | Config proofs not bound | Purpose table binding subject, payload digest and revision; every privileged write spends its own proof (§7) |
| N7 note | CLI grandfathering | `cli member` refuses `platform_approver` (§6) |
| N8 | Restore fences too little | Recovery mode fences every pending/approved/consumed row, common-prefix seeding, archive replay, app reconciliation (§8.1) |
| N9 | OTLP details | OTLP retryable set only; zero-rejection warning accepted; holds persisted; hop vs durable labelled (§8.3) |
| R0-3 | §3.5 revocation; scope relaxation | Revocation record joins the barrier and the evaluator; live opt-in rechecked; `both → org` is a loosening (§2, §5.2) |
| R0-4 | Enrolment assurance | Single-use, out-of-band enrolment code; SSO never enrols (§7) |
| R0-5 | Replay across sessions | Replay requires full binding incl. `sid`; consume checks client + full tuple; proxy reauthorization (§4.2) |
| R0-7 | Absence ≠ not applied | Resolve own transaction on the same history; else `unknown`; app restore → `unknown` (§4.3) |
| R0-8 | Credential provisioning | Default-deny linking, live resource/scope check, canonical host only, SDK selection (§2.3) |
| R0-10 | Worker scan cost | Partial indexes per due state; deployment-wide outstanding cap (§5.3) |
| R0-11 | Recipients | Bridge must be approved for the target org; per-recipient checkpoint/lease/retry; CONTRACT §9 bounds (§8.2) |
| R0-12 | Sources; archive sequence | Pre-dispatch failures deferred; normalized/sanitized migration with scan; CONSOLE §4.3 amended to this `seq` (§8.1, §8.4) |
| R0-13 | MCP floor, opt-in off, collection | Platform votes only in addition to MCP's org quorum; blocked when opt-in off; collection/status mapping kept (§9) |
| R0-14 | Ingress; A1 normative patch | Ingress check before IP detections; CONSOLE patch before A1 (§12) |
| D1 | Unbounded hot retention | 7 d / 2 GiB budget; verified-archive purge with `sink.lagging_range` and archive replay; A-C12 (§8.3) |
| D2 | Mermaid semicolon | Replaced with commas (§11) |

## Changelog R1 → R2 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Manifest gating changed legacy behaviour; not atomic | Declarations are inert; platform activation per action with preview, §11.2 refusal, attestation, revision bump, ≤ 300 s token drain and rollback (§0, §2.1); one ordinary projection incl. facts/`pathCeiling` (§0, A-C1) |
| N2 | Consume lacked the requester session | Stored `(sub, sid, client, audience)` binding; consume requires a current token for the same `sid` (§4.2, §5.2) |
| N3 | Tightening did not invalidate | Every decision-relevant change bumps app-wide generation; consume checks current policy quorum (§2, §5.2) |
| N4 | Lock contention | Expensive work outside the lock; admission caps, `lock_timeout`, separate pool; A-C11 gate (§5.2) |
| N5 | Vote drift and approved expiry | Lost counted voter → `invalidated`; votes immutable; `approved → expired/invalidated`; worker covers approved rows (§5.1–5.3) |
| N6 | Passkey plugin is not step-up | Custom WebAuthn ceremony via `@simplewebauthn/server`, decision-bound challenge row, plugin used for credential storage only, native sign-in disabled, enrolment rule (§7) |
| N7 | Approver role vs catalog seed | Separate `PLATFORM_VOTING` set; catalog seeded from all code permissions; CONSOLE §0 / CONTRACT §3.6 amended (§6) |
| N8 | Durability across promotion | Counter + unique seq on primary, CAS cursors, epoch fence and restore procedure; Multi-AZ a prod prerequisite (§8.1) |
| N9 | OTLP partial success | Body parsed; only full acceptance advances; partial holds + reconciliation (§8.3) |
| N10 | Diagram order | Reserve/check/stage → consume → commit → outcome (§11) |
| R1-1 | §11.2 for all-gated users | Activation refuses unless an ordinary non-effect grant exists (§2.1) |
| R1-3 | Loosening by machine | Loosening needs platform step-up; new eligibility writers join `acl_revision` (§2, §5.2) |
| R1-7 | Outcome monotonicity, reconciliation | Monotonic outcome; lost-response reconciliation rules (§4.2, §4.3) |
| R1-9 | Voter checks | Direct `member` check; write-time path for history; `auth:approvals:read` placement (§6) |
| R1-12 | Detection sources | Refresh reuse deferred (no observer on the pinned provider); pre-dispatch failures from limiter log; runtime grants narrowed (§8.4) |
| R1-13 | MCP precedence | Explicit precedence table, MCP.md amendments named (§9) |

## Changelog R0 → R1 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| 1 | Request grant became write grant | Gated permissions stripped everywhere unconditionally; approval-eligibility mode only on approvals endpoints; activation needs an attested enforcement record (§0, §2) |
| 2 | Receipt/preview binding | Versioned JCS envelope with target, expected version, operation; app-derived preview; consume matches request_key + digest (§4.1) |
| 3 | Offline receipt vs revocation; ungate | Offline receipt **removed**; live single-use consume with full rechecks under `acl_revision`; generation fencing (§5.2) |
| 4 | Step-up | Passkey assertion bound to approval/digest/revision/session for every voter; Authentik freshness not accepted (§7) |
| 5 | Requester kinds | A2 is user-only with machine + user token; no service fallback; idempotency scoped to requester + org with 409 on change (§3, §4.2) |
| 6 | xmin cursor | Post-commit sequencer; contiguous-prefix ack (§8.1) |
| 7 | Crash/outcome | Consume is the single-use gate; app transaction obligations; `outcome_unknown` deadline; idempotent reports (§4.3, §5.1) |
| 8 | Receipt profile not wired | No new token type; consume is a plain authenticated API call (§4.2) |
| 9 | Voter/visibility matrix | §6 matrix; `platform_approver` excluded from the owner union; bucket provenance |
| 10 | Cost claims | Token/decision paths provably unchanged (§1); worker bounded with advisory lock + wake + recovery scan (§5.3) |
| 11 | Outbox recipients/semantics | Event classes + recipients; stdout best-effort; durable ack rules; out-of-band watchdog (§8.2–8.3) |
| 12 | Semantic audit sources | Named source per detection; "usual hours" deferred; CONSOLE §4 backfill/PII retained (§8.4) |
| 13 | Two MCP contracts | §9: shared store, MCP precedence, no consume path for MCP |
| 14 | Gates | Control-by-control runtime proofs (§11, §12) |
| 15 | DFD/join map | Redrawn with trust zones, step-up, sequencer; join map extended (§11) |

## Glossary
- **Gated action**: an app permission matching the legacy floor regex, or declared with `approval` and activated by a platform admin. It never authorizes anything by itself.
- **Activation**: the per-action migration that makes a declared gated action take effect (§2.1).
- **Approval-eligibility mode**: the ACL evaluator mode, used only by approvals endpoints, that includes gated permissions.
- **Requester**: who asks — a user (A2) or an agent (A3).
- **Bucket**: the voter group a vote counts toward: `org` or `platform`.
- **Quorum**: distinct eligible human votes needed: 1 for `change`, 2 for `destructive`, per bucket.
- **Intent**: the app's frozen, fully resolved change; it stays in the app.
- **Digest**: SHA-256 of the versioned intent envelope; binds votes and consume to exact content.
- **Consume**: the live, single-use call that authorizes the effect, made between staging and commit with a token for the requester's original session.
- **Generation**: per (app, permission) a policy counter for each org plus an app-wide one, and per (app, org) an opt-in counter; a request stores the values it was created under, and any decision-relevant change bumps one, killing outstanding approvals.
- **Step-up**: a user-verified passkey assertion over a server challenge bound to one purpose, subject, payload and revision.
- **Outbox**: events written in the same transaction as the change; the **sequencer** assigns the post-commit delivery sequence, which is also the archive sequence.
- **Epoch**: an identifier for one database history, held outside the database; rotated on restore or promotion, and it fences every restored actionable approval.
- **Conformance kit**: the auth-provided TS/Go test suite an app runs on its deployed revision to prove every effect path requires consume.
- **Sink**: a pluggable audit destination (stdout, OTLP, webhook).
