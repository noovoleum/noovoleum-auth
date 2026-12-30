// What a person's saved choices mean for one action (contract/designs/mcp-gateway.md, P11 to P13). Shared, so the approval page
// shows exactly what the server decides, also for an action that moved from one group to the other.

/** The three choices a person has for an action or a group. */
export type Choice = "allow" | "ask" | "block"

/** Rule 9, the strictest first: always asks; the person decides, and it asks or runs unless they say otherwise; only reads. */
export type Asks = "always" | "asks" | "runs" | "reads"

/** One stored row: an empty tool names the whole group. */
export type SavedChoice = { tool: string; reads: boolean; setting: Choice }

/** P12. A tool that changed groups keeps earlier restrictions but never earlier consent. */
export function decide(rows: readonly SavedChoice[], tool: string, kind: Asks): Choice {
  const reads = kind === "reads"
  const own = rows.find((r) => r.reads === reads && r.tool === tool) ?? rows.find((r) => r.reads === reads && !r.tool)
  const prior = rows.find((r) => r.reads !== reads && r.tool === tool)?.setting
  const choice = own?.setting ?? (kind === "asks" ? "ask" : "allow")
  if (prior === "block" || choice === "block") return "block"
  return kind === "always" || prior === "ask" ? "ask" : choice
}
