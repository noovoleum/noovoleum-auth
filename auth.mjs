import { betterAuth } from "better-auth";
import { admin, genericOAuth, jwt, organization } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import pg from "pg";

const env = process.env;
const list = (v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL });

// Org memberships go into tokens so each service can map them to its own casbin policy.
async function orgs(userId) {
  const { rows } = await pool.query(
    `select o.id, o.slug, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1`,
    [userId],
  );
  return rows;
}
const claims = async ({ user }) => (user ? { role: user.role ?? "user", orgs: await orgs(user.id) } : {});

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
  plugins: [
    jwt(),
    admin(),
    organization({ allowUserToCreateOrganization: (u) => u.role === "admin" }),
    oauthProvider({
      loginPage: "/sign-in",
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
