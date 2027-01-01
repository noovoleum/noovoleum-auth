import { expect, test } from "bun:test"
import { auditActorError, auditCsv, auditFilters, auditReceipt, maskPii, OUTSIDE_ORGANIZATION, presentAudit, selectAuditExport, selectAuditPage } from "../server/audit-log.ts"
import { describeEvent, tagFor } from "../web/src/console/pages/audit-event.ts"
import { auditEvents, eraseAuditPii, eraseAuditPiiByEmail, writeAudit, type AuditEvent } from "../server/audit-write.ts"
import type { Reader } from "../server/db.ts"

const event = (what: string, detail: unknown = {}) => ({ at: "", what, detail, actor: "user:example", type: what, subject: "", class: "audit" })

test("each audit writer event has words; unknown names keep the readable fallback", () => {
  for (const what of [...auditEvents, "app.name_changed", "app.icon_changed", "app.enabled", "app.disabled"]) {
    expect(describeEvent(event(what)).action).toMatch(/^[a-z]/)
  }
  expect(describeEvent(event("member.add", { via: "invitation" })).action).toBe("accepted an invitation")
  expect(describeEvent(event("member.remove", { via: "leave" })).action).toBe("left the organization")
  expect(describeEvent({ ...event("member.remove", { via: "leave" }), actorName: OUTSIDE_ORGANIZATION }).actor).toBe("A former member")
  expect(describeEvent(event("other.new_event")).action).toBe("Other New Event")
  expect(describeEvent(event("member.role", { userId: "id", name: "Private", role: "admin" }))).toMatchObject({ actor: "user:example", target: "id", suffix: " to admin" })
})

test("only a recorded grant gets the access tag; refused calls take precedence over agent attribution", () => {
  for (const row of [event("member.add"), event("permission.added"), event("member.app_roles", { added: ["editor"] }),
    event("role.create", { permission: { records: ["read"] } }),
    event("member.role", { previousRole: "member", role: "admin" }), event("staff.roles", { previousRoles: [], roles: ["auditor"] })]) {
    expect(tagFor(row)).toBe("Gives access")
  }
  for (const row of [event("member.remove"), event("invitation.create"), event("role.create", { permission: {} }),
    event("role.update", { permission: { records: ["read"] } }), event("member.app_roles", { added: [], removed: ["editor"] }),
    event("member.role", { role: "owner" }), event("member.role", { previousRole: "custom", role: "admin" }),
    event("member.role", { previousRole: "owner", role: "admin" }), event("staff.roles", { previousRoles: ["auditor"], roles: ["auditor"] })]) {
    expect(tagFor(row)).toBeUndefined()
  }
  expect(tagFor(event("mcp.refused", { mcpTool: "example" }))).toBe("Blocked")
  expect(tagFor(event("mcp.call", { status: "started" }))).toBe("Agent")
  // An approved change an agent made carries its tool, whatever the event is called.
  expect(tagFor(event("member.role", { previousRole: "owner", role: "admin", mcpTool: "example" }))).toBe("Agent")
  expect(tagFor(event("other.new_event", { mcpTool: "example" }))).toBe("Agent")
})

test("audit groups reject unknown keys and select exact evidence names", async () => {
  for (const group of ["", "constructor", "other"]) expect(() => auditFilters({ group })).toThrow()
  for (const [group, name] of Object.entries({ people: "member.add", roles: "role.update", agents: "mcp.call", settings: "ceiling" })) {
    let names: unknown
    const db: Reader = { query: async (_, args) => { names = args?.[0]; return { rows: [], rowCount: 0 } } }
    await selectAuditPage(db, auditFilters({ group }))
    expect(names).toContain(name)
    if (group === "agents") expect(names).toContain("mcp.script")
  }
})

test("every audit writer event is in one group, or named here as only under All", async () => {
  const grouped: string[] = []
  const db: Reader = { query: async (_, args) => { grouped.push(...args![0] as string[]); return { rows: [], rowCount: 0 } } }
  for (const group of ["people", "roles", "agents", "settings"]) await selectAuditPage(db, auditFilters({ group }))
  expect(new Set(grouped).size).toBe(grouped.length)
  expect(auditEvents.filter((what) => !grouped.includes(what)).sort())
    .toEqual(["audit.exported", "audit.pii_erased", "audit.split", "boot", "security.alert", "sink.reconciled"])
})

test("audit export keeps the group but not the page cursor or member joins", async () => {
  const filters = { ...auditFilters({ group: "roles" }), before: { at: "2026-10-15T00:00:00Z", id: "2" } }
  const calls: { sql: string; args: unknown[] }[] = []
  const db: Reader = { query: async (sql, args = []) => { calls.push({ sql, args }); return { rows: [], rowCount: 0 } } }
  await selectAuditPage(db, filters, "one", "organization")
  await selectAuditExport(db, filters, "one", "none")
  expect(calls[0]!.args).toContain(filters.before.at)
  expect(calls[1]!.args).not.toContain(filters.before.at)
  expect(calls[1]!.args[1]).toContain("role.create")
  expect(calls[1]!.sql).not.toContain("join member")
  expect(auditReceipt(filters, "one", 2)).toMatchObject({ groupSet: true })
  expect(auditReceipt(filters, "one", 2)).not.toHaveProperty("group")
})

test("audit page keeps a filterable ID beside a masked address", () => {
  const row = { ...event("member.add"), id: "1", actor: "devi@example.test", actor_id: "user:devi" }
  expect(presentAudit(row, "none")).toMatchObject({ actor: "d***@example.test", actorId: "user:devi" })
  expect(presentAudit({ ...row, actor_id: "user:devi@example.test" }, "none")).not.toHaveProperty("actorId")
})

test("audit writer drops unknown fields and keeps no detail or name of an unknown event", async () => {
  const calls: unknown[][] = []
  const db: Reader = { query: async (sql, values = []) => { if (sql.includes("insert into acl_audit")) calls.push(values); return { rows: [], rowCount: 0 } } }
  await writeAudit(db, "user:one", "member.role", {
    userId: "two", orgId: "nusantara", role: "owner", previousRole: "member", email: "devi@nusantara.test",
    password: "never-store-this", token: "never-store-this", name: "not-an-allowed-field-for-this-event",
  })
  expect(calls).toEqual([[
    JSON.stringify([{ slot: "detail", pii: { email: "devi@nusantara.test" }, user_id: "two" }]),
    "user:one", "member.role", JSON.stringify({ orgId: "nusantara", userId: "two", role: "owner", previousRole: "member" }), null,
    true, "org.member.role_changed", "org:nusantara", ["nusantara"],
    JSON.stringify({ org_id: "nusantara", user_id: "two", role: "owner", previous_role: "member" }),
  ]])
  const unknown = "unknown-devi@nusantara.test" as AuditEvent
  await writeAudit(db, "user:one", unknown, { email: "devi@nusantara.test" })
  expect(calls[1]).toEqual(["[]", "user:one", "audit.unknown", "{}", null, true, "audit.unknown", "system:auth", [], "{}"])
})

const forms: Array<[string, string]> = [
  ["zone fe80::1%eth0", "zone fe80:x%eth0"],
  ["mapped ::ffff:1.2.3.4", "mapped :x"],
  ["compact ip:2001:db8::1", "compact ip:2001:x"],
  ["bracket [2001:db8::abcd]:443", "bracket [2001:x]:443"],
  ["sentence from fe80::1.", "sentence from fe80:x."],
  ["addr:::1", "addr:x"],
  ["prefixed ip:fe80::1", "prefixed ip:fe80:x"],
  ["trailing peer:2001:db8:::", "trailing peer:2001:x"],
  ["v4 (10.0.0.1)", "v4 (10.0.0.x)"],
  ["port peer_203.0.113.45:443", "port peer_203.0.113.x:443"],
  ["glued ip1.2.3.4", "glued ip1.2.3.x"],
  ["many a@x.io,b@y.io", "many a***@x.io,b***@y.io"],
  ["angle Name <a@x.io>", "angle Name <a***@x.io>"],
  ["literal john@[192.0.2.7]", "literal j***@[192.0.2.x]"],
  ['quoted "devi+test"@nusantara.example', 'quoted "***@nusantara.example'],
  ["star alice*smith@example.com", "star a***@example.com"],
  ["star-only *@example.com", "star-only ****@example.com"],
  ["stars ***@example.com", "stars ****@example.com"],
  ["lookalike b***@example.com", "lookalike b***@example.com"],
  // A quote left open in a local part: the address cannot be bounded, so nothing of the value is shown.
  ['quoted-space "john doe"@x.io', "[redacted]"],
  ["single-quoted-space 'john doe'@x.io", "[redacted]"],
  ['quoted-at "john doe@support"@example.com', "[redacted]"],
  ["apostrophe alice.family'lastname@example.com", "[redacted]"],
  ['escaped-quote "john doe\\"x"@example.com', "[redacted]"],
  ["unicode user@münchen.de", "unicode u***@münchen.de"],
  ["combining user@mu\u0308nchen.de", "combining u***@mu\u0308nchen.de"],
  ["zero-width user@ex\u200bample.com", "zero-width u***@ex\u200bample.com"],
  ["sentence mail devi@x.io.", "sentence mail d***@x.io."],
  ["unicode-local ä.b@x.io", "unicode-local ä***@x.io"],
  ["overlap 1.2.3.4.25", "overlap 1.2.3.x"],
  ["chain 1.2.3.4.5.6.7.8", "chain 1.2.3.x"],
  ["glued-mail alice@x.io:owner=bob@y.io", "[redacted]"],
  ["bom user@ex\ufeffample.com", "bom u***@ex\ufeffample.com"],
  ["ideographic user@example\u3002com", "ideographic u***@example\u3002com"],
  ["dotless ops@localhost", "dotless o***@localhost"],
  ["long " + "a".repeat(16_384), "[redacted]"],
  // No masked form is itself an address: a kept group plus "::" would be one (R-pr70-r5).
  ["compressed 2001::", "compressed 2001:x"],
  ["bare ::", "bare :x"],
  ["loopback ::1", "loopback :x"],
  ["hash 3f2a9c0d1e", "hash 3f2a9c0d1e"],
  // Every @ must be consumed by a masked address, or nothing of the value is shown.
  ["dangling alice@", "[redacted]"],
  ["bracketed-at x a@[b@c.d]", "[redacted]"],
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
  expect(maskPii({
    "a***@x.io": 0,
    "alpha@x.io": 1,
    "atwo@x.io": 2,
    "a***@x.io#2": 3,
  })).toEqual({
    "a***@x.io": 0,
    "a***@x.io#2": 1,
    "a***@x.io#3": 2,
    "a***@x.io#4": 3,
  })
})

test("CSV export uses the same masker", () => {
  const csv = auditCsv([{ id: "1", at: "2026-10-15T10:00:00.000000Z", actor: "user:raisal", what: "member.role", type: "acl", class: "member", subject: "user:raisal", detail: { note: "ip:2001:db8::1" } }], "none")
  expect(csv).toContain("ip:2001:x")
  expect(csv).not.toContain("2001:db8")
})

test("one response shares one masking budget: once spent, later values are redacted unread", () => {
  const row = (id: number) => ({ id: String(id), at: "2026-10-15T10:00:00.000000Z", actor: "user:x", what: "member.role", type: "acl", class: "member", subject: "user:x", detail: { n: "1:".repeat(1000) } })
  const lines = auditCsv(Array.from({ length: 400 }, (_, i) => row(i)), "none").trim().split("\n").slice(1)
  expect(lines[0]).not.toContain("[redacted]")
  expect(lines.at(-1)).toContain("[redacted]")
  // A fresh response starts with a fresh budget.
  expect(auditCsv([row(0)], "none")).not.toContain("[redacted]")
}, 30_000) // spends the whole 5M-call budget on purpose; bun's 5 s default fails on a 2-vCPU runner

test("eraseAuditPiiByEmail validates addresses, deduplicates and sorts auditIds numerically, caps receipts, and never stores the address", async () => {
  for (const bad of ["", "not-an-email", "@", "a@", "@b", "a b@example.test", "a@b.test\n"]) {
    const db: Reader = { query: async () => { throw new Error("should not query") } }
    await expect(eraseAuditPiiByEmail(db, bad)).rejects.toThrow("usage: cli audit erase --email <addr>")
  }
  const calls: unknown[][] = []
  const db: Reader = {
    query: async (sql, values = []) => {
      if (sql.includes("returning audit_id::text")) return { rows: [{ audit_id: "100" }, { audit_id: "9" }, { audit_id: "100" }, { audit_id: "42" }], rowCount: 4 } as any
      if (sql.includes("insert into acl_audit")) calls.push(values)
      return { rows: [], rowCount: 0 }
    },
  }
  expect(await eraseAuditPiiByEmail(db, "devi@brantika.test")).toBe(4)
  expect(calls).toEqual([[
    "[]", "system:cli", "audit.pii_erased",
    JSON.stringify({ scope: "unlinked_email", auditIds: ["9", "42", "100"], rows: 4 }), null,
    true, "audit.pii_erased", "system:auth", [],
    JSON.stringify({ scope: "unlinked_email", audit_ids: ["9", "42", "100"], rows: 4 }),
  ]])
  // Capping: more than 1000 distinct audit IDs sets truncated: true and bounds auditIds.
  const cappedCalls: unknown[][] = []
  const manyRows = Array.from({ length: 1005 }, (_, i) => ({ audit_id: String(2000 - i) }))
  const bigDb: Reader = {
    query: async (sql, values = []) => {
      if (sql.includes("returning audit_id::text")) return { rows: manyRows, rowCount: manyRows.length } as any
      if (sql.includes("insert into acl_audit")) cappedCalls.push(values)
      return { rows: [], rowCount: 0 }
    },
  }
  expect(await eraseAuditPiiByEmail(bigDb, "devi@brantika.test")).toBe(1005)
  const detail = JSON.parse(cappedCalls[0]![3] as string)
  expect(detail.scope).toBe("unlinked_email")
  expect(detail.rows).toBe(1005)
  expect(detail.truncated).toBe(true)
  expect(detail.auditIds).toHaveLength(1000)
  expect(detail.auditIds[0]).toBe("996")
  expect(detail.auditIds.at(-1)).toBe("1995")
  // Even if an address is passed directly to audit.pii_erased, it is stripped from both detail and sidecar.
  const stripCalls: unknown[][] = []
  const stripDb: Reader = { query: async (_sql, values = []) => { stripCalls.push(values); return { rows: [], rowCount: 0 } } }
  await writeAudit(stripDb, "system:cli", "audit.pii_erased", {
    email: "devi@brantika.test", scope: "unlinked_email", auditIds: ["12", "devi@brantika.test"], rows: 1,
  })
  expect(stripCalls).toEqual([[
    "[]", "system:cli", "audit.pii_erased",
    JSON.stringify({ scope: "unlinked_email", auditIds: ["12"], rows: 1 }), null,
    true, "audit.pii_erased", "system:auth", [],
    JSON.stringify({ scope: "unlinked_email", audit_ids: ["12"], rows: 1 }),
  ]])
})

test("app.audience keeps HTTPS URLs with @ in path and drops emails or userinfo URLs", async () => {
  const calls: unknown[][] = []
  const db: Reader = { query: async (_sql, values = []) => { calls.push(values); return { rows: [], rowCount: 0 } } }
  await writeAudit(db, "user:one", "app.audience", {
    app: "partner-portal",
    before: "https://api.example/v1/users/@me",
    after: "https://api.example/v2/users/@me",
  })
  await writeAudit(db, "user:one", "app.audience", {
    app: "partner-portal",
    before: "devi@example.com",
    after: "https://devi@example.com/api",
  })
  const kept = { app: "partner-portal", before: "https://api.example/v1/users/@me", after: "https://api.example/v2/users/@me" }
  expect(calls).toEqual([
    ["[]", "user:one", "app.audience", JSON.stringify(kept), null, true, "app.audience", "app:partner-portal", [], JSON.stringify(kept)],
    ["[]", "user:one", "app.audience", JSON.stringify({ app: "partner-portal" }), null, true, "app.audience", "app:partner-portal", [], JSON.stringify({ app: "partner-portal" })],
  ])
})

test("audit url fields refuse an address in the path but keep @-prefixed segments", async () => {
  const calls: unknown[][] = []
  const db: Reader = { query: async (sql, values = []) => { if (sql.includes("insert into acl_audit")) calls.push(values); return { rows: [], rowCount: 0 } } }
  await writeAudit(db, "user:one", "app.audience", { app: "partner-portal", before: "https://api.example/v1/devi@example.com", after: "https://api.example/v1/devi%40example.com/x" })
  await writeAudit(db, "user:one", "app.audience", { app: "partner-portal", before: "https://api.example/?email=devi%40example.com", after: "https://api.example/api?v=2&scope=read" })
  await writeAudit(db, "user:one", "app.audience", { app: "partner-portal", before: "https://api.example/v1/devi@example.com%ZZ", after: "https://api.example/api?x=%E0%A4%A" })
  await writeAudit(db, "user:one", "app.audience", { app: "partner-portal", before: "https://api.example/v1/users/@me", after: "https://api.example/v1/@team/api" })
  expect(calls.map((c) => c[3])).toEqual([
    JSON.stringify({ app: "partner-portal" }),
    JSON.stringify({ app: "partner-portal", after: "https://api.example/api?v=2&scope=read" }),
    JSON.stringify({ app: "partner-portal" }),
    JSON.stringify({ app: "partner-portal", before: "https://api.example/v1/users/@me", after: "https://api.example/v1/@team/api" }),
  ])
})

test("audit url fields refuse an address in the query string and an empty fragment", async () => {
  const calls: unknown[][] = []
  const db: Reader = { query: async (sql, values = []) => { if (sql.includes("insert into acl_audit")) calls.push(values); return { rows: [], rowCount: 0 } } }
  await writeAudit(db, "user:one", "app.audience", { app: "partner-portal", before: "https://api.example/x?contact=devi@example.com", after: "https://api.example/api#" })
  expect(calls[0]![3]).toBe(JSON.stringify({ app: "partner-portal" }))
})

test("org.reparented keeps a null parent: moving to or from root is visible in the receipt", async () => {
  const calls: unknown[][] = []
  const db: Reader = { query: async (sql, values = []) => { if (sql.includes("insert into acl_audit")) calls.push(values); return { rows: [], rowCount: 0 } } }
  await writeAudit(db, "user:one", "org.reparented", { orgId: "nusantara", previousParentId: "hq", parentId: null, affects_descendants: true })
  await writeAudit(db, "user:one", "org.reparented", { orgId: "nusantara", previousParentId: null, parentId: "hq", affects_descendants: true })
  await writeAudit(db, "user:one", "org.reparented", { orgId: "nusantara", previousParentId: "not an id!", parentId: "hq", affects_descendants: true })
  expect(calls.map((c) => c[3])).toEqual([
    JSON.stringify({ orgId: "nusantara", previousParentId: "hq", parentId: null, affects_descendants: true }),
    JSON.stringify({ orgId: "nusantara", previousParentId: null, parentId: "hq", affects_descendants: true }),
    JSON.stringify({ orgId: "nusantara", parentId: "hq", affects_descendants: true }),
  ])
})

test("organization view refuses address filters, accepts a user id, and never searches stored personal data", async () => {
  const sqls: string[] = []
  const db: Reader = { query: async (sql) => { sqls.push(sql); return { rows: [], rowCount: 0 } } }
  const filters = auditFilters({ q: "devi@nusantara.test", actor: "user:person-one" })
  expect((await selectAuditPage(db, filters, "org-one", "organization")).kind).toBe("page")
  expect(sqls[0]).toContain("strpos(a.what")
  expect(sqls[0]).not.toContain("subject.pii::text")
  expect(sqls[0]).toContain("a.actor = $")
  // Page first, then names on those rows only; the stored pseudonym and a detail without sidecar email or name.
  expect(sqls[0]).toContain("page as (")
  expect(sqls[0]).toContain("from page a")
  expect(sqls[0]).toContain("a.actor as actor")
  expect(sqls[0]).toContain("jsonb_build_object('ip', subject.pii->>'ip')")
  expect(sqls[0]).not.toContain("piiErased")
  expect(sqls[0]).toContain(`m."organizationId" = $1`)
  expect(sqls[0]).toContain(`m."createdAt" <= a.at`)
  expect(sqls[0]).toContain("a.detail->>'orgId' = $1")
  expect(sqls[0]).toContain("left join erased ea on ea.uid = ids.actor_uid")
  expect(sqls[0]).toContain("ea.last_at < a.at")
  expect(sqls[0]).toContain("and (author.audit_id is null or author.pii is not null)")
  expect(sqls[0]).toContain("and (subject.audit_id is null or subject.pii is not null)")
  expect(sqls[0]).toContain("audit.pii_erased")
  // The full view keeps searching the stored detail and sidecar.
  sqls.length = 0
  await selectAuditPage(db, filters, "org-one", "full")
  expect(sqls[0]).toContain("strpos(subject.pii::text")
  // An address is refused for the organization view and for none, and allowed for full.
  const address = auditFilters({ actor: "devi@nusantara.test" })
  expect(auditActorError(address, "organization")?.code).toBe("invalid_filter")
  expect(auditActorError(address, "none")?.code).toBe("invalid_filter")
  expect(auditActorError(address, "full")).toBeUndefined()
  expect((await selectAuditPage(db, address, "org-one", "organization")).kind).toBe("invalid")
})

test("organization view presents a name and email only when the row names a member, and an erased person gets the outside label", () => {
  const base = { id: "1", at: "2026-10-15T10:00:00.000000Z", actor: "user:one", what: "member.role", type: "org.member.role_changed",
    class: "audit", subject: "org:org-one", detail: { orgId: "org-one", userId: "one", email: "d***@nusantara.test", ip: "203.0.113.45" } }
  const member = presentAudit({ ...base, org_actor_uid: "one", org_actor_name: "Devi", org_actor_email: "devi@nusantara.test",
    org_person_uid: "one", org_person_name: "Devi", org_person_email: "devi@nusantara.test" }, "organization")
  expect(member).toMatchObject({ actor: "user:one", actorName: "Devi", actorEmail: "devi@nusantara.test", personName: "Devi", personEmail: "devi@nusantara.test" })
  expect((member.detail as Record<string, unknown>).ip).toBe("203.0.113.x")
  const unnamed = presentAudit({ ...base, org_actor_uid: "one", org_actor_name: "   ", org_actor_email: "one@example.test",
    org_person_uid: "two", org_person_name: "", org_person_email: "two@example.test" }, "organization")
  expect(unnamed.actorName).toBe("one@example.test")
  expect(unnamed.personName).toBe("two@example.test")
  const outside = presentAudit({ ...base, org_actor_uid: "admin", org_person_uid: "admin" }, "organization")
  expect(outside).toMatchObject({ actorName: OUTSIDE_ORGANIZATION, personName: OUTSIDE_ORGANIZATION })
  expect(outside).not.toHaveProperty("actorEmail")
  expect(outside).not.toHaveProperty("personEmail")
  const erased = presentAudit({ ...base, org_actor_uid: "one", org_person_uid: "one" }, "organization")
  expect(erased).toMatchObject({ actorName: OUTSIDE_ORGANIZATION, personName: OUTSIDE_ORGANIZATION })
  expect(erased).not.toHaveProperty("actorEmail")
  expect(erased).not.toHaveProperty("personEmail")
  const system = presentAudit({ ...base, actor: "system:cli", org_actor_uid: null, org_person_uid: null, org_invite_email: null }, "organization")
  expect(system).not.toHaveProperty("actorName")
  expect(system).not.toHaveProperty("personName")
  const invited = presentAudit({ ...base, what: "invitation.create", org_actor_uid: "one", org_actor_name: "Devi",
    org_actor_email: "devi@nusantara.test", org_person_uid: null, org_invite_email: "invitee@nusantara.test" }, "organization")
  expect(invited).toMatchObject({ actorName: "Devi", personEmail: "invitee@nusantara.test" })
  expect(invited).not.toHaveProperty("personName")
  const erasedInvite = presentAudit({ ...base, what: "invitation.create", org_actor_uid: "one", org_actor_name: "Devi",
    org_actor_email: "devi@nusantara.test", org_person_uid: null, org_invite_email: null }, "organization")
  expect(erasedInvite).not.toHaveProperty("personEmail")
  expect(erasedInvite).not.toHaveProperty("personName")
  // None and full do not carry the organization fields.
  expect(presentAudit({ ...base, org_actor_uid: "one", org_actor_email: "devi@nusantara.test" }, "none")).not.toHaveProperty("actorName")
  expect(presentAudit({ ...base, org_actor_uid: "one", org_actor_email: "devi@nusantara.test" }, "full")).not.toHaveProperty("actorName")
})

test("erasure is dated even when no sidecar slot held PII for a user, but an email erasure with no slot is not", async () => {
  const calls: unknown[][] = []
  const db: Reader = { query: async (sql, values = []) => { if (sql.includes("insert into acl_audit")) calls.push(values); return { rows: [], rowCount: 0 } } }
  expect(await eraseAuditPii(db, "person-one")).toBe(0)
  expect(calls).toEqual([[
    "[]", "system:cli", "audit.pii_erased", JSON.stringify({ userId: "person-one" }), null,
    true, "audit.pii_erased", "user:person-one", [], JSON.stringify({ user_id: "person-one" }),
  ]])
  calls.length = 0
  expect(await eraseAuditPiiByEmail(db, "nobody@nusantara.test")).toBe(0)
  expect(calls).toEqual([])
})
