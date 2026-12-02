import { expect, test } from "bun:test"
import { auditCsv, maskPii } from "../server/audit-log.ts"

const forms: Array<[string, string]> = [
  ["zone fe80::1%eth0", "zone fe80::x"],
  ["mapped ::ffff:1.2.3.4", "mapped ::x"],
  ["compact ip:2001:db8::1", "compact ip:2001::x"],
  ["bracket [2001:db8::abcd]", "bracket 2001::x"],
  ['quoted "devi+test"@nusantara.example', 'quoted "***@nusantara.example'],
]

test("audit PII masker covers IP and email forms in values, arrays and keys", () => {
  for (const [raw, masked] of forms) {
    expect(maskPii(raw)).toBe(masked)
    expect(maskPii({ nested: [raw] })).toEqual({ nested: [masked] })
    expect(maskPii({ [raw]: "x" })).toEqual({ [masked]: "x" })
  }
})

test("audit PII masker does not overwrite colliding masked object keys", () => {
  expect(maskPii({ "devi@nusantara.example": 1, "dana@nusantara.example": 2 })).toEqual({
    "d***@nusantara.example": 1,
    "d***@nusantara.example#2": 2,
  })
})

test("CSV export uses the same masker", () => {
  const csv = auditCsv([{ id: "1", at: "2026-10-15T10:00:00.000000Z", actor: "user:raisal", what: "member.role", detail: { note: "ip:2001:db8::1" } }], false)
  expect(csv).toContain("ip:2001::x")
  expect(csv).not.toContain("2001:db8")
})
