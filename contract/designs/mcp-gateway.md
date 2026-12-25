# MCP gateway: every app behind one address

Status: design agreed. Step 1 is built, step 2 is being built. The code of every step gets its own independent review before release. Extends `auth-mcp.md`, whose sign-in, connection, audit and host rules stay in force unless a rule here says otherwise.

Asked for by the owner on 2026-12-24: use Effect's MCP server; MCP Apps, Events and Tasks must work; Auth federates the MCP features of its apps as thin code mode access, "like a lite executor.sh".

## Two kinds of client

| | Admin client | App client |
|---|---|---|
| Reaches | Auth's own tools (`auth-mcp.md`), nothing else | The apps granted on the approval page, never Auth's tools |
| Who may connect | `auth:app:manage` or `auth:org:manage`, as before | Anyone who can open at least one app with an MCP address |
| Approval page | The one the owner approved on 2026-12-24 | New: the person's apps with a grant for each (rule 5) |
| Registered with | `cli mcp-client create <name> --redirect <uri> --admin` | the same without `--admin` |

The kind is stored on the client at registration, and a database trigger refuses any change, so a connection needs no copy of it. The kind and who may use it are checked at authorize, on the approval page, at the confirmation, when the code is issued, at exchange and refresh, and on every request; a missing or other kind is refused. The two kinds use two separate `McpServer` instances, so no list, tool, page, task or event of one exists in the other. App text therefore never reaches an agent through the same connection as Auth's admin tools. A person who needs both adds two entries in their agent. That agent can still mix the two itself; the gateway cannot prevent it.

## Switches

| Setting | Unset | Set |
|---|---|---|
| `MCP_RESOURCE` | No MCP address at all | The address answers, for app clients |
| `MCP_ADMIN_TOOLS` | Admin clients are refused at every check that names the kind, and none can be registered | `1`: admin clients work too |

Production needs an approval for each admin change (O4 in `auth-mcp.md`), so it sets only the first. Any other value of the second, or the second without the first, stops the server at start.

Rolling back to a release before schema version 8: unset `MCP_RESOURCE` too. Those releases do not know `MCP_ADMIN_TOOLS`, so there the address also serves the admin tools. The tables can stay.

## Parts

| Part | Source |
|---|---|
| Protocol, `server/discover`, tools, resources | `effect/ai` `McpServer.layerHttpRequestScoped`, Effect 4.2.2, revision `2026-07-28` only; app tools through `McpServer.toolSource`, which lists per request |
| Tasks (`io.modelcontextprotocol/tasks`), Events (`io.modelcontextprotocol/events`, Beta) | Ours; Effect 4.2.2 has neither |
| Requests to apps and to webhook addresses | One small client on `node:https`, following `server/registry.ts`. Effect's `McpClient` refuses task results and has no Tasks or Events |
| Code mode | QuickJS (WebAssembly) in its own pod |

Sessionless only: older revisions keep sessions in memory without expiry. Hermes tries `server/discover` first. Add `2025-11-25` only if a client we use needs it.

## Rules

1. **App address.** `mcp_url` is an https URL in exactly the form `new URL()` gives back, with a host name (no IP address), no query or fragment, set by an operator with `cli app mcp-url <app> <https url>`, or `--off` to remove it (a console field with a confirmation comes later), only for apps with a `client_id`. **Only apps run by Noovoleum get an address:** an app chooses its own display name. The approval page and Approvals show the app's ID beside a name that differs from it. Audiences and MCP addresses share one table, `acl_app_uri(uri primary key, app, kind)`, filled by a trigger on `acl_app`, so the database refuses any overlap, also between two writes at the same moment. It may not equal another registered OAuth resource or be on Auth's or the MCP host. No MCP tool can set it, and what the app publishes is never used: whoever controls it receives people's tokens for that app.
2. **Outbound requests.** Https on port 443, no user name or fragment, host names only. Resolve once, refuse unless every address is public (`net.BlockList` with the IANA special-purpose ranges, IPv4-mapped IPv6 unwrapped, loopback and 100.64.0.0/10 included), connect to that address with the original name for TLS, no connection reuse. No redirects; send `accept-encoding: identity` and refuse a compressed answer. Apps: 4 MB and 30 seconds. Webhooks: 16 KB and 5 seconds, and never to Auth's host, the MCP host or an app's address.
3. **Token for an app.** The audience is exactly the app's `mcp_url`, not the app's normal audience. So the app's normal API and every other app refuse it by the audience check they already have. Claims: `iss`, `sub`, `aud`, `azp` (the MCP client), `nv`, `orgs` with the person's current permissions in that app only, reduced to the grant (rule 5), so the app itself enforces it, `jti`, `iat`, `exp` 60 seconds. No `scope`, `sid`, name or email. When it would be too large, the call fails with a clear error; an `orgs_overflow` token is never sent, because the app could not look the rest up. `roles` is empty, because a role's name can say more than was granted. Auth's own user API (`verifyUserToken`) refuses an audience that is an app's MCP address. The client's own token is never forwarded.
4. **Confirmation** stays required for every connection. Email codes for people who are not administrators get their own purpose and code, share the limit on codes mailed to one person, and are sent only with a live signed request for a client they may use. Such a code confirms an app client only, never an admin client or any console action.
5. **Grants.** The approval page offers, per app, the permissions the person holds: no access, view, full, or an exact choice. Every app starts at no access. The grant is a list of exact permission names: it is part of the confirmation, stored on `mcp_connection` when the code is issued, and cannot grow afterwards. An app without any granted permission is not reachable. What a call may do is always the grant and the person's current permissions together, so access given to the person later is not included, and access taken away is gone at once. The organizations in which the person held each permission, and whether it reached the organizations below, are stored with the grant: the same permission in another organization later needs a new connection. "View" is every permission whose action is `view`, `read`, `list` or `open`; the page always shows the exact list. The person sees and ends connections in their account. To change a grant they connect again.
6. **One gate** for every method, `tools/list`, `tools/call`, `resources/read`, `tasks/*` and `events/*`, also from inside a script: live connection, app granted, person still holds a granted permission in it, rate limit, audit. A request that asks several apps counts once per app.
7. **No lock or database connection is held during an outbound request or a script.** Permission is checked just before every request: a call that first needs a fresh tool list is checked again after it, and so is every further page of a list. A list counts only for the address it came from: when the app's address changed in between, nothing is sent. After a role is taken away, a call already sent can finish, and its token lives at most 60 seconds. Limits at one moment, above them the answer is 503:

    | | Per person | Per app | All |
    |---|---|---|---|
    | Calls to apps | 2 | 8 | 32 |
    | Scripts | 1 | | 4 |
    | Webhook deliveries | 2 | 4 | 8 |
    | Webhook subscriptions | 20 | | |

    A request that asks several apps does so two at a time.
8. **Surface of an app client:** `search`, `describe`, `call`, `execute`. The tool list of one app is kept per person for 30 seconds, 500 lists and 32 MB at most. Tools with a page (`_meta.ui.resourceUri`) or for pages (`visibility` contains `app`) are also listed as `<app>.<tool>`, because clients show pages, and let pages call, only listed tools. A tool without `model` in its visibility is left out of `search`, `describe`, `call` and `execute`. `resources/read` accepts only a `ui://<app>/<encoded>` address that a tool in the person's current list names; the decoded address must start with `ui://` and the content must be `text/html;profile=mcp-app`. Addresses are rewritten in both directions. Of `_meta.ui`, a page keeps only `prefersBorder`: no camera or location, no origin of its own, and by the specification's default no outside address. That default is enforced by the client, not by us. Prompts, completions, skills and resource lists are not relayed. A tool or event that uses `x-mcp-header` is left out.
9. **Some calls ask the person first.** Such a call becomes a proposal, whether it comes through `call`, a script or `<app>.<tool>`. The gateway stores it and answers at once with a status, an ID and a link; the person says yes or no in the browser. See "Proposals". What asks depends on the kind of tool, worked out on every call from a list at most 30 seconds old, never from anything saved. The first row that fits counts:

    | What the tool says | Kind | Asks |
    |---|---|---|
    | `undoable: false`, or both `readOnlyHint: true` and `destructiveHint: true` | Always asks | Always |
    | `readOnlyHint: true` | Only reads | Never |
    | `destructiveHint: false` | Adds something, or changes a value | The person decides. Runs unless they say otherwise |
    | `undoable: true` | Replaces or removes, and can be put back | The person decides. Asks unless they say otherwise |
    | Anything else | Cannot be undone, or the app does not say | Always |

    `undoable` stands for `com.noovoleum/undoable`. A hint that is not true or false takes the tool, and any other of its name, out of the list. This guards against mistakes and injected text, not against a dishonest app: only apps run by Noovoleum get an address.
10. **`execute`** runs in its own Deployment: a network policy denies everything outgoing and lets in only Auth, no secrets, no service account token, read-only files, not root, own memory and CPU limits. A pod runs one script at a time, each in a new process. Auth opens the connection and proves itself with a short-lived signature; the pod holds only the public key. The script can only ask for a tool call on that connection, which belongs to one person, client and set of apps and passes rule 6 in Auth. Auth itself enforces every limit and refuses any other message: 64 KB source, 30 seconds in total, 50 calls, 64 KB per argument, 512 KB per result, 256 KB returned. The pod adds 64 MB memory, 512 KB stack and 5 seconds of computing. No network, files, timers or imports in the script. The release proves both directions of the network policy: the pod cannot connect out, and another pod cannot connect in. Until then `execute` is not offered.
    - Accepted risk: a script that breaks out of QuickJS and its process could stay in the pod and see or misuse later scripts there, within rules 6 and 9. Pods are replaced daily.
11. **Audit.** `mcp.call`, `mcp.read`, `mcp.script`, `mcp.task` and `mcp.event`, with person, client, app, name and outcome. Names must match a fixed pattern. A call is recorded twice: as started, together with its check, and with its outcome; a start without an outcome means that Auth stopped in between. Lists and refusals are recorded once. Arguments, results and scripts are not stored.
12. **Tasks.** Only when the client declares the extension on that request; otherwise `-32021` with `requiredCapabilities`, on every `tasks/*` method too. An app's task gets our own random ID in `mcp_task`, stored before the answer, bound to the connection and app. `tasks/get` and `tasks/cancel` are relayed through rule 6 with the ID and `Mcp-Name` rewritten; a finished result, also one that is finished at creation, gets the same limits and label as a direct one. An unknown, expired or foreign ID is `-32602`, a wrong `Mcp-Name` is 400 with `-32020`, and `tasks/update` is not offered. A task inside `execute` is an error: the extension is not declared there. Effect still answers `tools/call`. Our handler puts the task in a slot that belongs to that one request, never in the answer, so neither app nor client can forge it. Effect may return a stream before the handler has finished, so the outer layer first reads the whole answer, within the size limit, and only then looks at the slot and replaces the final message, for JSON and event-stream alike.
13. **A request for input** is never relayed, because it may contain links and needs its own rules. Apps are not told that the client supports elicitation, sampling or roots. A task that asks, at creation or later, is cancelled at the app and stored as `failed` with an error, so every later `tasks/get` says the same. A direct answer that asks is an error.
14. **Events.** `events/list` and `events/poll` are relayed, with names `<app>.<event>` in requests, headers and every returned event. Delivery modes other than `poll` and `webhook` are removed, and an event left with none is not listed. `events/stream` is `-32026`, a wrong `Mcp-Name` is 400 with `-32020`.
15. **Webhooks pass through the gateway,** which is a complete subscriber towards the app and a complete sender towards the client, both as the Events specification describes.
    - Route: `POST /events/<ID>` on the MCP host, only when webhooks are on; this extends rule 2 of `auth-mcp.md`. JSON only, 256 KB, no cookies. The ID is random and carries our own signature, so a made-up one gets 404 without any database work.
    - Subscribing: only to receiver addresses an operator has allowed, Hermes first; the specification accepts that instead of a challenge. Check `whsec_` (24 to 64 bytes), store the row as pending, subscribe at the app with our address, our own secret and at most 15 minutes, and answer the app's challenge ourselves. The client gets an ID made from person, client, address, event and arguments, never ours or the app's, and never a longer time than the app gave.
    - Receiving: signature and a timestamp within 5 minutes. A pending row accepts only the app's challenge, because the app's subscription ID is not known yet. An active row requires that ID, and still answers a new challenge itself.
    - Sending: rule 6, restored name, the client's secret, the app's `webhook-id` unchanged so that retries can be recognised. `gap` and `terminated` are passed on, `verification` never. The app gets only a status code, never the client's answer, so it retries and suspends by its own rules and Auth keeps no queue. A client's 410 or 413 ends that one delivery.
    - Ending: `events/unsubscribe` from the client is relayed. A disconnect or a lost permission stops forwarding at once and sends the client `terminated`; the app's deliveries are accepted and dropped until its 15 minutes are over.
    - Stored: person, client, connection, app, event, address, both secrets (encrypted with a key of their own), a keyed hash of the arguments, and expiry. Expired rows are deleted.
16. **App text is untrusted.** Descriptions are cut at 2 KB and results are labelled with their app's ID, not its name, which the app chooses. Structured data is returned as text below the label. An answer that contains the token it was asked with is refused. Text in one app can still steer an agent in another app of the same connection. The page lets people leave apps out; rule 9 limits the damage.

## Proposals

Owner's decision, 25 December 2026: an agent may propose a destructive change, and a human must approve it. The human is the person the agent acts for. They could do the same thing in the app, so the point is that a person says yes, not the agent. For such calls this replaces the vote by others in `APPROVALS.md` sections 6 and 9. An agent with an identity of its own is not covered here.

- **P1. Making one.** Rule 6 passes first: the permission is granted to this connection and still held, otherwise the call is refused as before. The row holds the person, client, connection and its current code, app, tool, the arguments, a hash of the tool's definition (the app's MCP address, name, title, description, input schema, hints, `undoable`), a keyed digest over all of these and the ID, and the end time, 15 minutes later. The same call again on the same connection (same app, tool and arguments, in any order) gives the open or running proposal back, not a second one, and for 15 minutes after a no it is refused with `denied_recently`. When the app changed the tool or its address since, the open one is cancelled and a new one made.
- **P2. Limits.** 5 open proposals per connection and 10 per person; above that the call is refused with `too_many_proposals`. Making one also counts as a call.
- **P3. Saying yes.** Only in the browser on the Auth host: that person's live session, Auth's own `Origin`, and a step-up. The passkey challenge or emailed code is made for this one proposal and digest and works for nothing else. An authenticator code or a PIN cannot carry a digest, so it is checked in the same transaction that approves this proposal. The code is spent there; a PIN is not used up. A PIN counts here as section 4 of the PIN design says. A plain button never approves. The request repeats the digest the page showed. The step-up is told the permissions the call would carry in that app, because an app does not name the one a tool needs; for a tool of Auth's own it is that tool's permission. No tool, token or link can approve; the link only opens the page, which asks for sign-in and gives 404 to anyone else. The page cannot be shown inside another site.
    - Accepted risk: these factors stop an agent that has only its token. Against an agent that controls the person's browser they protect less. A passkey needs the person each time, but the system prompt does not say what is confirmed. An authenticator code works once, for whatever it is sent with. A PIN keeps working once it was seen. An agent that also reads the person's mail can set up a factor of its own.
- **P4. What is shown is what runs.** The page shows app, tool, agent and the stored arguments as plain text, with hidden and direction-changing characters made visible, every text value in quotes, and never shortens them without saying so. On approval, in one transaction under the access lock: still open and not expired, same digest, rule 6 again, then the state becomes `running`. The gateway then reads the app's list fresh; a changed or missing tool, or a list from another address, ends it as `tool_changed`, and nothing is sent. An address that does not answer ends it as `not_sent`. Rule 6 runs once more between that list and the call, on the connection that asked and not one made again since; what stops the call before it is sent ends it as `not_sent`. Under rule 7, approved calls have two places of their own for the person and eight for the app, so agents' calls cannot use them up; each keeps one place from the list to the answer. The 32 in all are shared. The arguments sent are the stored bytes.
- **P5. At most once.** `running` is committed before anything is sent, and only one request can make that change. A lost answer, a timeout or a restart gives `unknown`: the page and the agent are told it may have happened, and nothing repeats it. Auth's own tools do their work in the transaction that approves, so for them there is no `unknown`.
- **P6. What ends it.** Denied, expired, or cancelled: the connection ended or was made again, or the permission is gone. A sweep looks at the 200 oldest open ones once a minute, and approving checks again; a server with MCP switched off only ends what ran out, because it cannot see connections, so what waits is there again when MCP comes back in time. In the moment in which the agent renews its token, a waiting proposal is not ended, and a yes is refused as `agent_renewing`: the confirmation is not spent, and the person tries again. An approved call that meets this moment ends as `not_sent`. An ended proposal cannot be opened again.
- **P7. The agent reads the outcome** with `proposal_get`, by ID, on the same connection only. Any other ID is `not_found`. Without access to this app any more, but still to another one, it learns how it ended, but not the result. Without any access left the connection is not live, and every request is refused; the person still sees the outcome on the page. Every read is recorded. The result gets the limits and label of a direct answer.
- **P8. Storage.** Arguments and result are encrypted with a key of their own. The arguments are deleted when the outcome is known or the proposal ends, the result 15 minutes later. One exception: with `unknown` the arguments stay, and the page shows them, until the entry leaves the list after 30 days. The person is told to check in the app, and cannot without knowing what was asked. Neither reaches the audit log, which gets `mcp.proposed`, `mcp.approved`, `mcp.denied`, `mcp.expired`, `mcp.cancelled` and `mcp.outcome` with person, client, app and tool.
- **P9. One inbox.** The list is the Approvals page (O1 in `APPROVALS.md`). It shows a person their own proposals only.
- **P10. Auth's own tools.** Removing a person from the organization becomes a tool that only proposes. So does switching an app off: Auth has no way to delete an app today. Owners, instance admins, sign-in security and signing keys stay in the console.

### What needs approval

Owner's decision, 25 December 2026: the person chooses what asks them, except for what cannot be undone. The choice is for one app and counts for all their agents.

- **P11. The choice.** "Ask before every change" or "Ask only when it matters". The second is the default and means the table in rule 9, with single actions the person set to ask or to run. "Ask before every change" overrides those settings and leaves them stored, so going back brings them back as they were.
- **P12. Storage.** `mcp_ask(user_id, app, tool, ask)`, one row for each choice the person made, also when it equals the default, so that it holds when the default changes. An empty `tool` is "every change" and exists only with `ask` true. Rows go with the person or the app; one who is deleted in the console and restored later has their choices back, but no connected agent. Order: a tool that always asks, asks; one that only reads, runs; then "every change"; then the row of the tool; then the default. So no row can unlock a tool, also not one that could be undone when the row was saved.
- **P13. When it is read.** In the transaction that checks rule 6 and records the call as started. If the choice is to ask, no start is recorded and a proposal is made. A change counts from the next call. A choice to run never runs a call a second time: when the same call on the same connection has a proposal that is open or running, the agent gets that one back; when the person denied it less than 15 minutes ago, it is refused; when it ended as `unknown`, it asks again. When they approved it and it ran less than 15 minutes ago, the agent gets `already_ran` and reads the outcome; one that failed asks. A destructive call that runs by choice leaves a mark in the transaction that starts it, and the mark goes when the app gave a clear answer or nothing was sent. While it is there, 30 days at most, the same call on the same connection asks. A connection made again starts without this memory. A call that is not destructive leaves no mark. A destructive action runs by choice only on a list that was fetched for this call, not on the one from up to 30 seconds ago (rule 9). An approved call is sent whatever the choice says by then.
- **P14. Changing it.** One Save is one request with one confirmation: `PUT /v1/mcp/asks/:app` carries a list of changes for one app, each with the action, the setting as the page showed it and the new one. It is saved as a whole or not at all, and fails when any of them changed meanwhile. Only in the browser on the Auth host, with the person's live session and Auth's own `Origin`. A list that asks less anywhere needs one step-up with a passkey, authenticator or PIN, never an emailed code; a list that only asks more needs none. Asking less is: writing `ask` false, or turning "every change" off. A passkey challenge is made for a digest of the app and the whole list. Audited as `mcp.ask_changed`, one entry for each setting, with person, app, action and the new setting; no action means "every change". At most 1,000 single settings for one person; "every change" does not count. A tool whose name is an IP address is not offered at all, because the audit log would drop the name.
- **P15. From a request.** The page of an open request offers "Don't ask again for this action", unless the tool always asks or "every change" is on. The approval then carries `remember`; the server refuses it in those two cases before a factor is spent, and with an emailed code. A passkey challenge is made for the proposal, its digest and `remember` together. The setting is saved when the call has ended, also when it failed, but not when nothing was sent (`tool_changed`, `not_sent`): the person may not have seen that version. The proposal stores whether its tool always asks.
- **P16. What the page can show.** Auth has no list of an app's actions. The page asks for one app at a time, with POST. Auth then asks that app through the person's own live connections, the five newest that reach it, each with its own grant, joins the answers, and takes the stricter kind where they differ. It counts against the same limits as the agent, and the audit names the person, not an agent; above the limit no app is asked, and nothing is recorded. The actions keep the app's own order. Titles are cut at 80 characters and shown as plain text; the tool's name stands below only when two actions have the same title. Saved settings always show, also without a connection, without a matching tool or when the app does not answer, and can be changed then. The page that connects an agent says when the app has actions that run without asking because the person chose so.
- **P17. The agent** gets no tool, address or hint for this. `describe` says `needs_approval` with the choice in it, and a call that has to ask answers as in P1. P2 still holds: with "every change", the sixth waiting call of one agent is refused.
- **P18. Auth's own tools** (P10) always ask.

**The page** is `/approvals/settings`, next to the requests. Switches change nothing until Save, which stays in view. Any further change ends an open confirmation, because that was made for the list before it. With "every change" on, all switches stand on "Asks first" and are locked; the single choices come back with "Ask only when it matters". The red Approve button is only for what always asks.

The approval page for a new agent says "Changes that can't be undone always ask you first".

## Order

1. Admin client: `auth-mcp.md` on Effect's server. The page is approved. Warden is registered with it.
2. App client: approval page, rules 1 to 9, 11 and 16, with `search`, `describe` and `call`. Warden is first.
3. Proposals and the Approvals page.
4. `execute`.
5. Tasks and `events/poll`.
6. Pages of apps. No app has one today.
7. Webhooks. The first step that adds a public route and requests to a client's address.

Apps, in this order:

| App | What it needs |
|---|---|
| Warden | Accept Auth's token. An administrator links each person's Warden account to their Auth ID |
| Superset | The same. It finds people by username or email today, and the token carries neither, so it has to map `sub` to its own user. Not started |

Hermes supports Events by webhook only. No Tasks or Apps support was found in its MCP client, so those two are proven with a test client.

## What an app must do

1. **Accept Auth's token for its MCP address, and nothing else new.** ES256, header `typ` `at+jwt`, keys from `<issuer>/jwks`. `iss` is Auth's issuer. `aud` is one value, exactly the app's MCP address. `nv` is `"1"`. Refuse a token with `act`, `cnf` or `orgs_overflow`, or one that has expired. It lives 60 seconds, so do not cache a decision longer.
2. **Know the person by `sub`.** The token has no name or email. An account the app already has is linked to that ID once, by an administrator, never by a matching address.
3. **Allow only what `orgs` says.** Each entry has `id`, `scope` and `permissions`, with full names such as `warden:tickets:view`. The list is already reduced to what the person granted. An app for one organization counts only that organization's entry. Rules the app has itself still apply on top.
4. **Refuse that token everywhere but the MCP address**, or apply the same limits there.
5. **Answer revision `2026-07-28`** over HTTPS on a public host name, without sessions, redirects or compression, within 30 seconds and 4 MB.
6. **Mark every tool** with a short `title`, `readOnlyHint` and `destructiveHint`. `destructiveHint: false` means that nothing a person made is lost. MCP has no hint for "can be undone", so an app says that itself:

    ```json
    "_meta": { "com.noovoleum/undoable": true }
    ```

    Say `true` only when the person can put everything back as it was with what the app keeps, and can find it there. Without it, a destructive tool asks every time and the person cannot change that. Say `false` for a tool that destroys nothing but has an effect outside the app that cannot be taken back, such as sending an email. Something added inside the app, such as a comment, needs neither. Never use a tool's name again for something else, and tell people when a tool is renamed or split: their choice belongs to the name. The title is what the person reads when they decide.

For pages: one self-contained HTML file; a page that calls tools takes its prefix from the name in `hostContext.toolInfo.tool`, for example `warden.` in `warden.ticket_show`. For webhooks: follow the Events specification.
