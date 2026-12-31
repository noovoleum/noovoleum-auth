// The line in front of the database places of the MCP endpoint, on its own (contract/designs/auth-mcp.md rule 11): how many wait,
// what is refused, and what never is.
import { expect, test } from "bun:test"
import { queueOf } from "../server/turn.ts"

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const burst = async (n: number, places: number, busy?: () => string) => {
  const turn = queueOf(places)
  let at = 0, most = 0
  const one = () => turn(async () => { at++; most = Math.max(most, at); await sleep(5); at--; return "ran" }, busy)
  const all = await Promise.all(Array.from({ length: n }, one))
  return { most, ran: all.filter((r) => r === "ran").length, refused: all.filter((r) => r !== "ran").length }
}

test("rule 11: never more than the places at work at once, and a caller that cannot be refused waits however many there are", async () => {
  expect(await burst(200, 3)).toEqual({ most: 3, ran: 200, refused: 0 }) // an audit record is such a caller
})

test("rule 11: at most 160 wait, and the rest hear busy at once", async () => {
  expect(await burst(200, 3, () => "busy")).toEqual({ most: 3, ran: 163, refused: 37 })
})

test("rule 11: at the door at most 32 of one person wait, another person has room of their own, and a client that is already gone takes no place", async () => {
  const turn = queueOf(1), busy = () => "busy", here = () => new AbortController().signal, gone = new AbortController(); gone.abort()
  expect(await turn(async () => "ran", busy, { person: "p", signal: gone.signal })).toBe("busy")
  const hold = Promise.withResolvers<void>()
  const first = turn(async () => { await hold.promise; return "ran" })
  const line = Array.from({ length: 32 }, () => turn(async () => "ran", busy, { person: "p", signal: here() }))
  try {
    expect(await turn(async () => "ran", busy, { person: "p", signal: here() })).toBe("busy")
    line.push(turn(async () => "ran", busy, { person: "q", signal: here() }))
  } finally { hold.resolve() }
  expect((await Promise.all([first, ...line])).every((r) => r === "ran")).toBe(true)
})

test("rule 11: at the door a client that leaves while waiting goes out of the line at once", async () => {
  const turn = queueOf(1), hold = Promise.withResolvers<void>(), gone = new AbortController()
  const first = turn(async () => { await hold.promise; return "ran" })
  const enter = (signal = new AbortController().signal) => turn(async () => "ran", () => "busy", { person: "p", signal })
  const line = Array.from({ length: 31 }, () => enter())
  try {
    const leaving = enter(gone.signal)
    gone.abort()
    expect(await leaving).toBe("busy")
    line.push(enter()) // the replacement gets the 32nd place
    expect(await enter()).toBe("busy")
  } finally { hold.resolve() }
  expect((await Promise.all([first, ...line])).every((r) => r === "ran")).toBe(true)
})

test("rule 11: a client gone at hand-over passes the place on without running", async () => {
  const turn = queueOf(1), gone = new AbortController()
  let release!: () => void
  const first = turn(async (leave) => { release = leave })
  const waiting = turn(async () => "ran", () => "busy", { person: "p", signal: gone.signal })
  const next = turn(async () => "next")
  release(); gone.abort()
  await first
  expect(await Promise.all([waiting, next])).toEqual(["busy", "next"])
})
