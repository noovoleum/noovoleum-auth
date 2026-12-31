import { tenantGrantable } from "../../../shared/grants.ts"
import type { PickerApp } from "./components/permission-picker"
import { allows } from "./data"
import type { Ceiling, Me } from "../../../shared/api.ts"

type Org = typeof Me.Type["orgs"][number]
// Older servers omit may. Only the original built-in administrators have a fallback.
export const may = (org: Org | undefined, permission: string) => !!org && !org.pinned && org.eligible !== false &&
  (org.may?.includes(permission) ?? org.role.split(",").some((r) => r === "owner" || r === "admin"))

export const tenantRoles = {
  owner: "Full control of this organization, with every app it has.",
  admin: "Manages members, roles and invitations, and can use every app the organization has.",
  member: "Organization membership alone gives no app permissions.",
}
export type BuiltIn = keyof typeof tenantRoles
export const holds = (roles: string, role: string) => role === "member" || roles.split(",").includes(role)

export const authRows = [
  { title: "Members", description: "Only an owner can make another owner.",
    actions: { "member:create": "Add", "member:update": "Change roles", "member:delete": "Remove" } },
  { title: "Roles", description: "Custom roles in this organization.",
    actions: { "ac:create": "Add", "ac:update": "Change", "ac:delete": "Remove" } },
  { title: "Organization details", description: "Name and picture. Only instance admins can change the address.",
    actions: { "organization:update": "Change" } },
  { title: "Single sign-on", description: "Whoever manages single sign-on decides which identity provider vouches for people who link it.",
    actions: { "sso:connection:read": "View", "sso:connection:manage": "Manage" } },
  { title: "Audit log", description: "Changes in this organization and its suborganizations.", actions: { "audit:read": "View" } },
] as const
export const authPermissions = authRows.flatMap((r) => Object.keys(r.actions))
export const localRight = (p: string) => authPermissions.includes(p) && !p.startsWith("sso:")
export const withinLimit = (limit: typeof Ceiling.Type, p: string) => localRight(p) || (allows(limit, p) && !limit.blocked?.includes(p))
export const tenantApps = (apps: readonly PickerApp[]) => apps.map((a) => ({ ...a,
  permissions: a.permissions.filter((p) => tenantGrantable(p) && !authPermissions.includes(p)),
})).filter((a) => a.permissions.length)
