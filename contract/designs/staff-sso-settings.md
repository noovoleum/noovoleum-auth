# Staff sign-in connection in the console

**Status:** implemented. The owner approved the page and the behaviour.

## Why it is the most sensitive setting

Accounts are linked by (provider id, subject). Whoever controls the staff connection can assert any subject, so changing it
can take over every linked account, Owners included. Every check below fails closed.

## What applies

| Saved connection | Staff sign-in uses |
|---|---|
| none | the environment (`AUTHENTIK_*` / `ZITADEL_*`), or is off when that is empty |
| readable | the saved one, on every instance, from the next request |
| not readable (another `BETTER_AUTH_SECRET`, a damaged row) | nothing: refused with `staff_sso_unavailable`. Never the environment. Other methods keep working |

`staff_sso` holds at most one `active` and one `pending` row. `config` is encrypted as a whole, endpoints included, with the
mechanism that protects signing keys. Its writes need an attributed actor, like `ssoProvider`. Email domains stay in
`auth_settings`. The provider id does not change, because `noov_sso_link_verifies` names both ids.

Before Better Auth runs an endpoint that reads its provider list, `useSavedStaffProvider` reads the row's id and swaps the
provider in place when the id changed. An environment provider still waiting for its first discovery is set aside too, or it
would be put first once its server answers.

## Test, then save

```mermaid
sequenceDiagram
    actor O as Platform Owner
    participant A as Auth
    participant I as New identity provider
    O->>A: POST /v1/engine/sso/staff (settings, code)
    A->>I: discovery
    A->>A: spend the code, store the candidate (10 minutes, this user and session)
    A-->>O: authorizeUrl
    O->>I: sign in
    I-->>O: redirect to the real callback URL, with our signed state
    O->>A: GET /api/auth/callback/<provider>
    A->>I: exchange the code, verify the ID token
    A->>A: under the lock: check again, activate, write domains and audit, commit
    A-->>O: the Single sign-on page, with the outcome
```

The callback is the one a real sign-in uses, so the test proves what sign-in will do. Our state is signed and names its
purpose; `finishStaffTest` takes it before Better Auth sees the request.

| Check | When | Refusal |
|---|---|---|
| `auth:sso:manage` (`platform_owner` only, inside the ceiling) | before the code is spent, with it, at the callback, under the lock | `forbidden` |
| Confirm gesture and step-up | save | `confirm_required`, `step_up_required` |
| Public `https` server and endpoints, no redirect, the issuer that was typed | save | `invalid_issuer`, `endpoint_not_allowed`, `discovery_failed`, `issuer_mismatch` |
| A kept secret goes only to the same server and client | save | `client_secret_required` |
| Another server while accounts are linked | save, before a code is asked for, and under the lock | `issuer_change_linked` |
| Signature, issuer, audience, expiry, nonce | callback | `id_token_invalid` |
| Verified address, equal to the Owner's | callback, under the lock | `email_not_verified`, `email_mismatch` |
| The subject the Owner is already linked with, and nobody else's | callback, under the lock | `subject_changed`, `subject_taken` |
| Same person, session, candidate bytes and base connection, within 10 minutes | callback, under the lock | `session_changed`, `candidate_changed`, `staff_sso_changed`, `expired_state` |

A refusal leaves the connection in use untouched. **Test sign-in** runs the same checks on the connection in use and writes
nothing.

## Audit and recovery

`sso.staff.updated` carries the provider, organization, issuer, whether the secret changed, and the email domains before and
after. `sso.staff.reset` records the way back, `cli sso reset`. Neither carries the secret or the client ID.

## Known limits

- With no connection configured and links left over, a new connection is refused: nothing says which server they belong to.
  Put the old server's settings back in the environment, or have the links removed, first.
- The address guard resolves a name before the fetch and does not pin the address, like the per-organization connections.
- The test proves one Owner's account. Another person's account at the same server is not checked.
