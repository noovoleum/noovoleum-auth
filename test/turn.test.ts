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
  const first = turn(async () => { await sleep(20); return "ran" })
  const line = Array.from({ length: 32 }, () => turn(async () => "ran", busy, { person: "p", signal: here() }))
  await sleep(5)
  expect(await turn(async () => "ran", busy, { person: "p", signal: here() })).toBe("busy") // the 33rd of the person
  expect(await turn(async () => "ran", busy, { person: "q", signal: here() })).toBe("ran") // another person still waits
  expect((await Promise.all([first, ...line])).every((r) => r === "ran")).toBe(true)
})

test("rule 11: at the door a client that leaves while waiting goes out of the line at once", async () => {
  const turn = queueOf(1), busy = () => "busy", here = () => new AbortController()
  const first = turn(async () => { await sleep(300); return "ran" })
  const gone = here()
  const line = Array.from({ length: 31 }, () => turn(async () => "ran", busy, { person: "p", signal: here().signal }))
  const leaving = turn(async () => "ran", busy, { person: "p", signal: gone.signal })
  await sleep(5); gone.abort()
  expect(await leaving).toBe("busy")
  expect(await Promise.race([turn(async () => "ran", busy, { person: "p", signal: here().signal }), sleep(50).then(() => "still waiting")])).toBe("still waiting") // 31 left of 32
  expect(await turn(async () => "ran", busy, { person: "p", signal: here().signal })).toBe("busy") // and the 33rd
  expect((await Promise.all(line)).every((r) => r === "ran")).toBe(true)
  expect(await first).toBe("ran")
})
