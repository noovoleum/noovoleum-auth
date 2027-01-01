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
const nonces = new Map<string, number>()
function accept(header: string, line: Buffer) {
  const m = /^(\d{13}):([a-f0-9]{32}):([A-Za-z0-9_-]{86})$/.exec(header)
  if (!m) return false
  const [, time, nonce, signature] = m as [string, string, string, string], now = Date.now()
  if (Math.abs(now - Number(time)) > 30_000 || !verify(null, proof(time, nonce, line), key, Buffer.from(signature, "base64url"))) return false
  for (const [id, until] of nonces) if (until < now) nonces.delete(id)
  if (nonces.has(nonce)) return false
  nonces.set(nonce, now + 60_000)
  return true
}

const file = fileURLToPath(new URL("./runner-child.js", import.meta.url))
let busy = false
createServer({ maxHeaderSize: 4096 }, async (req, res) => {
  if (req.method === "GET" && req.url === "/healthz") return res.end("ok")
  res.setHeader("connection", "close")
  if (req.method !== "POST" || req.url !== "/run") return res.writeHead(404).end()
  const header = req.headers["x-script-proof"]
  if (typeof header !== "string") return res.writeHead(401).end()
  const timer = setTimeout(() => res.destroy(), 30_000)
  res.once("close", () => clearTimeout(timer))
  try {
    // Do not destroy the socket when we stop reading the request: the response can still be in flight.
    const input = lines(req.iterator({ destroyOnReturn: false })), first = await input.next()
    if (first.done || !accept(header, first.value)) return res.writeHead(401).end()
    if (busy) return res.writeHead(503).end("busy")
    if (res.destroyed) return
    const child = spawn(process.execPath, ["--permission", `--allow-fs-read=${file}`, file], { env: {}, stdio: ["pipe", "pipe", "ignore"] })
    busy = true
    const kill = () => { child.kill("SIGKILL") }
    res.once("close", kill)
    child.once("close", () => { busy = false; res.end() })
    child.once("error", () => res.destroy())
    child.stdin.on("error", kill)
    child.stdout.on("error", kill).once("end", kill).pipe(res, { end: false })
    res.writeHead(200, { "content-type": "application/x-ndjson" }).flushHeaders()
    child.stdin.write(first.value.toString() + "\n")
    for await (const line of input) {
      if (!child.stdin.write(line.toString() + "\n")) await once(child.stdin, "drain", { signal: AbortSignal.timeout(30_000) })
    }
  } catch { res.destroy() }
}).listen(Number(process.env.PORT ?? 3998))
