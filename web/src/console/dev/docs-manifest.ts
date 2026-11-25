import contract from "../../../../contract/CONTRACT.md?raw"
import clients from "../../../../clients/README.md?raw"
import introduction from "../../../../contract/INTRODUCTION.md?raw"

export interface DocEntry { slug: string; title: string; category: string; content: string }
export const docs: DocEntry[] = [
  { slug: "introduction", title: "Provider overview", category: "Integration", content: introduction },
  { slug: "contract", title: "Wire contract (draft)", category: "Integration", content: contract },
  { slug: "sdk", title: "Consumer SDK", category: "Integration", content: clients },
]
