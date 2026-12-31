import { createContext, useContext, type ComponentType } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from "@tanstack/react-router"
import { QueryState } from "@noovoleum/ui"
import { SignIn } from "./sign-in"
import { Consent } from "./consent"
import { Setup, getSetup } from "./setup"
import { findOrg, Shell, useAddress, useMe } from "./shell"
import { ApiError, directoryDetailQuery } from "./directory-data"
import { Directory, DirectoryDetail } from "./pages/access"
import { Home } from "./pages/home"
import { AccountDevices, AccountGeneral, AccountSecurity } from "./pages/account-security"
import { AccountConnections } from "./pages/connections"
import { Overview } from "./pages/overview"
import { MemberRoles, Members } from "./pages/members"
import { RolePage, Roles } from "./pages/roles"
import { OrgAppsPage } from "./pages/ceiling"
import { SsoPage } from "./pages/sso"
import { OrgSettings } from "./pages/org-settings"
import { ApplicationsPage, ClientPage, RegisterApplication } from "./pages/applications"
import { SystemSettingsPage, type SystemSection } from "./pages/system"
import { AuditPage, OrgAuditPage } from "./pages/audit"
import { AsksPage } from "./pages/asks"
import { ProposalsPage } from "./pages/proposals"
import { PlatformStaff } from "./pages/staff"
import { SessionsPage } from "./pages/sessions"
import { OrgTemplatePage, OrgTemplatesPage } from "./pages/org-templates"
import { DevLayout } from "./dev/dev-layout"
import { DevIndex } from "./dev"
import { ApiReferencePage } from "./dev/api-reference"
import { DocsPage } from "./dev/docs"
import { DesignPlayground } from "./dev/private-build"

const root = createRootRoute({ component: Outlet })
const signIn = createRoute({ getParentRoute: () => root, path: "/sign-in", component: SignIn })
const consent = createRoute({ getParentRoute: () => root, path: "/consent", component: Consent })
const setup = createRoute({ getParentRoute: () => root, path: "/setup", loader: ({ abortController }) => getSetup(abortController.signal, true),
  component: () => <Setup status={setup.useLoaderData()} /> })
const shell = createRoute({ getParentRoute: () => root, id: "shell", component: Shell })
const index = createRoute({ getParentRoute: () => shell, path: "/", component: Home })
const account = createRoute({ getParentRoute: () => shell, path: "/account", component: AccountGeneral })
const accountSecurity = createRoute({ getParentRoute: () => shell, path: "/account/security", component: AccountSecurity })
const accountDevices = createRoute({ getParentRoute: () => shell, path: "/account/devices", component: AccountDevices })
const accountConnections = createRoute({ getParentRoute: () => shell, path: "/account/connections", component: AccountConnections })
const org = createRoute({ getParentRoute: () => shell, path: "/orgs/$orgId", component: OrgScope })
const OrgId = createContext("")
/** Addresses carry the slug and pages work with the id. An id or an earlier slug moves to the address in use now. */
function OrgScope() {
  const me = useMe(), { orgId: ref } = org.useParams()
  const mine = findOrg(me, ref)
  const cache = useQueryClient(), lookup = directoryDetailQuery("orgs", me.user.id, ref)
  const outside = useQuery({ ...lookup, enabled: !mine && !!me.orgRead })
  const found = mine ?? (me.orgRead ? outside.data : undefined)
  const moved = useAddress(ref, found?.slug)
  // Not `isPending`: after a 404 the page below may read again on mount, which would cause a remount loop.
  if (moved || (!mine && me.orgRead && !outside.isFetched)) return <p role="status" className="text-sm text-muted-foreground">Loading organization…</p>
  // Reset on Retry so the page waits for the ID again. A slug works for member reads but not edits.
  if (!found && me.orgRead && outside.isError && !(outside.error instanceof ApiError && outside.error.status === 404)) {
    return <QueryState pending={false} error={outside.error} errorTitle="Could not load this organization"
      onRetry={() => void cache.resetQueries({ queryKey: lookup.queryKey, exact: true })} retrying={outside.isFetching}>{null}</QueryState>
  }
  return <OrgId.Provider value={found?.id ?? ref}><Outlet /></OrgId.Provider> // unknown: the page says so
}
// Keyed by organization: a draft or an open dialog must not follow you into the next one, where it would be saved.
const orgPage = (Page: ComponentType<{ orgId: string }>) => () => { const orgId = useContext(OrgId); return <Page key={orgId} orgId={orgId} /> }
const orgIndex = createRoute({ getParentRoute: () => org, path: "/", component: () => <Navigate from={org.fullPath} to="overview" /> })
const overview = createRoute({ getParentRoute: () => org, path: "/overview", component: orgPage(Overview) })
const members = createRoute({ getParentRoute: () => org, path: "/members", component: orgPage(Members) })
const roles = createRoute({ getParentRoute: () => org, path: "/roles", component: orgPage(Roles) })
const roleNew = createRoute({ getParentRoute: () => org, path: "/roles/-/new",
  component: () => { const orgId = useContext(OrgId); return <RolePage key={`${orgId}/-/new`} orgId={orgId} roleId={null} tab="permissions" /> } })
const roleTabSearch = (search: Record<string, unknown>) => ({ tab: (search.tab === "people" ? "people" : "permissions") as "permissions" | "people" })
const roleDetail = createRoute({ getParentRoute: () => org, path: "/roles/$roleId", validateSearch: roleTabSearch,
  component: () => { const orgId = useContext(OrgId), { roleId } = roleDetail.useParams(), { tab } = roleDetail.useSearch(); return <RolePage key={`${orgId}/${roleId}`} orgId={orgId} roleId={roleId} tab={tab} /> } })
// What an organization has is set in Instance settings; its own Roles page says which apps that is.
const ceiling = createRoute({ getParentRoute: () => org, path: "/ceiling", component: () => <Navigate from={org.fullPath} to="roles" replace /> })
const memberRoles = createRoute({ getParentRoute: () => org, path: "/members/$memberId",
  component: () => { const orgId = useContext(OrgId), { memberId } = memberRoles.useParams(); return <MemberRoles key={`${orgId}/${memberId}`} orgId={orgId} memberId={memberId} /> } })
const sso = createRoute({ getParentRoute: () => org, path: "/sso", component: orgPage(SsoPage) })
const orgSettings = createRoute({ getParentRoute: () => org, path: "/settings", component: orgPage(OrgSettings) })
const orgAudit = createRoute({ getParentRoute: () => org, path: "/audit", component: orgPage(OrgAuditPage) })
const appSearch = (search: Record<string, unknown>) => ({ q: typeof search.q === "string" ? search.q.slice(0, 100) : "" })
const applications = createRoute({ getParentRoute: () => shell, path: "/applications", validateSearch: appSearch,
  component: () => <ApplicationsPage q={applications.useSearch().q} /> })
const register = createRoute({ getParentRoute: () => shell, path: "/applications/register", validateSearch: appSearch,
  component: () => <RegisterApplication q={register.useSearch().q} /> })
const client = createRoute({ getParentRoute: () => shell, path: "/applications/clients/$app", validateSearch: appSearch,
  component: () => <ClientPage app={client.useParams().app} q={client.useSearch().q} tab="oauth" /> })
const general = createRoute({ getParentRoute: () => shell, path: "/applications/clients/$app/general", validateSearch: appSearch,
  component: () => <ClientPage app={general.useParams().app} q={general.useSearch().q} tab="general" /> })
// Old tab addresses keep working as redirects to the merged OAuth tab.
const oauth = createRoute({ getParentRoute: () => shell, path: "/applications/clients/$app/oauth", validateSearch: appSearch,
  component: () => <Navigate to="/applications/clients/$app" params={{ app: oauth.useParams().app }} search={{ q: oauth.useSearch().q }} replace /> })
const redirects = createRoute({ getParentRoute: () => shell, path: "/applications/clients/$app/redirects", validateSearch: appSearch,
  component: () => <Navigate to="/applications/clients/$app" params={{ app: redirects.useParams().app }} search={{ q: redirects.useSearch().q }} hash="redirects" replace /> })
const permissions = createRoute({ getParentRoute: () => shell, path: "/applications/clients/$app/permissions", validateSearch: appSearch,
  component: () => <ClientPage app={permissions.useParams().app} q={permissions.useSearch().q} tab="permissions" /> })
const agents = createRoute({ getParentRoute: () => shell, path: "/applications/clients/$app/agents", validateSearch: appSearch,
  component: () => <ClientPage app={agents.useParams().app} q={agents.useSearch().q} tab="agents" /> })
const users = createRoute({ getParentRoute: () => shell, path: "/system/users", component: () => <Directory key="users" kind="users" /> })
const user = createRoute({ getParentRoute: () => shell, path: "/system/users/$id", component: () => <DirectoryDetail key={user.useParams().id} kind="users" record={user.useParams().id} /> })
const organizations = createRoute({ getParentRoute: () => shell, path: "/system/organizations", component: () => <Directory key="orgs" kind="orgs" /> })
const organization = createRoute({ getParentRoute: () => shell, path: "/system/organizations/$id", component: () => <DirectoryDetail key={organization.useParams().id} kind="orgs" record={organization.useParams().id} /> })
const organizationApps = createRoute({ getParentRoute: () => shell, path: "/system/organizations/$id/apps",
  component: OrganizationApps })
function OrganizationApps() {
  const me = useMe(), { id: ref } = organizationApps.useParams()
  const org = useQuery({ ...directoryDetailQuery("orgs", me.user.id, ref), enabled: !!me.orgRead })
  const moved = useAddress(ref, org.data?.slug)
  // Not `isPending`: see OrgScope.
  if (moved || (me.orgRead && !org.isFetched)) return <p role="status" className="text-sm text-muted-foreground">Loading organization…</p>
  const orgId = org.data?.id ?? ref
  return <OrgAppsPage key={orgId} orgId={orgId} />
}
// Organization templates have their own address, below /system and not below /system/organizations/: the shell would take
// the next part of the address for an organization.
const organizationTemplates = createRoute({ getParentRoute: () => shell, path: "/system/organization-templates", component: () => <OrgTemplatesPage key="templates" /> })
const organizationTemplateNew = createRoute({ getParentRoute: () => shell, path: "/system/organization-templates/new",
  component: () => <OrgTemplatePage key="new" id={null} /> })
const organizationTemplate = createRoute({ getParentRoute: () => shell, path: "/system/organization-templates/$id",
  component: () => { const { id } = organizationTemplate.useParams(); return <OrgTemplatePage key={id} id={decodeURIComponent(id)} /> } })
const staff = createRoute({ getParentRoute: () => shell, path: "/system/staff", component: PlatformStaff })
const approvals = createRoute({ getParentRoute: () => shell, path: "/approvals", validateSearch: (search: Record<string, unknown>) => ({ id: typeof search.id === "string" ? search.id.slice(0, 64) : undefined }),
  component: () => <ProposalsPage id={approvals.useSearch().id} /> })
const asks = createRoute({ getParentRoute: () => shell, path: "/approvals/settings", validateSearch: (search: Record<string, unknown>): { app?: string; side?: "organization"; org?: string } => ({
  app: typeof search.app === "string" ? search.app.slice(0, 32) : undefined,
  side: search.side === "organization" ? "organization" as const : undefined,
  org: typeof search.org === "string" ? search.org.slice(0, 64) : undefined,
}), component: () => { const s = asks.useSearch(); return <AsksPage app={s.app} side={s.side} org={s.org} /> } })
const sessions = createRoute({ getParentRoute: () => shell, path: "/system/sessions", component: SessionsPage })
// Merged System settings (CONSOLE §2 pages 1+10+11): one page, deep-linked by section.
// The old /system/overview and /system/system paths keep working as redirects.
const systemSearch = (search: Record<string, unknown>) => ({
  section: (search.section === "overview" || search.section === "security" || search.section === "keys" || search.section === "changelog" ? search.section : undefined) as SystemSection | undefined,
})
const systemSettings = createRoute({ getParentRoute: () => shell, path: "/system/settings", validateSearch: systemSearch,
  component: () => <SystemSettingsPage section={systemSettings.useSearch().section} /> })
const systemOverview = createRoute({ getParentRoute: () => shell, path: "/system/overview",
  component: () => <Navigate to="/system/settings" search={{ section: "overview" }} replace /> })
const system = createRoute({ getParentRoute: () => shell, path: "/system/system",
  component: () => <Navigate to="/system/settings" search={{ section: "keys" }} replace /> })
// The App permissions catalog moved into each application's Permissions tab.
const apps = createRoute({ getParentRoute: () => shell, path: "/registered-apps", component: () => <Navigate to="/applications" search={{ q: "" }} replace /> })
const audit = createRoute({ getParentRoute: () => shell, path: "/audit", component: AuditPage })
// Public references and ACL-protected Developer content share navigation, not asset delivery.
const devLayout = createRoute({ getParentRoute: () => root, path: "/dev", component: DevLayout })
const devIndex = createRoute({ getParentRoute: () => devLayout, path: "/", component: DevIndex })
const devDesign = createRoute({ getParentRoute: () => devLayout, path: "/design-system", component: DesignPlayground })
// Both document pages keep the open document in the address.
const docSearch = (search: Record<string, unknown>) => ({ doc: typeof search.doc === "string" ? search.doc.slice(0, 64) : undefined })
const devDocs = createRoute({ getParentRoute: () => devLayout, path: "/docs", validateSearch: docSearch,
  component: () => <DocsPage internal doc={devDocs.useSearch().doc} /> })
const publicDocs = createRoute({ getParentRoute: () => devLayout, path: "/integration", validateSearch: docSearch,
  component: () => <DocsPage doc={publicDocs.useSearch().doc} /> })
const devApi = createRoute({ getParentRoute: () => devLayout, path: "/api", component: () => <ApiReferencePage className="h-full" heading={false} /> })

export const router = createRouter({
  routeTree: root.addChildren([signIn, consent, setup, devLayout.addChildren([devIndex, devDesign, devDocs, publicDocs, devApi]), shell.addChildren([index, account, accountSecurity, accountDevices, accountConnections, org.addChildren([orgIndex, overview, members, memberRoles, roles, roleNew, roleDetail, ceiling, sso, orgSettings, orgAudit]), applications, register, client, general, oauth, redirects, permissions, agents, users, user, organizations, organization, organizationApps, organizationTemplates, organizationTemplateNew, organizationTemplate, staff, approvals, asks, sessions, systemOverview, systemSettings, system, apps, audit])]),
  defaultPreload: "intent",
})

declare module "@tanstack/react-router" {
  interface Register { router: typeof router }
}
