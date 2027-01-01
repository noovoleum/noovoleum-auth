# noovoleum-auth

External identity provider for partner organizations. Better Auth + OAuth 2.1/OIDC provider plugin.
Staff can also sign in with **Continue with SSO**, federated from Zitadel or Authentik (whichever is configured by env; Zitadel wins if both).

Services (Nexus, Warden, ucoapp admin, …) are plain OIDC clients:
- discovery: `$BETTER_AUTH_URL/api/auth/.well-known/openid-configuration` (also served at `/.well-known/openid-configuration`)
- access tokens are ES256 JWTs (`typ: at+jwt`, `nv: "1"`), verified against `/api/auth/jwks`; `aud` names one application resource (plus optional canonical OIDC userinfo)
- user claims include `sub`, `azp`, `client_id` and `orgs: [{id, slug, name, kind, parent_id, path, scope, roles, permissions}]`; authorize on permissions and immutable org ids, never role names

## Env
| var | |
|---|---|
| `DATABASE_URL` | Postgres; tables are auto-migrated on start |
| `BETTER_AUTH_URL` | public origin, e.g. `https://auth.noovoleum.com` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `RESOURCES` | comma list of API audiences, e.g. `https://nexus-api.noovoleum.com` |
| `TRUSTED_ORIGINS` | comma list of browser origins allowed to call the auth API |
| `APP_DB_ROLE` / `RUN_MIGRATIONS` | runtime DB role granted DML only; `RUN_MIGRATIONS=0` when the server runs as it (`cli migrate` runs as the owner role) |
| `INSTANCE_ADMIN_DOMAINS` | **required.** Comma list of mail domains, lower case (e.g. `noovoleum.com`). Only an account with a verified address on one of them can be given or use an instance role; the match is exact, without subdomains. `cli migrate` stores the list and the server refuses to start if its own value differs, so give both the same one. Change it by deploying: a migration that would leave no usable owner is refused and rolled back, and its message says what that owner does first on the running version. `cli member` migrates too, so in that state run it with `RUN_MIGRATIONS=0`. An address is verified by linking staff SSO or by signing in with an email code, so an installation with neither can have its first owner but no second, and needs one of them configured before it can upgrade with an owner who is not verified |
| `ZITADEL_ISSUER`, `ZITADEL_CLIENT_ID`, `ZITADEL_CLIENT_SECRET` or `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` | optional staff SSO (Zitadel takes precedence; issuer without id/secret fails boot). A first login creates the account when none exists, with the IdP's name and address, and only for an address the IdP asserts as verified; another is refused and creates nothing. An account that already exists, for example one created by invite, is **not** merged by email match: sign in with any method the account already has (email code, password, passkey or a linked provider) and link SSO under Account settings, where it can be unlinked again like any other provider. The IdP must assert a verified address (`email_verified`). A link verifies an address that is not verified here yet: a rule in the database does it in the same commit as the link row, for the staff IdP only. A linked sign-in never rewrites the account's name or address. One case is refused once: a staff link that predates that rule, on an account whose address is not verified here, is refused on the first sign-in at which the IdP asserts the account's own address as verified, and signs in on the next; while the IdP asserts another address, each attempt is refused. Callback: `$BETTER_AUTH_URL/api/auth/callback/<provider>` |
| `SSO_EMAIL_DOMAINS` | comma list of email domains that see **Continue with SSO** on sign-in and are offered the SSO row in Account settings, under Security; a link that already exists stays listed there, so it can be unlinked (e.g. `noovoleum.com`); unset = shown for every address |
| `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`/`MICROSOFT_TENANT_ID` | optional Google / Microsoft sign-in. Microsoft requires all three values and a single work or school Entra tenant GUID; shared and personal tenants are not supported. Each button appears only when configured. They never create an account. On first sign-in, they link to an existing account only when both sides verify the same email; Google must be authoritative for that address (Gmail or matching Workspace domain). Manual linking in Account settings remains available. Callbacks: `$BETTER_AUTH_URL/api/auth/callback/google`, `/callback/microsoft` |
| `AUTH_EMAIL_FROM` | verified SES sender (e.g. `noreply@auth.noovoleum.dev`) for sign-in codes, optional sign-in links, and email security confirmation. Needs `AWS_REGION` and a runtime role allowed `ses:SendEmail` from it. Unset disables email sign-in without falling back to a password. Keep SES click tracking off for sign-in links. |
| `CLIENT_IP_HEADER` | client IP header for Better Auth rate limits and the stored session address. Behind Cloudflare Tunnel, set `cf-connecting-ip` only if the tunnel is the sole ingress and overwrites that header. Otherwise configure the trusted edge's header; unset uses Better Auth's default. Verify that clients get distinct rate-limit buckets before enabling traffic. |
| `SCRIPT_RUNNER_URL`, `SCRIPT_RUNNER_KEY` | Auth only, both or neither. Internal HTTP origin of the isolated runner and a dedicated Ed25519 private key (PKCS#8 PEM). Unset disables `execute`. The stream carries app data in cleartext: leave off until network isolation is verified. |
| `SCRIPT_RUNNER_PUBLIC_KEY` | Runner only: matching Ed25519 public key (SPKI PEM). Run `node dist/server/server/runner.js` separately, without Auth settings or secrets. `PORT` defaults to 3998. |
| `GEOIP_DB` | optional path to the DB-IP City Lite mmdb (default `/app/geoip/dbip-city-lite.mmdb`, carried by the image); a missing file logs one line and leaves session city, region and country null |

With an https issuer, a request that Cloudflare marks as plain http (`CF-Visitor`) is redirected to the same path on the issuer or MCP host (`GET` and `HEAD`) or refused with `403 https_required` (every other method). On those two hosts, pages and API answers to https visitors carry `Strict-Transport-Security` for one day, without subdomains; a service alias gets none. A request without the header, such as a health check or a call inside the cluster, is served as before; behind another edge, redirect http there.

Sign-in links expire in five minutes and must be confirmed on the same Auth origin and in the same browser profile that requested them. The same email also carries a one-time sign-in code, so another device or browser can finish with the code; whichever is used first, the other still works once until it expires. Serve `/sign-in` and `/api/auth` on each supported HTTPS origin; an alias must be configured in `ALLOWED_HOSTS` and mint its own links. Link requests return the same public status and body for known and unknown accounts; response timings can differ. Like a sign-in code, a link does not require an additional TOTP at sign-in. Critical approvals still require an email code or TOTP.

## First installation

1. Run `cli migrate` as the schema owner (or use development auto-migration). On a fresh database it pins the `noovoleum` platform and seeds its system owner permissions. It does not create an account. Start the restricted runtime with `RUN_MIGRATIONS=0`.
2. For email setup, set `BOOTSTRAP_EMAIL` to the first owner's unused email address, on one of the `INSTANCE_ADMIN_DOMAINS`, in both the Auth runtime and operator CLI environment. Run `RUN_MIGRATIONS=0 node dist/server/server/cli.js setup-email` with the runtime DB role, `AWS_REGION` set to the verified SES identity's region, and an AWS role allowed to `ses:SendEmail` from `noreply@auth.noovoleum.dev`. Only the CLI needs AWS credentials. In the SES sandbox the recipient must also be verified. Use no click tracking on the sender. The CLI sends only while the installation is eligible (no platform owner, no completion receipt, full owner permissions); rerunning it replaces the link with a fresh 30-minute invite. The link opens the form on the normal Auth URL and binds the owner account to the configured mailbox. Opening the link doesn't consume it. Signed-out visitors without a link see instructions and can still choose **Go to sign in**.
3. Sign in on the public Auth origin. The new account is the `platform_owner` (superadmin) of the default Noovoleum organization and can create additional organizations through `POST /api/auth/organization/create`. Verify `/v1/me` reports `platformAdmin: true`. Setup closes as soon as the account and its audit receipt commit; deleting the owner does not reopen it.

Without `BOOTSTRAP_EMAIL`, the existing loopback installer is retained at `http://127.0.0.1:3997/` on the Auth host (set `SETUP_PORT=0` to disable it). Its form marks the address as verified, because whoever reaches that listener operates the host. Email setup disables that listener.

An existing pinned deployment with no owner or bootstrap receipt needs no database reset. Setup preserves its platform and permission ceiling and refuses to grant the role if any owner capability is missing. A missing pin on a populated database requires restoring the original configuration.

## Admin
No self sign-up. Passwords go via env, never argv.
```sh
PASSWORD=… node dist/server/server/cli.js user ops@partner.com "Partner Ops" [admin]
node dist/server/server/cli.js org cendana Cendana ops@partner.com
ADMIN_EMAIL=… PASSWORD=… RESOURCE=https://nexus-api… node dist/server/server/cli.js client nexus https://nexus…/callback   # prints {"client_id","client_secret"}
```
Org members/invites/roles afterwards: Better Auth organization + admin APIs.

## Access control (database-backed, spike)
Effective permissions in a token = member's roles ∩ registered catalog ∩ org ceiling. No redeploy for any of it.
- **Apps register** their permission list (desired state, replaces previous): `PUT /v1/apps/{app}` with a machine token (`client_credentials`, scope `apps:register`, resource `{origin}/v1/apps`) from the client `cli app create` issued,
  body `{"manifest_version":1,"display_name":"Nexus","permissions":{"box":{"actions":["read","command"]}}}` with `If-None-Match: *` for the initial manifest. Read `GET /v1/apps/nexus` for its ETag; updates use `If-Match` plus an advancing numeric version. The audience is fixed by app onboarding, never accepted in PUT. Removal/restoration requires explicit confirmation when applicable.
- **Org ceiling** ("Apps and features" in Instance settings): what an org may ever grant. `PUT /v1/orgs/<id>/ceiling` (`{"permissions":{…}}`) or `node dist/server/server/cli.js ceiling <slug> '<json>'`; `{"*":["*"]}` for the Noovoleum org.
- **Roles** are per-org data (Better Auth dynamic access control): `/api/auth/organization/{create,update,delete,list}-role`. Writes outside the catalog → 400, outside the ceiling → 403, above the editor's own permissions → 403 (Better Auth).
- **Tokens**: `orgs: [{id, slug, name, kind, parent_id, path, scope, roles, permissions}]`; `permissions` only for the app whose audience the token is for. Edits apply at next refresh.
- **Console** at `/` (org overview, members, roles, apps and features, registered apps, audit). Audit: `GET /v1/audit` (instance admin) returns a keyset page `{items,next}` rather than a bare array; use `next` as the opaque `before` cursor for following pages.
- `sh acl-smoke.sh` runs a fresh Postgres + server + 13 checks (`KEEP=1` leaves it up).

## Stack and layout
Effect 4 `HttpApi` server on Node (bundled by bun), Better Auth mounted at `/api/auth/*`, React 19 + TanStack Router + shadcn/Tailwind v4 console, Scalar API docs.
- `shared/api.ts`: the `/v1` contract. Server handlers, the console's typed client (AtomHttpApi) and `/v1/openapi.json` all come from it.
- `shared/guide.ts`: the integration guide shown at the top of `/docs` (login, session renewal, logout, which flow to use).
- `server/`: `main.ts` (HTTP), `auth.ts` (Better Auth config), `acl.ts` (catalog, ceiling, role guard, token claims), `cli.ts`.
- `web/`: the Auth console (`index.html`). OAuth integration fixtures run in tests; the image does not ship a demo service.
- `e2e/`: owner journeys in a real browser against a seeded server, separate from the per-page fixture suites in `test/*.browser.py`. `bun run build && bun run e2e` (needs Docker, and `bunx playwright install chromium` once); `bun e2e/stack.ts` alone gives a local server to click through.
- `test/*.browser.py`: one page or flow each, in a real browser against the built bundle and made-up HTTP answers. CI runs every suite as its own `browser (<suite>)` job and keeps the pictures for 3 days: `gh run download <run id> -p 'screenshots-*'`. They are public, so use invented people only.

## Package versions and publishing

Contract tags (`contract-vX.Y.Z`) describe wire compatibility and never publish SDKs. TS packages use `clients/ts/vX.Y.Z`, with a version-match guard and full verification before publication; Go module releases use `clients/go/vX.Y.Z`. Do not tag or publish until the conformance release gates and user approval are complete.

## CI and deployment

`CI` (`.github/workflows/ci.yml`) runs on pull requests and as a reusable gate. `Deploy dev` runs on pushes to `main` and can be manually dispatched from `main` to redeploy it: CI → publish the arm64 ECR image tagged with the commit SHA → update the nonprod GitOps values. `Deploy prod` is a manual, production-disabled placeholder until a production target exists. SDK and UI publish workflows reuse `CI`.

## Build and run
`bun install && bun run build`, then `node dist/server/server/main.js` (or the Dockerfile). Docs at `/docs`.

## Company nonprod foundation (not live)
`https://auth.noovoleum.dev` is the planned company target, not a deployed endpoint.
See [foundation and release holds](contract/NONPROD-FOUNDATION.md). Bun 1.4.5 builds
standalone Node 24 server/CLI and web assets. The container runs as `node`.
`DB_POOL_MAX` defaults to 10 and accepts integers 1–100; the planned nonprod runtime
uses 2 plus one dedicated LISTEN connection plus up to 2 discovery connections (`/v1/meta`), so 5 per replica. Owner migrations use pool 1 while runtime is quiesced.

No development runtime is permitted on Terminus;
fxbuilder/fxcompute remain suspended. Existing private runtime configuration must
not be overwritten with examples or the planned company issuer. UI mockups remain
unapproved concepts; dev API/design-board delivery is separate scope.

## License

Copyright (C) 2026 Noovoleum. Licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`),
except the client SDKs in `clients/` ([Apache-2.0](clients/go/LICENSE)) and `packages/ui` (`@noovoleum/ui`, [MIT](packages/ui/LICENSE)).
Third-party notices, including the DB-IP City Lite database credit, are in [NOTICE](NOTICE).
