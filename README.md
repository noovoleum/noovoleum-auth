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
| `ACL_REGISTER_TOKEN` | shared secret for app permission registration (CI) |
| `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` | optional staff SSO |

## Admin
No self sign-up. Passwords go via env, never argv.
```sh
PASSWORD=… node cli.mjs user ops@partner.com "Partner Ops" [admin]
node cli.mjs org agrinas Agrinas ops@partner.com
ADMIN_EMAIL=… PASSWORD=… RESOURCE=https://nexus-api… node cli.mjs client nexus https://nexus…/callback
```
Org members/invites/roles afterwards: Better Auth organization + admin APIs.

## Access control (database-backed, spike)
Effective permissions in a token = member's roles ∩ registered catalog ∩ org ceiling. No redeploy for any of it.
- **Apps register** their permission list (desired state, replaces previous): `POST /acl/apps` with `Authorization: Bearer $ACL_REGISTER_TOKEN`,
  body `{"app":"nexus","audience":"https://nexus-api…","permissions":{"box":["read","command"]}}` → stored as `nexus:box:read`, `nexus:box:command`.
- **Org ceiling** (platform admin only): what an org may ever grant. `PUT /acl/orgs/<id>/ceiling` or `node cli.mjs ceiling <slug> '<json>'`; `{"*":["*"]}` for the Noovoleum org.
- **Roles** are per-org data (Better Auth dynamic access control): `/api/auth/organization/{create,update,delete,list}-role`. Writes outside the catalog → 400, outside the ceiling → 403, above the editor's own permissions → 403 (Better Auth).
- **Tokens**: `orgs: [{id, slug, role, permissions}]`; `permissions` only for the app whose audience the token is for. Edits apply at next refresh.
- **UI**: `/admin` (members, roles, ceiling, registered apps, audit). Audit: `GET /acl/audit` (platform admin).
- `sh acl-smoke.sh` runs a fresh Postgres + server + 13 checks (`KEEP=1` leaves it up for `/admin`).

## Run
`node server.mjs` or the Dockerfile. `node smoke.mjs <client_id> <secret>` runs the end-to-end flow check.

## Hosted demo (Terminus)
`sh deploy-demo.sh` → postgres container `noov-auth-demo-pg` (:55440), `noov-auth-demo-auth.service` (:3998), `noov-auth-demo-mock.service` (:4001, `mock-apps.mjs`: Nexus, Warden, Wellspring, ucoapp admin as real OIDC clients that register their permissions at start-up and enforce token permissions per org).
Secrets + demo password: `~/.config/noov/noov-auth-demo.env` (0600). Public: https://noov-auth.entelechia.cloud (`/apps/` → mocks, rest → auth), behind Cloudflare Access (NevrLabs infra admins). `node demo-check.mjs` = 8 end-to-end checks against the local ports.
