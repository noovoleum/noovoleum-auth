# noovoleum-auth approvals and audit (contract v1.1 addition, DRAFT R3)

Status: design, not implemented. Builds on CONTRACT.md R1.8 and CONSOLE.md R1.4. Nothing changes for
existing permissions, tokens, `/v1/decisions` answers or SDK checks **until a platform admin activates
a gated action** (§2.1), and activation is a deliberate, reviewed migration of that one action.
`contract/MCP.md` (branch `design/mcp`) keeps its gateway, encryption, claim and execution rules for
agent tool calls; §9 fixes how MCP approvals share this store. Reviews: `contract/review/R-approvals-r0.md`
(BLOCK 6/8/1), `R-approvals-r1.md` (BLOCK, 5/4/1 new), `R-approvals-r2.md` (BLOCK, 16 partial, 0/1/1
new); disposition in the changelogs.

Owner decisions (2026-11-19, binding):
- **O1.** One approvals inbox for application business changes **and** agent tool calls. An agent is
  another kind of requester.
- **O2.** Opt-in and cheap. Nothing costs anything until a deployment, an app and an org turn it on.
- **O3.** Audit sinks are pluggable. Auth keeps its own audit trail and some security monitoring visible
  in the console. It feeds an external SIEM and does not replace one.

## 0. The model in one paragraph
A gated action is an app permission that needs approval. **An active gated permission never appears in
any ordinary projection**: access-token `orgs`, `/v1/me/orgs`, `/v1/orgs/{id}` facts (`pathCeiling`
included), `/v1/decisions` allows or the authorization feed. All of these share one ordinary projection
function, so they cannot disagree. The legacy `approvalOwnedWrite` regex stays as a permanent floor (as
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
- **A declaration is inert.** Old auth pods ignore it: support for the field ships to every replica
  before any app sends it, and normalization accepts it from then on. A declared action keeps its
  current behaviour until it is activated.
- **Every decision-relevant change bumps the generation.** That means any change to risk, approver
  scope (for example `both → org`), quorum, retire/restore or activation of a gated action, tightening
  as well as loosening. The generation is bumped for that `(app, permission)` app-wide, under
  `acl_revision`. Outstanding requests carry the generation pair they were created under (§5.1), so
  they are dead at once; the worker later marks them `invalidated` in batches. A stricter rule
  therefore never inherits an approval granted under a weaker one.
- **Loosening needs a human.** An app's machine credential can add gating or raise risk. Lowering risk,
  widening the approver scope, ungating or retiring a gated action is applied only when a platform
  admin confirms it with a step-up proof bound to that exact change (§7). Until then the manifest write
  is stored as pending and the old rule stays in force.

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
   `acl_permission` (the ordinary catalog) into `acl_gated_permission`, and bumps the revision so the
   authorization feed invalidates SDK caches. Older auth binaries now see it as unregistered and drop
   it from every projection. They also reject manifests carrying the `approval` field, so they cannot
   re-register it. Role grants of the permission stay stored but inert in the ordinary projection.
   Existing access tokens keep it until they expire, at most `ACCESS_TOKEN_TTL` (300 s); the evidenced
   app revision already refuses the direct path during that window.
5. **Deactivation** is a separate, stepped-up policy change, not a deploy rollback. It bumps the
   generation and moves the permission back into the catalog. Rolling auth back to an older binary never
   deactivates anything.
Orgs that never opt in (§2.2) lose the direct write once the action is active. The preview shows which
orgs those are, and the activation record says the loss was deliberate.

### 2.2 Org opt-in
Per `(app, org)`, set by a platform admin with a step-up proof bound to that change:
`approvals.enabled`. Turning it off bumps the generation for that org. Vote and consume recheck the
live opt-in.

### 2.3 Machine credential
Enabling approvals for an app (console page 7 or `cli app approvals-enable <app>`, platform step-up)
links that app's client, and only that client, to the resource `{origin}/v1/approvals` with the
`client_credentials` scope `approvals`. Default deny: no other client gets it, and user-flow grants
never include it (added to the guards' audience exclusion list). Every approvals machine route checks,
live, that the token's client is still enabled and still linked to that resource and scope, and that
it is the client bound to the app. The routes exist on the canonical host only, never under a service
alias. The TS and Go SDKs request this audience and scope for approvals calls only.

## 3. Requesters (O1)
| Kind | Phase | Submit credentials | Identity recorded |
|---|---|---|---|
| `user` | A2 | The app's machine token (aud `{origin}/v1/approvals`, scope `approvals`) **and** the user's current access token issued to that same client, with a live `sid` (same checks as `/v1/decisions`, `server/main.ts`). | `user_id` from the verified user token. |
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
| `POST /v1/approvals` `{org, permission, user_token, request_key, digest, preview, expires_in?}` | Auth verifies the user token exactly as `/v1/decisions` does (`azp` = this client, exact app audience, live `sid` owned by `sub`) and stores the immutable binding `(sub, sid, client_id, audience)`. It never stores the token. Then it checks: the action is active and approvals are enabled for (app, org); the user holds the permission **now** in the target org in approval-eligibility mode (path, ceiling, catalog, org status, CONTRACT §3.5 org-access revocation). Idempotency key `(client_id, sub, org, request_key)` with the digest as fingerprint. A replay returns the stored request only if the full stored binding, `sid` included, matches; a different session gets 409 `different_session`, and a different digest gets 409. `expires_in` 5–1440 min, default 60. |
| `GET /v1/approvals/{id}` | Submitting client only, authenticated before any lookup. Status, votes count, `expires_at`. |
| `POST /v1/approvals/{id}/cancel` | Submitting client, while pending, with a current user token matching the full stored binding. |
| `POST /v1/approvals/{id}/consume` `{digest, request_key, user_token}` | **The effect gate.** The machine token's client must equal the row's client. `user_token` must match the full stored tuple `(sub, sid, client_id, audience)`; a refresh of the original session is fine, a different session is not. §5.2. 200 `{approval_id, digest, org, permission, consumed_at}` exactly once; afterwards 409 `already_consumed`. If the requester's session has ended, consume fails and a new request is needed: approvals do not outlive the requester's login. |
| `POST /v1/approvals/{id}/outcome` `{result: applied\|not_applied\|unknown, code?}` | Submitting client, after consume. This is the app's own evidence, never an end-user action. Transitions are monotonic: `unknown` may become `applied` or `not_applied` (audited); a known result never changes, and a repeat of it is idempotent. |
Every human-facing operation the app proxies (status, cancel, retry) must reauthorize its own end user
against the request's requester and org before calling auth, because these routes authenticate the
app's client and not the person.

### 4.3 Applying (app obligations)
Order inside one local database transaction:
1. **Reserve and check.** Insert `(issuer, approval_id)` into a unique applied-approvals table, check the
   target still matches `expected_version`, check that the frozen `operation@revision` is the handler
   revision now deployed, recompute the digest from the stored intent, and stage the change. Nothing
   may leave the app at this step (no external calls). If the handler revision changed, report
   `not_applied` and ask again; an approval never runs under different code than the one it froze.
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
approval automatically.** After an app-side restore, the app reports every approval it consumed in the
lost window as `unknown` and reconciles before retrying.

## 5. Store, locking, expiry
### 5.1 Tables (migration-owned; runtime gets INSERT/SELECT only on votes and audit, plus the minimum UPDATE on requests)
```
approval_request(id, kind, app, client_id, audience, org_id, org_path, permission, risk, approver_scope,
  required_votes, org_generation, app_generation, epoch, requester_id, requester_sid, on_behalf_of,
  request_key, digest, status, revision, created_at, expires_at, decided_at, consumed_at, outcome,
  outcome_at, mcp_call_id)
  unique(client_id, requester_id, org_id, request_key)
approval_preview(approval_id, preview, reason_texts, purge_after)   -- erasable; purged by the worker, never copied
approval_vote(approval_id, voter_id, bucket, decision, digest, revision, stepup_id, at)
  unique(approval_id, voter_id)   -- append-only trigger (as audit_event)
approval_generation(app, permission, org_id, generation)   -- org_id '*' = the app-wide row
acl_gated_permission(app, resource, action, activated_at, evidence)   -- activated actions, outside the ordinary catalog
```
Status: `pending → approved | denied | expired | cancelled | invalidated`;
`approved → consumed | expired | invalidated`; `consumed → applied | not_applied | outcome_unknown`.
`outcome_unknown` is set when no report arrives within 24 h of consume. `org_path` is stored at write
time for audit scoping. Vote reasons live in `approval_preview`, so they are erasable.

### 5.2 One lock order, live rechecks
Every write that can change eligibility already takes `acl_revision` (`server/engine-store.ts`). Each
new eligibility writer joins that list: activation, opt-in, generation bumps, platform role
assignments, and the CONTRACT §3.5 org-access revocation record (which the approval-eligibility
evaluator reads). The approval paths take the **same lock, in this order: `acl_revision` → request
row → votes**, then read `clock_timestamp()` after acquiring them for every deadline check. Signature
verification and other expensive work happen **before** taking the lock; only mutable state is
rechecked under it, and no network call is made while holding it. Under that lock:
- **Vote:** the voter is eligible now (§6), the step-up proof is valid (§7), the opt-in is still on, the
  request's generation pair and epoch are current, and the digest and revision match. One deny ends the
  request.
- **Quorum vote:** additionally re-evaluates every counted voter's current eligibility and the
  requester's current permission. **If any counted voter has lost eligibility, the request becomes
  `invalidated`.** Votes are never deleted or ignored, and a fresh request collects fresh votes.
- **Consume:** the request is `approved` and not expired. Its `(org_generation, app_generation)` equals
  the current pair and its `epoch` is the current one. The opt-in is still on. The stored
  `(sub, sid, client_id, audience)` binding is live and the presented token matches it. The requester
  still holds the permission in approval-eligibility mode. Every counted voter is still eligible
  (otherwise `invalidated`). The client is still bound, enabled and linked (§2.3). The current policy's
  quorum and buckets are met by the recorded votes, and the digest and `request_key` match. Then it
  sets `consumed` atomically.
A generation bump (§2) is a single-row update, so it never fans out under the lock. Stale rows are dead
immediately because vote and consume compare generations; the worker marks them `invalidated` later in
bounded batches. Re-enabling never revives them. Revocation before consume wins. A committed consume does
not undo an effect already in flight; this is the residual boundary.

**Admission control and lock budget.**
- Concurrency: approval transactions are capped at 4 per pod and 16 cluster-wide, using an
  advisory-lock semaphore.
- Lock time: each sets `lock_timeout = 2s` (waiting) and `statement_timeout = 250ms` plus
  `transaction_timeout = 500ms` (holding). On timeout it fails with 503 and holds nothing.
- Quorum is capped at 4 votes, so a quorum recheck is at most 5 eligibility evaluations.
- Connections: approvals use their own pool of 2. The main pool stays reserved for login and the
  authorization feed.
- **C11 pass bounds:** `acl_revision` held by approval transactions p99 < 50 ms and max < 500 ms;
  revocation-to-feed delay p95 < 2 s; sign-in and token p95 within 10 % of the disabled baseline.

### 5.3 Deadline worker
One worker, run when `APPROVALS` is set. It holds a Postgres advisory lock, so any replica can run it but
only one does at a time.
- **Wake-ups.** It sleeps until the earliest due time, found from partial indexes on each state's due
  column (`expires_at` where pending or approved, `consumed_at` where consumed, `purge_after` on
  previews). A `pg_notify` on insert or generation bump, or a 5-minute recovery scan, also wakes it.
  With nothing due it does no work.
- **Each pass** takes at most 100 rows by `(due_at, id)` from those indexes. It moves them with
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
| Vote, bucket `org` | An active human with a live, non-impersonated session who is a **direct member** of the target org with builtin role `owner` or `admin` (checked on `member`, not inferred from ACL output). They must also hold the gated permission there in approval-eligibility mode. Templates and delegated roles do not count. |
| Vote, bucket `platform` | Directly assigned platform-org role **`platform_approver`** (permission `auth:approvals:decide`), plus the platform org's live ceiling allowing it, a human non-impersonated session, and step-up. **Owners do not inherit it.** In code: `PLATFORM_ROLES` gains a separate `PLATFORM_VOTING` set excluded from the `platform_owner` union. The **catalog seed** is the union of *all* code-defined permissions (`PLATFORM_ROLES` ∪ `PLATFORM_VOTING`), not the owner list, so the permission exists and can be ceilinged. Assignment needs `auth:platform.staff:manage` + a step-up proof bound to that assignment (§7) and no self-assignment, with no exception for the host CLI (`cli member` refuses `platform_approver`); CONSOLE §0 and CONTRACT §3.6 are amended: "owner has every management permission; named voting roles are assigned, not inherited". |
| `both` | At least two distinct people, one counted in each bucket; `destructive` needs 2 in each. One person never fills two slots. |
| Never votes | The requester, the delegated human, or the agent's owner on their own agent's request. |
| See queue and detail | Eligible voters for that request (current path); the requester (own requests, read-only); direct owners/admins of the target org (metadata + preview); `auth:approvals:read`, held by `platform_auditor` and above (metadata only, **no preview**). Every list, count, badge and detail query applies the same row predicate; anything else returns 404. |
| History and audit | By **write-time** `org_path` (CONSOLE page 9), so a re-parent never grants access to earlier history. Previews and reasons are purged at `purge_after` (30 days) and are never copied into audit or the outbox. |
If no eligible voter exists in a bucket, the request stays pending until it expires, and the detail page
says so. There is no fallback to self-approval or emergency approval.

## 7. Step-up (votes and sensitive configuration)
**Ceremony.** A custom WebAuthn ceremony is used. It is not Better Auth's passkey sign-in, which
generates its own challenge, sets `requireUserVerification: false` and creates a session.
- `@better-auth/passkey@1.7.15` (it matches the core pin) is used **only** to store credentials. Only
  its registration routes are mounted; its sign-in route is in `disabledPaths`.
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
  | `opt_in`, `opt_out` | `(app, org)` | the JCS change | the current opt-in generation |
  | `assign_role`, `revoke_role` | `(assignee, role)` | the JCS change | the current member row version |
  | `enrol` | the account being given an enrolment code | the code's digest | the account's passkey count |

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
for that account.

**Not accepted:** Authentik login freshness, `auth_time`, a TOTP code alone, remembered devices and
refreshed sessions. The routes stay disabled until real-browser negatives pass:
- UV false;
- cross-decision, cross-purpose, cross-challenge and cross-session replay;
- a proof for one config change presented for another;
- stale challenge and a replay race;
- an impersonated session;
- enrolment without a code, with an expired code, or by a different account;
- the disabled native passkey sign-in route.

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
and their lease token, so a stale lease holder is refused. They ack only a contiguous prefix. Rollbacks
publish nothing; a sequencer crash leaves rows unsequenced until the next run. Delivery IDs (`event_id`)
stay stable across retries.

**This `seq` is the CONSOLE §4.3 sequence.** CONSOLE §4.3 is amended: the age-based rule ("rows older than
5 minutes, in id order") is replaced by this commit-safe sequencer, and the hourly checkpoint covers
`(epoch, seq range, row digest root)`.

**Database history boundary.** Ordering and the single-use consume (§5.2) are only as durable as the
database history.
- QA today is a single RDS instance (`nexus-qa-v2`, not Multi-AZ). Its async read replica is never
  promoted automatically.
- Any restore or promotion is treated as a **possible history loss**. Recovery runs in this order:
  1. **Fence.** Auth starts in recovery mode: approvals, consume, vote and all consumers are off. A new
     `epoch` is written to OpenBao, outside the database, and every lease from the old epoch is void.
  2. **Fence every actionable approval.** Every restored request in `pending`, `approved` or `consumed`
     gets the new epoch mismatch, so vote and consume refuse it. The worker moves pending and approved
     rows to `invalidated` and consumed rows to `outcome_unknown`. Nothing restored can reach quorum or
     consume again; a fresh request is needed.
  3. **Find the common prefix.** The latest archived checkpoint is compared with the restored rows for
     the same `seq` range (same row digests). The new epoch's sequence starts after the last verified
     common `seq`. Anything after that point that sinks had already received is reported as a gap and
     replayed from the archive. It is never silently renumbered.
  4. **Reconcile.** Apps reconcile consumed approvals from the lost window against their own effect
     records (§4.3), then the operator reopens.
- Cursors carry the epoch, so a cursor from the old history is never reused against a new one.
- Transparent failover needs synchronous replication with old-primary fencing (Multi-AZ). That is a
  production prerequisite before approvals go live there.

### 8.2 Event classes and recipients
| Class | Recipients | Rule |
|---|---|---|
| `contract` (CONTRACT §9 types) | App webhook endpoints | CONTRACT §9 unchanged: signing, `schema`, `subject_version`, the org/app projection, and recipients re-checked at delivery time. |
| `approval` | The submitting app's endpoint; the target org's approved notification bridge | Allowlisted data only: `{approval_id, org_id, app, permission, risk, status, expires_at, url}`. Never preview, digest, reason or token. Signed and bounded like CONTRACT §9 (±5 min window, retries stop after 72 h). At **delivery** time the recipient must still be authorized: an app endpoint must still be bound to that app; a bridge must still be approved **for that target org**; the org must still be opted in and still on the event's path. Otherwise the event is dropped for that recipient and audited. |
| `audit` | Audit sinks only | Ids, codes and write-time `org_path`. PII lives in a separate erasable table, joined only for authorized viewers (CONSOLE §4.4). |
Each recipient (app endpoint, bridge, sink) has its own checkpoint, lease and retry state. A dropped or
exhausted delivery advances only that recipient's contiguous checkpoint, with an audit record. It never
affects another recipient.

### 8.3 Pluggable sinks (O3)
`AUDIT_SINKS` is a comma list. Each sink has its own cursor, lease and dead-letter count.
| Sink | Guarantee |
|---|---|
| `stdout` (default) | Best-effort JSON-lines mirror into the cluster log pipeline. It acks on write and is **not** durable delivery. |
| `otlp` | OTLP/HTTP logs to a collector (Maple/ClickStack or a SIEM's OTel endpoint). The response body is parsed: <ul><li>200 with no `partialSuccess`, or with `rejectedLogRecords = 0` (a warning), counts as accepted and advances the cursor.</li><li>429, 502, 503 and 504 (the OTLP retryable set) and transport errors retry the same batch with backoff. Every other 4xx/5xx is permanent.</li><li>A partial or permanent rejection is persisted as a **hold** row (range, reason). It survives worker takeover and raises an out-of-band alert. The batch is not resent, because the collector has no deduplication, and the cursor moves only after an operator records an audited `sink.reconciled` event for the range.</li></ul> A collector ACK means the hop accepted the batch, **not** that the data is persisted downstream, unless the chosen collector is configured with a persistent queue (write-ahead log) before it ACKs. The sink's System-page row shows which it is. |
| `webhook` | CONTRACT §9-signed POST for SIEMs that ingest webhooks. |
Lag over 10 minutes or a stopped sink is detected by the out-of-band watchdog (CONSOLE §4.4), not by the
failing sink. A new sink starts from the current verified checkpoint unless an operator chooses an
earlier one.

**Retention on the primary is bounded.** Hot outbox rows are kept while any durable sink still needs them,
**up to a budget of 7 days or 2 GiB, whichever comes first**. At 50 % of the budget the watchdog alerts.
At the budget limit, rows are purged from the primary only if all of these hold:
1. they are covered by a verified R2 archive (readback checksum, CONSOLE §4.4);
2. no legal hold applies;
3. an audited `sink.lagging_range` event names the sink and the `(epoch, seq)` range it has not
   received.
That sink later catches up by replaying from the R2 archive. Its cursor is never advanced silently. If
archiving itself has failed, nothing is purged and the alert escalates; auth keeps serving, because the
budget is sized well below the database's free space. Login and token issuance never wait on a sink.

### 8.4 Audit page and detections
The audit page is CONSOLE page 9, built on `audit_event` plus semantic events. `acl_audit` is migrated
per CONSOLE §4.4: each legacy row is normalized to ids-only, with PII moved to the erasable table and
`detail` reduced to the per-event allowlist (raw manifests become their digest). The migration is
verified by count, a hash over the normalized rows, a sanitization scan (no email, name, IP or raw
manifest in any normalized row) and archive readback. Only then is the legacy table dropped. Exports
follow CONSOLE §4.4 (scope frozen to the caller, audited, CSV-escaped, holds respected). Each detection
is emitted from a named source:
| Detection | Source |
|---|---|
| Failed sign-in burst (per account, per client IP) | A Better Auth `after` hook on handled sign-in failures writes `auth.login.failed`. Rejections that happen before dispatch (rate limit, malformed request) have no observer on the pinned stack, so they are **deferred** too. Client IP is used only where `CLIENT_IP_HEADER` is configured and the ingress check of §12 A1 passed. |
| Refresh-token reuse | **Deferred.** The pinned oauth-provider returns the same `invalid_grant` for terminal reuse as for other failures and exposes no callback. It needs an upstream hook or an observer at that branch before it can ship. |
| Platform role granted / ceiling widened | `member` role diff in the guarded write path; `setCeiling` before/after diff |
| Approval abuse: request volume per requester, resubmission after deny | Approval submit path |
| Sink lag / stopped | Watchdog |
Each detection is a bounded indexed query run once a minute, with deduplicated `security.alert` events.
People are notified through email and Discord. Detecting decisions made outside a voter's usual hours
is deferred until there is data to define "usual hours". New tables join the `requireRestrictedRole`
ownership check. The runtime role gets INSERT/SELECT only on audit, vote and outbox tables; UPDATE is
granted only on the exact columns the sequencer and cursors write.

### 8.5 A1 cost budget
- Per audited write: one extra `event_outbox` insert in the same transaction.
- Sequencer: one transaction per second while rows are waiting, otherwise idle.
- Each durable sink: one HTTP batch per second while there is lag.
- `stdout`: one log line per event.
Release thresholds, measured before A1 is enabled on QA:
- p95 sign-in and token latency within 10 % of the disabled baseline;
- `/v1/decisions` p95 unchanged;
- no pool waits at 10 sign-ins per second with the sequencer running.

## 9. MCP approvals on the same store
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
| # | Control | Enforced at | Proof (A2 gate) |
|---|---|---|---|
| C1 | Active gated permissions absent from every ordinary projection (tokens, facts, decisions, feed) | one ordinary projection function | Old TS/Go SDKs, retained JWTs, stale caches, subtree facts, mixed auth versions, an all-gated user through authorize/exchange/refresh |
| C2 | Requester holds the permission now; consume presents a token for the stored `sid` | submit, consume | Logout, revoked membership, ceiling, session or client negatives; different-session token refused |
| C3 | Distinct humans; requester/delegate excluded; bucket provenance | vote, quorum | Self-vote, dual-bucket, ownership-only negatives |
| C4 | Passkey assertion bound to approval/digest/revision/session | vote | Replay, stale, wrong-session, impersonation negatives |
| C5 | Single-use live consume with generation, voter and requester rechecks | consume | Parallel consume on 2 replicas → exactly one 200 |
| C6 | App applies in one transaction with applied-approvals, version and handler-revision check; refuses without consume | app + conformance kit | Conformance kit run on the **actual deployed app revision** (§2.1): direct grant in token/cache still refused, crash points, stale version, lost consume response, lost commit ACK |
| C7 | Every decision-relevant change (tighten or loosen, scope change, activation, opt-out) invalidates pending and approved; no revival; flag-off and older binaries never reopen an active action | generation pair, catalog move | Raise risk while approved; `both → org` while approved; disable while pending and approved; loosening without a bound proof refused; flag off and old binary after activation |
| C8 | State change + audit + outbox in one transaction; votes append-only | DB triggers, grants | Rollback proof; runtime role cannot UPDATE votes or audit |
| C9 | Outbox commit-ordered; ack only a contiguous prefix; lease-fenced cursors; epoch fence and common-prefix recovery | sequencer, recovery mode | Inverted-XID test on PG 18, two writers, sequencer death before/after commit, stale lease holder, an actual restore: restored pending/approved/consumed rows all fenced, gap reported, archive replay |
| C10 | Outbox carries allowlisted fields only | producers | Schema test: no preview, digest, reason or token in any class |
| C11 | Bounded approval transactions never starve sign-in | admission control, timeouts | §5.2 pass bounds under sustained approvals + a conflicting writer on a second replica |
| C12 | Bounded hot retention; stalled sink never fills the primary | retention budget | Stalled sink past the budget: verified-archive purge with `sink.lagging_range`, later archive replay; archive failure → no purge, escalation |

Join map: `approval_request.id` ↔ `approval_vote.approval_id` ↔ `event_outbox.subject = approval:{id}` ↔
`audit_event.row_id` · `approval_request.(client_id, requester_id, org_id, request_key)` ↔ the app's
intent record ↔ the app's applied-approvals `(issuer, approval_id)` · `approval_vote.stepup_id` ↔ the
challenge row `(purpose, subject)` · `approval_request.(org_generation, app_generation)` ↔
`approval_generation` · `approval_request.epoch` ↔ OpenBao epoch ↔ sink cursor `(epoch, seq)` ↔
archive checkpoint `(epoch, seq range)` · `mcp_call_id` ↔ `mcp_call.id` (MCP.md) · activation ↔
`acl_gated_permission.evidence` (conformance run + app revision SHA).

## 12. Delivery plan and gates
| Phase | Scope | Release-blocking evidence |
|---|---|---|
| A0 | Client-IP rate limit (**shipped**: PR #32 + infra #45; live probe showed the external bucket at 429 while an in-cluster call still got 401, which proves separate buckets, not spoof resistance). Owner `platform_owner` + platform ceiling on QA. | Live `/v1/me` `platformAdmin: true`; `/v1/audit` 200 |
| A1 | Outbox + sequencer, `stdout`/`otlp` sinks, semantic events, Audit page, detections. Normative CONSOLE §4.3/§4.4 patch lands first. | C8–C10 and C12 on real PG with 2 auth replicas; §8.5 thresholds; `acl_audit` migration verification; sink outage, partial OTLP and restart replay. **Ingress check before any IP-based detection:** the auth Service has no external exposure (ClusterIP only, no LoadBalancer or NodePort, no other Ingress), a request with a forged `cf-connecting-ip` sent from inside the cluster to the Service is keyed as `no-trusted-ip`, and one sent through the tunnel is keyed by Cloudflare's value |
| A2 | Approvals for `user` requesters: manifest field (all replicas first), tables, API, passkey step-up, console inbox/detail, activation flow, machine credential linking, SDK digest helpers + TS/Go vectors, consume conformance kit, reference app | Mockups approved by the owner; C1–C7 and C11 runtime proofs on pinned SHA; normative CONTRACT/CONSOLE patch + route inventory diff; off-by-default and rollback tested |
| A3 | `agent` requesters via MCP (§9) | MCP.md §9 gates |
All runtime gates stay open until evidence exists for the exact SHA.

## 13. Not in scope
Auth never executes or stores the full business change, never runs multi-step workflows, has no
`service` requesters in this revision, and is not a general-purpose SIEM (no ingestion from other
systems, no user-defined rules).

## Changelog R2 → R3 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Cutover enforcement | Conformance kit on the deployed app revision recorded as activation evidence; preconditions rechecked under the fence; activation **moves** the permission out of the ordinary catalog, so flag-off and older binaries deny; deactivation is a separate stepped-up change (§1, §2.1, C6, C7) |
| N3 | Single generation vs two rows; handler revision | Generation pair stored and compared; scope relaxations count; handler revision checked at apply (§2, §4.3, §5.1, §5.2) |
| N4 | Lock hold time | `statement_timeout`/`transaction_timeout`, quorum cap 4, single-row bumps with batch invalidation, C11 pass bounds (§5.2) |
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
| D1 | Unbounded hot retention | 7 d / 2 GiB budget; verified-archive purge with `sink.lagging_range` and archive replay; C12 (§8.3) |
| D2 | Mermaid semicolon | Replaced with commas (§11) |

## Changelog R1 → R2 (review disposition)
| # | Finding | Disposition |
|---|---|---|
| N1 | Manifest gating changed legacy behaviour; not atomic | Declarations are inert; platform activation per action with preview, §11.2 refusal, attestation, revision bump, ≤ 300 s token drain and rollback (§0, §2.1); one ordinary projection incl. facts/`pathCeiling` (§0, C1) |
| N2 | Consume lacked the requester session | Stored `(sub, sid, client, audience)` binding; consume requires a current token for the same `sid` (§4.2, §5.2) |
| N3 | Tightening did not invalidate | Every decision-relevant change bumps app-wide generation; consume checks current policy quorum (§2, §5.2) |
| N4 | Lock contention | Expensive work outside the lock; admission caps, `lock_timeout`, separate pool; C11 gate (§5.2) |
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
- **Generation**: per (app, permission) a counter for each org plus an app-wide one; a request stores the pair it was created under, and any decision-relevant change bumps one, killing outstanding approvals.
- **Step-up**: a user-verified passkey assertion over a server challenge bound to one purpose, subject, payload and revision.
- **Outbox**: events written in the same transaction as the change; the **sequencer** assigns the post-commit delivery sequence, which is also the archive sequence.
- **Epoch**: an identifier for one database history, held outside the database; rotated on restore or promotion, and it fences every restored actionable approval.
- **Conformance kit**: the auth-provided TS/Go test suite an app runs on its deployed revision to prove every effect path requires consume.
- **Sink**: a pluggable audit destination (stdout, OTLP, webhook).
