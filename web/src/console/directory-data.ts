import { queryOptions } from "@tanstack/react-query"
import type { PersonalApp } from "../../../shared/api.ts"

type App = typeof PersonalApp.Type
export type Row = { id: string; name: string; email?: string; slug?: string; kind?: string; status?: string; suspended?: boolean; parent_id?: string | null }
export type Detail = Row & { protected_user?: boolean; developer?: boolean; developer_editable?: boolean; pinned?: boolean; eligible?: boolean; memberships?: (Row & {role: string})[]; members?: (Row & {member_id: string; role: string})[];
  more_members?: boolean; more_memberships?: boolean; roles?: string[]; apps?: App[]; sessions?: {id: string; created_at: string; expires_at: string}[] | null }
export const path = (kind: string, id?: string) => `/v1/engine/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`
export async function json<A>(url: string, options?: RequestInit): Promise<A> {
  const res = await fetch(url, { ...options, cache: "no-store", redirect: "error", headers: { accept: "application/json", ...(options?.body ? {"content-type":"application/json"} : {}) } })
  if (!res.ok) {
    const {code} = await res.json().catch(() => ({})) as {code?: string}
    if (code === "step_up_required" || code === "step_up_failed") throw new Error("Verify your password and authenticator code. Set up an authenticator in Account security if needed.")
    if (code === "step_up_replayed") throw new Error("That code was already used. Wait for the next authenticator code.")
    if (code === "sessions_remain") throw new Error("Retry suspension to end the remaining sessions before reactivating.")
    if (res.status === 429) throw new Error("Too many attempts. Try again in five minutes.")
    throw new Error(res.status===401 || res.status===403 ? "You don’t have access to this action." : res.status===409 ? "This change conflicts with current state." : res.status===404 ? "Not found." : "Could not complete the request.")
  }
  return res.json() as Promise<A>
}

export const directoryDetailQuery = (kind: "orgs" | "users", userId: string, id: string) => queryOptions({
  queryKey: ["directory", kind, userId, id],
  retry: false,
  queryFn: ({ signal }) => json<Detail>(path(kind, id), { signal }),
})
