# noovoleum-auth approvals and audit (contract v1.1 addition, DRAFT R1)

Status: design, not implemented. Builds on CONTRACT.md R1.8 and CONSOLE.md R1.4 **without changing the
meaning of any existing permission, token claim, `/v1/decisions` answer or SDK check**. `contract/MCP.md`
(branch `design/mcp`) keeps its gateway, encryption, claim and execution rules for agent tool calls; §9
fixes how MCP approvals share this store. R0 review: `contract/review/R-approvals-r0.md` (BLOCK, 6/8/1);
disposition in the changelog.

Owner decisions (2026-11-19, binding):
- **O1.** One approvals inbox for application business changes **and** agent tool calls. An agent is
  another kind of requester.
- **O2.** Opt-in and cheap. Nothing costs anything until a deployment, an app and an org turn it on.
- **O3.** Audit sinks are pluggable. Auth keeps its own audit trail and some security monitoring visible
  in the console. It feeds an external SIEM and does not replace one.

## 0. The model in one paragraph
A gated action is an app permission the app declares as needing approval. **Gated permissions never
appear in tokens, `/v1/me/orgs`, `/v1/orgs/{id}` facts or `/v1/decisions` allows, in any org, whether or
not approvals are on.** This is today's `approvalOwnedWrite` behaviour, now driven by an explicit
declaration as well as the legacy regex. So no consumer, old or new, can ever treat a gated permission as
authority to act. Only the approvals endpoints evaluate gated permissions, in an
**approval-eligibility** mode of the same ACL evaluator. The app freezes the change it wants and submits a
request. Humans decide in auth's inbox. Then, at the moment of the effect, the app makes one
**live, single-use consume** call that rechecks everything and returns the approved digest. No offline
receipt and no new token type exist.

## 1. Cost (O2)
| State | Cost |
|---|---|
| `APPROVALS` unset (default) | `/v1/approvals*` and `/approvals` return 404. No tables are read or written, no worker runs, no badge request is made. Token issuance and `/v1/decisions` are byte-for-byte today's code paths. |
| Enabled, app has no gated actions or org not opted in | Submit returns 403 `approvals_not_enabled` after reading only the manifest row and org setting. Nothing else changes. |
| Enabled and in use | Per request: 1 insert at submit, 1 insert per vote, 1 update at consume, 1 at outcome, each with its audit row. One deadline worker (§5.3). |
| Never affected | Token issuance, `/v1/decisions`, SDK caches and the authorization feed. Gated permissions are stripped there unconditionally (§0), so they need no per-org policy lookup. |
Auth stores an app-derived preview (≤ 4 KiB) and the digest. **The app keeps the full change.** Agent
calls pay MCP's encryption cost only when the MCP gateway is enabled.

## 2. Declaring gated actions (manifest, additive)
```json
{ "permissions": { "station": { "actions": ["read","update","delete"],
    "approval": { "update": { "risk": "change", "approver": "platform" },
                  "delete": { "risk": "destructive", "approver": "platform" } } } } }
```
- `risk`: `change` needs 1 human approval, `destructive` needs 2 distinct humans. Policy can raise a
  quorum, never lower it.
- `approver`: `org`, `platform` or `both` (§6).
- **Tighten-only.** A manifest may add gating or raise risk freely. Lowering risk or removing gating on
  an action with any non-terminal request needs `confirm_ungate`, applies a new **approval generation**
  for that action (§5.2) and is audited. The legacy `approvalOwnedWrite` regex stays as a floor: a
  regex-matched write remains gated even if the manifest omits it.
- **Activation is not a manifest flag.** An org's opt-in for an app (`approvals.enabled`, per app) can be
  set only by a platform admin with step-up, after the app's operator records that every effect path
  (UI, API, jobs, imports, old replicas) calls consume. That record is an audited attestation; auth
  cannot verify app internals and does not claim to (§10).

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
| `POST /v1/approvals` `{org, permission, user_token, request_key, digest, preview, expires_in?}` | Auth checks: approvals enabled for (app, org); permission declared gated; the user holds it **now** in the target org in approval-eligibility mode (path, ceiling, catalog, org status). Idempotency key `(client_id, user, org, request_key)` with the digest as fingerprint: same digest returns the stored request, a different digest returns 409. `expires_in` 5–1440 min, default 60. |
| `GET /v1/approvals/{id}` | Only the submitting client. Status, votes count, `expires_at`. No receipt. |
| `POST /v1/approvals/{id}/cancel` | Submitting client, while pending, with the same user's current token. |
| `POST /v1/approvals/{id}/consume` `{digest, request_key}` | **The effect gate.** §5.2. 200 `{approval_id, digest, org, permission, consumed_at}` exactly once; afterwards 409 `already_consumed`. |
| `POST /v1/approvals/{id}/outcome` `{result: applied\|not_applied\|unknown, code?}` | After consume. An identical repeat is idempotent; a different result is 409. A late correction from `unknown` is allowed and audited. |

### 4.3 Applying (app obligations)
1. In one local transaction: insert `(issuer, approval_id)` into a unique applied-approvals table, check
   the target still matches `expected_version`, apply the change and record the outcome. Call consume
   immediately before committing. If consume fails, roll back.
2. External effects (calls to another system): send with `approval_id` as the destination's dedup key,
   or persist one attempt and never resend automatically after an uncertain send. Report `unknown`
   honestly. **An uncertain outcome is never retried with a fresh approval automatically.**
3. If consume succeeded but the app crashed before committing, it reports `not_applied`. Getting the
   change done then needs a new request.

## 5. Store, locking, expiry
### 5.1 Tables (migration-owned; runtime gets INSERT/SELECT only on votes and audit, plus the minimum UPDATE on requests)
```
approval_request(id, kind, app, client_id, org_id, org_path, permission, risk, approver_scope,
  required_votes, generation, requester_id, on_behalf_of, request_key, digest, preview, preview_expires_at,
  status, revision, created_at, expires_at, decided_at, consumed_at, outcome, outcome_at, mcp_call_id)
  unique(client_id, requester_id, org_id, request_key)
approval_vote(approval_id, voter_id, bucket, decision, digest, revision, stepup_id, reason, at)
  unique(approval_id, voter_id)   -- append-only trigger (as audit_event)
approval_generation(app, permission, org_id, generation)   -- bumped on opt-out, ungate, risk lowering
```
Status: `pending → approved | denied | expired | cancelled | invalidated`;
`approved → consumed → applied | not_applied | outcome_unknown`. `outcome_unknown` is set when no report
arrives within 24 h of consume. `org_path` is stored at write time for audit scoping.

### 5.2 One lock order, live rechecks
Every write that can change eligibility already takes `acl_revision` (`server/engine-store.ts`). The
approval paths take the **same lock, in this order: `acl_revision` → request row → votes**, then read
`clock_timestamp()` after acquiring them for every deadline check. Under that lock:
- **Vote:** voter eligible now (§6), step-up proof valid (§7), digest and revision match. One deny ends
  the request.
- **Quorum vote:** additionally re-evaluates **every counted voter's** current eligibility and the
  requester's current permission. If any check fails, that vote is dropped and the request stays pending.
- **Consume:** request `approved`, not expired, `generation` equal to the current
  `approval_generation`, opt-in still on, requester still holds the permission in approval-eligibility
  mode with a live session, every counted voter still eligible, client still bound and enabled, and
  digest + `request_key` match. Then it sets `consumed` atomically.
Opt-out, ungate or risk lowering bumps `approval_generation` under the same lock and moves matching
pending or approved rows to `invalidated` in the same transaction. Re-enabling never revives them.
Revocation before consume wins. A committed consume does not undo an effect already in flight; this is
the residual boundary.

### 5.3 Deadline worker
One worker, run when `APPROVALS` is set. It holds a Postgres advisory lock, so any replica can run it but
only one does at a time. It sleeps until the earliest of `min(expires_at)` over pending rows, the 24 h
outcome deadline, a `pg_notify` wake on insert, or a 5-minute recovery scan. It moves due rows to
`expired` / `outcome_unknown` and writes their events. Reads never mutate (a GET shows `expires_at`
passed as expired without writing). Limits: 100 pending requests per (client, org), 4 KiB preview,
512-byte reason.

## 6. Who may see and decide
| Action | Who |
|---|---|
| Enable approvals for (app, org) | Platform: `auth:approvals:manage` (platform_owner / platform_security), step-up. |
| Submit | The user, through the app (§3), holding the gated permission in approval-eligibility mode. |
| Vote, bucket `org` | An active human with a live, non-impersonated session who holds builtin `owner` or `admin` in the **target org** and also holds the gated permission there in approval-eligibility mode. No templates or delegated roles. |
| Vote, bucket `platform` | Platform-org role **`platform_approver`**: permission `auth:approvals:decide`, assigned explicitly with step-up. It is **excluded** from the derived `platform_owner` union, so being an owner does not make anyone a voter. |
| `both` | At least two distinct people, one counted in each bucket; `destructive` needs 2 in each. One person never fills two slots. |
| Never votes | The requester, the delegated human, or the agent's owner on their own agent's request. |
| See queue and detail | Eligible voters for that request; the requester (own requests, read-only); target-org owners/admins (metadata + preview); `platform_auditor` / `auth:approvals:read` (metadata only, **no preview**). Every list, count, badge and detail query applies the same row predicate; anything else returns 404. |
| History and audit | By write-time `org_path` (CONSOLE page 9); previews expire with `preview_expires_at` (30 days) and are never copied into audit or the outbox. |
If no eligible voter exists in a bucket, the request stays pending until it expires, and the detail page
says so. There is no fallback to self-approval or emergency approval.

## 7. Step-up (voters)
Every vote requires a **user-verified passkey (WebAuthn) assertion** over a server challenge bound to
`(approval_id, digest, revision, session_id, nonce)`. The challenge is single-use and expires after 2
minutes. It is consumed in the vote transaction, rate-limited per user, and the request must pass the
Origin and `Sec-Fetch-Site` checks on the canonical host. The passkey is enrolled in noovoleum-auth
itself, through the Better Auth passkey plugin, by a signed-in user after a fresh full sign-in.
Authentik login freshness, `auth_time`, TOTP alone, remembered devices and refreshed sessions are **not**
accepted as step-up. This applies to staff and partners alike. The route stays disabled until browser
negatives pass: no passkey, wrong user or session, replayed challenge, stale challenge, impersonated
session.

## 8. Events, outbox and audit (A1, independent of approvals)
### 8.1 Commit-ordered outbox
`event_outbox(event_id uuid, seq bigint null, at, class, type, schema, subject, subject_version,
org_path, data)`. Producers insert with `seq` null, in the same transaction as the change. A
**sequencer** holds an advisory lock, selects committed rows `where seq is null order by at, event_id`,
and assigns `seq` from a counter in one transaction. Consumers read `seq > cursor` and ack only a
contiguous prefix. Because only committed rows ever receive a `seq`, and assignment is serialized, no
row can appear below an acked cursor. (R0 showed a cursor over a sequence-allocated id is unsafe;
CONSOLE §4.3's ordering note is amended accordingly.) Delivery IDs (`event_id`) stay stable across
retries.

### 8.2 Event classes and recipients
| Class | Recipients | Rule |
|---|---|---|
| `contract` (CONTRACT §9 types) | App webhook endpoints | CONTRACT §9 unchanged: signing, `schema`, `subject_version`, the org/app projection, and recipients re-checked at delivery time. |
| `approval` | The submitting app's endpoint; the target org's approved notification bridge | Allowlisted data only: `{approval_id, org_id, app, permission, risk, status, expires_at, url}`. Never preview, digest, reason or token. |
| `audit` | Audit sinks only | Ids, codes and write-time `org_path`. PII lives in a separate erasable table, joined only for authorized viewers (CONSOLE §4.4). |

### 8.3 Pluggable sinks (O3)
`AUDIT_SINKS` is a comma list. Each sink has its own cursor, lease and dead-letter count.
| Sink | Guarantee |
|---|---|
| `stdout` (default) | Best-effort JSON-lines mirror into the cluster log pipeline. It acks on write and is **not** durable delivery. |
| `otlp` | OTLP/HTTP logs to a collector (Maple/ClickStack or a SIEM's OTel endpoint). Ack = collector 2xx for the whole batch. A partial or failed batch retries with the same ids. |
| `webhook` | CONTRACT §9-signed POST for SIEMs that ingest webhooks. |
Lag over 10 minutes or a stopped sink is detected by the out-of-band watchdog (CONSOLE §4.4), not by the
failing sink. The outbox keeps rows until every durable sink has acked, up to the retention limit.
Login and token issuance never wait on a sink.

### 8.4 Audit page and detections
The audit page is CONSOLE page 9, built on `audit_event` plus semantic events. `acl_audit` is backfilled
with count + hash readback, then dropped (CONSOLE §4.4). Each detection is emitted from a named source:
| Detection | Source |
|---|---|
| Failed sign-in burst (per account, per client IP) | A Better Auth `after` hook on sign-in failure writes `auth.login.failed` (needs the client-IP fix, shipped in PR #32) |
| Refresh-token reuse (terminal, excluding the 10 s grace replay) | oauth-provider reuse branch → `auth.refresh.reused` |
| Platform role granted / ceiling widened | `member` role diff in the guarded write path; `setCeiling` before/after diff |
| Approval abuse: request volume per requester, resubmission after deny | Approval submit path |
| Sink lag / stopped | Watchdog |
Each detection is a bounded indexed query run once a minute, with deduplicated `security.alert` events.
People are notified through email and Discord. Detecting decisions made outside a voter's usual hours
is deferred until there is data to define "usual hours".

## 9. MCP approvals on the same store
An MCP approval is an `approval_request` with `kind = 'agent'` and `mcp_call_id` set. Its digest is
MCP's full-call digest. MCP's own rules take precedence for these rows: per-tool risk floors that cannot
be weakened (the app manifest field cannot lower them), an expiry of 5–60 minutes (15 by default),
target-org voters holding the exact tool permission, and lock order `call → acl_revision → request →
votes`. Readiness is set transactionally on the call. MCP rows **never** use `/consume`: execution goes
only through MCP's worker claim and exchange. The inbox, vote API, step-up (§7) and event classes are
shared. MCP.md is amended before A3 to reference this section.

## 10. Trust limits (stated, not solved)
Auth cannot check that an app's preview faithfully describes its change, or that an app actually calls
consume on every effect path. These rest on the app's attested implementation (§2 activation) and on its
own tests. A non-conforming app weakens approvals only for itself.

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
  A->>N: POST /consume {digest, request_key}
  N-->>A: 200 consumed (live rechecks passed)
  A->>A: same transaction: applied-approvals insert, version check, apply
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
| C1 | Gated permissions never in tokens, facts or decision allows | `orgAccess` filter, all modes except approval-eligibility | Old SDK + `/v1/decisions` negatives |
| C2 | Requester holds the permission now; user token bound to the same client with a live sid | submit, consume | Revoked membership, ceiling, session or client negatives |
| C3 | Distinct humans; requester/delegate excluded; bucket provenance | vote, quorum | Self-vote, dual-bucket, ownership-only negatives |
| C4 | Passkey assertion bound to approval/digest/revision/session | vote | Replay, stale, wrong-session, impersonation negatives |
| C5 | Single-use live consume with generation, voter and requester rechecks | consume | Parallel consume on 2 replicas → exactly one 200 |
| C6 | App applies in one transaction with applied-approvals + version check | app | Reference app test: crash points, stale version |
| C7 | Opt-out / ungate invalidate pending and approved; no revival | generation bump | Disable while pending and while approved |
| C8 | State change + audit + outbox in one transaction; votes append-only | DB triggers, grants | Rollback proof; runtime role cannot UPDATE votes or audit |
| C9 | Outbox commit-ordered; ack only a contiguous prefix | sequencer | Inverted-XID test on PG 16/18, two writers, restart |
| C10 | Outbox carries allowlisted fields only | producers | Schema test: no preview, digest, reason or token in any class |

Join map: `approval_request.id` ↔ `approval_vote.approval_id` ↔ `event_outbox.subject = approval:{id}` ↔
`audit_event.row_id` · `approval_request.(client_id, requester_id, org_id, request_key)` ↔ the app's
intent record ↔ the app's applied-approvals `(issuer, approval_id)` · `approval_vote.stepup_id` ↔ the
passkey challenge row · `approval_request.generation` ↔ `approval_generation` · `mcp_call_id` ↔
`mcp_call.id` (MCP.md) · sink cursor ↔ `event_outbox.seq`.

## 12. Delivery plan and gates
| Phase | Scope | Release-blocking evidence |
|---|---|---|
| A0 | Client-IP rate limit (**shipped**: PR #32 + infra #45, live probe: external bucket 429 while in-cluster still 401). Owner `platform_owner` + platform ceiling on QA. | Live `/v1/me` `platformAdmin: true`; `/v1/audit` 200 |
| A1 | Outbox + sequencer, `stdout`/`otlp` sinks, semantic events, Audit page, detections | C8–C10 on real PG with 2 replicas; `acl_audit` backfill readback; sink outage + restart replay |
| A2 | Approvals for `user` requesters: manifest field, tables, API, passkey step-up, console inbox/detail, SDK digest helpers + vectors, reference app | Mockups approved by the owner; C1–C7 runtime proofs on pinned SHA; normative CONTRACT/CONSOLE patch + route inventory diff; off-by-default and rollback tested |
| A3 | `agent` requesters via MCP (§9) | MCP.md §9 gates |
All runtime gates stay open until evidence exists for the exact SHA.

## 13. Not in scope
Auth never executes or stores the full business change, never runs multi-step workflows, has no
`service` requesters in this revision, and is not a general-purpose SIEM (no ingestion from other
systems, no user-defined rules).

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
- **Gated action**: an app permission declared with `approval`, or matching the legacy floor regex. It never authorizes anything by itself.
- **Approval-eligibility mode**: the ACL evaluator mode, used only by approvals endpoints, that includes gated permissions.
- **Requester**: who asks — a user (A2) or an agent (A3).
- **Bucket**: the voter group a vote counts toward: `org` or `platform`.
- **Quorum**: distinct eligible human votes needed: 1 for `change`, 2 for `destructive`, per bucket.
- **Intent**: the app's frozen, fully resolved change; it stays in the app.
- **Digest**: SHA-256 of the versioned intent envelope; binds votes and consume to exact content.
- **Consume**: the live, single-use call that authorizes the effect, made at the moment of applying.
- **Generation**: a counter per (app, permission, org) that invalidates outstanding approvals on opt-out or ungate.
- **Step-up**: a user-verified passkey assertion bound to the specific vote.
- **Outbox**: events written in the same transaction as the change; the **sequencer** orders committed rows for consumers.
- **Sink**: a pluggable audit destination (stdout, OTLP, webhook).
