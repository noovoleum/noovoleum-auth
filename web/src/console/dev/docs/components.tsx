import { useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react"
import { Check, Copy, ExternalLink, Info, Link as LinkIcon, TriangleAlert } from "lucide-react"
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger, cn } from "@noovoleum/ui"
import { REPOSITORY, resolve, type DocEntry } from "./entry"

// The map from Markdown elements to our own parts, for .md and .mdx alike (passed to every compiled document).
// Its two style rules (code colours, line length) are in docs.css, imported by the console's stylesheet: the private
// documents build brings no stylesheet, so it must not be only this file's importer.
// A page owns its address: it gives `href` for a link and `go` for a click.
export type Go = (slug: string, hash?: string) => void
export type DocComponents = (doc: DocEntry, docs: DocEntry[], href: (slug: string) => string, go: Go) => MDXComponents

const LINK = "font-medium text-foreground underline underline-offset-2 decoration-border hover:decoration-foreground"
const HEADING = "group scroll-mt-24 font-semibold tracking-tight"
const SIZES = { h1: "text-2xl", h2: "mt-8 text-lg", h3: "mt-6 text-base", h4: "mt-4 text-sm" } as const
const external = (href: string) => !href.startsWith("#") && /^[a-z][a-z0-9+.-]*:/i.test(href)
/** A left click without a modifier key goes through `fn` (the page moves itself); anything else is the browser's (a new tab). */
export const follow = (fn: () => void) => (e: MouseEvent<HTMLAnchorElement>) => {
  if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); fn() }
}

export function Heading({ as: Tag = "h2", id, children }: { as?: "h1" | "h2" | "h3" | "h4"; id?: string; children?: ReactNode }) {
  return (
    <Tag id={id} className={cn(HEADING, SIZES[Tag])}>
      {children}
      {id && (
        <a href={`#${id}`} aria-label="Link to this section" className="ml-1.5 inline-flex align-baseline text-muted-foreground opacity-0 max-xl:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground">
          <LinkIcon aria-hidden className="size-3.5" />
        </a>
      )}
    </Tag>
  )
}

function CodeBlock({ children, className, style, ...props }: ComponentProps<"pre">) {
  const ref = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ref.current?.textContent ?? "")
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // No clipboard here (an insecure context): the code stays on screen to copy by hand.
    }
  }
  return (
    <div className="group relative my-4">
      {/* The build sets the colour variables (docs.css reads them); `pr-10` keeps the last characters clear of the button. */}
      <pre ref={ref} {...props} className={cn("overflow-x-auto rounded-lg border bg-muted p-3 pr-10 font-mono text-xs leading-relaxed", className)} style={style}>{children}</pre>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Copy code" onClick={copy} className="absolute top-1 right-1 text-muted-foreground hover:text-foreground">
        {copied ? <Check /> : <Copy />}
      </Button>
      <span role="status" className="sr-only">{copied ? "Copied" : ""}</span>
    </div>
  )
}

/** A box for a note or a warning. No coloured edge: the icon and its title carry the kind. */
export function Callout({ kind = "note", title, children }: { kind?: "note" | "warning"; title?: string; children?: ReactNode }) {
  const Icon = kind === "warning" ? TriangleAlert : Info
  return (
    <aside className="my-4 flex gap-3 rounded-lg border bg-card p-4">
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", kind === "warning" ? "text-tone-warning" : "text-tone-info")} />
      <div className="min-w-0 text-sm [&_p]:my-1 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">
        {title && <p className="font-medium">{title}</p>}
        {children}
      </div>
    </aside>
  )
}

export const docComponents: DocComponents = (doc, docs, href, go) => {
  const byFile = new Map(docs.map((d) => [d.file, d]))
  const link = ({ href: to = "", children, ...rest }: ComponentProps<"a">) => {
    if (to.startsWith("#")) return <a {...rest} href={to} className={LINK}>{children}</a>
    if (external(to)) {
      return <a {...rest} href={to} target="_blank" rel="noopener noreferrer" className={cn(LINK, "whitespace-nowrap")}>{children}<ExternalMark label="opens in a new tab" /></a>
    }
    const { path, hash } = resolve(doc.file, to)
    const found = byFile.get(path)
    if (found) {
      return (
        <a {...rest} href={`${href(found.slug)}${hash ? `#${hash}` : ""}`} className={LINK} onClick={follow(() => go(found.slug, hash))}>{children}</a>
      )
    }
    // Any other relative link is a file of the repository: GitHub shows it.
    return <a {...rest} href={`${REPOSITORY}blob/main/${path}${hash ? `#${hash}` : ""}`} target="_blank" rel="noopener noreferrer" className={cn(LINK, "whitespace-nowrap")}>{children}<ExternalMark label="on GitHub, opens in a new tab" /></a>
  }
  return {
    h1: ({ id, children }) => <Heading as="h1" id={id}>{children}</Heading>,
    h2: ({ id, children }) => <Heading as="h2" id={id}>{children}</Heading>,
    h3: ({ id, children }) => <Heading as="h3" id={id}>{children}</Heading>,
    h4: ({ id, children }) => <Heading as="h4" id={id}>{children}</Heading>,
    p: ({ children }) => <p className="my-3">{children}</p>,
    a: link,
    ul: ({ children }) => <ul className="my-3 list-disc space-y-1.5 pl-6 [&_ul]:list-[circle] [&_ul_ul]:list-[square]">{children}</ul>,
    ol: ({ start, children }) => <ol start={start} className="my-3 list-decimal space-y-1.5 pl-6 [&_ol]:list-[lower-alpha] [&_ol_ol]:list-[lower-roman]">{children}</ol>,
    li: ({ children }) => <li className="[&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">{children}</li>,
    input: (props) => (props.type === "checkbox" ? <input {...props} readOnly className="mr-1.5 size-3.5 translate-y-px accent-primary" /> : <input {...props} />),
    blockquote: ({ children }) => <blockquote className="my-4 rounded-lg bg-muted px-4 py-3 text-muted-foreground [&_p]:my-1.5">{children}</blockquote>,
    // The shared table parts: the box they sit in clips to its corners and the table scrolls inside it on a phone.
    // Prose cells wrap and start at the top; the parts' own padding, heading and lines stay.
    table: ({ children }) => (
      <div className="my-4 overflow-hidden rounded-lg border">
        <Table>{children}</Table>
      </div>
    ),
    thead: ({ children }) => <TableHeader>{children}</TableHeader>,
    tbody: ({ children }) => <TableBody>{children}</TableBody>,
    tr: ({ children }) => <TableRow>{children}</TableRow>,
    th: ({ children }) => <TableHead className="whitespace-normal align-top">{children}</TableHead>,
    td: ({ children }) => <TableCell className="whitespace-normal align-top">{children}</TableCell>,
    img: ({ src = "", alt }) => <img src={external(src) ? src : `https://raw.githubusercontent.com/noovoleum/noovoleum-auth/main/${resolve(doc.file, src).path}`} alt={alt ?? ""} loading="lazy" className="my-4 max-w-full rounded-lg border" />,
    hr: () => <hr className="my-8 border-border" />,
    pre: (props) => <CodeBlock {...props} />,
    code: ({ className, ...props }) => <code {...props} className={className?.includes("language-") ? className : "rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em]"} />,
    // Parts for .mdx documents.
    Callout, Tabs, TabsList, TabsTrigger, TabsContent,
  }
}

function ExternalMark({ label }: { label: string }) {
  return <span className="inline-flex items-center gap-0.5"><ExternalLink aria-hidden className="size-3 shrink-0" /><span className="sr-only"> ({label})</span></span>
}
