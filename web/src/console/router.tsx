import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from "@tanstack/react-router"
import { SignIn } from "./sign-in"
import { Shell, FirstOrg } from "./shell"
import { Overview } from "./pages/overview"
import { Members } from "./pages/members"
import { Roles } from "./pages/roles"
import { CeilingPage } from "./pages/ceiling"
import { AppsPage } from "./pages/apps"
import { AuditPage } from "./pages/audit"

const root = createRootRoute({ component: Outlet })
const signIn = createRoute({ getParentRoute: () => root, path: "/sign-in", component: SignIn })
const shell = createRoute({ getParentRoute: () => root, id: "shell", component: Shell })
const index = createRoute({ getParentRoute: () => shell, path: "/", component: FirstOrg })
const org = createRoute({ getParentRoute: () => shell, path: "/orgs/$orgId" })
const orgIndex = createRoute({ getParentRoute: () => org, path: "/", component: () => <Navigate from={org.fullPath} to="overview" /> })
const overview = createRoute({ getParentRoute: () => org, path: "/overview", component: () => <Overview orgId={org.useParams().orgId} /> })
const members = createRoute({ getParentRoute: () => org, path: "/members", component: () => <Members orgId={org.useParams().orgId} /> })
const roles = createRoute({ getParentRoute: () => org, path: "/roles", component: () => <Roles orgId={org.useParams().orgId} /> })
const ceiling = createRoute({ getParentRoute: () => org, path: "/ceiling", component: () => <CeilingPage orgId={org.useParams().orgId} /> })
const apps = createRoute({ getParentRoute: () => shell, path: "/apps", component: AppsPage })
const audit = createRoute({ getParentRoute: () => shell, path: "/audit", component: AuditPage })

export const router = createRouter({
  routeTree: root.addChildren([signIn, shell.addChildren([index, org.addChildren([orgIndex, overview, members, roles, ceiling]), apps, audit])]),
  defaultPreload: "intent",
})

declare module "@tanstack/react-router" {
  interface Register { router: typeof router }
}
