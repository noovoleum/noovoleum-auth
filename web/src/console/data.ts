// Console data layer: Effect HttpApi client for /v1 (types from shared/api.ts) + Better Auth endpoints.
import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { AtomHttpApi, Atom } from "effect/reactivity"
import { Api } from "../../../shared/api.ts"

const problemAsJson: typeof fetch = async (input, init) => {
  const r = await fetch(input, init)
  if (!r.headers.get("content-type")?.startsWith("application/problem+json")) return r
  const headers = new Headers(r.headers)
  headers.set("content-type", "application/json")
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
}

export class AuthApi extends AtomHttpApi.Service<AuthApi>()("AuthApi", {
  api: Api,
  // /v1 errors are application/problem+json (contract §10) carrying `_tag`/`message`; the typed client decodes JSON.
  httpClient: FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch)(problemAsJson))),
  baseUrl: location.origin,
}) {}

export class BetterAuthError extends Schema.TaggedError<BetterAuthError>()("BetterAuthError", {
  status: Schema.Number,
  message: Schema.String,
}) {}

/** Better Auth endpoints (sign-in, orgs, members, roles). Same-origin cookie session. */
export const ba = <A>(path: string, body?: unknown) =>
  Effect.tryPromise({
    try: async () => {
      const r = await fetch(`/api/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const j = (await r.json().catch(() => ({}))) as { message?: string; error_description?: string }
      if (!r.ok) throw new BetterAuthError({ status: r.status, message: j.message ?? j.error_description ?? `HTTP ${r.status}` })
      return j as A
    },
    catch: (e) => (e instanceof BetterAuthError ? e : new BetterAuthError({ status: 0, message: String(e) })),
  })

export type Member = { id: string; role: string; createdAt: string; user: { id: string; name: string; email: string } }
export type FullOrg = { id: string; name: string; slug: string; members: Member[] }
export type OrgRole = { id: string; role: string; permission: Record<string, string[]> | string; createdAt: string }

export const meAtom = AuthApi.query("console", "me", { reactivityKeys: ["me"] })
export const myAppsAtom = AuthApi.query("console", "myApps", {})
export const appsAtom = AuthApi.query("console", "apps", { reactivityKeys: ["apps"] })
export const metaAtom = AuthApi.query("meta", "meta", {})
export const auditAtom = AuthApi.query("console", "audit", { reactivityKeys: ["audit"] })
export const overviewAtom = AuthApi.query("console", "overview", { reactivityKeys: ["overview"] })
export const orgAuditAtom = Atom.family((orgId: string) => AuthApi.query("console", "orgAudit", { params: { orgId }, reactivityKeys: [`audit:${orgId}`] }))
export const ceilingAtom = Atom.family((orgId: string) => AuthApi.query("console", "ceiling", { params: { orgId }, reactivityKeys: [`ceiling:${orgId}`] }))
export const setCeiling = AuthApi.mutation("console", "setCeiling")

export const orgAtom = Atom.family((organizationId: string) => Atom.make(ba<FullOrg>(`/organization/get-full-organization?organizationId=${organizationId}`)))
export const rolesAtom = Atom.family((organizationId: string) =>
  Atom.make(ba<OrgRole[]>(`/organization/list-roles?organizationId=${organizationId}`).pipe(
    Effect.map((rs) => rs.map((r) => ({ ...r, permission: typeof r.permission === "string" ? (JSON.parse(r.permission) as Record<string, string[]>) : r.permission }))),
  )))

export const permissionKey = (resource: string, action: string) => `${resource}:${action}`
export const splitPermission = (p: string) => [p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1)] as const
export const toMap = (perms: Iterable<string>) => {
  const m: Record<string, string[]> = {}
  for (const p of perms) { const [r, a] = splitPermission(p); (m[r] ??= []).push(a) }
  return m
}
export const fromMap = (m: Record<string, string[]>) => Object.entries(m).flatMap(([r, as]) => as.map((a) => permissionKey(r, a)))
export const BUILTIN = new Set(["organization", "member", "invitation", "team", "ac"])
