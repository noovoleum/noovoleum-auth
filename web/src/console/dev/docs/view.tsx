import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { cn } from "@noovoleum/ui"
import { docComponents, follow, type Go } from "./components"
import type { DocEntry } from "./entry"

// One page for every document list, public or internal: the list, the document and "On this page".
// The page that shows it owns the address: `href` for a link, `go` for a click.
type Props = { docs: DocEntry[]; doc?: string; href: (slug: string) => string; go: Go }
type Heading = { id: string; text: string; level: 2 | 3 }
const same = (a: Heading[], b: Heading[]) => a.length === b.length && a.every((h, i) => h.id === b[i]!.id && h.text === b[i]!.text && h.level === b[i]!.level)

export function DocsView({ docs, doc, href, go }: Props) {
  const listed = docs.filter((d) => d.listed !== false)
  const active = docs.find((d) => d.slug === doc) ?? listed[0]!
  const [headings, setHeadings] = useState<Heading[]>([])
  const article = useRef<HTMLDivElement>(null)
  // After a document is in the page: collect its headings, and follow the address's `#part`.
  const rendered = useCallback(() => {
    const found = [...(article.current?.querySelectorAll<HTMLElement>("h2[id], h3[id]") ?? [])]
      .map((h) => ({ id: h.id, text: h.textContent ?? "", level: Number(h.tagName[1]) as 2 | 3 }))
    setHeadings((before) => (same(before, found) ? before : found))
    const part = location.hash.slice(1) // heading ids are plain ASCII (test/docs.browser.py), so there is nothing to decode
    if (part) document.getElementById(part)?.scrollIntoView()
  }, [])
  // Each time a document is in the page. It must be this component's own effect: a parent's runs after its children
  // are attached, a sibling's would run before the article's ref is set.
  useLayoutEffect(rendered, [rendered, active.slug])
  const components = useMemo(() => docComponents(active, docs, href, go), [active, docs, href, go])
  const item = (d: DocEntry, pill: boolean) => (
    <a href={href(d.slug)} aria-current={d.slug === active.slug ? "page" : undefined} onClick={follow(() => go(d.slug))}
      className={cn("block rounded-md text-sm transition-colors", d.slug === active.slug ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground", pill ? "shrink-0 whitespace-nowrap px-3 py-1" : "px-2 py-1.5")}>
      {d.title}
    </a>
  )
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-4 lg:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)_180px]">
      <nav aria-label="Documents" className="min-w-0">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{active.category}</p>
        <ul className="hidden gap-0.5 lg:flex lg:flex-col">
          {listed.map((d) => <li key={d.slug}>{item(d, false)}</li>)}
        </ul>
        {/* On a phone the list is one row that scrolls inside itself, so it never pushes the text off the first screen. */}
        <ul className="-mx-2 flex gap-1 overflow-x-auto px-2 pb-1 lg:hidden">
          {listed.map((d) => <li key={d.slug}>{item(d, true)}</li>)}
        </ul>
      </nav>
      <article ref={article} className="doc-text min-w-0 text-sm leading-relaxed break-words">
        <active.content components={components} />
      </article>
      <aside aria-label="On this page" className="hidden xl:block min-w-0">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">On this page</p>
        <ul className="sticky top-24 max-h-[calc(100dvh-7rem)] space-y-0.5 overflow-y-auto text-sm">
          {headings.map((h) => (
            <li key={h.id} className={cn(h.level === 3 && "ml-3")}>
              <a href={`#${h.id}`} className="block py-0.5 text-muted-foreground hover:text-foreground">{h.text}</a>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  )
}
