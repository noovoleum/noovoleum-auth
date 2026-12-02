import { verifyProviderIdToken } from "@better-auth/core/oauth2"
import { microsoft, type MicrosoftOptions } from "@better-auth/core/social-providers"
import { createRemoteJWKSet } from "jose"

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const consumerTenant = "9188040d-6c67-4c5b-b112-36a304b66dad"

export function microsoftSignIn(clientId?: string, clientSecret?: string, tenantId?: string): MicrosoftOptions | undefined {
  if (!clientId?.trim() || !clientSecret?.trim() || !tenantId || !guid.test(tenantId)) return
  const tenant = tenantId.toLowerCase()
  if (tenant === consumerTenant) return
  const keys = createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`))
  const options = {
    clientId, clientSecret, tenantId: tenant, disableSignUp: true, prompt: "select_account" as const,
    disableDefaultScope: true, scope: ["openid", "profile", "email"], disableProfilePhoto: true,
  }
  const stock = microsoft(options)
  const verifier = {
    ...stock,
    idToken: {
      ...stock.idToken,
      jwks: keys,
      verifyClaims: (claims: Record<string, unknown>) => stock.idToken.verifyClaims(claims)
        && claims.aud === clientId && claims.tid === tenant && typeof claims.oid === "string" && guid.test(claims.oid),
    },
  }
  return {
    ...options,
    // The browser callback goes directly to getUserInfo. Run Better Auth's verifier before its mapper.
    async getUserInfo(tokens: Parameters<typeof stock.getUserInfo>[0]) {
      return tokens.idToken && await verifyProviderIdToken(verifier, tokens.idToken, tokens.expectedIdTokenNonce)
        ? stock.getUserInfo(tokens) : null
    },
  }
}
