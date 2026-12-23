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
| not readable (another encryption secret, a damaged row) | nothing: refused with `staff_sso_unavailable`. Never the environment. Other methods keep working |

`staff_sso` holds at most one `active` and one `pending` row. `config` is encrypted as a whole, endpoints included, with the
mechanism that protects signing keys. Its writes need an attributed actor, like `ssoProvider`. Email domains stay in
`auth_settings`. The provider id does not change, because `noov_sso_link_verifies` names both ids.

Before Better Auth runs an endpoint that reads its provider list, `useSavedStaffProvider` reads the row and gives that one
request its own list, with the saved connection's provider in it. The shared list is never changed: a sign-in under way reads
the list twice, and a provider missing at the second read would skip the check that the address is verified. The request also
loses the environment provider that still waits for its first discovery, or that one would be put first once its server
answers.

Requests to the identity provider stop after ten seconds (five for its keys) and follow no redirect. The library already
refuses redirects from the token and key endpoints. The token, userinfo and refresh requests are ours (`fetchJsonObject`),
because it follows a userinfo redirect and sets no time limit. The environment's connection keeps the library's own requests.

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
| Public `https` server, no redirect, a JSON object of at most 1 MiB, the issuer that was typed | save | `invalid_issuer`, `discovery_failed`, `issuer_mismatch` |
| Every endpoint (authorization, token, keys, userinfo, end session) on the issuer's own origin, with links or without | save | `endpoint_not_allowed` |
| A kept secret goes only to the same server and client | save | `client_secret_required` |
| Another server while accounts are linked | save, before a code is asked for, and under the lock | `issuer_change_linked` |
| Signature, issuer, audience, expiry, nonce | callback | `id_token_invalid` |
| Verified address, equal to the Owner's | callback, under the lock | `email_not_verified`, `email_mismatch` |
| The subject the Owner is already linked with, and nobody else's | callback, under the lock | `subject_changed`, `subject_taken` |
| Another issuer on the same server while accounts are linked: this Owner is linked too | under the lock | `owner_not_linked` |
| Same person, session, candidate bytes and base connection, within 10 minutes | callback, under the lock | `session_changed`, `candidate_changed`, `staff_sso_changed`, `expired_state` |

**Another server** means another origin. **Another issuer** on the same server, such as a second Authentik application, is
allowed, but it may name people differently, so an Owner without a link proves nothing for the others. Issuers are compared
without the case of scheme and host, a default port or a trailing slash. What is stored, and what the ID token's `iss` has to
equal, is the exact text the server published.

A refusal leaves the connection in use untouched. **Test sign-in** runs the same checks on the connection in use and writes
nothing.

## Audit and recovery

`sso.staff.updated` carries the provider, organization, issuer, whether the secret changed, and the email domains before and
after. `sso.staff.reset` records the way back, `cli sso reset`. Neither carries the secret or the client ID.

## Known limits

- With no connection configured and links left over, a new connection is refused: nothing says which server they belong to.
  Put the old server's settings back in the environment, or have the links removed, first.
- The address guard resolves a name before the fetch and does not pin the address, like the per-organization connections.
- The same issuer with another client is not treated as another issuer. A server that shares one issuer between applications
  and names people per application could still change the subjects; an unlinked Owner's test would not show it.
- The test proves one Owner's account. Another person's account at the same server is not checked.
