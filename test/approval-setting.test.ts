import { expect, test } from "bun:test"
import { applyChanges, decide, kindIn, type Choice, type SavedChoice } from "../shared/approval-setting.ts"

const row = (reads: boolean, tool: string, setting: Choice): SavedChoice => ({ tool, reads, setting })
/** Rows as a set keyed by group and tool: order does not matter, what they say does. */
const set = (rows: readonly SavedChoice[]) => Object.fromEntries(rows.map((r) => [`${r.reads ? "reads" : "changes"}|${r.tool}`, r.setting]))

test("applyChanges writes what saveSettings writes, one line of the rule each", () => {
  // A single action takes the choice in the group it is in, and drops its row in the other group (a tool that moved).
  expect(set(applyChanges([row(false, "", "block")], [{ tool: "close", reads: false, to: "allow" }]))).toEqual({ "changes|": "block", "changes|close": "allow" })
  expect(set(applyChanges([row(true, "close", "allow"), row(true, "", "block")], [{ tool: "close", reads: false, to: "ask" }]))).toEqual({ "reads|": "block", "changes|close": "ask" })
  // A group to ask or block drops its rule and its allows, takes the choice for its other single rows and stores its rule. The other group is untouched.
  expect(set(applyChanges([row(true, "", "ask"), row(true, "a", "allow"), row(true, "b", "block"), row(true, "c", "ask"), row(false, "d", "ask")],
    [{ tool: "", reads: true, to: "block" }]))).toEqual({ "reads|": "block", "reads|b": "block", "reads|c": "block", "changes|d": "ask" })
  // A group to allow lifts only what it names: its rule and its allows go, a row that asks or blocks stays unless `shown` names
  // it, and each name is written as an allow; a name written drops that action's single row in the other group.
  expect(set(applyChanges([row(true, "", "block"), row(true, "a", "block"), row(true, "b", "ask"), row(true, "d", "allow"), row(true, "e", "block"), row(false, "b", "block"), row(false, "c", "block")],
    [{ tool: "", reads: true, to: "allow", shown: ["a", "b"] }]))).toEqual({ "reads|a": "allow", "reads|b": "allow", "reads|e": "block", "changes|c": "block" })
  // Without `shown` (an older console restoring the defaults) the whole group goes.
  expect(set(applyChanges([row(true, "", "block"), row(true, "e", "block"), row(false, "c", "block")], [{ tool: "", reads: true, to: "allow" }])))
    .toEqual({ "changes|c": "block" })
  // In the order of the list: the second change sees the rows the first leaves. Both groups with a moved action, in both orders:
  // the last write owns the row.
  expect(set(applyChanges([row(false, "", "ask")], [{ tool: "a", reads: false, to: "allow" }, { tool: "b", reads: false, to: "block" }])))
    .toEqual({ "changes|": "ask", "changes|a": "allow", "changes|b": "block" })
  expect(set(applyChanges([row(true, "", "block")], [{ tool: "", reads: true, to: "allow", shown: ["close"] }, { tool: "close", reads: false, to: "block" }])))
    .toEqual({ "changes|close": "block" })
  expect(set(applyChanges([row(true, "", "block")], [{ tool: "close", reads: false, to: "block" }, { tool: "", reads: true, to: "allow", shown: ["close"] }])))
    .toEqual({ "reads|close": "allow" })
})

test("decide: a tool that changed groups keeps earlier restrictions but never earlier consent", () => {
  expect(decide([row(true, "close", "allow"), row(true, "", "block")], "close", "runs")).toBe("allow")
  expect(decide([row(true, "close", "ask")], "close", "runs")).toBe("ask")
  expect(decide([row(true, "close", "block")], "close", "runs")).toBe("block")
  expect(decide([row(true, "close", "allow")], "close", "runs")).toBe("allow")
  expect(decide([], "close", "runs")).toBe("allow")
  expect(decide([], "list", "reads")).toBe("allow")
  expect(decide([], "close", "asks")).toBe("ask")
  expect(decide([row(false, "close", "allow")], "close", "always")).toBe("ask")
})

test("P16: an action two connections see differently stands in both groups, each with its own decision", () => {
  const both = { kind: "runs" as const, kinds: ["reads", "runs"] as const }
  expect([kindIn(both, true), kindIn(both, false)]).toEqual(["reads", "runs"])
  expect([kindIn({ kind: "runs", kinds: ["reads", "always"] }, true), kindIn({ kind: "runs", kinds: ["reads", "always"] }, false)]).toEqual(["reads", "always"])
  expect([kindIn({ kind: "reads" }, true), kindIn({ kind: "reads" }, false)]).toEqual(["reads", null])
  expect([kindIn({ kind: "runs" }, true), kindIn({ kind: "runs" }, false)]).toEqual([null, "runs"])
  // The changes group takes the least strict kind seen: runs, else asks, else always.
  expect(kindIn({ kind: "runs", kinds: ["runs", "always"] }, false)).toBe("runs")
  expect(kindIn({ kind: "asks", kinds: ["asks", "always"] }, false)).toBe("asks")
  expect(kindIn({ kind: "runs", kinds: ["runs", "asks", "always"] }, false)).toBe("runs")
  // Blocking Changes decides there; the Reads group still allows what it decides for its own kind.
  expect(decide([row(false, "", "block")], "close", kindIn(both, true)!)).toBe("allow")
  expect(decide([row(false, "", "block")], "close", kindIn(both, false)!)).toBe("block")
  // A connection that always asks still asks whatever is stored: an allow for the runs connection is not a yes for it.
  expect(decide([], "close", kindIn({ kind: "runs", kinds: ["reads", "always"] }, false)!)).toBe("ask")
  expect(decide([row(false, "close", "allow")], "close", kindIn({ kind: "runs", kinds: ["runs", "always"] }, false)!)).toBe("allow")
  expect(decide([row(false, "close", "allow")], "close", "always")).toBe("ask")
  expect(decide([row(false, "close", "allow")], "close", kindIn({ kind: "asks", kinds: ["asks", "always"] }, false)!)).toBe("allow")
  // One single row in either group still holds both (P12 `prior`).
  expect(decide([row(false, "close", "block")], "close", "reads")).toBe("block")
})
