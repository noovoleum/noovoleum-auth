// The only shared code between Auth and the runner. The signature covers the original bytes, without the newline.
import { createHash } from "node:crypto"

export const proof = (time: string, nonce: string, line: Buffer) =>
  Buffer.from(`noov-script-run-v1\n${time}\n${nonce}\n${createHash("sha256").update(line).digest("hex")}`)

/** Bound memory even for a stream of single bytes without a newline. */
export async function* lines(input: AsyncIterable<Buffer>) {
  let line = Buffer.allocUnsafe(4096)
  let used = 0
  for await (const chunk of input) {
    for (let start = 0; start < chunk.length;) {
      const at = chunk.indexOf(10, start), end = at < 0 ? chunk.length : at
      const needed = used + end - start
      if (needed > 1024 * 1024) throw new Error("line_too_large")
      if (needed > line.length) {
        const bigger = Buffer.allocUnsafe(Math.min(1024 * 1024, 2 * needed))
        line.copy(bigger, 0, 0, used); line = bigger
      }
      used += chunk.copy(line, used, start, end)
      if (at < 0) break
      yield line.subarray(0, used)
      used = 0; start = end + 1
    }
  }
  if (used) throw new Error("incomplete_line")
}
