import { betterAuth } from "better-auth";
import { admin, genericOAuth, jwt, organization } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { pool } from "./db.mjs";
import { ac, roles, roleGuard, orgClaims } from "./acl.mjs";

const env = process.env;
const list = (v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

export { pool };

// Per org: role names + resolved permissions for the app(s) the token is for (aud = registered app audience).
const claims = async ({ user, resources }) => (user ? { email: user.email, name: user.name, role: user.role ?? "user", orgs: await orgClaims(user.id, resources) } : {});

const authentik = env.AUTHENTIK_ISSUER
  ? [genericOAuth({ config: [{
      providerId: "authentik",
      clientId: env.AUTHENTIK_CLIENT_ID,
      clientSecret: env.AUTHENTIK_CLIENT_SECRET,
      discoveryUrl: `${env.AUTHENTIK_ISSUER.replace(/\/$/, "")}/.well-known/openid-configuration`,
      scopes: ["openid", "email", "profile"],
      overrideUserInfo: true,
    }] })]
  : [];

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL, // public origin, e.g. https://auth.noovoleum.com
  secret: env.BETTER_AUTH_SECRET,
  database: pool,
  trustedOrigins: list(env.TRUSTED_ORIGINS),
  disabledPaths: ["/token"], // jwt plugin's session->JWT endpoint; services use OAuth tokens instead
  // Fail closed: no self sign-up. Accounts are minted by admins (cli.mjs / admin API) or come via Authentik.
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  hooks: { before: roleGuard },
  plugins: [
    jwt(),
    admin(),
    organization({ allowUserToCreateOrganization: (u) => u.role === "admin", ac, roles, dynamicAccessControl: { enabled: true } }),
    oauthProvider({
      loginPage: "/sign-in",
      accessTokenExpiresIn: Number(env.ACCESS_TOKEN_TTL ?? 600), // short: role changes apply on refresh
      consentPage: "/consent",
      scopes: ["openid", "profile", "email", "offline_access"],
      resources: list(env.RESOURCES), // API audiences that get JWT access tokens, e.g. https://nexus.noovoleum.com
      customIdTokenClaims: claims,
      customAccessTokenClaims: claims,
      customUserInfoClaims: claims,
      advertisedMetadata: { claims_supported: ["sub", "email", "email_verified", "name", "picture", "role", "orgs"] },
    }),
    ...authentik,
  ],
});
