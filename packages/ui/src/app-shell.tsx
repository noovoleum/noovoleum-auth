"use client"
// The Noovoleum app shell: one app bar over one sidebar, the same in every frontend.
//   App bar  app / scope (organization) / breadcrumb ... search, theme, account
//   Sidebar  the pages of the area you are in; collapse at the foot. On a phone, a drawer with the app and scope in full on top
// The host passes data and its router's link elements; it never styles the frame.
import { Children, cloneElement, createContext, Fragment, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import type { CSSProperties, FocusEvent, ReactElement, ReactNode } from "react"
import { Check, ChevronDown, LogOut, Moon, PanelLeft, PanelLeftClose, PanelLeftOpen, Search, Sun, X } from "lucide-react"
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
/** `label` is an optional heading; `name` is what screen readers hear. Nothing folds: the list stays put as you move. */
export type NavGroup = { name: string; label?: string; items: NavItem[]; bottom?: boolean }
/** `keywords` are extra words the search finds it by, such as a slug. */
export type ScopeItem = { id: string; name: string; /** Its picture; the initials without one. */ image?: string; detail?: string; keywords?: string[] }
export type ShellAccount = { name: string; email: string; /** Their picture; the initials without one. */ image?: string; badge?: string; items?: { title: string; icon: LucideIcon; link: ReactElement }[]; onSignOut: () => void }

const popup =
  "z-50 origin-(--transform-origin) rounded-lg border bg-popover text-popover-foreground shadow-md outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0"
const row = "flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none pointer-coarse:min-h-11 [&_svg]:shrink-0"
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")

// ---------- app bar ----------

/** Where a selector is. `packed`: in the bar beside another one, where a phone only has room for their pictures. `drawer`: spelled out. */
const Place = createContext<"bar" | "packed" | "drawer">("bar")
const useTrigger = (bar: string) => cn("flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5 text-sm font-semibold outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-open:bg-accent pointer-coarse:h-11",
  useContext(Place) === "drawer" ? "w-full" : `max-sm:justify-center pointer-coarse:max-sm:min-w-11 ${bar}`)
/** A phone's bar has no room for it; the drawer shows it. */
const Arrow = () => <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground", useContext(Place) === "drawer" ? "ml-auto" : "max-sm:hidden")} aria-hidden="true" />

function AppSelector({ app, apps, onSelect, footer }: { app: CurrentApp; apps: ShellApp[]; onSelect?: (id: string) => void; footer?: ReactElement }) {
  const headingId = useId()
  const drawer = useContext(Place) === "drawer"
  // The current app always leads the list, so the selector is there even before any other app is available.
  const all: (CurrentApp & { href?: string })[] = [app, ...apps.filter((a) => a.id !== app.id)]
  const wide = all.length > 5
  return (
    <Popover>
      <PopoverTrigger aria-label={`Switch app (current: ${app.title})`}
        className={useTrigger("max-w-56 shrink-0")}>
        <span className="grid size-5 shrink-0 place-items-center [&_svg]:size-5">{app.icon ?? <AppIcon appId={app.id} />}</span>
        <span className={cn("truncate", !drawer && "max-sm:sr-only")}>{app.title}</span>
        <Arrow />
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

/** `inline` is the phone's copy at the top of the page, for when the bar holds a scope and has no room. */
function Crumbs({ crumbs, inline = false, className }: { crumbs: Crumb[]; inline?: boolean; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={cn("min-w-0", !inline && "flex-1", className)}>
      {/* One line from md up. A phone stacks the last two steps in the bar, so neither is cut short. */}
      <ol className={cn("flex min-w-0 text-sm", inline ? "items-center" : "max-md:flex-col max-md:pl-1 md:items-center")}>
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1
          return (
            <li key={i} title={c.title} className={cn("flex min-w-0 items-center", !last && "md:shrink-[2]", !inline && (last ? "max-md:leading-tight" : "max-md:text-xs max-md:leading-tight"), !inline && i < crumbs.length - 2 && "max-md:hidden")}>
              <span aria-hidden="true" className={cn("px-1.5 text-muted-foreground/50 select-none", inline ? i === 0 && "hidden" : "max-md:hidden")}>/</span>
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

function AccountMenu({ name, email, image, badge, items = [], onSignOut }: ShellAccount) {
  const dark = useHtmlDark()
  const item = cn(row, "data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground")
  return (
    <Menu>
      <MenuTrigger aria-label="Account menu" className="grid size-8 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11">
        {image ? <img src={image} alt="" className="size-7 rounded-full object-cover" />
          : <span className="grid size-7 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{initials(name || email)}</span>}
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

/** What the pages in the sidebar are about, usually the organization. Goes in the shell's `scope`. */
export function ScopeSelector({ label, items, current, onSelect, actions = [] }: {
  /** The kind of thing being chosen, in lower case: "organization". */
  label: string
  items: ScopeItem[]
  /** Its `detail` shows in the bar only when it is not one of `items`: the person is somewhere that is not theirs. */
  current?: ScopeItem
  onSelect: (id: string) => void
  actions?: { title: string; icon: LucideIcon; onSelect: () => void }[]
}) {
  const [open, setOpen] = useState(false)
  const packed = useContext(Place) === "packed"
  const pick = (f: () => void) => () => { setOpen(false); f() }
  const tile = (s: ScopeItem, size: string) => s.image ? <img src={s.image} alt="" className={cn("shrink-0 rounded-md object-cover outline-1 -outline-offset-1 outline-foreground/15", size)} /> : <span aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-md bg-primary/10 font-semibold text-primary", size)}>{initials(s.name)}</span>
  const option = cn(row, "data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground")
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label={`Switch ${label} (current: ${current?.name ?? "none"})`}
        className={useTrigger("max-w-72")}>
        {tile(current ?? { id: "", name: "?" }, "size-5 text-[9px]")}
        {/* A phone stacks the two, so the name keeps the width. */}
        <span className={cn("flex min-w-0 items-center gap-2 max-md:flex-col max-md:items-start max-md:gap-0 max-md:leading-tight", packed && "max-sm:sr-only")}>
          <span className="max-w-full truncate">{current?.name ?? `Choose ${label}`}</span>
          {current?.detail && !items.some((s) => s.id === current.id) && <span className="shrink-0 text-[11px] font-normal whitespace-nowrap text-muted-foreground md:rounded md:border md:px-1">{current.detail}</span>}
        </span>
        <Arrow />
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

// ---------- sidebar ----------

const sideRow = "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-[13px] outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring pointer-coarse:h-11 [&_svg]:size-3.5 [&_svg]:shrink-0"
const railTouch = "pointer-coarse:px-px" // leaves 44 px of the 48
const smallPrint = "min-w-0 truncate text-[11px] text-muted-foreground tabular-nums"
const sideIdle = "text-sidebar-foreground/80 hover:text-sidebar-foreground [&_svg]:text-muted-foreground"

function SideNav({ nav, rail }: { nav: NavGroup[]; rail: boolean }) {
  return (
    <nav aria-label="Main" className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto p-2", rail && railTouch)}>
      {nav.filter((g) => g.items.length > 0).map((g, i) => (
        <div key={g.name} className={cn(g.bottom && "mt-auto")}>
          {g.label && (rail ? i > 0 && <div aria-hidden="true" className="mx-1 mb-3 h-px bg-sidebar-border" />
            : <p aria-hidden="true" className="px-2 pb-1 text-xs font-medium text-muted-foreground">{g.label}</p>)}
          <ul aria-label={g.name} className="grid">
            {g.items.map((n) => {
              const link = cloneElement(n.link as ReactElement<Record<string, unknown>>, {
                "aria-current": n.active ? "page" : undefined,
                className: cn(sideRow, rail && "justify-center", n.active ? "bg-sidebar-accent font-medium [&_svg]:text-primary" : sideIdle),
                children: <>
                  <n.icon aria-hidden="true" />
                  <span className={rail ? "sr-only" : "min-w-0 flex-1 truncate"}>{n.title}</span>
                  {!rail && !!n.count && <span className="rounded-full bg-primary/10 px-1.5 text-[11px] font-semibold text-primary tabular-nums">{n.count}</span>}
                </>,
              })
              return (
                <li key={n.title} className="min-w-0">
                  {/* Always wrapped, so collapsing keeps the link that has focus. */}
                  <Tooltip delay={0} disabled={!rail}><TooltipTrigger render={link} /><TooltipContent side="right" sideOffset={8} className="z-50 rounded-md bg-foreground px-2.5 py-1 text-xs text-background">{n.title}</TooltipContent></Tooltip>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </nav>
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

export function AppShell({ app, apps = [], onSelectApp, appsFooter, crumbs, onSearch, account, actions, scope, nav, footer, fullBleed = false, height, children }: {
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
  /** A `ScopeSelector`, between the app and the breadcrumb; or an array of them, widest first, such as organization and region. Leave it out in an area that is not about one scope. */
  scope?: ReactNode
  /** The pages of this area. With none, there is no sidebar. */
  nav: NavGroup[]
  /** One short line at the foot of the sidebar, beside the collapse button: the app's version. */
  footer?: ReactNode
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
  const toggler = useRef<HTMLButtonElement>(null)
  const Main = preview ? "div" : "main" // a preview is not the page's landmark
  const close = useCallback(() => setOpen(false), [])
  const hasSide = nav.some((g) => g.items.length > 0)
  const scopes = Children.toArray(scope)
  const selector = <AppSelector app={app} apps={apps} onSelect={onSelectApp} footer={appsFooter} />
  const toggle = useCallback(() => {
    if (!hasSide) return
    if (phone) return setOpen((o) => !o)
    setRail(!rail)
    if (!preview) try { localStorage.setItem(RAIL_KEY, rail ? "0" : "1") } catch { /* storage blocked: lasts for this page */ }
  }, [hasSide, phone, rail, preview])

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
  // Going to another area can remove the link or button that led there, even this whole shell. Focus then moves to the page.
  const held = useRef<Element | null>(null)
  const holdsFocus = {
    onFocus: (e: FocusEvent) => { held.current = e.currentTarget.contains(e.target) ? e.target : null },
    onBlur: () => { held.current = null },
  }
  useLayoutEffect(() => () => {
    const el = held.current
    if (el && !preview) setTimeout(() => {
      if (el.isConnected || held.current !== el) return
      held.current = null // once: a later render must not move focus again
      if ((document.activeElement ?? document.body) === document.body) document.getElementById("main")?.focus({ preventScroll: true })
    })
  })

  return (
    <div data-slot="app-shell" style={{ "--shell-height": height ?? "100dvh" } as CSSProperties}
      className={cn("flex flex-col bg-background text-foreground", preview ? "isolate h-(--shell-height) overflow-auto" : "min-h-(--shell-height)")}>
      <header {...holdsFocus} className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-1 border-b bg-background px-2">
        {/* Moves focus itself: the fragment may belong to the page or its router. */}
        {!preview && <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus() }} className="sr-only rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground focus:not-sr-only focus:absolute focus:left-2 focus:z-30">Skip to content</a>}
        {hasSide && <button ref={toggler} type="button" className={cn(iconButton, "md:hidden")} aria-label="Toggle sidebar" aria-expanded={open} onClick={toggle}><PanelLeft aria-hidden="true" /></button>}
        <Place value={scopes.length > 1 ? "packed" : "bar"}>
          {selector}
          {scopes.map((s, i) => <Fragment key={isValidElement(s) ? s.key : i}><span aria-hidden="true" className="shrink-0 text-muted-foreground/50 select-none">/</span>{s}</Fragment>)}
        </Place>
        <Crumbs crumbs={crumbs} className={cn(scopes.length > 0 && "max-md:hidden")} />
        <div className="ml-auto flex shrink-0 items-center gap-1">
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
        {hasSide && <aside {...holdsFocus} data-slot="app-sidebar" data-rail={rail || undefined}
          className={cn("sticky top-12 hidden h-[calc(var(--shell-height)-3rem)] shrink-0 flex-col self-start border-r bg-sidebar text-sidebar-foreground md:flex", rail ? "w-12" : "w-56")}>
          <SideNav nav={nav} rail={rail} />
          <div className={cn("flex items-center gap-1 border-t px-2 py-1", rail && railTouch)}>
            <button type="button" aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} title={rail ? "Expand sidebar" : "Collapse sidebar"} onClick={toggle} className={cn(iconButton, "size-7 [&_svg]:size-3.5", rail && "w-full pointer-coarse:w-full")}>
              {rail ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
            </button>
            {!rail && footer && <div className={smallPrint}>{footer}</div>}
          </div>
        </aside>}
        <Drawer side="left" open={open} onOpenChange={setOpen}>
          <DrawerBackdrop className="fixed inset-0 z-50 bg-black/50" />
          {/* A link may lead to a page with a shell of its own; the button that opened this drawer is then gone. */}
          <DrawerContent finalFocus={() => toggler.current ?? document.getElementById("main")} className="flex h-full w-72 max-w-[85vw] flex-col border-r bg-sidebar text-sidebar-foreground shadow-lg outline-none"
            onClick={(e) => { if ((e.target as Element).closest("a")) close() }}>
            <DrawerTitle className="sr-only">Sidebar</DrawerTitle>
            <div className="flex shrink-0 flex-col gap-0.5 border-b p-2">
              <Place value="drawer">
                <div className="flex items-center gap-1">{selector}<button type="button" className={iconButton} aria-label="Close sidebar" onClick={close}><X aria-hidden="true" /></button></div>
                {scopes}
              </Place>
            </div>
            <SideNav nav={nav} rail={false} />
            {footer && <div className={cn(smallPrint, "shrink-0 border-t px-4 py-2")}>{footer}</div>}
          </DrawerContent>
        </Drawer>
        <Main id={preview ? undefined : "main"} tabIndex={-1}
          className={cn("min-w-0 flex-1 outline-none", fullBleed && "h-[calc(var(--shell-height)-3rem)] overflow-hidden")}>
          {fullBleed ? children : <div className="mx-auto flex w-full max-w-[75rem] flex-col gap-4 px-4 py-5 md:px-8 md:py-7">{scopes.length > 0 && crumbs.length > 1 && <Crumbs crumbs={crumbs} inline className="md:hidden" />}{children}</div>}
        </Main>
      </div>
    </div>
  )
}
