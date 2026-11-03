# noovoleum-auth system console (DRAFT R1)

This is the platform-admin half of the console. The org-admin half (members, roles, ceiling) already
exists. R1 folds in the R1-console review; finding ids (C01…C15) are cited inline.
Ground rule: every console action goes through **new** `/v1/admin/*` endpoints that check our
permissions first. Better Auth's native admin and organization endpoints are never exposed to the
browser directly (C02).

## 0. Who is a platform admin

1. **The platform org.** It is the root org (`kind: platform`, slug `noovoleum`). It cannot be deleted or
   re-classified. Platform staff are members of it.
2. **Platform roles are fixed, not editable (C01).** Their permissions on the `auth` app are defined in
   code and versioned with the contract; they are not stored as editable custom roles. Org-level
   custom roles cannot hold any `auth:platform.*` permission. A role edit can never exceed the editor's
   own permissions or the platform role boundaries.

   | Role | `auth:` permissions (summary) | Can never |
   |---|---|---|
   | `owner` | everything | — |
   | `admin` | orgs, users, apps/clients, ceilings, sessions, audit read | change owners, security settings, signing keys, audit export |
   | `security` | security settings, IdP connections, sessions, keys, audit read + export | create orgs/users, grant roles |
   | `auditor` | read everything, including audit | any write |
   | `support` | read users/orgs, resend invites, revoke a user's sessions | role, ceiling, client or settings changes |

3. **Separation of duties.** `owner` and `security` cannot be held by the same person while there are
   ≥ 2 owners. Nobody can grant a role to themselves.
4. **No flag in tokens.** Platform powers never appear as a token flag (contract §4.3.4, C03). Every
   `/v1/admin/*` request recomputes the caller's current permissions from the database. A missing
   membership, catalog entry or ceiling, or a lookup error, means deny.
5. **Better Auth's global `user.role = "admin"`** is not used for people. It is held by no account in
   normal operation (see §3, recovery).

## 1. Owners and recovery (C04)

- **Owner count.** There must be 1–3 *usable* owners: not banned, not deleted, with MFA enrolled. Every
  path that could drop below 1 is rejected in the same database transaction as the change (row lock
  on the platform-org owner set). This covers role change, leave, removal, ban, deletion and IdP
  unlink.
- **Adding an owner or transferring ownership** needs the approval of a second owner, when one exists.
  With exactly 1 owner, the owner can add a second owner alone (step-up + external alert). It can
  never deadlock.
- **Break-glass recovery,** for when every owner is lost:
  - A local recovery account, disabled by default and outside SSO and Authentik.
  - It is enabled only by a host-level CLI on the auth server (`cli recovery enable --ticket …`), so
    shell access plus a ticket is the second factor.
  - Valid for 60 minutes; it fires an out-of-band alert (email + Teams to all security contacts).
  - Its only power is to appoint one owner.
  - Afterwards it disables itself, and its credentials are rotated.

## 2. Pages

| # | Page | Read needs | Write actions (permission) | Scope rule (C05) |
|---|---|---|---|---|
| 1 | **Platform overview**: counts, logins 24 h ok/failed, refresh-reuse detections, webhook failures, audit-sink lag, key age | `auth:platform.read` | — | platform only |
| 2 | **Organisations**: tree, kind, status, owners, member count, ceiling %, apps, origin | `auth:org.read` | create (incl. child), rename, re-parent, suspend, approve `pending_review`, soft-delete / restore (`auth:org.manage`) | platform: all; org admin: own subtree only if the role is `subtree` |
| 3 | **Org detail**: profile, owners, members, roles, ceiling, children, apps, that org's audit | `auth:org.read` | org-owner actions + ceiling (`auth:org.ceiling`) | as 2 |
| 4 | **Users**: search, memberships, last sign-in, MFA, status | `auth:user.read` | invite, send reset link (never set a password), ban/unban, soft-delete / restore (`auth:user.manage`) | platform only |
| 5 | **User detail**: memberships, sessions, linked IdPs, that user's audit | `auth:user.read` | revoke sessions, remove from org, change role per org | platform only |
| 6 | **Platform staff**: members, platform roles, owners, pending approvals | `auth:platform.read` | add/remove staff, change role (`auth:platform.staff`); owner changes (`owner` only) | platform only |
| 7 | **Apps & clients**: catalog + which roles use each permission, tombstones, OAuth clients (redirect URIs, registration policy, first-party, contract majors, last used) | `auth:app.read` | create/disable client, rotate secret (shown once), edit redirect URIs, set registration policy (`auth:app.manage`) | platform only |
| 8 | **Sessions**: browser sessions + the OAuth grants (apps) hanging off each, residual token lifetime, back-channel delivery state (C14) | `auth:session.read` | end session (ends all its app grants; the affected apps are shown before confirming), revoke one app grant (`auth:session.revoke`) | platform: all; org admin: sessions of their members, own subtree |
| 9 | **Audit log**: filters on time, actor, org (+ descendants), app, action, outcome, IP | `auth:audit.read` | export (`auth:audit.export`, step-up; exports are audited) | platform: all; org admin: events whose `org_path` is within their subtree; IP/email masked unless `auth:audit.pii` |
| 10 | **Security settings**: password + MFA policy (platform / per org), lifetimes, email domains, rate limits, IdP connections, impersonation switch | `auth:settings.read` | edit (`auth:settings.manage`, step-up, before/after audited) | platform only |
| 11 | **System**: signing keys, version/migrations, webhook endpoints + delivery log, audit sink and archive status, last checkpoint verification | `auth:system.read` | rotate key, retry webhook, test sink (`auth:system.manage`, step-up) | platform only |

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

### 4.2 Correctness (C07)
- A change and its success event are written **in the same transaction**. Where Better Auth performs the
  write itself, the `/v1/admin/*` adapter wraps it in that transaction, or the action stays disabled
  until it does.
- Attempts that are denied or fail are separate event types and never imply a change happened. One
  `operation_id` ties an attempt to its result.
- If the audit write fails, the privileged change fails. Sign-in still works while the external sink is
  down (§4.4).

### 4.3 Tamper evidence (C08)
- **Append-only:** the app role has no UPDATE/DELETE grant, and a reject-mutation trigger backs that up.
- **Sequence:** every row has a gap-free `seq`.
- **Hourly checkpoint:** a job signs a checkpoint `{seq range, count, sha256 of rows}` with a key the app
  does not hold, and writes it to the R2 archive bucket with object lock.
- **Daily verification:** a job verifies continuity against the checkpoints and alerts on any gap or
  mismatch.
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
  passwords in it. IP and email are masked without `auth:audit.pii`. When an account is deleted, its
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
