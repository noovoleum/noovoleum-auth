// Nexus-parity docs manifest: Vite glob-loads the repo's markdown so the dev docs
// page can never drift from what the repo ships. No new dependencies.

export interface DocEntry {
  slug: string
  title: string
  category: string
  content: string
}

const allRaw = {
  ...import.meta.glob("../../../../README.md", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../../../contract/*.md", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../../../clients/README.md", { query: "?raw", import: "default", eager: true }),
} as Record<string, string>

function titleFromPath(path: string): string {
  const base = path.split("/").pop()?.replace(/\.md$/, "") ?? path
  if (base === "README" || base === "CONSOLE") return path.includes("clients") ? "Clients · README" : base === "CONSOLE" ? "Console contract" : "Repo README"
  return base
}

function categoryFromPath(path: string): string {
  if (path.includes("/contract/")) return "Contract"
  if (path.includes("/clients/")) return "Clients"
  return "Repo"
}

export const docs: DocEntry[] = Object.entries(allRaw)
  .map(([path, content]) => {
    const clean = path.replace(/^.*node_modules\//, "")
    return {
      slug: clean.replace(/^\.\.\/\.\.\/\.\.\/\.\.\//, "").replace(/\.md$/, "").replace(/\//g, "-").toLowerCase(),
      title: titleFromPath(clean),
      category: categoryFromPath(clean),
      content,
    }
  })
  .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title))
