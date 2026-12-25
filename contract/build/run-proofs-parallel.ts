#!/usr/bin/env bun
// Deterministic in-VM parallel runner for test/proofs.test.ts.
// Builds dist/server once, partitions matching top-level units (or tests inside a single matched
// describe block, e.g. F3B platform staff) via LPT bin-packing across PROOFS_WORKERS concurrent
// bun test processes, each with its own TMPDIR, ports, and ephemeral tmpfs Postgres container.
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { resolve } from "node:path"

interface Unit {
  kind: "test" | "describe"
  name: string
  startLine: number
  endLine: number
  weight: number
}

// Seconds the slow proofs take, by the start of their title: a top-level unit, or a test inside a split describe().
// Most of it is waiting for a fresh 30-second authenticator code, which neither line counts nor the number of codes a
// proof asks for predicts. Anything not listed is weighed by its length. When one worker outlasts the others, update
// this from the per-target seconds printed at the end of the run. Measured on 2026-12-21, the MCP ones on 2026-12-25.
const SLOW_SECONDS: Record<string, number> = {
  "MCP admin tools act as the person": 379,
  "a proposal that is denied, changed, cut off": 120,
  "a yes counts once, for this proposal": 90,
  "one person has at most ten waiting": 62,
  "a destructive call waits for its person": 60,
  "a person chooses what asks them": 58,
  "what the person loses, the agent loses": 34,
  "'don't ask again' is part of the yes": 31,
  "a choice to run never repeats a call": 30,
  "every request to an app counts": 30,
  "a grant too large for one token": 26,
  "an app that was not granted is never reached": 22,
  "f6 soft delete and re-parent": 179,
  "separation_of_duties and an inactive subject are refused": 120,
  "deny and cancel each write one audit row": 90,
  "the remaining refusals each have a proof": 61,
  "two deciders approving at once": 60,
  "a spent step-up code is refused as step_up_replayed": 60,
  "the owner cap is enforced at apply": 60,
  "no_change is re-checked under the fence": 60,
  "expiry: a pending row past its deadline": 60,
  "P25 step-up v2": 59,
  "P24 OIDC P1-A freshness": 51,
  "f sso self-serve OIDC connections": 40,
  "P17 wakeup, replicas and bounded contention": 38,
  "F2A owner invariant": 31,
  "P16 engine vertical slices": 30,
  "the decide capability is substituted for staff:manage": 27,
  "f7 one row per write: every audited write": 26,
}
const weigh = (name: string, lineCount: number) =>
  Object.entries(SLOW_SECONDS).find(([start]) => name.startsWith(start))?.[1] ?? lineCount / 50

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const srcPath = resolve("test/proofs.test.ts")
const lines = readFileSync(srcPath, "utf8").split("\n")

// A renamed proof would silently fall back to its length and unbalance the workers again.
for (const start of Object.keys(SLOW_SECONDS)) {
  const found = lines.some((l) => /^\s*(?:test|describe)\(\s*["'`]/.test(l) && l.trimStart().replace(/^\w+\(\s*./, "").startsWith(start))
  if (!found) {
    console.error(`SLOW_SECONDS "${start}" matches no title in test/proofs.test.ts: update the entry`)
    process.exit(1)
  }
}

const rawUnits: Omit<Unit, "endLine" | "weight">[] = []
for (let i = 0; i < lines.length; i++) {
  const m = lines[i]!.match(/^(test|describe)\(\s*(["'`])(.+?)\2/)
  if (m) {
    rawUnits.push({ kind: m[1] as "test" | "describe", name: m[3]!, startLine: i })
  }
}

const allUnits: Unit[] = rawUnits.map((u, idx) => {
  const endLine = idx + 1 < rawUnits.length ? rawUnits[idx + 1]!.startLine : lines.length
  return { ...u, endLine, weight: weigh(u.name, endLine - u.startLine) }
})

const filterStr = process.env.PROOFS_FILTER ?? ""
const filterRe = filterStr ? new RegExp(filterStr) : null
const matched = filterRe ? allUnits.filter((u) => filterRe.test(u.name)) : allUnits

if (matched.length === 0) {
  console.error(`PROOFS_FILTER matched 0 top-level units in test/proofs.test.ts: ${filterStr}`)
  process.exit(1)
}

// Build server bundle once before spawning parallel workers so they never race on dist/server.
const tBuild = performance.now()
const buildProc = Bun.spawnSync(["bun", "run", "build:server"], { stdout: "inherit", stderr: "inherit" })
if (buildProc.exitCode !== 0) {
  process.exit(buildProc.exitCode ?? 1)
}
console.log(`[proofs-parallel] build:server finished in ${((performance.now() - tBuild) / 1000).toFixed(1)}s`)

// Partition targets:
// - If a single describe() matched (e.g. F3B platform staff), split its inner test() cases across workers
//   so independent TOTP-waiting tests run concurrently in isolated Postgres containers.
// - Otherwise partition whole top-level units (keeping every describe()'s inner tests together).
interface Target {
  label: string
  pattern: string
  weight: number
}

let targets: Target[] = []
if (matched.length === 1 && matched[0]!.kind === "describe") {
  const u = matched[0]!
  const innerTests: Target[] = []
  const blockLines = lines.slice(u.startLine, u.endLine)
  for (let i = 0; i < blockLines.length; i++) {
    const m = blockLines[i]!.match(/^\s+test\(\s*(["'`])(.+?)\1/)
    if (m) {
      innerTests.push({
        label: m[2]!,
        pattern: `^${escapeRe(u.name)} ${escapeRe(m[2]!)}$`,
        weight: 1,
      })
    }
  }
  // Only split inner tests when no describe-body loop dynamically registers test() calls
  // (e.g. `  for (...) { test(...) }`; loops inside a test body are indented >= 4 spaces).
  const hasLoopTest = blockLines.some(
    (l, idx) => /^  for\s*\(/.test(l) && blockLines.slice(idx, idx + 5).some((x) => /^\s+test\(/.test(x)),
  )
  if (innerTests.length > 1 && !hasLoopTest) {
    targets = innerTests
  }
}

// Legacy units through P19 (plus `app audience edit`, which relies on the seeded platform owner
// state established by the prelude) share cumulative DB fixtures in file order. Keep them together
// in one ordered bucket while parallelizing all independent P20+ feature suites across the rest.
const SEQUENTIAL_PRELUDE_CUTOFF = "P20 OIDC parity:"
const preludeStartIdx = allUnits.findIndex((u) => u.name.startsWith(SEQUENTIAL_PRELUDE_CUTOFF))
const sequentialNames = new Set<string>(
  preludeStartIdx > 0 ? allUnits.slice(0, preludeStartIdx).map((u) => u.name) : [],
)
sequentialNames.add("app audience edit")

if (targets.length === 0) {
  const seqMatched = matched.filter((u) => sequentialNames.has(u.name))
  const parMatched = matched.filter((u) => !sequentialNames.has(u.name))
  const expandDescribe = (u: Unit): Target[] => {
    // Split `f elevation` (20 tests, many waiting on real 30s TOTP windows) across workers so it
    // doesn't pin a single worker for 10+ minutes. Keep the 3 tests that assert across approved
    // rows together in one coupled target so their shared DB state stays intact.
    // `MCP gateway` too: 8 minutes in one piece, and each of its tests makes the connection it needs.
    if (u.kind === "describe" && /^(f elevation|MCP gateway):/.test(u.name)) {
      const coupled = new Set([
        "owner addition with two owners: request and approve both write one audit-class event and member gains platform_owner",
        "self-approval of a role grant is labelled: self_approved true, self_approved event, runtime tamper refused",
        "every approved row couples to exactly one self_approved or approved event matching its flag",
      ])
      const blockLines = lines.slice(u.startLine, u.endLine)
      const inner: { name: string; start: number }[] = []
      for (let i = 0; i < blockLines.length; i++) {
        const m = blockLines[i]!.match(/^\s+test\(\s*(["'`])(.+?)\1/)
        if (m) inner.push({ name: m[2]!, start: i })
      }
      if (inner.length > 1) {
        const out: Target[] = []
        const coupledPatterns: string[] = []
        let coupledWeight = 0
        for (let idx = 0; idx < inner.length; idx++) {
          const item = inner[idx]!
          const end = idx + 1 < inner.length ? inner[idx + 1]!.start : blockLines.length
          const w = weigh(item.name, end - item.start)
          const pat = `^${escapeRe(u.name)} ${escapeRe(item.name)}$`
          if (coupled.has(item.name)) {
            coupledPatterns.push(pat)
            coupledWeight += w
          } else {
            out.push({ label: `${u.name} > ${item.name}`, pattern: pat, weight: w })
          }
        }
        if (coupledPatterns.length > 0) {
          out.push({
            label: `${u.name} (coupled approvals)`,
            pattern: coupledPatterns.map((p) => `(?:${p})`).join("|"),
            weight: coupledWeight,
          })
        }
        return out
      }
    }
    return [
      {
        label: u.name,
        pattern: u.kind === "test" ? `^${escapeRe(u.name)}$` : `^${escapeRe(u.name)} `,
        weight: u.weight,
      },
    ]
  }
  if (seqMatched.length > 0 && parMatched.length > 0) {
    targets.push({
      label: `prelude (${seqMatched.length} sequential units)`,
      pattern: seqMatched
        .map((u) => `(?:${u.kind === "test" ? `^${escapeRe(u.name)}$` : `^${escapeRe(u.name)} `})`)
        .join("|"),
      weight: seqMatched.reduce((sum, u) => sum + u.weight, 0),
    })
    for (const u of parMatched) {
      targets.push(...expandDescribe(u))
    }
  } else {
    for (const u of matched) {
      targets.push(...expandDescribe(u))
    }
  }
}

// Two per CPU: a worker mostly waits, but each runs its own server and PostgreSQL. Eight on a 2-vCPU runner starved
// each other until a proof timed out, and bun then killed that worker's server under the proofs after it.
const maxWorkers = Math.max(1, Number(process.env.PROOFS_WORKERS) || 2 * availableParallelism())
const workerCount = Math.min(maxWorkers, targets.length)

// Longest Processing Time (LPT) bin-packing by expected seconds for balanced workers.
const buckets: { targets: Target[]; weight: number }[] = Array.from({ length: workerCount }, () => ({
  targets: [],
  weight: 0,
}))
for (const t of [...targets].sort((a, b) => b.weight - a.weight)) {
  buckets.sort((a, b) => a.weight - b.weight)
  buckets[0]!.targets.push(t)
  buckets[0]!.weight += t.weight
}

console.log(
  `[proofs-parallel] running ${targets.length} target(s) across ${workerCount} worker(s) (filter=${filterStr || "<all>"})`,
)

const baseTmp = resolve(process.env.TMPDIR ?? tmpdir(), `proofs-parallel-${process.pid}`)
mkdirSync(baseTmp, { recursive: true })

// The slowest worker needs about 8 minutes on a 2-vCPU runner. One still running after 15 hangs, so it is stopped with
// the evidence that tells a lock wait, a leftover child process and a stuck proof apart.
const WORKER_LIMIT_MS = 15 * 60_000

// Each worker leads its own session, so this also finds children that outlived the process that started them.
const run = (cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", timeout: 20_000 })
  return `${p.stdout}${p.stderr}`.trim()
}
const stopWorker = (pid: number, exitCode: number | null, say: (line: string) => void) => {
  say(`STOPPED after ${WORKER_LIMIT_MS / 60_000} minutes; bun test ${exitCode === null ? "is still running" : `exited ${exitCode}, but its output is still held open`}`)
  const show = (title: string, text: string) => [`--- ${title}`, ...text.split("\n")].forEach((l) => say(l.slice(0, 400)))
  show("processes", run(["ps", "--forest", "-ww", "-o", "pid,ppid,stat,etimes,wchan:24,args", "-s", String(pid)]))
  // test/proofs.test.ts names its container after its own pid.
  const pg = run(["docker", "ps", "--filter", `name=noov-proofs-pg-${pid}-`, "--format", "{{.Names}}"])
  show(`pg_stat_activity, not idle (${pg || "no container"})`, pg && run(["docker", "exec", pg, "psql", "-U", "postgres", "-AXc",
    `select pid, datname, state, wait_event_type, wait_event, pg_blocking_pids(pid) as blocked_by, now() - state_change as since,
       left(regexp_replace(query, '\\s+', ' ', 'g'), 200) as query
     from pg_stat_activity where backend_type = 'client backend' and state <> 'idle' and pid <> pg_backend_pid() order by state_change`]))
  try { process.kill(-pid, "SIGKILL") } catch { /* the whole session is already gone */ }
  if (pg) run(["docker", "rm", "-f", pg])
}

// A detached worker no longer gets Ctrl-C or the CI time limit by itself.
const workers: number[] = []
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const pid of workers) try { process.kill(-pid, "SIGKILL") } catch { /* already finished */ }
    process.exit(1)
  })
}

const t0 = performance.now()
const results = await Promise.all(
  buckets.map(async (bucket, idx) => {
    const wTmp = resolve(baseTmp, `w${idx}`)
    mkdirSync(wTmp, { recursive: true })
    const pattern = bucket.targets.map((t) => `(?:${t.pattern})`).join("|")
    const wt0 = performance.now()
    const proc = Bun.spawn(
      ["bun", "test", "test/proofs.test.ts", "--timeout", "60000", "--test-name-pattern", pattern],
      {
        env: { ...process.env, TMPDIR: wTmp, PROOFS_PORT_BASE: String(20000 + idx * 1000) },
        stdout: "pipe",
        stderr: "pipe",
        detached: true,
      },
    )
    workers.push(proc.pid)
    const say = (line: string) => console.log(`[w${idx}] ${line}`)
    // Printed as it arrives: a worker that hangs has already said how far it got.
    const live = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder()
      let all = "", rest = ""
      for await (const chunk of stream) {
        const text = decoder.decode(chunk, { stream: true })
        all += text
        const parts = (rest + text).split("\n")
        rest = parts.pop()!
        parts.forEach(say)
      }
      if (rest) say(rest)
      return all
    }
    let timer: Timer | undefined
    const outcome = await Promise.race([
      Promise.all([live(proc.stdout), live(proc.stderr), proc.exited]),
      new Promise<null>((done) => {
        timer = setTimeout(() => { stopWorker(proc.pid, proc.exitCode, say); done(null) }, WORKER_LIMIT_MS)
      }),
    ])
    clearTimeout(timer)
    const [stdout, stderr, exitCode] = outcome ?? ["", "", "stopped"]
    const dur = (performance.now() - wt0) / 1000
    rmSync(wTmp, { recursive: true, force: true })
    const summaryLine =
      (stdout + "\n" + stderr)
        .split("\n")
        .filter((l) => /\b(pass|fail)\b/i.test(l))
        .slice(-3)
        .join(" | ") || `exit=${exitCode}`
    console.log(
      `[worker ${idx}] ${exitCode === 0 ? "PASS" : "FAIL"} in ${dur.toFixed(1)}s (${bucket.targets.length} units, weight=${bucket.weight.toFixed(0)}): ${summaryLine}`,
    )
    // Per-target seconds, to keep SLOW_SECONDS current.
    const passes = [...`${stdout}\n${stderr}`.matchAll(/^\(pass\) (.+) \[([\d.]+)ms\]$/gm)]
    for (const t of bucket.targets) {
      const re = new RegExp(t.pattern)
      const secs = passes.reduce((sum, m) => (re.test(m[1]!.replaceAll(" > ", " ")) ? sum + Number(m[2]) / 1000 : sum), 0)
      if (secs >= 25) console.log(`[worker ${idx}]   ${secs.toFixed(0)}s (weighed ${t.weight.toFixed(0)}) ${t.label}`)
    }
    return { idx, exitCode, targets: bucket.targets }
  }),
)

rmSync(baseTmp, { recursive: true, force: true })
const totalDur = (performance.now() - t0) / 1000
const failed = results.filter((r) => r.exitCode !== 0)
for (const f of failed) {
  console.error(`\n===== WORKER ${f.idx} FAILED (exit ${f.exitCode}) =====`)
  console.error("Units:", f.targets.map((t) => t.label).join(", "))
  console.error(`Its output is above, on the lines that start with [w${f.idx}]`)
}
console.log(
  `[proofs-parallel] completed ${workerCount} workers in ${totalDur.toFixed(1)}s wall-clock (${failed.length} failed)`,
)
if (failed.length > 0) {
  process.exit(1)
}
