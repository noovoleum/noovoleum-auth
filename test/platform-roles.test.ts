import { expect, test } from "bun:test"
import { PLATFORM_DESCRIPTION, PLATFORM_RESOURCE, PLATFORM_ROLES } from "../shared/platform-roles.ts"

test("the instance role guide covers each role and every permission it lists", () => {
  expect(Object.keys(PLATFORM_DESCRIPTION).sort()).toEqual(Object.keys(PLATFORM_ROLES).sort())
  expect(Object.entries(PLATFORM_ROLES).map(([role, grants]) => [role, grants.length])).toEqual([
    ["platform_owner", 23], ["platform_developer", 2], ["platform_admin", 11], ["platform_security", 10], ["platform_auditor", 8], ["platform_support", 4],
  ])
  const resources = Object.values(PLATFORM_ROLES).flat().map((p) => p.slice(0, p.lastIndexOf(":")))
  expect([...new Set(resources)].sort()).toEqual(Object.keys(PLATFORM_RESOURCE).sort())
})
