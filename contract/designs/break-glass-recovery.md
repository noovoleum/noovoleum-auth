# Break-glass owner recovery

**Status:** design for review, not implemented. F2a (the database-enforced 1–3 usable platform-owner invariant) is merged at `cffea0ab`; F2b break-glass recovery is not built. No production code, schema migration, credential, or live infrastructure change ships in this PR. Implementation awaits owner answers under *Decisions for the owner* and independent design review.

## Glossary

| Term | Meaning |
|---|---|
| Platform org | The root organization (`kind = 'platform'`) pinned once in `noov_platform.org_id` ([server/acl.ts:58-65](../../server/acl.ts#L58-L65)) |
| Usable owner | An active, unbanned `platform_owner` satisfying `noov_count_platform_owners` ([server/engine-store.ts:135-148](../../server/engine-store.ts#L135-L148)): a passkey, or `twoFactorEnabled` plus one verified `twoFactor` row plus a credential password |
| Sealed recovery credential | A 256-bit random secret held by security in the vault under split custody; PostgreSQL stores only its salted SHA-256 digest in `noov_recovery_credential` |
| Recovery window | One time-boxed (at most 60 minutes) row in `noov_recovery_window` opened by `cli recovery enable --ticket <id>` |
| Recovery identity | One dedicated `user` row (`role = 'user'`, zero org memberships, pinned in `noov_recovery_identity`) unsealed only while a recovery window is open, holding the single capability `auth:recovery.owner:appoint` |
| ACL fence | The `acl_revision` singleton row lock taken `FOR UPDATE` before authorization-state DML ([server/engine-store.ts:91-92](../../server/engine-store.ts#L91-L92), [server/engine.ts:88-92](../../server/engine.ts#L88-L92)) |
| Migration / runtime role | The table-owning DB role used by `cli migrate` and privileged CLI commands versus the restricted `APP_DB_ROLE` used by the server ([server/acl.ts:68-75](../../server/acl.ts#L68-L75), [server/acl.ts:231-242](../../server/acl.ts#L231-L242)) |
| Out-of-tenant channel | An alert destination outside the M365/Teams tenant (SMS, pager, or non-M365 mailbox), required by [contract/CONSOLE.md:77](../CONSOLE.md#L77) |

## Problem

If every `platform_owner` loses their authenticators or leaves the organization, no governed recovery path exists:

- **Console and engine:** `PATCH /v1/engine/staff/:id` requires `auth:platform.staff:manage` and step-up ([server/engine.ts:858-882](../../server/engine.ts#L858-L882)), and refuses adding an owner when two or more owners exist (`409 owner_approval_required`, [server/engine.ts:353](../../server/engine.ts#L353)). Without a reachable owner, no staff member can appoint a replacement.
- **First-time setup:** `setupPlatform` permanently closes once a `bootstrap-owner` audit row or any `platform_owner` membership exists ([server/bootstrap-owner.ts:74-83](../../server/bootstrap-owner.ts#L74-L83)).
- **Database and CLI:** `noov_owner_invariant` ([server/engine-store.ts:149-193](../../server/engine-store.ts#L149-L193)) stops database writes from dropping below one usable owner, but cannot detect lost physical devices or departed holders. Today the only way to add an owner without an existing owner is `cli member <platform-slug> <email> platform_owner` ([server/cli.ts:160-179](../../server/cli.ts#L160-L179)) — single-person, no sealed credential, no ticket, no time window, no alert, and no forced rotation.
- **Alerts:** only `ownerAddedEmail` exists for a sole owner adding a second owner ([server/code-email.ts:42-53](../../server/code-email.ts#L42-L53), [server/engine.ts:885-890](../../server/engine.ts#L885-L890)). Neither Microsoft Teams delivery nor an out-of-tenant alert channel exists.

## Current behaviour and sources

Reviewed at `origin/main` `cffea0ab`. No new npm package is adopted; this design reuses pinned `better-auth`, `@aws-sdk/client-sesv2`, and Node built-ins (`node:crypto`, `fetch`), so no unverified package runtime behaviour is relied upon.

| Source | What exists today |
|---|---|
| [contract/CONSOLE.md:56-81](../CONSOLE.md#L56-L81), [contract/CONSOLE.md:103-121](../CONSOLE.md#L103-L121), [contract/CONSOLE.md:196](../CONSOLE.md#L196) | Binding spec: two-person break-glass (vault split-custody credential + `cli recovery enable --ticket`), 60-minute window, out-of-tenant + email alert, dedicated single-capability account (not global admin), auto-disable + rotate + review; step-up rules; `recovery.enabled\|used` audit names |
| [server/engine-store.ts:91-124](../../server/engine-store.ts#L91-L124), [server/engine-store.ts:135-193](../../server/engine-store.ts#L135-L193), [server/engine-store.ts:213-239](../../server/engine-store.ts#L213-L239) | `noov_invalidation_lock` statement fence on `acl_revision`; `noov_session_active_user` blocks banned-user session inserts; `noov_count_platform_owners` + deferred `noov_owner_invariant` (`NO001`) enforce 1–3 usable owners at commit |
| [server/acl.ts:36-75](../../server/acl.ts#L36-L75), [server/acl.ts:130-160](../../server/acl.ts#L130-L160), [server/acl.ts:183-242](../../server/acl.ts#L183-L242) | `PLATFORM_ROLES` (with `platform_owner` derived as union at line 44), `assertPlatformOwners`, `requireRestrictedRole`, `noov_key_identity` relation-OID owner-only trigger pattern, `AUDITED` privileged/open triggers, `grantRuntime` revokes |
| [server/cli.ts:1-9](../../server/cli.ts#L1-L9), [server/cli.ts:28-36](../../server/cli.ts#L28-L36), [server/cli.ts:128-135](../../server/cli.ts#L128-L135), [server/cli.ts:160-191](../../server/cli.ts#L160-L191) | Secrets via env only (never argv); `asActor` sets `cli:operator`; migration/owner-role commands (`migrate`, `key rotate`, `audit erase`); `cli member` platform-owner path |
| [server/bootstrap-owner.ts:28-72](../../server/bootstrap-owner.ts#L28-L72), [server/bootstrap-owner.ts:111-161](../../server/bootstrap-owner.ts#L111-L161) | `installTransaction` (`acl_revision` lock + 5 s/10 s timeouts); `prepareInstallation` requires all other public tables empty on fresh install (so recovery tables must stay empty during `migrate()`); hashed one-time invite pattern |
| [server/engine.ts:88-178](../../server/engine.ts#L88-L178), [server/engine.ts:333-357](../../server/engine.ts#L333-L357), [server/engine.ts:512-544](../../server/engine.ts#L512-L544), [server/engine.ts:858-892](../../server/engine.ts#L858-L892) | `stepUp()` (`totpVerified` + `tick` 5/5 min + 3-minute replay marker, read-only `noovLiveSession`), `staffChange` (`owner_approval_required`, `separation_of_duties`), post-commit `ownerAddedEmail` dispatch |
| [server/auth.ts:53-75](../../server/auth.ts#L53-L75), [server/auth.ts:130-160](../../server/auth.ts#L130-L160), [server/auth.ts:244-270](../../server/auth.ts#L244-L270) | `noovLiveSession` (read-only), `sendMail` (SES, 5 s timeout), `disabledPaths` keeping `/admin/*` off, 7-day rolling `session` config |
| [server/main.ts:36-46](../../server/main.ts#L36-L46), [server/main.ts:321-364](../../server/main.ts#L321-L364), [server/main.ts:671-690](../../server/main.ts#L671-L690), [server/main.ts:711-718](../../server/main.ts#L711-L718) | `SessionAuthLive`, Better Auth bridge + `NO001`→`409 owner_invariant` mapping, `/v1/*` routing, `sensitivePage` `no-store`/`no-referrer`/`DENY` headers |
| [server/audit-write.ts:28-71](../../server/audit-write.ts#L28-L71), [server/audit-write.ts:92-112](../../server/audit-write.ts#L92-L112), [server/audit-write.ts:133-146](../../server/audit-write.ts#L133-L146) | Strict `fields` allowlist + `acl_audit_pii` split (`writeAudit`), `actorId` (`system:cli`, `user:<id>`, `system:<name>`), `noov_audit_pii_owner` trigger |
| [server/guards.ts:53-95](../../server/guards.ts#L53-L95), [server/guards.ts:472-532](../../server/guards.ts#L472-L532) | `totpVerified`, `tick`, `timingSafeEqual` secret compare, `roleNameGuard` platform-org lock |

## Options

| Option | Disposition |
|---|---|
| Keep `cli member` / direct SQL surgery | Reject: single-person, no sealed vault credential, no ticket or 60-minute bound, no external alert, violates [contract/CONSOLE.md:70-80](../CONSOLE.md#L70-L80) |
| Use Better Auth's global `user.role = "admin"` | Reject: explicitly forbidden ([contract/CONSOLE.md:53-54](../CONSOLE.md#L53-L54), [contract/CONSOLE.md:79](../CONSOLE.md#L79)); native `/admin/*` routes stay disabled ([server/auth.ts:249-253](../../server/auth.ts#L249-L253)) |
| Single CLI command that appoints the owner directly | Reject: collapses host operator and recovery actor into one step, skips the dedicated single-capability recovery identity and CONSOLE §3 step-up confirmation |
| Sealed vault credential + migration-role `cli recovery enable --ticket` + 60-minute single-capability recovery identity + post-commit alerts | **Choose.** Preserves two-person control, DB-enforced non-forgery, unmodified `noov_owner_invariant`, mandatory post-use rotation, and atomic audit |

## Decision

### 1. Flow and data boundaries

```mermaid
sequenceDiagram
  participant V as Vault custodians (Security)
  participant O as Host-CLI operator (Migration role)
  participant P as Postgres (ACL fence)
  participant A as Auth server (Runtime role)
  participant N as Alerts (Email, Teams, Out-of-tenant)

  V->>O: Release split-custody RECOVERY_CREDENTIAL for ticket
  O->>P: cli recovery enable --ticket <id> --operator <ref>
  P->>P: Lock acl_revision; verify digest; consume credential; unseal recovery identity; open 60m window; write recovery.enabled
  P-->>O: Commit; print one-time sign_in_token + ephemeral totp_secret
  O--)N: Post-commit alert: recovery.enabled (no secrets)

  O->>A: POST /v1/recovery/sign-in {sign_in_token}
  A->>P: Lock acl_revision; verify & burn sign_in_token; insert session (expiresAt = window.expires_at)
  A-->>O: Recovery session cookie (__Host-, non-renewable)

  O->>A: POST /v1/recovery/appoint-owner {user_id, ticket_id, method:"totp", code}
  A->>A: Origin check + read-only noovLiveSession + precheck target + verify TOTP
  A->>P: Lock acl_revision; recheck window/target/TOTP; grant platform_owner; assertPlatformOwners + noov_owner_invariant; close window; delete recovery sessions & TOTP; re-ban recovery user; write recovery.used
  P-->>A: Commit (atomic)
  A--)N: Post-commit alert: recovery.used (owners + Teams + out-of-tenant)
  A-->>O: 200 {ok: true, rotation_required: true}

  V->>O: Seal fresh credential in vault
  O->>P: NEW_RECOVERY_CREDENTIAL=... cli recovery rotate
  P->>P: Insert new active digest; write recovery.credential_rotated
```

```mermaid
flowchart LR
  Vault["Vault (split custody plaintext)"] -->|"RECOVERY_CREDENTIAL env"| CLI["cli recovery rotate / enable / revoke (migration role)"]
  CLI -->|"salted SHA-256 digest only"| CredTable["noov_recovery_credential (owner-only, runtime no SELECT)"]
  CLI -->|"open / revoke"| WinTable["noov_recovery_window (owner insert; runtime monotonic transitions only)"]
  CLI -->|"unseal / ephemeral TOTP"| RecUser["noov_recovery_identity + user/twoFactor (role='user', 0 memberships)"]
  CLI -.->|"one-time stdout JSON"| Browser["Operator browser (/recovery)"]
  Browser -->|"POST /v1/recovery/sign-in & appoint-owner"| Server["Auth runtime (APP_DB_ROLE)"]
  Server -->|"acl_revision fence"| WinTable
  Server -->|"owner-invariant trigger (NO001)"| Member["member (platform_owner)"]
  WinTable --> Audit["audit_event + acl_audit / acl_audit_pii"]
  Member --> Audit
  CLI -->|"after commit"| Alerts["Email (SES) + Teams + Out-of-tenant (owner decision)"]
  Server -->|"after commit"| Alerts
```

### 2. What is reused as is

- **Serialization and owner invariant:** every recovery write takes `select revision from acl_revision where one for update` first (`lock_timeout = '5s'`, `statement_timeout = '10s'`), matching `installTransaction` ([server/bootstrap-owner.ts:28-43](../../server/bootstrap-owner.ts#L28-L43)). Owner appointment goes through `assertPlatformOwners(c)` ([server/acl.ts:47-54](../../server/acl.ts#L47-L54)) and the unmodified deferred trigger `noov_owner_invariant` ([server/engine-store.ts:149-193](../../server/engine-store.ts#L149-L193)); `NO001` maps to `409 owner_invariant` ([server/main.ts:360](../../server/main.ts#L360), [server/engine.ts:1081](../../server/engine.ts#L1081)).
- **Audit and PII split:** `noov_audit` triggers (`AUDITED` privileged) and `writeAudit` ([server/audit-write.ts:105-112](../../server/audit-write.ts#L105-L112)) write evidence and erasable sidecar PII atomically in the same transaction.
- **Session and step-up primitives:** read-only `noovLiveSession` ([server/auth.ts:58-67](../../server/auth.ts#L58-L67)), `totpVerified` ([server/guards.ts:86-88](../../server/guards.ts#L86-L88)), `tick` ([server/guards.ts:73-83](../../server/guards.ts#L73-L83)), and the 3-minute replay marker pattern ([server/engine.ts:151-177](../../server/engine.ts#L151-L177)).
- **Owner-only table protection:** the relation-OID `pg_has_role(current_user, relowner, 'MEMBER') is not true` trigger pattern from `noov_key_identity` ([server/acl.ts:140-158](../../server/acl.ts#L140-L158)) and `noov_audit_pii_owner` ([server/audit-write.ts:136-146](../../server/audit-write.ts#L136-L146)), so an older image's `grantRuntime` can never reopen recovery tables on rollback.
- **Email transport:** `sendMail` via SES ([server/auth.ts:133-147](../../server/auth.ts#L133-L147)) with new recovery templates alongside `ownerAddedEmail` ([server/code-email.ts:42-53](../../server/code-email.ts#L42-L53)).

### 3. Sealed credential and schema

Three new tables are created empty in `migrate()` (never seeded in `migrate()`, preserving `prepareInstallation`'s empty-table invariant at [server/bootstrap-owner.ts:59-63](../../server/bootstrap-owner.ts#L59-L63)). All three join `AUDITED` as `"privileged"` ([server/acl.ts:183-190](../../server/acl.ts#L183-L190)), which also brings them under `requireRestrictedRole` ([server/acl.ts:73](../../server/acl.ts#L73)), and carry `noov_invalidation_lock` BEFORE STATEMENT triggers so every writer takes `acl_revision` first (no lock-order inversion). All new trigger functions are `SECURITY INVOKER` (zero new `SECURITY DEFINER` grants to `APP_DB_ROLE`), pin `search_path = pg_catalog, public, pg_temp` (or `pg_catalog, pg_temp` for owner checks), use `TG_RELID` for owner checks, and validate with NULL-safe `is not null` / `is distinct from` predicates.

| Table | Columns & constraints | `APP_DB_ROLE` grant & trigger guard |
|---|---|---|
| `noov_recovery_credential` | `id text primary key`, `salt text not null`, `secret_hash text not null`, `status text not null check (status in ('active','consumed','rotated'))`, `created_at timestamptz not null default clock_timestamp()`, `consumed_at timestamptz`, `rotated_at timestamptz`. Partial unique index `(true) where status = 'active'` (at most one active credential). | `REVOKE ALL` from `APP_DB_ROLE` (no `SELECT`). `noov_recovery_cred_owner` (`BEFORE INSERT/UPDATE/DELETE` + `TRUNCATE`) refuses any non-owner role. |
| `noov_recovery_identity` | `one boolean primary key default true check (one)`, `id text not null unique references "user"(id)`. Column named `id` so `noov_audit` ([server/acl.ts:203](../../server/acl.ts#L203)) captures it automatically. | `SELECT` only (`REVOKE INSERT, UPDATE, DELETE, TRUNCATE`). Owner-only write trigger; write-once once populated. |
| `noov_recovery_window` | `id text primary key`, `credential_id text not null unique references noov_recovery_credential(id)`, `ticket_id text not null check (ticket_id ~ '^[A-Za-z0-9._:-]{1,128}$')`, `operator_ref text not null check (operator_ref ~ '^[A-Za-z0-9._:-]{1,128}$')`, `recovery_user_id text not null references "user"(id)`, `sign_in_token_hash text`, `sign_in_expires_at timestamptz not null`, `opened_at timestamptz not null default clock_timestamp()`, `expires_at timestamptz not null check (expires_at > opened_at and expires_at <= opened_at + interval '60 minutes')`, `status text not null check (status in ('open','used','expired','revoked'))`, `used_at timestamptz`, `appointed_user_id text references "user"(id)`, `closed_at timestamptz`. State `CHECK`s: `open` requires `used_at/appointed_user_id/closed_at` null; `used` requires `sign_in_token_hash` null, `used_at/appointed_user_id/closed_at` non-null, and `appointed_user_id <> recovery_user_id`; `expired`/`revoked` require `sign_in_token_hash/used_at/appointed_user_id` null and `closed_at` non-null. Partial unique index `(true) where status = 'open'`. | `SELECT, UPDATE` only (`REVOKE INSERT, DELETE, TRUNCATE`). `noov_recovery_window_guard` refuses `DELETE`/`TRUNCATE` for all roles; refuses `INSERT` for non-owners; restricts non-owner `UPDATE` to three monotonic transitions on `OLD.status = 'open'` with every immutable column unchanged (`is not distinct from`): (1) burn `sign_in_token_hash -> null` while `OLD.expires_at > clock_timestamp()` and `OLD.sign_in_expires_at > clock_timestamp()`, (2) `open -> used` while `OLD.expires_at > clock_timestamp()`, (3) `open -> expired` once `OLD.expires_at <= clock_timestamp()`. |

**Credential material and rotation:**

- Plaintext secret: 32 random bytes base64url (`^[A-Za-z0-9_-]{43}$`), held by security in the vault under split custody. Never stored in the database, environment files on pods, logs, or audit rows.
- Digest: `SHA-256("noov-recovery-v1:" || salt || ":" || secret)` with a per-row 16-byte random salt, verified with `timingSafeEqual`. Unkeyed against `BETTER_AUTH_SECRET` so secret rotation cannot orphan an unused vault credential.
- Rotation (`NEW_RECOVERY_CREDENTIAL=... cli recovery rotate`, migration/owner role; optional `--generate` for dev/tests): takes `acl_revision FOR UPDATE`, refuses if a live `open` window exists (`window_already_open`), lazily creates `noov_recovery_identity` + its banned `user` row if absent (requiring `noov_platform` pinned first), transitions any prior `active` row to `rotated`, inserts the new `active` row, and writes `recovery.credential_rotated`.
- Mandatory post-use rotation: `cli recovery enable` marks the verified credential `consumed` in the same transaction that opens the window. Once consumed, **zero** active credentials remain, so every subsequent `cli recovery enable` refuses (`no_active_credential`) until security and an operator seal a fresh credential with `cli recovery rotate`.

### 4. Host-CLI enablement and revocation

- `RECOVERY_CREDENTIAL=... cli recovery enable --ticket <id> --operator <ref>` (migration/owner role only; refuses under `APP_DB_ROLE` or unpinned `noov_platform`):
  - Validates `--ticket` and `--operator` against `^[A-Za-z0-9._:-]{1,128}$` and rejects email- or IP-shaped strings (matching `prepareAudit`'s non-PII identifier filter at [server/audit-write.ts:8](../../server/audit-write.ts#L8) and [server/audit-write.ts:82-84](../../server/audit-write.ts#L82-L84); never trusts container `USER`/`whoami`, matching [contract/CONSOLE.md:214-217](../CONSOLE.md#L214-L217)), and checks `RECOVERY_CREDENTIAL` format before taking any lock.
  - Inside one `acl_revision`-locked transaction: (1) closes any `open` row with `expires_at <= clock_timestamp()` to `expired` (writing `recovery.expired`); (2) refuses if a live `open` window exists (`window_already_open`); (3) fetches the single `active` row in `noov_recovery_credential` and constant-time verifies `RECOVERY_CREDENTIAL` (on mismatch or absence, rolls back without consuming); (4) marks that credential `consumed`; (5) unseals `noov_recovery_identity.id` (`banned = false, banExpires = null, twoFactorEnabled = true`), deletes any stale `session` and `twoFactor` rows for it, and inserts one fresh verified ephemeral `twoFactor` row encrypted with `(await auth.$context).secretConfig`; (6) generates a 256-bit one-time `sign_in_token`, stores its salted SHA-256 hash (`sign_in_expires_at = least(clock_timestamp() + interval '15 minutes', expires_at)`), and inserts the 60-minute `noov_recovery_window` row; (7) writes `acl_audit` `recovery.enabled`.
  - Prints `{ window_id, ticket_id, expires_at, sign_in_token, totp_secret }` once to stdout; does **not** refuse when `noov_count_platform_owners` shows `usable >= 1`, because PostgreSQL cannot tell when physical owner devices are lost.
  - After commit: dispatches `recovery.enabled` alerts (Section 7).
- `cli recovery revoke --ticket <id> --operator <ref>` (migration/owner role): inside `acl_revision FOR UPDATE`, closes any live `open` window to `revoked`, deletes recovery `session` and `twoFactor` rows, re-bans `noov_recovery_identity.id`, and writes `recovery.revoked`.

### 5. Recovery identity, capability isolation, and session expiry

- **Dedicated account, never global admin:** one `user` row (`email = 'recovery@auth.noovoleum.internal'`, `emailVerified = false`, `role = 'user'`, `banned = true` whenever closed), zero `account` rows, zero `passkey` rows, zero `member` rows, pinned in `noov_recovery_identity`.
- **Single capability:** `auth:recovery.owner:appoint` is checked exclusively by the recovery handlers against `noov_recovery_identity` + a live `noov_recovery_window`. It is **excluded** from `PLATFORM_ROLES` ([server/acl.ts:36-44](../../server/acl.ts#L36-L44)), `STAFF_ROLES` ([server/engine.ts:333](../../server/engine.ts#L333)), `organizationRole`, and OAuth token claims.
- **Database backstops:**
  - `noov_user_priv` ([server/acl.ts:207-216](../../server/acl.ts#L207-L216)) refuses setting `role <> 'user'` on `noov_recovery_identity.id`.
  - A `BEFORE INSERT OR UPDATE` trigger on `member` (`noov_recovery_no_member`) refuses any membership row for `noov_recovery_identity.id` (the recovery identity can never appoint itself or hold org roles).
  - `noov_session_active_user` ([server/engine-store.ts:115-124](../../server/engine-store.ts#L115-L124)) additionally requires that any `session` inserted for `noov_recovery_identity.id` has a live `noov_recovery_window` (`status = 'open' and expires_at > clock_timestamp()`) and `NEW."expiresAt" <= window.expires_at`.
  - A `BEFORE UPDATE` trigger on `session` (`noov_recovery_session_fixed`) refuses increasing `"expiresAt"` on any session of `noov_recovery_identity.id`.
- **Runtime isolation:** `noov_recovery_identity.id` is rejected on `SessionAuthLive` ([server/main.ts:36-46](../../server/main.ts#L36-L46)), `/v1/engine/*` ([server/engine.ts:537-543](../../server/engine.ts#L537-L543)), `/v1/step-up/email-code`, `/v1/audit/export`, and `/api/auth/*` + `/auth/*` except `POST /api/auth/sign-out` (`GET /api/auth/get-session` returns `null`). It cannot mint OAuth tokens, enrol passkeys, or read staff/settings/audit pages.
- **Session lifecycle at expiry and use:**
  1. `POST /v1/recovery/sign-in` creates the Better Auth session with `expiresAt = window.expires_at` (never 7 days) and `authMethod = null`, and burns `sign_in_token_hash = null` atomically. All `/v1/recovery/*` routes use read-only `noovLiveSession`, so the session is never renewed.
  2. **Immediate self-expiry:** at `clock_timestamp() >= window.expires_at`, both `noovLiveSession` and the in-transaction `window.status = 'open' and window.expires_at > clock_timestamp()` predicate fail closed with zero dependency on a background sweeper.
  3. **On use (`POST /v1/recovery/appoint-owner`):** in the **same** `acl_revision`-locked transaction that appoints the owner and sets `window.status = 'used'`, the server deletes all `session`, `twoFactor`, and `noov:step-up-*` rows for `recovery_user_id` and sets `banned = true, banExpires = null, twoFactorEnabled = false` on `user`. Direct SQL deletion of `session` is safe here because the recovery user can hold zero OAuth grants (no back-channel logout network I/O).
  4. **On natural timeout (unused window):** a lazy cleanup on `/v1/recovery/*`, a periodic sweep (auditing transitions only via `update ... where status = 'open' and expires_at <= clock_timestamp() returning id`, never ticks), or the next `cli recovery` call transitions `open -> expired`, deletes remaining recovery sessions/`twoFactor` rows, re-bans the user, and writes `recovery.expired` once.

### 6. Owner appointment and step-up treatment

- **Routes (canonical host only, `public-v1`, never on `/auth/*` aliases or loopback `PrivateSetup`):**
  - `POST /v1/recovery/sign-in` — `Origin === origin`, `Cache-Control: no-store`, bounded JSON `{ sign_in_token }` (`^[A-Za-z0-9_-]{43}$` validated before any DB write), per-IP rate limit (5 per 5 minutes), constant-time token check (unauthenticated misses write no `acl_audit` row), inserts the `session` row (`expiresAt = window.expires_at`, `authMethod = null`) in the same `acl_revision`-locked transaction that burns `sign_in_token_hash = null`, sets the signed Better Auth session cookie, and writes `recovery.signed_in`.
  - `GET /v1/recovery/status` — read-only `noovLiveSession`, `Cache-Control: no-store`, returns `{ window_id, ticket_id, opened_at, expires_at, owners, usable_owners, candidates }` (bounded search `?q=` returning only active, non-banned, MFA-usable non-owners as `{ id, name, email }`).
  - `POST /v1/recovery/appoint-owner` — `Origin === origin` before session lookup, read-only `noovLiveSession`, `Cache-Control: no-store`, strict body `{ user_id, ticket_id, method, code }`.
  - SPA `/recovery` — canonical host only, added to `sensitivePage` ([server/main.ts:711-716](../../server/main.ts#L711-L716)) for `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.
- **Step-up treatment of the recovery session:**
  - `POST /v1/recovery/appoint-owner` requires an in-request 6-digit TOTP code (`method: "totp"`) verified against the recovery identity's one ephemeral verified `twoFactor` row via `totpVerified` ([server/guards.ts:86-88](../../server/guards.ts#L86-L88)), with the shared 5-tries/5-minute attempt counter (`noov:step-up-attempt:<recoveryUserId>`) and 3-minute replay marker (`noov:step-up-used:<recoveryUserId>:<hmac>`). It uses a dedicated recovery authorization predicate (`noov_recovery_identity` + live `noov_recovery_window`) rather than `platformPermissions` ([server/engine.ts:108-112](../../server/engine.ts#L108-L112)), keeping `STEP_UP_ACTIONS` and `PLATFORM_ROLES` untouched.
  - **Refused methods:** `method: "email"` is explicitly refused (`403 step_up_required` — the recovery identity has no human mailbox and recovery must succeed when M365 or SES is unavailable); passwords, backup codes, and SSO freshness are refused.
  - **Validation before attempt debit:** input schema, `Origin`, live recovery session + open window + `ticket_id` match, and target eligibility precheck all run in a read-only snapshot **before** touching `noov:step-up-attempt:<recoveryUserId>`, matching `PATCH /v1/engine/staff/:id` ([server/engine.ts:860-866](../../server/engine.ts#L860-L866)).
- **Appointment rules under the `acl_revision` lock:**
  1. Re-verify session live, window `open` and `expires_at > clock_timestamp()`, `ticket_id`, and TOTP factor binding + replay spend.
  2. Re-verify nominee is an existing, active, unbanned user who is not `recovery_user_id`, not already a `platform_owner`, and already satisfies `noov_count_platform_owners` usability (passkey OR verified single TOTP + credential password — any user can enrol MFA via Account security before appointment).
  3. Enforce `separation_of_duties` unchanged ([server/engine.ts:355](../../server/engine.ts#L355)): refuse (`409 separation_of_duties`) if the nominee holds `platform_security` and `owners_after >= 2`.
  4. Enforce the 3-owner cap: refuse (`409 owner_cap_reached`) if `owners_before >= 3` (see Owner Decision #2 for atomic replacement when all 3 slots are held by lost owners).
  5. **Suspend second-owner approval:** unlike `staffChange` ([server/engine.ts:353](../../server/engine.ts#L353)), `owners_before >= 2` is permitted for this single action and recorded as `approvalSuspended: true` in `recovery.used`.
  6. Insert or update the nominee's `member` row in `noov_platform.org_id` adding `platform_owner`; call `assertPlatformOwners(c)` ([server/acl.ts:47-54](../../server/acl.ts#L47-L54)); close the window, purge recovery sessions/TOTP, re-ban the recovery user, and write `recovery.used` in the same commit; `noov_owner_invariant` validates at `COMMIT`.

### 7. Alerts after commit

Owner rule overriding the ticket's wording: alerts go to **email and Microsoft Teams only; no Discord, no Telegram**. CONSOLE §1 ([contract/CONSOLE.md:77](../CONSOLE.md#L77)) additionally requires a channel **outside** the M365/Teams tenant (Owner Decision #1).

- **Timing and durability:** every alert runs strictly **after commit**, outside every DB lock, with a 5-second timeout per target. `acl_audit` (`recovery.enabled`, `recovery.used`) is the durable record; a failed send never rolls back a committed recovery (matching [contract/CONSOLE.md:67-69](../CONSOLE.md#L67-L69) and [server/engine.ts:884-890](../../server/engine.ts#L884-L890)).
- **Triggers:** both `recovery.enabled` (dispatched by `cli recovery enable` after commit) and `recovery.used` (dispatched by Auth server after commit; also `recovery.expired` / `recovery.revoked` to close the loop).
- **Destinations:**
  1. **Email (SES `sendMail`, [server/auth.ts:133-147](../../server/auth.ts#L133-L147)):** every `platform_owner` (existing owners, plus the newly appointed owner on `recovery.used`) and optional `RECOVERY_ALERT_EMAILS` (CLI sends destroy their short-lived SES client in `finally`, as [server/cli.ts:58-87](../../server/cli.ts#L58-L87) does). When `AUTH_EMAIL_FROM` is unset, log that email alert was skipped.
  2. **Microsoft Teams (`RECOVERY_TEAMS_WEBHOOK_URL`):** HTTPS-only POST with non-PII facts (`event`, `window_id`, `ticket_id`, `operator_ref`, `appointed_user_id`, `expires_at`) and a note that credential rotation and post-incident review are required.
  3. **Out-of-tenant channel (Owner Decision #1):** outside M365/Teams, carrying the same non-PII alert summary.
- **Failure visibility:** a failed channel logs only the channel and error category (never webhook URLs, secrets, or raw `e.message`) and writes a standalone `recovery.alert_failed` row with `{ windowId, ticketId, channel, reason }`.

### 8. Audit events (CONSOLE §4 style)

All events register in `fields` in [server/audit-write.ts:28-55](../../server/audit-write.ts#L28-L55) (strict non-PII allowlists) and `subjectFields` ([server/audit-write.ts:66-71](../../server/audit-write.ts#L66-L71)) for erasable `acl_audit_pii` sidecars. Every mutation also triggers `audit_event` rows sharing the same `xact`.

| Event (`what`) | Actor (`acl_audit` / `audit_event`) | `detail` allowlist (non-PII) | `acl_audit_pii` subject |
|---|---|---|---|
| `recovery.credential_rotated` | `system:cli` / `cli:operator` | `{ credentialId, previousCredentialId? }` | — |
| `recovery.enabled` | `system:cli` / `cli:operator` | `{ windowId, credentialId, ticketId, operatorRef, expiresAt }` | — |
| `recovery.signed_in` | `user:<recoveryUserId>` | `{ windowId, ticketId, sessionId }` | `ip` (masked without `auth:audit.pii:read`) |
| `recovery.used` | `user:<recoveryUserId>` | `{ windowId, ticketId, orgId, userId, previousRoles, roles, approvalSuspended }` | `email` (linked to appointed `userId`, erasable) |
| `recovery.expired` | `system:recovery-sweep` or `system:cli` | `{ windowId, ticketId }` | — |
| `recovery.revoked` | `system:cli` / `cli:operator` | `{ windowId, ticketId, operatorRef }` | — |
| `recovery.alert_failed` | `system:recovery-alert` or `system:cli` | `{ windowId, ticketId, channel, reason }` | — |

## Controls

| ID | Threat | Enforcement | Proofs |
|---|---|---|---|
| C1 | Single-person break-glass | `cli recovery enable` requires both migration/owner DB role and valid split-custody `RECOVERY_CREDENTIAL`; wrong or missing credential rolls back before consuming | `f2b-1`, `f2b-2` |
| C2 | Credential leakage or replay | Plaintext lives only in vault and `RECOVERY_CREDENTIAL` env (never argv, DB, logs, or audit); salted SHA-256 hash; `APP_DB_ROLE` has no `SELECT`; credential marked `consumed` on enable so rotation is mandatory | `f2b-2`, `f2b-3`, `f2b-5` |
| C3 | Runtime-role window forgery or extension | `APP_DB_ROLE` cannot `INSERT`/`DELETE`/`TRUNCATE` recovery tables; `noov_recovery_window_guard` restricts runtime updates to the three monotonic transitions with immutable columns and 60-minute CHECK | `f2b-5` |
| C4 | Overlapping or lingering windows | Partial unique index on `status = 'open'`; second `cli recovery enable` refused while one is live; immediate DB-clock self-expiry at `expires_at <= clock_timestamp()` | `f2b-4`, `f2b-6` |
| C5 | Privilege creep or global admin | Recovery user has `role = 'user'` (DB-enforced), zero memberships (`noov_recovery_no_member`), capability excluded from `PLATFORM_ROLES`/`STAFF_ROLES`, rejected on all non-recovery `/v1/*` and `/api/auth/*` routes | `f2b-7` |
| C6 | Session survival or renewal | `session.expiresAt` capped to `window.expires_at` (`noov_session_active_user` + `noov_recovery_session_fixed`); read-only `noovLiveSession`; all recovery sessions + TOTP deleted and user re-banned in the appointing commit | `f2b-1`, `f2b-6`, `f2b-7` |
| C7 | Bypassing owner invariant or SoD | Nominee must already satisfy `noov_count_platform_owners` usability; `separation_of_duties` enforced; `assertPlatformOwners` + unmodified deferred `noov_owner_invariant` (`NO001`) run at commit | `f2b-8`, `f2b-9` |
| C8 | Step-up bypass or replay | In-request ephemeral TOTP (`totpVerified`), 5/5 min attempt budget, 3-minute replay marker, email/password/backup-code refused, input/target validated before debit | `f2b-10` |
| C9 | Concurrent double-appointment | `acl_revision FOR UPDATE` serializes concurrent `appoint-owner` calls; loser sees `status = 'used'` and commits nothing (tested at RC and RR) | `f2b-11` |
| C10 | Silent recovery or alert rollback | Atomic `acl_audit` + `audit_event` (`xact`); post-commit email + Teams + out-of-tenant alerts; alert failures never roll back and record `recovery.alert_failed` without leaking URLs/messages | `f2b-1`, `f2b-12` |

## Join map

| Surface | Sees | Never sees |
|---|---|---|
| Console `/recovery` (recovery session) | Active `window_id`, `ticket_id`, `opened_at`, `expires_at`, owner counts, eligible MFA-usable candidate `{ id, name, email }` | Vault credential, hashes, `sign_in_token`, other staff/audit/settings/apps pages |
| Console `/system` & `/audit` (platform staff) | Non-secret state (`sealed` / `rotation_required` / `window_open`), `acl_audit` recovery events (PII masked without `auth:audit.pii:read`) | Credential hash, `sign_in_token`, ephemeral TOTP secret, `RECOVERY_TEAMS_WEBHOOK_URL` |
| Host CLI (`cli recovery ...`, migration role) | `RECOVERY_CREDENTIAL` / `NEW_RECOVERY_CREDENTIAL` via env; one-time `{ sign_in_token, totp_secret }` on stdout at enable | Stored plaintext credential after seal (none exists); appointed owner's password/TOTP |
| Audit (`acl_audit` + `acl_audit_pii` + `audit_event`) | Event names, `windowId`, `credentialId`, `ticketId`, `operatorRef`, `userId`, `approvalSuspended`, `xact`, erasable `email`/`ip` sidecar | `RECOVERY_CREDENTIAL`, `salt`, `secret_hash`, `sign_in_token`, `totp_secret`, webhook URLs, raw SDK errors |
| Alerts (Email, Teams, Out-of-tenant) | Event type, `window_id`, `ticket_id`, `operator_ref`, `expires_at`, appointed owner (name/email in owner email; `user_id` only in Teams / out-of-tenant) | `RECOVERY_CREDENTIAL`, `sign_in_token`, `totp_secret`, DB errors, session cookies |

## Phased delivery

| Phase | Scope | Release gate |
|---|---|---|
| Phase 1 — Engine, CLI, API & email/Teams alerts | Migration DDL + triggers + `grantRuntime` revokes (`noov_recovery_credential`, `noov_recovery_identity`, `noov_recovery_window`); `cli recovery rotate\|enable\|revoke`; `/v1/recovery/{sign-in,status,appoint-owner}` + recovery-user isolation + sweeper; `acl_audit` events; post-commit SES email + Teams webhook alerts; `contract/routes.json` + `contract/CONSOLE.md` update | `f2b-1` through `f2b-12` GREEN on disposable PostgreSQL 18 (each RED on base); `source-check.py` + route-inventory gate + `container-check.py` |
| Phase 2 — Out-of-tenant alert, `/recovery` UI & CLI hardening | Out-of-tenant alert transport (per Owner Decision #1); minimal `/recovery` console screen + `/system` rotation-required status badge; restrict `cli member` from adding `platform_owner` once `owner_enrolled = true` | Phase 1 gates + out-of-tenant delivery/failure proof + Playwright `/recovery` light/dark desktop/390 px suite |

## Proof plan (`test/proofs.test.ts`, disposable PostgreSQL 18)

Every proof starts with `f2b ` (runs in the `rest` CI shard automatically), runs writer paths under `APP_DB_ROLE` (runtime) vs the migration role (CLI), and asserts exact SQLSTATEs and problem+json codes.

| ID & describe label | Behavioural oracle |
|---|---|
| `f2b-1` `f2b end-to-end recovery` | Seed 2 owners (`owner_enrolled = true`), seal credential (`cli recovery rotate`), `cli recovery enable --ticket INC-1 --operator staff_ops`, sign in via `POST /v1/recovery/sign-in`, appoint 3rd MFA-usable user via `POST /v1/recovery/appoint-owner` with valid TOTP. Assert `200`, 3 owners in DB, `approvalSuspended: true` in `recovery.used`, `noov_recovery_window.status = 'used'`, recovery user `banned = true` with 0 sessions and 0 `twoFactor` rows, post-commit email sent to all 3 owners + Teams webhook payload received, and subsequent request with old recovery cookie returns `401`. |
| `f2b-2` `f2b wrong credential refused` | `cli recovery enable` with missing, malformed, or wrong `RECOVERY_CREDENTIAL` fails non-zero; active credential stays `'active'` (not consumed), no window row created, recovery user stays banned. |
| `f2b-3` `f2b rotated and consumed credentials refused` | Rotate credential (`A -> B`): `A` is refused, `B` succeeds; after `B` is consumed (even after window expires/revokes), `B` is refused (`no_active_credential`) until a new `cli recovery rotate` seals `C`. |
| `f2b-4` `f2b second enable while open refused` | With an active `open` window, a second `cli recovery enable` fails (`window_already_open`) and leaves the open window untouched; `cli recovery revoke` closes it cleanly. |
| `f2b-5` `f2b runtime DB role cannot forge or read credential` | As `APP_DB_ROLE`: `SELECT`/`INSERT`/`UPDATE` on `noov_recovery_credential` fails; `INSERT`/`DELETE`/`TRUNCATE` on `noov_recovery_window` fails; `UPDATE` extending `expires_at`, mutating `ticket_id`, or reopening a `'used'` window fails at `noov_recovery_window_guard`. |
| `f2b-6` `f2b expired window and session self-expiry` | Open a window, sign in, advance/set expiry past `clock_timestamp()` (DB clock, polled via `runOut`). Assert `GET /v1/recovery/status` and `POST /v1/recovery/appoint-owner` refuse (`401`/`403`) **before** any sweeper runs; verify sweeper transitions `open -> expired` once, deletes recovery sessions/`twoFactor`, re-bans user, and a second sweep tick writes no duplicate `recovery.expired` row. |
| `f2b-7` `f2b recovery identity isolation and non-admin guards` | Signed-in recovery session is refused on `/v1/me`, `/v1/engine/staff`, `/v1/engine/settings`, `/v1/audit/export`, `/v1/step-up/email-code`, `/api/auth/oauth2/authorize`, and `/api/auth/organization/*`; `GET /api/auth/get-session` returns `null`. Direct SQL attempting `user.role = 'admin'`, inserting a `member` row for `recovery_user_id`, or extending recovery `session."expiresAt"` fails at DB triggers. |
| `f2b-8` `f2b non-usable nominee and owner-invariant enforcement` | Appointing a user without MFA (no passkey, no verified TOTP+password) or a banned user refuses before step-up (`409 nominee_not_usable`) with attempt counter unchanged; appointing when `usable = 0` to a usable nominee succeeds and satisfies `noov_owner_invariant` (`NO001` never bypassed). |
| `f2b-9` `f2b separation of duties and 3-owner cap` | Appointing a `platform_security` holder when `owners_after >= 2` refuses (`409 separation_of_duties`); appointing when 3 owners already exist refuses (`409 owner_cap_reached` / `NO001`), leaving window open and step-up attempt counter unchanged. |
| `f2b-10` `f2b step-up treatment and refusal cases` | `method: "email"`, password, or wrong TOTP code refused; wrong `ticket_id` or bad `user_id` refuses before debiting `noov:step-up-attempt:<recoveryUserId>`; 5 wrong codes return `429`; replaying a used TOTP code refuses (`409 step_up_replayed`); missing/foreign `Origin` returns `403 invalid_origin` before session lookup. |
| `f2b-11` `f2b concurrent appoint-owner race (RC and RR)` | Two parallel `POST /v1/recovery/appoint-owner` requests for two different usable nominees race on separate clients (`Promise.all`, verified lock wait via `pg_blocking_pids`, tested at RC and RR): exactly one commits, exactly one owner is added, window ends `'used'`, no deadlock. |
| `f2b-12` `f2b post-commit alert failure does not roll back` | Mock SES 500 (all attempts) and Teams webhook 500: `recovery.enabled` and `recovery.used` still commit, owner is appointed, `recovery.alert_failed` records channel + error category with zero webhook URL or raw error message in `detail`. |

## Decisions for the owner

1. **Out-of-tenant alert channel (required by [contract/CONSOLE.md:77](../CONSOLE.md#L77); no Discord, no Telegram):** Which transport outside M365/Teams should receive break-glass alerts alongside SES email and Microsoft Teams?
   - **Recommended default:** **AWS SNS SMS** to an owner-maintained E.164 on-call phone list (`RECOVERY_ALERT_SMS_NUMBERS`) — reuses the existing AWS account/IAM model with no new vendor. If regional SMS sender registration is not ready before Phase 2, fall back to a dedicated **out-of-tenant security mailbox** (non-M365 domain) via SES, or **PagerDuty / Opsgenie** if an incident pager is already adopted.
2. **All three owner slots occupied by lost owners (`owners = 3`):** `noov_owner_invariant` caps `platform_owner` at 3 ([server/engine-store.ts:176](../../server/engine-store.ts#L176)). Should Phase 1 refuse at cap (`409 owner_cap_reached`), or allow `POST /v1/recovery/appoint-owner` to take an optional `replace_user_id` (allowed **only** when `owners = 3`) that removes `platform_owner` from one named lost owner and grants it to the new usable nominee in the same deferred-trigger transaction?
   - **Recommended default:** **Refuse at cap in Phase 1** (strictly matching "appoint one owner" in [contract/CONSOLE.md:78](../CONSOLE.md#L78)), and add the atomic `replace_user_id` (only when `owners = 3`) if the owner expects production to routinely run at 3 owners.
3. **Vault split-custody assembly:** Confirm the operational split-custody procedure for `RECOVERY_CREDENTIAL` — **recommended default:** two 128-bit halves held by two separate security custodians in the vault, combined only at `cli recovery enable` into the 256-bit `RECOVERY_CREDENTIAL` env value (Auth stays vault-agnostic and verifies only the combined secret's salted SHA-256 digest).
4. **Post-recovery review opening ([contract/CONSOLE.md:80](../CONSOLE.md#L80)):** Should "a review is opened" be satisfied by operator runbook linking to `--ticket <id>` in Kaneo (triggered by the Teams/email/out-of-tenant alerts + `recovery.used` audit row), or should Auth call an external tracker API?
   - **Recommended default:** **Operator runbook keyed on `--ticket <id>`** — avoids placing Kaneo write credentials inside the Auth runtime.
