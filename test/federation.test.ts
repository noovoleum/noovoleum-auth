import { test, expect, mock } from "bun:test"
import { generateState, handleOAuthUserInfo as handleOAuth, linkOAuthAccount as linkOAuth } from "better-auth/oauth2"
import { google, microsoft } from "@better-auth/core/social-providers"
import { runWithRequestState } from "@better-auth/core/context"
import { exportJWK, generateKeyPair, SignJWT } from "jose"

const handleOAuthUserInfo = (...args: Parameters<typeof handleOAuth>) => runWithRequestState(new Map(), () => handleOAuth(...args))
const linkOAuthAccount = (...args: Parameters<typeof linkOAuth>) => runWithRequestState(new Map(), () => linkOAuth(...args))

// Preserve the actual application options, but do not initialize the provider/DB.
// The callback helpers below are real upstream code; only persistence is stubbed.
process.env.BETTER_AUTH_URL = "https://auth.noovoleum.test"
const tenant = "11111111-1111-4111-8111-111111111111"
const clientId = "22222222-2222-4222-8222-222222222222"
process.env.MICROSOFT_TENANT_ID = tenant
process.env.MICROSOFT_CLIENT_ID = clientId
process.env.MICROSOFT_CLIENT_SECRET = "test-only"
process.env.GOOGLE_CLIENT_ID = "google-fixture"
process.env.GOOGLE_CLIENT_SECRET = "test-only"
// The staff IdP as well: the SSO cases below read its genericOAuth configuration.
process.env.AUTHENTIK_ISSUER = "https://idp.noovoleum.test"
process.env.AUTHENTIK_CLIENT_ID = "staff-fixture"
process.env.AUTHENTIK_CLIENT_SECRET = "test-only"
mock.module("better-auth", () => ({ betterAuth: (options: any) => ({ options }) }))
const { auth } = await import("../server/auth.ts")
const { pool } = await import("../server/db.ts")
await pool.end()
const user = { id: "existing-owner", email: "owner@noovoleum.test", emailVerified: true, name: "Owner", createdAt: new Date(), updatedAt: new Date() }
const account = { providerId: "microsoft", accountId: "exact-upstream-sub" }

function fixture(local = user) {
  const accounts = [{ ...account, providerId: "old-provider", accountId: "old-sub", userId: user.id }]
  const calls: string[] = []
  const context = {
    // Mirrors the server: account.accountLinking.trustedProviders is not configured, so Better Auth's getTrustedProviders
    // returns an empty list and nothing here is a trusted provider.
    options: auth.options, trustedProviders: ((auth.options.account?.accountLinking as { trustedProviders?: string[] } | undefined)?.trustedProviders ?? []) as never[], socialProviders: [],
    logger: { error() {}, warn() {} },
    internalAdapter: {
      async findAccountOwnerByKey(key: typeof account) {
        const owned = accounts.find(a => a.providerId === key.providerId && a.accountId === key.accountId)
        return owned ? { kind: "owned", user, account: owned } : null
      },
      async findUserByEmail(email: string) { return email === local.email ? { user: local, accounts } : null },
      async findUserById(id: string) { return id === local.id ? local : null }, // Better Auth's own reads; the hook must not need it
      async findAccountByKey(key: typeof account) { return accounts.find(a => a.providerId === key.providerId && a.accountId === key.accountId) },
      async updateAccount() { calls.push("update"); return accounts.at(-1) },
      async linkAccount(a: typeof accounts[number]) { calls.push("link"); accounts.push(a); return a },
      async createAccount(a: typeof accounts[number]) { calls.push("create"); accounts.push(a); return a },
      async createSession() { calls.push("session"); return { userId: user.id } },
    },
  }
  return { ctx: { context } as any, calls, accounts }
}

test("staff SSO cannot implicitly link an existing account", async () => {
  const f = fixture(), before = structuredClone(f.accounts)
  await expect(handleOAuthUserInfo(f.ctx, { userInfo: user, account: { ...account, providerId: "authentik" } }))
    .rejects.toMatchObject({ body: { code: "account_not_linked" } })
  expect(f.accounts).toEqual(before)
  expect(f.calls).toEqual([])
})

test("a signed-in user links the staff SSO identity explicitly, and only with a provider-verified address", async () => {
  const f = fixture(), link = { userId: user.id, email: user.email }
  const previous = structuredClone(f.accounts[0]!)
  const staff = { providerId: "authentik", accountId: "staff-sub" }
  f.ctx.body = { callbackURL: "/account/security" }
  f.ctx.setSignedCookie = async () => {}
  Object.assign(f.ctx.context, {
    oauthConfig: { storeStateStrategy: "database" }, secret: "fixture-only",
    createAuthCookie: () => ({ name: "state", attributes: {} }),
  })
  f.ctx.context.internalAdapter.createVerificationValue = async (value: unknown) => value
  await runWithRequestState(new WeakMap(), async () => {
    await generateState(f.ctx, { link })
    // An address the IdP has not verified links nothing: nothing is a trusted provider here (`account.accountLinking.
    // trustedProviders` is not configured, so Better Auth's getTrustedProviders returns an empty list, as the fixture does).
    const unverified = await linkOAuth(f.ctx, { link, userInfo: { ...user, emailVerified: false }, account: staff, profile: {} })
    expect(unverified.linked).toBe(false)
    expect(unverified).toMatchObject({ error: { code: "unable_to_link_account" } })
    expect(f.accounts).toEqual([previous])
    expect(f.calls).toEqual([])
    expect(await linkOAuth(f.ctx, { link, userInfo: user, account: staff, profile: {} })).toEqual({ linked: true })
  })
  expect(f.accounts).toEqual([previous, expect.objectContaining({ ...staff, userId: user.id })])
  expect(f.calls).toEqual(["create"])
})

test("an explicit link makes no write of its own on the account, for the staff IdP and for Google, even when the address is not verified here yet", async () => {
  // A rule in the database verifies the address with the staff IdP's link row itself (engine-store.ts, noov_sso_link_verifies);
  // the proof against a real server covers it. The hook must not: a write here would hold for a link Better Auth refuses.
  const f = fixture({ ...user, emailVerified: false }), link = { userId: user.id, email: user.email }
  const updates: unknown[] = []
  f.ctx.context.internalAdapter.updateUser = async (id: string, data: unknown) => { updates.push([id, data]); return user }
  f.ctx.body = { callbackURL: "/account/security" }
  f.ctx.setSignedCookie = async () => {}
  Object.assign(f.ctx.context, {
    oauthConfig: { storeStateStrategy: "database" }, secret: "fixture-only",
    createAuthCookie: () => ({ name: "state", attributes: {} }),
  })
  f.ctx.context.internalAdapter.createVerificationValue = async (value: unknown) => value
  // Another address, or one the IdP does not assert as verified: Better Auth refuses, and nothing is written, neither a row
  // nor any call on the adapter.
  const refused = async (account: { providerId: string; accountId: string }, userInfo: typeof user) => {
    const calls = f.calls.length, rows = structuredClone(f.accounts)
    expect((await linkOAuth(f.ctx, { link, userInfo, account, profile: {} })).linked).toBe(false)
    expect(f.calls).toHaveLength(calls)
    expect(f.accounts).toEqual(rows)
  }
  await runWithRequestState(new WeakMap(), async () => {
    await generateState(f.ctx, { link })
    for (const providerId of ["authentik", "google"]) {
      const account = { providerId, accountId: `${providerId}-sub` }
      expect(await linkOAuth(f.ctx, { link, userInfo: user, account, profile: {} })).toEqual({ linked: true })
      await refused(account, { ...user, email: "other@noovoleum.test" })
      await refused(account, { ...user, emailVerified: false })
    }
  })
  // The link's own row, twice, and nothing on the user.
  expect(f.calls).toEqual(["create", "create"])
  expect(updates).toEqual([])
})

test("a first login through the staff IdP creates an account only for an address the IdP asserts as verified", async () => {
  const validate = auth.options.user!.validateUserInfo!
  const firstLogin = (emailVerified: boolean, providerId: string) =>
    validate({ user: { ...user, emailVerified }, source: { action: "create-user", method: "oauth", oauth: { providerId } } } as never)
  // Refused before any row is written, with the code Better Auth uses for the same refusal after it has written them.
  expect(await firstLogin(false, "authentik")).toEqual({ error: "email_not_verified" })
  expect(await firstLogin(true, "authentik")).toBeUndefined()
  expect(await firstLogin(false, "google")).toBeUndefined() // not this rule's provider
})

test("a linked staff-SSO sign-in rewrites nothing on the account, even when the IdP now says another address", async () => {
  // The plugin keeps the options it was created with: { config: [...] }.
  const staff = ((auth.options.plugins as unknown as { id?: string; options?: { config?: { providerId?: string; overrideUserInfo?: boolean }[] } }[])
    .find((p) => p.id === "generic-oauth"))?.options?.config?.[0]
  expect(staff?.providerId).toBe("authentik") // found: the next line cannot pass by reading nothing
  expect(staff?.overrideUserInfo ?? false).toBe(false)
  const f = fixture()
  f.accounts.push({ providerId: "authentik", accountId: "staff-sub", userId: user.id })
  const updates: unknown[] = []
  f.ctx.context.internalAdapter.updateUser = async (id: string, data: unknown) => { updates.push([id, data]); return user }
  const signedIn = await handleOAuthUserInfo(f.ctx, {
    userInfo: { ...user, email: "renamed@noovoleum.test", name: "Renamed upstream" },
    account: { providerId: "authentik", accountId: "staff-sub" },
    overrideUserInfo: staff?.overrideUserInfo,
  })
  expect(signedIn.data?.session.userId).toBe(user.id)
  expect(f.calls).toEqual(["update", "session"])
  expect(updates).toEqual([])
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
      userInfo: identity.user as never, account: identity.account, disableSignUp: provider.options.disableSignUp,
    })
    const unknown = await read({ email: "unknown@noovoleum.test", verified_primary_email: ["unknown@noovoleum.test"] })
    expect((await signIn(unknown!)).error).toBe("signup disabled")
    const unverified = await read({ verified_primary_email: undefined })
    expect(unverified?.user.emailVerified).toBe(false)
    expect((await linkOAuthAccount(f.ctx, { link, userInfo: unverified!.user, account: unverified!.account, profile: unverified!.data })).linked).toBe(false)
    expect(f.accounts).toEqual(before)
    expect(f.calls).toEqual([])
    expect((await signIn(unverified!)).error).toBe("account not linked")
    expect(f.calls).toEqual([])
    expect((await signIn(info!)).data?.session.userId).toBe(user.id)
    expect(f.accounts).toEqual([...before, expect.objectContaining({ providerId: "microsoft", accountId: profile.oid, userId: user.id })])
    const signedIn = await signIn(info!)
    expect(signedIn.error).toBeNull()
    expect(signedIn.data?.session.userId).toBe(user.id)
    expect(f.calls).toEqual(["link", "session", "update", "session"])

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

test("Google auto-links only where Google and Auth both verify the address", async () => {
  const provider = google(auth.options.socialProviders.google!)
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true })
  const jwk = { ...await exportJWK(publicKey), kid: "google-fixture", alg: "RS256" }
  const fetchBefore = globalThis.fetch
  globalThis.fetch = (async (input) => {
    expect(String(input)).toBe("https://www.googleapis.com/oauth2/v3/certs")
    return Response.json({ keys: [jwk] })
  }) as typeof fetch
  try {
    for (const [email, hd, localVerified, allowed] of [
      ["owner@gmail.com", undefined, true, true],
      [user.email, "noovoleum.test", true, true],
      [user.email, undefined, true, false],
      ["owner@gmail.com", undefined, false, false],
    ] as const) {
      const f = fixture({ ...user, email, emailVerified: localVerified })
      const idToken = await new SignJWT({ email, hd, email_verified: true, name: user.name })
        .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer("https://accounts.google.com")
        .setAudience("google-fixture").setSubject("google-subject").setIssuedAt().setExpirationTime("5m").sign(privateKey)
      const info = await provider.getUserInfo({ idToken })
      expect(info?.user.emailVerified).toBe(true)
      const result = await handleOAuthUserInfo(f.ctx, {
        userInfo: info!.user as never, account: { providerId: "google", accountId: "google-subject" }, disableSignUp: true,
        source: { method: "oauth", oauth: { providerId: "google", profile: { ...info!.data } } },
      }).catch((e) => ({ error: e.body?.code, data: null }))
      expect(result.error).toBe(allowed ? null : localVerified ? "account_not_linked" : "account not linked")
      expect(f.calls).toEqual(allowed ? ["link", "session"] : [])
    }
  } finally { globalThis.fetch = fetchBefore }
})

test("a signed-in user can explicitly link a matching third-party address on Google", async () => {
  const f = fixture(), link = { userId: user.id, email: user.email }
  const previous = structuredClone(f.accounts[0]!)
  f.ctx.body = { callbackURL: "/account/security" }
  f.ctx.setSignedCookie = async () => {}
  Object.assign(f.ctx.context, {
    oauthConfig: { storeStateStrategy: "database" }, secret: "fixture-only",
    createAuthCookie: () => ({ name: "state", attributes: {} }),
  })
  f.ctx.context.internalAdapter.createVerificationValue = async (value: unknown) => value
  await runWithRequestState(new WeakMap(), async () => {
    await generateState(f.ctx, { link })
    expect(await linkOAuth(f.ctx, {
      link, userInfo: user, account: { providerId: "google", accountId: "explicit-google" }, profile: {},
    })).toEqual({ linked: true })
  })
  expect(f.accounts).toEqual([previous, expect.objectContaining({ providerId: "google", accountId: "explicit-google", userId: user.id })])
  expect(f.calls).toEqual(["create"])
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
