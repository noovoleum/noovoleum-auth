import { betterAuth } from "better-auth"
import { admin, genericOAuth, jwt, openAPI, organization } from "better-auth/plugins"
import { oauthProvider } from "@better-auth/oauth-provider"
import { pool } from "./db.ts"
import { ac, roles, roleGuard, orgAccess } from "./acl.ts"

const env = process.env
const list = (v?: string) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [])

export const accessTokenTtl = Number(env.ACCESS_TOKEN_TTL ?? 300)
export const refreshTokenTtl = Number(env.REFRESH_TOKEN_TTL ?? 30 * 24 * 3600)
export const ssoEnabled = !!env.AUTHENTIK_ISSUER

// Per org: role names + permissions for the app(s) the token is for (aud = registered app audience).
const claims = async ({ user, resources }: { user?: { id: string; email: string; name: string; role?: string | null } | null; resources?: string[] }) =>
  user ? { email: user.email, name: user.name, role: user.role ?? "user", orgs: await orgAccess(user.id, resources ?? []) } : {}

const authentik = ssoEnabled
  ? [genericOAuth({ config: [{
      providerId: "authentik",
      clientId: env.AUTHENTIK_CLIENT_ID!,
      clientSecret: env.AUTHENTIK_CLIENT_SECRET!,
      discoveryUrl: `${env.AUTHENTIK_ISSUER!.replace(/\/$/, "")}/.well-known/openid-configuration`,
      scopes: ["openid", "email", "profile"],
      overrideUserInfo: true,
    }] })]
  : []

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: pool,
  trustedOrigins: list(env.TRUSTED_ORIGINS),
  disabledPaths: ["/token"], // jwt plugin's session->JWT endpoint; services use OAuth tokens instead
  // Fail closed: no self sign-up. Accounts come from admins (cli) or Authentik.
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  // Browser session at noovoleum-auth: 7 days, extended once a day while used.
  session: { expiresIn: 7 * 24 * 3600, updateAge: 24 * 3600 },
  hooks: { before: roleGuard },
  plugins: [
    jwt(),
    admin(),
    openAPI({ disableDefaultReference: true }),
    organization({ allowUserToCreateOrganization: (u) => u.role === "admin", ac: ac as never, roles: roles as never, dynamicAccessControl: { enabled: true } }),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["openid", "profile", "email", "offline_access"],
      resources: list(env.RESOURCES),
      accessTokenExpiresIn: accessTokenTtl,
      refreshTokenExpiresIn: refreshTokenTtl,
      refreshTokenReuseInterval: 10, // multi-tab / multi-pod refresh races get the same response replayed
      customIdTokenClaims: claims,
      customAccessTokenClaims: claims,
      customUserInfoClaims: claims,
      advertisedMetadata: { claims_supported: ["sub", "email", "email_verified", "name", "picture", "role", "orgs"] },
    }),
    ...authentik,
  ],
})
