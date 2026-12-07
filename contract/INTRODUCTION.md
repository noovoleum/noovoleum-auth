# Noovoleum Auth

Noovoleum Auth provides identity and delegated access for partner organizations. Applications integrate as OAuth 2.1 and OpenID Connect clients.

- Discovery: `<issuer>/.well-known/openid-configuration`, also served at the origin's `/.well-known/openid-configuration`. RFC 8414 metadata: `<origin>/.well-known/oauth-authorization-server/api/auth`.
- Access tokens are ES256 JWTs (`typ: at+jwt`, `nv: "1"`). Use the discovery document's JWKS URI and verify the issuer, expiry and intended audience.
- User access tokens carry effective organization permissions. Authorize against permissions and immutable organization IDs, not role names.

See the API reference, consumer SDK guide and draft wire contract for details.
