# Self-serve SSO: SAML and OIDC connections per organization

**Status:** design for review, not implemented. Only the staff IdP link ships now, in this PR: an account that already
exists can link it from Account security, with `Link`, or `Linked` and `Unlink` like any provider row; a new link is offered
on the installation's SSO domains, and a link that exists stays listed; a refused SSO sign-in says so; a link verifies an
address that is not verified here yet, on the IdP's assertion of it, and a linked sign-in leaves the account's name and
address its own. Everything else needs the owner's decisions under *Decisions for the owner* and an
independent review before any code.

## Glossary

| Term | Meaning |
|---|---|
| Connection | One organization's identity provider: an OIDC client configuration or a SAML IdP configuration, plus the email domain it answers for |
| Staff IdP | The one platform-wide federation configured by env today (`AUTHENTIK_*` or `ZITADEL_*`), provider id `authentik` or `zitadel` |
| Domain authority | Proof that the organization controls a domain: a DNS TXT record on that domain, checked by Auth |
| JIT | Just-in-time account creation at a first SSO sign-in |
| Link | An `account` row binding an IdP identity (provider id + subject) to a user |
| Implicit link | Linking by email match at sign-in, without the user linking it from a signed-in session |
| Step-up | This repository's critical-action proof: an authenticator code or an emailed code bound to the session and the action ([server/engine.ts:106](../../server/engine.ts#L106)) |
| Capability | A permission from the catalog: the member's role permissions ∩ the registered catalog ∩ the organization ceiling ([server/acl.ts:1–2](../../server/acl.ts#L1-L2)) |

## Problem

SSO is one env-configured staff IdP and, for an account that already exists, it does not work:

- `user.validateUserInfo` refuses an email match for every provider except Google and Microsoft, so the staff IdP's
  sign-in for an existing account ends as `account_not_linked` ([server/auth.ts:219–233](../../server/auth.ts#L219-L233),
  [test/federation.test.ts:55–62](../../test/federation.test.ts#L55-L62)).
- The console offered no way to link it: Account security listed only the configured social providers. The link route
  itself (`/link-social`) always accepted the staff IdP; nothing called it.
- The sign-in page turns every refusal into "That sign-in method isn't available … You can link Google or Microsoft",
  which is false for SSO.

Evidence (QA `auth.noovoleum.dev`, 2026-12-04): three sign-ins reached `/api/auth/callback/authentik` and returned 302
after 242–568 ms, with no token-exchange or user-info error in the pod log, which is the `handleOAuthUserInfo` refusal
path; the QA database holds that account with `credential` and `microsoft` links and no `authentik` link. Two other
staff accounts hold `authentik` only, created by first login on 2026-11-17, so first-login creation is the only SSO
path with evidence of having run.

Which rule refused follows from the log. Better Auth's own gate for an address the IdP does not assert as verified
returns `account not linked`, and `callback.mjs:167–169` logs it at ERROR. Our rule throws an `APIError` with the same
code, and `:163–164` redirects without a log line. These attempts logged nothing, so the IdP asserted a verified
address and our rule refused.

What is missing is the engine. An organization cannot connect its own identity provider; SAML does not exist; the
staff IdP's domain list only decides where a button appears; and nothing states which connection may create or attach
an account.

## Current behaviour and sources

| Basis | What exists |
|---|---|
| this PR | [`server/auth.ts:192–203`](../../server/auth.ts#L192-L203): the staff IdP is one `genericOAuth` provider chosen by env, PKCE, `requireEmailVerification`, `overrideUserInfo` off. [`:121`](../../server/auth.ts#L121): `SSO_EMAIL_DOMAINS` decides which addresses are offered the SSO button; it authorizes nothing. [`web/src/console/sign-in.tsx:233`](../../web/src/console/sign-in.tsx#L233): the button appears for a configured domain, and for every address while none are configured, and [`:271`](../../web/src/console/sign-in.tsx#L271) is `startSso`, which posts `/sign-in/social`. |
| this PR | [`web/src/console/pages/account-security.tsx`](../../web/src/console/pages/account-security.tsx): Account security links a provider through `/link-social` (signed in, same email) and unlinks it through `/unlink-account`. [`server/guards.ts:135`](../../server/guards.ts#L135): only email code and passkey sign-ins, a password sign-in without an enrolled second factor, and the second-factor verification of a sign-in count as local; every federation callback stays non-local, so SSO cannot satisfy a freshness requirement. |
| `main` `9a60971` | Invitations, the capability catalog, the ACL lock with provenance GUCs, step-up and audit triggers exist and are reused ([contract/CONTRACT.md §11.4–11.5](../CONTRACT.md)); the audit triggers get one guard each, as section 5 states. Account self-service exists: [`signin-lock.ts:29`](../../server/signin-lock.ts#L29) `keepSignIn` refuses the removal of the last way to sign in, inside the removal's own transaction, and a platform owner never unlinks with a session alone (`:31`). |

**Provider source pin.** Package citations are under `package/dist/` of the registry tarballs `better-auth-1.7.29.tgz`
(the `bun.lock` pin, with `better-call` 1.4.6) and `@better-auth/sso-1.7.29.tgz` (not a dependency today). They were
read for this design; no runtime behaviour of the SSO plugin has been executed.

## Verified seams

| Seam | Consequence |
|---|---|
| Better Auth `oauth2/link-account.mjs:99–392`: one function, `handleOAuthUserInfo`, resolves linked sign-in, the email-match link (`:166–225`, gated by trusted provider or verified email plus a verified local email), first-login creation (`:296–357`) and the session. `api/routes/callback.mjs:141–170`: an `APIError` from it becomes `?error=<code>` with no log line; a returned error is logged. | There is one place for account policy. It already runs for Google, Microsoft and the staff IdP. |
| SSO plugin `index.mjs:3021,3993`: SAML and OIDC sign-ins call the same `handleOAuthUserInfo`, but with `source: { method: "sso-saml" }` or `"sso-oidc"` and the connection under `source.sso.providerId` (`:3034–3040`, `:4015–4021`). Our `validateUserInfo` reads `source.oauth.providerId`; it acts on `link-account`, and for the staff IdP's first login on `create-user` too. | One account path, but today's rule does not carry over as it is: it would refuse every email-match link for a connection without reading which one, and says nothing about first-login creation. The rule must read `source.sso` too (§3). |
| SSO plugin options (`index-CndkJEsk.d.mts:322–520`): `resolveUser` gives the last word on a verified identity inside the same transaction as the account and the session; `guardProviderMutation` runs after the provider row is locked, before an update or a delete; a creation does not pass through it. Defaults: `disableImplicitSignUp` unset (sign-up allowed), `organizationProvisioning.disabled` unset (members added, `index.mjs:178–194`), `domainVerification.enabled` unset (no check), `providersLimit` 10, `trustEmailVerified` off and deprecated, so the mapped `emailVerified` is false unless it is on (`index.mjs:2969,3935,3946,3959`). | Policy has a transaction-bound place to live (`resolveUser`) besides the early hook. Every sensitive option has an off value. Two are already off unless turned on (`defaultOverrideUserInfo`, `trustEmailVerified`); the others must be set (§3). |
| SSO plugin `index.mjs:3157–3537` `/sso/register`: `sessionMiddleware` only; any signed-in user may register up to `providersLimit` (default 10, `:3324`), with or without an organization; with one, membership and the hard-coded owner/admin role (`:3340–3352`). Reserved ids: built-in account providers, configured social providers, the staff IdP (`:3354–3363`). | The native management routes are not an authorization model for this product. Keep them off; authorize through our own endpoints. |
| SSO plugin `index.mjs:3558` `/sign-in/sso`: unauthenticated; resolves the connection from an email's domain, a domain, a provider id or an organization slug; refuses a connection whose domain is unverified only when `domainVerification.enabled` (`:2834,:3704`). TXT lookup for `_better-auth-token-<providerId>.<domain>` through `node:dns/promises` (`:2518–2520`, `:2590–2608`). | Registration must be restricted and verified before it can send anyone anywhere. Auth needs DNS egress. |
| SSO plugin SAML (`index.mjs:1480–1520,2870,4215`): `InResponseTo` is validated unless disabled; IdP-initiated responses are refused unless `saml.allowIdpInitiated`; `wantAssertionsSigned` defaults to false. | Require signed assertions. IdP-initiated stays off. |

## Options

| Option | Disposition |
|---|---|
| Keep the staff IdP as the only federation | Does not meet the request: no SAML, no per-organization provider. |
| Build connections on `genericOAuth` with our own rows, verification and SAML code | Reject: a second SSO engine to test and maintain; SAML would still need a library. |
| Adopt `@better-auth/sso` 1.7.29 for the protocols, keep its management routes off, own authorization and account policy | **Choose.** Same vendor and version as the pinned Better Auth; the account path is the one already in use. New dependency, so it is the owner's decision (under *Decisions for the owner*). |

## Decision

### 1. What is reused

- The staff IdP stays exactly as configured. Its provider id is reserved for connections.
- `handleOAuthUserInfo` stays the one account path for every connection. `validateUserInfo` changes: it reads the
  connection from `source.sso.providerId` as well as `source.oauth.providerId`.
- Invitations, the capability catalog and ceiling, the ACL lock with `asActor`, step-up and the error-redirect rules
  are used as they are. The audit triggers are used as they are with one guard each, for the connection table only,
  which section 5 states. No new lock, audit sink or session kind.

### 2. Model

A connection is one `ssoProvider` row with a required `organizationId`: provider id (`[a-z0-9-]`, unique, not
reserved), one domain, `issuer`, and either an OIDC configuration (discovery URL, client id, secret, PKCE) or a SAML
configuration (IdP metadata XML or entity id, entry point, signing certificates). The table joins the audited set and
the ACL lock like `acl_app`: its writes are `privileged`, so one that changes a column has to be attributed
([server/acl.ts:183–190](../../server/acl.ts#L183-L190)). An organization has at most one connection; a domain
belongs to at most one connection. The server contacts only
public `https` hosts for a connection: the discovery or metadata address and, for OIDC, every endpoint the document names, checked when it is
saved and again on every request, in linking and in sign-in. Each new connection looks the name up itself and uses only addresses that
pass the check, so a name that has moved inside our network by then is refused. These requests connect directly and ignore proxy variables such as `HTTPS_PROXY`. The server follows no redirect, and waits ten seconds for at most 1 MiB (SAML metadata: 100 KiB). A name that does
not resolve and one that resolves inside our network get the same answer, and the plugin's own error text never leaves the server.
Loopback is allowed only when Auth itself runs on a loopback name.

- A domain in `SSO_EMAIL_DOMAINS` cannot be claimed: the staff IdP owns it.
- A domain is claimed only after its TXT record is seen. Until then the connection can be edited and deleted, and
  signs nobody in.
- The client secret stays in the row, readable by the runtime role only, as `account` tokens are today. No endpoint
  returns it; audit rows name the row, never the value.

### 3. Account policy

| Action at sign-in | Default | When a connection is allowed more |
|---|---|---|
| Sign in an account already linked to this connection | allowed | — |
| Sign in an account with the same, locally verified email that is not linked | **refused** (`account_not_linked`); the user links it from Account security. For the staff IdP that is `/link-social` today. The SSO plugin has no signed-in link flow for a connection, so phase 2 has to build one: it binds the IdP identity to the signed-in session and requires the verified address to equal the account's, under the connection's lock (section 5) | implicit link, per connection: only with a verified domain and an address whose `email_verified` claim our own code has read; a platform owner's account is never linked implicitly |
| First sign-in of an unknown address | **refused**; accounts still come from an invitation | JIT, per connection, only for a verified address at the verified domain; the new account gets no membership |
| Add the user to the organization, or map IdP groups to roles | **not built** | not planned: memberships come from invitations and the role engine |
| Replace the local name or email from the IdP profile | off; the link changes neither the account's name nor its address. It stores its own row and marks the address as verified when the IdP asserts it as verified | never for the email |

The plugin's own defaults allow most of what this table refuses, so each row needs a setting that the first
implementation PR carries, or a test that keeps a default which already holds, with one proof per row:

| Row | What makes it true |
|---|---|
| No first-login creation | a refusal in `validateUserInfo` for every `create-user` that a connection starts (`source.sso` set), whatever the request says. The staff IdP's first login keeps creating its account, and its hook refuses, before any row is written, a first login whose address the IdP does not assert as verified. No database rule exists for a connection's write: the `user` row's triggers (`noov_user_priv`, `noov_owner_invariant`) carry other rules, so a later PR has to add one. `disableImplicitSignUp: true` is set too, but it is not the gate: `POST /sign-in/sso` takes `requestSignUp`, which bypasses that flag in the OIDC callback (`index.mjs:3554`, `:4013`; the SAML callback does not read it) |
| No membership | `organizationProvisioning: { disabled: true }` |
| No implicit link | `validateUserInfo` reading `source.sso.providerId`. `account.accountLinking.trustedProviders` plays no part in a plugin sign-in: the plugin decides trust itself, from the connection's `domainVerified` and the address's domain (`index.mjs:2992`, `:3965`), and passes it to Better Auth. That is why `domainVerification.enabled: true` comes before any allowance is even possible |
| Nobody signs in through an unverified domain | `domainVerification.enabled: true` |
| Only our endpoints write connections | `providersLimit: 0` (native registration then answers "disabled") plus the refusals in §5 |
| A verified address means what it says | OIDC: read the ID token's `email_verified` claim in `resolveUser`, for the address that is being linked. SAML carries assertion attributes, not an OIDC `email_verified`, so it needs its own trusted attribute mapping before any decision relies on one. Never `trustEmailVerified`, which is deprecated and trusts every connection's claim |
| No profile rewrite | already the default: `defaultOverrideUserInfo` falls back to `false` (`index.mjs:3415`). A test keeps it; a connection's registration may still set `overrideUserInfo` in its body, so the endpoint for connections has to refuse that field. A `resolveUser` result carries a profile as well (`selectedUser.profile`, `index.mjs:4024`), so that result must never ask for a profile update |

`validateUserInfo` gives the early refusal, as it does today, and it has to learn connections before it can allow
anything: it reads `source.oauth.providerId` only, while the plugin passes `source.sso.providerId`. With the implicit-link
allowance off for every connection, the changed hook refuses an email match for a connection exactly as it refuses the
staff IdP today, and the Google hosted-domain check stays as it is. An allowance turned on for one connection changes the
hook for that connection only, and only after its verified-domain check and our own reading of `email_verified`. Binding a
connection's link to the user it was offered to is new policy, not a property of the staff IdP's rule: `noov_sso_link_verifies`
names the two staff ids and only marks an address verified. A connection needs its own rule at the account write, in that
row-trigger shape, because a hook runs before the write lock.

### 4. Sign-in

```mermaid
sequenceDiagram
    participant U as User
    participant P as Sign-in page
    participant A as noovoleum-auth
    participant I as Organization IdP
    U->>P: types an email, presses Continue with SSO
    P->>A: POST /api/auth/sign-in/sso {email}
    A->>A: domain → one connection, enabled, domain verified
    alt none, or not verified
        A-->>P: refusal; the page offers the other ways this account has
    else
        A-->>U: redirect to the IdP (OIDC: code + PKCE; SAML: AuthnRequest)
        U->>I: signs in
        I->>A: callback (code, or signed SAML response)
        A->>A: verify issuer, audience and signature; SAML: InResponseTo. The pinned OIDC callback checks no nonce
        A->>A: resolveUser under the ACL lock: linked? verified domain? JIT?
        A-->>U: session, or /sign-in?error=<code>
    end
```

- Where a mail sender is configured, the email code stays available for a domain with a connection, so a broken IdP
  is not a lockout. Without a sender there is no such fallback. There is no "SSO required" switch in this design.
- `/v1/meta` keeps publishing only the staff IdP. The page asks nothing about connections until an email is typed.
  Three things are disclosed, and they are not the same:
  - **Public protocol metadata.** `/sign-in/sso` can be called directly, without the page, by provider, organization
    or domain. Its answers differ between no connection, a connection of another protocol and one whose domain is not
    verified (`index.mjs:3682`), and it says whether a domain has a connection and where to send the browser. Of the
    connection it returns only what the redirect needs: for OIDC the IdP's authorization endpoint and the client id
    (`index.mjs:3717–3735`), for SAML the address of the IdP's single sign-on service (`index.mjs:3748`, `:3768`).
    `/sso/saml2/sp/metadata` for a connection serves SP metadata XML: our entity ID and our assertion consumer URL,
    which names the connection, and whatever else the SP XML we were given holds, such as the SP's own certificate.
    Anyone who asks learns that a connection exists for a domain. SSO cannot work without this: a connection nobody
    can find is a connection nobody can sign in through.
  - **What the person signing in sees.** A sign-in through a connection redirects to that organization's IdP, so that
    person sees where they are sent.
  - **Protected management reads.** The rest of the connection's stored record: the IdP's protocol configuration and
    certificates, and its domain verification token. It is returned by the management endpoints only, under the gates
    of section 5. The client secret is write-only and never returned (section 2). Neither `/v1/meta` nor the two
    public routes above returns any of it.
  One field has two meanings. The connection's top-level `issuer` is the IdP's issuer for an OIDC connection. For
  SAML it is our own SP entity ID: the plugin documents `samlConfig.issuer` as the SP entity ID used in SP metadata
  when `spMetadata.entityID` is not set (`index-CndkJEsk.d.mts:125–131`), registration copies the top-level value
  into it (`index.mjs:3487`), and the plugin falls back to the connection's `issuer` as the SP entity ID when none is
  configured (`index.mjs:1679`). So the rule: a SAML connection is registered with an SP entity ID of its own, the
  IdP's issuer is never used as an SP entity ID, and it appears in no public metadata.
- A sign-in that an application started must keep its signed request across the IdP handoff. `/sign-in/social` does
  that through the provider's `oauth_query`; `/sign-in/sso` does not, so an application-started sign-in keeps offering
  the staff IdP only until the continuation is proven for connections.
- Every refusal lands on `/sign-in?error=<code>` with our own words; `error_description` is dropped.

### 5. Who changes a connection

| Action | Level | Gate |
|---|---|---|
| Read the connection's stored record, download SP metadata from the management API | normal | `sso:connection:read`, `auth:org:read` or the right to manage the connection. The protocol's own metadata URL stays public (section 4) |
| Create or replace a connection or its secret | critical | connection management (below), strong confirmation, confirm gesture |
| Issue a domain challenge or verify the domain | critical | same management and strong confirmation |
| Allow JIT or implicit link | critical | same, and never for the platform organization |
| Delete a connection | critical | same, and type the organization name |
| Enable IdP-initiated sign-in, single logout | — | not offered |

Nobody can manage a connection for the platform organization. Staff sign-in is configured on the server.
For any other organization, it and all its ancestors must be active. Either of these grants allows management:

- A member holds `sso:connection:manage` through an organization role within its ceiling, including a role
  scoped to a subtree. Organization owners and admins receive it when the ceiling allows it.
- An instance owner or instance manager holds `auth:org:manage` in the platform organization. This does not require
  membership in the target organization and is independent of that organization's ceiling.

The native routes
`/sso/register`, `/sso/update-provider`, `/sso/delete-provider`, `/sso/request-domain-verification`,
`/sso/verify-domain`, `/sso/providers`, `/sso/get-provider` and the logout routes are refused; parameterized ones are
refused in the before-hook by endpoint pattern, because `disabledPaths` compares literal paths. `/sign-in/sso`,
`/sso/callback/:providerId`, `/sso/saml2/sp/acs/:providerId` and `/sso/saml2/sp/metadata` stay public.

**What becomes of the links.** A link holds a provider id and a subject, not an issuer, and a sign-in is resolved by
that pair before any address is compared (`oauth2/link-account.mjs:111–137`). So the question is whether a provider
id can come to mean another IdP while its links stand, and it has to be answered for every writer of a link, not
only for the two management routes refused above. The pinned plugin answers it for the routes and the callbacks it
owns. Our own endpoints and our own link flow keep the same rules, each with a proof:

- **The IdP's identity does not change under a connection that has links.** `/sso/update-provider` answers `CONFLICT`
  when the issuer changes, or for OIDC a stored endpoint, the discovery URL or the client id (`index.mjs:1948–1955`),
  or for SAML the audience, the IdP's effective entity id and sign-on services, the SP entity ID, the first name ID
  format, the SP's POST assertion consumer URLs and whether assertions must be signed (`:1994–2012`), while an
  `account` row of that provider id exists (`:2376–2427`). The comparison reads the stored configuration, so it
  covers only what is stored. A configuration stored without its endpoints is completed at sign-in from discovery
  (`:750–753`, `:3832`), and discovery checks the issuer string, not that the endpoints are the same (`:638–646`).
  Our endpoints therefore store a complete, validated OIDC configuration whenever a connection is created, changed
  or enabled: the authorization, token and JWKS endpoints, and the discovery URL and the user-info endpoint where
  the IdP publishes them. Discovery may complete a registration, and what it found is what gets stored
  (`:3381–3393`, `:3417–3427`); nothing is discovered at sign-in while links stand. An IdP that moves its endpoints
  is an update, which answers `CONFLICT` under links. Moving a connection that has links to another IdP is therefore
  a deletion and a new registration: no link is carried over.
- **A connection does not change its organization or its provider id.** An update's own fields are the issuer, the
  domain and the protocol configurations. Its request is that base schema extended by `providerId`, which selects
  the row, and by whatever schema extensions are configured (`:1940–1945`, `:2362–2364`, `:2375`).
  `organizationId` is a built-in field that no extension may collide with (`:4466–4498`). Our update endpoint keeps
  both rules by its own validation, and a refused reassignment leaves the row and its links as they were. A
  connection without links may change the identity fields of the protocol it has: that is a valid edit, because
  there is nothing to carry over. Another IdP, another protocol or another organization is a deletion and a new
  registration, and the new row belongs to whoever registers it: an update neither adds a protocol configuration
  the connection did not have (`:2283–2292`) nor moves a row to another organization.
- **A SAML signing certificate may rotate under the same links, and only as an authorized update.** It changes who
  may sign for the connection, so it is not evidence that the IdP's identities are unchanged. The plugin takes the
  certificates from the stored configuration only (`:1263–1267`, `:1896`), compares the effective signing set apart
  from the identity fields (`:2007–2014`), and hands a change of it to `guardProviderMutation` as an authentication
  boundary change, after its own validation, instead of refusing it (`:2396–2399`, `:2415–2418`). The linked-account
  conflict looks at the identity fields only, so the plugin does not decide who may reassign that authority. The
  design does: a rotation keeps its links only as an update through our endpoint by someone who can
  manage the connection, with step-up and the confirm gesture, and who is an active owner of that organization
  or holds `auth:org:manage` on the instance. This extra requirement also applies to disabling OIDC PKCE under
  links (`409 owner_required` before confirmation and checked again under lock). Order and repeated certificates
  do not change the signing set. Update, challenge, verification and deletion check the same row and organization
  under lock (`409 sso_provider_changed` if replaced). By someone without that authority, through the stock route (which is refused), or together with a
  change of identity fields under links, it is not an update of this connection at all: that is a deletion and a
  new registration. The rule rests on one assumption, which is what a connection means: an IdP still trusted, at the
  approved endpoints and with the approved keys, does not give a subject to another person. Granting
  `sso:connection:manage` to a role grants that trust for the role's own connections, so who gets it stays the
  owner's decision 2.
- **Every link is written under the connection's lock, in one database transaction.** The SAML and OIDC callbacks
  write their link and the session in a transaction that first updates the connection row, by row id and provider
  id, to lock it, reads it again and answers `CONFLICT` when it is gone or its authentication configuration differs
  from the one the sign-in started with (`lockSSOProviderForAccountLink`, `index.mjs:2091–2105`; called at
  `:3002–3008` and `:3973–3979`). The account policy (`resolveUser`) is applied after that recheck, in the same
  transaction (`:3009–3021`). The signed-in link flow of section 3 is our own code and sits outside that fence. An
  address and session check alone lets a link land after its connection was deleted and registered again, or after
  an identity change that saw no links. That flow, and any implicit or JIT path added later, takes the same lock,
  makes the same comparison against the connection the link was prepared for, and applies the policy there, in the
  transaction that writes the `account` row and the session.
  Our endpoints and that flow run on one physical transaction, as `server/signin-lock.ts:45–85` builds one: one
  connection, with an adapter whose `transaction` runs inside it, so the library's own writes join
  (`@better-auth/core` `context/transaction.mjs:74`). One lock order serves every writer that holds both rows:
  `acl_revision`, then the connection row. No writer chooses that order. Section 2 puts the connection table under
  the statement-level trigger that `acl_app` carries
  ([server/engine-store.ts:234–238](../../server/engine-store.ts#L234-L238)), and `noov_invalidation_lock` takes
  `acl_revision` first ([server/engine-store.ts:91–92](../../server/engine-store.ts#L91-L92)), so the first
  statement that writes the table takes `acl_revision` before any row of it is locked. The callbacks' lock is such a
  statement, an update by row id and provider id (`lockSSOProviderRow`, `index.mjs:2036–2049`); they read the row
  again and call `resolveUser` after it. That update sets one column to the value it already holds (`:2044–2048`) and
  adds no other: no layer on its path does (`@better-auth/core` `db/adapter/factory.mjs:116`,
  `@better-auth/kysely-adapter` `index.mjs:645–651`). It is a lock, but both audit triggers would take it for a
  write. The one that records changes does not compare the row with itself, and skips session keepalives only
  ([server/engine-store.ts:93–112](../../server/engine-store.ts#L93-L112)). The one that records actors inserts a row
  for every row written, and refuses an unattributed write to a `privileged` table
  ([server/acl.ts:198–205](../../server/acl.ts#L198-L205)); a sign-in callback is unattributed until it has a session
  ([server/main.ts:346](../../server/main.ts#L346), [server/db.ts:66–68](../../server/db.ts#L66-L68)). So each of the
  two learns one guard, for the connection table only: an update that leaves the row exactly as it was is a lock. It
  writes no change row and no audit row, and it is not refused. An update that changes a column of a connection is
  attributed and recorded as before. The engine's `transaction` helper takes
  `acl_revision` first ([server/engine.ts:88–92](../../server/engine.ts#L88-L92)), the order a sign-in takes, and so
  does every account, passkey and authenticator write, through the trigger on its own table
  ([server/engine-store.ts:213–215](../../server/engine-store.ts#L213-L215)). Our endpoints and the signed-in link
  flow take the connection row only by a statement that writes it, never by a `SELECT … FOR UPDATE` sent before one:
  with the row in hand such a writer would wait for `acl_revision` while a sign-in holds `acl_revision` and waits
  for the row. They still build their own transaction, as `server/signin-lock.ts:45–85` builds one, because the
  engine helper hands its callback a SQL reader only, and the lock, the library's writes and the audit row have to
  share one connection.
  That the library's `runWithTransaction` is a database transaction is a property of the adapter, not of the call:
  the adapter factory's default is none (`@better-auth/core` `db/adapter/factory.mjs:18`, `:425–430`), and the plugin
  asserts the adapter has one only where the resolver or the guard is configured (`index.mjs:1598–1604`, `:2080–2090`).
  On this repository's configuration it has one: `server/auth.ts` passes a connection pool as the database
  ([auth.ts:215](../../server/auth.ts#L215)), and the adapter then wraps each transaction in a real one
  (`@better-auth/kysely-adapter` `index.mjs:76–79`, `:771–779`). The rollback proof below is what shows it holds at
  run time.
- **Deleting a connection deletes its links first, in the same transaction** (`index.mjs:2465–2493`): lock the row,
  run the guard, delete the `account` rows of that provider id, delete the row. Our endpoint does the same inside
  the transaction above, and its audit row lists the links that transaction actually deleted, read from the delete
  itself; a count taken before the lock is not evidence of what was removed. Three things a deletion does not do.
  It touches no `session` row, so a session created through a link stays valid until it expires
  (`link-account.mjs:373`; a session is read by its token, `db/internal-adapter.mjs:416–427`), and it revokes
  nothing an application holds: the rule governs new sign-ins only. It deletes no user. And it is no exception to
  the owner invariant: its account writes pass the deferred trigger
  ([server/engine-store.ts:192–193](../../server/engine-store.ts#L192-L193)), which counts a passkey, or a password
  with a verified authenticator, as a usable owner and never an SSO link
  ([:135–147](../../server/engine-store.ts#L135-L147)), so the deletion commits only when it holds. The
  confirmation says that the links stop working for new sign-ins, and does not say that anyone is signed out;
  revoking sessions is not part of this design.
- **A provider id can be registered again, and then it has to be a new connection.** Registration refuses an id that
  exists in `ssoProvider` and looks nowhere else (`index.mjs:3364–3373`). A deletion leaves no links only because
  every writer kept the lock rule above; one stale or legacy `account` row under a registered-again id would sign
  its old owner in. Our create endpoint refuses a provider id that has any `account` row. It also keeps the ids of
  every other sign-in path out of reach: the built-in account providers and every configured provider, the staff
  IdP included, whether or not it is enabled at the moment, as the stock reserved list does (`:3354–3363`). The new
  connection is a new row that starts unverified (`:3469–3476`), with a fresh domain challenge for its own domain
  and no allowance carried over. A pending domain proof is kept by provider id (`:2518–2520`), a request for one
  hands back the pending challenge while it has not expired (`:2536–2547`), and a deletion removes neither. So our
  endpoints bind a proof to the row it was issued for and to that row's domain, and a proof issued to a deleted
  connection verifies nothing. No link and no domain authority is inherited; a link made afterwards follows
  section 3.
- **A deletion can leave an account with no way to sign in.** The repository refuses a self-service removal that
  would do that: `keepSignIn` guards an account's own passkey deletion and `/unlink-account`, and refuses the
  removal of its password sign-in ([server/signin-lock.ts:29–40](../../server/signin-lock.ts#L29-L40)). That rule
  will have to count a link to a standing connection as a way in; today it knows the env-configured providers only
  ([:35–39](../../server/signin-lock.ts#L35-L39)). A connection's deletion is not that path, and counts nobody's
  other ways. With a mail sender configured the email sign-in remains, by link or by code
  ([server/auth.ts:148–160](../../server/auth.ts#L148-L160)): it goes to the account's own address, for an account
  that email sign-in still accepts, never to an address at the connection's domain, and whether a mail arrives is
  not promised. Without a sender, an account whose only way was a link to that connection cannot sign in again.
  Whether that is allowed is the owner's decision 6 under *Decisions for the owner*, and until the owner answers, a
  deletion that would leave an account with no way to sign in is refused. Both answers change the deletion, and both
  have a proof below. To refuse it, the deletion stops with the names of those accounts. Its final check reads the
  accounts linked to the connection and what each would keep, under the connection's lock, which is `acl_revision`:
  while it holds that, no link can be written and no connection row can change. A removal of an account's own way
  has to be serialized against it by the same lock, and today it is not: the removal checks what would remain and
  takes the fence only at its first write ([server/signin-lock.ts:98–101](../../server/signin-lock.ts#L98-L101),
  then the trigger on that write, [server/engine-store.ts:213–215](../../server/engine-store.ts#L213-L215)). So
  the removal path takes `acl_revision` right after the account's sign-in lock and before its check. That is the
  second change this design asks of that file, after counting a link as a way in. The deletion itself takes no lock
  of any account's, however many are linked, and a removal and the deletion started together end one after the
  other, each check seeing what the other committed. To permit it, the confirmation names those accounts before the
  organization name is typed, and each one is notified at its own address before the deletion where a sender is
  configured; without a sender nothing is sent, and the operator is told to reach those accounts another way.

### 6. Delivery

1. **Now (this PR).** Account security links and unlinks the staff IdP; the refused sign-in names the next step; a
   link verifies the account's own address on the IdP's assertion, and a linked sign-in leaves its name and address its own.
2. **OIDC connections.** Dependency, row and migration, the five `/v1` endpoints, the organization SSO page, domain
   verification, sign-in by domain. SAML routes stay disabled.
3. **SAML connections.** IdP metadata or manual configuration with signed assertions, SP metadata download, the ACS
   route and its origin rules.
4. **Optional allowances.** JIT and implicit link per connection, then the application-started continuation.

## Proofs

Each phase lands with a failing baseline on the previous revision:

- An unknown domain, a disabled connection and an unverified domain each sign nobody in and write nothing.
- A connection for `example.com` does or does not answer for `sub.example.com` exactly as decided under *Decisions for the owner*.
- An unlinked account is refused with `account_not_linked` while implicit link is off; with it on, an address the IdP
  does not verify, or a domain other than the verified one, is still refused.
- The staff IdP's domain cannot be claimed, and its provider id is refused as a connection id.
- Without either management grant, every connection write returns 403, including after a role is removed.
- Each native management route is 404 by direct call, including a populated `/sso/saml2/logout/<id>`.
- SAML: an unsigned response with an unsigned assertion, a wrong audience, a replayed response and a response without
  `InResponseTo` are each refused; the ID token for OIDC is verified against the discovery JWKS.
- A connection sign-in is non-local: it does not satisfy `noov_local`.
- The runtime role cannot change a `ssoProvider` row outside the attributed path; the audit row of an attributed
  change carries actor and operation.
- These proofs run against the actual endpoints, with a member who holds `sso:connection:manage` and a satisfied
  step-up, so that a refusal is the rule's and not a missing permission or a malformed body. Each one compares the
  whole connection row and its links before and after, and reads the audit row.
- The identity of a connection that has links does not change. Each boundary field is changed on its own (the
  issuer, each stored OIDC endpoint, the discovery URL, the client id, and each effective SAML field) and refused
  with `CONFLICT`, with the row and its links as they were. A connection without links may change the identity fields
  of the protocol it has. `organizationId` and `providerId` in an update body are refused and change nothing, and so
  is a protocol the connection did not have.
- Nothing is discovered at sign-in: a connection whose discovery document now returns other endpoints than the stored
  ones is refused as an update while it has links, and its sign-in uses the stored endpoints.
- A signing certificate rotates through the authorized update and keeps the links. The proof reads the certificate
  set the verifier uses after the rotation and finds exactly the approved one; once the old key is taken out, an
  assertion signed with it is refused; and a linked account signs in afterwards. The same change by a member without
  the capability, or together with a change of identity fields under links, is refused and changes nothing.
- Every link is written under the connection's lock. A callback and a signed-in link are each refused after their
  connection was deleted and registered again, and after an identity change on a connection that had no links;
  neither writes an `account` row or a session.
- The connection table carries the statement-level ACL lock. While another transaction holds `acl_revision`, a
  statement that writes the table waits; once it is free, the statement holds `acl_revision` before it holds a row
  of the table. No writer of a link is ever seen holding the connection row without it.
- A sign-in through a connection writes no `acl_change` row of kind `ssoProvider` and no `audit_event` row for
  `ssoProvider`; the session and link rows it creates are audited as before. The proof runs where an application has
  a client, since `acl_change` takes a row only for those
  ([server/engine-store.ts:106–107](../../server/engine-store.ts#L106-L107)). An unattributed update that changes a
  column of a connection is refused as `unattributed write to ssoProvider`
  ([server/acl.ts:201](../../server/acl.ts#L201)), and an attributed one is recorded with its actor and operation
  (`:202–203`).
- An identity-changing update, a deletion and a link write are raced in pairs, each pair started together in both
  orders, and every order ends without a deadlock and with exactly one outcome here. Update and link write: with the
  link first the update is refused (`index.mjs:2376–2427`) and the row and the link are as they were; with the update
  first the link write is refused (`:2091–2105`) and writes nothing. Deletion and link write: with the link first it
  is deleted with its connection; with the deletion first the link write is refused and writes nothing. Update and
  deletion: with the update first its change goes with the row, and with the deletion first the update is refused as
  not found (`:2374`). All three at once end in one of those outcomes. An update that links allow, such as a
  rotation or a change of domain, is not refused when it comes second. A sign-in that was open across it is refused
  with `sso_provider_changed_during_authentication` and has to be started again (`:2916–2920`, `:3827`); after a
  change of domain it fails until the new domain is proved (`:2379–2382`, `:2834`, `:3828`).
- A deletion is one transaction: with a failure injected after the links are deleted, the connection and its links
  both remain. A successful one writes an audit row that names exactly the links it deleted.
- Deleting a connection removes exactly its links, and no user; links of an unrelated provider stay. Separately from
  that scope, the rule governs new sign-ins only: a session created through a removed link stays valid until it
  expires.
- An account whose only way in is a link to the connection: without a mail sender the deletion is refused, and it
  names the account. With a sender it proceeds, and the account then signs in by email, at its own address, in a
  clean browser session, as an ordinary affected user. If the owner permits lockout, the refusal becomes a
  confirmation that names the account, and nothing is sent, with no sender there. An account that keeps another way
  is the control.
- The lockout refusal is serialized against removals. The deletion and a removal of the account's last other way,
  a passkey, started together in both orders, end one after the other: with the removal first the deletion is
  refused and names the account; with the deletion first the removal is refused as the last method and the passkey
  stays. With the fence held by another transaction, the removal waits for it before it has read what would remain.
- A provider id is registered again only with no `account` row under it, even where no connection row is, and never
  with the id of a configured provider that is disabled at the time. A proof pending for the deleted connection is
  not accepted, and the same subject at the new connection does not sign in as the old owner. The new connection
  starts unverified, with no links and no allowance.
- Browser: the organization SSO page in both themes at desktop and phone width, each refusal shown in plain words.

## Decisions for the owner

1. **Dependency.** Add `@better-auth/sso` 1.7.29, which brings `samlify`, `fast-xml-parser`, `@xmldom/xmldom` and `tldts`.
2. **Who self-serves.** An organization role with the new capability (this design), or platform operators only for the
   first phase.
3. **Allowances.** Whether JIT and implicit link may ever be turned on per connection, or stay off for everyone.
4. **Domains.** One exact domain per connection, or subdomains included.
5. **Staff IdP.** Keep it env-configured, or move it onto a connection later.
6. **Lockout on deletion.** Deleting a connection can leave an account with no way to sign in when no mail sender is
   configured, and without a sender no message can reach it either. Permit it, with those accounts named in the
   confirmation and the operator told to reach them another way, or keep refusing the deletion until each of them
   has another way? Until you answer, it is refused.
