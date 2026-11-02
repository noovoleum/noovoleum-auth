# noovoleum-auth

External identity provider for partner orgs (Agrinas, Bangchak, …). Better Auth + OAuth 2.1/OIDC provider plugin.
Authentik stays the internal SSO; staff can still sign in here via the "Noovoleum staff (SSO)" button (Authentik federated in).

Services (Nexus, Warden, ucoapp admin, …) are plain OIDC clients:
- discovery: `$BETTER_AUTH_URL/api/auth/.well-known/openid-configuration` (also served at `/.well-known/openid-configuration`)
- access tokens are EdDSA JWTs, verify against `/api/auth/jwks`, `aud` = the service's resource URL
- claims: `sub`, `email`, `role` (global), `orgs: [{id, slug, role}]` → map to each service's casbin policy

## Env
| var | |
|---|---|
| `DATABASE_URL` | Postgres; tables are auto-migrated on start |
| `BETTER_AUTH_URL` | public origin, e.g. `https://auth.noovoleum.com` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `RESOURCES` | comma list of API audiences, e.g. `https://nexus-api.noovoleum.com` |
| `TRUSTED_ORIGINS` | comma list of browser origins allowed to call the auth API |
| `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` | optional staff SSO |

## Admin
No self sign-up. Passwords go via env, never argv.
```sh
PASSWORD=… node cli.mjs user ops@partner.com "Partner Ops" [admin]
node cli.mjs org agrinas Agrinas ops@partner.com
ADMIN_EMAIL=… PASSWORD=… RESOURCE=https://nexus-api… node cli.mjs client nexus https://nexus…/callback
```
Org members/invites/roles afterwards: Better Auth organization + admin APIs.

## Run
`node server.mjs` or the Dockerfile. `node smoke.mjs <client_id> <secret>` runs the end-to-end flow check.
