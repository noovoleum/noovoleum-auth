import { useCallback, useEffect, useMemo, useState } from "react"
import type { ReactNode } from "react"
import {
  AppWindow, Bell, Compass, FileCode2, FlaskConical, LayoutDashboard, MousePointerClick, Palette,
  Search, Shapes, Table, Tag, TextCursorInput, Type,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command"
import {
  ColorsPage, IconsPage, TypographyPage,
} from "./foundations"
import {
  BadgesPage, ButtonsPage, CardsPage, DataTablePage, FeedbackPage, FormsPage,
  NavigationPage, OverlaysPage,
} from "./components"
import { QueryBoundaryPage } from "./patterns"
import { ApiReferencePage } from "../api-reference"

// Design-system board: an inner app shell — sidebar navigation, one section
// per page, ⌘K find. Pages sync to the URL hash so sections are linkable.

type DsPage = {
  id: string
  title: string
  group: "Foundations" | "Components" | "Patterns" | "Reference"
  icon: LucideIcon
  keywords: string[]
  render: () => ReactNode
}

const PAGES: DsPage[] = [
  { id: "colors", title: "Colors", group: "Foundations", icon: Palette, keywords: ["token", "swatch", "palette", "theme"], render: () => <ColorsPage /> },
  { id: "typography", title: "Typography", group: "Foundations", icon: Type, keywords: ["font", "scale", "heading"], render: () => <TypographyPage /> },
  { id: "icons", title: "Icons & radius", group: "Foundations", icon: Shapes, keywords: ["lucide", "radius", "skeleton", "shape"], render: () => <IconsPage /> },
  { id: "buttons", title: "Buttons", group: "Components", icon: MousePointerClick, keywords: ["cta", "variant", "size", "action"], render: () => <ButtonsPage /> },
  { id: "badges", title: "Badges", group: "Components", icon: Tag, keywords: ["status", "label", "chip"], render: () => <BadgesPage /> },
  { id: "forms", title: "Form controls", group: "Components", icon: TextCursorInput, keywords: ["input", "select", "switch", "checkbox", "field", "validation"], render: () => <FormsPage /> },
  { id: "cards", title: "Cards", group: "Components", icon: LayoutDashboard, keywords: ["stat", "container", "overview"], render: () => <CardsPage /> },
  { id: "overlays", title: "Overlays", group: "Components", icon: AppWindow, keywords: ["dialog", "modal", "confirm", "sheet", "popover", "dropdown", "menu"], render: () => <OverlaysPage /> },
  { id: "navigation", title: "Navigation", group: "Components", icon: Compass, keywords: ["tabs", "breadcrumb", "collapsible", "command", "scroll", "palette"], render: () => <NavigationPage /> },
  { id: "feedback", title: "Alerts & toasts", group: "Components", icon: Bell, keywords: ["sonner", "toast", "notification", "alert", "promise"], render: () => <FeedbackPage /> },
  { id: "data-table", title: "Data table", group: "Patterns", icon: Table, keywords: ["grid", "rows", "toolbar", "filter", "meter", "organism"], render: () => <DataTablePage /> },
  { id: "query-boundary", title: "Query states & boundary", group: "Patterns", icon: FlaskConical, keywords: ["loading", "pending", "empty", "error", "refetch", "boundary", "crash", "organism"], render: () => <QueryBoundaryPage /> },
  { id: "api-reference", title: "API reference", group: "Reference", icon: FileCode2, keywords: ["openapi", "scalar", "swagger", "endpoints", "docs"], render: () => <ApiReferencePage className="h-[calc(100vh-20rem)] min-h-[24rem] rounded-lg border bg-background" /> },
]

const GROUPS = ["Foundations", "Components", "Patterns", "Reference"] as const

function pageFromHash(): string {
  return PAGES.some((p) => p.id === location.hash.slice(1)) ? location.hash.slice(1) : "colors"
}

export function DesignSystemApp() {
  const [active, setActive] = useState(pageFromHash)
  const [findOpen, setFindOpen] = useState(false)

  const go = useCallback((id: string) => {
    setActive(id)
    history.replaceState(null, "", `#${id}`)
    window.scrollTo({ top: 0 })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setFindOpen((o) => !o)
      }
    }
    const onHash = () => setActive(pageFromHash())
    window.addEventListener("keydown", onKey)
    window.addEventListener("hashchange", onHash)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("hashchange", onHash)
    }
  }, [])

  const page = useMemo(() => PAGES.find((p) => p.id === active) ?? PAGES[0]!, [active])

  return (
    <div className="flex min-h-[calc(100vh-7.25rem)] gap-6">
      <aside className="sticky top-20 hidden h-fit w-52 shrink-0 self-start rounded-lg border bg-card py-2 lg:block">
        {GROUPS.map((group) => (
          <div key={group} className="py-1">
            <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{group}</p>
            {PAGES.filter((p) => p.group === group).map((p) => (
              <button key={p.id} type="button" onClick={() => go(p.id)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
                  p.id === active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                }`}>
                <p.icon className="size-4 shrink-0" /> {p.title}
              </button>
            ))}
          </div>
        ))}
      </aside>

      <div className="min-w-0 flex-1">
        <div className="mb-5 flex items-center gap-2">
          <Button variant="outline" size="sm" className="gap-2 text-muted-foreground" onClick={() => setFindOpen(true)}>
            <Search className="size-3.5" /> Find a section
            <kbd className="pointer-events-none ml-2 rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground">⌘K</kbd>
          </Button>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {page.group} · <span className="font-mono">#{page.id}</span>
          </span>
        </div>
        {page.render()}
      </div>

      <Dialog open={findOpen} onOpenChange={setFindOpen}>
        <DialogContent className="max-w-lg gap-0 p-0 overflow-hidden">
          <DialogTitle className="sr-only">Find a section</DialogTitle>
          <Command>
            <CommandInput placeholder="Search sections — colors, buttons, table…" />
            <CommandList className="max-h-80">
              <CommandEmpty>No matching section.</CommandEmpty>
              {GROUPS.map((group) => {
                const items = PAGES.filter((p) => p.group === group)
                return (
                  <CommandGroup key={group} heading={group}>
                    {items.map((p) => (
                      <CommandItem key={p.id} value={`${p.title} ${p.id} ${p.keywords.join(" ")}`}
                        onSelect={() => { setFindOpen(false); go(p.id) }}>
                        <p.icon className="mr-2 size-4 text-muted-foreground" />
                        {p.title}
                        <span className="ml-auto font-mono text-[10px] text-muted-foreground">#{p.id}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )
              })}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </div>
  )
}
