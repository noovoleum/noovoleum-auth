/** Platform roles are code constants: their exact permission strings, never organizationRole rows. */
export const ELEVATION_REQUEST = "auth:remote.elevation:request"
export const ELEVATION_DECIDE = "auth:remote.elevation:decide"
export const PLATFORM_ROLES: Record<string, string[]> = {
  platform_owner: [], // derived below; never maintain a second permission list
  platform_developer: ["auth:developer.docs:read", "auth:developer.design:read"],
  platform_admin: ["auth:platform:read", "auth:org:read", "auth:org:manage", "auth:org.ceiling:manage", "auth:user:read", "auth:user:manage", "auth:app:read", "auth:app:manage", "auth:session:read", "auth:session:revoke", "auth:audit:read"],
  platform_security: ["auth:platform:read", "auth:settings:read", "auth:settings:manage", "auth:system:read", "auth:system:manage", "auth:session:read", "auth:session:revoke", "auth:audit:read", "auth:audit:export", "auth:audit.pii:read"],
  platform_auditor: ["auth:platform:read", "auth:org:read", "auth:user:read", "auth:app:read", "auth:session:read", "auth:audit:read", "auth:settings:read", "auth:system:read"],
  platform_support: ["auth:user:read", "auth:org:read", "auth:invitation:resend", "auth:session:revoke"],
}
PLATFORM_ROLES.platform_owner = [...new Set(["auth:platform.staff:manage", ELEVATION_REQUEST, ELEVATION_DECIDE, ...Object.values(PLATFORM_ROLES).flat()])].sort()
/** Ordered for display. Counts and permission details always come from PLATFORM_ROLES. */
export const PLATFORM_DESCRIPTION: Record<string, string> = {
  platform_owner: "Everything, including changing instance owners.",
  platform_admin: "Manages organizations, their apps and features, users, applications and sessions. Reads the audit log, but can’t export it or change security settings.",
  platform_security: "Manages security settings, the system and sessions. Can read and export the audit log with personal data, but can’t create users or give roles.",
  platform_auditor: "Reads instance records and settings, excluding personal data in the audit log. Can’t change, test or retry anything.",
  platform_support: "Reads users and organizations, resends invitations and ends sessions. Can’t change roles or settings.",
  platform_developer: "Reads internal docs and the design system. Given on the user’s page, not on Instance admins.",
}

export const PLATFORM_RESOURCE: Record<string, string> = {
  "auth:platform": "Instance overview", "auth:platform.staff": "Instance admins", "auth:org": "Organizations",
  "auth:org.ceiling": "Apps and features", "auth:user": "Users", "auth:app": "Applications", "auth:session": "Sessions",
  "auth:settings": "Security settings", "auth:system": "System", "auth:audit": "Audit log", "auth:audit.pii": "Personal data in audit log",
  "auth:remote.elevation": "Elevation", "auth:invitation": "Invitations", "auth:developer.docs": "Internal docs", "auth:developer.design": "Design system",
}
