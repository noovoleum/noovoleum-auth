// A fresh process for one script. Only strings cross the WASM boundary. No host callbacks, module loader or host promises.
import variant from "@jitl/quickjs-singlefile-mjs-release-sync"
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core"
import { lines } from "./script-wire.ts"

// The async function has global scope, not access to the queue. Even Promise.all goes over the wire one request at a time.
const bridge = `(() => {
  const parse = JSON.parse, encode = JSON.stringify, queue = []
  let id = 0, answer, done
  for (const op of ["search", "describe", "call"]) globalThis[op] = (...args) => new Promise((resolve, reject) => {
    const message = encode({ id: ++id, op, args })
    queue.push({ message, resolve, reject })
  })
  return line => {
    if (line) {
      const reply = parse(line)
      if (!answer) {
        const body = new (async function(){}).constructor(reply.source)
        body().then(value => { done = encode({ done: true, value: value ?? null }) })
          .catch(() => { done = '{"done":true,"error":"script_error"}' })
      } else if (reply.ok) answer.resolve(reply.value)
      else answer.reject(Object.assign(new Error(reply.error), { code: reply.error }))
      answer = undefined
      return ""
    }
    answer = queue.shift()
    return answer ? answer.message : done || ""
  }
})()`

async function run() {
  const vm = (await newQuickJSWASMModuleFromVariant(variant)).newContext(), rt = vm.runtime
  rt.setMemoryLimit(64 * 1024 * 1024)
  rt.setMaxStackSize(512 * 1024)
  let remaining = 5000, until = performance.now() + remaining
  const expired = () => performance.now() >= until
  rt.setInterruptHandler(expired)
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
    remaining = until - performance.now()
    const next = await incoming.next()
    if (next.done) return
    until = performance.now() + remaining
    step(next.value.toString())
    while (rt.hasPendingJob()) {
      if (expired() || rt.executePendingJobs(64).error) throw new Error()
    }
    const message = step("")
    if (expired()) throw new Error()
    if (!message) return // A pending promise with no remaining work can never settle.
    const parsed = JSON.parse(message), encoded = JSON.stringify(parsed)
    if (parsed.done === true) return encoded
    process.stdout.write(encoded + "\n")
  }
}

const result = await run().catch(() => undefined)
process.stdout.write((result || '{"done":true,"error":"script_error"}') + "\n", () => process.exit(0))
