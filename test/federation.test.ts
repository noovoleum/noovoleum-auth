import { test, expect, mock } from "bun:test"
import { handleOAuthUserInfo, linkOAuthAccount } from "better-auth/oauth2"

// Preserve the actual application options, but do not initialize the provider/DB.
// The callback helpers below are real upstream code; only persistence is stubbed.
process.env.BETTER_AUTH_URL = "https://auth.noovoleum.test"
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
      async findAccountOwnerByKey() { return null },
      async findUserByEmail() { return { user, accounts } },
      async findAccountByKey(key: typeof account) { return accounts.find(a => a.providerId === key.providerId && a.accountId === key.accountId) },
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
