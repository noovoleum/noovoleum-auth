// App shell: slim top bar (sidebar trigger, Auth mark, app switcher, search, theme, account) over a
// per-app sidebar (My apps, current organization, Developer, Operations). Patterns borrowed from shadcn-admin and the
// Vercel/Supabase breadcrumb org switcher; no template code.
import * as React from "react"
import { Link, Navigate, Outlet, useMatchRoute, useNavigate, useParams, useLocation } from "@tanstack/react-router"
import { useAtomValue } from "@effect/atom-react"
import { useQuery } from "@tanstack/react-query"
import { AsyncResult } from "effect/reactivity"
import { AppWindow, Boxes, BookOpen, Building2, Check, ChevronsUpDown, Fingerprint, Gauge, History, KeyRound, LayoutGrid, LogOut, MonitorSmartphone, Search, Settings, ShieldHalf, Users, UserCog } from "lucide-react"
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { AppIcon, AppSwitcher, TopBar } from "@noovoleum/ui"
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarInset, SidebarMenu,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command"
import { ThemeToggle } from "@/lib/theme"
import { meAtom, myAppsAtom } from "./data"
import { directoryDetailQuery } from "./directory-data"
import type { Me as MeSchema } from "../../../shared/api.ts"

type Me = typeof MeSchema.Type
type Org = Me["orgs"][number]

const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")

export const MeContext = React.createContext<Me | null>(null)
export const useMe = () => React.useContext(MeContext)!

// ---- last organization: per user, browser-local, validated against current memberships on every read ----
const lastOrgKey = (userId: string) => `noov.auth.lastOrg.${userId}`
function rememberedOrg(me: Me): Org | undefined {
  let id: string | null = null
  try { id = localStorage.getItem(lastOrgKey(me.user.id)) } catch { /* storage blocked */ }
  return me.orgs.find((o) => o.id === id) ?? me.orgs[0]
}
function remember(userId: string, orgId: string) {
  try { localStorage.setItem(lastOrgKey(userId), orgId) } catch { /* storage blocked: default to the first membership */ }
}
/** The org this page is about (URL), else the remembered one. `inUrl` is false on non-org routes; `member` is false when
 *  an operator opens an org they don't belong to (its pages still work; we just don't know its name here). */
function useCurrentOrg(): { org: Org | undefined; inUrl: boolean; member: boolean } {
  const me = useMe()
  const { orgId } = useParams({ strict: false }) as { orgId?: string }
  if (!orgId) return { org: rememberedOrg(me), inUrl: false, member: true }
  const fromUrl = me.orgs.find((o) => o.id === orgId)
  return { org: fromUrl ?? { id: orgId, slug: orgId, name: "Organization", role: "", permissions: [] }, inUrl: true, member: !!fromUrl }
}
export const isOrgAdmin = (role: string) => role.split(",").some((r) => r === "owner" || r === "admin")
const canReadOrgAudit = (me: Me, org: Org) => isOrgAdmin(org.role) || !!me.auditRead
const canSeeApprovals = (me: Me) => me.platformRead === true
const hasOperations = (me: Me) => !!(me.platformRead || me.appRead || me.appManage || me.userRead || me.orgRead || me.orgManage || me.settingsRead || me.auditRead || me.sessionRead || me.systemRead || canSeeApprovals(me))
const staffLabel = (me: Me) => me.platformOwner ? "Platform owner" : me.platformDeveloper ? "Platform developer" : null

export function Shell() {
  const me = useAtomValue(meAtom)
  return AsyncResult.builder(me)
    .onInitial(() => <ShellSkeleton />)
    .onError((e) => (e._tag === "Unauthorized" ? <Navigate to="/sign-in" /> : <Fatal message={e.message} />))
    .onDefect((d) => <Fatal message={String(d)} />)
    .onSuccess((value) => (
      <MeContext.Provider value={value}>
        <SidebarProvider className="flex-col" style={{ "--sidebar-width": "200px" } as React.CSSProperties}>
          <Header />
          <div className="flex flex-1">
            <AppSidebar />
            <SidebarInset className="min-w-0">
              <div className="mx-auto flex w-full max-w-[904px] flex-1 flex-col gap-4 px-4 py-5 md:px-8 md:py-7">
                <Outlet />
              </div>
            </SidebarInset>
          </div>
        </SidebarProvider>
      </MeContext.Provider>
    ))
    .render()
}

const ORG_PAGES = [
  { page: "overview", title: "Overview", icon: Gauge },
  { page: "members", title: "Members", icon: Users },
  { page: "roles", title: "Roles", icon: KeyRound },
  { page: "app-access", title: "App access", icon: AppWindow },
  { page: "ceiling", title: "Allowed permissions", icon: ShieldHalf },
  { page: "sso", title: "Single sign-on", icon: Fingerprint },
  { page: "audit", title: "Audit log", icon: History },
] as const
type OrgPage = (typeof ORG_PAGES)[number]["page"]
const orgPath = (page: OrgPage) => `/orgs/$orgId/${page}` as "/orgs/$orgId/overview"
// Single sign-on: a member holding a connection capability, or platform staff who can read organizations (SSO §5).
// ponytail: visibility, like the page's own gating, reads this member's own org entry only — an ancestor's
// subtree grant is invisible in the shell though the server allows it (review F4). Surface through /v1/me if used.
const canSeeSso = (me: Me, org: Org) => !!me.orgRead || org.permissions.some((p) => p === "sso:connection:read" || p === "sso:connection:manage")
const orgPageVisible = (me: Me, org: Org, page: OrgPage) => page === "audit" ? canReadOrgAudit(me, org) : page === "sso" ? canSeeSso(me, org) : page === "app-access" ? org.pinned === true && !!me.orgManage : true
const orgPages = (me: Me, org: Org) => ORG_PAGES.filter((p) => orgPageVisible(me, org, p.page))

function AppSidebar() {
  const me = useMe()
  const { org } = useCurrentOrg()
  const { setOpenMobile } = useSidebar()
  const match = useMatchRoute()
  const close = () => setOpenMobile(false)
  const item = (title: string, active: boolean, link: React.ReactElement) =>
    <SidebarMenuItem key={title}><SidebarMenuButton asChild tooltip={title} isActive={active} className="pointer-coarse:h-11">{link}</SidebarMenuButton></SidebarMenuItem>
  return (
    // The slim top bar spans the window; the desktop rail starts below it.
    <Sidebar collapsible="icon" className="md:top-12 md:h-[calc(100svh-3rem)]">
      <SidebarContent>
        <SidebarGroup><SidebarMenu>
          {item("My apps", !!match({ to: "/" }), <Link to="/" onClick={close}><LayoutGrid /><span>My apps</span></Link>)}
        </SidebarMenu></SidebarGroup>
        {org && <SidebarGroup>
          <SidebarGroupLabel title={org.name} className="gap-1"><span className="shrink-0">Organization ·</span><span className="truncate normal-case">{org.name}</span></SidebarGroupLabel>
          <SidebarMenu>
            {orgPages(me, org).map((n) => item(n.title, !!match({ to: orgPath(n.page), params: { orgId: org.id } }),
              <Link to={orgPath(n.page)} params={{ orgId: org.id }} onClick={close}><n.icon /><span>{n.title}</span></Link>))}
          </SidebarMenu>
        </SidebarGroup>}
        <SidebarGroup>
          <SidebarGroupLabel>Developer</SidebarGroupLabel>
          <SidebarMenu>
            {item("Developer tools", !!match({ to: "/dev" }), <Link to="/dev" onClick={close}><Boxes /><span>Developer tools</span></Link>)}
            {item("API docs", !!match({ to: "/dev/api" }), <Link to="/dev/api" onClick={close}><BookOpen /><span>API docs</span></Link>)}
          </SidebarMenu>
        </SidebarGroup>
        {hasOperations(me) && <SidebarGroup className="mt-auto">
          <SidebarGroupLabel>Operations</SidebarGroupLabel>
          <SidebarMenu>
            {me.userRead && item("Users", !!match({ to: "/system/users", fuzzy: true }), <Link to="/system/users" onClick={close}><Users /><span>Users</span></Link>)}
            {(me.orgRead || me.orgManage) && item("Organizations", !!match({ to: "/system/organizations", fuzzy: true }), <Link to="/system/organizations" onClick={close}><Building2 /><span>Organizations</span></Link>)}
            {me.platformRead && item("Platform staff", !!match({ to: "/system/staff" }), <Link to="/system/staff" onClick={close}><UserCog /><span>Platform staff</span></Link>)}
            {canSeeApprovals(me) && item("Approvals", !!match({ to: "/approvals" }), <Link to="/approvals" onClick={close}><Check /><span>Approvals</span></Link>)}
            {me.sessionRead && item("Sessions", !!match({ to: "/system/sessions" }), <Link to="/system/sessions" onClick={close}><MonitorSmartphone /><span>Sessions</span></Link>)}
            {(me.appRead || me.appManage) && item("Applications", !!match({ to: "/applications", fuzzy: true }),
              <Link to={me.appRead ? "/applications" : "/applications/register"} search={{ q: "" }} onClick={close}><LayoutGrid /><span>Applications</span></Link>)}
            {me.auditRead && item("System audit log", !!match({ to: "/audit" }), <Link to="/audit" onClick={close}><History /><span>Audit log</span></Link>)}
            {(me.settingsRead || me.systemRead || me.platformRead) && item("System settings", !!match({ to: "/system/settings" }), <Link to="/system/settings" search={{ section: undefined }} onClick={close}><Settings /><span>System settings</span></Link>)}
          </SidebarMenu>
        </SidebarGroup>}
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  )
}

/** Breadcrumb-style org switcher: current org and your role there; searchable list of memberships. */
function OrgSwitcher({ scope, label }: { scope: string; label: React.ReactNode }) {
  const me = useMe()
  const navigate = useNavigate()
  const { org, inUrl } = useCurrentOrg()
  const pathname = useLocation({ select: (s) => s.pathname })
  const [open, setOpen] = React.useState(false)
  const page = (/^\/orgs\/[^/]+\/(overview|members|roles|app-access|ceiling|sso|audit)/.exec(pathname)?.[1] ?? "overview") as OrgPage
  const go = (f: () => void) => { setOpen(false); f() }
  const select = (o: Org) => go(() => {
    remember(me.user.id, o.id)
    const target = orgPageVisible(me, o, page) ? page : "overview"
    void navigate({ to: orgPath(target), params: { orgId: o.id } })
  })
  if (!me.orgs.length && !me.orgRead) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger title={scope} aria-label={`Switch organization (current: ${scope})`}
        className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-open:bg-accent pointer-coarse:h-11">
        {label}
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-72 max-w-[calc(100vw-1rem)] p-0">
        <Command>
          <CommandInput placeholder="Find organization…" aria-label="Find organization" />
          <CommandList>
            <CommandEmpty>No organization found.</CommandEmpty>
            {me.orgs.length > 0 && <CommandGroup heading="Your organizations">
              {me.orgs.map((o) => (
                <CommandItem key={o.id} value={`${o.name} ${o.slug}`} onSelect={() => select(o)} aria-current={inUrl && o.id === org?.id ? "true" : undefined} className="pointer-coarse:min-h-11">
                  <Building2 />
                  <span className="min-w-0 flex-1 truncate">{o.name}</span>
                  <span className="text-xs text-muted-foreground">{o.role}</span>
                  <Check aria-hidden="true" className={`size-4 ${inUrl && o.id === org?.id ? "" : "invisible"}`} />
                </CommandItem>
              ))}
            </CommandGroup>}
            {me.orgRead && <>
              <CommandSeparator />
              <CommandGroup heading="System">
                <CommandItem value="System · all organizations" onSelect={() => go(() => me.appRead ? navigate({ to: "/applications", search: { q: "" } }) : navigate({ to: "/system/organizations" }))} className="pointer-coarse:min-h-11">
                  <ShieldHalf /> System · all organizations
                </CommandItem>
                <CommandItem value="Browse all organizations" onSelect={() => go(() => navigate({ to: "/system/organizations" }))} className="pointer-coarse:min-h-11">
                  <Search /> Browse all organizations…
                </CommandItem>
              </CommandGroup>
            </>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function AccountMenu() {
  const me = useMe()
  const role = staffLabel(me)
  const signOut = async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    location.href = "/sign-in"
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Account menu" className="inline-flex size-8 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11">
        <Avatar className="size-8"><AvatarFallback className="bg-primary/10 text-xs font-semibold text-primary">{initials(me.user.name || me.user.email)}</AvatarFallback></Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="font-normal">
          <div className="truncate text-sm font-semibold">{me.user.name}</div>
          <div className="truncate text-xs text-muted-foreground">{me.user.email}</div>
          {role && <div className="mt-1.5 inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">{role}</div>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="pointer-coarse:min-h-11"><Link to="/account/security"><ShieldHalf /> Account security</Link></DropdownMenuItem>
        <DropdownMenuItem onClick={signOut} className="pointer-coarse:min-h-11"><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Header() {
  const me = useMe()
  const apps = useAtomValue(myAppsAtom)
  const { org, inUrl, member } = useCurrentOrg()
  const pathname = useLocation({ select: (s) => s.pathname })
  const operatorOrg = useMatchRoute()({ to: "/system/organizations/$id" })
  const detail = useQuery({ ...directoryDetailQuery("orgs", me.user.id, operatorOrg ? operatorOrg.id : ""), enabled: !!operatorOrg && !!me.orgRead })
  React.useEffect(() => { if (inUrl && member && org) remember(me.user.id, org.id) }, [inUrl, member, org, me.user.id])
  const operatorName = operatorOrg && me.orgRead && detail.isSuccess ? detail.data.name : undefined
  const personal = pathname === "/" || pathname === "/account/security"
  // Scope chip semantics, now carried by the switcher: what an action on this page affects.
  const system = !inUrl && !operatorOrg && !personal
  const scope = inUrl && org ? (member ? `Organization · ${org.name}` : "Organization") : operatorOrg ? (operatorName ? `Organization · ${operatorName}` : "Organization")
    : system ? "System · all organizations" : org ? `Organization · ${org.name}` : "Personal"
  const label = system ? <><ShieldHalf className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="truncate">System<span className="max-sm:hidden"> · all organizations</span></span></>
    : operatorOrg ? <><Building2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="truncate">{operatorName ?? "Organization"}</span><span className="shrink-0 rounded border px-1 text-[11px] font-normal text-muted-foreground max-sm:hidden">operator</span></>
    : org ? <><Building2 className="size-4 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden="true" /><span className="max-w-[11rem] truncate sm:max-w-[16rem]">{org.name}</span>{org.role && <span className="shrink-0 rounded border px-1 text-[11px] font-normal text-muted-foreground max-sm:hidden">{org.role}</span>}</>
    : <span className="truncate text-muted-foreground">Choose organization</span>
  return (
    <TopBar className="z-20 shrink-0" contentClassName="h-12 max-w-none flex-nowrap gap-1 px-2 py-0 sm:gap-2 md:px-3">
      <SidebarTrigger className="pointer-coarse:size-11" />
      <Link to="/" aria-label="Noovoleum Auth home" className="flex shrink-0 items-center gap-2 rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <AppIcon appId="auth" className="size-5" /><span className="text-sm font-semibold max-md:sr-only">Auth</span>
      </Link>
      <span aria-hidden="true" className="shrink-0 text-lg font-light text-muted-foreground/60">/</span>
      <OrgSwitcher scope={scope} label={label} />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Jump />
        {AsyncResult.isSuccess(apps) && apps.value.length > 0 && <AppSwitcher apps={[...apps.value]} className="pointer-coarse:size-11" />}
        <ThemeToggle className="pointer-coarse:size-11" />
        <AccountMenu />
      </div>
    </TopBar>
  )
}

function Jump() {
  const me = useMe()
  const navigate = useNavigate()
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "k" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setOpen((o) => !o) } }
    addEventListener("keydown", k)
    return () => removeEventListener("keydown", k)
  }, [])
  const go = (f: () => void) => { setOpen(false); f() }
  return (
    <>
      <Button variant="outline" size="sm" className="h-8 w-56 justify-start gap-2 text-muted-foreground max-lg:w-40 max-md:hidden" onClick={() => setOpen(true)}>
        <Search className="size-4" /> Search
        <kbd className="ml-auto rounded border bg-muted px-1.5 font-mono text-[10px]">{/Mac/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandInput placeholder="Jump to an organisation or page…" />
        <CommandList>
          <CommandEmpty>Nothing found.</CommandEmpty>
          <CommandGroup heading="Personal">
            <CommandItem onSelect={() => go(() => navigate({ to: "/" }))}><LayoutGrid /> My apps</CommandItem>
            <CommandItem onSelect={() => go(() => navigate({ to: "/account/security" }))}><ShieldHalf /> Account security</CommandItem>
          </CommandGroup>
          {me.orgs.map((o) => (
            <CommandGroup key={o.id} heading={o.name}>
              {orgPages(me, o).map((pg) => (
                <CommandItem key={pg.page} value={`${o.name} ${pg.page}`} keywords={[pg.title]} onSelect={() => go(() => { remember(me.user.id, o.id); void navigate({ to: orgPath(pg.page), params: { orgId: o.id } }) })}>
                  <pg.icon /> {pg.title}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
          <CommandGroup heading="Developer">
            <CommandItem onSelect={() => go(() => navigate({ to: "/dev" }))}><Boxes /> Developer tools</CommandItem>
            <CommandItem onSelect={() => go(() => navigate({ to: "/dev/api" }))}><BookOpen /> API docs</CommandItem>
          </CommandGroup>
          {hasOperations(me) && <CommandGroup heading="Operations">
            {me.userRead && <CommandItem onSelect={() => go(() => navigate({ to: "/system/users" }))}><Users /> Users</CommandItem>}
            {(me.orgRead || me.orgManage) && <CommandItem onSelect={() => go(() => navigate({ to: "/system/organizations" }))}><Building2 /> Organizations</CommandItem>}
            {me.platformRead && <CommandItem onSelect={() => go(() => navigate({ to: "/system/staff" }))}><UserCog /> Platform staff</CommandItem>}
            {canSeeApprovals(me) && <CommandItem onSelect={() => go(() => navigate({ to: "/approvals" }))}><Check /> Approvals</CommandItem>}
            {me.sessionRead && <CommandItem onSelect={() => go(() => navigate({ to: "/system/sessions" }))}><MonitorSmartphone /> Sessions</CommandItem>}
            {(me.appRead || me.appManage) && <CommandItem onSelect={() => go(() => navigate({ to: me.appRead ? "/applications" : "/applications/register", search: { q: "" } }))}><LayoutGrid /> Applications</CommandItem>}
            {me.auditRead && <CommandItem value="System audit log" onSelect={() => go(() => navigate({ to: "/audit" }))}><History /> System audit log</CommandItem>}
            {(me.settingsRead || me.systemRead || me.platformRead) && <CommandItem value="System settings overview security signing keys" onSelect={() => go(() => navigate({ to: "/system/settings", search: { section: undefined } }))}><Settings /> System settings</CommandItem>}
          </CommandGroup>}
        </CommandList>
      </CommandDialog>
    </>
  )
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-svh flex-col">
      <div className="h-12 border-b" />
      <div className="flex flex-1">
        <div className="hidden w-[200px] border-r bg-sidebar p-3 md:block"><Skeleton className="h-8 w-full" /></div>
        <div className="flex-1 space-y-4 p-6"><Skeleton className="h-8 w-64" /><Skeleton className="h-40 w-full" /></div>
      </div>
    </div>
  )
}

export function Fatal({ message }: { message: string }) {
  return <div className="m-auto max-w-lg p-6 text-center text-sm text-destructive">{message}</div>
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-72">
        <h1 className="text-[26px] leading-tight font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  )
}

/** A titled part of a page. `level` 3 sits inside a level 2 section. */
export function SectionHeader({ title, description, actions, id, level = 2 }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; id?: string; level?: 2 | 3 }) {
  const Heading = level === 3 ? "h3" : "h2"
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-72">
        <Heading id={id} className={level === 3 ? "text-sm font-semibold" : "text-base font-semibold"}>{title}</Heading>
        {description && <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  )
}

/** The way back from a detail page: a link to its list, then where you are. */
export function PageCrumbs({ children, current }: { children: React.ReactNode; current: string }) {
  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem><BreadcrumbLink asChild>{children}</BreadcrumbLink></BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem className="min-w-0"><BreadcrumbPage className="[overflow-wrap:anywhere]">{current}</BreadcrumbPage></BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}
