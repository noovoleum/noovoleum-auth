import { useCallback, useEffect, useMemo, useState } from "react"
import type { ReactNode } from "react"
import {
  Activity, AppWindow, Bell, Compass, FileCode2, FlaskConical, Gauge, Hourglass, Inbox, Keyboard, LayoutDashboard, LogIn,
  Menu, MousePointerClick, Palette, PanelLeft, Search, Settings2, Shapes, ShieldAlert, Table, Tag, TextCursor,
  TextCursorInput, TrendingUp, Type, Megaphone, ClipboardList, ChartSpline,
  CircleDot, CommandIcon, IdCard, ListOrdered, LoaderCircle, MapPinned, TextQuote, ToggleRight, PanelTop,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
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
import { InputGroupsPage, KbdTooltipsPage, MetersPage } from "./atoms"
import {
  ConfirmButtonPage, ConfirmRecipesPage, EmptyStatesPage, FormPatternsPage, PaginationPage, StatCardsPage, ToastRecipesPage,
} from "./molecules"
import {
  CommandMenuPage, HoverCardPage, ProgressPage, RadioGroupPage, TextareaPage, ToggleGroupPage,
} from "./primitives"
import { MapTemplatePage } from "./map"
import { AppShellPage } from "./app-shell"
import {
  ActivityFeedPage, ListDetailPage, SettingsPatternPage, SignInSpecimenPage,
} from "./organisms"
import { LevelTag } from "./shared"
import type { Level } from "./shared"
import { ChartsPage } from "./charts"
import { ApiReferencePage } from "../api-reference"

// Design-system board: an inner app shell — sidebar navigation, one section
// per page, / finds. Pages sync to the URL hash so sections are linkable.
// Taxonomy is atomic design: atoms → molecules (atoms composed) → organisms (whole screens/regions).

const GROUPS = ["Foundations", "Atoms", "Molecules", "Organisms", "Reference"] as const
type Group = (typeof GROUPS)[number]

const GROUP_LEVEL: Record<Group, Level> = {
  Foundations: "foundation", Atoms: "atom", Molecules: "molecule", Organisms: "organism", Reference: "reference",
}

type DsPage = {
  id: string
  title: string
  group: Group
  icon: LucideIcon
  keywords: string[]
  render: () => ReactNode
}

const PAGES: DsPage[] = [
  // Foundations
  { id: "colors", title: "Colors", group: "Foundations", icon: Palette, keywords: ["token", "swatch", "palette", "theme"], render: () => <ColorsPage /> },
  { id: "typography", title: "Typography", group: "Foundations", icon: Type, keywords: ["font", "scale", "heading"], render: () => <TypographyPage /> },
  { id: "icons", title: "Icons & radius", group: "Foundations", icon: Shapes, keywords: ["lucide", "radius", "skeleton", "shape"], render: () => <IconsPage /> },
  // Atoms
  { id: "buttons", title: "Buttons", group: "Atoms", icon: MousePointerClick, keywords: ["cta", "variant", "size", "action", "atom"], render: () => <ButtonsPage /> },
  { id: "badges", title: "Badges", group: "Atoms", icon: Tag, keywords: ["status", "label", "chip", "atom"], render: () => <BadgesPage /> },
  { id: "forms", title: "Form controls", group: "Atoms", icon: TextCursorInput, keywords: ["input", "select", "switch", "checkbox", "field", "validation", "atom"], render: () => <FormsPage /> },
  { id: "input-groups", title: "Input groups", group: "Atoms", icon: TextCursor, keywords: ["input", "prefix", "suffix", "addon", "file", "upload", "size", "password", "reveal", "atom"], render: () => <InputGroupsPage /> },
  { id: "kbd-tooltips", title: "Kbd & tooltips", group: "Atoms", icon: Keyboard, keywords: ["kbd", "keyboard", "shortcut", "hotkey", "tooltip", "hint", "delay", "atom"], render: () => <KbdTooltipsPage /> },
  { id: "textarea", title: "Textarea", group: "Atoms", icon: TextQuote, keywords: ["textarea", "multiline", "note", "comment", "composer", "counter", "autosize", "atom"], render: () => <TextareaPage /> },
  { id: "radio-group", title: "Radio group", group: "Atoms", icon: CircleDot, keywords: ["radio", "option", "choice", "single select", "card radio", "atom"], render: () => <RadioGroupPage /> },
  { id: "toggle-group", title: "Toggle & toggle group", group: "Atoms", icon: ToggleRight, keywords: ["toggle", "pressed", "segmented", "view switcher", "filter chips", "toolbar", "bold", "atom"], render: () => <ToggleGroupPage /> },
  { id: "hover-card", title: "Hover card", group: "Atoms", icon: IdCard, keywords: ["hover", "preview", "mention", "profile card", "peek", "atom"], render: () => <HoverCardPage /> },
  { id: "progress", title: "Progress", group: "Atoms", icon: LoaderCircle, keywords: ["progress", "upload", "indeterminate", "stepper", "loading bar", "atom"], render: () => <ProgressPage /> },
  { id: "command-menu", title: "Command menu", group: "Atoms", icon: CommandIcon, keywords: ["cmdk", "command", "palette", "cmd k", "search", "picker", "combobox", "shortcut", "atom"], render: () => <CommandMenuPage /> },
  { id: "meters", title: "Meters & progress", group: "Atoms", icon: Gauge, keywords: ["meter", "progress", "bar", "ring", "gauge", "fill", "quota", "segmented", "stacked", "atom"], render: () => <MetersPage /> },
  // Molecules
  { id: "cards", title: "Cards", group: "Molecules", icon: LayoutDashboard, keywords: ["stat", "container", "overview", "molecule"], render: () => <CardsPage /> },
  { id: "stat-cards", title: "Stat cards", group: "Molecules", icon: TrendingUp, keywords: ["kpi", "metric", "trend", "sparkline", "delta", "dashboard", "molecule"], render: () => <StatCardsPage /> },
  { id: "overlays", title: "Overlays", group: "Molecules", icon: AppWindow, keywords: ["dialog", "modal", "confirm", "sheet", "popover", "dropdown", "menu", "molecule"], render: () => <OverlaysPage /> },
  { id: "navigation", title: "Navigation", group: "Molecules", icon: Compass, keywords: ["tabs", "breadcrumb", "collapsible", "command", "scroll", "palette", "molecule"], render: () => <NavigationPage /> },
  { id: "feedback", title: "Alerts & toasts", group: "Molecules", icon: Bell, keywords: ["toast", "notification", "alert", "promise", "molecule"], render: () => <FeedbackPage /> },
  { id: "form-patterns", title: "Form patterns", group: "Molecules", icon: ClipboardList, keywords: ["login", "invite", "validation", "filter", "toolbar", "search", "form", "molecule"], render: () => <FormPatternsPage /> },
  { id: "confirm-recipes", title: "Confirmation recipes", group: "Molecules", icon: ShieldAlert, keywords: ["confirm", "destructive", "delete", "popover", "undo", "type to confirm", "danger", "molecule"], render: () => <ConfirmRecipesPage /> },
  { id: "confirm-button", title: "Confirm button", group: "Molecules", icon: Hourglass, keywords: ["confirm", "hold", "press and hold", "double click", "type to confirm", "destructive", "gesture", "molecule"], render: () => <ConfirmButtonPage /> },
  { id: "empty-states", title: "Empty states", group: "Molecules", icon: Inbox, keywords: ["empty", "zero", "first run", "no results", "blank", "molecule"], render: () => <EmptyStatesPage /> },
  { id: "toast-recipes", title: "Toast recipes", group: "Molecules", icon: Megaphone, keywords: ["toast", "undo", "retry", "promise", "sticky", "loading", "molecule"], render: () => <ToastRecipesPage /> },
  { id: "pagination", title: "Pagination", group: "Molecules", icon: ListOrdered, keywords: ["pagination", "pager", "page", "next", "previous", "load more", "cursor", "rows per page", "molecule"], render: () => <PaginationPage /> },
  // Organisms
  { id: "app-shell", title: "App shell (@noovoleum/ui)", group: "Organisms", icon: PanelTop, keywords: ["top bar", "header", "app switcher", "launcher", "app selector", "shell", "noovoleum/ui", "package", "shared", "organism"], render: () => <AppShellPage /> },
  { id: "map-template", title: "Map tile template", group: "Organisms", icon: MapPinned, keywords: ["map", "tile", "marker", "pin", "cluster", "popup", "legend", "zone", "polygon", "layer", "zoom", "bottom sheet", "fleet", "station", "appadmin", "organism"], render: () => <MapTemplatePage /> },
  { id: "data-table", title: "Data table", group: "Organisms", icon: Table, keywords: ["grid", "rows", "toolbar", "filter", "meter", "organism"], render: () => <DataTablePage /> },
  { id: "query-boundary", title: "Query states & boundary", group: "Organisms", icon: FlaskConical, keywords: ["loading", "pending", "empty", "error", "refetch", "boundary", "crash", "organism"], render: () => <QueryBoundaryPage /> },
  { id: "settings-page", title: "Settings page", group: "Organisms", icon: Settings2, keywords: ["settings", "preferences", "section nav", "save bar", "security", "notifications", "danger zone", "organism"], render: () => <SettingsPatternPage /> },
  { id: "list-detail", title: "List-detail split", group: "Organisms", icon: PanelLeft, keywords: ["master detail", "split", "list", "detail", "stations", "inbox", "organism"], render: () => <ListDetailPage /> },
  { id: "activity-feed", title: "Activity / audit feed", group: "Organisms", icon: Activity, keywords: ["audit", "timeline", "activity", "log", "events", "history", "organism"], render: () => <ActivityFeedPage /> },
  { id: "sign-in", title: "Sign-in page", group: "Organisms", icon: LogIn, keywords: ["login", "sign in", "auth", "sso", "password", "oauth", "organism"], render: () => <SignInSpecimenPage /> },
  // Reference
  { id: "api-reference", title: "API reference", group: "Reference", icon: FileCode2, keywords: ["openapi", "scalar", "swagger", "endpoints", "docs"], render: () => <ApiReferencePage className="px-4" /> },
  { id: "charts", title: "Charts", group: "Reference", icon: ChartSpline, keywords: ["chart", "graph", "svg", "line", "bar", "donut", "trend", "area", "tooltip", "legend"], render: () => <ChartsPage /> },
]

function pageFromHash(): string {
  return PAGES.some((p) => p.id === location.hash.slice(1)) ? location.hash.slice(1) : "colors"
}

export function DesignSystemApp() {
  const [active, setActive] = useState(pageFromHash)
  const [findOpen, setFindOpen] = useState(false)
  const [navOpen, setNavOpen] = useState(false)

  const go = useCallback((id: string) => {
    setActive(id)
    setNavOpen(false)
    history.replaceState(history.state, "", `#${id}`)
    window.scrollTo({ top: 0 })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘K is the console's own search, in the app bar above.
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as Element).closest("input, textarea, select, [contenteditable], [role=dialog]")) {
        e.preventDefault()
        setFindOpen(true)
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

  const nav = (
    <nav aria-label="Design sections">
      {GROUPS.map((group) => (
        <div key={group} className="py-1">
          <p className="flex items-center justify-between px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {group} <span className="font-mono tabular-nums">{PAGES.filter((p) => p.group === group).length}</span>
          </p>
          {PAGES.filter((p) => p.group === group).map((p) => (
            <button key={p.id} type="button" onClick={() => go(p.id)} aria-current={p.id === active ? "page" : undefined}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors pointer-coarse:min-h-11 ${
                p.id === active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}>
              <p.icon className="size-4 shrink-0" /> {p.title}
            </button>
          ))}
        </div>
      ))}
    </nav>
  )

  return (
    <div className="flex flex-col gap-6 xl:flex-row">
      {/* Offsets clear the 3rem app bar. */}
      <aside className="sticky top-19 hidden max-h-[calc(100dvh-6rem)] w-52 shrink-0 self-start overflow-y-auto rounded-lg border bg-card py-2 xl:block">
        {nav}
      </aside>
      <div className="sticky top-12 z-10 -mx-4 -mt-5 flex gap-2 border-b bg-background px-4 py-2 md:-mx-8 md:-mt-7 md:px-8 xl:hidden">
        <Sheet side="left" open={navOpen} onOpenChange={setNavOpen}>
          <SheetTrigger asChild>
            <Button variant="outline" aria-label={`Sections, current: ${page.title}`} className="min-h-11 min-w-0 flex-1 justify-start">
              <Menu className="size-4" /> <span className="truncate">{page.title}</span>
              <span className="ml-auto text-xs font-normal text-muted-foreground">{page.group}</span>
            </Button>
          </SheetTrigger>
          <SheetContent className="gap-0">
            <SheetTitle className="border-b p-4">Design system</SheetTitle>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2">{nav}</div>
          </SheetContent>
        </Sheet>
        <Button variant="outline" size="icon" aria-label="Find a section" className="min-h-11 min-w-11" onClick={() => setFindOpen(true)}>
          <Search className="size-4" />
        </Button>
      </div>

      <div className="min-w-0 flex-1">
        <div className="mb-5 hidden items-center gap-2 xl:flex">
          <Button variant="outline" size="sm" className="gap-2 text-muted-foreground" onClick={() => setFindOpen(true)}>
            <Search className="size-3.5" /> Find a section
            <kbd className="pointer-events-none ml-2 rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground">/</kbd>
          </Button>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <LevelTag level={GROUP_LEVEL[page.group]} /> {page.group} · <span className="font-mono">#{page.id}</span>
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
