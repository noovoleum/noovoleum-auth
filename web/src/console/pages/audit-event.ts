import type { AuditEntry } from "../../../../shared/api.ts"

export type Event = typeof AuditEntry.Type
export const fieldsOf = (row: Event): Record<string, unknown> =>
  row.detail && typeof row.detail === "object" && !Array.isArray(row.detail) ? row.detail as Record<string, unknown> : {}
const text = (value: unknown) => typeof value === "string" ? value : ""
const added = (value: unknown) => Array.isArray(value) && value.some((v) => text(v).trim())
const levels = ["member", "admin", "owner"]

// Only a delta proves a grant. A role's new permission list alone says nothing about its old one.
export function tagFor(row: Event) {
  const { what } = row, d = fieldsOf(row)
  const before = levels.indexOf(text(d.previousRole)), after = levels.indexOf(text(d.role))
  if (what === "member.add" || what === "permission.added" ||
    (what === "member.role" && before >= 0 && after > before) ||
    (what === "member.app_roles" && added(d.added)) ||
    (what === "role.create" && d.permission && typeof d.permission === "object" && Object.values(d.permission).some(added)) ||
    (["staff.roles", "platform.elevation.approved", "platform.elevation.self_approved"].includes(what) &&
      Array.isArray(d.previousRoles) && Array.isArray(d.roles) && added(d.roles.filter((r) => !(d.previousRoles as unknown[]).includes(r))))) return "Gives access"
  if (what === "mcp.refused") return "Blocked"
  if (["mcp.call", "mcp.proposed", "mcp.approved", "mcp.outcome", "mcp.actions_read"].includes(what) || d.mcpTool) return "Agent"
}

// The strings describe the event, not its effect on anyone's effective permissions.
const actions: Record<string, string> = {
  boot: "started the service", "bootstrap-owner": "set up the first owner",
  ceiling: "changed apps and features",
  "org_template.create": "created an organization template", "org_template.update": "changed an organization template", "org_template.delete": "deleted an organization template",
  "org.created": "created an organization", "org.status.changed": "changed organization status",
  "org.reparented": "moved an organization", "org.deleted": "deleted an organization", "org.restored": "restored an organization",
  "organization.status": "changed organization status", "organization.rename": "renamed an organization",
  "role.create": "created role", "role.update": "changed role", "role.changed": "changed a role",
  "permission.updated": "updated a permission", "permission.added": "added a permission", "permission.removed": "removed a permission",
  "member.add": "added", "member.remove": "removed", "member.role": "changed the role of", "member.app_roles": "changed app roles for",
  "invitation.create": "invited", "member.invited": "invited", "invitation.cancel": "cancelled an invitation",
  "staff.roles": "changed instance roles for", "confirmation.used": "confirmed identity",
  "user.created": "created a user account", "user.suspended": "suspended a user account", "user.reactivated": "reactivated a user account",
  "user.deleted": "deleted a user account", "user.restored": "restored a user account", "user.username_changed": "changed a username",
  "pin.set": "set a PIN", "pin.reset": "reset a PIN", "pin.locked": "recorded a locked PIN",
  "authenticator.added": "added an authenticator", "code.sent": "sent a code", "auth.login.failed": "failed to sign in",
  "session.end_requested": "requested a session end", "session.ended": "ended a session", "session.end_failed": "failed to end a session",
  "oauth.consent.granted": "granted OAuth consent", "settings.updated": "updated settings",
  register: "registered app permissions", "app.created": "registered an app", "app.registered": "registered an app",
  "app.merged": "merged an app", "launch.updated": "updated launch settings", "app.audience": "changed the app audience",
  "app.directory": "changed the app directory listing", "app.mcp_url": "changed an app’s MCP address",
  "app.name_changed": "changed an app’s name", "app.icon_changed": "changed an app’s icon", "app.enabled": "enabled an app", "app.disabled": "disabled an app",
  "app.custom_permissions": "changed custom permissions", "registry.pull": "fetched a permission list",
  "registry.pull_error": "failed to fetch a permission list", "registry.apply": "applied a permission list",
  "mcp.connected": "connected an agent", "mcp.disconnected": "disconnected an agent", "mcp.refused": "was refused an agent request",
  "mcp.script": "requested an agent script", "mcp.call": "attempted an agent action", "mcp.proposed": "requested approval", "mcp.approved": "approved an agent request",
  "mcp.denied": "denied an agent request", "mcp.expired": "recorded an expired agent request", "mcp.cancelled": "cancelled an agent request",
  "mcp.outcome": "recorded an agent result", "mcp.ask_changed": "changed an approval setting", "mcp.actions_read": "looked up app actions",
  "audit.exported": "exported audit events", "audit.pii_erased": "recorded a personal data erasure", "audit.split": "separated personal data from audit events",
  "audit.unknown": "recorded an unknown event", "sink.reconciled": "reconciled an event destination", "security.alert": "raised a security alert",
  "key_rotation.requested": "requested a key rotation", "key_rotation.completed": "rotated a key", "key_rotation.failed": "failed to rotate a key",
  "sso.connection.created": "created a sign-in connection", "sso.connection.updated": "updated a sign-in connection",
  "sso.connection.challenge": "requested domain verification", "sso.connection.verified": "verified a domain",
  "sso.connection.deleted": "deleted a sign-in connection", "sso.connection.linked": "linked a sign-in account",
  "platform.elevation.requested": "requested access", "platform.elevation.approved": "approved an access request",
  "platform.elevation.self_approved": "approved an access request (Self Approved)", "platform.elevation.denied": "denied an access request",
  "platform.elevation.cancelled": "cancelled an access request", "platform.elevation.expired": "recorded an expired access request",
}

export function describeEvent(row: Event) {
  const { what } = row, d = fieldsOf(row)
  if (what === "member.remove" && d.via === "leave") return { actor: row.actorName === "Someone outside this organization" ? "A former member" : row.actorName || row.actor, action: "left the organization", target: "", suffix: "" }
  if (what === "member.add" && d.via === "invitation") return { actor: row.actorName || row.actor, action: "accepted an invitation", target: "", suffix: "" }
  const action = Object.hasOwn(actions, what) ? actions[what]! : what.split(/[.:_-]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")
  const person = row.personName || text(d.userId) || row.personEmail || (what === "invitation.create" ? text(d.email) : "")
  const target = what === "role.create" || what === "role.update" ? text(d.role)
    : ["member.add", "member.remove", "member.role", "member.app_roles", "staff.roles", "member.invited", "invitation.create"].includes(what) ? person || "someone"
    : text(d.operation) || text(d.app)
  const role = what === "member.role" && text(d.role) ? ` to ${d.role}` : ""
  const via = text(d.mcpClientName) || text(d.mcpClient)
  return { actor: row.actorName || row.actor, action, target, suffix: role + (via ? ` via ${via}` : "") }
}
