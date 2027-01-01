// Node handles both sides of the streaming POST, as in the image. Use a throwaway key pair and local servers only.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { setTimeout as sleep } from "node:timers/promises"
import { plain, type GatewayCaller } from "../server/gateway.ts"
import { execute, runnerConfig } from "../server/script.ts"
import { proof } from "../server/script-wire.ts"

const { publicKey, privateKey } = generateKeyPairSync("ed25519", { publicKeyEncoding: { format: "pem", type: "spki" }, privateKeyEncoding: { format: "pem", type: "pkcs8" } })
const port = async (s: ReturnType<typeof createServer>) => {
  s.listen(0, "127.0.0.1"); await once(s, "listening")
  return (s.address() as AddressInfo).port
}
const local = createServer(), number = await port(local), url = `http://127.0.0.1:${number}`
local.close(); await once(local, "close")
const runner = spawn(process.execPath, ["dist/server/server/runner.js"], { env: { PORT: String(number), SCRIPT_RUNNER_PUBLIC_KEY: publicKey }, stdio: "inherit" })
const config = runnerConfig(url, privateKey)!
let reply: (res: ServerResponse) => void
const fake = createServer((req, res) => { req.on("error", () => {}); req.once("data", () => reply(res)) })
const other = runnerConfig(`http://127.0.0.1:${await port(fake)}`, privateKey)!
const record: [string, number][] = []
let gates = 0
const caller: GatewayCaller = { person: "someone", apps: [], cacheKey: "test", open: async () => assert.fail(), choices: async () => assert.fail(),
  settled: async () => assert.fail(), propose: async () => assert.fail(), outcome: async () => assert.fail(), done: async () => {} }
async function run(code: string, at = config, ms = 12_000, person = "someone", client = new AbortController()) {
  const r = await execute(at, person, { code }, client.signal, async () => { gates++; return caller }, async (s, n) => { record.push([s, n]) }, ms, 550)
  const [summary, label, value] = r.content.map((c) => c.type === "text" ? c.text : "")
  return { ...JSON.parse(summary!), label, value: JSON.parse(value!) }
}
const line = JSON.stringify({ source: "return 42" })
function header(time = String(Date.now()), source = line) {
  const nonce = randomBytes(16).toString("hex")
  return `${time}:${nonce}:${sign(null, proof(time, nonce, Buffer.from(source)), privateKey).toString("base64url")}`
}
const post = async (signature?: string, body = line) => {
  const r = await fetch(config.url, { method: "POST", body: body + "\n", headers: signature ? { "x-script-proof": signature } : {} })
  await r.text(); return r.status
}
const checks: [string, () => Promise<void>][] = []
const check = (title: string, f: () => Promise<void>) => checks.push([title, f])
check("settings", async () => {
  assert.equal(runnerConfig(), undefined)
  assert.throws(() => runnerConfig(url), /together/)
  assert.throws(() => runnerConfig(undefined, privateKey), /together/)
  assert.throws(() => runnerConfig("https://example.test", privateKey))
  assert.throws(() => runnerConfig(url, publicKey))
})
check("signature", async () => {
  assert.equal(await post(), 401, "missing")
  assert.equal(await post(header(String(Date.now() - 31_000))), 401, "old")
  assert.equal(await post(header(String(Date.now() + 45_000))), 401, "future")
  const h = header(), changed = h.slice(0, -5) + (h.at(-5) === "a" ? "b" : "a") + h.slice(-4)
  assert.equal(await post(changed), 401, "changed")
  assert.equal(await post(h, line + " "), 401, "other source")
  assert.equal(await post(h), 200, "valid")
  assert.equal(await post(h), 401, "replayed")
})
check("data", async () => {
  const content = [{ type: "text", text: '{"x":2}' }]
  assert.deepEqual(plain({ content }), { x: 2 })
  assert.deepEqual(plain({ content, structuredContent: { x: 1 } }), { x: 1 })
  assert.deepEqual(plain({ content: [...content, ...["image/png", "audio/wav"].map((mimeType) => ({ type: mimeType.split("/")[0], mimeType, data: "AQ==" }))] }), { value: { x: 2 }, omitted: ["image", "audio"] })
  const r = await run(`const [a,b] = await Promise.all([search("hello"),search("world")]); try { await call("desk", "show") } catch(e) { return [a,b,e instanceof Error,e.code] }`)
  const empty = { tools: [], did_not_answer: [] }
  assert.deepEqual(r.value, [empty, empty, true, "no_permission"])
  assert.deepEqual(record.at(-1), ["ok", 3])
})
check("limits", async () => {
  const first = `try { await call("desk", "show") } catch {}`
  const prefix = `return 42; //`
  assert.equal((await run(prefix.padEnd(65536))).value, 42)
  assert.equal((await run(prefix.padEnd(65535) + "é")).error, "source_too_large")
  for (const [suffix, code, count] of [
    [`for (let i=0;i<50;i++) await search("one")`, "too_many_requests", 50],
    [`await call("desk", "show", {text:"é".repeat(32768)})`, "arguments_too_large", 2],
    [`return "a".repeat(262143)`, "return_too_large", 1],
  ] as const) {
    const r = await run(first + suffix)
    assert.equal(r.error, code, code)
    assert.deepEqual(record.at(-1), [code, count])
    assert.deepEqual(r.calls, [{ app: "desk", tool: "show", outcome: "no_permission" }])
  }
  assert.equal((await run(`return "a".repeat(262142)`)).value?.length, 262142)
})
check("isolation", async () => {
  const r = await run(`globalThis.marker=1; let loaded=false; try { await import("node:fs"); loaded=true } catch {}
    return [loaded, typeof process, typeof require, typeof fetch, typeof setTimeout, typeof WebAssembly, typeof console, typeof execute, typeof proposal_get]`)
  assert.deepEqual(r.value, [false, ...Array(8).fill("undefined")])
  assert.equal((await run("return typeof marker")).value, "undefined")
})
check("resources", async () => {
  assert.equal((await run("return new ArrayBuffer(66*1024*1024).byteLength")).error, "script_error", "heap bound")
  assert.equal((await run("function f(n){return n ? 1+f(n-1) : 0} return f(5000)")).error, "script_error", "stack bound")
  for (const source of ["while(true){}", "const a=[]; for (;;) a.push(new ArrayBuffer(1024*1024))", "function f(){return 1+f()} return f()", "await new Promise(()=>{})"]) {
    const r = await run(source, config, 8500)
    assert.equal(r.error, "script_error", source)
    assert.equal((await run("return 42")).value, 42)
  }
})
check("child and cancellation", async () => {
  const source = JSON.stringify({ source: 'await search("hold")' })
  const req = request(config.url, { method: "POST", headers: { "x-script-proof": header(undefined, source) } })
  req.on("error", () => {}); req.write(source + "\n")
  const [res] = await once(req, "response") as [IncomingMessage]
  res.on("error", () => {})
  try {
    const [message] = await Promise.race([once(res, "data"), once(res, "end").then(() => ["{}"])])
    assert.equal(JSON.parse(message).op, "search")
    assert.equal(await post(header()), 503, "busy")
    if (process.platform === "linux") {
      const pid = runner.pid!, child = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim()
      assert.match(child, /^\d+$/)
      assert.equal(readFileSync(`/proc/${child}/environ`).length, 0)
      const [, ...argv] = readFileSync(`/proc/${child}/cmdline`, "utf8").split("\0").filter(Boolean)
      assert.deepEqual(argv, ["--permission", `--allow-fs-read=${argv.at(-1)}`, argv.at(-1)])
      const probe = spawn(process.execPath, [...argv.slice(0, -1), "-e", `require('node:fs').readFileSync('package.json')`], { env: {}, stdio: "ignore" })
      assert.equal((await once(probe, "exit"))[0], 1)
      req.destroy()
      for (let i = 0; i < 100 && readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim(); i++) await sleep(10)
      assert.equal(readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim(), "", "child survived abort")
    }
  } finally { req.destroy() }
  assert.equal((await run("return 42")).value, 42)
})
check("protocol", async () => {
  const done = { done: true, value: 1 }, good = { id: 1, op: "search", args: ["ok"] }
  for (const bad of [{ ...good, id: 2 }, { ...good, extra: true }, { ...good, op: "other" }, { ...good, op: "execute" }, { ...good, op: "proposal_get" },
    { ...good, args: [true] }, { ...good, args: ["ok", "aa", {}] }, { done: true, error: "untrusted" }, { done: true }, { done: true, value: 0, error: "script_error" }]) {
    gates = 0
    reply = (res) => res.end(JSON.stringify(bad) + "\n" + JSON.stringify(done) + "\n")
    assert.deepEqual([(await run("", other)).error, gates], ["runner_invalid", 0], JSON.stringify(bad))
  }
  reply = (res) => res.end(JSON.stringify(done) + "\n" + JSON.stringify(good) + "\n")
  assert.equal((await run("", other)).error, "runner_invalid", "after done")
  reply = (res) => res.end(JSON.stringify(done).padEnd(1048577) + "\n")
  assert.equal((await run("", other)).error, "runner_invalid", "long line")
  reply = (res) => res.end(JSON.stringify(done))
  assert.equal((await run("", other)).error, "runner_invalid", "incomplete")
})
check("admission", async () => {
  const held: ServerResponse[] = [], ready = Promise.withResolvers<void>()
  reply = (res) => { res.flushHeaders(); held.push(res); if (held.length === 4) ready.resolve() }
  const people = ["a", "b", "c", "d"], clients = people.map(() => new AbortController())
  const jobs = people.map((p, i) => run("", other, 3000, p, clients[i]))
  try {
    await Promise.race([ready.promise, ...jobs])
    assert.equal(held.length, 4)
    assert.equal((await run("", other, 250, "e")).error, "busy", "all places")
    held[3]!.end('{"done":true,"value":1}\n')
    const finished = await Promise.race(jobs.map((p, i) => p.then(() => i)))
    const active = people.find((_, i) => i !== finished)!
    assert.equal((await run("", other, 250, active)).error, "busy", "one person")
  } finally { for (const c of clients) c.abort(); await Promise.all(jobs) }
  let tries = 0
  reply = (res) => { ++tries; res.writeHead(503).end("busy") }
  assert.equal((await run("", other, 1800)).error, "busy")
  assert.ok(tries >= 2 && tries < 5)
  reply = (res) => { res.write('{"id":1,"op":"call","args":["desk","show"]}\n'); setTimeout(() => res.end('{"done":true,"value":1}\n'), 500) }
  const r = await run("", other, 180)
  assert.equal(r.error, "timeout")
  assert.equal(r.calls.length, 1)
  assert.deepEqual(record.at(-1), ["timeout", 1])
})

try {
  for (let i = 0; i < 150; i++) {
    if (await fetch(url + "/healthz").then((r) => r.ok, () => false)) break
    await sleep(40)
  }
  for (const [name, f] of checks) {
    let failure: string | null = null
    try { await f() } catch (e) { failure = String(e instanceof Error ? e.stack : e) }
    console.log(JSON.stringify({ name, failure }))
  }
} finally { runner.kill(); fake.closeAllConnections(); fake.close() }
