// Rendered by Scalar as the API introduction (/docs). Keep it true to server/auth.ts.
export const guide = `
One sign-in for **Noovoleum staff and partner admins** (Nusantara, Brantika, brand partners), and the
single source of orgs, roles and permissions for every Noovoleum app. ucoapp consumers do **not** sign in here.

Issuer: \`{origin}/api/auth\` · Discovery: \`{origin}/.well-known/openid-configuration\` · JWKS: \`{origin}/api/auth/jwks\`

## Access model

| Term | Meaning |
|---|---|
| Org | Noovoleum, Nusantara, Brantika, a brand partner |
| Role | Per-org, created at runtime by the org owner (\`site_manager\`, \`logistics\` ...) |
| Permission | \`app:resource:action\`, e.g. \`nexus:box:command\`. Only apps create them, by registering at deploy |
| Ceiling | What an org may ever grant, called Apps and features in the console. Set by an instance admin |

**Effective permission = role permissions ∩ permissions the app registered ∩ org ceiling.**
Apps check the permission in the token and filter data by the org id. They never call back here per request.

## Which flow

| Caller | Flow | Where tokens live |
|---|---|---|
| Web app with a backend (Nexus, Warden, Wellspring, ucoapp admin) | Authorization Code + PKCE, confidential client, **backend-for-frontend** | App server session. The browser only holds the app's own HttpOnly cookie |
| Browser-only SPA | Not supported. Put a small BFF in front: tokens in JS are stealable by any XSS | n/a |
| Mobile / desktop | Authorization Code + PKCE, public client (\`application_type: native\`) | OS secure storage |
| Service to service, CI jobs | \`client_credentials\` (no user, no org claims) | Memory |
| App deploy | \`client_credentials\` (scope \`apps:register\`) then \`PUT /v1/apps/{app}\` | the app's own client secret |

## Sign-in (Authorization Code + PKCE)

1. Redirect the browser to \`GET /api/auth/oauth2/authorize\` with \`response_type=code\`, \`client_id\`, \`redirect_uri\`,
   \`scope=openid profile email offline_access\`, \`state\`, \`code_challenge\` (S256) and \`resource={your app audience}\`.
2. Not signed in: the user lands on \`/sign-in\` (a one-time code by email, or *Noovoleum SSO* via Authentik). Already signed in
   (any other app): straight back, no prompt. That is the cross-app SSO.
3. Exchange the code: \`POST /api/auth/oauth2/token\`, \`grant_type=authorization_code\`, \`code\`, \`redirect_uri\`,
   \`code_verifier\`, \`resource\`, client auth \`client_secret_basic\`.
4. You get \`access_token\` (JWT, EdDSA, **5 min**), \`refresh_token\` (opaque, **rotating**), \`id_token\`, \`expires_in\`.
5. Verify every access token locally: signature via JWKS (cache it; refetch once on an unknown \`kid\`),
   \`iss\` = issuer, \`aud\` = your audience, \`exp\` with ≤ 30 s leeway. Reject anything else with 401.

Access token claims (per org, only the permissions **for the app the token is for**). The company nonprod origin below is an example target, **not live**:

\`\`\`json
{
  "iss": "https://auth.noovoleum.dev/api/auth",
  "aud": "https://auth.noovoleum.dev/apps/nexus",
  "sub": "u_8f2...", "azp": "nexus-client-id", "exp": 1762100000,
  "email": "staff@nusantara.test",
  "orgs": [
    { "id": "o_19...", "slug": "nusantara", "name": "Nusantara", "role": "site_manager",
      "permissions": ["nexus:box:command", "nexus:box:read", "nexus:telemetry:read"] }
  ]
}
\`\`\`

## Session renewal

| Thing | Lifetime | Renewal |
|---|---|---|
| Access token | 5 min | Refresh token grant |
| Refresh token | 30 days idle | **Rotates on every use**; each use restarts the 30 days |
| noovoleum-auth browser session (cookie) | 7 days | Extended once a day while used |

Rules every app must follow:

1. **Refresh lazily**: when the access token has < 60 s left, or after a 401. No per-tab timers.
2. \`POST /api/auth/oauth2/token\` with \`grant_type=refresh_token\`, \`refresh_token\`, \`resource\`. The response carries a
   **new refresh token**; store it before using the new access token. The old one is dead.
3. **Single-flight per session**: one refresh in flight; concurrent requests await it. A refresh token presented again
   after its 10 s grace window is treated as stolen: the whole token family is revoked and the user must sign in again.
   Inside the grace window (multi-tab or multi-pod races) the same response is replayed.
4. \`invalid_grant\` on refresh means the session is over: drop the app session and redirect to authorize. If the user is still
   signed in to noovoleum-auth this is silent.
5. Role and permission changes reach the app at the next refresh (≤ 5 min). For actions that need instant revocation
   (payout approval, firmware push) call \`POST /api/auth/oauth2/introspect\` first.

## Sign-out

1. Revoke the refresh token: \`POST /api/auth/oauth2/revoke\`.
2. Drop the app session.
3. Redirect to \`GET /api/auth/oauth2/end-session?id_token_hint=...&post_logout_redirect_uri=...\` to end the noovoleum-auth
   session too (otherwise the next sign-in is silent).

Back-channel logout (\`backchannel_logout_uri\`) is supported for clients reachable from the auth server.

## App registration

An instance admin creates the app once: \`cli app create nexus --audience https://nexus.noovoleum.com\` (one client, secret shown once).
At every deploy, the app registers its full permission list (desired state, replaces the previous one) with its own
machine token. An app can only register itself.

\`\`\`bash
TOKEN=$(curl -s -u "$NOOV_AUTH_CLIENT_ID:$NOOV_AUTH_CLIENT_SECRET" {origin}/api/auth/oauth2/token \\
  -d grant_type=client_credentials -d scope=apps:register -d resource={origin}/v1/apps | jq -r .access_token)
curl -X PUT {origin}/v1/apps/nexus -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \\
  -H "If-None-Match: *" -d '{"manifest_version":1,"display_name":"Nexus","permissions":{"box":{"actions":["read","command"]},"firmware":{"actions":["deploy"]}}}'
\`\`\`

GET the stored manifest and its ETag before updating; PUT updates with If-Match and an advancing manifest_version. Equal normalized state keeps its ETag and creates no audit row. Removal of role-granted permissions requires confirm_removals; tombstone restoration requires confirm_restores. Roles remain stored but removed grants are inert.

## Errors

\`/v1/*\` errors are application/problem+json with \`{type,title,status,code,detail}\`; 401 includes WWW-Authenticate.
OAuth endpoints use RFC 6749 errors: \`{"error": "invalid_grant", "error_description": "..."}\`.

In the API reference, use **Sign-in & sessions**, **OAuth**, and **Organizations & roles** to find the Better Auth endpoints.
`
