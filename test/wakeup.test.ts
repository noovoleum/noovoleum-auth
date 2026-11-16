import { test, expect, mock } from "bun:test"
import { EventEmitter } from "node:events"

class Listener extends EventEmitter {
  static instances: Listener[] = []
  static mode: "stall" | "reject" | "ready" = "stall"
  ended = 0
  constructor() { super(); Listener.instances.push(this) }
  async connect() { if (Listener.mode === "reject") throw new Error("connect failed") }
  query() { return Listener.mode === "stall" ? new Promise<void>(() => {}) : Promise.resolve() }
  async end() { this.ended++; this.emit("end") }
}
mock.module("pg", () => ({ default: { Client: Listener } }))
const { authorizationWakeup } = await import("../server/wakeup.ts")
const bounded = <T>(p: Promise<T>) => Promise.race([p, Bun.sleep(300).then(() => { throw new Error("readiness did not settle") })])

for (const reason of ["abort", "deadline"] as const) test(`E02 stalled LISTEN ${reason} closes and replaces listener`, async () => {
  Listener.mode = "stall"
  const start = Listener.instances.length, abort = new AbortController()
  const pending = authorizationWakeup("nexus", "client", .02, abort.signal).then(w => { w?.close(); return "settled" }, () => "aborted")
  if (reason === "abort") abort.abort(new Error("cancelled"))
  expect(await bounded(pending)).toBe(reason === "abort" ? "aborted" : "settled")
  expect(Listener.instances[start]!.ended).toBe(1)
  Listener.mode = "ready"
  const next = await bounded(authorizationWakeup("nexus", "client", 1, new AbortController().signal))
  expect(Listener.instances.length).toBe(start + 2)
  next!.close()
  expect(Listener.instances.at(-1)!.ended).toBe(1)
})

test("E02 connect failure, ready error/end remove waits and allow replacement", async () => {
  Listener.mode = "reject"
  const failed = await bounded(authorizationWakeup("nexus", "client", 1, new AbortController().signal))
  await bounded(failed!.changed); failed!.close()
  expect(Listener.instances.at(-1)!.ended).toBe(1)
  for (const event of ["error", "end"]) {
    Listener.mode = "ready"
    const waiting = await bounded(authorizationWakeup("nexus", "client", 1, new AbortController().signal))
    const db = Listener.instances.at(-1)!
    db.emit(event, new Error("disconnect"))
    await bounded(waiting!.changed); waiting!.close()
    expect(db.ended).toBe(1)
    const replacement = await bounded(authorizationWakeup("nexus", "client", 1, new AbortController().signal))
    expect(Listener.instances.at(-1)).not.toBe(db)
    replacement!.close()
  }
})
