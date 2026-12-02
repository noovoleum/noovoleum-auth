import { test, expect } from "bun:test"
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEngineRoute } from "../contract/build/engine-dispatch.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const icon = "/v1/engine/apps/:app/icon"
const guard = '        if (r.method !== "PUT" && r.method !== "DELETE") return err(404,"not_found")'
const withoutDelete = '        if (r.method !== "PUT") return err(404,"not_found")'

test("engine dispatch parser keeps DELETE icon distinct from GET and PUT", () => {
  const source = readFileSync(join(root, "server/engine.ts"), "utf8")
  expect(source).toContain(guard)
  expect(checkEngineRoute(source, "DELETE", icon).matched).toBe(true)
  expect(checkEngineRoute(source.replace(guard, withoutDelete, 1), "DELETE", icon).matched).toBe(false)
  expect(checkEngineRoute(source.replace(guard, withoutDelete, 1), "PUT", icon).matched).toBe(true)
  expect(checkEngineRoute(source.replace(guard, withoutDelete, 1), "GET", icon).matched).toBe(true)
})

test("route generator exits non-zero with a clear message when DELETE icon is removed", async () => {
  const work = mkdtempSync(join(tmpdir(), "noov-routes-method-"))
  try {
    for (const dir of ["server", "shared"]) cpSync(join(root, dir), join(work, dir), { recursive: true })
    mkdirSync(join(work, "contract/build"), { recursive: true })
    for (const file of ["package.json", "contract/build/routes.ts", "contract/build/engine-dispatch.ts"])
      copyFileSync(join(root, file), join(work, file))
    symlinkSync(join(root, "node_modules"), join(work, "node_modules"), "dir")
    const enginePath = join(work, "server/engine.ts")
    const source = readFileSync(enginePath, "utf8")
    expect(source).toContain(guard)
    writeFileSync(enginePath, source.replace(guard, withoutDelete, 1))
    const p = Bun.spawn([process.execPath, "contract/build/routes.ts"], { cwd: work, stdout: "pipe", stderr: "pipe" })
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
    expect(code).not.toBe(0)
    expect(`${out}\n${err}`).toContain("server/engine.ts has no executable branch for DELETE /v1/engine/apps/:app/icon")
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
