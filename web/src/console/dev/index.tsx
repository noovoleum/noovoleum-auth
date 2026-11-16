import { Link } from "@tanstack/react-router"
import { FileCode2, BookOpen, Palette, ImageIcon } from "lucide-react"

const CARDS = [
  {
    to: "/dev/design-system",
    icon: Palette,
    title: "Design system",
    note: "Every console component, live, in both themes — colors, typography, buttons, forms, tables, overlays, icons, radius.",
  },
  {
    to: "/dev/docs",
    icon: BookOpen,
    title: "Docs",
    note: "Repo markdown, loaded live from the checkout: README, contract, clients.",
  },
  {
    href: "/docs",
    icon: FileCode2,
    title: "API reference",
    note: "Scalar rendering /v1/openapi.json + the Better Auth schema. Served by the server at /docs.",
  },
  {
    href: "/design/",
    icon: ImageIcon,
    title: "Design board & mockups (static)",
    note: "Suite-wide design board, G1-G3 element sheets and screen mockups — served when the design/ static mount is enabled in the deployment.",
  },
]

export function DevIndex() {
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Dev</h1>
        <p className="text-sm text-muted-foreground">
          Developer surfaces for noovoleum-auth. This section ships in dev builds only — production bundles redirect to the console.
        </p>
      </header>
      <div className="grid gap-3 sm:grid-cols-2">
        {CARDS.map((c) => {
          const inner = (
            <>
              <c.icon className="size-4 text-primary" />
              <p className="font-medium">{c.title}</p>
              <p className="text-sm text-muted-foreground">{c.note}</p>
            </>
          )
          const cls = "flex flex-col gap-1 rounded-lg border p-4 transition-colors hover:bg-accent"
          return c.to
            ? <Link key={c.title} to={c.to} className={cls}>{inner}</Link>
            : <a key={c.title} href={c.href} target="_blank" rel="noreferrer" className={cls}>{inner}</a>
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Parity with ucollect-nexus: design system, docs, API reference. MSW scenario panel is nexus-specific and not ported.
      </p>
    </div>
  )
}

// Icon import kept for the layout nav; Boxes is used by DevLayout's header too.
export { Boxes }
