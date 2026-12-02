import { test, expect } from "bun:test"

// Import the real module in a fresh process: no connection is opened by Pool construction.
for (const value of [undefined, "1", "2", "10", "100", "", " ", "0", "-1", "NaN", "1.5", "101"]) {
  test(`DB_POOL_MAX ${JSON.stringify(value)} validates before pool use`, async () => {
    const env = { ...process.env }
    if (value === undefined) delete env.DB_POOL_MAX
    else env.DB_POOL_MAX = value
    const p = Bun.spawn([process.execPath, "-e", 'const {pool}=await import("./server/db.ts");console.log(pool.options.max);await pool.end()'], { env, stdout: "pipe", stderr: "pipe" })
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
    if (value === undefined || ["1", "2", "10", "100"].includes(value)) {
      expect(code).toBe(0)
      expect(out.trim()).toBe(value ?? "10")
    } else {
      expect(code).not.toBe(0)
      expect(err).toContain("DB_POOL_MAX must be an integer in [1, 100]")
    }
  })
}
