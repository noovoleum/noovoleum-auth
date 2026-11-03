# noovoleum-auth system console (DRAFT R1.2)

This is the platform-admin half of the console. The org-admin half (members, roles, ceiling) already
exists. R1 folds in the R1-console review; finding ids (C01…C15) are cited inline.
Ground rules:
- Every console action, org-admin and platform alike, goes through **new** `/v1/admin/*` or `/v1/*`
  endpoints that check our permissions first (C02, N12).
- Better Auth is mounted behind an **allow-list** of native paths: sign-in, factors, OAuth and session
  self-service. Every other native path is listed in `disabledPaths`, including all `/admin/*`, org
  create/delete, role CRUD, member and invitation mutations, and `/oauth2/*-client*`. Org deletion is
  also disabled (`disableOrganizationDeletion: true`).
- The service-domain ingress (option B) forwards only the template and the sign-in subset.
- A CI route-inventory test asserts the allow-list, so any newly mounted mutating route fails CI.

## 0. Who is a platform admin

1. **The platform org.** It is the root org (`kind: platform`, slug `noovoleum`). It cannot be deleted or
   re-classified. Platform staff are members of it.
2. **Platform roles are fixed, not editable (C01, N1).**
   - Their `auth:*` permissions are defined in code and versioned with the contract.
   - They are **not** Better Auth predefined roles, which would be valid in every org. Their names are
     reserved, and before-hooks reject them in every org except the platform org (contract §3.6).
   - Reserved-app permissions (`auth:*`, `platform:*`, `system:*`) exist only in the platform org;
     `*:*` never expands to them elsewhere (contract §3.5).
   - Org admins get their console powers from a fixed **tenant-admin capability set**: manage members,
     roles and invitations of their own org, read their own org's audit. This set is tied to the
     tenant `owner`/`admin` roles in code, not to `auth:*` grants.

   | Role | `auth:` permissions (summary) | Can never |
   |---|---|---|
   | `owner` | everything | — |
   | `admin` | `auth:org:*`, `auth:user:*`, `auth:app:*`, `auth:org.ceiling:manage`, `auth:session:*`, `auth:audit:read` | change owners, security settings, signing keys, audit export |
   | `security` | `auth:settings:*`, `auth:system:*`, `auth:session:*`, `auth:audit:read`, `auth:audit:export`, `auth:audit.pii:read` | create orgs/users, grant roles |
   | `auditor` | every `…:read` | any write |
   | `support` | `auth:user:read`, `auth:org:read`, `auth:invitation:resend`, `auth:session:revoke` | role, ceiling, client or settings changes |

   All strings follow contract §2 (`app:resource:action`); a release vector validates this catalog
   against the grammar (N2).

3. **Separation of duties.** `owner` and `security` cannot be held by the same person while there are
   ≥ 2 owners. Nobody can grant a role to themselves.
4. **No flag in tokens.** Platform powers never appear as a token flag (contract §4.3.4, C03). Every
   `/v1/admin/*` request recomputes the caller's current permissions from the database. A missing
   membership, catalog entry or ceiling, or a lookup error, means deny.
5. **Better Auth's global `user.role = "admin"`** is not used for people. It is held by no account in
   normal operation (see §3, recovery).

## 1. Owners and recovery (C04)

- **Owner count.** There must be 1–3 *usable* owners: active, not banned, with MFA satisfied, either
  by a local second factor (Better Auth `twoFactor`/passkey plugins, which must be enabled) or by an
  IdP assertion whose `amr` includes `mfa` (N14). Bootstrap: the CLI seeds the first owner, and the
  invariant is enforced from that owner's first MFA enrolment onward. Every
  path that could drop below 1 is rejected in the same database transaction as the change (row lock
  on the platform-org owner set). This covers role change, leave, removal, ban, deletion and IdP
  unlink.
- **Adding an owner or transferring ownership** needs the approval of a second owner, when one exists.
  With exactly 1 owner, the owner can add a second owner alone (step-up + external alert). It can
  never deadlock.
- **Break-glass recovery,** for when every owner is lost (N14). It needs **two people**:
  - a sealed recovery credential held by security in the vault, under split custody;
  - plus host-CLI enablement (`cli recovery enable --ticket …`) by a second person, which records the
    ticket id.

  Its rules:
  - It lasts 60 minutes.
  - The alert goes to a channel **outside** the M365/Teams tenant (SMS or pager) as well as email.
  - The recovery identity is a dedicated account holding exactly one capability, appoint one owner.
    It is not Better Auth's global admin.
  - Afterwards it disables itself, its credential is rotated, and a review is opened.

## 2. Pages

| # | Page | Read needs | Write actions (permission) | Scope rule (C05) |
|---|---|---|---|---|
| 1 | **Platform overview**: counts, logins 24 h ok/failed, refresh-reuse detections, webhook failures, audit-sink lag, key age | `auth:platform:read` | — | platform only |
| 2 | **Organisations**: tree, kind, status, owners, member count, ceiling %, apps, origin | `auth:org:read` | create (incl. child), rename, re-parent, suspend, approve `pending_review`, soft-delete / restore (`auth:org:manage`) | platform: all; org admin: own subtree only if the role is `subtree` |
| 3 | **Org detail**: profile, owners, members, roles, ceiling, children, apps, that org's audit | `auth:org:read` | org-owner actions + ceiling (`auth:org.ceiling:manage`) | as 2 |
| 4 | **Users**: search, memberships, last sign-in, MFA, status | `auth:user:read` | invite, send reset link (never set a password), ban/unban, soft-delete / restore (`auth:user:manage`) | platform only |
| 5 | **User detail**: memberships, sessions, linked IdPs, that user's audit | `auth:user:read` | revoke sessions, remove from org, change role per org | platform only |
| 6 | **Platform staff**: members, platform roles, owners, pending approvals | `auth:platform:read` | add/remove staff, change role (`auth:platform.staff:manage`); owner changes (`owner` only) | platform only |
| 7 | **Apps & clients**: catalog + which roles use each permission, tombstones, OAuth clients (redirect URIs, registration policy, first-party, contract majors, last used) | `auth:app:read` | create/disable client, rotate secret (shown once), edit redirect URIs, set registration policy (`auth:app:manage`) | platform only |
| 8 | **Sessions**: browser sessions + the OAuth grants (apps) hanging off each, residual token lifetime, back-channel delivery state (C14) | `auth:session:read` | end session (ends all its app grants; the affected apps are shown before confirming), revoke one app grant (`auth:session:revoke`) | platform: all. Org admin: only their org's **grants** for apps in their ceiling; they never end a whole session, and see no IP/UA without `auth:audit.pii:read` (N15) |
| 9 | **Audit log**: filters on time, actor, org (+ descendants), app, action, outcome, IP | `auth:audit:read` | export (`auth:audit:export`, step-up; exports are audited) | platform: all. Org admin: only events whose `org_path` **as stored at write time** is within their current subtree; never user-level events; a re-parent never reveals events from before the move (N15). IP/email masked unless `auth:audit.pii:read` |
| 10 | **Security settings**: password + MFA policy (platform / per org), lifetimes, email domains, rate limits, IdP connections, impersonation switch | `auth:settings:read` | edit (`auth:settings:manage`, step-up, before/after audited) | platform only |
| 11 | **System**: signing keys (`not_before`, age, next rotation), version/migrations, webhook endpoints + delivery log, audit sink and archive status, last checkpoint verification | `auth:system:read` | schedule key rotation (`not_before = now + 24 h`, contract §4.2), retry webhook, test sink (`auth:system:manage`, step-up) | platform only |

Every page shows where each value comes from and when it was last checked (database, sink cursor,
checkpoint job, key adapter). A page shows "unknown", never green, when its source is unreachable (C15).

## 3. Step-up and dangerous actions (C11, C12, C13)

- **Step-up actions:** owner changes, delete/restore org, re-parent, ceilings on partner orgs, signing
  keys, security settings, audit export, client secret rotation, impersonation start, recovery.
- **What step-up means:** a fresh password + MFA (or a passkey) within the last 5 minutes, bound to the
  session.
  - Refreshing the session does not reset the clock, and neither does impersonation or a "remember this
    device" cookie.
  - Permission and target revision are rechecked when the action executes.
  - Unknown assurance means deny.
- **CSRF and rate limits:** every cookie-authenticated mutation (including `/v1/*`) checks `Origin` /
  `Sec-Fetch-Site`. Step-up challenges are rate-limited.
- **Impersonation** is off by default.
  - Turning it on is a `security` setting with its own alert.
  - When on, a session lasts 15 minutes, requires step-up and a reason/ticket, and shows a banner.
  - It can never issue OAuth tokens (contract §4.3.6).
  - It can never perform step-up actions, grants or exports.
  - Every audit row carries both the real actor and the impersonated user.
- **Deletion is soft, for both users and orgs:**
  - Sessions and grants are revoked, memberships frozen, and the email/slug reserved for 30 days.
  - Restoring revalidates everything; old invitations and grants are not revived.
  - The final purge is a separate reviewed job that never deletes audit evidence.
- **Password resets:** staff never see a reset token and never choose a password. Reset links go only to
  allow-listed callback origins, and their delivery is visible.

## 4. Audit log (C06–C10)

### 4.1 Coverage (C06)
Every write path emits an event. CI enforces this: a route-inventory test fails when a mutating Better
Auth, oauth-provider or `/v1` route has no mapping.

| Family | Events |
|---|---|
| Sign-in | `auth.signup`, `auth.login.succeeded\|failed`, `auth.mfa.challenged\|failed`, `auth.password.reset_requested\|reset`, `auth.email.verified`, `auth.logout`, `auth.stepup` |
| OAuth | `oauth.consent`, `oauth.code.issued`, `oauth.token.issued` (sampled payload-free counter, not per token), `oauth.refresh.reuse_detected`, `oauth.token.revoked`, `oauth.denied.no_app_access` |
| Sessions | `session.ended`, `session.grant_revoked` |
| Users | `user.created\|updated\|banned\|unbanned\|deleted\|restored` |
| Orgs | `org.created\|renamed\|reparented\|status_changed\|deleted\|restored`, `org.ceiling.updated` |
| Members / roles | `member.added\|removed\|role_changed`, `invitation.created\|accepted\|revoked\|expired`, `role.created\|updated\|deleted` |
| Apps / clients | `app.registered\|permission_removed\|permission_restored`, `client.created\|updated\|secret_rotated\|disabled` |
| Platform | `platform.staff_changed`, `platform.owner_change_requested\|approved`, `recovery.enabled\|used`, `settings.updated`, `key.rotated`, `impersonation.enabled\|started\|ended` |
| Audit | `audit.exported`, `audit.archived`, `audit.checkpoint_verified\|failed` |

### 4.2 Correctness (C07, N11)
- A change and its audit row are written **in the same transaction, by construction**. Security-state
  tables written by Better Auth carry AFTER INSERT/UPDATE/DELETE triggers that append the audit and
  outbox rows:
  - `user`, `session`, `organization`, `member`, `invitation`, `organizationRole`;
  - `oauthClient`, `oauthClientResource`, `oauthRefreshToken`;
  - plus our own ACL tables.

  Better Auth writes outside our transactions, so wrapping its calls cannot achieve this; triggers can,
  with no fork.
- **Attribution.** The `/v1/admin/*` adapter records an attempt row with an `operation_id` before
  calling Better Auth. The trigger picks up that id (and actor) from a `SET LOCAL` on the same
  connection, or from a request-scoped column. A change without attribution is still audited, as
  `actor_type: unknown`, and it raises an alert.
- Attempts that are denied or fail are separate event types and never imply a change happened. One
  `operation_id` ties an attempt to its result.
- If the audit write fails, the privileged change fails. Sign-in still works while the external sink is
  down (§4.4).

### 4.3 Tamper evidence (C08)
- **Append-only:** the app role has no UPDATE/DELETE grant, and a reject-mutation trigger backs that up.
- **Sequence (N13).** Rows get a database identity `id`; gaps there are allowed. A single sequencer
  job, the only writer, assigns a dense `seq` after commit, in `id` order, and only to rows older than
  the longest allowed transaction (5 min). Gaps in `seq` are therefore real, and they alert.
- **Row digest:** SHA-256 over the RFC 8785 (JCS) canonical JSON of the full row, so anyone can
  recompute it.
- **Hourly checkpoint:** the root (or ordered hash) of the row digests, plus count and `seq` range. It is
  signed by a signer running under a separate identity (separate role and host, KMS-held key) and
  written to the R2 archive bucket with object lock.
- **Daily verification:** runs outside the app identity, checks continuity against the checkpoints, and
  alerts on any gap or mismatch.
- **Schema changes:** who can alter the triggers or schema is limited to the migration role, and every
  migration is itself logged outside the database.

### 4.4 Streaming and retention (C09, C10)
- **Delivery to the security-log system (SIEM):** an outbox table feeds a shipper. It sends OTLP logs to
  Maple and the SIEM, with no sampling for audit records. Sink acknowledgements advance a cursor, and
  lag over 10 minutes or a stopped shipper triggers an out-of-band alert.
- **Retention:** 400 days in the database. Monthly NDJSON archives go to R2 (object lock, 5 years),
  with a checksum verified before rows are purged. If archiving fails, nothing is purged. Legal hold
  blocks purge, and retention changes cannot bypass existing holds.
- **Personal data (PII):** `detail` uses per-event field allowlists; there are never secrets, tokens or
  passwords in it. IP and email are masked without `auth:audit.pii:read`. When an account is deleted, its
  audit rows keep `actor_id`, while email and name move to a separate erasable table (pseudonymization
  that preserves the evidence).
- **Exports:** filters are frozen to the caller's authorized scope, the export is audited, and CSV cells
  are escaped against formula injection.
- The v0 `acl_audit` table is migrated once, then dropped.

## 5. Not in scope
- Billing.
- Per-org login branding beyond what the client metadata themes.
- A user self-service profile beyond Better Auth basics.
- SCIM (add it when a partner asks for directory sync).
