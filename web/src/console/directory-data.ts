import { useAtomRefresh } from "@effect/atom-react"
import { queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { meAtom, myAppsAtom } from "./data"
import type { Me as MeSchema, PersonalApp } from "../../../shared/api.ts"

type App = typeof PersonalApp.Type
export type Row = { id: string; name: string; email?: string; username?: string | null; slug?: string; kind?: string; status?: string; suspended?: boolean; instance_admin_allowed?: boolean; parent_id?: string | null; deleted_at?: string | null }
export type Detail = Row & { protected_user?: boolean; developer?: boolean; developer_editable?: boolean; pinned?: boolean; eligible?: boolean; memberships?: (Row & {role: string})[]; members?: (Row & {member_id: string; role: string})[];
  more_members?: boolean; more_memberships?: boolean; roles?: string[]; apps?: App[]; sessions?: {id: string; created_at: string; expires_at: string}[] | null }
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly body: Record<string, unknown> = {}) {
    super(message)
    this.name = "ApiError"
  }
}
/** Refusals after which only a new PIN helps; the confirmation shows them as its heading. */
export const PIN_LOCKED = "PIN locked", PIN_STALE = "Set your PIN again"
export const path = (kind: string, id?: string) => `/v1/engine/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`
export async function json<A>(url: string, options?: RequestInit): Promise<A> {
  return (await answered(url, options)).json() as Promise<A>
}
/** The response itself, for an answer that is not JSON; every refusal is thrown in plain words. */
export async function answered(url: string, options?: RequestInit): Promise<Response> {
  const res = await fetch(url, { ...options, cache: "no-store", redirect: "error", headers: { accept: "application/json", ...(options?.body ? {"content-type":"application/json"} : {}), ...(options?.headers as Record<string, string> | undefined) } })
  if (!res.ok) {
    // The body can be valid JSON `null` (only parse failures are caught above) — guard before reading .code (review F7).
    const body = await res.json().catch(() => ({})) as Record<string, unknown> | null
    const code = body !== null && typeof body === "object" && typeof body.code === "string" ? body.code : undefined
    const fail = (message: string) => new ApiError(message, res.status, code, body ?? undefined)
    if (code === "step_up_required") throw fail("That confirmation is no longer valid. Confirm it’s you again.")
    if (code === "proposal_closed" || code === "proposal_changed") throw fail("This request already ended.")
    if (code === "proposal_cancelled") throw fail("Nothing was sent: the agent was disconnected or lost its access.")
    if (code === "state_changed") throw fail("The details changed since this request was made. Nothing ran. Ask the agent for a new request.")
    if (code === "agent_renewing") throw fail("The agent is just renewing its sign-in. Nothing was sent. Try again.")
    if (code === "setting_changed") throw fail("This was changed somewhere else. Check it and save again.")
    if (code === "too_many_settings") throw fail("You can keep up to 1,000 of these choices.")
    if (code === "always_asks") throw fail("This action asks every time, so that choice can’t be saved.")
    if (code === "app_not_connected") throw fail("Connect an agent to this app first.")
    if (code === "rate_limited") throw fail("Too many requests. Try again in a minute.")
    if (code === "step_up_failed") throw fail("Wrong code. Try again.")
    // A locked mailed code cannot be retried: only a new one works.
    if (code === "step_up_locked") throw fail("Too many wrong tries. Send a new code.")
    if (code === "step_up_replayed") throw fail("That authenticator code was already used. Wait for the next one.")
    if (code === "step_up_passkey_failed") throw fail("That passkey didn’t confirm this. Try again, or use another way.")
    if (code === "step_up_passkey_unavailable") throw fail("This account has no passkey to use. Use another way.")
    if (code === "step_up_passkey_limit") throw fail("Too many passkey requests. Try again in a minute.")
    if (code === "step_up_pin_wrong") throw fail(`Wrong PIN. ${body?.left === 1 ? "1 try" : `${body?.left} tries`} left.`)
    if (code === "step_up_pin_locked") throw fail(PIN_LOCKED)
    if (code === "step_up_pin_reset") throw fail(PIN_STALE)
    if (code === "step_up_strong_required") throw fail("This needs a passkey or an authenticator.")
    if (code === "easy_pin") throw fail("Too easy to guess. Pick another.")
    if (code === "last_sign_in_method") throw fail("This is your only way to sign in. Add another one first.")
    if (code === "last_factor") throw fail("Add another one first.")
    if (code === "SESSION_NOT_FRESH") throw fail("Sign in again first. This needs a sign-in from the last 24 hours.")
    if (code === "step_up_email_unavailable") throw fail("Email codes aren’t available here.")
    // The 30 s wait may belong to an earlier dialog or page, which showed no countdown.
    if (code === "step_up_send_limit") throw fail("Too many codes sent. Wait a few seconds, then send a new code.")
    if (code === "step_up_send_budget") throw fail("Too many codes were sent to this address in 15 minutes. Try again later.")
    if (code === "sessions_remain") throw fail("Retry suspension to end the remaining sessions before reactivating.")
    if (code === "owner_invariant") throw fail("Keep at least one active owner with two-step verification and an allowed address, and no more than three owners in total.")
    if (code === "pinned_org") throw fail("Noovoleum’s own organization cannot be deleted or moved.")
    if (code === "org_has_children") throw fail("Move this organization’s children elsewhere first, including deleted ones.")
    if (code === "parent_deleted") throw fail("Restore the parent organization first.")
    if (code === "parent_not_found") throw fail("The new parent organization is missing or deleted.")
    if (code === "reparent_cycle") throw fail("An organization cannot move inside itself.")
    if (code === "org_depth") throw fail("That move would make the organization tree deeper than eight levels.")
    if (code === "already_parent") throw fail("That organization is already there.")
    if (code === "already_deleted") throw fail("This row is already deleted.")
    if (code === "not_deleted") throw fail("This row is not deleted.")
    if (code === "username_taken") throw fail("That username is taken. Try another.")
    if (code === "username_limit") throw fail("You’ve had 10 usernames, which is the most. You can go back to one of them.")
    if (code === "invalid_username") throw fail("Use 2 to 39 lowercase letters, numbers and hyphens, starting and ending with a letter or number.")
    if (code === "slug_taken") throw fail("Another organization uses that slug, or used it before.")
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
    if (code === "instance_admin_domain") throw fail("This person’s address isn’t verified or isn’t on an allowed domain, so they can’t be an instance admin.")
    if (code === "inactive_user") throw fail("This user is suspended or deleted. Reactivate them before granting a role.")
    if (code === "user_not_found") throw fail("No user account exists for that email address. Ask an administrator to create one first.")
    if (code === "member_exists") throw fail("That user is already a member of this organization.")
    if (code === "last_owner") throw fail("The last owner cannot be removed. Make another member an owner first.")
    if (code === "inactive_org") throw fail("This organization is not active.")
    if (code === "protected_member") throw fail("This membership is protected.")
    if (code === "too_many_roles") throw fail("One person can hold up to 50 roles here.")
    if (code === "org_template_version") throw fail("Someone else changed this template while you were editing. Reload it to see the latest version before saving.")
    if (code === "org_template_name") throw fail("Another template has this name. Choose a different one.")
    if (code === "too_many_org_templates") throw fail("There can be at most 100 templates. Delete one first.")
    if (code === "invalid_org_template") throw fail("This template can’t be saved: check its name, its description (up to 200 characters) and that every feature is one an app registers.")
    if (code === "invalid_roles") throw fail("Choose only the roles listed here.")
    if (res.status === 429) throw fail("Too many attempts. Try again in five minutes.")
    throw fail(res.status===401 || res.status===403 ? "You don’t have access to this action." : res.status===409 ? "This change conflicts with current state." : res.status===404 ? "Not found." : "Could not complete the request.")
  }
  return res
}

export const directoryDetailQuery = (kind: "orgs" | "users", userId: string, id: string) => queryOptions({
  queryKey: ["directory", kind, userId, id],
  retry: false,
  queryFn: ({ signal }) => json<Detail>(path(kind, id), { signal }),
})

type Me = typeof MeSchema.Type
export type OrgMember = { id: string; role: string; /** Only members of the organization see this. */ createdAt?: string; /** Address of their picture, absent without one. */ image?: string; user: { id: string; name?: string; email?: string } }
/** `permission` is absent for an operator, who sees role names only. */
export type OrgRole = { id: string; role: string; permission?: Record<string, string[]> }
const native = <A>(route: string, orgId: string, signal: AbortSignal) =>
  json<A>(`/api/auth/organization/${route}?${new URLSearchParams({ organizationId: orgId })}`, { signal })

// Custom roles come from Better Auth's own route for the organization's own roles, and from the engine's directory answer
// for an operator outside them. Better Auth answers members of that organization only, and list-roles also needs `ac:read`:
// the built-in roles hold it, custom and platform_* roles do not. A platform operator outside those rules (`auth:org:read`)
// reads the engine's directory instead. Anyone else gets no answer from either, so the query stays off and the page says so.
type Source = "native" | "directory" | undefined
const directory = (me: Me): Source => me.orgRead ? "directory" : undefined
/** The roles come in one directory answer: queries asking at the same time share one request for it. */
const readDirectory = (client: QueryClient, me: Me, orgId: string) => client.fetchQuery({ ...directoryDetailQuery("orgs", me.user.id, orgId), staleTime: 0 })
export const staffQuery = (me: Me) => queryOptions({
  queryKey: ["staff", me.user.id], enabled: me.platformRead === true, retry: false,
  queryFn: ({ signal }) => json<{ items: { id: string; name: string; email: string; roles: string[]; suspended: boolean; eligible: boolean }[];
    more: boolean; owners: number; usable_owners: number; domains: string[] }>("/v1/engine/staff", { signal }),
})

/** Instance roles are distinct from an organization’s own owner and admin. */
export const INSTANCE_ROLE: Record<string, string> = {
  platform_owner: "Instance owner", platform_admin: "Instance manager", platform_security: "Security manager",
  platform_auditor: "Auditor", platform_support: "Support", platform_developer: "Developer",
}
const isInstanceRole = (role: string) => role.startsWith("platform_") // reserved: no organization role may start so
/** Someone's roles in the organization itself; empty for someone who is only an instance admin. */
export const orgRole = (role: string) => role.split(",").filter((r) => r && !isInstanceRole(r)).join(", ")
export const instanceRoles = (role: string) => role.split(",").filter(isInstanceRole).map((r) => INSTANCE_ROLE[r] ?? r)
const roleIn = (me: Me, orgId: string) => me.orgs.find((o) => o.id === orgId)?.role
/** Whether this console may ask for the organization's member list: a member of an ordinary organization, and any holder of
 *  `auth:org:read`. In the platform organization who administers Auth is for instance admins: its plain members are there for
 *  app access only. The server decides; this only keeps the query off where it would be refused. */
export const membersReadable = (me: Me, orgId: string) => {
  const org = me.orgs.find((o) => o.id === orgId)
  return (!!org && (!org.pinned || org.role.split(",").some((r) => r.startsWith("platform_")))) || me.orgRead === true
}
// ponytail: goes by role name. A custom role given `ac:read` through the API (this console never grants it) is told it cannot
// read roles; carry the real permission on /v1/me if such roles come into use.
export const rolesSource = (me: Me, orgId: string): Source =>
  roleIn(me, orgId)?.split(",").some((r) => r === "owner" || r === "admin" || r === "member") ? "native" : directory(me)

/** One organization's people: the engine's own read, up to 1,000 of them with their picture and whether there are others.
 *  Readability is part of the key: a read switched off after a change of access must never answer from what was read
 *  before it (the same person's name and email would stay on screen). */
export const orgMembersQuery = (me: Me, orgId: string) => {
  const readable = membersReadable(me, orgId)
  return queryOptions({
    queryKey: ["org", orgId, "members", me.user.id, readable],
    enabled: readable,
    retry: false,
    queryFn: async ({ signal }): Promise<{ items: OrgMember[]; more: boolean; eligible: boolean }> => {
      const read = await json<{ items: { id: string; user_id: string; name: string; email: string; role: string; created_at: string; image?: string }[]; more: boolean; eligible: boolean }>(
        `${path("orgs", orgId)}/members`, { signal })
      return { items: read.items.map((m) => ({ id: m.id, role: m.role, createdAt: m.created_at, image: m.image, user: { id: m.user_id, name: m.name, email: m.email } })), more: read.more, eligible: read.eligible }
    },
  })
}
export const orgRolesQuery = (me: Me, orgId: string) => {
  const source = rolesSource(me, orgId)
  return queryOptions({
    queryKey: ["org", orgId, "roles", me.user.id, source],
    enabled: source !== undefined,
    retry: false,
    queryFn: async ({ signal, client }): Promise<OrgRole[]> => source === "native"
      ? native<OrgRole[]>("list-roles", orgId, signal)
      : ((await readDirectory(client, me, orgId)).roles ?? []).map((role) => ({ id: role, role })),
  })
}

/** An app role: a named list of app permissions in the platform organization, where custom roles do not exist (CONTRACT §3.5).
 *  The server keeps it as a template. `members` holds member ids. */
export type AppRole = { id: string; name: string; permissions: string[]; version: number; members: string[] }
export const appRolePath = (orgId: string, id?: string) => `${path("orgs", orgId)}/templates${id ? `/${id}` : ""}`
/** For holders of `auth:org:manage` only: the caller sets `enabled`. */
export const appRolesQuery = (orgId: string, userId: string) => queryOptions({
  queryKey: ["org", orgId, "app-roles", userId],
  retry: false,
  queryFn: async ({ signal }) => (await json<{ items: AppRole[] }>(appRolePath(orgId), { signal })).items,
})
export const changeMemberRoles = (orgId: string, memberId: string, add: string[], remove: string[]) =>
  json(`${path("orgs", orgId)}/members/${encodeURIComponent(memberId)}/roles`, { method: "PATCH", body: JSON.stringify({ add, remove }) })

/** An organization template: a named set of features an instance admin copies into an organization's draft. `organizations` are
 *  the ones that allow exactly its registered features now; the server works that out on each read and stores nothing. */
export type OrgTemplate = { id: string; name: string; description: string; permissions: string[]; version: number; updated_at: string
  organizations: { id: string; name: string; slug: string }[] }
export type OrgTemplateInput = { name: string; description: string; permissions: string[]; version: number }
export const orgTemplatesQuery = (userId: string) => queryOptions({
  queryKey: ["org-templates", userId],
  retry: false,
  staleTime: 0,
  queryFn: async ({ signal }) => (await json<{ items: OrgTemplate[] }>("/v1/engine/org-templates", { signal })).items,
})
/** New: the console makes the id (a uuid) and sends version 1; after that the current version plus 1. */
export const saveOrgTemplate = (id: string, body: OrgTemplateInput) =>
  json<{ id: string; version: number }>(`/v1/engine/org-templates/${id}`, { method: "PUT", body: JSON.stringify(body) })
export const deleteOrgTemplate = (id: string) => json(`/v1/engine/org-templates/${id}`, { method: "DELETE" })

/** Who uses an organization's apps and features: its roles, those of the organizations below it, and any subtree custom role
 *  from an ancestor above (`from_above`). `permissions` are the ones inside today's limit; `holders` are user ids, so a person
 *  with two roles counts once. `builtin` rows are the owners and the administrators of an organization, who hold everything
 *  allowed there. App roles (templates) are named only with auth:org:manage, and `app_roles_included` says whether they are. */
export type OrgUsageRole = { id: string; name: string; kind: "builtin" | "custom" | "template"; org_id: string; org_slug: string; org_name: string; from_above?: boolean; permissions: string[]; holders: string[] }
export type OrgUsage = { app_roles_included: boolean; roles: { total: number; items: OrgUsageRole[] } }
export const orgUsageQuery = (orgId: string, me: Me) => queryOptions({
  queryKey: ["org", orgId, "usage", me.user.id, me.orgRead === true, me.orgManage === true],
  enabled: me.orgRead === true,
  retry: false,
  staleTime: 0,
  gcTime: 0,
  queryFn: async ({ signal }) => json<OrgUsage>(`${path("orgs", orgId)}/usage`, { signal }),
})

/** After any change to an organization, its members or its roles: refetches every page's copy of them, and the shell's own
 *  view of who you are (a change can add you to an organization, or close one you are in). It does not wait for that view:
 *  `meAtom` is `waiting` until it is in, and whoever offers changes by it holds them back that long. Pass `false` for a
 *  change that cannot touch your own access. */
export function useRefreshAccess() {
  const cache = useQueryClient()
  const refreshMe = useAtomRefresh(meAtom), refreshLauncher = useAtomRefresh(myAppsAtom)
  return async (own = true) => {
    if (own) { refreshMe(); refreshLauncher() }
    // The directory first: a list read from it then joins that request.
    const keys = [["directory"], ["org"], ["app-overview"]]
    // A read that began before the change must not answer for after it.
    await Promise.all(keys.map((queryKey) => cache.cancelQueries({ queryKey })))
    // Copies no page is showing are dropped, so the next page cannot open on what was true before the change.
    for (const queryKey of keys) cache.removeQueries({ queryKey, type: "inactive" })
    // The copy on screen stays, but no longer says whether its organization is active: only a new answer does.
    // `undefined` leaves an entry alone; handing back the same data would clear the error of a failed read.
    if (own) cache.setQueriesData<{ eligible?: boolean }>({ queryKey: ["org"] }, (data) => data?.eligible === undefined ? undefined : { ...data, eligible: undefined })
    await Promise.all(keys.map((queryKey) => cache.invalidateQueries({ queryKey })))
  }
}
