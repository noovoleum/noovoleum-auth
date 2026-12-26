import repository from "../../../../README.md"
import console from "../../../../contract/CONSOLE.md"
import engine from "../../../../contract/ENGINE-IMPLEMENTATION.md"
import foundation from "../../../../contract/NONPROD-FOUNDATION.md"
import appControl from "../../../../contract/APP-CONTROL-DRAFT.md"
import type { DocEntry } from "./docs/entry"

// Internal documents. Only the private docs build compiles them (docs-entry.tsx); nothing here may reach dist/web
// (contract/build/public-separation.py checks every build).
export const internalDocs: DocEntry[] = [
  { slug: "repository", title: "Repository operations", category: "Internal", file: "README.md", content: repository },
  { slug: "console", title: "Console contract", category: "Internal", file: "contract/CONSOLE.md", content: console },
  { slug: "engine", title: "Authorization engine", category: "Internal", file: "contract/ENGINE-IMPLEMENTATION.md", content: engine },
  { slug: "foundation", title: "Nonprod foundation", category: "Internal", file: "contract/NONPROD-FOUNDATION.md", content: foundation },
  { slug: "app-control", title: "App control draft", category: "Internal", file: "contract/APP-CONTROL-DRAFT.md", content: appControl },
]
