// Which permissions may be granted where. Shared, so the console never offers what the server refuses.

/** Deferred application approval workflows: no tenant role/template implicitly enables these writes. */
export const approvalOwnedWrite = (p: string) => /:(?:[^:]*\.)?(?:stations?|pric(?:e|es|ing))(?:\.[^:]*)?:/.test(p) && !/:(read|list|view)$/.test(p)

/** The most permissions one template holds. */
export const TEMPLATE_MAX = 512

/** What an organization other than the platform one can grant at all: nothing of Auth's own, no deferred write. */
export const tenantGrantable = (p: string) => !/^(auth|platform|system):/.test(p) && !approvalOwnedWrite(p)

/** What a template may grant in the platform org (CONTRACT §3.5): app permissions only. Auth administration, `sso:` (sign-in
 *  connections) included, comes from platform roles alone. */
export const platformOrgGrantable = (p: string) => !/^(auth|platform|system|sso):/.test(p) && !approvalOwnedWrite(p)

/** What an agent can ask to change in Auth itself (server/admin-tools.ts). The approval page explains each one. */
export type AdminChange = "app_register" | "app_change" | "app_disable" | "allowed_permissions_change" | "app_role_save" | "member_add" | "member_app_roles_change"
