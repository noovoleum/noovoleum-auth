import { createHash, randomBytes } from "node:crypto"
import type { GenericEndpointContext } from "@better-auth/core"
import { defineRequestState } from "@better-auth/core/context"
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api"
import { setSessionCookie } from "better-auth/cookies"
import { revokeUnprovenAccountAccess } from "better-auth/db"
import { z } from "zod"
import { activeUser } from "./db.ts"

const ttl = 300
const secret = () => randomBytes(32).toString("base64url")
const proof = z.string().regex(/^[A-Za-z0-9_-]{43}$/).length(43)
const offer = z.string().min(1).max(8192).optional()
const record = z.object({ userId: z.string(), email: z.email(), oauth_query: offer, remember: z.boolean() })
const noStore = { "cache-control": "no-store" }
const invalid = () => new APIError("BAD_REQUEST", { code: "INVALID_MAGIC_LINK", message: "This link is expired, already used, or was opened in a different browser profile." }, new Headers(noStore))

function browser(ctx: GenericEndpointContext) {
  const { origin, protocol, hostname } = new URL(ctx.context.baseURL)
  const secure = protocol === "https:"
  if ((!secure && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) || ctx.headers?.get("origin") !== origin)
    throw new APIError("FORBIDDEN", { message: "Invalid origin" }, new Headers(noStore))
  if (ctx.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw invalid()
  return { origin, name: `${secure ? "__Host-" : ""}noov.magic`, attrs: { secure, httpOnly: true, path: "/", sameSite: "lax" as const } }
}

function identifier(ctx: GenericEndpointContext, token: string) {
  const { origin, name } = browser(ctx)
  const binding = proof.safeParse(ctx.getCookie(name))
  if (!binding.success) throw invalid()
  return key(origin, binding.data, token)
}

const key = (origin: string, binding: string, token: string) =>
  `noov-magic:${createHash("sha256").update(`${origin}\n${binding}\n${token}`).digest("hex")}`

const redeemBody = z.object({ token: proof })
const remembered = defineRequestState<{ email: string; name: string } | null>(() => null)

function readAttempt(value: string) {
  let data: unknown
  try { data = JSON.parse(value) } catch { throw invalid() }
  const attempt = record.safeParse(data)
  if (!attempt.success) throw invalid()
  return attempt.data
}

// Better Auth 1.7.15 runs the global hook first and shallow-copies the context.
// Mutate the shared body so the OAuth provider verifies the stored offer; replacing ctx.body
// only changes the hook's copy. Recheck this ordering on upgrade with the continuation proof.
export async function restoreMagicOffer(ctx: GenericEndpointContext) {
  const body = redeemBody.strict().safeParse(ctx.body)
  if (!body.success) throw invalid() // the public request may supply only the token
  const row = await ctx.context.internalAdapter.findVerificationValue(identifier(ctx, body.data.token))
  if (!row || row.expiresAt.getTime() <= Date.now()) throw invalid()
  const attempt = readAttempt(row.value)
  ctx.body.oauth_query = attempt.oauth_query
}

export const emailMagicLinks = (send: (email: string, link: string) => Promise<boolean>) => ({
  id: "noov-magic-link",
  rateLimit: [
    { pathMatcher: (path: string) => path === "/sign-in/send-magic-link", window: 60, max: 3 },
    { pathMatcher: (path: string) => path === "/sign-in/magic-link", window: 60, max: 10 },
  ],
  hooks: { after: [{
    matcher: (ctx: { path?: string }) => ctx.path === "/sign-in/magic-link",
    handler: createAuthMiddleware(async (ctx) => {
      const profile = await remembered.get()
      const result = ctx.context.returned
      // This plugin follows oauthProvider: preserve its continuation result, not just the endpoint body.
      if (profile && result && typeof result === "object" && !(result instanceof Error)) {
        return ctx.json({ ...result, rememberProfile: { ...profile, method: "email" } })
      }
    }),
  }] },
  endpoints: {
    sendNoovMagicLink: createAuthEndpoint("/sign-in/send-magic-link", {
      method: "POST", requireHeaders: true, body: z.strictObject({ email: z.email().max(254), oauth_query: offer, remember: z.boolean().optional() }),
    }, async (ctx) => {
      const { origin, name, attrs } = browser(ctx)
      const email = ctx.body.email.toLowerCase(), binding = secret(), token = secret()
      const user = (await ctx.context.internalAdapter.findUserByEmail(email))?.user
      // Same cookie and response even for unknown addresses. Never wait on SES in the public response.
      ctx.setCookie(name, binding, { ...attrs, maxAge: ttl })
      if (user) {
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: key(origin, binding, token),
          value: JSON.stringify({ userId: user.id, email, oauth_query: ctx.body.oauth_query,
            remember: ctx.body.remember === true && !new URLSearchParams(ctx.body.oauth_query).has("noov_local") }),
          expiresAt: new Date(Date.now() + ttl * 1000),
        })
        void send(email, `${origin}/sign-in#magic=${token}`)
      }
      ctx.setHeader("cache-control", "no-store")
      return ctx.json({ success: true })
    }),
    redeemNoovMagicLink: createAuthEndpoint("/sign-in/magic-link", {
      method: "POST", requireHeaders: true, body: redeemBody,
    }, async (ctx) => {
      const row = await ctx.context.internalAdapter.consumeVerificationValue(identifier(ctx, ctx.body.token))
      if (!row) throw invalid()
      const attempt = readAttempt(row.value)
      const user = await ctx.context.internalAdapter.findUserById(attempt.userId)
      if (!user || user.email !== attempt.email || !await activeUser(user.id)) throw invalid()
      // Preserve the same unverified-account protection as Better Auth's email OTP sign-in.
      const verified = user.emailVerified ? user : await revokeUnprovenAccountAccess(ctx, user.id)
      if (!verified) throw invalid()
      const session = await ctx.context.internalAdapter.createSession(verified.id)
      if (!session) throw invalid()
      const { name, attrs } = browser(ctx)
      ctx.setCookie(name, "", { ...attrs, maxAge: 0 })
      ctx.setHeader("cache-control", "no-store")
      await setSessionCookie(ctx, { session, user: verified })
      if (attempt.remember) await remembered.set({ email: verified.email, name: verified.name })
      return ctx.json({ success: true })
    }),
  },
})
