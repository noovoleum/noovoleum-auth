// Separate entry point. No Auth configuration, database or private key here.
import { spawn } from "node:child_process"
import { createPublicKey, verify } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { lines, proof } from "./script-wire.ts"

const pem = process.env.SCRIPT_RUNNER_PUBLIC_KEY ?? ""
if (!pem.startsWith("-----BEGIN PUBLIC KEY-----")) throw new Error("SCRIPT_RUNNER_PUBLIC_KEY must be a public key")
const key = createPublicKey(pem)
if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected Ed25519")
function accept(header: string, line: Buffer) {
  const m = /^(\d{13}):([A-Za-z0-9_-]{86})$/.exec(header)
  if (!m) return false
  const time = m[1]!, signature = Buffer.from(m[2]!, "base64url")
  return Math.abs(Date.now() - Number(time)) <= 30_000 && signature.toString("base64url") === m[2] && verify(null, proof(time, line), key, signature)
}

const file = fileURLToPath(new URL("./runner-child.js", import.meta.url))
let busy = false
createServer({ maxHeaderSize: 4096 }, async (req, res) => {
  if (req.method === "GET" && req.url === "/healthz") return res.end("ok")
  res.setHeader("connection", "close")
  if (req.method !== "POST" || req.url !== "/run") return res.writeHead(404).end()
  const header = req.headers["x-script-proof"]
  if (typeof header !== "string") return res.writeHead(401).end()
  const deadline = AbortSignal.timeout(30_000)
  const expire = () => res.destroy()
  deadline.addEventListener("abort", expire, { once: true })
  try {
    const input = lines(req.iterator({ destroyOnReturn: false })), first = await input.next()
    if (first.done || !accept(header, first.value)) return res.writeHead(401).end()
    const source = JSON.parse(first.value.toString())?.source
    if (typeof source !== "string" || Buffer.byteLength(source) > 64 * 1024) return res.writeHead(413).end()
    if (busy) return res.writeHead(503).end("busy")
    if (res.destroyed) return
    const child = spawn(process.execPath, ["--permission", `--allow-fs-read=${file}`, file], { env: {}, stdio: ["pipe", "pipe", "pipe"] })
    busy = true
    const kill = () => { child.kill("SIGKILL") }
    deadline.removeEventListener("abort", expire)
    deadline.addEventListener("abort", kill, { once: true })
    res.once("close", kill)
    const closed = new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)))
    // An asynchronous spawn failure has no running child. Do not wait on its pipes or advertise admission.
    try { await once(child, "spawn") } catch {
      busy = false
      return res.writeHead(502).end()
    }
    child.on("error", () => res.destroy())
    child.stdin.on("error", kill)
    child.stderr.on("error", kill).resume() // never send diagnostics or source to the log
    res.writeHead(200, { "content-type": "application/x-ndjson" }).flushHeaders()
    child.stdin.write(first.value.toString() + "\n")
    const feed = async () => {
      for await (const line of input) {
        if (!child.stdin.write(line.toString() + "\n")) await once(child.stdin, "drain", { signal: deadline })
      }
    }
    void feed().catch(() => res.destroy()) // a broken request and a client disconnect have one close handler
    let error: string | undefined
    try {
      for await (const line of lines(child.stdout)) {
        if (!res.write(line.toString() + "\n")) await once(res, "drain", { signal: deadline })
      }
    } catch { error = "runner_output_limit" }
    finally {
      kill()
      const status = await closed.finally(() => { busy = false })
      deadline.removeEventListener("abort", kill)
      if (deadline.aborted) error = "runner_timeout"
      if (status === 75) error = "compute_limit"
      res.end(error ? JSON.stringify({ done: true, error }) + "\n" : undefined)
    }
  } catch {
    if (!res.headersSent) res.writeHead(413).end()
    else res.destroy()
  } finally { deadline.removeEventListener("abort", expire) }
}).listen(Number(process.env.PORT ?? 3998))
