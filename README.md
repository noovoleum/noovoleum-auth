# noovoleum-auth

External identity provider for partner orgs (Agrinas, Bangchak, …). Better Auth + OAuth 2.1/OIDC provider plugin.
Staff can also sign in via the "Noovoleum staff (SSO)" button, federated from Zitadel or Authentik (whichever is configured by env; Zitadel wins if both).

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
| `ZITADEL_ISSUER`, `ZITADEL_CLIENT_ID`, `ZITADEL_CLIENT_SECRET` or `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` | optional staff SSO (Zitadel takes precedence; issuer without id/secret fails boot) |

## Admin
No self sign-up. Passwords go via env, never argv.
```sh
PASSWORD=… node dist/server/server/cli.js user ops@partner.com "Partner Ops" [admin]
node dist/server/server/cli.js org agrinas Agrinas ops@partner.com
ADMIN_EMAIL=… PASSWORD=… RESOURCE=https://nexus-api… node dist/server/server/cli.js client nexus https://nexus…/callback   # prints {"client_id","client_secret"}
```
Org members/invites/roles afterwards: Better Auth organization + admin APIs.

## Access control (database-backed, spike)
Effective permissions in a token = member's roles ∩ registered catalog ∩ org ceiling. No redeploy for any of it.
- **Apps register** their permission list (desired state, replaces previous): `PUT /v1/apps/{app}` with a machine token (`client_credentials`, scope `apps:register`, resource `{origin}/v1/apps`) from the client `cli app create` issued,
  body `{"manifest_version":1,"display_name":"Nexus","permissions":{"box":{"actions":["read","command"]}}}` with `If-None-Match: *` for the initial manifest. Read `GET /v1/apps/nexus` for its ETag; updates use `If-Match` plus an advancing numeric version. The audience is fixed by app onboarding, never accepted in PUT. Removal/restoration requires explicit confirmation when applicable.
- **Org ceiling** (platform admin only): what an org may ever grant. `PUT /v1/orgs/<id>/ceiling` (`{"permissions":{…}}`) or `node dist/server/server/cli.js ceiling <slug> '<json>'`; `{"*":["*"]}` for the Noovoleum org.
- **Roles** are per-org data (Better Auth dynamic access control): `/api/auth/organization/{create,update,delete,list}-role`. Writes outside the catalog → 400, outside the ceiling → 403, above the editor's own permissions → 403 (Better Auth).
- **Tokens**: `orgs: [{id, slug, name, kind, parent_id, path, scope, roles, permissions}]`; `permissions` only for the app whose audience the token is for. Edits apply at next refresh.
- **Console** at `/` (org overview, members, roles, ceiling, registered apps, audit). Audit: `GET /v1/audit` (platform admin).
- `sh acl-smoke.sh` runs a fresh Postgres + server + 13 checks (`KEEP=1` leaves it up).

## Stack and layout
Effect 4 `HttpApi` server on Node (bundled by bun), Better Auth mounted at `/api/auth/*`, React 19 + TanStack Router + shadcn/Tailwind v4 console, Scalar API docs.
- `shared/api.ts`: the `/v1` contract. Server handlers, the console's typed client (AtomHttpApi) and `/v1/openapi.json` all come from it.
- `shared/guide.ts`: the integration guide shown at the top of `/docs` (login, session renewal, logout, which flow to use).
- `server/`: `main.ts` (HTTP), `auth.ts` (Better Auth config), `acl.ts` (catalog, ceiling, role guard, token claims), `cli.ts`.
- `demo/bff.ts`: the reference backend-for-frontend every real app should copy (confidential client, PKCE, server-side tokens, single-flight refresh with rotation, revoke + end-session on logout).
- `web/`: two SPAs, the console (`index.html`) and the demo services (`apps.html`).

## Package versions and publishing

Contract tags (`contract-vX.Y.Z`) describe wire compatibility and never publish SDKs. TS packages use `clients/ts/vX.Y.Z`, with a version-match guard and full verification before publication; Go module releases use `clients/go/vX.Y.Z`. Do not tag or publish until the conformance release gates and user approval are complete.

## Build and run
`bun install && bun run build`, then `node dist/server/server/main.js` (or the Dockerfile). Docs at `/docs`.

## Company nonprod foundation (not live)
`https://auth.noovoleum.dev` is the planned company target, not a deployed endpoint.
See [foundation and release holds](contract/NONPROD-FOUNDATION.md). Bun 1.4.4 builds
standalone Node 24 server/CLI and web assets. The container runs as `node`.
`DB_POOL_MAX` defaults to 10 and accepts integers 1–100; the planned nonprod runtime
uses 2 plus one dedicated LISTEN connection. Owner migrations use pool 1 while runtime is quiesced.

The old demo scripts and `deploy/fxcluster` are historical, operator-only material,
not the company deployment path. No development runtime is permitted on Terminus;
fxbuilder/fxcompute remain suspended. Existing private runtime configuration must
not be overwritten with examples or the planned company issuer. UI mockups remain
unapproved concepts; dev API/design-board delivery is separate scope.
