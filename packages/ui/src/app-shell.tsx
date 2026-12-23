"use client"
// The Noovoleum app shell: one app bar over one sidebar, the same in every frontend.
//   App bar  app selector / breadcrumb ................ search, theme, account
//   Sidebar  scope selector (organization), then the app's navigation
// The host passes data and its router's link elements; it never styles the frame.
import { cloneElement, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import type { CSSProperties, ReactElement, ReactNode } from "react"
import { Check, ChevronDown, ChevronRight, ChevronsUpDown, LogOut, Moon, PanelLeft, Search, Sun, X } from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList, CommandSeparator } from "@ui-sdk/react/command"
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer"
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu"
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip"
import { AppIcon } from "./app-icon.js"
import { cn } from "./cn.js"
import { iconButton, setTheme, ThemeToggle, useHtmlDark } from "./theme.js"

/** A Noovoleum app. The mark comes from `id`; `icon` is only for apps without one. */
export type ShellApp = { id: string; title: string; href: string; description?: string; icon?: ReactNode }
/** The app being rendered never links to itself, so it needs no `href`. */
type CurrentApp = Omit<ShellApp, "href">
/** One step of the breadcrumb. `link` is the router's link element without children; the last step has none. */
export type Crumb = { label: string; link?: ReactElement; title?: string }
export type NavItem = { title: string; icon: LucideIcon; link: ReactElement; active?: boolean; count?: number }
/** A group with a `label` folds: only the one holding the current page starts open, or the first when none does.
 *  A group without one always shows. `name` is what screen readers hear. */
export type NavGroup = { name: string; label?: string; items: NavItem[]; bottom?: boolean }
/** `keywords` are extra words the search finds it by, such as a slug. */
export type ScopeItem = { id: string; name: string; detail?: string; keywords?: string[] }
export type ShellAccount = { name: string; email: string; badge?: string; items?: { title: string; icon: LucideIcon; link: ReactElement }[]; onSignOut: () => void }

const popup =
  "z-50 origin-(--transform-origin) rounded-lg border bg-popover text-popover-foreground shadow-md outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0"
const row = "flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none pointer-coarse:min-h-11 [&_svg]:shrink-0"
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")

// ---------- app bar ----------

function AppSelector({ app, apps, onSelect, footer }: { app: CurrentApp; apps: ShellApp[]; onSelect?: (id: string) => void; footer?: ReactElement }) {
  const headingId = useId()
  // The current app always leads the list, so the selector is there even before any other app is available.
  const all: (CurrentApp & { href?: string })[] = [app, ...apps.filter((a) => a.id !== app.id)]
  const wide = all.length > 5
  return (
    <Popover>
      <PopoverTrigger aria-label={`Switch app (current: ${app.title})`}
        className="flex h-8 max-w-56 shrink-0 items-center gap-2 rounded-md px-1.5 text-sm font-semibold outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-open:bg-accent pointer-coarse:h-11">
        <span className="grid size-5 shrink-0 place-items-center [&_svg]:size-5">{app.icon ?? <AppIcon appId={app.id} />}</span>
        <span className="truncate max-sm:sr-only">{app.title}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} aria-labelledby={headingId}
        className={cn(popup, "max-h-(--available-height) max-w-[calc(100vw-1rem)] overflow-y-auto p-1.5", wide ? "w-[32rem]" : "w-72")}>
        <p id={headingId} className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Noovoleum apps</p>
        <nav aria-labelledby={headingId} className={cn("grid gap-0.5", wide && "sm:grid-cols-2")}>
          {all.map((a) => {
            const current = a.id === app.id
            const body = (
              <>
                <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-background [&_svg]:size-4.5">{a.icon ?? <AppIcon appId={a.id} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block leading-tight font-medium [overflow-wrap:anywhere]">{a.title}</span>
                  {a.description && <span className="mt-0.5 block text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{a.description}</span>}
                </span>
                {current && <Check className="size-4 text-primary" aria-hidden="true" />}
              </>
            )
            const look = cn(row, "gap-2.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring", current && "bg-accent")
            // The current app never navigates (a reload would drop in-page state); choosing it closes the menu.
            return current || onSelect
              ? <PopoverClose key={a.id} aria-current={current ? "true" : undefined} className={look} onClick={current ? undefined : () => onSelect?.(a.id)}>{body}</PopoverClose>
              : <a key={a.id} href={a.href} className={look}>{body}</a>
          })}
        </nav>
        {footer && <div className="mt-1.5 border-t pt-1.5"><PopoverClose render={footer} className={cn(row, "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring")} /></div>}
      </PopoverContent>
    </Popover>
  )
}

function Crumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
      {/* One line from md up. A phone stacks the last two steps, so neither is cut short. */}
      <ol className="flex min-w-0 text-sm max-md:flex-col max-md:pl-1 md:items-center">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1
          return (
            <li key={i} title={c.title} className={cn("flex min-w-0 items-center", last ? "max-md:leading-tight" : "max-md:text-xs max-md:leading-tight md:shrink-[2]", i < crumbs.length - 2 && "max-md:hidden")}>
              <span aria-hidden="true" className="px-1.5 text-muted-foreground/50 select-none max-md:hidden">/</span>
              {c.link && !last
                ? cloneElement(c.link as ReactElement<Record<string, unknown>>, { className: "truncate rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", children: c.label })
                : <span aria-current={last ? "page" : undefined} className={cn("truncate", last ? "font-medium" : "text-muted-foreground")}>{c.label}</span>}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

function AccountMenu({ name, email, badge, items = [], onSignOut }: ShellAccount) {
  const dark = useHtmlDark()
  const item = cn(row, "data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground")
  return (
    <Menu>
      <MenuTrigger aria-label="Account menu" className="grid size-8 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11">
        <span className="grid size-7 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{initials(name || email)}</span>
      </MenuTrigger>
      <MenuContent align="end" sideOffset={6} className={cn(popup, "w-64 p-1.5")}>
        <div className="px-2 pt-1 pb-2">
          <div className="truncate text-sm font-semibold">{name}</div>
          <div className="truncate text-xs text-muted-foreground">{email}</div>
          {badge && <div className="mt-1.5 inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">{badge}</div>}
        </div>
        <MenuSeparator className="-mx-1.5 mb-1.5 h-px bg-border" />
        {items.map((i) => <MenuItem key={i.title} className={item} render={cloneElement(i.link as ReactElement<{ children?: ReactNode }>, { children: <><i.icon aria-hidden="true" />{i.title}</> })} />)}
        {/* The bar has no room for the theme button on a phone. */}
        <MenuItem className={cn(item, "sm:hidden")} onClick={() => setTheme(!dark)}>{dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}{dark ? "Light theme" : "Dark theme"}</MenuItem>
        <MenuItem className={item} onClick={() => onSignOut()}><LogOut aria-hidden="true" />Sign out</MenuItem>
      </MenuContent>
    </Menu>
  )
}

// ---------- sidebar ----------

const Side = createContext({ rail: false, close: () => {} })

/** What the navigation below it is about, usually the organization. Goes in the shell's `scope`. */
export function ScopeSelector({ label, items, current, onSelect, actions = [] }: {
  /** The kind of thing being chosen, in lower case: "organization". */
  label: string
  items: ScopeItem[]
  current?: ScopeItem
  onSelect: (id: string) => void
  actions?: { title: string; icon: LucideIcon; onSelect: () => void }[]
}) {
  const { rail, close } = useContext(Side)
  const [open, setOpen] = useState(false)
  const pick = (f: () => void) => () => { setOpen(false); close(); f() }
  const tile = (s: ScopeItem, size: string) => <span aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-md bg-primary/10 font-semibold text-primary", size)}>{initials(s.name)}</span>
  const option = cn(row, "data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground")
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label={`Switch ${label} (current: ${current?.name ?? "none"})`} title={rail ? current?.name : undefined}
        className={cn("flex w-full items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          rail ? "h-8 justify-center" : "h-10 border bg-background px-1.5 pointer-coarse:h-12 shadow-xs transition-colors hover:bg-accent data-open:bg-accent dark:bg-input/30")}>
        {tile(current ?? { id: "", name: "?" }, "size-6 text-[10px]")}
        {!rail && <>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] leading-tight font-semibold">{current?.name ?? `Choose ${label}`}</span>
            {current?.detail && <span className="block truncate text-[11px] leading-tight text-muted-foreground">{current.detail}</span>}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </>}
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className={cn(popup, "w-72 max-w-[calc(100vw-1rem)]")}>
        <Command autoHighlight>
          <div className="flex h-10 items-center gap-2 border-b px-3 pointer-coarse:h-11">
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <CommandInput placeholder={`Find ${label}…`} aria-label={`Find ${label}`} className="h-full w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          </div>
          <CommandEmpty className="px-3 py-6 text-center text-sm text-muted-foreground empty:hidden">{`No ${label} found.`}</CommandEmpty>
          <CommandList className="max-h-72 overflow-y-auto p-1.5">
            {items.map((s) => (
              <CommandItem key={s.id} value={s.id} keywords={[s.name, ...(s.keywords ?? [])]} onSelect={pick(() => onSelect(s.id))} aria-current={s.id === current?.id ? "true" : undefined} className={option}>
                {tile(s, "size-6 text-[10px]")}
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                {s.detail && <span className="max-w-2/5 truncate text-xs text-muted-foreground">{s.detail}</span>}
                <Check aria-hidden="true" className={cn("text-primary!", s.id !== current?.id && "invisible")} />
              </CommandItem>
            ))}
            {actions.length > 0 && items.length > 0 && <CommandSeparator className="-mx-1.5 my-1.5 h-px bg-border" />}
            {actions.map((a) => <CommandItem key={a.title} value={a.title} onSelect={pick(a.onSelect)} className={option}><a.icon aria-hidden="true" />{a.title}</CommandItem>)}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

const badge = "rounded-full bg-primary/10 px-1.5 text-[11px] font-semibold text-primary tabular-nums"

function SideNav({ scope, nav, rail, close }: { scope?: ReactNode; nav: NavGroup[]; rail: boolean; close: () => void }) {
  const groups = nav.filter((g) => g.items.length > 0)
  const folding = groups.filter((g) => g.label)
  // Moving to another group opens it and folds the one left behind; until then a group stays as the person set it.
  const here = folding.find((g) => g.items.some((n) => n.active)) ?? folding[0]
  // `open` alone is not enough: React only writes it when it changes, and the person may have folded or opened a group by hand.
  const navRef = useRef<HTMLElement>(null)
  const page = groups.flatMap((g) => g.items.filter((n) => n.active).map((n) => `${g.name}/${n.title}`))[0]
  useLayoutEffect(() => {
    navRef.current?.querySelectorAll("details").forEach((d) => { d.open = d.dataset.group === here?.name })
  }, [page, here?.name])
  const list = (g: NavGroup) => (
    <ul aria-label={g.name} className="grid">
      {g.items.map((n) => {
        const link = cloneElement(n.link as ReactElement<Record<string, unknown>>, {
          "aria-current": n.active ? "page" : undefined,
          className: cn("flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-[13px] outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring pointer-coarse:h-11 [&_svg]:size-3.5 [&_svg]:shrink-0",
            rail && "justify-center", n.active ? "bg-sidebar-accent font-medium [&_svg]:text-primary" : "text-sidebar-foreground/80 hover:text-sidebar-foreground [&_svg]:text-muted-foreground"),
          children: <>
            <n.icon aria-hidden="true" />
            <span className={rail ? "sr-only" : "min-w-0 flex-1 truncate"}>{n.title}</span>
            {!rail && !!n.count && <span className={badge}>{n.count}</span>}
          </>,
        })
        return (
          <li key={n.title} className="min-w-0">
            {rail
              ? <Tooltip delay={0}><TooltipTrigger render={link} /><TooltipContent side="right" sideOffset={8} className="z-50 rounded-md bg-foreground px-2.5 py-1 text-xs text-background">{n.title}</TooltipContent></Tooltip>
              : link}
          </li>
        )
      })}
    </ul>
  )
  return (
    <Side.Provider value={{ rail, close }}>
      {scope && <div className="p-2 pb-0">{scope}</div>}
      <nav ref={navRef} aria-label="Main" className="flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto p-2">
        {groups.map((g) => {
          if (!g.label) return <div key={g.name} className={cn(g.bottom && "mt-auto")}>{list(g)}</div>
          const waiting = g.items.reduce((n, i) => n + (i.count ?? 0), 0)
          return (
            <details key={g.name} data-group={g.name} open={g === here} className={cn("group/fold", g.bottom && "mt-auto")}>
              <summary title={rail ? g.label : undefined}
                className={cn("flex h-7 cursor-default list-none items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none transition-colors select-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring pointer-coarse:h-11 [&::-webkit-details-marker]:hidden", rail && "justify-center")}>
                <span className={rail ? "sr-only" : "min-w-0 flex-1 truncate"}>{g.label}</span>
                {/* A folded group still says that something in it waits. */}
                {!rail && waiting > 0 && <span className={cn(badge, "group-open/fold:hidden")}>{waiting}</span>}
                <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 transition-transform group-open/fold:rotate-90 motion-reduce:transition-none" />
              </summary>
              {list(g)}
            </details>
          )
        })}
      </nav>
    </Side.Provider>
  )
}

// ---------- shell ----------

const RAIL_KEY = "noov.shell.rail"
const PHONE = "(width < 48rem)"
const savedRail = () => { try { return localStorage.getItem(RAIL_KEY) === "1" } catch { return false } }
const onPhoneChange = (f: () => void) => {
  const phone = matchMedia(PHONE)
  phone.addEventListener("change", f)
  return () => phone.removeEventListener("change", f)
}
const never = () => () => {}

export function AppShell({ app, apps = [], onSelectApp, appsFooter, crumbs, onSearch, account, actions, scope, nav, fullBleed = false, height, children }: {
  app: CurrentApp
  /** The other apps this person can open; the host supplies them and each app controls its own access. */
  apps?: ShellApp[]
  /** Client-side switching. Without it, other apps are plain links. */
  onSelectApp?: (id: string) => void
  /** Link element at the foot of the app list, such as "All my apps". */
  appsFooter?: ReactElement
  crumbs: Crumb[]
  /** Opens the host's command palette, from the search button or Ctrl/Cmd+K. */
  onSearch?: () => void
  account?: ShellAccount
  /** Extra controls before the theme button. Navigation and counts belong in the sidebar. */
  actions?: ReactNode
  scope?: ReactNode
  nav: NavGroup[]
  /** The page fills the frame and scrolls itself, such as a map or an embedded reference. */
  fullBleed?: boolean
  /** A preview of this height instead of the whole window; global shortcuts stay off. */
  height?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const preview = height !== undefined
  // The server and the first client render agree; what only the browser knows follows before paint.
  const [rail, setRail] = useState(false)
  useLayoutEffect(() => { if (!preview) setRail(savedRail()) }, [preview])
  const phone = useSyncExternalStore(onPhoneChange, () => matchMedia(PHONE).matches, () => false)
  const mac = useSyncExternalStore(never, () => /Mac/.test(navigator.platform), () => false)
  const sideId = useId()
  const toggler = useRef<HTMLButtonElement>(null)
  const Main = preview ? "div" : "main" // a preview is not the page's landmark
  const close = useCallback(() => setOpen(false), [])
  const toggle = useCallback(() => {
    if (phone) return setOpen((o) => !o)
    setRail(!rail)
    if (!preview) try { localStorage.setItem(RAIL_KEY, rail ? "0" : "1") } catch { /* storage blocked: lasts for this page */ }
  }, [phone, rail, preview])

  useEffect(() => {
    if (preview) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      const run = key === "b" ? toggle : key === "k" ? onSearch : undefined
      if (run) { e.preventDefault(); run() }
    }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [preview, toggle, onSearch])
  // The drawer is the phone sidebar: rotating or widening past the breakpoint closes it.
  useEffect(close, [phone, close])

  return (
    <div data-slot="app-shell" style={{ "--shell-height": height ?? "100dvh" } as CSSProperties}
      className={cn("flex flex-col bg-background text-foreground", preview ? "isolate h-(--shell-height) overflow-auto" : "min-h-(--shell-height)")}>
      <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-1 border-b bg-background px-2">
        {/* Moves focus itself: the fragment may belong to the page or its router. */}
        {!preview && <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus() }} className="sr-only rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground focus:not-sr-only focus:absolute focus:left-2 focus:z-30">Skip to content</a>}
        <button ref={toggler} type="button" className={iconButton} aria-label="Toggle sidebar" aria-expanded={phone ? open : !rail} aria-controls={phone ? undefined : sideId} onClick={toggle}><PanelLeft aria-hidden="true" /></button>
        <AppSelector app={app} apps={apps} onSelect={onSelectApp} footer={appsFooter} />
        <Crumbs crumbs={crumbs} />
        <div className="flex shrink-0 items-center gap-1">
          {onSearch && (
            <button type="button" onClick={onSearch} aria-label="Open search" aria-keyshortcuts={preview ? undefined : "Meta+K Control+K"}
              className={cn(iconButton, "md:mr-1 md:w-56 md:justify-start md:gap-2 md:border md:px-2.5 md:text-sm md:shadow-xs md:max-lg:w-40")}>
              <Search aria-hidden="true" /><span aria-hidden="true" className="max-md:hidden">Search</span>
              {!preview && <kbd aria-hidden="true" className="ml-auto rounded border bg-muted px-1.5 font-mono text-[10px] max-md:hidden">{mac ? "⌘K" : "Ctrl K"}</kbd>}
            </button>
          )}
          {actions}
          <ThemeToggle className={account && "max-sm:hidden"} />
          {account && <AccountMenu {...account} />}
        </div>
      </header>
      <div className="flex flex-1">
        <aside id={sideId} data-slot="app-sidebar" data-rail={rail || undefined}
          className={cn("sticky top-12 hidden h-[calc(var(--shell-height)-3rem)] shrink-0 flex-col self-start border-r bg-sidebar text-sidebar-foreground md:flex", rail ? "w-12" : "w-56")}>
          <SideNav scope={scope} nav={nav} rail={rail} close={close} />
        </aside>
        <Drawer side="left" open={open} onOpenChange={setOpen}>
          <DrawerBackdrop className="fixed inset-0 z-50 bg-black/50" />
          {/* A link may lead to a page with a shell of its own; the button that opened this drawer is then gone. */}
          <DrawerContent finalFocus={() => toggler.current ?? document.getElementById("main")} className="flex h-full w-72 max-w-[85vw] flex-col border-r bg-sidebar text-sidebar-foreground shadow-lg outline-none"
            onClick={(e) => { if ((e.target as Element).closest("a")) close() }}>
            <DrawerTitle className="sr-only">Sidebar</DrawerTitle>
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b pr-1 pl-4 text-sm font-semibold">
              <span className="truncate">{app.title}</span>
              <button type="button" className={iconButton} aria-label="Close sidebar" onClick={close}><X aria-hidden="true" /></button>
            </div>
            <SideNav scope={scope} nav={nav} rail={false} close={close} />
          </DrawerContent>
        </Drawer>
        <Main id={preview ? undefined : "main"} tabIndex={-1}
          className={cn("min-w-0 flex-1 outline-none", fullBleed && "h-[calc(var(--shell-height)-3rem)] overflow-hidden")}>
          {fullBleed ? children : <div className="mx-auto flex w-full max-w-[75rem] flex-col gap-4 px-4 py-5 md:px-8 md:py-7">{children}</div>}
        </Main>
      </div>
    </div>
  )
}
