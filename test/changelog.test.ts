import { expect, test } from "bun:test"
import { releases } from "../server/changelog.ts"

test("a release is read from a merge, a squash or a plain commit, and an empty log has none", () => {
  const log = [
    ["2026-12-22T10:24:33+07:00", "Merge pull request #122 from noovoleum/feat/x", "feat(console): add an approvals queue\n\nMore: text.\n"],
    ["2026-12-10T18:08:24+07:00", "fix(proofs): one spawn helper (#105)", "* fix: a commit inside\n"],
    ["2026-12-23T23:16:04+07:00", "Merge pull request #134 from noovoleum/feat/y", "Platform settings as its own area\n"],
    ["2026-11-18T23:12:00+07:00", "ui: TopBar contentClassName (#30)", ""],
    ["2026-11-17T09:00:00+07:00", "style(console): one set of spacing (#26)", ""],
    ["2026-11-02T17:15:00+07:00", "ci: a commit without a pull request", ""],
    ["2026-11-01T09:00:00+07:00", "constructor: a name every object inherits", ""],
  ].map((fields) => `\x1e${fields.join("\x1f")}\n`).join("")
  expect(releases(log).map((r) => [r.kind, r.title, r.pr])).toEqual([
    ["new", "add an approvals queue", 122],
    ["fixed", "one spawn helper", 105],
    ["changed", "Platform settings as its own area", 134],
    ["changed", "ui: TopBar contentClassName", 30],
    ["changed", "one set of spacing", 26],
    ["internal", "a commit without a pull request", null],
    ["changed", "constructor: a name every object inherits", null],
  ])
  expect(releases(log)[0]).toMatchObject({ at: "2026-12-22T10:24:33+07:00", url: "https://github.com/noovoleum/noovoleum-auth/pull/122" })
  expect(releases(log)[5]!.url).toBeNull()
  expect(releases("")).toEqual([])
})
