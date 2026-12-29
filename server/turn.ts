// The line in front of the database places of the MCP endpoint (contract/designs/auth-mcp.md rule 11). It knows no database, so
// that it can be checked on its own (test/turn.test.ts).
import { channel } from "node:diagnostics_channel"

const queueEvent = channel("noov.mcp.queue")
/** `leave` gives the place back early: a request to an app holds none while it waits (contract/designs/mcp-gateway.md rule 7).
 *  `busy` refuses when the line is full; a caller without one only waits, however many there are: a record is never refused.
 *  `door`: the request is the client's own, arriving at mcp(). Then at most 32 of one person wait and the rest hear busy at once,
 *  and a request whose client left goes out of the line at once. The database steps of a call already inside wait with only the total. */
export type Door = { person: string; signal: AbortSignal }
export type Turn = <T>(f: (leave: () => void) => Promise<T>, busy?: () => T, door?: Door) => Promise<T>
/** Rule 11: `places` calls at work at once, never more than half the pool, so sign-in always finds a database connection. */
export const queueOf = (places: number): Turn => {
  let free = places
  /** Waiting for one. `person` is set at the door only (see `Door`). */
  const queue: { person?: string; go: () => void }[] = []
  return async (f, busy, door) => {
    // At the door, a request whose client is already gone takes no place: nobody waits for its answer.
    if (door?.signal.aborted) return busy!()
    if (free > 0) free--
    else {
      // Room for the gateway's 32 active requests and 128 waiting; a record waits, however many calls end together.
      if (busy && (queue.length >= 160 || (door && queue.filter((w) => w.person === door.person).length >= 32))) return busy()
      let mine: (typeof queue)[number] | undefined
      const place = new Promise<void>((go) => queue.push((mine = { person: door?.person, go })))
      if (!door) await place
      else {
        queueEvent.publish("door:wait")
        const gone = new Promise<"gone">((gone) => door.signal.addEventListener("abort", () => gone("gone"), { once: true }))
        const at = (await Promise.race([place, gone])) === "gone" ? queue.indexOf(mine!) : -1
        if (at >= 0) { queue.splice(at, 1); queueEvent.publish("door:cancel"); return busy!() } // out of the line, unless a place was handed over already
      }
    }
    let left = false
    const leave = () => { if (left) return; left = true; const next = queue.shift(); if (next) next.go(); else free++ }
    try { return door?.signal.aborted ? busy!() : await f(leave) } finally { leave() }
  }
}
