// sidebar-07 block, adapted: org switcher (TeamSwitcher), org nav, platform nav, user menu (NavUser).
import * as React from "react"
import { Link, Navigate, Outlet, useMatchRoute, useNavigate, useParams, useLocation } from "@tanstack/react-router"
import { useAtomValue } from "@effect/atom-react"
import { useQuery } from "@tanstack/react-query"
import { AsyncResult } from "effect/reactivity"
import { Boxes, BookOpen, Building2, ChevronsUpDown, Gauge, History, KeyRound, LayoutGrid, LogOut, Search, ShieldHalf, Users } from "lucide-react"
import { AppIcon, AppSwitcher, TopBar } from "@noovoleum/ui"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { ThemeToggle } from "@/lib/theme"
import { meAtom, myAppsAtom } from "./data"
import { directoryDetailQuery } from "./directory-data"
import type { Me as MeSchema } from "../../../shared/api.ts"

type Me = typeof MeSchema.Type

const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")

export const MeContext = React.createContext<Me | null>(null)
export const useMe = () => React.useContext(MeContext)!

export function Shell() {
  const me = useAtomValue(meAtom)
  return AsyncResult.builder(me)
    .onInitial(() => <ShellSkeleton />)
    .onError((e) => (e._tag === "Unauthorized" ? <Navigate to="/sign-in" /> : <Fatal message={e.message} />))
    .onDefect((d) => <Fatal message={String(d)} />)
    .onSuccess((value) => (
      <MeContext.Provider value={value}>
        <SidebarProvider style={{ "--sidebar-width": "200px" } as React.CSSProperties}>
          <AppSidebar />
          <SidebarInset className="min-w-0">
            <Header />
            <div className="mx-auto flex w-full max-w-[904px] flex-1 flex-col gap-4 px-4 py-5 md:px-8 md:py-7">
              <Outlet />
            </div>
          </SidebarInset>
        </SidebarProvider>
      </MeContext.Provider>
    ))
    .render()
}

function AppSidebar() {
  const me = useMe()
  const params = useParams({ strict: false }) as { orgId?: string }
  const orgId = params.orgId
  const { setOpenMobile } = useSidebar()
  const match = useMatchRoute()
  const orgNav = [
    { to: "/orgs/$orgId/overview", title: "Overview", icon: Gauge },
    { to: "/orgs/$orgId/members", title: "Members", icon: Users },
    { to: "/orgs/$orgId/roles", title: "Roles", icon: KeyRound },
    { to: "/orgs/$orgId/ceiling", title: "Allowed permissions", icon: ShieldHalf },
  ] as const
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-12 flex-row items-center gap-2 px-4 group-data-[collapsible=icon]:px-2">
        <AppIcon appId="auth" className="size-5 shrink-0" /><span className="truncate text-sm font-semibold group-data-[collapsible=icon]:sr-only">Noovoleum Auth</span>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup><SidebarMenu><SidebarMenuItem><SidebarMenuButton asChild tooltip="My apps" isActive={!!match({to:"/"})}>
          <Link to="/" onClick={() => setOpenMobile(false)}><LayoutGrid /><span>My apps</span></Link>
        </SidebarMenuButton></SidebarMenuItem></SidebarMenu></SidebarGroup>
        {(me.appRead || me.appManage || me.userRead || me.orgRead || me.orgManage || me.settingsRead || me.auditRead) && <SidebarGroup>
          <SidebarGroupLabel>System</SidebarGroupLabel>
          <SidebarMenu>
            {(me.appRead || me.appManage) && <SidebarMenuItem><SidebarMenuButton asChild tooltip="Applications" isActive={!!match({ to: "/applications", fuzzy: true })}>
              <Link to={me.appRead ? "/applications" : "/applications/register"} search={{ q: "" }} onClick={() => setOpenMobile(false)}><LayoutGrid /><span>Applications</span></Link>
            </SidebarMenuButton></SidebarMenuItem>}
            {me.userRead && <SidebarMenuItem><SidebarMenuButton asChild tooltip="Users" isActive={!!match({to:"/system/users",fuzzy:true})}>
              <Link to="/system/users" onClick={() => setOpenMobile(false)}><Users /><span>Users</span></Link></SidebarMenuButton></SidebarMenuItem>}
            {(me.orgRead || me.orgManage) && <SidebarMenuItem><SidebarMenuButton asChild tooltip="Organizations" isActive={!!match({to:"/system/organizations",fuzzy:true})}>
              <Link to="/system/organizations" onClick={() => setOpenMobile(false)}><Building2 /><span>Organizations</span></Link></SidebarMenuButton></SidebarMenuItem>}
            {me.settingsRead && <SidebarMenuItem><SidebarMenuButton asChild tooltip="System settings" isActive={!!match({ to: "/system/settings" })}>
              <Link to="/system/settings" onClick={() => setOpenMobile(false)}><ShieldHalf /><span>System settings</span></Link>
            </SidebarMenuButton></SidebarMenuItem>}
            {me.auditRead && <SidebarMenuItem><SidebarMenuButton asChild tooltip="Audit log" isActive={!!match({ to: "/audit" })}>
              <Link to="/audit" onClick={() => setOpenMobile(false)}><History /><span>Audit log</span></Link>
            </SidebarMenuButton></SidebarMenuItem>}
          </SidebarMenu>
        </SidebarGroup>}
        {me.orgs.length > 0 && <SidebarGroup>
            <SidebarGroupLabel>Organization</SidebarGroupLabel>
            <OrgSwitcher activeId={orgId} />
            {orgId &&
            <SidebarMenu>
              {orgNav.map((n) => (
                <SidebarMenuItem key={n.title}>
                  <SidebarMenuButton asChild tooltip={n.title} isActive={!!match({ to: n.to, params: { orgId } })}>
                    <Link to={n.to} params={{ orgId }} onClick={() => setOpenMobile(false)}><n.icon /><span>{n.title}</span></Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>}
          </SidebarGroup>}
        <SidebarGroup>
          <SidebarGroupLabel>Developer</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="App permissions" isActive={!!match({ to: "/registered-apps" })}>
                <Link to="/registered-apps" onClick={() => setOpenMobile(false)}><KeyRound /><span>App permissions</span></Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Dev" isActive={!!match({ to: "/dev" })}>
                <Link to="/dev"><Boxes /><span>Developer tools</span></Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="API docs" isActive={!!match({ to: "/dev/api" })}>
                <Link to="/dev/api"><BookOpen /><span>API docs</span></Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter><UserMenu /></SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

function OrgSwitcher({ activeId }: { activeId?: string }) {
  const me = useMe()
  const { isMobile, setOpenMobile } = useSidebar()
  const navigate = useNavigate()
  const active = me.orgs.find((o) => o.id === activeId)
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton tooltip={active?.name ?? "Choose organization"} className="h-9 border bg-background data-[state=open]:bg-sidebar-accent">
              <Building2 />
              <span className="min-w-0 truncate">{active?.name ?? "Choose organization"}</span>
              <ChevronsUpDown className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Organizations</DropdownMenuLabel>
            {me.orgs.map((o) => (
              <DropdownMenuItem key={o.id} className="gap-2 p-2" onSelect={() => { setOpenMobile(false); void navigate({ to: "/orgs/$orgId/overview", params: { orgId: o.id } }) }}>
                <div className="flex size-6 items-center justify-center rounded-md border"><Building2 className="size-3.5" /></div>
                <span className="flex-1">{o.name}</span>
                <span className="text-xs text-muted-foreground">{o.role}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function UserMenu() {
  const me = useMe()
  const { isMobile } = useSidebar()
  const staffLabel = me.platformOwner ? "Platform owner" : me.platformDeveloper ? "Platform developer" : null
  const signOut = async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    location.href = "/sign-in"
  }
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
              <Avatar className="size-8 rounded-lg"><AvatarFallback className="rounded-lg bg-primary/10 text-primary">{initials(me.user.name || me.user.email)}</AvatarFallback></Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{me.user.name}</span>
                <span className="truncate text-xs text-muted-foreground">{staffLabel ?? me.user.email}</span>
              </div>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
            <DropdownMenuLabel className="font-normal">
              <div className="text-sm font-medium">{me.user.email}</div>
              {staffLabel && <div className="text-xs text-muted-foreground">{staffLabel}</div>}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild><Link to="/account/security"><ShieldHalf /> Account security</Link></DropdownMenuItem>
            <DropdownMenuItem onClick={signOut}><LogOut /> Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

const PAGE = { overview: "Overview", members: "Members", roles: "Roles", ceiling: "Allowed permissions" }

function Header() {
  const me = useMe()
  const apps = useAtomValue(myAppsAtom)
  const params = useParams({ strict: false }) as { orgId?: string }
  const org = me.orgs.find((o) => o.id === params.orgId)
  const pathname = useLocation({ select: (s) => s.pathname })
  const operatorOrg = useMatchRoute()({ to: "/system/organizations/$id" })
  const detail = useQuery({ ...directoryDetailQuery("orgs", me.user.id, operatorOrg ? operatorOrg.id : ""), enabled: !!operatorOrg && !!me.orgRead })
  const organizationScope = !!params.orgId || (!!operatorOrg && !!me.orgRead)
  const organizationName = org?.name ?? (operatorOrg && me.orgRead && detail.isSuccess ? detail.data.name : undefined)
  const scope = pathname === "/account/security" ? "Personal · Account security" : pathname === "/" ? "Personal · My apps" : organizationScope ? (organizationName ? `Organization · ${organizationName}` : "Organization") : "System · all organizations"
  return (
    <TopBar className="shrink-0" contentClassName="min-h-12 max-w-none gap-x-2 gap-y-1 px-4 py-0 max-md:pb-2">
      <SidebarTrigger className="-ml-1" />
      <div className="flex h-12 items-center gap-2 md:hidden"><AppIcon appId="auth" className="size-5" /><span className="text-sm font-semibold">Noovoleum Auth</span></div>
      <Separator orientation="vertical" className="mr-1 hidden data-[orientation=vertical]:h-4 md:block" />
      <div className="min-w-0 max-md:order-last max-md:basis-full">
        <div title={scope} className={`inline-flex h-6 max-w-full items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold ${organizationScope ? "bg-primary/10 text-primary" : "bg-muted text-foreground"}`}>
          {organizationScope ? <Building2 className="size-3.5 shrink-0" aria-hidden="true" /> : <ShieldHalf className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <span className="truncate">{scope}</span>
        </div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Jump />
        {AsyncResult.isSuccess(apps) && apps.value.length > 0 && <AppSwitcher apps={[...apps.value]} className="pointer-coarse:size-11" />}
        <ThemeToggle />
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
      <Button variant="outline" size="sm" className="h-8 w-56 justify-start gap-2 text-muted-foreground max-md:hidden" onClick={() => setOpen(true)}>
        <Search className="size-4" /> Search
        <kbd className="ml-auto rounded border bg-muted px-1.5 font-mono text-[10px]">{/Mac/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandInput placeholder="Jump to an organisation or page…" />
        <CommandList>
          <CommandEmpty>Nothing found.</CommandEmpty>
          {me.orgs.map((o) => (
            <CommandGroup key={o.id} heading={o.name}>
              {(["overview", "members", "roles", "ceiling"] as const).map((pg) => (
                <CommandItem key={pg} value={`${o.name} ${pg}`} keywords={[PAGE[pg]]} onSelect={() => go(() => navigate({ to: `/orgs/$orgId/${pg}` as "/orgs/$orgId/overview", params: { orgId: o.id } }))}>
                  <Building2 /> {PAGE[pg]}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
          <CommandGroup heading="Personal"><CommandItem onSelect={() => go(() => navigate({ to: "/" }))}><LayoutGrid /> My apps</CommandItem></CommandGroup>
          <CommandGroup heading="System">
            {me.userRead && <CommandItem onSelect={() => go(() => navigate({ to: "/system/users" }))}><Users /> Users</CommandItem>}
            {(me.orgRead || me.orgManage) && <CommandItem onSelect={() => go(() => navigate({ to: "/system/organizations" }))}><Building2 /> Organizations</CommandItem>}
            {(me.appRead || me.appManage) && <CommandItem onSelect={() => go(() => navigate({ to: me.appRead ? "/applications" : "/applications/register", search: { q: "" } }))}><LayoutGrid /> Applications</CommandItem>}
            {me.settingsRead && <CommandItem onSelect={() => go(() => navigate({ to: "/system/settings" }))}><ShieldHalf /> System settings</CommandItem>}
            <CommandItem onSelect={() => go(() => navigate({ to: "/registered-apps" }))}><KeyRound /> App permissions</CommandItem>
            {me.auditRead && <CommandItem onSelect={() => go(() => navigate({ to: "/audit" }))}><History /> Audit log</CommandItem>}
            <CommandItem onSelect={() => go(() => (location.href = "/docs"))}><BookOpen /> API docs</CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  )
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-svh">
      <div className="hidden w-[200px] border-r bg-sidebar p-3 md:block"><Skeleton className="h-12 w-full" /></div>
      <div className="flex-1 space-y-4 p-6"><Skeleton className="h-8 w-64" /><Skeleton className="h-40 w-full" /></div>
    </div>
  )
}

export function Fatal({ message }: { message: string }) {
  return <div className="m-auto max-w-lg p-6 text-center text-sm text-destructive">{message}</div>
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[26px] leading-tight font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  )
}
