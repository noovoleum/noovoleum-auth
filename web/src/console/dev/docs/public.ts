import introduction from "../../../../../contract/INTRODUCTION.md"
import contract from "../../../../../contract/CONTRACT.md"
import sdk from "../../../../../clients/README.md"
import check from "./mdx-check.mdx"
import type { DocEntry } from "./entry"

// Public integration documents, compiled at build time and shown at /dev/integration.
export const publicDocs: DocEntry[] = [
  { slug: "introduction", title: "Provider overview", category: "Integration", file: "contract/INTRODUCTION.md", content: introduction },
  { slug: "contract", title: "Wire contract (draft)", category: "Integration", file: "contract/CONTRACT.md", content: contract },
  { slug: "sdk", title: "Consumer SDK", category: "Integration", file: "clients/README.md", content: sdk },
  // Proves the .mdx parts; it opens at ?doc=mdx-check and is not in the list.
  { slug: "mdx-check", title: "Writing pages", category: "Integration", file: "web/src/console/dev/docs/mdx-check.mdx", content: check, listed: false },
]
