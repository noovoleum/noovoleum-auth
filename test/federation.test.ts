import { test, expect, mock } from "bun:test"
import { handleOAuthUserInfo, linkOAuthAccount } from "better-auth/oauth2"
import { microsoft } from "@better-auth/core/social-providers"
import { exportJWK, generateKeyPair, SignJWT } from "jose"

// Preserve the actual application options, but do not initialize the provider/DB.
// The callback helpers below are real upstream code; only persistence is stubbed.
process.env.BETTER_AUTH_URL = "https://auth.noovoleum.test"
const tenant = "11111111-1111-4111-8111-111111111111"
const clientId = "22222222-2222-4222-8222-222222222222"
process.env.MICROSOFT_TENANT_ID = tenant
process.env.MICROSOFT_CLIENT_ID = clientId
process.env.MICROSOFT_CLIENT_SECRET = "test-only"
mock.module("better-auth", () => ({ betterAuth: (options: any) => ({ options }) }))
const { auth } = await import("../server/auth.ts")
const { pool } = await import("../server/db.ts")
await pool.end()
const user = { id: "existing-owner", email: "owner@noovoleum.test", emailVerified: true, name: "Owner", createdAt: new Date(), updatedAt: new Date() }
const account = { providerId: "authentik", accountId: "exact-upstream-sub" }

function fixture() {
  const accounts = [{ ...account, providerId: "old-provider", accountId: "old-sub", userId: user.id }]
  const calls: string[] = []
  const context = {
    options: auth.options, trustedProviders: [], socialProviders: [],
    logger: { error() {}, warn() {} },
    internalAdapter: {
      async findAccountOwnerByKey(key: typeof account) {
        const owned = accounts.find(a => a.providerId === key.providerId && a.accountId === key.accountId)
        return owned ? { kind: "owned", user, account: owned } : null
      },
      async findUserByEmail(email: string) { return email === user.email ? { user, accounts } : null },
      async findAccountByKey(key: typeof account) { return accounts.find(a => a.providerId === key.providerId && a.accountId === key.accountId) },
      async updateAccount() { calls.push("update"); return accounts.at(-1) },
      async linkAccount(a: typeof accounts[number]) { calls.push("link"); accounts.push(a); return a },
      async createAccount(a: typeof accounts[number]) { calls.push("create"); accounts.push(a); return a },
      async createSession() { calls.push("session"); return { userId: user.id } },
    },
  }
  return { ctx: { context } as any, calls, accounts }
}

test("verified email-only match refuses merge, creates neither account nor session", async () => {
  const f = fixture(), before = structuredClone(f.accounts)
  expect(auth.options.account?.accountLinking?.disableImplicitLinking).toBe(true)
  const result = await handleOAuthUserInfo(f.ctx, { userInfo: user, account })
  expect(result.error).toBe("account not linked")
  expect(result.data).toBeNull()
  expect(f.accounts).toEqual(before)
  expect(f.calls).toEqual([])
  // Control demonstrates the same callback would implicitly merge without the application policy.
  f.ctx.context.options = { ...auth.options, account: { accountLinking: { disableImplicitLinking: false } } }
  expect((await handleOAuthUserInfo(f.ctx, { userInfo: user, account })).error).toBeNull()
  expect(f.calls).toEqual(["link", "session"])
})

test("explicit link preserves previous provider; different email and foreign subject refuse without writes", async () => {
  const f = fixture(), link = { userId: user.id, email: user.email }
  expect(await linkOAuthAccount(f.ctx, { link, userInfo: user, account, profile: {} })).toEqual({ linked: true })
  expect(f.accounts).toHaveLength(2)
  expect(f.accounts[0]!.providerId).toBe("old-provider")
  const before = structuredClone(f.accounts), writes = f.calls.length
  expect((await linkOAuthAccount(f.ctx, { link, userInfo: { ...user, email: "other@noovoleum.test" }, account, profile: {} })).linked).toBe(false)
  f.accounts[1]!.userId = "another-owner"
  const foreign = structuredClone(f.accounts)
  expect((await linkOAuthAccount(f.ctx, { link, userInfo: user, account, profile: {} })).linked).toBe(false)
  expect(f.accounts).toEqual(foreign)
  expect(f.calls.length).toBe(writes)
  expect(before[0]!.providerId).toBe("old-provider")
})

test("Microsoft reads only verified identity claims from the configured client and tenant", async () => {
  const provider = microsoft(auth.options.socialProviders.microsoft!)
  const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`
  const keysUrl = `https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true })
  const jwk = { ...await exportJWK(publicKey), kid: "fixture", alg: "RS256" }
  const fetchBefore = globalThis.fetch
  globalThis.fetch = (async (input) => {
    expect(String(input)).toBe(keysUrl)
    return Response.json({ keys: [jwk] })
  }) as typeof fetch
  const profile = { tid: tenant, oid: "33333333-3333-4333-8333-333333333333", email: user.email, name: user.name, verified_primary_email: [user.email] }
  const claims = { ...profile, iss: issuer, aud: clientId, sub: "fixture-subject", iat: Math.floor(Date.now() / 1000), nonce: "fixture-nonce" }
  const read = async (overrides: Record<string, unknown> = {}, expectedIdTokenNonce?: string, key = privateKey) => {
    const idToken = await new SignJWT({ ...claims, exp: claims.iat + 300, ...overrides })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).sign(key)
    const tokens = { idToken, expectedIdTokenNonce }
    const info = await provider.getUserInfo(tokens)
    return info && { ...info, account: { providerId: provider.id, accountId: provider.accountSubject({ tokens, profile: info.data }) } }
  }
  try {
    const info = await read({}, claims.nonce)
    expect(info?.user.emailVerified).toBe(true)
    expect(info?.account).toEqual({ providerId: "microsoft", accountId: profile.oid })

    const f = fixture(), before = structuredClone(f.accounts)
    const link = { userId: user.id, email: user.email }
    const signIn = (identity: NonNullable<typeof info>) => handleOAuthUserInfo(f.ctx, {
      userInfo: identity.user, account: identity.account, disableSignUp: provider.options.disableSignUp,
    })
    expect((await signIn(info!)).error).toBe("account not linked")
    const unknown = await read({ email: "unknown@noovoleum.test", verified_primary_email: ["unknown@noovoleum.test"] })
    expect((await signIn(unknown!)).error).toBe("signup disabled")
    const unverified = await read({ verified_primary_email: undefined })
    expect(unverified?.user.emailVerified).toBe(false)
    expect((await linkOAuthAccount(f.ctx, { link, userInfo: unverified!.user, account: unverified!.account, profile: unverified!.data })).linked).toBe(false)
    expect(f.accounts).toEqual(before)
    expect(f.calls).toEqual([])
    expect(await linkOAuthAccount(f.ctx, { link, userInfo: info!.user, account: info!.account, profile: info!.data })).toEqual({ linked: true })
    expect(f.accounts).toEqual([...before, expect.objectContaining({ providerId: "microsoft", accountId: profile.oid, userId: user.id })])
    const signedIn = await signIn(info!)
    expect(signedIn.error).toBeNull()
    expect(signedIn.data?.session.userId).toBe(user.id)
    expect(f.calls).toEqual(["create", "update", "session"])

    expect(await provider.getUserInfo({})).toBeNull()
    for (const invalid of [
      { aud: "44444444-4444-4444-8444-444444444444" }, { aud: [clientId, "other-client"] },
      { tid: "another-tenant" }, { iss: "https://issuer.example.test" }, { oid: undefined }, { oid: "not-a-guid" },
      { exp: 1 }, { sub: undefined }, { iat: undefined }, { iat: claims.iat - 7200 },
    ]) expect(await read(invalid)).toBeNull()
    expect(await read({}, "different-nonce")).toBeNull()
    expect(await read({}, undefined, (await generateKeyPair("RS256")).privateKey)).toBeNull()
    expect(await read({ nbf: claims.iat + 20 })).not.toBeNull()
  } finally {
    globalThis.fetch = fetchBefore
  }
})

test("Microsoft stays off without complete work-tenant configuration", async () => {
  const { microsoftSignIn } = await import("../server/microsoft.ts")
  for (const authority of [undefined, "", "common", "organizations", "consumers", "tenant.example.test", "9188040D-6C67-4C5B-B112-36A304B66DAD"]) {
    expect(microsoftSignIn(clientId, "test-only", authority)).toBeUndefined()
  }
  for (const missing of [undefined, "", "  "]) {
    expect(microsoftSignIn(missing, "test-only", tenant)).toBeUndefined()
    expect(microsoftSignIn(clientId, missing, tenant)).toBeUndefined()
  }
})

test("Microsoft asks only for sign-in scopes and no Graph profile photo", async () => {
  const options = auth.options.socialProviders.microsoft!
  const url = await microsoft(options).createAuthorizationURL({ state: "fixture", codeVerifier: "fixture-code-verifier", redirectURI: "https://auth.noovoleum.test/api/auth/callback/microsoft" })
  expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`)
  expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"])
  expect(options.disableProfilePhoto).toBe(true)
  expect(options.disableSignUp).toBe(true)
})
