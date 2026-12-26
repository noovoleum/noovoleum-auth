import { readFile } from "node:fs/promises"
import { auth } from "./auth.ts"
import { platformCapability } from "./acl.ts"

// Each private build (vite --mode private-<section>, package.json build:web) is in its own folder under DEVELOPER_ROOT
// and behind its own developer permission. Every file is checked on every request; nothing of these builds is in the
// public dist/web (contract/build/public-separation.py).
const sections = { docs: "auth:developer.docs:read", design: "auth:developer.design:read" } as const
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" }
const media: Record<string,string> = { js: "text/javascript", css: "text/css", woff: "font/woff", woff2: "font/woff2", svg: "image/svg+xml", png: "image/png" }

export async function developer(path: string, requestHeaders: Headers) {
  // The path cannot leave the folder: only `index.html` and one plain file name under `assets/` get through.
  const match = /^\/v1\/developer\/(docs|design)\/(index\.html|assets\/[A-Za-z0-9_.-]+)$/.exec(path)
  if (!match) return new Response(null, { status: 404, headers })
  const session = await auth.api.getSession({ headers: requestHeaders })
  if (!session) return new Response(null, { status: 401, headers })
  if (!await platformCapability(session.user.id, sections[match[1] as keyof typeof sections])) {
    return new Response(null, { status: 403, headers })
  }
  const file = match[2]!
  const mime = file === "index.html" ? "text/html" : media[file.split(".").at(-1)!]
  if (!mime) return new Response(null, { status: 404, headers })
  try {
    const root = new URL(process.env.DEVELOPER_ROOT ?? "../../developer/", import.meta.url)
    const bytes = await readFile(new URL(`${match[1]}/${file === "index.html" ? `${match[1]}.html` : file}`, root))
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "content-type": mime } })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    return new Response(null, { status: 404, headers })
  }
}
