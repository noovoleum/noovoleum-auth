// sidebar-07 block, adapted: org switcher (TeamSwitcher), org nav, platform nav, user menu (NavUser).
import * as React from "react"
import { Link, Navigate, Outlet, useMatchRoute, useNavigate, useParams, useRouterState } from "@tanstack/react-router"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Boxes, BookOpen, Building2, ChevronsUpDown, Gauge, History, KeyRound, LayoutGrid, LogOut, Search, ShieldHalf, Users } from "lucide-react"
import { AppSwitcher, TopBar, type SwitcherApp } from "@noovoleum/ui"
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
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { ThemeToggle } from "@/lib/theme"
import { meAtom } from "./data"
import type { Me as MeSchema } from "../../../shared/api.ts"
import { Logo } from "./logo"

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
        <SidebarProvider>
          <AppSidebar />
          <SidebarInset className="min-w-0">
            <Header />
            <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 md:p-8">
              <Outlet />
            </main>
          </SidebarInset>
        </SidebarProvider>
      </MeContext.Provider>
    ))
    .render()
}

export function FirstOrg() {
  const me = useMe()
  const first = me.orgs[0]
  return first ? <Navigate to="/orgs/$orgId/overview" params={{ orgId: first.id }} /> : (
    <div className="m-auto max-w-md text-center text-muted-foreground">You are not a member of any organisation yet. Ask your org admin for an invite.</div>
  )
}

function AppSidebar() {
  const me = useMe()
  const params = useParams({ strict: false }) as { orgId?: string }
  const orgId = params.orgId ?? me.orgs[0]?.id
  const match = useMatchRoute()
  const orgNav = [
    { to: "/orgs/$orgId/overview", title: "Overview", icon: Gauge },
    { to: "/orgs/$orgId/members", title: "Members", icon: Users },
    { to: "/orgs/$orgId/roles", title: "Roles", icon: KeyRound },
    { to: "/orgs/$orgId/ceiling", title: "Ceiling", icon: ShieldHalf },
  ] as const
  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader><OrgSwitcher activeId={orgId} /></SidebarHeader>
      <SidebarContent>
        {orgId && (
          <SidebarGroup>
            <SidebarGroupLabel>Organisation</SidebarGroupLabel>
            <SidebarMenu>
              {orgNav.map((n) => (
                <SidebarMenuItem key={n.title}>
                  <SidebarMenuButton asChild tooltip={n.title} isActive={!!match({ to: n.to, params: { orgId } })}>
                    <Link to={n.to} params={{ orgId }}><n.icon /><span>{n.title}</span></Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}
        <SidebarGroup>
          <SidebarGroupLabel>Platform</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Registered apps" isActive={!!match({ to: "/apps" })}>
                <Link to="/apps"><LayoutGrid /><span>Registered apps</span></Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {me.user.platformAdmin && (
              <SidebarMenuItem>
                <SidebarMenuButton asChild tooltip="Audit log" isActive={!!match({ to: "/audit" })}>
                  <Link to="/audit"><History /><span>Audit log</span></Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Dev" isActive={!!match({ to: "/dev" })}>
                <Link to="/dev"><Boxes /><span>Dev</span></Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="API docs" isActive={!!match({ to: "/dev/api" })}>
                <Link to="/dev/api"><BookOpen /><span>API docs</span></Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Demo services"><a href="/apps/"><Boxes /><span>Demo services</span></a></SidebarMenuButton>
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
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const active = me.orgs.find((o) => o.id === activeId)
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
              <Logo className="size-8" />
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{active?.name ?? "noovoleum-auth"}</span>
                <span className="truncate text-xs text-muted-foreground">{active ? active.role : "no organisation"}</span>
              </div>
              <ChevronsUpDown className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Organisations</DropdownMenuLabel>
            {me.orgs.map((o) => (
              <DropdownMenuItem key={o.id} className="gap-2 p-2" onClick={() => navigate({ to: "/orgs/$orgId/overview", params: { orgId: o.id } })}>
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
                <span className="truncate text-xs text-muted-foreground">{me.user.email}</span>
              </div>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
            <DropdownMenuLabel className="font-normal">
              <div className="text-sm font-medium">{me.user.email}</div>
              <div className="text-xs text-muted-foreground">{me.user.platformAdmin ? "Noovoleum platform admin" : "Organisation member"}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut}><LogOut /> Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

const PAGE: Record<string, string> = { overview: "Overview", members: "Members", roles: "Roles", ceiling: "Ceiling", apps: "Registered apps", audit: "Audit log" }

// QA launcher links only; each destination is responsible for its own sign-in and access.
const LAUNCHER_APPS: SwitcherApp[] = [
  { id: "warden", title: "Warden", href: "https://operations.noovoleum.dev" },
  { id: "ucoapp", title: "ucollect AppAdmin", href: "https://manage-dev.noovoleum.com" },
  { id: "nexus-link", title: "Nexus Link", href: "https://nexus-link.noovoleum.dev" },
]

function Header() {
  const me = useMe()
  const params = useParams({ strict: false }) as { orgId?: string }
  const path = useRouterState({ select: (s) => s.location.pathname })
  const org = me.orgs.find((o) => o.id === params.orgId)
  const page = PAGE[path.split("/").filter(Boolean).at(-1) ?? ""] ?? ""
  return (
    <TopBar className="h-14 shrink-0 rounded-t-xl" contentClassName="h-full max-w-none flex-nowrap gap-2 px-4 py-0">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className="hidden min-w-0 md:inline-flex">
            <span className="truncate">{org?.name ?? "Platform"}</span>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="hidden shrink-0 md:block" />
          <BreadcrumbItem className="shrink-0"><BreadcrumbPage>{page}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Jump />
        <AppSwitcher apps={LAUNCHER_APPS} className="pointer-coarse:size-11" />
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
                <CommandItem key={pg} value={`${o.name} ${pg}`} onSelect={() => go(() => navigate({ to: `/orgs/$orgId/${pg}` as "/orgs/$orgId/overview", params: { orgId: o.id } }))}>
                  <Building2 /> {PAGE[pg]}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
          <CommandGroup heading="Platform">
            <CommandItem onSelect={() => go(() => navigate({ to: "/apps" }))}><LayoutGrid /> Registered apps</CommandItem>
            {me.user.platformAdmin && <CommandItem onSelect={() => go(() => navigate({ to: "/audit" }))}><History /> Audit log</CommandItem>}
            <CommandItem onSelect={() => go(() => (location.href = "/docs"))}><BookOpen /> API docs</CommandItem>
            <CommandItem onSelect={() => go(() => (location.href = "/apps/"))}><Boxes /> Demo services</CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  )
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-svh">
      <div className="hidden w-64 border-r bg-sidebar p-3 md:block"><Skeleton className="h-12 w-full" /></div>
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
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  )
}
