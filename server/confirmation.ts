// All writes under /v1, plus the sign-in method routes and the link callback.
// "own" has a separate protocol (never a browser session grant); "session" keeps the
// existing route guard. "plain" uses the same locked check as a confirmed action.
type Rule = "own" | "session" | "plain" | "window" | "fresh"
type Fields = Record<string, unknown>
type Row = { operation: string; rule: Rule; when?: (body: Fields, locked?: boolean) => boolean }
const only = (b: Fields, ...free: string[]) => Object.keys(b).every((key) => key === "method" || key === "code" || free.includes(key))
export const confirmationRoutes: Row[] = [
  { operation: "PUT /v1/apps/:app", rule: "own" },
  { operation: "POST /v1/audit/export", rule: "window" },
  { operation: "POST /v1/decisions", rule: "own" },
  { operation: "PATCH /v1/engine/apps/:app", rule: "plain", when: (b) => ("display_name" in b || b.disabled === true) && only(b, "display_name", "disabled") && (!("disabled" in b) || b.disabled === true) },
  { operation: "PATCH /v1/engine/apps/:app", rule: "window" },
  { operation: "POST /v1/engine/apps/:app", rule: "window" },
  { operation: "POST /v1/engine/apps/:app/agent-clients", rule: "window" },
  { operation: "PATCH /v1/engine/apps/:app/agent-clients/:clientId", rule: "plain", when: (b) => only(b, "name") },
  { operation: "PATCH /v1/engine/apps/:app/agent-clients/:clientId", rule: "window" },
  { operation: "POST /v1/engine/apps/:app/agent-clients/:clientId/disable", rule: "session" },
  { operation: "PUT /v1/engine/apps/:app/custom-permissions", rule: "session" },
  { operation: "DELETE /v1/engine/apps/:app/icon", rule: "session" },
  { operation: "PUT /v1/engine/apps/:app/icon", rule: "session" },
  { operation: "POST /v1/engine/apps/:app/pull", rule: "session" },
  { operation: "POST /v1/engine/apps/:app/pull/apply", rule: "session" },
  { operation: "POST /v1/engine/apps/:app/revoke-old", rule: "window" },
  { operation: "POST /v1/engine/apps/:app/rotate-secret", rule: "window" },
  { operation: "POST /v1/engine/authorization", rule: "own" },
  { operation: "POST /v1/engine/elevation-requests", rule: "plain", when: (b) => Array.isArray(b.roles) && !b.roles.includes("platform_owner") },
  { operation: "POST /v1/engine/elevation-requests", rule: "window" },
  { operation: "POST /v1/engine/elevation-requests/:id/approve", rule: "window" },
  { operation: "POST /v1/engine/elevation-requests/:id/cancel", rule: "session" },
  { operation: "POST /v1/engine/elevation-requests/:id/deny", rule: "session" },
  { operation: "PATCH /v1/engine/me", rule: "session" },
  { operation: "DELETE /v1/engine/me/avatar", rule: "session" },
  { operation: "PUT /v1/engine/me/avatar", rule: "session" },
  { operation: "POST /v1/engine/me/sessions/:id/end", rule: "plain" },
  { operation: "POST /v1/engine/orgs", rule: "session" },
  { operation: "PATCH /v1/engine/orgs/:id", rule: "plain", when: (b) => b.status !== "active" },
  { operation: "PATCH /v1/engine/orgs/:id", rule: "window" },
  { operation: "DELETE /v1/engine/orgs/:id/avatar", rule: "session" },
  { operation: "PUT /v1/engine/orgs/:id/avatar", rule: "session" },
  { operation: "POST /v1/engine/orgs/:id/delete", rule: "window" },
  { operation: "POST /v1/engine/orgs/:id/reparent", rule: "window" },
  { operation: "POST /v1/engine/orgs/:id/restore", rule: "window" },
  { operation: "POST /v1/engine/orgs/:org/members", rule: "session" },
  { operation: "DELETE /v1/engine/orgs/:org/members/:member", rule: "session" },
  { operation: "PATCH /v1/engine/orgs/:org/members/:member", rule: "session" },
  { operation: "PATCH /v1/engine/orgs/:org/members/:member/roles", rule: "session" },
  { operation: "DELETE /v1/engine/orgs/:org/roles/:role", rule: "session" },
  { operation: "PUT /v1/engine/orgs/:org/roles/:role", rule: "session" },
  { operation: "DELETE /v1/engine/orgs/:org/templates/:id", rule: "session" },
  { operation: "PUT /v1/engine/orgs/:org/templates/:id", rule: "session" },
  { operation: "DELETE /v1/engine/orgs/:org/templates/:id/members/:member", rule: "session" },
  { operation: "PUT /v1/engine/orgs/:org/templates/:id/members/:member", rule: "session" },
  { operation: "PUT /v1/engine/org-templates/:id", rule: "session" },
  { operation: "DELETE /v1/engine/org-templates/:id", rule: "session" },
  { operation: "POST /v1/engine/sessions/:sid/end", rule: "plain" },
  { operation: "PATCH /v1/engine/settings", rule: "window" },
  { operation: "POST /v1/engine/sso/connections", rule: "window" },
  { operation: "POST /v1/engine/sso/connections/:providerId", rule: "window" },
  { operation: "POST /v1/engine/sso/connections/:providerId/challenge", rule: "window" },
  { operation: "POST /v1/engine/sso/connections/:providerId/delete", rule: "window" },
  { operation: "POST /v1/engine/sso/connections/:providerId/verify", rule: "window" },
  { operation: "POST /v1/engine/sso/link", rule: "session" },
  { operation: "PATCH /v1/engine/staff/:id", rule: "window" },
  { operation: "POST /v1/engine/system/key-rotation-requests", rule: "window" },
  { operation: "POST /v1/engine/users", rule: "window" },
  { operation: "PATCH /v1/engine/users/:id", rule: "plain", when: (b) => b.suspended === true },
  { operation: "PATCH /v1/engine/users/:id", rule: "window" },
  { operation: "POST /v1/engine/users/:id/delete", rule: "window" },
  { operation: "PATCH /v1/engine/users/:id/developer", rule: "window" },
  { operation: "POST /v1/engine/users/:id/restore", rule: "window" },
  { operation: "POST /v1/engine/users/:id/sessions/:sid", rule: "plain" },
  { operation: "POST /v1/mcp/asks/:app", rule: "session" },
  { operation: "PUT /v1/mcp/asks/:app", rule: "plain", when: (_, locked) => locked === false },
  { operation: "PUT /v1/mcp/asks/:app", rule: "window" },
  { operation: "POST /v1/mcp/limits/:orgId/:app", rule: "session" },
  { operation: "PUT /v1/mcp/limits/:orgId/:app", rule: "plain", when: (_, locked) => locked === false },
  { operation: "PUT /v1/mcp/limits/:orgId/:app", rule: "window" },
  { operation: "POST /v1/mcp/connections", rule: "window" },
  { operation: "DELETE /v1/mcp/connections/:id", rule: "session" },
  { operation: "POST /v1/mcp/proposals/:id", rule: "session", when: (b) => b.decision === "deny" },
  { operation: "POST /v1/mcp/proposals/:id", rule: "plain", when: (b, locked) => locked === false && b.remember === undefined },
  { operation: "POST /v1/mcp/proposals/:id", rule: "window" },
  { operation: "POST /v1/orgs/:orgId/audit/export", rule: "window" },
  { operation: "PUT /v1/orgs/:orgId/ceiling", rule: "session" },
  { operation: "POST /v1/sessions/:sid/end", rule: "own" },
  { operation: "POST /v1/setup", rule: "own" },
  { operation: "POST /v1/setup/check", rule: "own" },
  { operation: "POST /v1/step-up/email-code", rule: "session" },
  { operation: "POST /v1/step-up/passkey", rule: "session" },
  { operation: "POST /v1/step-up/pin", rule: "fresh" },
  { operation: "GET /v1/engine/sso/link/callback", rule: "session" },
  { operation: "GET /api/auth/passkey/generate-register-options", rule: "fresh" },
  { operation: "POST /api/auth/passkey/verify-registration", rule: "fresh" },
  { operation: "POST /api/auth/passkey/delete-passkey", rule: "fresh" },
  { operation: "POST /api/auth/two-factor/enable", rule: "fresh" },
  { operation: "POST /api/auth/two-factor/verify-totp", rule: "fresh" },
]

const patterns = confirmationRoutes.map((row) => {
  const [method, path] = row.operation.split(" ")
  return { row, method, parts: path!.slice(1).split("/") }
})

/** Decode once per segment, as in engine(). A separator inside a parameter never selects another handler. */
export function confirmationRoute(method: string, path: string, body: Fields = {}, locked?: boolean) {
  let parts: string[]
  try { parts = path.slice(1).split("/").map(decodeURIComponent) } catch { return }
  if (parts.some((p) => !p || p === "." || p === ".." || /[\\/;\0]/.test(p))) return
  return patterns.find((p) => p.method === method && p.parts.length === parts.length
    && p.parts.every((key, i) => key.startsWith(":") || key === parts[i]) && (!p.row.when || p.row.when(body, locked)))?.row
}
