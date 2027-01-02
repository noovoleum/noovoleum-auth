// Auth owns admission, the deadline, the conversation and the account of what happened. The runner has no credentials.
import { createPrivateKey, sign } from "node:crypto"
import { request, type IncomingMessage } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { McpSchema } from "effect/ai"
import { z } from "zod"
import { invoke, labelText, plain, refusal, type GatewayApp, type GatewayCaller } from "./gateway.ts"
import { ManifestError } from "./manifest-error.ts"
import { lines, proof } from "./script-wire.ts"

export function runnerConfig(url?: string, pem?: string) {
  if (!url && !pem) return
  if (!url || !pem) throw new Error("Set SCRIPT_RUNNER_URL and SCRIPT_RUNNER_KEY together")
  const endpoint = new URL(url), key = createPrivateKey(pem)
  if (endpoint.protocol !== "http:" || ![endpoint.origin, `${endpoint.origin}/`, `${endpoint.origin}/run`].includes(url) || key.asymmetricKeyType !== "ed25519")
    throw new Error("Expected an HTTP runner address and Ed25519 key")
  return { url: new URL("/run", endpoint), key }
}
type Runner = NonNullable<ReturnType<typeof runnerConfig>>
const source = z.strictObject({ code: z.string() })
export const executeTool = new McpSchema.Tool({ name: "execute", description: "Run a JavaScript async function body. Await search(query, app?), describe(app, tool), call(app, tool, args?, reason?). Return JSON. Catch errors by code. Give the person every approval link; do not repeat calls after a failure.",
  inputSchema: z.toJSONSchema(source) as McpSchema.ToolJson, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } })

const running = new Set<string>()
const stop = (code: string): never => { throw new ManifestError(400, code) }
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value) })
const parse = (line: Buffer) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line))
const message = z.strictObject({ id: z.int(), op: z.enum(["search", "describe", "call"]), args: z.array(z.unknown()) })
const finished = z.union([
  z.strictObject({ done: z.literal(true), value: z.unknown() }),
  z.strictObject({ done: z.literal(true), error: z.enum(["script_error", "compute_limit", "runner_timeout", "runner_output_limit"]),
    kind: z.enum(["Error", "TypeError", "SyntaxError", "RangeError", "ReferenceError", "URIError", "InternalError"]).optional(),
    line: z.int().min(1).max(65537).optional(), message: z.string().max(4096).optional() }),
])

/** Only a busy refusal is retried. Once admitted, even a broken connection can mean that a call ran. */
async function connect(runner: Runner, code: string, signal: AbortSignal, wait: number) {
  const line = Buffer.from(JSON.stringify({ source: code })), until = performance.now() + wait
  for (;;) {
    const time = String(Date.now())
    const signature = sign(null, proof(time, line), runner.key).toString("base64url")
    const req = request(runner.url, { agent: false, method: "POST", signal, headers: { "x-script-proof": `${time}:${signature}`, "content-type": "application/x-ndjson" } })
    const response = await new Promise<IncomingMessage>((ok, no) => {
      req.once("response", ok).on("error", no).once("close", () => no(new Error()))
      req.write(line); req.write("\n")
    }).catch(() => stop("runner_unavailable"))
    if (response.statusCode === 200) return { req, response }
    req.destroy()
    if (response.statusCode !== 503) return stop("runner_unavailable")
    if (performance.now() + 200 >= until) return stop("busy")
    await sleep(200, undefined, { signal })
  }
}

type Gate = (op: string, signal: AbortSignal) => Promise<GatewayCaller>
export async function execute(runner: Runner, person: string, input: unknown, client: AbortSignal, gate: Gate,
  audit: (status: string, requests: number) => Promise<void>, ms = 30_000, wait = 10_000) {
  const calls: { app: string; tool: string; outcome: string }[] = [], proposals: Record<string, string>[] = []
  const apps = new Map<string, GatewayApp>(), omitted = new Set<string>()
  const timeout = AbortSignal.timeout(ms), signal = AbortSignal.any([client, timeout])
  let requests = 0, admitted = false, complete = true, error: string | undefined, value: unknown = null
  let kind: string | undefined, lineNumber: number | undefined, detail: string | undefined
  try {
    const { code } = source.safeParse(input).data ?? stop("invalid_arguments")
    if (Buffer.byteLength(code) > 64 * 1024) stop("source_too_large")
    if (running.has(person) || running.size >= 4) stop("busy")
    running.add(person); admitted = true
    const { req, response } = await connect(runner, code, signal, wait)
    let done = false
    try {
      for await (const line of lines(response)) {
        signal.throwIfAborted()
        if (done) stop("runner_invalid")
        const packet = parse(line)
        if (packet?.done === true) {
          const last = finished.safeParse(packet).data ?? stop("runner_invalid")
          if ("error" in last) {
            error = last.error; kind = last.kind; lineNumber = last.line; detail = last.message
          } else {
            if (!("value" in last)) stop("runner_invalid")
            if (size(last.value) > 256 * 1024) stop("return_too_large")
            value = last.value
          }
          done = true
          continue // require EOF, not another message
        }
        const { id, op, args } = message.safeParse(packet).data ?? stop("runner_invalid")
        if (id !== requests + 1) stop("runner_invalid")
        if (requests >= 50) stop("too_many_requests")
        requests++
        if (args.some((a) => size(a) > 64 * 1024)) stop("arguments_too_large")
        const [a, b, c, reason] = args
        // Wrong arguments are ordinary tool errors. Send excess arguments through the same schema as missing ones.
        const params = args.length > (op === "call" ? 4 : 2) ? null : op === "search" ? { query: a, app: b ?? undefined }
          : { app: a, tool: b, ...(op === "call" && { arguments: c ?? undefined, reason: reason ?? undefined }) }
        const call = { app: a as string, tool: b as string, outcome: "ok" }
        let result: unknown, entered = false
        try {
          const caller = await gate(op, signal)
          signal.throwIfAborted()
          entered = true
          for (const app of caller.apps) if (op === "search" ? b == null || app.app === b : app.app === a) apps.set(app.app, app)
          const answer = await invoke(caller, op, params, signal)
          if ("apps" in answer) result = answer.value
          else if ("proposal" in answer) {
            proposals.push(answer.proposal)
            call.outcome = "needs_approval"
            result = { ...answer.proposal, url: answer.proposal.approve_at }
          } else if ("r" in answer) {
            for (const org of answer.omitted ?? []) omitted.add(org)
            result = plain(answer.r)
          } else stop("runner_invalid")
        } catch (e) {
          if (!(e instanceof ManifestError)) { signal.throwIfAborted(); throw refusal(e) }
          if (e.code === "unavailable") complete = false // the database may have stored a proposal before it failed
          if (e.code === "runner_invalid") throw e
          call.outcome = e.code
          if (e.code === "already_ran" && typeof e.extra.proposal === "string") proposals.push({ status: e.code, proposal: e.extra.proposal })
          if (entered && op === "call" && e.code !== "invalid_arguments") calls.push(call)
          if (e.code === "not_connected" || e.code === "unavailable") throw e
          signal.throwIfAborted()
          req.write(JSON.stringify({ id, error: e.code, ...(e.code === "app_error" && { message: e.message }) }) + "\n")
          continue
        }
        if (op === "call") calls.push(call)
        signal.throwIfAborted()
        if (size(result) > 512 * 1024) stop("result_too_large")
        req.write(JSON.stringify({ id, ok: true, value: result }) + "\n")
      }
      signal.throwIfAborted()
      if (!done) stop("runner_invalid")
    } finally { req.destroy() }
  } catch (e) {
    kind = undefined; lineNumber = undefined; detail = undefined
    error = client.aborted ? "cancelled" : timeout.aborted ? "timeout" : e instanceof ManifestError ? e.code : "runner_invalid"
  } finally { if (admitted) running.delete(person) }
  await audit(error ?? "ok", requests)
  const summary = { calls, proposals, proposals_complete: complete, omitted: [...omitted], error: error && { code: error, kind, line: lineNumber },
    ...(calls.some(c => c.outcome === "unknown") && { warning: "An unknown call may have happened. Check before retrying." }) }
  return new McpSchema.CallToolResult({ isError: !!error, content: [text(summary),
    { type: "text", text: `${labelText([...apps.values()])}\n${JSON.stringify({ message: detail, value: error ? null : value })}` }] })
}
