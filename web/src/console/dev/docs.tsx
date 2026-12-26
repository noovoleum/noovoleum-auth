import { useMemo, useState } from "react"
import type { ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { docs, type DocEntry } from "./docs-manifest"
import { cn } from "@noovoleum/ui"

// Minimal dependency-free markdown renderer: headings, lists, code fences,
// inline code, links, bold/italic, paragraphs and tables of CONTRACT.md-grade
// docs. Nexus uses react-markdown + shiki; auth ships zero extra deps until the
// docs volume justifies them.

type Block =
  | { kind: "h"; level: number; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "hr" }

function parse(md: string): Block[] {
  const blocks: Block[] = []
  const lines = md.split("\n")
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.startsWith("```")) {
      const buf: string[] = []
      i++
      while (i < lines.length && !lines[i]!.startsWith("```")) buf.push(lines[i++]!)
      i++
      blocks.push({ kind: "code", text: buf.join("\n") })
      continue
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) { blocks.push({ kind: "h", level: h[1]!.length, text: h[2]! }); i++; continue }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push({ kind: "hr" }); i++; continue }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*[-*]\s+/, ""))
      blocks.push({ kind: "ul", items })
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*\d+[.)]\s+/, ""))
      blocks.push({ kind: "ol", items })
      continue
    }
    if (line.trim() === "") { i++; continue }
    const buf: string[] = []
    while (i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,4}\s|```|\s*[-*]\s|\s*\d+[.)]\s)/.test(lines[i]!)) buf.push(lines[i++]!)
    blocks.push({ kind: "p", text: buf.join(" ") })
  }
  return blocks
}

function inline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g).filter(Boolean)
  return parts.map((part, i) => {
    if (part.startsWith("`")) return <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{part.slice(1, -1)}</code>
    if (part.startsWith("**")) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
    if (link) return <a key={i} href={link[2]} className="underline underline-offset-2 hover:text-foreground">{link[1]}</a>
    return <span key={i}>{part}</span>
  })
}

function Markdown({ md }: { md: string }) {
  const blocks = useMemo(() => parse(md), [md])
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "h": {
            const cls = b.level === 1 ? "mt-6 text-xl font-semibold" : b.level === 2 ? "mt-5 text-lg font-semibold" : "mt-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground"
            return <p key={i} className={cls}>{inline(b.text)}</p>
          }
          case "p":
            return <p key={i}>{inline(b.text)}</p>
          case "ul":
            return <ul key={i} className="list-disc space-y-1 pl-5">{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>
          case "ol":
            return <ol key={i} className="list-decimal space-y-1 pl-5">{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>
          case "code":
            return <pre key={i} className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs">{b.text}</pre>
          case "hr":
            return <hr key={i} className="border-border" />
        }
      })}
    </div>
  )
}

export function DocsPage({ internal = false }: { internal?: boolean }) {
  const query = useQuery({ queryKey: ["internal-docs"], enabled: internal, gcTime: 0, staleTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch("/v1/developer/docs", { signal, cache: "no-store" })
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "You don’t have access to internal docs." : "Could not load internal docs.")
      return await res.json() as DocEntry[]
    } })
  if (!internal) return <DocumentList items={docs} />
  if (query.isPending || query.isFetching) return <p role="status">Loading internal docs…</p>
  if (query.isError) return <p role="alert">{query.error.message}</p>
  return <DocumentList items={query.data} />
}

function DocumentList({ items: docs }: { items: DocEntry[] }) {
  const [slug, setSlug] = useState(docs[0]?.slug ?? "")
  const active = docs.find((d) => d.slug === slug) ?? docs[0]
  const categories = [...new Set(docs.map((d) => d.category))]
  if (!active) {
    return <p className="text-sm text-muted-foreground">No markdown found (README.md, contract/*.md).</p>
  }
  return (
    <div className="grid gap-6 md:grid-cols-[240px_minmax(0,1fr)]">
      <nav className="space-y-4">
        {categories.map((cat) => (
          <div key={cat}>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{cat}</p>
            <ul className="space-y-0.5">
              {docs.filter((d) => d.category === cat).map((d) => (
                <li key={d.slug}>
                  <button type="button" onClick={() => setSlug(d.slug)}
                    className={cn("w-full rounded-md px-2 py-1.5 text-left text-sm", d.slug === active.slug ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
                    {d.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Included with this release.</p>
      </nav>
      <article className="min-w-0 rounded-lg border p-6">
        <h1 className="mb-4 text-xl font-semibold tracking-tight">{active.title}</h1>
        <Markdown md={active.content} />
      </article>
    </div>
  )
}
