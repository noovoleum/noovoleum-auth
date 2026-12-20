import { queryOptions } from "@tanstack/react-query"
import type { PersonalApp } from "../../../shared/api.ts"

type App = typeof PersonalApp.Type
export type Row = { id: string; name: string; email?: string; slug?: string; kind?: string; status?: string; suspended?: boolean; parent_id?: string | null; deleted_at?: string | null }
export type Detail = Row & { protected_user?: boolean; developer?: boolean; developer_editable?: boolean; pinned?: boolean; eligible?: boolean; memberships?: (Row & {role: string})[]; members?: (Row & {member_id: string; role: string})[];
  more_members?: boolean; more_memberships?: boolean; roles?: string[]; apps?: App[]; sessions?: {id: string; created_at: string; expires_at: string}[] | null }
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly body: Record<string, unknown> = {}) {
    super(message)
    this.name = "ApiError"
  }
}
export const path = (kind: string, id?: string) => `/v1/engine/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`
export async function json<A>(url: string, options?: RequestInit): Promise<A> {
  const res = await fetch(url, { ...options, cache: "no-store", redirect: "error", headers: { accept: "application/json", ...(options?.body ? {"content-type":"application/json"} : {}) } })
  if (!res.ok) {
    // The body can be valid JSON `null` (only parse failures are caught above) — guard before reading .code (review F7).
    const body = await res.json().catch(() => ({})) as Record<string, unknown> | null
    const code = body !== null && typeof body === "object" && typeof body.code === "string" ? body.code : undefined
    const fail = (message: string) => new ApiError(message, res.status, code, body ?? undefined)
    if (code === "step_up_required") throw fail("This needs a fresh code. Enter one from your authenticator app, or ask for an email code.")
    if (code === "step_up_failed") throw fail("That code isn’t right. Check it and try again.")
    // A locked mailed code cannot be retried: only a new one works.
    if (code === "step_up_locked") throw fail("Too many wrong tries. Send a new code.")
    if (code === "step_up_replayed") throw fail("That authenticator code was already used. Wait for the next one.")
    if (code === "step_up_email_unavailable") throw fail("Email codes aren’t available here. Use your authenticator app.")
    // The 30 s wait may belong to an earlier dialog or page, which showed no countdown.
    if (code === "step_up_send_limit") throw fail("Too many codes sent. Wait a few seconds, then send a new code.")
    if (code === "step_up_send_budget") throw fail("Too many codes were sent to this address in 15 minutes. Try again later.")
    if (code === "sessions_remain") throw fail("Retry suspension to end the remaining sessions before reactivating.")
    if (code === "owner_invariant") throw fail("Keep at least one active owner with two-step verification and no more than three owners in total.")
    if (code === "pinned_org") throw fail("The platform organization cannot be deleted or moved.")
    if (code === "org_has_children") throw fail("Move this organization’s children elsewhere first, including deleted ones.")
    if (code === "parent_deleted") throw fail("Restore the parent organization first.")
    if (code === "parent_not_found") throw fail("The new parent organization is missing or deleted.")
    if (code === "reparent_cycle") throw fail("An organization cannot move inside itself.")
    if (code === "org_depth") throw fail("That move would make the organization tree deeper than eight levels.")
    if (code === "already_parent") throw fail("That organization is already there.")
    if (code === "already_deleted") throw fail("This row is already deleted.")
    if (code === "not_deleted") throw fail("This row is not deleted.")
    if (code === "email_taken") throw fail("A user with this email already exists.")
    if (code === "invalid_email") throw fail("Enter a valid email address (up to 254 characters).")
    if (code === "invalid_name") throw fail("Enter a name of 1 to 120 characters.")
    if (code === "email_sign_in_unavailable") throw fail("Email sign-in is off here, so a new user could not sign in.")
    if (code === "request_closed") throw fail("This request is already closed.")
    if (code === "request_expired") throw fail("This request has expired. Ask again for a new one.")
    if (code === "request_pending") throw fail("This person already has a pending request.")
    if (code === "second_owner_required") throw fail("Another active owner with two-step verification must approve this owner addition.")
    if (code === "requester_ineligible") throw fail("The requester no longer holds the permission or owner status this request needs.")
    if (code === "no_change") throw fail("This person already holds the requested roles.")
    if (code === "no_approval_needed") throw fail("With only one owner, the owner can add another directly.")
    if (code === "separation_of_duties") throw fail("Owner and Security can’t be held by one person while there are two or more owners.")
    if (code === "inactive_user") throw fail("This user is suspended or deleted. Reactivate them before granting a role.")
    if (code === "invalid_roles") throw fail("Choose only the roles listed here.")
    if (res.status === 429) throw fail("Too many attempts. Try again in five minutes.")
    throw fail(res.status===401 || res.status===403 ? "You don’t have access to this action." : res.status===409 ? "This change conflicts with current state." : res.status===404 ? "Not found." : "Could not complete the request.")
  }
  return res.json() as Promise<A>
}

export const directoryDetailQuery = (kind: "orgs" | "users", userId: string, id: string) => queryOptions({
  queryKey: ["directory", kind, userId, id],
  retry: false,
  queryFn: ({ signal }) => json<Detail>(path(kind, id), { signal }),
})
