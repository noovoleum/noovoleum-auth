# Auth's admin actions over MCP

**Status:** implemented, with the differences listed at the end. An MCP client acting for a signed-in person may use
Auth's admin tools; a standalone agent may not. Reaching other apps through this endpoint is not part of it.

## Owner decisions

| | Decision |
|---|---|
| O1 | One MCP address, `mcp.example.com`, separate from the Auth address. |
| O2 | The client acts as the person who approved it. No agent account or role. |
| O3 | Confirm the connection once. Every change also needs a browser approval, with the same proof as the console. |
| O4 | Owners, signing keys and login security stay in the console. Production needs an approval per change, so this stays off there. |

## Glossary

| Term | Meaning |
|---|---|
| Client | The program that calls the tools, for example Hermes. Registered here in advance; public, PKCE, no secret. |
| Connection | One confirmed approval by one person for one client, a row in `mcp_connection`. Both kinds survive browser sign-out (mcp-gateway.md rule 18). |
| MCP resource | The value of `MCP_RESOURCE`, the only audience this endpoint accepts. |
| Code | The step-up confirmation the console asks for (`stepUp` in `server/engine.ts`). |
| Allowed permissions | The organization ceiling, `acl_org_ceiling`. |

## Flow

```mermaid
sequenceDiagram
  participant C as MCP client
  participant M as mcp.example.com/mcp
  participant A as auth.example.com
  participant U as Person's browser
  participant D as PostgreSQL
  C->>M: call without a token
  M-->>C: 401 and the metadata address
  C->>U: open sign-in (PKCE, resource = the MCP address)
  U->>A: sign in, read the consent page, enter one code, Allow
  A->>D: spend the code and store one confirmation for this exact request
  A->>D: store the authorization code only by using up that confirmation
  A-->>C: authorization code, then a 5 minute token and a refresh token
  C->>M: tools/call
  M->>D: active person, linked client, connection, current grant and personal setting
  M-->>C: refusal, read result or request ID and link
  U->>A: approve the displayed request with its digest
  A->>D: check access, policy, proof and facts again; execute and record together
  C->>M: proposal_get
  M-->>C: status and authorized result
```

## Rules

1. **Off unless configured.** `MCP_RESOURCE` holds the exact address, `https://mcp.example.com/mcp`. Unset means the
   routes answer 404, the resource is not seeded and no token can name it. Production leaves it unset. The server refuses
   to start if its host is the Auth host, is listed in `ALLOWED_HOSTS` or `TRUSTED_ORIGINS`, or already holds an app's
   audience. These checks compare host names the way rule 2 does.
2. **Two hosts, no overlap.** One check in front of every route. It compares the host name in lower case, without port or
   trailing dot, so no spelling of the MCP host reaches another route. The MCP host serves only `POST /mcp`
   and `GET /.well-known/oauth-protected-resource/mcp`, everything else is 404, including the console and `/api/auth`.
   Both paths are 404 on every other host. `POST /mcp` refuses any `Origin` header and never reads a cookie.
   `COOKIE_DOMAIN` must stay unset while this is on, and the server checks that at start.
3. **The MCP resource belongs to no app.** Creating an app, or changing its audience, refuses any audience on the MCP host.
   Without this an app could take the address as its own and get a client that skips consent.
4. **Registered clients only.** No open registration. The CLI makes the first client: public, PKCE, linked to the MCP
   resource alone, `skipConsent` false, scopes `mcp` and `offline_access`. Its kind, `admin`, is fixed at registration. It gets no `openid`, so the token's only audience
   is the MCP resource. `claims` in `server/auth.ts` adds no name or email for this resource. A request without
   `offline_access` is refused, because rule 7 needs the refresh token. That holds at every entry to authorize, since Allow
   can narrow the scopes, and for a refresh that asks for fewer scopes.
5. **Who may connect.** A person who holds `auth:app:manage` or `auth:org:manage` in the platform organization, checked for
   this resource at authorize, on the consent page, at code exchange, at refresh and on every call. The token's `orgs` stays empty: permissions are read from the
   database on each call. `verifyUserToken` refuses this audience, so the token is useless on every other Auth endpoint.
6. **No code without a confirmation.** Without this, a stolen browser session could approve a client and avoid every later
   code.
   - `POST /v1/mcp/connections` takes the signed offer and a step-up proof. In one transaction it spends the proof and stores
     a confirmation bound to the person, session, client, redirect address and PKCE challenge. It is good for two minutes.
   - The provider stores every authorization code in one place, and `codeIssuance` in `server/guards.ts` already stands in
     front of it. For this resource it inserts the code only in the transaction that uses up a matching confirmation, and
     writes the code's stored identifier on the connection. The existing `max_age` check runs in the same transaction, so
     neither can pass without the other. With no match, no code is stored and the client gets `access_denied`.
   - `tokenGuard` exchanges a code for this resource only when a connection names that code, and refreshes a token only when
     a connection names the code it came from. It decides on the resolved resource, so naming the resource only on the token
     request changes nothing. A code stored by any path that missed `codeIssuance` is worth nothing.
   - So it does not matter how the provider got there: stored consent, `prompt`, sign-in resume, continue, GET or POST, or a
     service alias. A confirmation cannot serve another request, because the PKCE challenge (S256 only) would differ.
   - The provider remembers consent and would then skip the page, so a direct authorize request for this
     resource always gets `prompt=consent`, set before the guard returns early for someone who is not signed in. The provider's own re-entry after Allow does not, or the page would never end. It answers `prompt=none` with `consent_required`.
   - There is one connection per person, client and session it was approved in. Connecting again asks again, replaces it, and deletes its
     refresh tokens. A code from the earlier attempt no longer matches.
   - The proof can be a passkey, an authenticator code or, unless a granted permission is one of the strong kind (`shared/step-up.ts`), a PIN, as for every critical action in the console. The route takes 16 KiB for a passkey
     answer, needs the Auth `Origin`, and never renews the session.
7. **Every call checks live state, inside the transaction that does the work,** after taking the same lock as other access
   changes: the token (signature, issuer, `at+jwt`, ES256, exact single audience, not expired, no leeway, no unknown critical
   claim); the connection belongs to `sub`; the person is active; the client is enabled and still
   linked to the MCP resource, which is enabled; the connection row exists; a refresh token that is
   neither revoked nor expired carries that connection's code identifier, person and client, so revocation and
   reuse detection also stop the access token; the person may still connect (rule 5); and the permission the action needs.
   `tools/list` runs the same checks. Rotation revokes the old row just before it adds the new one, so a call in between
   gets a 401 and the client tries again. The 10 second reuse window never counts as live.
8. **What ends a connection:** the endings in mcp-gateway.md rule 18, including explicitly ending the approving session but not ordinary sign-out, disabling or unlinking the client, suspending or deleting
   the person, revoking the token, or removing a platform role carrying a granted permission. The latter deletes the connection and its tokens in the membership transaction, also when a role the person keeps carries the same permission. Losing one permission through the organization ceiling stops that action, not the other grants. Devices lists only connections that
   still have a working refresh token, and those whose approved code can still be exchanged (10 minutes), so a person can end them. A spent refresh token used again after the 10 seconds ends only the connection it
   came from (CONTRACT §7.2); the person's other computers stay connected.
9. **No rule twice, and no bypass flag.** The code behind each console action is moved, unchanged, into a function that takes
   the open transaction and the acting person. The console route and the tool both call it. It returns data, not a response, which the
   route checker accepts. `setCeiling` opens its own transaction, so its body is such a function (`replaceCeiling`). Nothing about step-up changes in
   `engine()`: the console route still asks for its code before calling the function. Tools never build a URL.
10. **Audit.** The actor stays the person. The client ID and tool name travel with the request context, and `writeAudit` adds
    them to every event it stores, so they reach the audit page, exports and the outbox. Registering an app gets its own
    event. A refused call from a validly signed token is recorded without its arguments, after the rate
    limit and outside the refused transaction. Tool names come from a
    fixed list; anything else is stored as `unknown_tool`.
11. **Limits.** 64 KiB per request, checked before parsing; one message per request; 60 calls a minute per person and admin
    client, 120 for an app client (mcp-gateway.md rule 7).
    The signature is checked against signing keys held in memory for a minute (an unknown key ID reloads them at most every
    ten seconds), so a request without a valid token never reaches the database.
    When the keys cannot be read the answer is 503, not 401, because that says nothing about the token. Requests that pass wait for one of four
    places, never more than half the connection pool, and the body is read before taking a place. At the door at most 32 of one person
    wait and the rest hear busy at once, and a request whose client left goes out of the line at once. The database steps of a
    call already inside wait with only the total limit. Audit records wait for the same places even when the line is full.

## Tools

Every tool acts on the platform organization only. None takes an organization as an argument.

| Tool | Shared with | Permission |
|---|---|---|
| `apps_list`, `app_get` | `GET apps`, `GET apps/:app` | `auth:app:read` |
| `app_register` | `provisionCheck` and `provisionApp` | `auth:app:manage` |
| `app_change` | `PATCH apps/:app`, `PUT` or `DELETE apps/:app/icon` | `auth:app:manage` |
| `app_disable` | `PATCH apps/:app` with `disabled` | `auth:app:manage` |
| `proposal_get` | Request status and authorized result | Live originating connection |
| `org_get`, `allowed_permissions_get` | `GET orgs/:id`, `ceiling` | `auth:org:read` |
| `app_roles_list` | `GET templates` | `auth:org:manage`, as in the console |
| `allowed_permissions_change` | `replaceCeiling`, with `add` and `remove` applied under its lock | `auth:org.ceiling:manage` |
| `app_role_save` | `PUT templates/:id`; `version` stops one editor overwriting another | `auth:org:manage` |
| `member_add` | `POST members`, role `member` only | `auth:org:manage` |
| `member_app_roles_change` | `PATCH members/:member/roles`, app roles only | `auth:org:manage` |

`allowed_permissions_change` takes exact permission names, no `*`, and refuses `auth:`, `platform:`, `system:` and `sso:`.
It keeps every existing row it was not asked about. When the organization already allows everything it changes nothing and
says so, because replacing that setting would lock out everyone who runs Auth.

The shared functions leave three checks to their caller, so each tool makes them: the shape of every ID, the read permission
for `listApps`, `readApp` and `readOrg`, and that the app exists before `readApp`.

Left out on purpose: deleting anything, removing members, changing an existing app's audience, redirects or secret, staff
roles, owners, sessions, SSO, settings and signing keys. `tools/list` shows only what the person's permissions allow.

## Requests

Reads run unless the person chose to block them or ask first. A change never runs in the tool request.
Every change requires a `reason` alongside the tool inputs. Reads do not take one. Auth checks this one-line explanation
as in mcp-gateway.md P1 and removes it before preparing the action. Invalid or missing reasons return `invalid_arguments`
with `fields: ["reason"]`. The page quotes it as the agent's words, separate from Auth's explanation. It is encrypted,
covered by the digest when present, never logged or passed to a tool, and discarded with the arguments. Rewording it
neither changes an open request nor avoids a denial. Requests made without it before the upgrade remain valid.
The agent receives a link and a proposal ID, not a confirmation method. Requests last one day; denial suppresses the same call on the connection for a day.
For a registration the key is not part of the call: the same app, address, callbacks and registry asked again with another key gets the open request back
unchanged, and a no counts for the day whatever key comes next.
`proposal_get` stays available even if all reads are blocked. Reading a result requires the original permission and is audited.
The encrypted result expires 15 minutes after first retrieval or 24 hours after completion, whichever comes first. Disconnect removes it.

The browser submits its displayed digest from a live session on the Auth origin. Registration and enabling an app use a ten-minute
confirmation with a passkey or authenticator. Other changes require a click. The server derives that decision from the console route.
At approval it compares the sealed request with current account, role, grant and app details under the access lock.
A mismatch cancels the request (`state_changed`) before the proof is spent: no code is used up and the confirmation window stays as it was.
A refused operation rolls back to a savepoint and ends `failed`;
a database failure rolls back the approval too. Audit events attribute the operation to the person and name the agent.

`app_change` takes `app` and either or both of `display_name` and `icon` (base64 PNG, at most 40 KiB decoded, non-interlaced,
8-bit, up to 256 by 256). The server re-encodes it before storage. Null clears that override. `app_disable` takes `app` and a boolean
`disabled`. Neither operates on `auth` or `sso`.

## Client secrets

`app_register` must not return the secret as text, because tool results are kept in transcripts. The caller makes an RSA
key pair for each request on its own machine and sends the public key as `secret_key` (PEM, 3072 bits or more). The server makes the secret
as the console does, encrypts it with RSA-OAEP SHA-256, and returns only `client_secret_encrypted`. The private key never leaves the
caller and must be deleted after decryption. The key is checked before the transaction starts: public, RSA, 3072 to 8192 bits, exponent 65537, at most 4 KiB,
and a PEM block that says it is a public key. The
result is base64, with SHA-256 for both OAEP hashes. The secret is encrypted before any response is built, and never logged
or stored. This keeps it out of transcripts. It does not protect it from the agent that holds the private key.

Rejected: a one-time link (a second credential in the transcript), and letting the caller send a hash (the server could not
tell a weak secret from a strong one).

## Threats

| | Threat | Control |
|---|---|---|
| T1 | Stolen browser session approves a client | Rule 6 |
| T2 | Stolen access or refresh token | Rules 7 and 8, 5 minute tokens, refresh reuse detection |
| T3 | An instruction hidden in data makes the agent misuse a tool | No tool can delete, touch owners, or change login security; audit names the client. registration and access changes require the person to approve the exact request. |
| T4 | The MCP token used elsewhere, or another app's token used here | Rules 3 to 5 and 7 |
| T5 | A change to the shared functions weakens the console | They are moved unchanged, and the console's own proofs still run |
| T6 | Lockout through allowed permissions | See Tools; `setCeiling` has the same guard for the console |

## Proofs

P1 to P11 are tests in `test/proofs.test.ts`, under "MCP admin tools act as the person who confirmed the client".

- **P1** Address unset: everything 404. Bad configuration: the server does not start.
- **P2** Each host serves only its own routes, also with capitals, a port or a trailing dot. `Origin` and cookies on `/mcp` are refused or ignored.
- **P3** An app cannot be created with, or moved to, an audience on the MCP host.
- **P4** No authorization code is stored without a confirmation, tried through each route in rule 6. A confirmation that is
  used, expired, or made for another person, session, client, redirect or PKCE challenge gives none. A code inserted
  directly into the database cannot be exchanged. Connecting a second time, after an earlier consent, works and asks again, also
  when signed out at the start. A refresh that races a reconnect leaves no working token of the old connection.
- **P5** Each ending in rule 8 stops a token that has not expired. So does losing the permission while a write waits for the
  lock. Revoking one session's connection stops it while another session's connection keeps working.
- **P6** The MCP token is refused by `/v1/me/orgs`, `/v1/orgs/:id`, `/v1/decisions` and UserInfo, and an app token by `/mcp`.
  It holds no name or email.
- **P7** The console and the tool refuse the same person for the same reason. Every console route that asks for a code still does.
- **P8** The audit page shows person, client and tool for each change and each refusal.
- **P9** The secret is absent from the response, logs, audit and outbox; the encrypted value decrypts to one that works.
- **P10** The allowed permissions tool leaves an organization that allows everything unchanged.
- **P11** With every place taken and a flood of invalid tokens, sign-in still works and no database query runs for the flood.
- **P12** The real Hermes client connects, lists, calls, refreshes, survives sign-out and is refused after disconnect.

## Storage and rollback

New `mcp_connection` rows keep the approving session ID in `approved_in`, not a session foreign key. Migration deletes older session-bound admin grants and their refresh tokens. Calls and renewal also reject those grants. Its audit class is
`open`, like `session`, because expired sessions are removed without an actor. While a release before this one runs beside it, its sweep cancels open admin
requests, because it knows no admin kind; the ones made after it left are safe. Rollback: unset `MCP_RESOURCE`;
the tables can stay. Before rolling forward again remove sessionless admin grants; the older release could not maintain their revocation rules.

## Differences in the build

| Design | Build | Why |
|---|---|---|
| A confirmation is stored on the connection row | It is a two minute row in `verification`, keyed by a hash of person, session, client, redirect and PKCE challenge | The table and its expiry sweep exist already; `mcp_connection` then only holds real connections |
| Everything but two routes on the MCP host is 404 | A wrong method on those two is 405 | MCP clients expect 405 for the stream they may try to open |
| Four calls at once, others wait | At most 160 wait, and 32 of one person at the door; more are refused as `busy`. Audit records always wait for a place | A queue without an end is its own flood |
| A connection has all of the person's permissions | The person grants exact permissions on the approval page, starting with the ones that only read. They are part of the confirmation, and a call needs the permission to be both granted and still held | An agent should get only what its work needs |
| An admin connection survives sign-out | The person can also end it in Account settings, under Connections, from any session | Grants need a place to be seen and taken back |
| Every way into authorize is tried for P4 | A service alias and a refresh that races a reconnect are not | They meet the same check as the others: codes are stored in one place, and exchanged only for a connection that names them |
| P12 is a proof | It is done by hand with the real client after the release | It needs the public address |

Clients are registered with `cli mcp-client create <name> --admin --redirect <uri>` and stopped with `cli mcp-client disable <id>`.
