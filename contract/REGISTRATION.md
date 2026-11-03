# noovoleum-auth: accounts, registration and app access (DRAFT R0)

Companion to CONTRACT.md (will merge into contract R1 as §12). Grounded in Better Auth 1.7.15:
`emailAndPassword.disableSignUp`, `organization({ allowUserToCreateOrganization, organizationHooks })`,
`oauthProvider({ signup.page, postLogin.page + shouldRedirect })`, `requireEmailVerification`.

## 1. Core rule: an account is not access

- **Account** = one identity per person across the whole suite (unique verified email; `sub` never changes).
  Having an account grants nothing.
- **Access to an app** = membership in at least one org whose effective ceiling includes that app, with a
  role holding at least one of that app's permissions. Nothing else grants access. There is no
  "registered in app X" flag to forget to remove.
- **Authorize gate (normative):** for audience X, if the user has no such membership the server MUST NOT
  issue tokens. It ends the flow with `error=access_denied&error_description=no_app_access` back to the
  service, which shows its own "no access" / onboarding screen. Implemented with the provider's
  `postLogin.shouldRedirect` hook, so no fork.
- Consequence: a self-serve traceability user signs in to dashboard.noovoleum.com and gets
  `no_app_access`, while their traceability login keeps working. Same account, different apps.

## 2. Which apps an org can use = its ceiling (no new concept)

The per-org ceiling already lists permissions per app; "org X can use only traceability" means its ceiling
contains only `traceability:*`. Ceilings nest (contract §3), so the cleanest guarantee is structural:

```
noovoleum (platform)                     ceiling *:*
├── agrinas (partner)                    ceiling set by platform admin
├── bangchak (partner)
└── traceability-customers (pool)        ceiling traceability:* only; kind=pool, no members
    ├── pt-sawit-maju (self_serve)       ceiling traceability:<plan template>
    └── cv-minyak-jaya (self_serve)
```

A self-serve org is created under its app's **pool** org, so it can never get more than the pool allows,
even through a buggy role or ceiling edit. Moving it out (an upgrade to a partner) is a platform-admin
re-parent action, audited.

## 3. Registration policy per app

Every OAuth client (app) declares `registration`, set by platform admin, default `closed`:

| Policy | Who can create an account through this app | What happens after | Apps (initial) |
|---|---|---|---|
| `closed` | nobody; invitation only | invite accepted → member of the inviting org | dashboard, operations, warden, nexus |
| `self_serve_org` | anyone with a verifiable email | verify email → create own org under the app's pool → owner | traceability |
| `domain_join` *(later)* | emails on a domain an org has verified | request → org admin approves | add when a partner asks |

Enforcement is server-side, not in the template: the sign-up endpoint rejects unless the request carries
either a valid invitation token or an app context whose policy is `self_serve_org`
(`hooks.before` on `/sign-up/*`). Global `disableSignUp` stays off only because of this hook. A test
vector covers each case.

## 4. Flows

### 4.1 Private (invitation): partner and staff users
1. Platform admin creates the partner org (and sets its ceiling) and invites the first owner.
2. Org owners/admins invite members with a role. Invitation: single use, 7-day expiry, bound to the email,
   revocable, audited.
3. Invitee opens the link → `{service}/auth/accept?token=…` → sets a password (or uses staff SSO) →
   email is verified by the act of accepting → membership created → lands in the service.
4. An invitee who already has an account just signs in and accepts; no second account.
5. Staff (Authentik) accounts are auto-created on first SSO login **without** any membership; access still
   comes only from platform/partner org membership.

### 4.2 Public (self-serve): traceability
1. `traceability.noovoleum.com/auth/sign-up` (the shared template, app context = traceability).
2. Email + password, plus a bot check (Cloudflare Turnstile) and per-IP/per-email rate limits.
3. Email verification required **before** any org exists (`requireEmailVerification`).
4. After verification: "Create your organisation" (name, country, company id field). The server creates
   the org under `traceability-customers` with the plan ceiling, makes the user owner, and audits
   `org.created` with `origin=self_serve`.
5. Limits: max 3 self-serve orgs per account; org status `pending_review` | `active` (see open question Q-R1).
6. If the email already has an account: the template says "sign in instead" (same text whether or not the
   account exists, to avoid account enumeration; the mail tells the real owner what happened).

### 4.3 Existing user creating a self-serve org
A signed-in user (for example an Agrinas staffer) can create a traceability org from the traceability
service. It is a second membership on the same account. Their Agrinas access is untouched and is never
carried into the new org.

## 5. Contract additions (go into R1)
- Client metadata: `registration: "closed" | "self_serve_org"` (additive enum; unknown → treat as `closed`).
- Org: `kind` gains `pool` and `self_serve`; `origin` (`admin` | `self_serve` | `invite`) and
  `status` (`active` | `pending_review` | `suspended`). Suspended or pending orgs contribute **no**
  permissions to tokens (fail closed).
- Error `no_app_access` on authorize; `GET /v1/me/apps` lists the apps the user can open (for a launcher).
- Audit events: `user.signed_up` (with app + policy), `invitation.created|accepted|revoked|expired`,
  `org.created` (with origin), `org.status_changed`.

## 6. Not in scope
Social login for the public flow (add if traceability customers ask), SCIM, paid plans/billing,
`domain_join` (§3), user self-delete (needed for UU PDP before public launch; tracked, not designed here).

## 7. Open question
- **Q-R1:** do self-serve traceability orgs go live immediately, or wait in `pending_review` until a
  Noovoleum admin checks the company (traceability certificates carry legal weight)? Draft default:
  `pending_review`. The org can be set up and invite members, but tokens carry no permissions until
  approved.
