import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { meAtom } from "../data"
import { Link } from "@tanstack/react-router"
import { FileCode2, BookOpen, Palette } from "lucide-react"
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
    title: "Internal docs",
    note: "Engineering and operations documentation.",
  },
  {
    to: "/dev/integration", icon: BookOpen, title: "Integration guides", note: "Public wire contract and SDK guides.",
  },
  {
    to: "/dev/api",
    icon: FileCode2,
    title: "API reference",
    note: "Search sign-in, OAuth, app registration, and the approvals draft in one API reference.",
  },
] as const

export function DevIndex() {
  const me = useAtomValue(meAtom)
  const profile = AsyncResult.isSuccess(me) ? me.value : undefined
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Dev</h1>
        <p className="text-sm text-muted-foreground">
          API reference and integration guides. Internal tools are shown when you have access.
        </p>
      </header>
      <div className="grid gap-3 sm:grid-cols-2">
        {CARDS.filter((c) => c.to === "/dev/docs" ? profile?.devDocsRead : c.to === "/dev/design-system" ? profile?.devDesignRead : true).map((c) => (
          <Link key={c.title} to={c.to} className="flex flex-col gap-1 rounded-lg border p-4 transition-colors hover:bg-accent">
            <c.icon className="size-4 text-primary" />
            <p className="font-medium">{c.title}</p>
            <p className="text-sm text-muted-foreground">{c.note}</p>
          </Link>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Parity with ucollect-nexus: design system, docs, API reference. MSW scenario panel is nexus-specific and not ported.
      </p>
    </div>
  )
}

