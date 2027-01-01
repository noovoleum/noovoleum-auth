// The console's frame: @noovoleum/ui's AppShell fed from one navigation list, which also drives the breadcrumb and ⌘K.
import * as React from "react"
import { Link, Navigate, Outlet, useNavigate, useParams, useLocation, type LinkProps } from "@tanstack/react-router"
import { useAtomValue } from "@effect/atom-react"
import { useQuery } from "@tanstack/react-query"
import { AsyncResult, Atom } from "effect/reactivity"
import { AppWindow, ArrowLeft, Boxes, BookOpen, Building2, FileCode2, Fingerprint, Gauge, History, House, KeyRound, LayoutTemplate, Lock, MonitorSmartphone, Palette, Plug, ScrollText, ServerCog, Settings, ShieldCheck, UserCog, UserRound, Users, type LucideIcon } from "lucide-react"
import {
  AppShell, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, type Crumb,
  type NavGroup, ScopeSelector, type ShellAccount, type ShellApp, Skeleton,
} from "@noovoleum/ui"
import { may } from "./role-permissions"
import { meAtom, myAppsAtom } from "./data"
import { directoryDetailQuery, INSTANCE_ROLE, orgRole } from "./directory-data"
import { proposalsQuery, waiting } from "./proposals-data"
import type { Me as MeSchema } from "../../../shared/api.ts"
import type { SystemSection } from "./pages/system"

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
/** The membership an address names: by id, by slug, or by a slug the organization had before. */
export const findOrg = (me: Me, ref: string | undefined): Org | undefined =>
  me.orgs.find((o) => o.id === ref) ?? me.orgs.find((o) => o.slug === ref) ?? me.orgs.find((o) => !!ref && o.aliases?.includes(ref))
/** Moves an address that names a record by its id, or by a name it had before, to the name in use now; true while it does.
 *  An effect and not <Navigate>, which navigates again on every render until the new address is in place. */
export function useAddress(ref: string, address: string | null | undefined) {
  const navigate = useNavigate(), { pathname } = useLocation()
  const moved = !!address && address !== ref
  const at = pathname.startsWith("/orgs/") ? 2 : 3 // where the record is: /orgs/<ref>/…, /system/<kind>/<ref>/…
  React.useEffect(() => {
    if (moved) void navigate({ to: pathname.split("/").map((part, i) => i === at ? address : part).join("/") as "/", search: true, hash: true, replace: true })
    // Once per address, not once per step of the navigation.
  }, [ref, address])
  return moved
}
/** How links name an organization: its slug, or the id until that is known. */
export const orgRef = (me: Me, id: string) => findOrg(me, id)?.slug ?? id
/** The org this page is about (URL), else the remembered one. `inUrl` is false on non-org routes; `member` is false when
 *  an operator opens an org they don't belong to (its pages still work; we just don't know its name here). */
export function useCurrentOrg(): { org: Org | undefined; inUrl: boolean; member: boolean } {
  const me = useMe()
  const { orgId } = useParams({ strict: false }) as { orgId?: string }
  // Select only the organization named on Approval Settings: a full location makes every render subscribe to every
  // navigation, and a page that redirects on render would navigate again without end.
  const chosen = useLocation({ select: (l: { pathname: string; search: unknown }) => l.pathname === "/approvals/settings" ? (l.search as { org?: string }).org : undefined })
  if (!orgId) {
    // An organization named on Approval Settings is never replaced by the remembered one: an address that names one we
    // cannot find must not show another organization's limits.
    if (chosen !== undefined) return { org: findOrg(me, chosen), inUrl: false, member: true }
    return { org: rememberedOrg(me), inUrl: false, member: true }
  }
  const fromUrl = findOrg(me, orgId)
  return { org: fromUrl ?? outsideOrg(orgId), inUrl: true, member: !!fromUrl }
}
const outsideOrg = (id: string): Org => ({ id, slug: id, name: "Organization", role: "", permissions: [] })
export const isOrgAdmin = (role: string) => role.split(",").some((r) => r === "owner" || r === "admin")
/** The organization's log: a platform audit reader, or whoever holds audit:read in it (role-permissions.ts `may`: an
 *  active organization that is not the pinned one; the server decides the same, acl.ts tenantAdmin). */
export const canReadOrgAudit = (me: Me, org: Org) => !!me.auditRead || may(org, "audit:read")
const staffLabel = (me: Me) => me.platformOwner ? INSTANCE_ROLE.platform_owner! : me.platformDeveloper ? INSTANCE_ROLE.platform_developer! : null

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

/** `at` is the entry's path; it stays current on the pages below it. `keywords` are extra words ⌘K finds it by.
 *  Entries with the same `section` are one sidebar item, named after the first one shown, and tabs on the page. */
type Entry = { section?: string; title: string; icon: LucideIcon; at: string; link: LinkProps; show: boolean; exact?: boolean; keywords?: string[]; settings?: boolean }

// Organization admins can also see why single sign-on isn't included (SSO §5).
// ponytail: visibility, like the page's own gating, reads this member's own org entry only — an ancestor's
// subtree grant is invisible in the shell though the server allows it (review F4). Surface through /v1/me if used.
const canSeeSso = (me: Me, org: Org) => !!me.orgRead || (!org.pinned && isOrgAdmin(org.role)) || org.permissions.some((p) => p === "sso:connection:read" || p === "sso:connection:manage")

function orgEntries(me: Me, org: Org): Entry[] {
  const page = (id: string, title: string, icon: LucideIcon, show = true): Entry =>
    ({ title, icon, show, keywords: [id], at: `/orgs/${org.slug}/${id}`, link: { to: `/orgs/$orgId/${id}` as "/orgs/$orgId/overview", params: { orgId: org.slug } } })
  return [
    page("overview", "Overview", Gauge),
    page("members", "Members", Users),
    page("roles", "Roles", KeyRound),
    page("audit", "Audit log", History, canReadOrgAudit(me, org)),
    { ...page("settings", "General", Settings), settings: true },
    { ...page("sso", "Single sign-on", Fingerprint, canSeeSso(me, org)), settings: true, keywords: ["sso", "domains", "identity provider"] },
  ]
}

/** Everything about the platform as a whole, never one organization. An area of its own, opened from the foot of the sidebar.
 *  Organizations and Templates are one entry with two tabs. */
export const ORGANIZATION_TEMPLATES = "/system/organization-templates"
const platformEntries = (me: Me): Entry[] => [
  { title: "Organizations", section: "organizations", icon: Building2, at: "/system/organizations", link: { to: "/system/organizations" }, show: !!me.orgRead, keywords: ["apps and features", "ceiling"] },
  { title: "Templates", section: "organizations", icon: LayoutTemplate, at: ORGANIZATION_TEMPLATES, link: { to: ORGANIZATION_TEMPLATES }, show: !!me.orgRead, keywords: ["organization templates", "features"] },
  { title: "Users", section: "users", icon: UserRound, at: "/system/users", link: { to: "/system/users" }, show: !!me.userRead },
  { title: "Sessions", section: "users", icon: MonitorSmartphone, at: "/system/sessions", link: { to: "/system/sessions" }, show: !!me.sessionRead },
  { title: "Applications", icon: AppWindow, at: "/applications", link: { to: me.appRead ? "/applications" : "/applications/register", search: { q: "" } }, show: !!(me.appRead || me.appManage) },
  { title: "Instance admins", icon: UserCog, at: "/system/staff", link: { to: "/system/staff" }, show: !!me.platformRead, keywords: ["approvals", "requests"] },
  { title: "Audit log", icon: ScrollText, at: "/audit", link: { to: "/audit" }, show: !!me.auditRead, keywords: ["system"] },
  { title: "General", icon: Settings, at: "/system/settings", link: { to: "/system/settings", search: { section: undefined } }, show: !!(me.settingsRead || me.systemRead || me.platformRead), keywords: ["system settings", "overview", "security", "signing keys", "changelog", "version"] },
]
const PLATFORM = "Instance settings"
export const APPS_AND_FEATURES = "Apps and features"
const isPlatform = (pathname: string) => /^\/(system|applications|audit)(\/|$)/.test(pathname)

/** The Developer pages. They have a sidebar of their own (`developerNav`); the console's only links to the first. */
export const developerEntries = (me: Me | undefined): Entry[] => [
  { title: "Developer tools", icon: Boxes, at: "/dev", exact: true, link: { to: "/dev" }, show: true },
  { title: "Design system", icon: Palette, at: "/dev/design-system", link: { to: "/dev/design-system" }, show: !!me?.devDesignRead },
  { title: "Internal docs", icon: BookOpen, at: "/dev/docs", link: { to: "/dev/docs" }, show: !!me?.devDocsRead },
  { title: "Integration", icon: Plug, at: "/dev/integration", link: { to: "/dev/integration" }, show: true },
  { title: "API docs", icon: FileCode2, at: "/dev/api", link: { to: "/dev/api" }, show: true },
]

const personalEntries: Entry[] = [
  { title: "Home", icon: House, at: "/", exact: true, link: { to: "/" }, show: true, keywords: ["my apps", "apps", "approvals"] },
]
/** There only while Auth has an MCP address; without one the server answers 404, which the query gives as null. */
const approvalsEntry: Entry = { title: "Approvals", icon: ShieldCheck, at: "/approvals", link: { to: "/approvals", search: { id: undefined } }, show: true, keywords: ["agents", "proposals"] }
export const APPROVAL_SETTINGS = "Approval Settings"
const approvalSettingsEntry: Entry = { title: APPROVAL_SETTINGS, icon: Settings, at: "/approvals/settings", link: { to: "/approvals/settings", search: { app: undefined } }, show: true, keywords: ["agents", "actions"] }
const ACCOUNT = "Account settings"
const connectionsEntry: Entry = { title: "Connections", icon: Plug, at: "/account/connections", link: { to: "/account/connections" }, show: true, keywords: ["agents", "mcp", "apps", "automations", "oauth"] }
/** What is about the signed-in person, wherever they work. An area of its own, opened from the account menu. */
const accountEntries: Entry[] = [
  { title: "General", icon: UserRound, at: "/account", exact: true, link: { to: "/account" }, show: true, keywords: ["profile", "name", "username", "avatar"] },
  { title: "Security", icon: Lock, at: "/account/security", link: { to: "/account/security" }, show: true, keywords: ["passkey", "authenticator", "sign-in"] },
  { title: "Devices", icon: MonitorSmartphone, at: "/account/devices", link: { to: "/account/devices" }, show: true, keywords: ["sessions", "sign out"] },
  connectionsEntry,
]
/** As they are shown: no Connections where Auth has no MCP address. The proposals request answers `null` then, from the same 404;
 *  one that failed says nothing about it, so the page stays reachable. */
const accountShown = (proposals: unknown) => accountEntries.filter((e) => e !== connectionsEntry || proposals !== null)
const isAccount = (pathname: string) => /^\/account(\/|$)/.test(pathname)
/** Developer is for people whose role includes it; its public pages stay reachable by address. */
const isDeveloper = (me: Me) => !!(me.platformDeveloper || me.devDesignRead || me.devDocsRead)

export const isAt = (e: Entry, pathname: string) => pathname === e.at || (!e.exact && pathname.startsWith(`${e.at}/`))
// The router marks a link current on every page below its target; the shell decides that itself.
export const linkTo = (link: LinkProps) => <Link {...link} activeOptions={{ exact: true }} />
/** What this person can see, with the entries of one section together. */
const sections = (entries: Entry[]) => {
  const all: Entry[][] = []
  for (const e of entries) if (e.show) {
    const same = e.section && all.find((s) => s[0]!.section === e.section)
    if (same) same.push(e)
    else all.push([e])
  }
  return all
}
const toNav = (entries: Entry[], pathname: string): NavGroup["items"] =>
  sections(entries).map((s) => ({ title: s[0]!.title, icon: s[0]!.icon, active: s.some((e) => isAt(e, pathname)), link: linkTo(s[0]!.link) }))

export const tabLink = "-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
/** The other pages of this section, on each of its own pages but not on a record below one. */
function SectionTabs({ entries, pathname }: { entries: Entry[]; pathname: string }) {
  const tabs = sections(entries).find((s) => s.length > 1 && s.some((e) => e.at === pathname))
  return tabs && (
    <nav aria-label={`${tabs[0]!.title} pages`} className="flex gap-6 overflow-x-auto border-b">
      {tabs.map((e) => <Link key={e.at} {...e.link} activeOptions={{ exact: true }} className={tabLink}>{e.title}</Link>)}
    </nav>
  )
}

/** Whether this person can open `pathname`, a page at or below the entry. Registering an application takes managing, the rest of Applications reading. */
const canOpen = (me: Me, e: Entry, pathname: string) =>
  e.show && isAt(e, pathname) && (e.at !== "/applications" || !!(pathname === "/applications/register" ? me.appManage : me.appRead))
/** The same for the sections of General, which share one address. */
export const canOpenSection = (me: Me, section: SystemSection) =>
  !!(section === "overview" ? me.platformRead : section === "security" ? me.settingsRead : me.systemRead)

// Where "Back to app" returns to, and who was there: `any` from Developer, `app` from the platform area. In memory only.
type Place = { userId: string; pathname: string; link: LinkProps }
const left: { any?: Place; app?: Place } = {}
/** Back there if this person can still open it: access may be gone, or somebody else signed in. Otherwise Home. */
function backLink(me: Me | undefined, from: Place | undefined): LinkProps {
  if (!me || from?.userId !== me.user.id) return { to: "/" }
  const { pathname, link } = from
  const orgId = /^\/orgs\/([^/]+)/.exec(pathname)?.[1]
  const org = findOrg(me, orgId) ?? (orgId && me.orgRead ? outsideOrg(orgId) : undefined)
  const entries = [...personalEntries, approvalsEntry, ...accountEntries, ...platformEntries(me), ...(org ? orgEntries(me, org) : [])]
  if (!entries.some((e) => canOpen(me, e, pathname))) return { to: "/" }
  const { section } = link.search as { section?: SystemSection }
  return pathname === "/system/settings" && section && !canOpenSection(me, section) ? { to: "/system/settings", search: { section: undefined } } : link
}

// When this build's commit was made, in UTC: each deploy reads differently. The commit itself is for instance admins only,
// and so is the changelog this links them to; the bundle is public, so it never carries either.
const created = new Date(import.meta.env.VITE_CREATED ?? "")
export const built = Number.isNaN(created.getTime()) ? undefined : created
export const versionOf = (date: Date) => date.toISOString().replace(/^(\d+)-(\d+)-(\d+)T(\d+):(\d+).*/, "v$1.$2$3.$4$5")
const VERSION = built ? versionOf(built) : "Development build"
export function Version({ me }: { me?: Me }) {
  const title = built && `Built from the code of ${built.toLocaleString()}`
  return me?.systemRead
    ? <Link to="/system/settings" search={{ section: "changelog" }} title={title} className="rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">{VERSION}</Link>
    : <span title={title}>{VERSION}</span>
}

const backNav = (me: Me | undefined, from: Place | undefined): NavGroup =>
  ({ name: "Console", items: [{ title: "Back to app", icon: ArrowLeft, link: linkTo(backLink(me, from)) }] })
export const developerNav = (me: Me | undefined, pathname: string): NavGroup[] => [
  backNav(me, left.any),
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
  name: me.user.name, email: me.user.email, image: me.user.image, badge: staffLabel(me) ?? undefined,
  items: [
    { title: ACCOUNT, icon: Settings, link: <Link to="/account" /> },
  ],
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
  const chosenOrg = useLocation({ select: (l: { pathname: string; search: unknown }) => l.pathname === "/approvals/settings" ? (l.search as { org?: string }).org : undefined })
  React.useEffect(() => {
    const found = chosenOrg ? findOrg(me, chosenOrg) : undefined
    if (found) remember(me.user.id, found.id)
  }, [chosenOrg, me])
  React.useEffect(() => {
    // The address is already /dev while this frame is on its way out.
    if (/^\/dev(\/|$)/.test(pathname)) return
    left.any = { userId: me.user.id, pathname, link: { to: pathname, search, hash } as LinkProps }
    if (!isPlatform(pathname) && !isAccount(pathname)) left.app = left.any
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
  const inPlatform = platformEntries(me)
  // One request for two menu entries, Approvals and Connections.
  const proposals = useQuery(proposalsQuery(me.user.id))
  const inAccount = accountShown(proposals.data)
  const platformHome = inPlatform.find((e) => e.show)
  const platform = isPlatform(pathname), account = isAccount(pathname)

  // Where you are, after the app and the organization, which have their own selectors in the bar.
  const sectionStep = (entries: Entry[], page: Entry): Crumb[] => {
    const first = sections(entries).find((s) => s.includes(page))?.[0]
    return first && first !== page ? [{ label: first.title, link: linkTo(first.link) }] : []
  }
  const trail = (): Crumb[] => {
    const orgPage = inUrl ? inOrg.find((e) => isAt(e, pathname)) : undefined
    if (orgPage) return [...sectionStep(inOrg, orgPage), { label: orgPage.title }]
    const own = [...personalEntries, approvalSettingsEntry, approvalsEntry].find((e) => isAt(e, pathname))
    if (own) return [{ label: own.title }]
    const settings = accountEntries.find((e) => isAt(e, pathname))
    if (settings) return [{ label: ACCOUNT, link: linkTo(accountEntries[0]!.link) }, { label: settings.title }]
    const page = inPlatform.find((e) => isAt(e, pathname))
    if (!page) return []
    const client = /^\/applications\/clients\/([^/]+)/.exec(pathname)?.[1]
    const leaf = client ? decodeURIComponent(client) : pathname === "/applications/register" ? "Register"
      : pathname.startsWith(`${ORGANIZATION_TEMPLATES}/`) ? (pathname.endsWith("/new") ? "New template" : "Template") : record ? recordName : undefined
    return [
      { label: PLATFORM, link: platformHome && linkTo(platformHome.link) },
      ...sectionStep(inPlatform, page),
      // Back to the list keeps the search it was opened from. No link to a list this person cannot read.
      { label: page.title, link: canOpen(me, page, page.at) ? linkTo(page.at === "/applications" ? { to: "/applications", search: { q } } : page.link) : undefined },
      ...(leaf && record && pathname.endsWith("/apps")
        ? [{ label: leaf, link: linkTo({ to: "/system/organizations/$id", params: { id: recordId! } } as LinkProps) }, { label: APPS_AND_FEATURES }]
        : leaf ? [{ label: leaf }] : []),
    ]
  }

  // Switching keeps the page when the other organization has it, else opens its overview. Approval Settings keeps its
  // side and app: its organization comes from this selector, and the address follows it so a draft asks before it changes.
  const selectOrg = (id: string) => {
    const to = me.orgs.find((o) => o.id === id)!
    if (pathname === "/approvals/settings") {
      const here = search as { app?: string; side?: "organization"; org?: string }
      void navigate({ to: "/approvals/settings", search: { ...here, org: id } })
      return
    }
    remember(me.user.id, id)
    const pages = orgEntries(me, to).filter((e) => e.show)
    const here = inUrl ? inOrg.findIndex((e) => isAt(e, pathname)) : -1
    const same = here < 0 ? undefined : pages.find((e) => e.title === inOrg[here]!.title)
    void navigate((same ?? pages[0]!).link as { to: "/" })
  }
  const role = (o: Org) => orgRole(o.role) || "No organization role"

  return (
    <>
      <AppShell app={AUTH_APP} apps={apps} appsFooter={<Link to="/">Home</Link>}
        crumbs={trail()} onSearch={find} account={accountOf(me)}
        scope={!platform && !account && (me.orgs.length > 0 || (inUrl && me.orgRead)) && (
          <ScopeSelector label="organization" onSelect={selectOrg}
            items={me.orgs.map((o) => ({ id: o.id, name: o.name, image: o.image, detail: role(o), keywords: [o.slug] }))}
            current={org && { id: org.id, name: orgName!, image: org.image, detail: member ? role(org) : me.orgRead ? "Viewing as instance admin" : "Not a member" }} />
        )}
        // The Personal group always holds Home; Approvals, with its count, follows while agents are on (proposals.data).
        // Account settings are in the account menu.
        nav={platform ? [backNav(me, left.app), { name: PLATFORM, items: toNav(inPlatform, pathname) }] : account ? [backNav(me, left.app), { name: ACCOUNT, items: toNav(inAccount, pathname) }] : [
          { name: "Personal", items: [...toNav(personalEntries, pathname), ...(proposals.data ? toNav([approvalsEntry], pathname).map((n) => ({ ...n, count: proposals.isSuccess ? waiting(proposals.data!).length : undefined })) : [])] },  // the count only from a read that succeeded, as on Home
          { name: "Organization", items: toNav(inOrg.filter((e) => !e.settings), pathname) },
          { name: "Settings", label: "Settings", items: toNav(inOrg.filter((e) => e.settings), pathname) },
          { name: "More", bottom: true, items: [
            ...(isDeveloper(me) ? [{ title: "Developer", icon: Boxes, link: linkTo({ to: "/dev" }) }] : []),
            ...(platformHome ? [{ title: PLATFORM, icon: ServerCog, link: linkTo(platformHome.link) }] : []),
          ] },
        ]} footer={<Version me={me} />}>
        <SectionTabs entries={platform ? inPlatform : inOrg} pathname={pathname} />
        <Outlet />
      </AppShell>
      <Jump open={finding} onOpenChange={setFinding} />
    </>
  )
}

export function Jump({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const me = useMe()
  const navigate = useNavigate()
  const proposals = useQuery(proposalsQuery(me.user.id))
  const groups: { key: string; heading: string; orgId?: string; entries: Entry[] }[] = [
    { key: "personal", heading: "Personal", entries: proposals.data ? [...personalEntries, approvalsEntry, approvalSettingsEntry] : personalEntries },
    { key: "account", heading: ACCOUNT, entries: accountShown(proposals.data) },
    ...me.orgs.map((o) => ({ key: o.id, heading: o.name, orgId: o.id, entries: orgEntries(me, o) })),
    { key: "developer", heading: "Developer", entries: developerEntries(me) },
    { key: "platform", heading: PLATFORM, entries: platformEntries(me) },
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
        <div className="hidden w-56 border-r bg-sidebar md:block" />
        <div className="mx-auto w-full max-w-[75rem] space-y-4 px-4 py-5 md:px-8 md:py-7"><Skeleton className="h-8 w-64" /><Skeleton className="h-40 w-full" /></div>
      </div>
    </div>
  )
}

export function Fatal({ message }: { message: string }) {
  return <div className="m-auto max-w-lg p-6 text-center text-sm text-destructive">{message}</div>
}

export function PageHeader({ title, description, count, actions }: { title: string; description?: React.ReactNode; count?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-72">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-[26px] leading-tight font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
          {/* How many the page lists, beside its name: what is loaded, never a total nobody counted. */}
          {count != null && <span className="text-sm text-muted-foreground tabular-nums">{count}</span>}
        </div>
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
