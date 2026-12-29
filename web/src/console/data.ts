// Console data layer: Effect HttpApi client for /v1 (types from shared/api.ts) + Better Auth endpoints.
import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { AtomHttpApi, Atom } from "effect/reactivity"
import { Api } from "../../../shared/api.ts"

const problemAsJson: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async (input, init) => {
  const r = await fetch(input, init)
  if (!r.headers.get("content-type")?.startsWith("application/problem+json")) return r
  const headers = new Headers(r.headers)
  headers.set("content-type", "application/json")
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
}

export class AuthApi extends AtomHttpApi.Service<AuthApi>()("AuthApi", {
  api: Api,
  // /v1 errors are application/problem+json (contract §10) carrying `_tag`/`message`; the typed client decodes JSON.
  httpClient: FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch)(problemAsJson as typeof fetch))),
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

export const meAtom = AuthApi.query("console", "me", { reactivityKeys: ["me"] })
export const myAppsAtom = AuthApi.query("console", "myApps", {})
export const appsAtom = AuthApi.query("console", "apps", { reactivityKeys: ["apps"] })
export const metaAtom = AuthApi.query("meta", "meta", {})
export const overviewAtom = AuthApi.query("console", "overview", { reactivityKeys: ["overview"] })
export const ceilingAtom = Atom.family((orgId: string) => AuthApi.query("console", "ceiling", { params: { orgId }, reactivityKeys: [`ceiling:${orgId}`] }))
export const setCeiling = AuthApi.mutation("console", "setCeiling")

const APP_TITLE: Record<string, string> = { auth: "Auth", sso: "Single sign-on", ucoapp: "UcoApp" }
/** An app's display name: published/overridden name first, then built-in titles, then simple lowercase IDs.
 *  Hyphenated or underscored IDs are kept verbatim rather than mangled by capitalizing the first letter. */
export const appTitle = (app: string, displayName?: string) => {
  const named = displayName?.trim()
  if (named) return named
  if (Object.hasOwn(APP_TITLE, app)) return APP_TITLE[app]!
  return /^[a-z]+$/.test(app) ? app.charAt(0).toUpperCase() + app.slice(1) : app
}
export type AppNameInfo = { name: string; disambiguate?: string; text: string }
/** Display names for a set of apps, adding the app ID beside the name only when two apps share the same display name. */
export function appDisplayNames(apps: ReadonlyArray<{ app: string; displayName?: string }>): Map<string, AppNameInfo> {
  const resolved = apps.map((a) => ({ app: a.app, name: appTitle(a.app, a.displayName) }))
  const counts = new Map<string, number>()
  for (const r of resolved) {
    const key = r.name.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const map = new Map<string, AppNameInfo>()
  for (const r of resolved) {
    const dup = (counts.get(r.name.toLowerCase()) ?? 0) > 1
    map.set(r.app, dup ? { name: r.name, disambiguate: r.app, text: `${r.name} (${r.app})` } : { name: r.name, text: r.name })
  }
  return map
}
export const permissionKey = (resource: string, action: string) => `${resource}:${action}`
export const splitPermission = (p: string) => [p.slice(0, p.lastIndexOf(":")), p.slice(p.lastIndexOf(":") + 1)] as const
/** Whether an organization's ceiling covers `p`: the server's own rule, where either half may be stored as `*`. */
export const allows = (ceiling: { everything: boolean; permissions: readonly string[] }, p: string) => {
  const [r, a] = splitPermission(p)
  return ceiling.everything || [p, `${r}:*`, `*:${a}`].some((x) => ceiling.permissions.includes(x))
}
export const toMap = (perms: Iterable<string>) => {
  const m: Record<string, string[]> = {}
  for (const p of perms) { const [r, a] = splitPermission(p); (m[r] ??= []).push(a) }
  return m
}
export const fromMap = (m: Record<string, string[]>) => Object.entries(m).flatMap(([r, as]) => as.map((a) => permissionKey(r, a)))
export const BUILTIN = new Set(["organization", "member", "invitation", "team", "ac"])
