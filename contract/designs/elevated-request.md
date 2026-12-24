# Elevated request: owner and platform-role elevation as an approvable request

**Status:** design for review, not implemented (Kaneo AUTH-47, lane D8). No code, schema or console change ships with
this document. The build waits for an independent review and for the owner's answers under *Decisions for the owner*.
**Measured on:** `feat/sso-oidc` @ `da070d5`. Every `file:line` below was read at that commit; line numbers on `main`
(`0660e7f`) differ.

**Owner direction (Kaneo #47, task `fs7ut74fl3mb39y3x572rhm6` — the ticket description carries the owner's 2026-12-08
direction verbatim; "AUTH-47" elsewhere in this file means that ticket), binding:** self-approval of an elevated request
stays possible and is not
designed away. When the requester approved their own elevation, the audit log says **(Self Approved)** — a proposed
display label; it lands with this build's console surface (no such string exists in `web/` today) — so a reader never
mistakes it for an independent approval. The audit surface belongs to the AUTH-14 Audit page, and the screens use the
AUTH-46 console organisms, not one-off layouts. This supersedes the ticket's original "the requester cannot approve their
own request". The vocabulary is reused, not invented: the capability grammar and surfaces of
[authz-interface.md](authz-interface.md) ([:68](authz-interface.md#L68)) and the request words of
[APPROVALS.md](../APPROVALS.md). Every deviation from APPROVALS is named where it happens.

New names in *Decision* (the table, the two capabilities, the events, routes and refusal codes) are proposals. Nothing by
those names exists today.

**Superseded in part (owner decision 2026-12-24):** adding an owner no longer needs a second owner's approval. The direct
path takes step-up and alerts every owner ([CONSOLE.md §1](../CONSOLE.md)), and `owner_approval_required` is gone. An owner
addition can still be sent as a request, with the rules below.

## Glossary

| Term | Meaning |
|---|---|
| Elevation | Adding platform roles ([CONSOLE.md:33–40](../CONSOLE.md#L33-L40)) to a person in the platform org |
| Elevated request | A stored ask for one elevation: its subject, its roles and an optional duration |
| Requester, subject, decider | Who asks, who gains the roles, and who approves or denies. Requester and subject may be one person |
| Decide | Approve or deny; APPROVALS' verb ([APPROVALS.md:341](../APPROVALS.md#L341)) |
| Self-approved | Approved by the requester or by the subject. The database sets it and the audit log records it under its own event type |
| Usable owner | A `platform_owner` who is not deleted, not banned and has MFA (a passkey, or one verified authenticator plus a password), as `noov_count_platform_owners` counts it ([server/engine-store.ts:141–155](../../server/engine-store.ts#L141-L155)); CONSOLE §1 ([CONSOLE.md:58–60](../CONSOLE.md#L58-L60)) |
| Live owner | A usable owner acting now, through a live session, with a step-up for this decision |
| Time-bound elevation | An elevation with an end time, after which its roles are removed |
| Step-up | CONSOLE §3's in-request authenticator or emailed code. `stepUp` verifies it ([server/engine.ts:115–186](../../server/engine.ts#L115-L186)) and the one transaction that commits with it spends it |
| ACL fence | The `acl_revision` row lock every authorization write takes first ([server/engine.ts:97–101](../../server/engine.ts#L97-L101), [server/engine-store.ts:95–96](../../server/engine-store.ts#L95-L96)) |
| Remote access | The owner's name for the permission category that holds the two new capabilities (Decision 1) |

## Problem

- **Adding a third owner is a dead end.** CONSOLE §1 needs "the approval of a second owner, when one exists"
  ([CONSOLE.md:65](../CONSOLE.md#L65)). `staffChange` refuses the addition with `409 owner_approval_required` whenever two
  or more owners exist ([server/engine.ts:363](../../server/engine.ts#L363)). Its own comment says the approval is "not
  built: refused" ([server/engine.ts:344–347](../../server/engine.ts#L344-L347)). The console tells the operator that the
  approval "isn't available here yet" ([web/src/console/pages/staff.tsx:33](../../web/src/console/pages/staff.tsx#L33)).
- **Asking for one's own role has no path.** `self_grant` refuses any addition to one's own roles
  ([server/engine.ts:355](../../server/engine.ts#L355); CONSOLE §0.3, [CONSOLE.md:47](../CONSOLE.md#L47)). The console
  says "Ask another staff manager" ([staff.tsx:31](../../web/src/console/pages/staff.tsx#L31)), so the ask happens outside
  the system and leaves no record.
- **Nothing models the ask.** There is no request object, no capability that says who may ask or decide, and no expiry.
  There is no pending list either, although CONSOLE §2 page 6 promises "pending approvals" on the staff page
  ([CONSOLE.md:91](../CONSOLE.md#L91)). CONSOLE §4 names `platform.owner_change_requested|approved` events that nothing
  writes ([CONSOLE.md:196](../CONSOLE.md#L196)). Every role grant is permanent; no time-bound elevation exists.

## Current behaviour and sources

| Source | Today |
|---|---|
| `PATCH /v1/engine/staff/:id` ([server/engine.ts:1299–1333](../../server/engine.ts#L1299-L1333)) | Input refusals, then `staffChange` in a read-only snapshot, both before step-up ([:1301–1306](../../server/engine.ts#L1301-L1306)). Then `stepUp` for `auth:platform.staff:manage` ([:1307](../../server/engine.ts#L1307)). One fenced transaction re-runs `staffChange`, writes `member`, writes one `staff.roles` audit row and calls `assertPlatformOwners` ([:1308–1323](../../server/engine.ts#L1308-L1323)). A sole owner adding a second owner sends a post-commit `ownerAddedEmail` to every owner ([:1324–1331](../../server/engine.ts#L1324-L1331)). |
| `staffChange` ([server/engine.ts:348–367](../../server/engine.ts#L348-L367)) | The CONSOLE §0.3 checks in order: capability `auth:platform.staff:manage` ([:349](../../server/engine.ts#L349)); no additions to oneself ([:355](../../server/engine.ts#L355)); an active target for any grant ([:356](../../server/engine.ts#L356)); owners counted by role ([:358–362](../../server/engine.ts#L358-L362)); `owner_approval_required` ([:363](../../server/engine.ts#L363)); owner and security never on one person while two or more owners remain ([:365](../../server/engine.ts#L365)); and the `secondOwner` flag for the alert ([:366](../../server/engine.ts#L366)). It takes the full next set of `STAFF_ROLES`, which leaves `platform_developer` out ([server/engine.ts:343](../../server/engine.ts#L343)). |
| `GET /v1/engine/staff` ([server/engine.ts:1287–1298](../../server/engine.ts#L1287-L1298)) | Needs `auth:platform:read`. Returns the roster plus `owners` and `usable_owners` from `noov_count_platform_owners` ([:1295](../../server/engine.ts#L1295)). |
| Platform roles ([server/acl.ts:37–45](../../server/acl.ts#L37-L45)) | Six code-defined roles. `platform_owner` is `auth:platform.staff:manage` plus the union of the others ([:45](../../server/acl.ts#L45)). `platform_support` has no `auth:platform:read` ([:43](../../server/acl.ts#L43)). |
| Platform capability ([server/acl.ts:79–89](../../server/acl.ts#L79-L89)) | `platformCapability` reads `platformPermissions`, the platform org's entry of `orgAccess`. In that entry only code-defined platform roles count ([server/acl.ts:1027](../../server/acl.ts#L1027)), and every permission must be in the catalog and inside the ceiling ([server/acl.ts:1048](../../server/acl.ts#L1048)). |
| Owner invariant ([server/engine-store.ts:156–192](../../server/engine-store.ts#L156-L192), [server/acl.ts:48–55](../../server/acl.ts#L48-L55)) | The platform org has at most three owners and, once enrolled, at least one usable owner. The deferred `noov_owner_invariant` trigger raises `NO001` at commit ([server/engine-store.ts:183](../../server/engine-store.ts#L183)), which the engine answers as `409 owner_invariant` ([server/engine.ts:1578](../../server/engine.ts#L1578)). The application precheck uses the same predicate. |
| Host CLI ([server/cli.ts:168–186](../../server/cli.ts#L168-L186)) | `cli member <platform> <user> platform_owner` adds an owner in one fenced transaction, with the invariant and a `member.add` audit row, and without a second owner. |
| Key rotation request ([server/key-rotation-requests.ts:18–74](../../server/key-rotation-requests.ts#L18-L74), [server/engine.ts:672–684](../../server/engine.ts#L672-L684)) | Today's only request table. A row is created `pending` behind step-up, and a guard trigger fixes its columns and legal transitions. It is `AUDITED` privileged ([server/acl.ts:464](../../server/acl.ts#L464)) and takes the ACL fence on every write ([server/engine-store.ts:246–247](../../server/engine-store.ts#L246-L247)). |
| APPROVALS (draft R7.2, not built) | A request store with a `kind` and the statuses `pending → approved \| denied \| expired \| cancelled \| invalidated` ([APPROVALS.md:242–255](../APPROVALS.md#L242-L255)). The lock order is `acl_revision` → request row → votes ([APPROVALS.md:272–275](../APPROVALS.md#L272-L275)), with a deadline worker ([APPROVALS.md:315–333](../APPROVALS.md#L315-L333)). The requester never votes and nothing falls back to self-approval ([APPROVALS.md:343–347](../APPROVALS.md#L343-L347)). |

## Verified seams

| Seam | Consequence for this design |
|---|---|
| `staffChange` is the only place the CONSOLE §0.3 and §1 rules live. Both the pre-check and the fenced re-check call it ([server/engine.ts:1306](../../server/engine.ts#L1306), [:1310](../../server/engine.ts#L1310)). It also requires the actor to hold `auth:platform.staff:manage` ([server/engine.ts:349](../../server/engine.ts#L349)). | Approval applies an elevation through the same function. Exactly two refusals are lifted for an approved request, `self_grant` and `owner_approval_required`. The capability check is **substituted, not lifted**: the route has already gated the actor on the decide capability, and the build passes that fact into `staffChange` in place of a `auth:platform.staff:manage` check (a parameter or documented pre-check, decided by the build lane). Two callers hold neither capability and bypass the check by construction: a subject revoking their own elevation, and the `system:elevation` deadline pass. Every other refusal stays and runs again under the fence. Proofs cover each of the three shapes (review finding 1). |
| `stepUp` checks the code and the capability before the transaction. It returns a verifier that the caller runs inside the transaction. The verifier re-checks the factor, the capability, a live session and a 60 s commit window ([server/engine.ts:160–166](../../server/engine.ts#L160-L166)). A TOTP code is good for one committed action ([:177–182](../../server/engine.ts#L177-L182), `409 step_up_replayed`). Tries are counted, 5 per 5 minutes, in their own transaction ([:144–147](../../server/engine.ts#L144-L147)). A route may pass its own gate as `authorized` ([:115](../../server/engine.ts#L115)). | Request, approve and revoke use it unchanged. A refused or rolled-back decision leaves the code unspent. |
| At `da070d5` the default capability predicate is reversed: `(await platformPermissions(actor, c)).every((p) => permissions.includes(p))` ([server/engine.ts:119](../../server/engine.ts#L119)). On `main` it is `permissions.every((permission) => actual.includes(permission))` (`0660e7f`, `server/engine.ts:109–112`). As a result, anyone who holds a permission besides the required one gets `403 forbidden`, owners included. | Every step-up route here depends on this predicate. The build base **must contain `feat/sso-oidc`'s `stepUp` with its `authorized` parameter (`3109c3a` or equivalent) and the holds-every-required predicate.** `0660e7f` has the right predicate but no `authorized` parameter at all; `feat/sso-oidc` @ `3109c3a` has both, so it satisfies the base requirement. `feat/sso-oidc` must not merge to `main` without `3109c3a`. All `file:line` citations in this document follow `da070d5` and differ on `main`; the build lane reads them against its actual base. |
| `stepUpRoute` lists the engine routes that carry a code and read their session read-only ([server/engine.ts:531–542](../../server/engine.ts#L531-L542), [:645–646](../../server/engine.ts#L645-L646)). | The create, approve and revoke routes join that list. |
| The engine `transaction` takes `acl_revision` first ([server/engine.ts:97–101](../../server/engine.ts#L97-L101)). `key_rotation_request` takes the fence through a statement trigger and does not bump the authorization feed ([server/engine-store.ts:246–247](../../server/engine-store.ts#L246-L247)). `member` takes the fence and bumps the feed through `noov_invalidate` ([server/engine-store.ts:97–118](../../server/engine-store.ts#L97-L118), [:241–245](../../server/engine-store.ts#L241-L245)). | APPROVALS' lock order (`acl_revision`, then the request row) holds by construction. The request table takes the fence the way `key_rotation_request` does. Only the `member` write changes authority, and the existing feed already carries it to `/v1/decisions`, AuthZEN and `/v1/engine/changes` ([authz-interface.md:17–18](authz-interface.md#L17-L18)). |
| `writeAudit` stages the transaction's single audit-class outbox row ([server/audit-write.ts:169–175](../../server/audit-write.ts#L169-L175)). The flush assumes "at most one semantic row per transaction" ([server/acl.ts:517–518](../../server/acl.ts#L517-L518)). APPROVALS §8.5 fixes one row per logical write ([APPROVALS.md:779–787](../APPROVALS.md#L779-L787)). | Each transition writes exactly one event. Approval does not also call `auditMember("staff.roles")`, because its own event carries the role facts. |
| The outbox refuses a `reason` key in every class ([server/outbox.ts:20](../../server/outbox.ts#L20), [:217–218](../../server/outbox.ts#L217-L218)). An event name absent from `semanticType` keeps its own name, and the audit list builds its types from the same table ([server/outbox.ts:242–244](../../server/outbox.ts#L242-L244), [server/audit-log.ts:167](../../server/audit-log.ts#L167)). | No free text travels with the events. Each new event name needs a `fields` entry and an `auditEventRules` entry ([server/audit-write.ts:52](../../server/audit-write.ts#L52), [server/outbox.ts:137–184](../../server/outbox.ts#L137-L184)), and no mapping. `expiresAt` needs its `topLevelKey` entry ([server/outbox.ts:263–271](../../server/outbox.ts#L263-L271)). |
| `platform_role_granted` reads only `platform.staff.roles_updated` rows ([server/detections.ts:102–124](../../server/detections.ts#L102-L124), [:105](../../server/detections.ts#L105)). | The two approval events join its type filter, so every elevation raises the alert that a direct grant raises. |
| The platform ceiling is written once, at setup, from the owner list ([server/bootstrap-owner.ts:73–74](../../server/bootstrap-owner.ts#L73-L74)). Migrations seed only the catalog ([server/acl.ts:441](../../server/acl.ts#L441)). Any later widening goes through `setCeiling` ([server/acl.ts:904–911](../../server/acl.ts#L904-L911); `cli ceiling`, [server/cli.ts:188–190](../../server/cli.ts#L188-L190)) and raises `ceiling_widened` ([server/detections.ts:131–159](../../server/detections.ts#L131-L159)). | On an existing deployment the new capabilities do nothing until an operator widens the platform ceiling, so the change fails closed and the widening is detected. `hasOwnerCeiling` ([server/bootstrap-owner.ts:91–95](../../server/bootstrap-owner.ts#L91–L95)) does **not** give the new
strings the upgrade exception the developer reads already have: `ownerPermissions = PLATFORM_ROLES.platform_owner`
([server/bootstrap-owner.ts:10](../../server/bootstrap-owner.ts#L10)), so adding the two strings to the owner role list
puts them in that set, while the exception at [server/bootstrap-owner.ts:94](../../server/bootstrap-owner.ts#L94) is
keyed on `PLATFORM_ROLES.platform_developer.includes(p)` only — and on a not-yet-set-up deployment with a stale
ceiling, `hasOwnerCeiling` goes false and setup, invites and owner creation all refuse. **Build item:** extend the
exception at that line to the two new strings, with a proof that a fresh deployment whose ceiling predates them still
bootstraps. (Review finding 4.) |
| The impersonation endpoints are disabled ([server/auth.ts:259](../../server/auth.ts#L259)). | No decision can come from an impersonated session today. If impersonation is ever turned on, an impersonated session never decides, as APPROVALS §6 also requires. |

## Options

| Option | Disposition |
|---|---|
| Rows in APPROVALS' `approval_request` (`kind = 'elevation'`) | Reject for now. A2 is not built, and its row is bound to an app's client, audience, digest and generations ([APPROVALS.md:242–246](../APPROVALS.md#L242-L246)). Its voters hold `platform_approver`, which owners never inherit, and a voter is never the requester ([APPROVALS.md:341–347](../APPROVALS.md#L341-L347)). That is the opposite of CONSOLE §1's owner approval and of the owner's self-approval direction. Its step-up is a WebAuthn ceremony that does not exist yet ([APPROVALS.md:349–352](../APPROVALS.md#L349-L352)). |
| A pending-role column on `member` | Reject. It records no requester, keeps no history, cannot expire and races with direct role edits. |
| A small `elevation_request` table in APPROVALS' words, guarded like `key_rotation_request`, applied through `staffChange` | **Choose.** One table, two capabilities, six routes and one deadline pass. No second ACL, no second projection and no second step-up. |

APPROVALS O1 ("one approvals inbox", [APPROVALS.md:14–15](../APPROVALS.md#L14-L15)) covers application changes and agent
calls. A platform elevation is neither, and CONSOLE §2 puts its pending list on the Approvals page. If A2 later generalizes its store,
these rows can move into it as another kind; nothing here blocks that move.

## Decision

### 1. What is reused

- **Vocabulary.** Capabilities in the `app:resource:action` grammar ([server/main.ts:403](../../server/main.ts#L403)).
  APPROVALS' statuses and verbs where the meaning is the same: `pending`, `approved`, `denied`, `cancelled`, `expired`,
  and decide. The event style of CONSOLE §4.
- **Authorization.** `platformCapability` over the single projection. There is no new evaluation path and no change to
  AuthZEN, `/v1/decisions`, tokens or `/v1/engine/changes`: an elevation changes authority only by writing `member`, which
  every one of those surfaces already reads.
- **Rules.** `staffChange` for every role write, the owner invariant at commit, `stepUp` and the ACL fence.
- **Precedents.** `key_rotation_request` for the table, its guard and the fence. The detection worker's loop
  ([server/detections.ts:226–253](../../server/detections.ts#L226-L253)) for the deadline pass.

### 2. Requestable elevations

| Requestable | Roles | Who may request | Decider | Ends |
|---|---|---|---|---|
| Owner addition | Exactly `platform_owner`, only while two or more owners exist. With one owner, the direct path and its alert stay ([CONSOLE.md:65–69](../CONSOLE.md#L65-L69)) | A usable owner | A live owner who is not the requester (Decisions 2 and 3) | Never. Removal stays a direct staff change |
| Role grant | One or more `STAFF_ROLES` except `platform_owner` | A holder of the request capability, for themselves or for anyone else | A holder of the decide capability. Self-approval is allowed and labelled | Never. Removal stays direct |
| Time-bound elevation | As a role grant, plus a duration of 15 minutes to 24 hours counted from approval | As a role grant | As a role grant | At `ends_at`, by the deadline pass, or earlier by revoke (Decision 4) |

Rules:

- The subject must be an active user (`409 inactive_user`) who holds none of the requested roles (`409 no_change`).
- A subject has at most one pending request (`409 request_pending`).
- An owner addition while only one owner exists is refused (`409 no_approval_needed`), because the sole owner adds
  directly.
- A pending request lapses 24 hours after it is created, which is APPROVALS' longest `expires_in`
  ([APPROVALS.md:185](../APPROVALS.md#L185)).
- Removals never need a request: the direct path already allows them with step-up ([CONSOLE.md:46–49](../CONSOLE.md#L46-L49)).
- `platform_developer` keeps its own toggle ([server/engine.ts:1261](../../server/engine.ts#L1261)).
- APPROVALS' future voting roles are never requestable, because APPROVALS forbids both self-assignment and owner
  inheritance for them ([APPROVALS.md:341](../APPROVALS.md#L341)).

### 3. Capabilities: the "Remote access" category

Both capabilities are `auth:*` strings, so they exist in the platform org only ([CONSOLE.md:23–24](../CONSOLE.md#L23-L24)).

| Capability | Held by | Gates |
|---|---|---|
| `auth:remote.elevation:request` | `platform_owner` by default. `platform_admin` and `platform_security` receive it only by an explicit owner widening — CONSOLE's roles table says admin can never "change owners" and security can never "grant roles" ([CONSOLE.md §1](../CONSOLE.md)), so the default is the narrow one, and the widening of either role is the CONSOLE-table amendment this design makes | Filing a request |
| `auth:remote.elevation:decide` | `platform_owner` only, added beside `auth:platform.staff:manage` in the owner's own list ([server/acl.ts:45](../../server/acl.ts#L45)) | Approve, deny and revoke |

- The resource prefix `remote.` carries the category. No category table or other new mechanism is needed.
- **Parking caveat (review finding 9):** the unique pending slot per subject means any request holder can park a
  request on any subject for 24 hours, and only a decider can clear it (deny). With owners as the default holders this
  is owner-on-owner only; if the holders widen later, re-read this caveat.
- `platform_auditor` never writes ([CONSOLE.md:39](../CONSOLE.md#L39)) and `platform_support` cannot read page 6
  ([server/acl.ts:43](../../server/acl.ts#L43)), so neither of them may request.
- Both strings join `STEP_UP_ACTIONS` ([server/engine.ts:114](../../server/engine.ts#L114)), so a holder can always ask
  for an emailed code ([server/engine.ts:219–223](../../server/engine.ts#L219-L223)).
- Relation to the direct path: `auth:platform.staff:manage` still changes roles directly. The request path covers what
  the direct path refuses (a third owner, one's own role) and what it cannot express (an end time).

### 4. Who decides: self-approval and the second owner

- **Role grant and time-bound elevation.** Any live holder of the decide capability may decide, including the requester
  or the subject. Such an approval is **self-approved**. The database sets
  `self_approved = decided_by in (requester_id, subject_id)`, so the label cannot be wrong, and the approval is audited
  as `elevation.self_approved` (section 7). CONSOLE §0.3's "nobody can grant a role to themselves"
  ([CONSOLE.md:47](../CONSOLE.md#L47)) is amended: not directly; through a request, yes, and labelled.
- **Owner addition.** Two owners must agree. The requester is a usable owner, and the decider is a different usable owner
  acting live (Decision 3). Decision 2 asks whether a self-approval may stand in for the second owner. Until it is
  answered, it may not (`409 second_owner_required`).
- **Lost approvers.** When no second usable owner exists, an owner-addition request lapses. A usable owner can still
  remove an unusable co-owner directly: removals pass `staffChange`, and `assertPlatformOwners` keeps at least one usable
  owner ([server/acl.ts:48–55](../../server/acl.ts#L48-L55)). As the sole owner, they can then add a second owner alone,
  which raises the external alert ([CONSOLE.md:65–69](../CONSOLE.md#L65-L69)). When no usable owner is left, F2b
  break-glass appoints one under its own approval waiver
  ([break-glass-recovery.md:197](break-glass-recovery.md#L197)). This design does not change F2b. Decision 5 asks
  whether the first path stays.

### 5. State machine and where state lives

```mermaid
stateDiagram-v2
    [*] --> pending: request (step-up)
    pending --> approved: approve (step-up), roles written in the same transaction
    pending --> denied: deny
    pending --> cancelled: cancel by the requester
    pending --> expired: deadline pass after expires_at
    approved --> ended: deadline pass at ends_at (time-bound only)
    approved --> revoked: revoke (time-bound only; a subject's own revoke needs no step-up — it only reduces power)
    approved --> [*]: permanent grant, done
    denied --> [*]
    cancelled --> [*]
    expired --> [*]
    ended --> [*]
    revoked --> [*]
```

| Ticket word | Stored status | Note |
|---|---|---|
| requested | — | The insert, with event `elevation.requested` |
| pending | `pending` | |
| approved / implemented | `approved` | One transaction commits the decision and the `member` write together. No approved-but-not-applied state exists to race. |
| done | `approved` (permanent), `ended` (time-bound) | |
| rejected | `denied` | APPROVALS' word |
| expired | `expired` | Still undecided at `expires_at` |
| revoked | `revoked` | A time-bound elevation ended early |
| — | `cancelled` | Withdrawn by the requester (APPROVALS' word) |

**Table** (migration-owned):

```
elevation_request(id, subject_id, requester_id, roles text[], duration interval null,
  status, created_at, expires_at, decided_by, decided_at, self_approved, ends_at, closed_by, closed_at)
  unique (subject_id) where status = 'pending'
  index (expires_at) where status = 'pending'
  index (ends_at) where status = 'approved' and ends_at is not null
```

- **The guard trigger is the authority on the row.** It takes the shape of `noov_key_rotation_request_guard`
  ([server/key-rotation-requests.ts:38–73](../../server/key-rotation-requests.ts#L38–L73)) and enforces:
  - An insert is `pending`, with every decision column null and `expires_at = created_at + 24 h`.
  - An owner row is exactly `{platform_owner}`, with no duration. Any duration is 15 minutes to 24 hours.
  - The identity columns never change, and the only transitions are those in the diagram.
  - **Deviation from the precedent, named (review finding 7):** `noov_key_rotation_request_guard` refuses every
    post-insert change from anyone but the migration role ([server/key-rotation-requests.ts:46–47](../../server/key-rotation-requests.ts#L46–L47))
    because `grantRuntime` revokes `UPDATE` on that table. Here the runtime role **keeps `UPDATE`**
    ([server/acl.ts:678–700](../../server/acl.ts#L678–L700)), so this guard is the only barrier on writes: it must
    accept runtime-role updates that follow the rules below, and refuse everything else.
  - **Per-status column rules** (the guard's completeness obligation, since it is the only barrier): `denied` sets
    `decided_by`; `cancelled` sets `closed_by = requester_id`; `revoked` needs `ends_at` not null and `closed_by` set;
    `ended` and `expired` are written only by the `system:elevation` actor (the pass's fenced transaction);
    `decided_by`/`closed_by` must be the deciding actor; `subject_id` and `roles` never change after insert.
  - **Revoke versus end race:** after `ends_at` but before the pass runs, a revoke is still legal (the roles are still
    present). The guard accepts `revoked` whenever the row is `approved`, regardless of `ends_at`; whoever commits
    first (revoke or the pass's `ended`) wins, the loser's compare-and-set fails as in section 9.
  - `approved` needs `clock_timestamp() < expires_at`, `expired` needs the opposite, and `ended` needs
    `clock_timestamp() >= ends_at`.
  - `approved` sets `ends_at = decided_at + duration` and sets `self_approved` as described in section 4.
  - `DELETE` and `TRUNCATE` raise.
- **Grants and triggers.** The runtime role keeps `INSERT`, `SELECT` and `UPDATE` and loses `DELETE` and `TRUNCATE`
  (`grantRuntime`, [server/acl.ts:678–700](../../server/acl.ts#L678-L700)). The table is `AUDITED` privileged
  ([server/acl.ts:461–468](../../server/acl.ts#L461-L468)). It takes the ACL fence through a statement trigger, as
  `key_rotation_request` does.
- **No free-text reason column.** A reason would be personal data outside the erasable audit split and would need its own
  purge. The requester tells the decider directly.

**Pending list (the Approvals page).** Holders of `auth:platform:read` see the pending requests, the active time-bound
elevations, and the 20 latest closed rows, which is the key-rotation list's bound
([server/key-rotation-requests.ts:76–80](../../server/key-rotation-requests.ts#L76-L80)). Each row shows:

- the subject, the requester and the roles;
- the duration or the end time, the status and the deadlines;
- the decider, with **(Self Approved)** where set;
- the actions this caller may take now.

A row holds metadata only, and the only personal data in it is the names the staff list already shows.

### 6. Apply under the fence

Approval follows the shape of `PATCH staff`. The input refusals and the state checks run first, in a read-only snapshot,
so a bad request spends no code. Then `stepUp` runs for the decide capability, followed by one `transaction`:

1. Run the step-up verifier.
2. Lock the row. It must be `pending`, or the answer is `409 request_closed`. It must be before `expires_at` by
   `clock_timestamp()`, or the answer is `409 request_expired`.
3. Check the decider and the requester:
   - The decider must hold the decide capability.
   - For an owner addition, the decider must be a usable owner other than the requester (Decisions 2 and 3), or the
     answer is `409 second_owner_required`. The requester must still be a usable owner, or the answer is
     `409 requester_ineligible`.
   - For the other kinds, the requester must still hold the request capability, or the answer is
     `409 requester_ineligible`.
4. Run `staffChange` on the current roles plus the requested roles, with the two lifted refusals. `inactive_user`,
   `separation_of_duties` and the owner counts still apply. **`no_change` is re-checked here under the fence (review
   finding 2):** if the subject already holds every requested role — granted permanently through `PATCH staff` while the
   request sat pending — the answer is `409 no_change`, nothing is written, and the row stays pending. Without this
   re-check the pass would later strip a role somebody granted permanently, which is exactly the hole `elevation_active`
   closes.
5. Write `member` exactly as `PATCH staff` does ([server/engine.ts:1311–1317](../../server/engine.ts#L1311-L1317)). Update
   the row, read `self_approved` back from it, write the one event that value selects, and run `assertPlatformOwners`.
6. Commit. `noov_owner_invariant` re-checks the cap and the usable floor at commit (`NO001` becomes
   `409 owner_invariant`).

A refusal at steps 2–6 rolls back the code's spend and leaves the row unchanged. A request refused at apply stays pending
until someone denies it or it lapses.

Other transitions follow the same path:

- **Revoke** uses the current roles minus the requested roles. A decider's revoke passes the decide capability into
  `staffChange` (section "Verified seams"); a subject revoking their own elevation passes the route's own gate to
  `stepUp` as `authorized` and, because removing a role only reduces power, **needs no step-up code at all** (review
  finding 12) — the emailed-code path is unavailable to a holder of no `STEP_UP_ACTIONS` permission, and step-up on a
  pure power reduction would strand them.
- **The deadline pass** uses the same transaction without step-up, as `system:elevation`; it likewise bypasses the
  `auth:platform.staff:manage` check inside `staffChange` (it acts as the system, on a schedule).

Step 3 needs the usable predicate for a single user. F2b specifies it as `noov_user_usable(user_id)`
([break-glass-recovery.md:192](break-glass-recovery.md#L192)); it is not built. Whichever build comes first adds it, and
both use that one function.

### 7. Audit rows, alerts and detection

Every transition writes one event, through `writeAudit`, in the transaction that makes the transition. Each transaction
therefore stages exactly one audit-class outbox row ([server/acl.ts:517–518](../../server/acl.ts#L517-L518),
[APPROVALS.md:779–787](../APPROVALS.md#L779-L787)). The event fields follow these rules:

- Event names are the outbox types, with no `semanticType` entry.
- `org_id` is the platform org, so the outbox subject is `org:<platform>`, as for `platform.staff.roles_updated`.
- `user_id` is the subject.
- `roles` is always the requested roles.
- `previous_roles` is the subject's staff roles before a `member` write.

| Transition | Event | Actor | Data |
|---|---|---|---|
| request | `elevation.requested` | requester | `request_id`, `org_id`, `user_id`, `roles`, `decision_deadline` (renamed from `expires_at` so the decision deadline and the time-bound end don't share a name — review finding 11) |
| approve, decider not the requester or subject | `elevation.approved` | decider | `request_id`, `org_id`, `user_id`, `roles`, `previous_roles`, and `expires_at` (the time-bound end, only for a time-bound elevation) |
| approve, decider is the requester or subject | `elevation.self_approved` | decider | As `elevation.approved` |
| deny | `elevation.denied` | decider | `request_id`, `org_id`, `user_id`, `roles` |
| cancel | `elevation.cancelled` | requester | As deny |
| lapse | `elevation.expired` | `system:elevation` | As deny |
| end | `elevation.ended` | `system:elevation` | As approve |
| revoke | `elevation.revoked` | decider or subject | As approve |

- Every data key is already in the audit allowlist ([server/outbox.ts:21–28](../../server/outbox.ts#L21-L28)), except
  `requester_id`, which is reachable only by joining on `request_id`; it stays out of the event data and out of the
  allowlist at [server/outbox.ts:21](../../server/outbox.ts#L21) (review finding 11).
- A self-approval is its own event **type**, not a flag, so no sink, filter or SIEM rule can read it as an independent
  approval. The AUTH-14 Audit page shows it as "Elevation approved **(Self Approved)**".
- `platform_role_granted` ([server/detections.ts:102–124](../../server/detections.ts#L102-L124)) adds
  `elevation.approved` and `elevation.self_approved` to its type filter. It computes the added roles as
  `roles − previous_roles`, the same arithmetic it applies to `platform.staff.roles_updated`, so every elevation raises
  the same alert as a direct grant. External SIEM rules that watch `platform.staff.roles_updated` need the same two
  types added. **Prefix caveat (review finding 11):** these names lack the `platform.` prefix that CONSOLE §4 and
  `platform.staff.roles_updated` use, so a SIEM wildcard on `platform.*` for authority changes would miss them; either
  name the events `platform.elevation.*`, or state the exception next to every `platform.*` watch.
- In CONSOLE §4's Platform row ([CONSOLE.md:196](../CONSOLE.md#L196)), these names replace
  `platform.owner_change_requested|approved`. Under Decision 4(c) (the default) the set is **six** names — `ended`,
  `revoked` and their routes cannot exist — and under (a)/(b) it is eight (review finding 6).
- Alerts:
  - An owner added with a second owner's approval sends no alert, because CONSOLE §1 asks for one only when an owner adds
    alone.
  - If Decision 2 lets an owner self-approve an owner addition, that path sends the sole-owner alert of
    [server/engine.ts:1324–1331](../../server/engine.ts#L1324–L1331) to every owner. **Trigger gap (review finding 10):**
    that alert keys on `change.secondOwner` (`before === 1`, [server/engine.ts:366](../../server/engine.ts#L366)), which
    a self-approved owner addition with two or more existing owners never satisfies — the build must give this path its
    own alert trigger, not reuse `change.secondOwner`.

### 8. Routes, deadline pass and console

| Route (`/v1/engine`) | Body | Gate | Step-up | Answer |
|---|---|---|---|---|
| `GET /elevation-requests` | — | `auth:platform:read` | — | The Approvals page list |
| `POST /elevation-requests` | `{user_id, roles, minutes?, method, code}` | request capability; for an owner row, a usable owner | Yes | `201 {id}` |
| `POST /elevation-requests/:id/approve` | `{method, code}` | decide capability | Yes | `200` |
| `POST /elevation-requests/:id/deny` | `{}` | decide capability | No: nothing changes | `200` |
| `POST /elevation-requests/:id/cancel` | `{}` | the requester | No | `200` |
| `POST /elevation-requests/:id/revoke` | `{method, code}` | decide capability, or the subject (the subject's own revoke: no step-up code required — it only reduces power, and a subject without a TOTP factor must not be stranded, review finding 12) | Decider's revoke: Yes. Subject's own revoke: No | `200` |

- **Route inventory.** Each route enters `contract/routes.json` as `public-v1`, like the staff routes
  ([contract/routes.json:987–996](../routes.json#L987-L996)). The route inventory fails CI on a diff (CONSOLE §5,
  [CONSOLE.md:339](../CONSOLE.md#L339)). Create, approve and revoke join `stepUpRoute`.
- **Deadline pass.** Every replica runs it once a minute, in the loop shape of `startDetectionWorker`, under `asActor`
  as `system:elevation` ([server/db.ts:10](../../server/db.ts#L10)). How it works:
  - It finds due rows from the two partial indexes in a read-only snapshot.
  - It handles each row in its own fenced transaction, with a compare-and-set on status and deadline. Concurrent replicas
    serialize on the fence, and the one that loses does nothing.
  - It has no off switch. Unlike detections, it is part of correctness.
  - While any replica runs, an elevation ends within about a minute of `ends_at`. **That is a bounded-lag guarantee, not
    an exact one (review finding 3):** tokens are not special — a user access token lives up to 300 seconds
    ([authz-interface.md](authz-interface.md), CONTRACT §4.4), so a token-bound consumer sees the elevation for at most
    pass lag + 300 s after `ends_at`; `/v1/engine/changes` and every database-backed check are immediate, because the
    engine recomputes platform capabilities from the database on every request ([CONSOLE.md:50–52](../CONSOLE.md#L50–L52)).
  - **If every replica's pass stops, expiry fails open** — the roles stay indefinitely. That is the one place this
    design is not fail-closed, so it gets an out-of-band detection: `elevation_overdue`, following the
    [server/detections.ts:226–253](../../server/detections.ts#L226–L253) pattern, fires when an `approved` row's
    `ends_at` is more than N minutes past (N = 15), reading the existing `ends_at` partial index. Proof below (review
    finding 3).
- **Direct path during a time-bound elevation.** `PATCH staff` refuses to change a role held under an active time-bound
  row (`409 elevation_active`; revoke it first). The end therefore never strips a role that somebody granted permanently in
  the meantime.
- **Direct path otherwise unchanged.** `PATCH staff` keeps `self_grant` and `owner_approval_required`, and its proofs stay
  as they are ([test/proofs.test.ts:9396–9408](../../test/proofs.test.ts#L9396-L9408)). Where the console would show
  those refusals ([staff.tsx:31](../../web/src/console/pages/staff.tsx#L31),
  [:33](../../web/src/console/pages/staff.tsx#L33)), it offers "Request approval" instead. It knows in advance when to do
  so, from `owners` and the caller's own id.
- **Console.** A dedicated Approvals page holds the pending queue and recent closed rows, built on the AUTH-46 organisms, not a one-off layout:
  - `DataTable` ([web/src/console/components/data-table.tsx:19](../../web/src/console/components/data-table.tsx#L19));
  - the status badge;
  - the shared step-up confirmation, `ConfirmUserAction`
    ([web/src/console/pages/access.tsx:262](../../web/src/console/pages/access.tsx#L262)), which console-consolidation
    §2 promotes as `StepUpDialog`.

  The request form is the existing staff edit, with a choice of duration.

### 9. Failure, replay and concurrency

| Case | Outcome |
|---|---|
| Two deciders approve at once | The fence serializes them. The second finds `approved` and gets `409 request_closed`. There is one `member` write and one event. |
| Approve after cancel, deny, lapse or revoke | `409 request_closed`. Nothing is written and the code stays unspent. |
| The deadline passes while the decider types the code | The deadline is read with `clock_timestamp()` after the lock: `409 request_expired`. The guard refuses `approved` after `expires_at` even if the application missed it. |
| The deadline pass races an approval | Both are fenced and compare-and-set. Whichever commits first wins; the other is a no-op or gets a `409`. |
| Self-approval of a role grant or time-bound elevation | Allowed. `self_approved` is true and the event is `elevation.self_approved`. |
| Self-approval of an owner addition | `409 second_owner_required` until Decision 2 says otherwise. |
| An approve code is replayed | `409 step_up_replayed` ([server/engine.ts:179](../../server/engine.ts#L179)). |
| A request is submitted twice | `409 request_pending`, from the unique index. |
| The owner cap is reached at apply | `409 owner_invariant`. The request stays pending. |
| The subject is suspended or deleted before approval | `409 inactive_user`. The request stays pending. |
| Owner and security would meet on one person while two owners remain | `409 separation_of_duties`, both at request and at apply. |
| The decider loses the decide capability between pre-check and commit | The verifier's capability check inside the transaction refuses with `403 step_up_required` ([server/engine.ts:162](../../server/engine.ts#L162)). |
| The requester loses the request capability, or ownership, before approval | `409 requester_ineligible`. |
| A subject is granted the requested role permanently while the request sits pending | Approval gets `409 no_change` under the fence; the row stays pending and the pass never strips the permanent grant (review finding 2). |
| Cancel by anyone but the requester | `403`. |
| The second owner is not usable (no MFA) under Decision 3(a) | `409 second_owner_required`. |
| The subject leaves the platform org during a time-bound window | The end finds nothing to remove and records `elevation.ended` with the roles unchanged. |
| The runtime role edits the row with raw SQL | The guard raises for any column or transition outside the diagram. `DELETE` and `TRUNCATE` are revoked and raise. |

### 10. Non-goals

- **Owner removal and ownership transfer** stay direct. A transfer is an addition, which needs a request, plus a removal.
- **Other access models** are out of scope: developer access, tenant roles, gated app permissions (APPROVALS) and MCP
  approvals.
- **Quorums and ceremonies.** There is no quorum above one decider and no second step-up ceremony; APPROVALS §7 stays
  with A2.
- **The host CLI** stays outside this flow. `cli member` ([server/cli.ts:168–186](../../server/cli.ts#L168-L186)) is the
  operator path with host access, and F2b governs recovery.
- **Reasons and per-request alerts.** There are no free-text reasons and no email or Teams alert per request. The audit
  row, the Approvals page list and the detection carry the request.
- **Token and decision surfaces.** Nothing changes in tokens, `/v1/decisions`, AuthZEN or `/v1/engine/changes`.

## Proofs

Each proof runs in `test/proofs.test.ts` against the real endpoints, next to the staff proofs, and lands with a failing
baseline on the previous revision:

- **Owner addition with two owners.** Owner A requests and owner B approves, each with a step-up. `member` gains
  `platform_owner` in the approval's transaction. Each transaction yields exactly one audit-class outbox row:
  `elevation.requested`, then `elevation.approved`. The approval's transaction has no `platform.staff.roles_updated` row
  and no raw `audit.member.update` row, and `platform_role_granted` is raised.
- **Self-approval.**
  - An owner requests a role grant for X and approves it: the event is `elevation.self_approved` and the row's
    `self_approved` is true.
  - As the runtime role, setting `self_approved = false` on a row decided by its requester raises.
  - In the browser, the Approvals page row and the Audit page both show "(Self Approved)".
- **Owner addition self-approved.** The answer is `409 second_owner_required` and nothing is written. The refusal comes
  from the read-only pre-check, before step-up, so neither the code nor a try is spent.
- **Owner addition requested by a non-owner.** The request is refused with `403` at create.
- **Expiry.** On a pending row past `expires_at` (set by the migration role in the test):
  - approval gets `409 request_expired`;
  - the deadline pass marks the row `expired` and writes one `elevation.expired` row;
  - the guard refuses `expired` before the deadline and `approved` after it.
- **Double approve.** Two concurrent approvals of one row give one `200` and one `409 request_closed`, with one `member`
  write.
- **Approve after cancel or deny** gets `409 request_closed`.
- **Deny and cancel each write their single audit-class event** (`elevation.denied` by the decider, `elevation.cancelled`
  by the requester) and nothing else (review finding 8).
- **The remaining rules each have a proof (review finding 8):** a second request while one is pending gets
  `409 request_pending`; an owner addition requested while only one owner exists gets `409 no_approval_needed`; a
  requester who lost the request capability gets `409 requester_ineligible`; a subject granted the role permanently
  mid-pending gets `409 no_change` at apply and the later pass never runs; a cancel by a non-requester gets `403`; a
  second owner without MFA gets `409 second_owner_required` (Decision 3(a)); a decider who loses the capability between
  pre-check and commit gets the verifier's refusal; a subject revoking their own elevation succeeds without a step-up
  code, and a third party calling revoke without the decide capability gets `403`.
- **Replay.** The approver's spent TOTP code, used on another request, gets `409 step_up_replayed`.
- **Owner count at apply.** With two owners and two pending owner additions, the first approval brings the count to three.
  The second approval gets `409 owner_invariant`, and its row stays pending.
- **State checks at apply.** Separation of duties and an inactive subject give `409 separation_of_duties` and
  `409 inactive_user`. The row stays pending.
- **Time-bound elevation** (only if Decision 4 picks (a) or (b)):
  - approval adds the role;
  - after `ends_at` the pass removes it and writes `elevation.ended`;
  - revoke ends it early and writes `elevation.revoked`;
  - `PATCH staff` on that role gets `409 elevation_active`;
  - two replicas' passes over one due row make one transition;
  - a revoke submitted after `ends_at` but before the pass runs still succeeds, and the losing pass is a no-op (guard
    race, section 5).
- **Pass stalled (review finding 3).** With the pass not running (simulated by stopping the worker), an `approved`
  time-bound row past `ends_at` + N minutes raises `elevation_overdue` on the detections schedule, reading the `ends_at`
  partial index; when the pass resumes, it ends the row and the detection clears.
- **Row-to-event coupling (review finding 11).** Every `elevation.approved` event has `self_approved = false` on its row,
  and every row with `self_approved = true` carries `elevation.self_approved` — the application's event choice and the
  trigger-computed flag never disagree.
- **Capability substitutions and bypasses (review finding 1).** An approve by an actor without
  `auth:platform.staff:manage` but with the decide capability commits (the substitution works); a subject revoking their
  own elevation without either capability commits; the `system:elevation` pass ends a row without any user session; and
  a caller with neither the decide capability nor subjecthood gets `403` on revoke.
- **Guard and grants.** As the runtime role, `DELETE`, `TRUNCATE`, a change to an identity column and a transition
  outside the diagram each raise. A runtime-role `UPDATE` that follows the per-status column rules is accepted (the named
  deviation, section 5).
- **Gates.**
  - Each route, called directly without its capability, gets `403`.
  - The list gets `403` without `auth:platform:read`.
  - On a deployment whose platform ceiling lacks the new strings, every route gets `403` until the ceiling is widened,
    and the widening raises `ceiling_widened`.
- **Unchanged.** The direct-path proofs at [test/proofs.test.ts:9396–9408](../../test/proofs.test.ts#L9396–L9408) pass
  as they are, and the routes appear in `contract/routes.json` and in the CI allow-list — six routes under Decision
  4(a)/(b), five under (c), the default (review finding 6).

## Decisions for the owner

1. **Category and capability names.**
   - **(a)** `auth:remote.elevation:request`, held by admin, security and owner, and `auth:remote.elevation:decide`,
     held by owners only. This is "Remote access" as you named it.
   - **(b)** `auth:platform.elevation:request|decide`, under the existing platform-staff area.
   - **(c)** No new capabilities: `auth:platform.staff:manage` decides, and only owners request.

   Until you answer, (a) applies **with the request capability held by owners only** (review finding 9): the CONSOLE
   roles-table amendment for admin and security lands only when you widen. The unique pending slot also means any
   request holder can park a request on any subject for 24 hours, clearable only by a decider — one more reason the
   default holders stay owners.
2. **Self-approval and the second owner.** Your direction keeps self-approval possible and labelled. CONSOLE §1
   separately requires a second owner's approval to add an owner ([CONSOLE.md:65](../CONSOLE.md#L65)). Does a
   self-approval satisfy it?
   - **(a) No.** While two or more owners exist, an owner addition needs another live owner. Self-approval covers role
     grants and time-bound elevations.
   - **(b) Yes.** The approval is labelled `elevation.self_approved` and every owner gets the sole-owner alert. CONSOLE §1
     is amended.

   Until you answer, (a) applies. **Coupling with Decision 5 (review finding 10):** under Decision 5(a) — the default —
   a rogue owner can remove a co-owner directly and then add anyone alone with the alert, so 2(a)'s two-person control
   is decorative on its own: it delays, but does not stop, a determined rogue owner. Tightening Decision 2 without
   Decision 5 changes nothing material.
3. **Who counts as the second owner.**
   - **(a)** A *usable* owner other than the requester, acting through a live session with step-up. The requester of an
     owner addition must be a usable owner too, so two owners agree.
   - **(b)** Any active owner, with or without MFA. An owner without an authenticator could then approve with an emailed
     code.
   - **(c)** A non-owner may request an owner addition, which two owners then approve.

   Until you answer, (a) applies.
4. **Time-bound expiry model.**
   - **(a) Recommended.** The roles are written to `member` and the deadline pass removes them at `ends_at`, at most about
     a minute late while any replica runs. The direct path cannot touch a role while its window is active.
   - **(b)** The roles live only on the request row, and `orgAccess` adds unexpired rows. Expiry is exact, but every
     reader of `member.role` would have to learn about a second source: the owner counts, separation of duties,
     `protected_user` ([server/engine.ts:298](../../server/engine.ts#L298)), the staff list and the detections. That is a
     parallel ACL in all but name.
   - **(c)** No time-bound elevation.

   Until you answer, (c) applies: a duration is refused (`400 invalid_request`), and owner addition and role grant ship
   on their own. **What (c) removes from this design (review finding 6):** the revoke route and the subject's
   no-step-up revoke; the `ended` and `revoked` statuses (unreachable); the `ends_at` and `duration` columns and the
   second partial index; the `elevation_active` refusal; `elevation.ended`/`elevation.revoked` events (six remain);
   `PATCH staff`'s time-bound guard rule; the `elevation_overdue` detection; and the deadline pass's end-half (it still
   expires pending rows). What ships unchanged: request, approve, deny, cancel, lapse, their five routes and six
   events.
5. **Lost approvers.**
   - **(a)** Keep today's path. A usable owner removes an unusable co-owner, then adds a new owner alone with the alert.
     F2b handles only the case where no usable owner remains.
   - **(b)** Also require a second owner's approval to remove an owner while two or more remain. This stops a rogue owner
     from removing a co-owner and then adding someone alone. The cost: a compromised co-owner could then be removed only
     through break-glass, which is not built.

   Until you answer, (a) applies, which is today's behaviour.
