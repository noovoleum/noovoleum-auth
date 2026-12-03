import { test, expect } from "bun:test"
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEngineRoute } from "../contract/build/engine-dispatch.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const icon = "/v1/engine/apps/:app/icon"
const attachment = "/v1/engine/orgs/:org/templates/:id/members/:member"
const template = "/v1/engine/orgs/:org/templates/:id"
const guard = '        if (r.method !== "PUT" && r.method !== "DELETE") return err(404,"not_found")'
const withoutDelete = '        if (r.method !== "PUT") return err(404,"not_found")'
const consumerCall = 'if (["authorization", "changes"].includes(p[0]!)) return await consumer(r, p, u)'
const engineSource = () => readFileSync(join(root, "server/engine.ts"), "utf8")
const replaceOnce = (source: string, search: string, replacement: string) => {
  expect(source).toContain(search)
  return source.replace(search, replacement)
}
const withoutAttachmentBlock = (source: string) => {
  const startText = '        if (p[4] === "members" && ID.test(p[5] ?? "")) {'
  const endText = '        if (r.method === "GET") return reply({items:(await c.query(`select member_id'
  const start = source.indexOf(startText)
  const end = source.indexOf(endText, start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return `${source.slice(0, start)}        /* attachment block commented out for this control\n${source.slice(start, end).replaceAll("\\n", "\\n        ")}*/\n${source.slice(end)}`
}
const helperPredicate = (source: string) => replaceOnce(
  replaceOnce(source, 'const err = (s: number, code: string): never =>', 'const iconWrite = (method: string) => method === "PUT"\nconst err = (s: number, code: string): never =>'),
  'if (r.method !== "PUT" && r.method !== "DELETE") return err(404,"not_found")',
  'if (!iconWrite(r.method)) return err(404,"not_found")',
)
const switchDispatch = (source: string) => replaceOnce(
  source,
  'if (p[0] === "apps" && p[2] === "icon" && p.length === 3 && APP.test(p[1] ?? "")) {',
  'switch (r.method) { case "DELETE": return err(404,"not_found") }\n      if (p[0] === "apps" && p[2] === "icon" && p.length === 3 && APP.test(p[1] ?? "")) {',
)
const deadGetCallback = (source: string, replacement: string, suffix = "") => {
  const start = source.indexOf('if (r.method === "GET") return readSnapshot')
  const end = source.indexOf('\n        if (r.method !== "PUT"', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const block = source.slice(start, end).replace('return readSnapshot', replacement).replace(/\}\)\s*$/, `})${suffix}`)
  return source.slice(0, start) + block + source.slice(end)
}
const deadConditionalCallback = (source: string) => deadGetCallback(source, 'return false ? readSnapshot', ' : err(404,"not_found")')
const deadShortCircuitCallback = (source: string) => deadGetCallback(source, 'return false && readSnapshot')
// Round-2 review mutations, verbatim.
const decoyAttachment = (source: string) => {
  const start = source.indexOf('        if (p[4] === "members" && ID.test(p[5] ?? "")) {')
  const end = source.indexOf('        if (r.method === "GET") return reply({items:(await c.query(`select member_id', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return `${source.slice(0, start)}        if (false && p[4] === "members" && ID.test(p[5] ?? "")) return err(404,"not_found")\n${source.slice(end)}`
}
const emptyPathConsumer = (source: string) => replaceOnce(source, consumerCall, 'if (["authorization", "changes"].includes(p[0]!)) return await consumer(r, [], u)')
const unresolvedTernary = (source: string) => deadGetCallback(source, 'return r.method.toLowerCase() === "post" ? readSnapshot', ' : err(404,"not_found")')
const unresolvedShortCircuit = (source: string) => deadGetCallback(source, 'return r.method.toLowerCase() === "get" && readSnapshot')
const blockExit = (source: string) => replaceOnce(source, guard, `        { if (r.method === "DELETE") return err(404,"not_found") }\n${guard}`)
const finallyOverride = (source: string) => deadGetCallback(source, '{ try { return await readSnapshot', ' } finally { err(404,"not_found") } }')
// Round-3 review mutations (GPT F1–F3 + short-circuit statement, CodeRabbit CR1–CR8), verbatim.
const validationOnlyAttachment = (source: string) => replaceOnce(decoyAttachment(source), 'if (false && p[4] === "members" && ID.test(p[5] ?? ""))', 'if (p[4] === "members" && !ID.test(p[5] ?? ""))')
const forwardPrologue = (statement: string) => (source: string) => replaceOnce(source, consumerCall, `if (["authorization", "changes"].includes(p[0]!)) { ${statement}; return await consumer(r, p, u) }`)
const iconInit = 'return new Response(new Uint8Array(icon), { headers:'
const iconStatus = (status: string) => (source: string) => replaceOnce(source, iconInit, `return new Response(new Uint8Array(icon), { status: ${status}, headers:`)
const waitingLine = "const waiting = Number(wait) ? await authorizationWakeup(app.app,client,Number(wait),r.signal) : undefined"
const replacedWaiter = (source: string) => replaceOnce(source, waitingLine, 'const waiting = { changed: Promise.resolve(), close: () => err(404,"not_found") }')
const otherWakeup = (source: string) => replaceOnce(source, 'import { authorizationWakeup } from "./wakeup.ts"', 'import { authorizationWakeup } from "./wakeup-stub.ts"')
const shortCircuitStatement = (source: string) => replaceOnce(source, guard, `        r.method === "DELETE" && err(404,"not_found")\n${guard}`)
const statefulRegex = (source: string) => replaceOnce(source, 'const APP = /^[a-z][a-z0-9_-]{1,31}$/', 'const APP = /^[a-z][a-z0-9_-]{1,31}$/g')
const shadowedApp = (source: string) => replaceOnce(source, 'if (r.method === "GET") return readSnapshot(async (c) => {', 'if (r.method === "GET") return readSnapshot(async (c) => {\n          const app = "other"')
const skippedHelper = (source: string) => replaceOnce(source, 'if (r.method === "GET") return readSnapshot', 'if (r.method === "GET" || iconHelper(p[0]!)) return readSnapshot')
const ternaryPinsIcon = (source: string) => deadGetCallback(
  replaceOnce(source, 'if (p[0] === "apps" && p[2] === "icon" && p.length === 3 && APP.test(p[1] ?? "")) {', 'if (p[0] === "apps" && p.length === 3 && APP.test(p[1] ?? "")) {'),
  'return p[2] === "icon" ? readSnapshot', ' : err(404,"not_found")')
const nullishCallback = (source: string) => deadGetCallback(source, 'return "" ?? readSnapshot')
const nestedCallback = (source: string) => deadGetCallback(source, 'return reply(await readSnapshot', ', 404)')
// CR8: a block-scoped route binding must not lend its segment to a later, unrelated binding of the same name.
const appItem = "/v1/engine/apps/:app"
const staleIndex = (source: string) => replaceOnce(
  replaceOnce(source, 'if (r.method === "GET" && !p[2]) return reply(', 'if (r.method === "HEAD" && !p[2]) return reply('),
  '        const app = p[1]\n',
  '        const app = p[1]\n        if (r.method === "GET") { const id = p[1] }\n        const id = "ok"\n        if (r.method === "GET" && p.length === 2 && p[0] === "apps" && id === "ok") return reply({})\n')

test("engine dispatch parser keeps methods and full path shapes distinct", () => {
  const source = engineSource()
  expect(source).toContain(guard)
  expect(checkEngineRoute(source, "DELETE", icon).matched).toBe(true)
  expect(checkEngineRoute(source.replace(guard, withoutDelete, 1), "DELETE", icon).matched).toBe(false)
  expect(checkEngineRoute(source.replace(guard, withoutDelete, 1), "PUT", icon).matched).toBe(true)
  expect(checkEngineRoute(source.replace(guard, withoutDelete, 1), "GET", icon).matched).toBe(true)
  expect(checkEngineRoute(source, "GET", attachment).matched).toBe(false)
  expect(checkEngineRoute(source, "PUT", attachment).matched).toBe(true)
  expect(checkEngineRoute(source, "DELETE", attachment).matched).toBe(true)
  for (const method of ["GET", "PUT", "DELETE"]) expect(checkEngineRoute(source, method, template).matched).toBe(true)
})

test("unsupported route-selecting helpers and switch dispatch fail closed with source locations", () => {
  const source = engineSource()
  const helper = checkEngineRoute(helperPredicate(source), "DELETE", icon)
  expect(helper.problems.join("\n")).toContain("unsupported route-selecting call 'iconWrite'")
  expect(helper.problems.join("\n")).toMatch(/server\/engine\.ts:\d+:\d+/)
  const switched = checkEngineRoute(switchDispatch(source), "DELETE", icon)
  expect(switched.problems.join("\n")).toContain("unsupported route-selecting switch statement")
  expect(switched.problems.join("\n")).toMatch(/server\/engine\.ts:\d+:\d+/)
})

test("dead callbacks, unattached consumers, and never-matching path regexes are not route evidence", () => {
  const source = engineSource()
  expect(checkEngineRoute(deadConditionalCallback(source), "GET", icon).matched).toBe(false)
  expect(checkEngineRoute(deadConditionalCallback(source), "PUT", icon).matched).toBe(true)
  expect(checkEngineRoute(deadShortCircuitCallback(source), "GET", icon).matched).toBe(false)
  const neverMatching = replaceOnce(source, 'const APP = /^[a-z][a-z0-9_-]{1,31}$/', 'const APP = /^(?!)$/')
  for (const method of ["GET", "PUT", "DELETE"]) expect(checkEngineRoute(neverMatching, method, icon).matched).toBe(false)
  const dynamicRegex = replaceOnce(source, 'const APP = /^[a-z][a-z0-9_-]{1,31}$/', 'const APP = new RegExp("^[a-z][a-z0-9_-]{1,31}$")')
  expect(checkEngineRoute(dynamicRegex, "GET", icon).problems.join("\n")).toContain("unresolved route-selecting call")
  const detached = replaceOnce(source, consumerCall, 'if (["authorization", "changes"].includes(p[0]!)) { /* return await consumer(r, p, u) */ }')
  expect(checkEngineRoute(detached, "GET", "/v1/engine/changes").matched).toBe(false)
  expect(checkEngineRoute(detached, "POST", "/v1/engine/authorization").matched).toBe(false)
})

test("removing the attachment block rejects attachment rows while plain template rows still pass", () => {
  const mutated = withoutAttachmentBlock(engineSource())
  expect(checkEngineRoute(mutated, "PUT", attachment).matched).toBe(false)
  expect(checkEngineRoute(mutated, "DELETE", attachment).matched).toBe(false)
  for (const method of ["GET", "PUT", "DELETE"]) expect(checkEngineRoute(mutated, method, template).matched).toBe(true)
})

test("only predicates that ran and pinned a segment count: a short-circuited decoy keeps no attachment row alive", () => {
  const mutated = decoyAttachment(engineSource())
  for (const method of ["PUT", "DELETE"]) expect(checkEngineRoute(mutated, method, attachment)).toMatchObject({ matched: false, problems: [] })
  for (const method of ["GET", "PUT", "DELETE"]) expect(checkEngineRoute(mutated, method, template)).toMatchObject({ matched: true, problems: [] })
})

test("consumer forwarding is accepted only as `return await consumer(r, p, u)`", () => {
  const source = engineSource()
  for (const [method, path] of [["GET", "/v1/engine/changes"], ["POST", "/v1/engine/authorization"]] as const) {
    expect(checkEngineRoute(source, method, path)).toMatchObject({ matched: true, problems: [] })
    const altered = checkEngineRoute(emptyPathConsumer(source), method, path)
    expect(altered.matched).toBe(false)
    expect(altered.problems.join("\n")).toMatch(/server\/engine\.ts:\d+:\d+: unsupported consumer forwarding 'consumer\(r, \[\], u\)'/)
  }
  expect(checkEngineRoute(emptyPathConsumer(source), "GET", icon)).toMatchObject({ matched: true, problems: [] })
})

test("unresolved ternary/short-circuit arms, dropped block exits and overriding finally are not route evidence", () => {
  const source = engineSource()
  for (const mutate of [unresolvedTernary, unresolvedShortCircuit]) {
    const get = checkEngineRoute(mutate(source), "GET", icon)
    expect(get.problems.join("\n")).toMatch(/server\/engine\.ts:\d+:\d+: unresolved route-selecting/)
    expect(get.matched).toBe(false)
    for (const method of ["PUT", "DELETE"]) expect(checkEngineRoute(mutate(source), method, icon)).toMatchObject({ matched: true, problems: [] })
  }
  expect(checkEngineRoute(blockExit(source), "DELETE", icon)).toMatchObject({ matched: false, problems: [] })
  for (const method of ["GET", "PUT"]) expect(checkEngineRoute(blockExit(source), method, icon)).toMatchObject({ matched: true, problems: [] })
  const overridden = checkEngineRoute(finallyOverride(source), "GET", icon)
  expect(overridden.matched).toBe(false)
  expect(overridden.problems.join("\n")).toMatch(/server\/engine\.ts:\d+:\d+: unsupported try statement/)
  for (const method of ["PUT", "DELETE"]) expect(checkEngineRoute(finallyOverride(source), method, icon)).toMatchObject({ matched: true, problems: [] })
})

const refused = (result: ReturnType<typeof checkEngineRoute>, problem?: RegExp) => {
  expect(result.matched).toBe(false)
  if (problem) expect(result.problems.join("\n")).toMatch(problem)
}
const clean = (result: ReturnType<typeof checkEngineRoute>) => expect(result).toMatchObject({ matched: true, problems: [] })
const changes = "/v1/engine/changes", authorization = "/v1/engine/authorization"

test("r3 F1: a template operation is not credited for an attachment-shaped path without the exact attachment guard", () => {
  const mutated = validationOnlyAttachment(engineSource())
  for (const method of ["PUT", "DELETE"]) refused(checkEngineRoute(mutated, method, attachment))
  for (const method of ["GET", "PUT", "DELETE"]) clean(checkEngineRoute(mutated, method, template))
})

test("r3 F2: forwarding is only the exact prologue followed by the immediate return", () => {
  // Contract (r4): GET changes and POST authorization share one forwarding prologue. Any change to it refuses BOTH machine
  // rows, even one that only one of them would feel (a URL-only mutation): the prologue is matched exactly, not interpreted.
  const source = engineSource()
  for (const statement of ["p.splice(0)", "const alias = p; alias.splice(0)", "const copied = [...[p]]; copied[0]!.splice(0)", 'u.searchParams.set("after", "invalid")']) {
    const mutated = forwardPrologue(statement)(source)
    for (const path of [changes, authorization]) refused(checkEngineRoute(mutated, path === changes ? "GET" : "POST", path), /server\/engine\.ts:\d+:\d+: unsupported consumer forwarding/)
    clean(checkEngineRoute(mutated, "GET", icon))
  }
})

test("r3 F3/CR1: an explicit status is evidence only as a literal under 400", () => {
  const source = engineSource()
  for (const status of ['r.method.toLowerCase() === "post" ? 200 : 404', "418"]) {
    const mutated = iconStatus(status)(source)
    refused(checkEngineRoute(mutated, "GET", icon))
    for (const method of ["PUT", "DELETE"]) clean(checkEngineRoute(mutated, method, icon))
  }
  clean(checkEngineRoute(iconStatus("200")(source), "GET", icon))
})

test("r3 F3: the finally exception holds only at the long-poll site with the real wakeup waiter", () => {
  const source = engineSource()
  for (const mutate of [replacedWaiter, otherWakeup]) {
    refused(checkEngineRoute(mutate(source), "GET", changes), /server\/engine\.ts:\d+:\d+: unsupported try statement/)
    clean(checkEngineRoute(mutate(source), "POST", authorization))
  }
})

test("r3 short-circuit statement: a route-dependent expression statement is refused", () => {
  const mutated = shortCircuitStatement(engineSource())
  refused(checkEngineRoute(mutated, "DELETE", icon), /server\/engine\.ts:\d+:\d+: unsupported expression statement/)
  clean(checkEngineRoute(mutated, "GET", icon))
  clean(checkEngineRoute(mutated, "PUT", icon)) // r4: the left operand is false for PUT, so the right never runs
  for (const method of ["GET", "PUT", "DELETE"]) clean(checkEngineRoute(mutated, method, template))
})

test("r3 CR2/CR6/CR7/CR8: stateful regexes, `??` responses, nested callbacks and shadowed route names are refused", () => {
  const source = engineSource()
  refused(checkEngineRoute(statefulRegex(source), "GET", icon), /unresolved route-selecting call/)
  refused(checkEngineRoute(nullishCallback(source), "GET", icon), /unsupported '\?\?'/)
  refused(checkEngineRoute(nestedCallback(source), "GET", icon))
  refused(checkEngineRoute(shadowedApp(source), "GET", icon), /redeclares route-bound name 'app'/)
  for (const mutate of [nullishCallback, nestedCallback, shadowedApp]) for (const method of ["PUT", "DELETE"]) clean(checkEngineRoute(mutate(source), method, icon))
})

test("r4 CR8: a later binding of the same name gets no segment credit from an earlier block-scoped route binding", () => {
  const mutated = staleIndex(engineSource())
  refused(checkEngineRoute(mutated, "GET", appItem))
  clean(checkEngineRoute(mutated, "GET", "/v1/engine/apps"))
  clean(checkEngineRoute(mutated, "PATCH", appItem))
})

test("r3 CR4/CR5: skipped operands are not validated; a ternary's predicate pins the arm it selects", () => {
  const source = engineSource()
  clean(checkEngineRoute(skippedHelper(source), "GET", icon))
  expect(checkEngineRoute(skippedHelper(source), "PUT", icon).problems.join("\n")).toContain("unsupported route-selecting call 'iconHelper'")
  clean(checkEngineRoute(ternaryPinsIcon(source), "GET", icon))
})

test("route generator is green unmodified and fails clearly for independent dispatch mutations", async () => {
  const work = mkdtempSync(join(tmpdir(), "noov-routes-method-"))
  try {
    for (const dir of ["server", "shared"]) cpSync(join(root, dir), join(work, dir), { recursive: true })
    mkdirSync(join(work, "contract/build"), { recursive: true })
    for (const file of ["package.json", "contract/build/routes.ts", "contract/build/engine-dispatch.ts"])
      copyFileSync(join(root, file), join(work, file))
    symlinkSync(join(root, "node_modules"), join(work, "node_modules"), "dir")
    const enginePath = join(work, "server/engine.ts")
    const original = readFileSync(enginePath, "utf8")
    const run = async () => {
      const p = Bun.spawn([process.execPath, "contract/build/routes.ts"], { cwd: work, stdout: "pipe", stderr: "pipe" })
      const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
      return { code, text: `${out}\n${err}` }
    }
    expect((await run()).code).toBe(0)
    const mutations: Array<[string, (source: string) => string, string]> = [
      ["DELETE icon method", (source) => replaceOnce(source, guard, withoutDelete), "server/engine.ts has no executable branch for DELETE /v1/engine/apps/:app/icon"],
      ["attachment block", withoutAttachmentBlock, "server/engine.ts has no executable branch for PUT /v1/engine/orgs/:org/templates/:id/members/:member"],
      ["consumer call", (source) => replaceOnce(source, consumerCall, 'if (["authorization", "changes"].includes(p[0]!)) { /* return await consumer(r, p, u) */ }'), "server/engine.ts has no executable branch for GET /v1/engine/changes"],
      ["icon path", (source) => replaceOnce(source, 'p[2] === "icon"', '/* p[2] === "icon" */ p[2] === "avatar"'), "server/engine.ts has no executable branch for GET /v1/engine/apps/:app/icon"],
      ["icon arity", (source) => replaceOnce(source, 'p[2] === "icon" && p.length === 3', 'p[2] === "icon" && p.length === 4'), "server/engine.ts has no executable branch for GET /v1/engine/apps/:app/icon"],
      ["helper predicate", helperPredicate, "server/engine.ts has unsupported dispatch for PUT /v1/engine/apps/:app/icon"],
      ["switch dispatch", switchDispatch, "server/engine.ts has unsupported dispatch for GET /v1/engine/apps"],
      ["dead conditional callback", deadConditionalCallback, "server/engine.ts has no executable branch for GET /v1/engine/apps/:app/icon"],
      ["never-matching APP regex", (source) => replaceOnce(source, 'const APP = /^[a-z][a-z0-9_-]{1,31}$/', 'const APP = /^(?!)$/'), "server/engine.ts has no executable branch for GET /v1/engine/apps/:app"],
      ["short-circuited attachment decoy", decoyAttachment, "server/engine.ts has no executable branch for PUT /v1/engine/orgs/:org/templates/:id/members/:member"],
      ["empty-path consumer forwarding", emptyPathConsumer, "server/engine.ts has unsupported dispatch for GET /v1/engine/changes"],
      ["unresolved ternary selector", unresolvedTernary, "server/engine.ts has unsupported dispatch for GET /v1/engine/apps/:app/icon"],
      ["nested block exit", blockExit, "server/engine.ts has no executable branch for DELETE /v1/engine/apps/:app/icon"],
      ["overriding finally", finallyOverride, "server/engine.ts has unsupported dispatch for GET /v1/engine/apps/:app/icon"],
    ]
    for (const [name, mutate, message] of mutations) {
      writeFileSync(enginePath, mutate(original))
      const result = await run()
      if (result.code === 0) throw new Error(`${name}: generator unexpectedly passed`)
      expect(result.text).toContain(message)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}, 120_000) // ten generator spawns, each a full TS program load; bun's 5 s default fails on CI runners
