import { readFile } from "node:fs/promises"
import { auth } from "./auth.ts"
import { platformCapability } from "./acl.ts"
// Bun embeds these files into the server executable, never the public Vite bundle.
import readme from "../README.md" with { type: "text" }
import consoleDoc from "../contract/CONSOLE.md" with { type: "text" }
import engineDoc from "../contract/ENGINE-IMPLEMENTATION.md" with { type: "text" }
import foundation from "../contract/NONPROD-FOUNDATION.md" with { type: "text" }
import handover from "../contract/PANDU-DESIGN-HANDOVER.md" with { type: "text" }
import publication from "../contract/PANDU-DESIGN-HANDOVER-PUBLICATION.md" with { type: "text" }
import appControl from "../contract/APP-CONTROL-DRAFT.md" with { type: "text" }

const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" }
const media: Record<string,string> = { js: "text/javascript", css: "text/css", woff: "font/woff", woff2: "font/woff2", svg: "image/svg+xml", png: "image/png" }
const documents = Object.entries({ "Repository operations": readme, "Console contract": consoleDoc, "Authorization engine": engineDoc,
  "Nonprod foundation": foundation, "Design handover": handover, "Handover publication": publication, "App control draft": appControl })
  .map(([title, content], i) => ({ slug: `internal-${i}`, title, category: "Internal", content }))

export async function developer(path: string, requestHeaders: Headers) {
  const docs = path === "/v1/developer/docs"
  if (!docs && !path.startsWith("/v1/developer/design/")) return new Response(null, { status: 404, headers })
  const session = await auth.api.getSession({ headers: requestHeaders })
  if (!session) return new Response(null, { status: 401, headers })
  if (!await platformCapability(session.user.id, docs ? "auth:developer.docs:read" : "auth:developer.design:read")) {
    return new Response(null, { status: 403, headers })
  }
  if (docs) return Response.json(documents, { headers })
  const file = path.slice("/v1/developer/design/".length)
  const mime = file === "index.html" ? "text/html" : /^assets\/[A-Za-z0-9_.-]+$/.test(file) ? media[file.split(".").at(-1)!] : undefined
  if (!mime) return new Response(null, { status: 404, headers })
  try {
    const root = new URL(process.env.DEVELOPER_ROOT ?? "../../developer/design/", import.meta.url)
    const bytes = await readFile(new URL(file === "index.html" ? "design.html" : file, root))
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "content-type": mime } })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    return new Response(null, { status: 404, headers })
  }
}
