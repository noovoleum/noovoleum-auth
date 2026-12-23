// The console's frame: @noovoleum/ui's AppShell fed from one navigation list, which also drives the breadcrumb and ⌘K.
import * as React from "react"
import { Link, Navigate, Outlet, useNavigate, useParams, useLocation, type LinkProps } from "@tanstack/react-router"
import { useAtomValue } from "@effect/atom-react"
import { useQuery } from "@tanstack/react-query"
import { AsyncResult, Atom } from "effect/reactivity"
import { AppWindow, ArrowLeft, Boxes, BookOpen, Building2, Check, FileCode2, Fingerprint, Gauge, History, KeyRound, LayoutGrid, Lock, MonitorSmartphone, Palette, Plug, ScrollText, Search, Settings, ShieldHalf, UserCog, UserRound, Users, type LucideIcon } from "lucide-react"
import { AppShell, ScopeSelector, type Crumb, type NavGroup, type ShellAccount, type ShellApp } from "@noovoleum/ui"
import { Skeleton } from "@/components/ui/skeleton"
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { meAtom, myAppsAtom } from "./data"
import { directoryDetailQuery } from "./directory-data"
import type { Me as MeSchema } from "../../../shared/api.ts"

type Me = typeof MeSchema.Type
type Org = Me["orgs"][number]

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
  return { org: fromUrl ?? outsideOrg(orgId), inUrl: true, member: !!fromUrl }
}
const outsideOrg = (id: string): Org => ({ id, slug: id, name: "Organization", role: "", permissions: [] })
export const isOrgAdmin = (role: string) => role.split(",").some((r) => r === "owner" || r === "admin")
const canReadOrgAudit = (me: Me, org: Org) => isOrgAdmin(org.role) || !!me.auditRead
const canSeeApprovals = (me: Me) => me.platformRead === true
const staffLabel = (me: Me) => me.platformOwner ? "Platform owner" : me.platformDeveloper ? "Platform developer" : null

export function Shell() {
  const me = useAtomValue(meAtom)
  return AsyncResult.builder(me)
    .onInitial(() => <ShellSkeleton />)
    .onError((e) => (e._tag === "Unauthorized" ? <Navigate to="/sign-in" /> : <Fatal message={e.message} />))
    .onDefect((d) => <Fatal message={String(d)} />)
    .onSuccess((value) => <MeContext.Provider value={value}><Frame /></MeContext.Provider>)
    .render()
}

// ---- navigation: the sidebar, the breadcrumb and ⌘K all read this ----

/** `at` is the entry's path; it stays current on the pages below it. `keywords` are extra words ⌘K finds it by. */
type Entry = { title: string; icon: LucideIcon; at: string; link: LinkProps; show: boolean; exact?: boolean; keywords?: string[] }

// Single sign-on: a member holding a connection capability, or platform staff who can read organizations (SSO §5).
// ponytail: visibility, like the page's own gating, reads this member's own org entry only — an ancestor's
// subtree grant is invisible in the shell though the server allows it (review F4). Surface through /v1/me if used.
const canSeeSso = (me: Me, org: Org) => !!me.orgRead || org.permissions.some((p) => p === "sso:connection:read" || p === "sso:connection:manage")

function orgEntries(me: Me, org: Org): Entry[] {
  const page = (id: string, title: string, icon: LucideIcon, show = true): Entry =>
    ({ title, icon, show, keywords: [id], at: `/orgs/${org.id}/${id}`, link: { to: `/orgs/$orgId/${id}` as "/orgs/$orgId/overview", params: { orgId: org.id } } })
  return [
    page("overview", "Overview", Gauge),
    page("members", "Members", Users),
    page("roles", "Roles", KeyRound),
    page("ceiling", "Allowed permissions", ShieldHalf),
    page("sso", "Single sign-on", Fingerprint, canSeeSso(me, org)),
    page("audit", "Audit log", History, canReadOrgAudit(me, org)),
  ]
}

const operationsEntries = (me: Me): Entry[] => [
  { title: "Users", icon: UserRound, at: "/system/users", link: { to: "/system/users" }, show: !!me.userRead },
  { title: "Organizations", icon: Building2, at: "/system/organizations", link: { to: "/system/organizations" }, show: !!(me.orgRead || me.orgManage) },
  { title: "Platform staff", icon: UserCog, at: "/system/staff", link: { to: "/system/staff" }, show: !!me.platformRead },
  { title: "Approvals", icon: Check, at: "/approvals", link: { to: "/approvals" }, show: canSeeApprovals(me) },
  { title: "Sessions", icon: MonitorSmartphone, at: "/system/sessions", link: { to: "/system/sessions" }, show: !!me.sessionRead },
  { title: "Applications", icon: AppWindow, at: "/applications", link: { to: me.appRead ? "/applications" : "/applications/register", search: { q: "" } }, show: !!(me.appRead || me.appManage) },
  { title: "System audit log", icon: ScrollText, at: "/audit", link: { to: "/audit" }, show: !!me.auditRead },
  { title: "System settings", icon: Settings, at: "/system/settings", link: { to: "/system/settings", search: { section: undefined } }, show: !!(me.settingsRead || me.systemRead || me.platformRead), keywords: ["overview", "security", "signing keys"] },
]

/** The Developer pages. They have a sidebar of their own (`developerNav`); the console's only links to the first. */
export const developerEntries = (me: Me | undefined): Entry[] => [
  { title: "Developer tools", icon: Boxes, at: "/dev", exact: true, link: { to: "/dev" }, show: true },
  { title: "Design system", icon: Palette, at: "/dev/design-system", link: { to: "/dev/design-system" }, show: !!me?.devDesignRead },
  { title: "Internal docs", icon: BookOpen, at: "/dev/docs", link: { to: "/dev/docs" }, show: !!me?.devDocsRead },
  { title: "Integration", icon: Plug, at: "/dev/integration", link: { to: "/dev/integration" }, show: true },
  { title: "API docs", icon: FileCode2, at: "/dev/api", link: { to: "/dev/api" }, show: true },
]

const personalEntries: Entry[] = [
  { title: "My apps", icon: LayoutGrid, at: "/", exact: true, link: { to: "/" }, show: true },
  { title: "Account security", icon: Lock, at: "/account/security", link: { to: "/account/security" }, show: true },
]

export const isAt = (e: Entry, pathname: string) => pathname === e.at || (!e.exact && pathname.startsWith(`${e.at}/`))
// The router marks a link current on every page below its target; the shell decides that itself.
export const linkTo = (link: LinkProps) => <Link {...link} activeOptions={{ exact: true }} />
const toNav = (entries: Entry[], pathname: string): NavGroup["items"] =>
  entries.filter((e) => e.show).map((e) => ({ title: e.title, icon: e.icon, active: isAt(e, pathname), link: linkTo(e.link) }))

/** Whether this person can open `pathname`, a page at or below the entry. Registering is all of Applications that managing allows without reading. */
const canOpen = (me: Me, e: Entry, pathname: string) =>
  e.show && isAt(e, pathname) && (e.at !== "/applications" || !!me.appRead || pathname === "/applications/register")

// The console page a Developer page was opened from, and who had it open. In memory only.
let left: { userId: string; pathname: string; link: LinkProps } | undefined
/** Back there if this person can still open it: access may be gone, or somebody else signed in. Otherwise My apps. */
function backLink(me: Me | undefined): LinkProps {
  if (!me || left?.userId !== me.user.id) return { to: "/" }
  const { pathname, link } = left
  const orgId = /^\/orgs\/([^/]+)/.exec(pathname)?.[1]
  const org = me.orgs.find((o) => o.id === orgId) ?? (orgId && me.orgRead ? outsideOrg(orgId) : undefined)
  const entries = [...personalEntries, ...operationsEntries(me), ...(org ? orgEntries(me, org) : [])]
  return entries.some((e) => canOpen(me, e, pathname)) ? link : { to: "/" }
}
export const developerNav = (me: Me | undefined, pathname: string): NavGroup[] => [
  { name: "Console", items: [{ title: "Back to app", icon: ArrowLeft, link: linkTo(backLink(me)) }] },
  { name: "Developer", items: toNav(developerEntries(me), pathname) },
]
export const AUTH_APP: Omit<ShellApp, "href"> = { id: "auth", title: "Auth", description: "Organizations and access" }

const noApps = Atom.make<Atom.Type<typeof myAppsAtom>>(AsyncResult.initial())
/** The apps this person can open; a visitor has none and is not asked about. */
export function useShellApps(me: Me | undefined): ShellApp[] {
  const apps = useAtomValue(me ? myAppsAtom : noApps)
  return AsyncResult.isSuccess(apps) ? [...apps.value] : []
}
export const accountOf = (me: Me): ShellAccount => ({
  name: me.user.name, email: me.user.email, badge: staffLabel(me) ?? undefined,
  items: [{ title: "Account security", icon: Lock, link: <Link to="/account/security" /> }],
  onSignOut: async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    location.href = "/sign-in"
  },
})

function Frame() {
  const me = useMe()
  const navigate = useNavigate()
  const apps = useShellApps(me)
  const { org, inUrl, member } = useCurrentOrg()
  const { pathname, search, hash } = useLocation()
  const q = (search as { q?: string }).q ?? ""
  const [finding, setFinding] = React.useState(false)
  const find = React.useCallback(() => setFinding((o) => !o), [])
  React.useEffect(() => { if (inUrl && member && org) remember(me.user.id, org.id) }, [inUrl, member, org, me.user.id])
  React.useEffect(() => {
    // The address is already /dev while this frame is on its way out.
    if (!/^\/dev(\/|$)/.test(pathname)) left = { userId: me.user.id, pathname, link: { to: pathname, search, hash } as LinkProps }
  }, [me.user.id, pathname, search, hash])

  // A directory record, or an organization this operator is not a member of: the name comes from the directory.
  const record = /^\/system\/(users|organizations)\/([^/]+)/.exec(pathname)
  const kind = record?.[1] === "users" ? "users" : "orgs"
  const outside = inUrl && !member ? org?.id : undefined
  const recordId = record ? decodeURIComponent(record[2]!) : outside
  const canName = !!recordId && !!(kind === "users" ? me.userRead : me.orgRead)
  const detail = useQuery({ ...directoryDetailQuery(kind, me.user.id, recordId ?? ""), enabled: canName })
  const named = canName && detail.isSuccess // a disabled query still returns what it cached before the permission went
  const recordName = named ? detail.data.name : kind === "users" ? "User" : "Organization"
  const orgName = outside ? recordName : org?.name

  const inOrg = org ? orgEntries(me, org) : []
  const operations = operationsEntries(me)

  // Where you are. The step with a tooltip says what an action on this page affects.
  const trail = (): Crumb[] => {
    const orgPage = inUrl ? inOrg.find((e) => isAt(e, pathname)) : undefined
    if (orgPage) return [{ label: orgName!, title: member || named ? `Organization · ${orgName}` : "Organization", link: orgPage === inOrg[0] ? undefined : linkTo(inOrg[0]!.link) }, { label: orgPage.title }]
    const own = personalEntries.find((e) => isAt(e, pathname))
    if (own) return [{ label: own.title }]
    const page = operations.find((e) => isAt(e, pathname))
    if (!page) return []
    const client = /^\/applications\/clients\/([^/]+)/.exec(pathname)?.[1]
    const leaf = client ? decodeURIComponent(client) : pathname === "/applications/register" ? "Register" : record ? recordName : undefined
    const oneOrg = !!record && kind === "orgs"
    return [
      { label: "Operations", title: oneOrg ? undefined : "System · all organizations" },
      // Back to the list keeps the search it was opened from. No link to a list this person cannot read.
      { label: page.title, link: canOpen(me, page, page.at) ? linkTo(page.at === "/applications" ? { to: "/applications", search: { q } } : page.link) : undefined },
      ...(leaf ? [{ label: leaf, title: oneOrg ? (named ? `Organization · ${leaf}` : "Organization") : undefined }] : []),
    ]
  }

  // Switching keeps the page when the other organization has it, else opens its overview.
  const selectOrg = (id: string) => {
    const to = me.orgs.find((o) => o.id === id)!
    remember(me.user.id, id)
    const pages = orgEntries(me, to).filter((e) => e.show)
    const here = inUrl ? inOrg.findIndex((e) => isAt(e, pathname)) : -1
    const same = here < 0 ? undefined : pages.find((e) => e.title === inOrg[here]!.title)
    void navigate((same ?? pages[0]!).link as { to: "/" })
  }
  const role = (o: Org) => o.role.split(",").join(", ")

  return (
    <>
      <AppShell app={AUTH_APP} apps={apps} appsFooter={<Link to="/">All my apps</Link>}
        crumbs={trail()} onSearch={find} account={accountOf(me)}
        scope={(me.orgs.length > 0 || me.orgRead) && (
          <ScopeSelector label="organization" onSelect={selectOrg}
            items={me.orgs.map((o) => ({ id: o.id, name: o.name, detail: role(o), keywords: [o.slug] }))}
            current={org && { id: org.id, name: orgName!, detail: !member ? (me.orgRead ? "Operator view" : "Not a member") : record ? "Your organization" : role(org) }}
            actions={me.orgRead ? [{ title: "Browse all organizations…", icon: Search, onSelect: () => void navigate({ to: "/system/organizations" }) }] : []} />
        )}
        nav={[
          // Nothing to fold for someone who only has their organization's pages.
          { name: "Organization", label: operations.some((e) => e.show) ? "Organization" : undefined, items: toNav(inOrg, pathname) },
          { name: "Operations", label: "Operations", items: toNav(operations, pathname) },
          // Account security is in the account menu.
          { name: "More", bottom: true, items: [...toNav(personalEntries.slice(0, 1), pathname), { title: "Developer", icon: Boxes, link: linkTo({ to: "/dev" }) }] },
        ]}>
        <Outlet />
      </AppShell>
      <Jump open={finding} onOpenChange={setFinding} />
    </>
  )
}

export function Jump({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const me = useMe()
  const navigate = useNavigate()
  const groups: { key: string; heading: string; orgId?: string; entries: Entry[] }[] = [
    { key: "personal", heading: "Personal", entries: personalEntries },
    ...me.orgs.map((o) => ({ key: o.id, heading: o.name, orgId: o.id, entries: orgEntries(me, o) })),
    { key: "developer", heading: "Developer", entries: developerEntries(me) },
    { key: "operations", heading: "Operations", entries: operationsEntries(me) },
  ]
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Jump to an organisation or page…" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        {groups.filter((g) => g.entries.some((e) => e.show)).map((g) => (
          <CommandGroup key={g.key} heading={g.heading}>
            {g.entries.filter((e) => e.show).map((e) => (
              <CommandItem key={e.at} value={`${g.heading} ${e.title}`} keywords={e.keywords} onSelect={() => {
                onOpenChange(false)
                if (g.orgId) remember(me.user.id, g.orgId)
                void navigate(e.link as { to: "/" })
              }}>
                <e.icon /> {e.title}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </CommandDialog>
  )
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="h-12 border-b" />
      <div className="flex flex-1">
        <div className="hidden w-56 border-r bg-sidebar p-2 md:block"><Skeleton className="h-10 w-full" /></div>
        <div className="mx-auto w-full max-w-[75rem] space-y-4 px-4 py-5 md:px-8 md:py-7"><Skeleton className="h-8 w-64" /><Skeleton className="h-40 w-full" /></div>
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
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground [overflow-wrap:anywhere]">{description}</p>}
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
        {description && <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground [overflow-wrap:anywhere]">{description}</p>}
      </div>
      {actions}
    </div>
  )
}
