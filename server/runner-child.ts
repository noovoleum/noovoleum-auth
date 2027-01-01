// A fresh process for one script. Only strings cross the WASM boundary. No host callbacks, module loader or host promises.
import variant from "@jitl/quickjs-singlefile-mjs-release-sync"
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core"
import { lines } from "./script-wire.ts"

// The async function has global scope, not access to the queue. Even Promise.all goes over the wire one request at a time.
const bridge = String.raw`(() => {
  const parse = JSON.parse, encode = JSON.stringify, queue = []
  let id = 0, answer, done
  const fail = e => {
    const kind = ["TypeError", "SyntaxError", "RangeError", "ReferenceError", "URIError", "InternalError"].includes(e?.name) ? e.name : "Error"
    const at = /:(\d+)(?::\d+)?\)?(?:\n|$)/.exec(String(e?.stack))
    const line = at ? Math.max(1, Number(at[1]) - 2) : 1
    done = encode({ done: true, error: "script_error", kind, line, message: String(e?.message ?? e).slice(0, 4096) })
  }
  for (const op of ["search", "describe", "call"]) globalThis[op] = (...args) => new Promise((resolve, reject) => {
    const body = encode(args) // first: it can throw, or make a request of its own in a toJSON
    queue.push({ message: '{"id":' + ++id + ',"op":"' + op + '","args":' + body + "}", resolve, reject })
  })
  return line => {
    if (line) {
      const reply = parse(line)
      if (!answer) {
        try {
          const body = new (async function(){}).constructor(reply.source)
          body().then(value => { done = encode({ done: true, value: value ?? null }) }).catch(fail)
        } catch (e) { fail(e) }
      } else if (reply.ok) answer.resolve(reply.value)
      else answer.reject(Object.assign(new Error(reply.message ?? reply.error), { code: reply.error }))
      answer = undefined
      return ""
    }
    answer = queue.shift()
    return answer ? answer.message : done || ""
  }
})()`

async function run() {
  // QuickJS checks individual allocations. Bound the engine, stack and all buffers together to 80 MiB.
  const bounded = newVariant(variant, { wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 1280 }) })
  const vm = (await newQuickJSWASMModuleFromVariant(bounded)).newContext(), rt = vm.runtime
  rt.setMemoryLimit(64 * 1024 * 1024)
  rt.setMaxStackSize(512 * 1024)
  let until = performance.now() + 5000
  const check = () => {
    if (performance.now() >= until) process.exit(75) // cannot be caught in QuickJS
    return false
  }
  rt.setInterruptHandler(check)
  const pump = vm.unwrapResult(vm.evalCode(bridge))
  function step(line: string) {
    const input = vm.newString(line)
    const out = vm.callFunction(pump, vm.undefined, input)
    input.dispose()
    if (out.error) throw new Error()
    return out.value.consume((v) => vm.getString(v))
  }
  const incoming = lines(process.stdin.iterator({ destroyOnReturn: false }))
  for (;;) {
    const next = await incoming.next()
    if (next.done) return
    until = performance.now() + 5000
    step(next.value.toString())
    while (rt.hasPendingJob()) {
      check()
      if (rt.executePendingJobs(64).error) throw new Error()
    }
    const message = step("")
    check()
    if (!message) return // A pending promise with no remaining work can never settle.
    const parsed = JSON.parse(message), encoded = JSON.stringify(parsed)
    if (parsed.done === true) return encoded
    process.stdout.write(encoded + "\n")
  }
}

const result = await run().catch(() => undefined)
process.stdout.write((result || '{"done":true,"error":"script_error"}') + "\n", () => process.exit(0))
