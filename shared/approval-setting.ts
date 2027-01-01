// What a person's saved choices mean for one action (contract/designs/mcp-gateway.md, P11 to P13). Shared, so the approval page
// shows exactly what the server decides and what a save does, also for an action that moved from one group to the other.

/** The three choices a person has for an action or a group. */
export type Choice = "allow" | "ask" | "block"

/** Rule 9, the strictest first: always asks; the person decides, and it asks or runs unless they say otherwise; only reads. */
export type Asks = "always" | "asks" | "runs" | "reads"

/** One stored row: an empty tool names the whole group. */
export type SavedChoice = { tool: string; reads: boolean; setting: Choice }

/** A choice for one action (a tool) or one group (an empty tool): what it becomes, and for a group set to allow the names it covers. */
export type ChoiceChange = { tool: string; reads: boolean; to: Choice; shown?: string[] }

/** One choice as the page sends it and the server takes it: `from` is the stored row (null for none). Only for a group set to allow:
 *  `shown`, what it allows, and `always`, what the page showed beside it that always asks and is never allowed by it. */
export type SettingChange = ChoiceChange & { from: Choice | null; always?: string[] }

/** P16: an action's joined kind, and when two connections saw it differently, every kind seen. */
export type SeenKind = { kind: Asks; kinds?: readonly Asks[] }

/** P16. The kind an action has in one group, or null when it was not seen there: one connection that reads it and another that
 *  changes it puts it in both groups. In the changes group the least strict kind wins: runs if one connection runs it, else asks
 *  if one asks, else always. The page never shows more asking than there is, and a connection that always asks still asks
 *  whatever is stored (decide keeps it asking). */
export function kindIn(t: SeenKind, reads: boolean): Asks | null {
  const kinds = t.kinds?.length ? t.kinds : [t.kind]
  if (reads) return kinds.includes("reads") ? "reads" : null
  const rest = kinds.filter((k) => k !== "reads")
  if (!rest.length) return null
  return rest.includes("runs") ? "runs" : rest.includes("asks") ? "asks" : "always"
}

/** P12. A tool that changed groups keeps earlier restrictions but never earlier consent. */
export function decide(rows: readonly SavedChoice[], tool: string, kind: Asks): Choice {
  const reads = kind === "reads"
  const own = rows.find((r) => r.reads === reads && r.tool === tool) ?? rows.find((r) => r.reads === reads && !r.tool)
  const prior = rows.find((r) => r.reads !== reads && r.tool === tool)?.setting
  const choice = own?.setting ?? (kind === "asks" ? "ask" : "allow")
  if (prior === "block" || choice === "block") return "block"
  return kind === "always" || prior === "ask" ? "ask" : choice
}

/** The rows these changes leave, in the order of the list: what `saveSettings` in server/mcp-ask.ts writes, without the time `at`.
 *  A group to ask or block drops its rule and its allows, takes the choice for its other single rows and stores its rule; a group
 *  to allow lifts only what it names: its rule and its allows go, a row that asks or blocks stays unless `shown` names it, and
 *  each name in `shown` is written as an allow; without `shown` (an older console) the whole group goes. Any name written drops
 *  that action's single row in the other group. */
export function applyChanges(rows: readonly SavedChoice[], changes: readonly ChoiceChange[], organization = false): SavedChoice[] {
  let out = rows.map((r) => ({ ...r }))
  for (const { tool, reads, to, shown } of changes) {
    // An organization never grants consent. Allow removes the limit, except under a group where it names an exception.
    if (organization && to === "allow") {
      if (!tool) out = out.filter((r) => r.reads !== reads)
      else {
        out = out.filter((r) => r.tool !== tool)
        if (out.some((r) => r.reads === reads && !r.tool)) out.push({ tool, reads, setting: to })
      }
    } else if (!tool && to === "allow") {
      const names = shown ?? []
      out = [...out.filter((r) => r.reads !== reads ? !(r.tool && names.includes(r.tool))
        : shown !== undefined && !!r.tool && r.setting !== "allow" && !names.includes(r.tool)), ...names.map((name) => ({ tool: name, reads, setting: to }))]
    } else if (!tool) {
      out = [...out.filter((r) => r.reads !== reads), { tool: "", reads, setting: to },
        ...out.filter((r) => r.reads === reads && r.tool && r.setting !== "allow").map((r) => ({ ...r, setting: to }))]
    } else {
      out = [...out.filter((r) => r.tool !== tool), { tool, reads, setting: to }]
    }
  }
  return out
}

/** P21. One organization's limit as the personal side sees it: the setting for the action and which of the person's
 *  organizations here it covers. A limit on a parent organization covers the organizations below it on the person's paths. */
export type LimitRule = { id: string; setting: Choice; covers: readonly string[] }

/** P21, one rule for the gate and the page: the organizations no block covers stay; none left is a block; an ask that covers a
 *  kept organization needs approval; a block beside a kept one is only a note on the page. `own` is the person's own choice. */
export function personalAnswer(orgs: readonly string[], limits: readonly LimitRule[], own: Choice): { choice: Choice; kept: string[]; asks: string[] } {
  const blocked = limits.filter((l) => l.setting === "block")
  const kept = orgs.filter((id) => !blocked.some((l) => l.covers.includes(id)))
  const asks = limits.filter((l) => l.setting === "ask" && l.covers.some((id) => kept.includes(id))).map((l) => l.id)
  const choice: Choice = own === "block" || !kept.length ? "block" : asks.length ? "ask" : own
  return { choice, kept, asks }
}

/** P20: why "Members choose" for a single action on the Organization side is disabled, if at all. Without a stored group rule
 *  it is always possible: it removes a limit or a draft and needs no list from the app. */
export function orgAllowReason(hasGroup: boolean, answered: boolean, named: boolean, name: string): string | null {
  if (!hasGroup) return null
  if (!answered) return `Connect an agent to ${name} to make this exception`
  if (!named) return `${name} no longer offers this action`
  return null
}
