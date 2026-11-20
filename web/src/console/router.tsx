import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from "@tanstack/react-router"
import { SignIn } from "./sign-in"
import { Setup, getSetup } from "./setup"
import { Shell, FirstOrg } from "./shell"
import { Overview } from "./pages/overview"
import { Members } from "./pages/members"
import { Roles } from "./pages/roles"
import { CeilingPage } from "./pages/ceiling"
import { AppsPage } from "./pages/apps"
import { AuditPage } from "./pages/audit"
import { DevLayout } from "./dev/dev-layout"
import { DevIndex } from "./dev"
import { DesignSystemApp } from "./dev/design-system/app"
import { ApiReferencePage } from "./dev/api-reference"
import { DocsPage } from "./dev/docs"

const root = createRootRoute({ component: Outlet })
const signIn = createRoute({ getParentRoute: () => root, path: "/sign-in", component: SignIn })
const setup = createRoute({ getParentRoute: () => root, path: "/setup", loader: ({ abortController }) => getSetup(abortController.signal, true),
  component: () => <Setup status={setup.useLoaderData()} /> })
const shell = createRoute({ getParentRoute: () => root, id: "shell", component: Shell })
const index = createRoute({ getParentRoute: () => shell, path: "/", component: FirstOrg })
const org = createRoute({ getParentRoute: () => shell, path: "/orgs/$orgId" })
const orgIndex = createRoute({ getParentRoute: () => org, path: "/", component: () => <Navigate from={org.fullPath} to="overview" /> })
const overview = createRoute({ getParentRoute: () => org, path: "/overview", component: () => <Overview orgId={org.useParams().orgId} /> })
const members = createRoute({ getParentRoute: () => org, path: "/members", component: () => <Members orgId={org.useParams().orgId} /> })
const roles = createRoute({ getParentRoute: () => org, path: "/roles", component: () => <Roles orgId={org.useParams().orgId} /> })
const ceiling = createRoute({ getParentRoute: () => org, path: "/ceiling", component: () => <CeilingPage orgId={org.useParams().orgId} /> })
const apps = createRoute({ getParentRoute: () => shell, path: "/registered-apps", component: AppsPage })
const audit = createRoute({ getParentRoute: () => shell, path: "/audit", component: AuditPage })
// Nexus-parity dev section: shown in all builds (owner-approved 2026-11-17 —
// design playground is static reference, no privileged surface).
const devLayout = createRoute({ getParentRoute: () => root, path: "/dev", component: DevLayout })
const devIndex = createRoute({ getParentRoute: () => devLayout, path: "/", component: DevIndex })
const devDesign = createRoute({ getParentRoute: () => devLayout, path: "/design-system", component: DesignSystemApp })
const devDocs = createRoute({ getParentRoute: () => devLayout, path: "/docs", component: DocsPage })
const devApi = createRoute({ getParentRoute: () => devLayout, path: "/api", component: () => <ApiReferencePage className="h-full" heading={false} /> })

export const router = createRouter({
  routeTree: root.addChildren([signIn, setup, devLayout.addChildren([devIndex, devDesign, devDocs, devApi]), shell.addChildren([index, org.addChildren([orgIndex, overview, members, roles, ceiling]), apps, audit])]),
  defaultPreload: "intent",
})

declare module "@tanstack/react-router" {
  interface Register { router: typeof router }
}
