# noovoleum-auth

External identity provider for partner orgs (Agrinas, Bangchak, …). Better Auth + OAuth 2.1/OIDC provider plugin.
Authentik stays the internal SSO; staff can still sign in here via the "Noovoleum staff (SSO)" button (Authentik federated in).

Services (Nexus, Warden, ucoapp admin, …) are plain OIDC clients:
- discovery: `$BETTER_AUTH_URL/api/auth/.well-known/openid-configuration` (also served at `/.well-known/openid-configuration`)
- access tokens are EdDSA JWTs, verify against `/api/auth/jwks`, `aud` = the service's resource URL
- claims: `sub`, `email`, `role` (global), `orgs: [{id, slug, role, permissions}]` → services check `permissions` and filter data by org id

## Env
| var | |
|---|---|
| `DATABASE_URL` | Postgres; tables are auto-migrated on start |
| `BETTER_AUTH_URL` | public origin, e.g. `https://auth.noovoleum.com` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `RESOURCES` | comma list of API audiences, e.g. `https://nexus-api.noovoleum.com` |
| `TRUSTED_ORIGINS` | comma list of browser origins allowed to call the auth API |
| `APP_DB_ROLE` / `RUN_MIGRATIONS` | runtime DB role granted DML only; `RUN_MIGRATIONS=0` when the server runs as it (`cli migrate` runs as the owner role) |
| `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` | optional staff SSO |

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
  body `{"audience":"https://nexus-api…","permissions":{"box":["read","command"]}}` → stored as `nexus:box:read`, `nexus:box:command`.
- **Org ceiling** (platform admin only): what an org may ever grant. `PUT /v1/orgs/<id>/ceiling` (`{"permissions":{…}}`) or `node dist/server/server/cli.js ceiling <slug> '<json>'`; `{"*":["*"]}` for the Noovoleum org.
- **Roles** are per-org data (Better Auth dynamic access control): `/api/auth/organization/{create,update,delete,list}-role`. Writes outside the catalog → 400, outside the ceiling → 403, above the editor's own permissions → 403 (Better Auth).
- **Tokens**: `orgs: [{id, slug, role, permissions}]`; `permissions` only for the app whose audience the token is for. Edits apply at next refresh.
- **Console** at `/` (org overview, members, roles, ceiling, registered apps, audit). Audit: `GET /v1/audit` (platform admin).
- `sh acl-smoke.sh` runs a fresh Postgres + server + 13 checks (`KEEP=1` leaves it up).

## Stack and layout
Effect 4 `HttpApi` server on Node (bundled by bun), Better Auth mounted at `/api/auth/*`, React 19 + TanStack Router + shadcn/Tailwind v4 console, Scalar API docs.
- `shared/api.ts`: the `/v1` contract. Server handlers, the console's typed client (AtomHttpApi) and `/v1/openapi.json` all come from it.
- `shared/guide.ts`: the integration guide shown at the top of `/docs` (login, session renewal, logout, which flow to use).
- `server/`: `main.ts` (HTTP), `auth.ts` (Better Auth config), `acl.ts` (catalog, ceiling, role guard, token claims), `cli.ts`.
- `demo/bff.ts`: the reference backend-for-frontend every real app should copy (confidential client, PKCE, server-side tokens, single-flight refresh with rotation, revoke + end-session on logout).
- `web/`: two SPAs, the console (`index.html`) and the demo services (`apps.html`).

## Build and run
`bun install && bun run build`, then `node dist/server/server/main.js` (or the Dockerfile). Docs at `/docs`.

## Hosted demo (Terminus)
`sh deploy-demo.sh` → postgres container `noov-auth-demo-pg` (:55440), `noov-auth-demo-auth.service` (:3998), `noov-auth-demo-mock.service` (:4001, `demo/bff.ts`: Nexus, Warden, Wellspring, ucoapp admin as real OIDC clients that register their permissions at start-up and enforce token permissions per org).
Secrets + demo password: `~/.config/noov/noov-auth-demo.env` (0600). Public: https://noov-auth.entelechia.cloud (`/apps/` → mocks, rest → auth), public (no Cloudflare Access; demo accounts only). `node demo-check.mjs` = 21 end-to-end checks against the local ports (login, permissions, org scoping, refresh rotation, logout revocation, docs).
