# noovoleum-auth system console (DRAFT R1.4)

This is the platform-admin half of the console. The org-admin half (members, roles, ceiling) already
exists. R1 folds in the R1-console review; finding ids (C01…C15) are cited inline.
Ground rules:
- Every console action, org-admin and platform alike, goes through **new** `/v1/admin/*` or `/v1/*`
  endpoints that check our permissions first (C02, N12).
- Better Auth is mounted behind an **allow-list** of native paths: sign-in, factors, OAuth and session
  self-service. Every other native path is listed in `disabledPaths`, including all `/admin/*`, org
  create/delete, role CRUD, member and invitation mutations, and `/oauth2/*-client*`. Org deletion is
  also disabled (`disableOrganizationDeletion: true`).
- The service-domain ingress (option B) forwards only the `public-alias` paths in §5.
- A CI route-inventory test asserts the allow-list, so any newly mounted mutating route fails CI.

## 0. Who is a platform admin

**On screen they are "instance admins"** (owner decision, 2026-12-23), so that nobody mixes them up with an organization's own
owner and admin. Stored names, permissions and URLs keep `platform`:

| Stored | On screen |
|---|---|
| the platform's pages | Instance settings |
| `platform_owner` | Instance owner |
| `platform_admin` | Instance manager |
| `platform_security` | Security manager |
| `platform_auditor`, `platform_support`, `platform_developer` | Auditor, Support, Developer |
| an org's ceiling | Apps and features |

These roles are shown only in Instance settings, never on an organization's own pages, Noovoleum's included.

1. **The platform org.** It is the root org (`kind: platform`, slug `noovoleum`). It cannot be deleted or
   re-classified. Instance admins are members of it, and so are people who only need app access.
2. **Platform roles are fixed, not editable (C01, N1).**
   - Their `auth:*` permissions are defined in code and versioned with the contract.
   - They are **not** Better Auth predefined roles, which would be valid in every org. Their names are
     reserved, and before-hooks reject them in every org except the platform org (contract §3.6).
   - Reserved-app permissions (`auth:*`, `platform:*`, `system:*`) exist only in the platform org;
     `*:*` never expands to them elsewhere (contract §3.5).
   - Org admins get their console powers from a fixed **tenant-admin capability set**: manage members,
     roles and invitations of their own org, read their own org's audit. This set is tied to the
     tenant `owner`/`admin` roles in code, not to `auth:*` grants.
   - **Tenant roles never apply in the platform org (R4-M1).** Better Auth makes an org's creator its
     `owner`; in the platform org that membership grants nothing. Assigning, removing or inviting any
     `platform_*` role requires `auth:platform.staff:manage` plus step-up, and `platform_owner` changes
     also follow §1.
   - **App access there comes from templates only** (contract §3.5). Holders of `auth:org:manage` add and
     remove plain members and manage the templates, shown as roles (Members and Roles). That never reaches a
     `platform_*` role: a member who holds one is managed on Instance admins only. Removing someone's
     last platform role ends the membership, and their app access with it, unless they also hold
     another role there (`member`, or an old `owner` or `admin`): then the app roles they hold
     still apply until they are taken away.

   | Role | `auth:` permissions (summary) | Can never |
   |---|---|---|
   | `platform_owner` | everything the platform org's ceiling allows | — |
   | `platform_developer` | `auth:developer.docs:read`, `auth:developer.design:read` (independently gated) | System administration and API execution |
   | `platform_admin` | `auth:org:*`, `auth:user:*`, `auth:app:*`, `auth:org.ceiling:manage`, `auth:session:*`, `auth:audit:read` | change owners, security settings, signing keys, audit export |
   | `platform_security` | `auth:settings:*`, `auth:system:*`, `auth:session:*`, `auth:audit:read`, `auth:audit:export`, `auth:audit.pii:read` | create orgs/users, grant roles |
   | `platform_auditor` | every `…:read` except `auth:audit.pii:read` and secret/recovery material; PII needs a separate grant | any write, test or retry action |
   | `platform_support` | `auth:user:read`, `auth:org:read`, `auth:invitation:resend`, `auth:session:revoke` | changes to roles, ceilings, applications or settings |

   All strings follow contract §2 (`app:resource:action`). Wildcards in this table are documentation
   shorthand, expanded into exact catalog strings in code, never stored. A release vector validates the
   catalog against the grammar (N2). Tenant `owner`/`admin` are different roles and remain tenant-only.

3. **Separation of duties.** `platform_owner` and `platform_security` cannot be held by the same
   person while there are ≥ 2 owners. Nobody can grant a role to themselves. Removing one's own role (a
   strict subset of the roles held) is allowed, with step-up and the owner invariant, so a sole owner who
   also holds `platform_security` drops it before adding a second owner.
4. **Only listed mail domains.** An instance role can be given to, and used by, only an account whose verified address is on a
   domain in `INSTANCE_ADMIN_DOMAINS`: the part after its only `@`, in lower case, equal to a listed domain.
   - Signing in is the same for everyone. Instance admins use their own account and any sign-in method; the only difference is
     that they see Instance settings.
   - The list is deployment configuration. `cli migrate` stores it, the runtime role can only read it, and the console cannot
     change it. The server does not start without it, or when its own value differs from the stored one.
   - `noov_instance_admin` in the database is the one check. Every use of a role asks it, so an address that changes, loses its
     verification or is written by hand gives nothing. A trigger on `member` asks it for every role being added, however it is
     added: `409 instance_admin_domain`. Taking roles away is always possible.
   - An owner who fails it is not a usable owner (§1), so the last one who passes cannot be removed, suspended or moved to
     another address. Every migration that would leave no usable owner
     stops and rolls back: no active owner passes or, once an owner has enrolled a second factor, none who passes has one.
     The way out is on the version that is still running. For a missing second factor: add a passkey or an authenticator.
     For an unverified address: link staff SSO from a signed-in session, or add a passkey and then sign in with an email
     code. The code alone is refused for a sole owner with a password and an authenticator, because it removes the password first.
   - No SSO connection can claim a listed domain, and a list naming a domain that a connection already has stops the deploy.
5. **No flag in tokens.** Platform powers never appear as a token flag (contract §4.3.4, C03). Every
   `/v1/admin/*` request recomputes the caller's current permissions from the database. A missing
   membership, catalog entry or ceiling, or a lookup error, means deny.
6. **Better Auth's global `user.role = "admin"`** is not used for people. It is held by no account in
   normal operation (see §1, recovery).

## 1. Owners and recovery (C04)

- **Owner count.** There must be 1–3 *usable* owners: active, not banned, on a listed domain (§0.4), with MFA satisfied, either
  by a local second factor (Better Auth `twoFactor`/passkey plugins, which must be enabled) or by an
  IdP assertion whose `amr` includes `mfa` (N14). The installation-key protected browser setup creates the first owner, and the
  invariant is enforced from that owner's first MFA enrolment onward. Every
  path that could drop below 1 is rejected in the same database transaction as the change (row lock
  on the platform-org owner set). This covers role change, leave, removal, ban, deletion and IdP
  unlink.
- **Adding an owner or transferring ownership** is a direct change by any owner: step-up plus an external
  alert, up to three owners (owner decision 2026-12-24; it needed a second owner's approval before, while any
  owner could already remove the others alone). The API still takes a request for approval instead (page 12). The alert
  is an email to every owner, the new one included, sent after commit on both paths; the audit row is the durable
  record (a failed send is not retried). With no mail sender configured (`AUTH_EMAIL_FROM` unset) the add still
  succeeds and the server logs that the alert was skipped.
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
| 2 | **Organisations**: tree, kind, status, owners, member count, ceiling %, apps, origin | `auth:org:read` | create (incl. child), rename, re-parent, suspend, set / clear `pending_review`, soft-delete / restore (`auth:org:manage`) | platform: all; org admin: own subtree only if the role is `subtree` |
| 3 | **Org detail**: profile, owners, members, roles, ceiling ("Apps and features"), children, apps, that org's audit | `auth:org:read` | org-owner actions + ceiling (`auth:org.ceiling:manage`) | as 2 |
| 4 | **Users**: search, memberships, last sign-in, MFA, status | `auth:user:read` | invite, send reset link (never set a password), ban/unban, soft-delete / restore (`auth:user:manage`) | platform only |
| 5 | **User detail**: memberships, sessions, linked IdPs, that user's audit | `auth:user:read` | revoke sessions, remove from org, change role per org | platform only |
| 6 | **Instance admins**: who holds which platform role, owners, and the elevation requests of page 12 | `auth:platform:read` | add/remove staff, picked from the users on a listed domain (§0.4), and change role (`auth:platform.staff:manage`), directly; owner changes (`platform_owner` only) too (§1) | platform only |
| 7 | **Apps & clients**: catalog + which roles use each permission, tombstones, OAuth clients (redirect URIs, API audience, registration policy, first-party, contract majors, last used) | `auth:app:read` | create/disable client, rotate secret (shown once), edit redirect URIs, edit API audience (breaks tokens and agent clients issued for the old audience; already-minted access tokens stay valid until they expire (default 5 min); re-provision agent clients after), set registration policy (`auth:app:manage`) | platform only |
| 8 | **Sessions**: browser sessions + the OAuth grants (apps) hanging off each, residual token lifetime, back-channel delivery state (C14) | `auth:session:read` | Platform only: end session (ends all its app grants; the affected apps are shown before confirming), revoke one shared app grant (`auth:session:revoke`) | platform: all. Org admin: "revoke this org's app access" for a member, which writes a per-user/org/app revocation record that issuance, refresh, overflow and decisions all honour. It never touches the shared refresh token or session, and shows the remaining token lifetime (≤ 300 s). No IP/UA without `auth:audit.pii:read` (N15, R3-M4) |
| 9 | **Audit log**: local-day groups of time, actor and action, with at most one tag (a proven access addition, blocked action or agent). Select a row for the exact time, people, IDs, fields and unmodified record; on a phone Back returns to that row. Load more follows the cursor. The address keeps search, period (7, 30 or 90 local days, all time or own dates), person, `group`, and the additional filters (type, class, subject and action prefix), except what can be personal data: a person typed as anything but an ID, and the search text of a reader with the full view, stay in the tab. Both reads and exports match `group` against fixed event names before paging: `people` (membership and accounts), `roles` (role definitions, app roles and instance access), `agents` (agent activity, not offered in organizations), `settings` (organization, app and sign-in configuration). Omit for all events, including unclassified ones. Invalid groups return 400. When `actor` is an address, `actorId`, if available, supplies the person filter. `type` and `subject` are exact matches on the row's semantic outbox type and subject (`org:…`, `user:…`, `app:…`, `detection:…`). The evidence log holds audit-class rows only, so the page offers the `contract` and `approval` classes as not in this log | `auth:audit:read` | export (`auth:audit:export`, step-up; exports are audited and freeze the current filter scope) | platform: all. Org admin or holder of `audit:read`: only events whose `org_path` **as stored at write time** is within their current subtree; never user-level events, never detection alerts (`security.alert` is platform-only, whatever org it is about); a re-parent never reveals events from before the move (N15). Instance staff with `auth:audit.pii:read` see the stored values; without it they see masked stored values. A caller who is both an org owner or admin and holds `auth:audit.pii:read` gets the full view. An org owner, admin or holder of `audit:read` gets the organization view: `actor` is the stored pseudonym (never a sidecar address) and `detail` carries no sidecar email or name, not even masked (IP stays, masked); `actorName`/`actorEmail` and `personName`/`personEmail` come from `user` only when the person is a member of that organization now, not deleted, and joined before the event (`member."createdAt" <= at`); a blank member name falls back to the email; a user row without an eligible member always says `Someone outside this organization` (erased or not) without an address, instance admins included; system and client actors get no label; an invitation shows its stored address only on its own row of this organization, never by looking the person up; `q` searches the event name only; the actor filter takes `user:<id>`, `client:<id>` or `system:<id>` and refuses an address. Erasure wins: no name on a row with an erased copy, nor for events at or before the person's latest `audit.pii_erased`. The join time comes from the application's clock on Better Auth's paths, so with a skewed clock a join event can say outside. Export stays for instance staff |
| 10 | **Security settings**: password + MFA policy (platform / per org), lifetimes, email domains, rate limits, IdP connections, impersonation switch | `auth:settings:read` | edit (`auth:settings:manage`, step-up, before/after audited) | platform only |
| 11 | **System**: signing keys (`not_before`, age, next rotation), version/migrations, webhook endpoints + delivery log, audit sink and archive status, last checkpoint verification | `auth:system:read` | request key rotation (`not_before = now + 24 h`, contract §4.2), retry webhook, test sink (`auth:system:manage`, step-up). A console rotation request writes only an audited pending row; it never writes a signing key. An operator runs `cli key rotate --requests` as the owner/migration role to publish the key and mark the row done or failed, because the runtime role must not write signing keys (JWKS publishes every stored row). The System page lists pending, done and failed requests. A scheduled owner job is not part of this flow. Its Changelog section lists the last 100 merges to `main` with the version each one became; the image build writes the list from git, and the version in the sidebar opens it | platform only |
| 12 | **Access requests**, on page 6 (`/approvals` leads there): pending elevation requests ordered by decision deadline, recent history with self-approval / withdrawal / expiry markers. | `auth:platform:read` | approve / deny (`elevationDecide` capability, step-up), withdraw own request (`elevationRequest` capability) | platform only |

Every page shows where each value comes from and when it was last checked (database, sink cursor,
checkpoint job, key adapter). A page shows "unknown", never green, when its source is unreachable (C15).

### Approval Settings (`/approvals/settings`)

Two sides, kept in the address: Personal (the default) and Organization, the organization chosen in the top
bar. The switch appears only for those who may set limits there: the organization's active owner or admin, or
instance staff with `auth:org:manage` (only the latter for the platform organization). Opening the address
without that right shows the personal side and asks nothing of the limits routes; a refusal from the server is
said plainly. One editor serves both sides. The organization side says "Members choose" for no limit, "Always
ask" and "Blocked". "Members choose" for a group
needs no list from the app; a single exception under an asking or blocked group needs the live list this
administrator can see here. The personal side shows an organization's ask as a locked lower bound ("Set by"
and its name), and its block as a lock when it covers every organization the person has there, else as a
note ("Blocked in" and its name).

## 3. Step-up and dangerous actions (C11, C12, C13)

- **One rule for every write** (`stepUp` in `server/engine.ts`; the table is `server/confirmation.ts`): every write
  under `/v1` and every sign-in method route is listed with what it asks. A write that is not listed is refused
  (`404 not_found`), and so is a path that could name two routes.
- **Taking access away, when it can be put back, asks nothing:** suspending a user, ending a session, suspending an
  organization, turning an app off, the name of an app or of an agent client, a role request other than owner, an agent's
  change that the app marked `undoable` or that only adds, and asking to be asked more often. Such a request still needs
  a live session, an active person and the permission, checked again inside the action's transaction.
- **Letting somebody in, deleting, and what changes how people sign in ask, and one confirmation lasts ten minutes:**
  adding, reactivating or restoring a user; restoring or reactivating an organization; turning an app on; deleting or
  moving an organization; the audit export; registering or changing an app (its secret, redirect addresses, audience,
  launch address, access to profile and email, where its permissions come from); an agent client; an SSO connection and
  its domain check; connecting an agent; approving an agent's change that cannot be undone, with "Don't ask again", or
  asking to be asked less; sign-in security settings; signing-key requests; staff roles other than owner, Developer
  access, a request for the owner role and approving a role request. When such an action commits with a passkey, an
  authenticator code or, where the PIN is allowed, the PIN, the same transaction writes one confirmation for that person
  and that browser session, good for ten minutes from then. Within those ten minutes the next such action from that
  session needs no proof. Use never extends the time.
- **What always asks:** making or removing an instance owner, directly or by approving a request, and the person's own
  passkey, PIN and authenticator. An earlier confirmation covers none of these, and a changed passkey, PIN or
  authenticator ends every confirmation of that person, in every session.
- **Two things are needed to reuse a confirmation:** the row (`verification`,
  `noov:step-up-window:<strong|pin>:<person>:<session>`) and a cookie that the confirming answer set
  (`__Host-noov.confirm.<strong|pin>`: `HttpOnly; Secure; SameSite=Strict`, gone with the ten minutes). The row holds
  only the cookie's hash. A strong confirmation, by passkey or authenticator, covers every action in the group. One by
  PIN covers only the actions that take a PIN: it never covers a strong action and never shortens a strong confirmation.
- **Checked before the action, and again inside its transaction:** the row and its session are live and the person is
  active, by the database's own clock; permissions are checked live. A request that waited for the lock is refused
  there. An action that fails writes no confirmation and sets no cookie. An agent's token never carries or makes one:
  the agents' endpoint reads no cookie and confirms nothing.
- **Ceilings:** `PUT /v1/orgs/:orgId/ceiling` asks for no confirmation. Like every write it needs the person's live
  session, the permission, and Auth's own `Origin`.
- **What a confirmation means:** a passkey, an authenticator code or, for most actions, the person's six-digit PIN, sent
  in the action itself. No password and no emailed code. What outlives one request is only the ten-minute confirmation
  above. The console offers a passkey first where the account has one, then the authenticator, then the PIN. Whoever has
  none, or lost it, sets one up in the same dialog.
  - Refreshing the session does not reset the clock, and neither does impersonation or a "remember this
    device" cookie.
  - Permission and target revision are rechecked when the action executes.
  - Unknown assurance means deny.
  - The console sends the action first with no proof (`step_up_required` asks for one) and then the code in the action
    request itself (`method` + `code`). The server rechecks the
    session, the code and the capability before committing, shares attempt limits across replicas and rejects reuse
    of the same code for another action. An authenticator code is checked against the account's one enrolled
    authenticator: an account with none, or with more than one, cannot step up with an authenticator code. An emailed
    code confirms no action. It is requested per session (`POST /v1/step-up/email-code`) for one `purpose`: `pin` to set or
    reset the PIN, `passkey` to add or remove a passkey, or `enroll` to add an authenticator without a password. At most five
    per user in 15 minutes; it lives five minutes, accepts three wrong tries and is spent by the one change that commits with
    it. Codes are stored hashed and are never sign-in codes. These checks never renew or end the session they look at. SSO freshness and backup codes do
    not authorize these writes. Staff/owner suspension and session termination remain protected.
  - **Audit:** every confirmed action writes `confirmation.used`, with the operation, the method and whether the
    confirmation was fresh or came from the ten minutes, in the action's own transaction. Suspending and reactivating a
    user write `user.suspended` and `user.reactivated`. Removing an instance owner mails every owner and the one removed,
    as adding one does.
  - A passkey confirms with `method: "passkey"` and the browser's assertion as `code`. `POST /v1/step-up/passkey` gives the
    session its WebAuthn request options: one live challenge per session, two minutes, replaced by the next request and
    spent by the one action that commits with it; at most ten requests per user in a minute. The server checks the challenge, the Auth origin and RP ID, user
    verification, that the key is the account's own, and that a key which counts its uses has moved forward. A passkey
    sign-in, or its challenge, is never a step-up. Tries share the same per-user limit as codes.
  - The PIN (`method: "pin"`) works only inside a signed-in session and never signs anyone in. These take a passkey or an
    authenticator instead (`403 step_up_strong_required`, at no try): instance admins, access requests, security settings, SSO
    connections, apps and agent clients, system actions, adding or removing a passkey, and connecting an agent or approving a
    call that carries one of those permissions (`shared/step-up.ts`). Five wrong tries in a row lock the PIN, and so do twenty
    in total since it was set; only a reset unlocks it. It has its own counter, apart from the limit the other ways share.
    `POST /v1/step-up/pin` (`{pin, method?, code?}`) sets, changes or resets it: with an emailed code, a passkey, the
    authenticator or the current PIN. Without a mail sender an operator runs `cli pin reset <email>`; `--passkeys` also
    removes the passkeys. `GET /v1/me` carries an optional `pin` boolean.
  - Within ten minutes of signing in, an account with no passkey, PIN or authenticator may set its first passkey or PIN with
    nothing more. Removing the last of the three is refused (`409 last_factor`).
  - A new passkey or authenticator is mailed to the person and, for an account with an instance role, to the other instance
    owners.
  - Adding or removing a passkey (Account settings, Security) otherwise takes a step-up of its own, because a passkey can confirm
    critical actions: a session alone is not enough, and neither is the PIN. A passkey added before this rule existed confirms actions too, so check those with their
    owners when upgrading. `/api/auth/passkey/generate-register-options` and
    `/api/auth/passkey/delete-passkey` take the confirmation in an `x-auth-confirm` header (`{method, code}` as JSON).
    `GET /v1/me` carries an optional `passkey` boolean: true when the account has one.
  - Adding an authenticator (Account settings, Security): accounts with a password send `{password}` to `/api/auth/two-factor/enable`.
    Accounts without one send `{}` and an `x-auth-enroll-code` header with a code mailed to that session (`purpose: "enroll"`).
    Both confirm with `{code}` (the authenticator code) at `/api/auth/two-factor/verify-totp`; the console sends an
    `x-auth-enrollment` acknowledgement of the setup it received. Passwordless accounts also resend the same mailed
    code in `x-auth-enroll-code`; password accounts do not resend the password.
    Confirm checks exactly one pending setup and, when required, verifies and spends the mailed code in the same
    transaction as the enrolment. A rollback leaves those changes unwritten; a wrong code can commit an attempt
    increment. A retry with the same mailed code requires the issuance to still be live and unlocked.
    After the live-session lookup, an instance refuses a concurrent enrolment for the same account before taking a pool
    slot (`503 enroll_busy`). A nonblocking PostgreSQL advisory lock covers other instances once they have a slot. The
    slot is held through lock admission, transaction and cleanup; the five-second lock timeout and ten-second statement
    timeout apply inside the transaction. Queued post-commit work (revoking the ended session's tokens) uses its own
    checkout. While a setup is pending, wrong authenticator codes
    are limited per account. The Security page starts the setup once more by itself when the one it showed no
    longer matches (a password account is asked for its password again); a refusal that repeats, or an enabled
    flag with no usable authenticator, is a state the page cannot repair, so it says to contact support and
    deletes or replaces nothing. Repairing such an account is an operator's database action, not a route: with the
    account holder present and the audit actor set, remove its pending setups and clear the flag, or keep the one
    verified factor the holder proves with a code and remove the other.
    `GET /v1/me` carries an optional `authenticator` boolean for the signed-in user: true when the account has
    exactly one verified authenticator, which is what an authenticator step-up needs besides `mfaEnabled`. It is
    its own member, so an older console ignores it, and it counts rows only: it does not certify that the stored
    secret still decrypts or produces a valid code.
    The password sign-in of an account cannot be unlinked, and an account that already has an authenticator cannot
    verify a code through that route again.
    Account settings has four pages. General: name (`/update-user`, 1–120 characters), username
    (`PATCH /v1/engine/me`, unique, 2–39 of `a-z0-9-`; everyone starts with one made from their name and keeps every one they have had, at most ten) and picture
    (`PUT|DELETE /v1/engine/me/avatar`, PNG up to 256 × 256, re-encoded); the email address is read-only. Before changing a username, General shows the old and new names,
    explains that earlier links still work and shows `user.usernamesUsed` from `/v1/me`. This is a question, not a proof of identity.
    Changing only the display name asks nothing. Security and Devices let a person remove
    passkeys, unlink Google/Microsoft, list their sessions and sign out one or all others. Signing out one device also disconnects the apps and
    agents approved in that sign-in. Devices reads `GET /v1/engine/me/sessions` (current session first, then newest) and
    shows each sign-in's browser and system, location (city, region or country as known, else —), IP address, and
    "This device" when its device label matches this browser's cookie; a row opens to show the copyable session ID and
    device ID, never the session token. It
    uses `POST /v1/engine/me/sessions/:id/end` with `{}` and the `plain` rule: no identity confirmation, the same locked
    checks on the signed-in person, session-end audit and grant cleanup as other session endings. The provider's
    `/api/auth/list-sessions` is disabled. "Sign out everywhere else" ends the connections of app clients (those have no session of their own and
    otherwise outlive a sign-in); an admin client's connection ends with the session it was approved in. Connections (`/account/connections`, only
    where Auth has an MCP address) lists what acts as the person, apps, agents and automations in one table, the latest use first: when and in
    which browser it was approved, when it was last used, what it was given in words (see only, or what it can do), and a way to disconnect it.
    Views show all, what may write or export, and what only sees; the search covers the list. A row opens in place with every app and what it
    was given there. It shows 25 and "Load more" the rest. It reads `GET /v1/mcp/connections` and ends one with `DELETE /v1/mcp/connections/{id}`,
    after a question in the row that stays until Cancel, Escape or Disconnect, with no step-up; it adds no data and no address. An empty list
    says so. `/unlink-account` and
    `/passkey/delete-passkey` refuse (`403 last_sign_in_method`) when nothing else would let the account sign in: another
    linked account, a passkey, a password, or the email code (only where `/v1/meta` `emailCode` is true). A linked account counts only while its provider
    is configured on this installation. Without a mail sender, recovery for an account left with no way to sign in is an
    operator action. Self-service removals need a live session; only `/unlink-account` needs a fresh
    one (signed in within 24 hours). Removals by one account run one at a time, check and delete in one transaction; one
    that cannot start within the five-second lock timeout (ten-second statement timeout) answers a retryable
    `503 sign_in_change_busy` and removes nothing.
    Suspension and retrying session cleanup require both user management and session revocation;
    reactivation does not require session revocation. Auth session termination does not confirm delivery
    of logout notifications to connected apps. Operators with MFA can register app-bound clients in
    Applications. The password-only CLI refuses MFA accounts; Applications does not replace generic
    `cli client` registration, including its resource and consent options.
  - Developer grants are changed separately from other staff roles. General invite and recovery email
    remain unavailable without an approved delivery flow; first-owner bootstrap is not that flow.
- **CSRF and rate limits:** every cookie-authenticated mutation (including `/v1/*`) checks `Origin` /
  `Sec-Fetch-Site`. Step-up challenges are rate-limited.
- **Impersonation** is off by default.
  - Turning it on is a `platform_security` setting with its own alert.
  - Starting it needs a separate `auth:impersonation:execute` permission, and it can never target
    platform staff or owners.
  - When on, a session lasts 15 minutes (`impersonationSessionDuration: 900`), requires step-up and a
    reason/ticket, and shows a banner.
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
| OAuth | `oauth.consent`, `oauth.code.issued`, `oauth.refresh.reuse_detected`, `oauth.refresh.failed`, `oauth.token.revoked`, `oauth.denied.no_app_access` (all unsampled). Token issuance counts are **metrics**, not audit events, and carry an explicit route-inventory exemption |
| Sessions | `session.end_requested` (with the step-up spend), then `session.ended` or `session.end_failed`; `session.grant_revoked` |
| Users | `user.created\|updated\|banned\|unbanned\|deleted\|restored\|username_changed` |
| Orgs | `org.created\|renamed\|reparented\|status_changed\|deleted\|restored`, `org.ceiling.updated` |
| Members / roles | `member.added\|removed\|role_changed\|app_roles_changed`, `invitation.created\|accepted\|revoked\|expired`, `role.created\|updated\|deleted` |
| Apps / clients | `app.registered\|audience\|permission_removed\|permission_restored`, `app.directory` (app, before, after), `client.created\|updated\|secret_rotated\|disabled` |
| Platform | `platform.staff_changed`, `platform.owner_change_requested\|approved`, `recovery.enabled\|used`, `settings.updated`, `key.rotated`, `key_rotation.requested`, `key_rotation.completed`, `key_rotation.failed`, `impersonation.enabled\|started\|ended` |
| Agents | `mcp.script` (person, client, status and number of requests; no code, arguments or results) |
| Audit | `audit.exported`, `audit.archived`, `audit.checkpoint_verified\|failed`, `audit.pii_erased`, `audit.split` (the one-way PII split of historical rows, `{ rows }`), `audit.unknown` (an unknown event name), `security.alert` (deduplicated detection output) |

### 4.2 Correctness (C07, N11)
- A change and its audit row are written **in the same transaction, by construction**. Security-state
  tables written by Better Auth carry AFTER INSERT/UPDATE/DELETE triggers that append the audit and
  outbox rows:
  - `user`, `session`, `organization`, `member`, `invitation`, `organizationRole`;
  - `oauthClient`, `oauthClientResource`, `oauthRefreshToken`;
  - plus our own ACL tables.

  Better Auth writes outside our transactions, so wrapping its calls cannot achieve this; triggers can,
  with no fork.
- **Attribution (R3-M1).** Better Auth's database adapter is wrapped so that connection acquisition
  carries authenticated request-local context (AsyncLocalStorage). Each physical mutation runs in a
  transaction on the acquired connection: it first runs `set_config('noov.actor', …, true)` and
  `set_config('noov.op', …, true)`, then the mutation, on that same connection, so pooled connections
  can never leak context between requests. This covers base-adapter and transaction-adapter writes and
  deletes, the CLI and jobs. Privileged writes without context fail closed. CLI writes are attributed to
  the constant `system:cli` (database triggers see `cli:operator`): an OS user name inside a container is
  neither meaningful nor pseudonymous, so the person is identified by the cluster or database access record
  of the job that ran the command. `actor_type: unknown` is
  allowed only for operations classified as anonymous or system (sign-up, sign-in), never for admin
  paths. Vector: concurrent, differently attributed requests reusing pooled connections.
- Attempts that are denied or fail are separate event types and never imply a change happened. One
  `operation_id` ties an attempt to its result.
- If the audit write fails, the privileged change fails. Sign-in still works while the external sink is
  down, as long as database free space remains above the soft floor (§4.4).

### 4.3 Tamper evidence (C08)
- **Append-only (amended by `APPROVALS.md` §8.1):** the app role (`APP_DB_ROLE`, never a member of
  the migration/owner role, with no `SET ROLE` and no second/third login role in A1) has no
  UPDATE/DELETE grant, and a reject-mutation trigger backs that up. On `audit_event` and `acl_audit`,
  the trigger raises for every role on UPDATE, DELETE, or TRUNCATE. On `event_outbox`, a dedicated
  row-level trigger (`noov_outbox_immutable`) enforces four arms: (1) `BEFORE INSERT` raises unless
  `NEW.seq IS NULL`; (2) `BEFORE UPDATE` admits only when `current_user` is the table owner (true by
  construction inside the migration-owned `SECURITY DEFINER` function `noov_outbox_assign_seq`, with
  `set search_path = pg_catalog, public, pg_temp`, `EXECUTE` revoked from `PUBLIC` and granted to
  `APP_DB_ROLE`), setting `seq` from NULL to a non-null value with every other column unchanged;
  (3) `BEFORE DELETE` admits only when `current_user` is the table owner (for verified-archive
  hot-spool and retention purge, either when run under the migration/owner role per §4.4's Sinks
  separate-role rule or via `noov_outbox_purge` using the same `SECURITY DEFINER` pattern); and (4) `BEFORE TRUNCATE` raises for every role. Every
  other INSERT, UPDATE, or DELETE raises, and sink cursors, holds, counters, and storage reservations
  live in their own separate tables (`revoke all` from `APP_DB_ROLE`, with `SELECT` only where a read
  is named, and all mutations through migration-owned `SECURITY DEFINER` functions).
- **Sequence (N13, amended by `APPROVALS.md` §8.1).** Producers insert into `event_outbox` with `seq`
  null in the same transaction as the change (`event_outbox` has `event_id` and no `id`). One audited
  write adds exactly one audit-class row, written once at commit by `noov_outbox_flush`, which merges the
  semantic event and the row-trigger identifiers (`audit_event_id`), plus one contract-class row per
  `(type, subject)` it changes (`APPROVALS.md` §8.5). A single
  commit-safe sequencer running on the writable primary calls the migration-owned `SECURITY DEFINER`
  function `noov_outbox_assign_seq`, which takes a transaction-level advisory lock, reads committed
  unsequenced rows with a fresh snapshot (bounded batches ordered by `at, event_id`), and assigns
  consecutive `seq` values from `outbox_counter` (never `nextval`). Consumers rely on `seq` order only
  (`at` is not monotonic in `seq`). Gaps in `seq` are therefore real, and they alert.
- **Row digest:** SHA-256 over the RFC 8785 (JCS) canonical JSON of the full row, so anyone can
  recompute it.
- **Hourly checkpoint:** `(epoch, seq range, row digest root)` plus count. It is signed by a signer
  running under a separate identity (separate role and host, KMS-held key) and written to the R2
  archive bucket with object lock.
- **Daily verification:** runs outside the app identity, checks continuity against the checkpoints, and
  alerts on any gap or mismatch.
- **Schema changes:** who can alter the triggers or schema is limited to the migration role, and every
  migration is itself logged outside the database.

### 4.4 Streaming and retention (C09, C10)
- **Delivery to the security-log system (SIEM) (`APPROVALS.md` §8.1–§8.3):** `event_outbox` feeds
  pluggable sinks configured by `AUDIT_SINKS` (`stdout` best-effort default, `otlp` for Maple/SIEM
  collectors, `webhook` for CONTRACT §9-signed SIEM webhooks), with no sampling for audit records.
  `OUTBOX_WORKER` defaults to `on`; `off` is a proof/development control that stops the in-process
  sequencer and per-sink loops so tests can invoke single passes explicitly.
  Consumers read `seq > cursor`, pin a retry batch's upper `seq` in `pending_last_seq` until it is
  acknowledged or reconciled, ack only a contiguous prefix, and advance their `(epoch, seq)` cursor with
  compare-and-set on both previous cursor and lease token. Retryable OTLP failures write `retry_count`
  and `next_retry_at`; the next pass inside that window sends nothing. Backoff is exponential with
  jitter, capped at 10 seconds, and any timing combination whose worst-case pass can exceed half of
  the 60 second cursor lease is refused. The `otlp` sink posts JSON OTLP/HTTP
  log batches to `<OTLP_ENDPOINT>/v1/logs`; `OTLP_ENDPOINT` is the collector's absolute http(s) base
  URL (no credentials, query or fragment) and `OTLP_HEADERS` is an optional comma-separated
  `name=value` list for collector authorization or tenancy headers. Header values are secrets and are
  never logged or written to audit detail. Every delivered record carries `audit=true`, so a
  collector's audit-retention clause (Maple's D5 filter) keeps it at INFO, and its resource
  `service.name` is the workload name `noovoleum-auth-server` (the Deployment, ucoapp convention), which Maple also derives for the pod's stdout logs; `deployment.environment` and the namespace separate dev, staging and prod. `stdout` acknowledges a batch only after the local stream
  write completes. OTLP partial or permanent rejections persist a hold row until an operator runs
  `cli audit sink-reconciled <sink> <epoch> <first-seq> <last-seq>`, which writes the audited
  `sink.reconciled` event and reconciles the hold in the same transaction; the held batch is never
  resent. The sink reports the server-side acknowledgement label `collector hop accepted`; a System
  page row may show `durable collector ingest` only after the collector pipeline is configured and
  tested to persist before ACK. The current System read model has no sink-state seam, and the Audit-page lane (A1d) did not
  add one: a sink's cursor and acknowledgement label are not shown in the console yet, and a later lane owes that UI.
  `OUTBOX_DETECTIONS` defaults to `on` (`off` is a proof/development control) and runs the once-a-minute detection worker
  independently of any sink loop, so a stopped sink is never asked to report itself. The watchdog compares each configured
  sink's acknowledged `(epoch, seq)` cursor with the sequencer's last `seq` and writes an out-of-band audit-class
  `security.alert` (detection `sink_lag`, with the sink name, whole-second lag and `(epoch, seq)` range) when the oldest
  row the sink has not acknowledged is over 10 minutes old, or when the unacknowledged range's estimated on-disk size
  reaches 1 GiB, half of APPROVALS §8.3's 2 GiB hot-spool budget (the budget's age half, 3.5 days, always meets the
  10-minute rule first). One alert per sink per 10 minutes while the condition holds.
- **Request traces (Maple):** one Server span per HTTP request, named `<METHOD> <path>` with id-like
  path segments folded to `:id` (the router adds `http.route`), with `http.*` semantic attributes,
  W3C `traceparent` honoured and 5xx marked Error. Query values are redacted on every
  span (the IdP carries authorization codes, states and verification tokens there); no
  request or response headers are recorded. Exported as OTLP/JSON over the standard
  OpenTelemetry environment (`OTEL_EXPORTER_OTLP_ENDPOINT` plus `OTEL_TRACES_EXPORTER=otlp`, the
  cluster collector's :4318); with either unset no span is created and nothing leaves the process.
  The resource is the workload name `noovoleum-auth-server` and the image's source SHA. Content-hashed `/assets/*` files are served
  `public, max-age=31536000, immutable` (edge and browsers never revalidate them); the SPA shell stays `no-cache`. Logs stay on
  stdout; no metrics are exported.
- **Retention (`APPROVALS.md` §8.3):** 400 days in the database for audit evidence, with monthly NDJSON
  archives to R2 (object lock, 5 years), checksum-verified before purge. In addition, an hourly archiver
  writes newly sequenced `event_outbox` rows to R2 (object lock) and verifies readback; hot outbox spool
  retention is bounded at 7 days or 2 GiB (whichever comes first), purging only rows covered by a verified
  hourly archive with no legal hold and an audited `sink.lagging_range` event so lagging sinks replay from
  the archive. If archiving fails or a hold blocks purge, auth sheds load at 4 GiB and enforces soft/hard
  storage floors with a metered 1 GiB emergency allowance for logout and revocation (`APPROVALS.md` §8.3).
  Evidence is never deleted to make room; legal hold blocks purge, and retention changes cannot bypass
  existing holds.
- **Personal data (PII):** audit rows are pseudonymous **from creation**: they hold ids only, and email,
  name and IP live in a separate erasable table joined at read time. `detail` uses per-event field
  allowlists, never secrets, tokens or passwords. Reads have three views: `none` (stored values masked),
  `organization` (an org owner, admin or holder of `audit:read`: `actor` is the stored pseudonym, `detail` has no sidecar email
  or name, and `actorName`/`actorEmail`/`personName`/`personEmail` come from `user` only for a current
  member who joined before the event (blank name uses the email); anyone else says `Someone outside this
  organization`; an invitation's stored address only on its own row of that organization; IP masked;
  `q` searches the event name only) and `full` (stored values, with `auth:audit.pii:read`). Erasure wins:
  no name on a row with an erased copy, nor for events at or before the person's latest
  `audit.pii_erased`. Erasure removes the joined PII; legal hold still applies, and no erasure guarantee
  is claimed beyond the retention policy.
- **Sinks:** each sink keeps its own lease-fenced `(epoch, seq)` acknowledged cursor, an external
  watchdog checks lag, and archiving/purging runs under a separate role. Every archive is read back
  before purge, and a restore drill (with old-primary fencing and epoch rotation per `APPROVALS.md` §8.1)
  is part of the release gate.
- **Exports:** filters are frozen to the caller's authorized scope, the export is audited, and CSV cells
  are escaped against formula injection. The `audit.exported` receipt records the time range and which other filters
  were set (a boolean each for action prefix, actor, type, class, subject, group and search text), never their values.
- The console evidence stays in `acl_audit`; `acl_audit_pii` holds erasable actor and subject snapshots.
  The migration moves existing structured email/name/IP fields, drops free-form detail outside the allowlist,
  and keeps the original row ID and timestamp. Run the owner-role migration before starting new pods; old
  restricted pods cannot write the pre-split format after migration. Roll back only to a split-aware build.
  No earlier build is split-aware, so after this migration an image rollback crash-loops: recover forward
  (fix and redeploy), or restore the database from the pre-migration backup together with the old image.
  Take that backup before deploying it. The rewrite is dated by one `audit.split` receipt. Sidecar rows can
  be changed or removed only by the migration role; a trigger enforces this, so an older image's grant
  sweep cannot reopen them to the runtime role. An unknown event name is written as `audit.unknown` with
  no detail, in every environment.
- To erase a subject's console audit PII, run `cli audit erase --user <id>` with the migration database role,
  not the runtime role. The command is idempotent; it retains the evidence and marks the corresponding PII
  slots erased, and always writes an ids-only `audit.pii_erased` receipt (`system:cli`), also when no slot
  changed, so the erasure is dated for later reads. Any
  slot on legal hold blocks the entire request. The operator records holds on the matching `acl_audit_pii`
  slots (`legal_hold`) before authorizing erasure. `--user <id>` covers slots linked to the user ID and
  unlinked slots holding the user's current email address (for example an invitation sent before they had an
  account); a hold on either blocks it. If an email address is later reused by another account, any earlier
  unlinked invitation slot for that address is erased with the current holder's `--user` request. To clear
  residual unlinked slots for an address a user no longer has or an invitee who never became a user, run
  `cli audit erase --email <addr>` with the migration database role: it enforces the same legal-hold check
  (any held slot carrying that address, or belonging to a user who currently holds it, blocks the request),
  erases only matching unlinked slots, and writes an ids-only `audit.pii_erased` receipt (`system:cli`) when
  any slot changed (carrying the erased `auditIds` and slot count, never the address; above 1000 distinct
  ids it carries the 1000 lowest and adds `truncated: true`). Neither form erases account data, earlier
  backups, or external copies.

## 5. Route inventory (R3-m9)
The repo keeps one version-pinned file, `contract/routes.json`, generated from the pinned Better Auth
and oauth-provider route table. CI regenerates it and fails on any diff. It classifies every path as
exactly one of:
- `public-canonical`: served on `auth.noovoleum.com` only (token, userinfo, discovery, JWKS,
  back-channel/end-session, revoke, introspect);
- `public-alias`: also served under `{service}/auth/*` on explicitly allowed hosts (template pages under
  `/auth/ui/*`, sign-in, sign-up, password reset, email verification, OAuth authorize/consent/continue
  and their callbacks, sign-out, get-session). Enrolled password sign-in may complete MFA with
  `POST /auth/two-factor/verify-totp` or `POST /auth/two-factor/verify-backup-code`. Email-code sign-in
  may request its code with `POST /auth/email-otp/send-verification-otp`, sign-in codes only: the shared
  before-hook refuses any other `type` before the plugin runs, sign-up is off, and the email verification,
  password reset and email change OTP routes are disabled. No other factor
  routes are exposed under the alias; factor enrollment stays on the Auth console.
- `server-only`: reachable only from the cluster network (`/v1/decisions`, `/v1/sessions/{sid}/end`,
  `PUT /v1/apps/*`, `GET /v1/apps/{app}/directory` for opted-in backends (CONTRACT §8.2));
- `public-v1`: bearer- or cookie-authenticated `/v1` routes on the canonical host (`/v1/me*`,
  `GET /v1/orgs/{id}`, `GET /v1/apps`, console `/v1/admin/*` and org-admin `/v1/*`);
- `disabled`: listed as **exact paths** in `disabledPaths`, because Better Auth matches exact normalized
  paths, not globs. This covers every `/admin/*` route, org create/delete, role and member mutations,
  invitation routes (acceptance goes through a guarded `/v1` adapter), and every `/oauth2/*client*`
  route.

Ingress precedence: `/auth/ui/*` → template; any other `/auth/*` → rewritten to `/api/auth/*`, but only
when it is a `public-alias` path; everything else under `/auth/*` → 404.

## 6. Settings semantics (R3-m4)
Each setting in page 10 declares its configured value, effective value and pending state, and whether
it applies live, on next sign-in, or after a rolling restart. Controls the stack cannot honour live are
shown read-only with that note. This is one table in code, rendered by the page and tested by vectors.

## 7. Not in scope
- Billing.
- Per-org login branding beyond what the client metadata themes.
- A user self-service profile beyond Better Auth basics.
- SCIM (add it when a partner asks for directory sync).
