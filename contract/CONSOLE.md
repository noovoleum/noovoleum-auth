# noovoleum-auth system console (DRAFT R0)

Scope: the platform-admin half of the console (the org-admin half — members, roles, ceiling — exists).
Built on Better Auth's admin + organization endpoints wherever they exist; new code only where marked **new**.

## 0. Who is a platform admin

One model, no second permission system: the **platform org** (`kind: platform`, slug `noovoleum`)
is an ordinary org. Platform staff are its members; their platform powers are permissions of the
registered app `auth` (`auth:org:manage`, `auth:user:manage`, `auth:audit:read`, …) granted through
ordinary roles in that org.

| Platform role (seeded, editable) | Holds |
|---|---|
| `owner` | everything; at least 1 and at most 3 owners; ownership transfer needs a second owner's approval |
| `admin` | orgs, users, apps/clients, ceilings, sessions; not owner management, not security settings |
| `security` | security settings, sessions, IdP connections, audit read/export |
| `auditor` | read-only on everything incl. audit; no writes |
| `support` | read users/orgs, resend invites, revoke a user's sessions; no role/ceiling changes |

`platform_admin` in tokens (contract §4.7) becomes derived: true iff the user is a member of the platform
org. Better Auth's global `user.role = "admin"` is used only as the bootstrap break-glass account.

## 1. Pages

| # | Page | Shows | Actions | Source |
|---|---|---|---|---|
| 1 | **Platform overview** | orgs / users / active sessions / apps counts, logins 24h (ok vs failed), refresh-reuse detections, webhook failures, key age | — | **new** `/v1/admin/stats` |
| 2 | **Organisations** | tree view (parent → children), kind, owners, member count, ceiling %, apps used, created | create (incl. child), rename, re-parent, suspend, delete (soft, 30-day restore) | BA `organization/*` + **new** parent/kind/suspend fields |
| 3 | **Org detail** | profile, owners, members, roles, ceiling, child orgs, apps, sessions, that org's audit | everything an org owner can do, plus ceiling | existing pages, admin-scoped |
| 4 | **Users** | all users, search, orgs + roles per user, last sign-in, MFA status, status (active/banned) | create/invite, reset password (sends link, never sets one), revoke sessions, ban/unban, delete (soft) | BA `admin/*` |
| 5 | **User detail** | profile, memberships across orgs, sessions (device, IP, last seen, service), linked IdPs, that user's audit | revoke one/all sessions, remove from org, change role per org | BA `admin/list-user-sessions` etc. |
| 6 | **Platform staff** | platform org members + platform roles; who is owner | add/remove staff, change platform role, transfer ownership (two-owner approval) | platform org = §0 |
| 7 | **Apps & clients** | registered apps + catalog (+ which roles use each permission), OAuth clients (redirect URIs, first-party flag, last used), registration credentials | create/disable client, rotate secret (shown once), edit redirect URIs, revoke registration credential | `/v1/apps` + oauth-provider admin endpoints |
| 8 | **Sessions** | live sessions across all users/services, filter by org/app/IP | revoke, revoke all for org | BA sessions + **new** list-all |
| 9 | **Audit log** | every event (§2), filters: time, actor, org (incl. descendants), app, action, outcome, IP; detail drawer with before/after | export CSV/NDJSON (export is itself audited) | **new** `/v1/admin/audit` |
| 10 | **Security settings** | password policy, MFA required (platform-wide / per org), session + token lifetimes, allowed email domains per org, rate limits, IdP connections (Authentik) | edit (security role, re-auth required, audited with before/after) | **new** `/v1/admin/settings` |
| 11 | **System** | signing keys (age, next rotation), version, DB/migrations, webhook endpoints + delivery log, SIEM sink status | rotate key now, retry webhook, test SIEM | **new** |

Every write action: requires the matching `auth:*` permission, writes an audit event, and for
destructive/privilege actions (delete org, transfer ownership, rotate keys, security settings,
impersonation) requires re-authentication within the last 5 minutes.

**Impersonation is OFF by default** (setting, security role to enable; every session banner-marked,
time-boxed 15 min, audited with reason). Matches the "sensitive capabilities off by default" rule.

## 2. Audit log (one table, append-only)

`audit_event`: `id` (ULID), `at`, `actor_type` (user|app|system), `actor_id`, `actor_email` (snapshot),
`acting_org_id`, `target_type`, `target_id`, `org_id` + `org_path` (for "this org and descendants"),
`app`, `action`, `outcome` (success|failure|denied), `ip`, `user_agent`, `request_id`, `session_id`,
`detail` jsonb (before/after for changes; never secrets, never passwords, never full tokens).

- Append-only: no UPDATE/DELETE grant for the app role + reject-mutation trigger (same pattern as traceability).
- Action names are dotted and versioned with the contract (additive only): `auth.login.succeeded`,
  `auth.login.failed`, `auth.mfa.challenged`, `auth.logout`, `token.refresh.reuse_detected`,
  `session.revoked`, `user.created|banned|deleted`, `member.added|removed|role_changed`,
  `role.created|updated|deleted`, `org.created|renamed|reparented|suspended|deleted`,
  `org.ceiling.updated`, `app.registered`, `client.created|secret_rotated|disabled`,
  `settings.updated`, `key.rotated`, `impersonation.started|ended`, `audit.exported`.
- Org admins see their org's (and descendants') events only; platform `auditor`/`security` see all.
- Retention: 400 days hot (setting); older rows archived monthly (NDJSON, write-once bucket) before purge.
- Streaming: every event also goes out as an OTel log record (→ Maple / SIEM) so detection does not depend
  on this database. Failed logins and reuse detections are the first alert rules.
- Replaces the v0 `acl_audit` table (migrated once).

## 3. Not in scope (say so, add later when asked)

Billing, per-org branding of the login template (lives in each service), user self-service profile page
(Better Auth basics only), SCIM provisioning (add when a partner asks for directory sync).
