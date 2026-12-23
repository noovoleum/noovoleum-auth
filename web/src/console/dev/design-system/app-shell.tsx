import { useState } from "react"
import { AppWindow, ChartLine, Gauge, LayoutGrid, Lock, MapPin, Settings, Users, Wifi, WifiOff } from "lucide-react"
import { AppShell, Logo, ScopeSelector } from "@noovoleum/ui"
import type { Crumb, ShellApp } from "@noovoleum/ui"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { toast } from "@/components/ui/toast"
import { PageHeader } from "../../shell"
import { MEMBERS, Meter, Page, Panel, Spec, STATIONS, StatusBadge } from "./shared"

// Living gallery for the shell in @noovoleum/ui. The specimen is the published component with four page templates in it;
// every control works, and its links stay on this board.
const APPS: ShellApp[] = [
  { id: "nexus", title: "Nexus", description: "Fleet telemetry", href: "#app-shell" },
  { id: "warden", title: "Warden", description: "Field operations", href: "#app-shell" },
  { id: "wellspring", title: "Wellspring", description: "Analytics", href: "#app-shell", icon: <ChartLine className="text-primary" /> },
  { id: "ucoapp", title: "ucollect AppAdmin", description: "Consumer operations", href: "#app-shell" },
  { id: "auth", title: "Auth", description: "Organizations and access", href: "#app-shell" },
]
const ORGS = [{ id: "Noovoleum", name: "Noovoleum", detail: "owner" }, { id: "Nusantara", name: "Nusantara", detail: "admin" }]
type View = { page: "overview" | "stations" | "members" | "settings"; station?: string }

const fillTone = (fill: number) => fill >= 90 ? "bg-destructive" : fill >= 75 ? "bg-warning" : "bg-positive"

export function AppShellPage() {
  const [appId, setAppId] = useState("nexus")
  const [orgId, setOrgId] = useState("Noovoleum")
  const [view, setView] = useState<View>({ page: "overview" })
  const app = APPS.find((a) => a.id === appId)!
  const org = ORGS.find((o) => o.id === orgId)!
  const stations = STATIONS.filter((s) => s.org === orgId)
  const members = MEMBERS.filter((m) => m.org === orgId)
  const station = stations.find((s) => s.id === view.station)
  const link = (to: View) => <a href="#app-shell" onClick={(e) => { e.preventDefault(); setView(to) }} />
  const item = (page: View["page"], title: string, icon: typeof Gauge, count?: number) => ({ title, icon, count, active: view.page === page, link: link({ page }) })
  const title = { overview: "Overview", stations: "Stations", members: "Members", settings: "Settings" }[view.page]
  const crumbs: Crumb[] = [{ label: org.name, link: link({ page: "overview" }) }, { label: title, link: link({ page: view.page }) }, ...(station ? [{ label: station.name }] : [])]
  const attention = stations.filter((s) => s.status !== "Running").length

  const table = (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader><TableRow><TableHead>Station</TableHead><TableHead>Status</TableHead><TableHead className="md:w-40">Fill</TableHead><TableHead className="text-right max-md:hidden">Last seen</TableHead></TableRow></TableHeader>
        <TableBody>
          {stations.map((s) => (
            <TableRow key={s.id}>
              <TableCell>
                <button type="button" onClick={() => setView({ page: "stations", station: s.id })} className="font-medium hover:underline">{s.name}</button>
                <div className="font-mono text-xs text-muted-foreground">{s.id}</div>
              </TableCell>
              <TableCell><StatusBadge status={s.status} /></TableCell>
              <TableCell><div className="flex items-center gap-2"><div className="flex-1 max-md:hidden"><Meter value={s.fill} className={fillTone(s.fill)} /></div><span className="w-9 shrink-0 text-right text-xs tabular-nums">{s.fill}%</span></div></TableCell>
              <TableCell className="text-right text-muted-foreground max-md:hidden">{s.lastSeen}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
  const facts = (list: [string, string][]) => (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {list.map(([label, value]) => (
        <Card key={label} className="gap-1 py-3">
          <CardHeader className="px-4"><CardDescription>{label}</CardDescription></CardHeader>
          <CardContent className="px-4 text-xl font-semibold tabular-nums">{value}</CardContent>
        </Card>
      ))}
    </div>
  )

  return (
    <Page title="App shell (@noovoleum/ui)"
      description="The frame every Noovoleum frontend renders: one app bar over one sidebar. The Auth console and these Developer pages run on the same component. Below it holds the page templates: overview, list, detail and settings."
      composes={["AppShell", "ScopeSelector", "AppIcon", "PageHeader", "Table", "Card", "Field"]}>
      <Spec level="organism" title="Live shell: switch app, organization and page, or collapse the sidebar">
        <div className="overflow-hidden rounded-lg border">
          <AppShell height="42rem" app={app} apps={APPS} onSelectApp={(id) => { setAppId(id); setView({ page: "overview" }) }} appsFooter={<a href="#app-shell">All my apps</a>}
            crumbs={crumbs} onSearch={() => toast.info("The app opens its command palette here")}
            account={{ name: "Ari Pratama", email: "ari@staff.example", badge: "Platform owner", items: [{ title: "Account security", icon: Lock, link: <a href="#app-shell" /> }], onSignOut: () => toast.info("The app signs out here") }}
            scope={<ScopeSelector label="organization" items={ORGS} current={org} onSelect={(id) => { setOrgId(id); setView((v) => ({ page: v.page })) }} />}
            nav={[
              { name: "Operations", label: "Operations", items: [item("overview", "Overview", Gauge), item("stations", "Stations", MapPin, attention)] },
              { name: "Administration", label: "Administration", items: [item("members", "Members", Users), item("settings", "Settings", Settings)] },
              { name: "More", bottom: true, items: [{ title: "My apps", icon: LayoutGrid, link: <a href="#app-shell" onClick={(e) => { e.preventDefault(); toast.info("My apps opens here") }} /> }] },
            ]}>
            {view.page === "overview" && <>
              <PageHeader title="Overview" description={`${app.title} for ${org.name}`} actions={<Button size="sm" onClick={() => toast.info("The add station form opens here")}>Add station</Button>} />
              {facts([["Stations", String(stations.length)], ["Attention", String(attention)], ["Stored", `${stations.reduce((n, s) => n + s.litres, 0).toLocaleString("en-US")} L`], ["Members", String(members.length)]])}
              {table}
            </>}
            {view.page === "stations" && !station && <>
              <PageHeader title="Stations" description={`${stations.length} in ${org.name}`} actions={<Button size="sm" onClick={() => toast.info("The add station form opens here")}>Add station</Button>} />
              {table}
            </>}
            {station && <>
              <PageHeader title={station.name} description={<span className="inline-flex items-center gap-1.5">{station.status === "Offline" ? <WifiOff className="size-3.5 text-destructive" /> : <Wifi className="size-3.5 text-positive" />}{station.id} · last seen {station.lastSeen}</span>} actions={<Button size="sm" variant="outline" onClick={() => toast.info("The pickup form opens here")}>Schedule pickup</Button>} />
              {facts([["Status", station.status], ["Fill", `${station.fill}%`], ["Stored", `${station.litres.toLocaleString("en-US")} L`], ["City", station.city]])}
            </>}
            {view.page === "members" && <>
              <PageHeader title="Members" description={`${members.length} in ${org.name}`} actions={<Button size="sm" onClick={() => toast.info("The add member form opens here")}>Add member</Button>} />
              <ul className="divide-y rounded-lg border">
                {members.map((m) => <li key={m.id} className="flex items-center gap-3 px-4 py-3 text-sm"><span className="min-w-0 flex-1"><span className="block font-medium">{m.name}</span><span className="block truncate text-xs text-muted-foreground">{m.email}</span></span><Badge variant="outline">{m.role}</Badge></li>)}
              </ul>
            </>}
            {view.page === "settings" && <>
              <PageHeader title="Settings" description={`How ${org.name} appears in ${app.title}`} />
              <form key={org.id} className="grid max-w-xl gap-4 rounded-lg border p-4" onSubmit={(e) => { e.preventDefault(); toast.success("Settings saved") }}>
                <Field><FieldLabel htmlFor="shell-name">Display name</FieldLabel><Input id="shell-name" defaultValue={org.name} /></Field>
                <Field><FieldLabel htmlFor="shell-mail">Alerts go to</FieldLabel><Input id="shell-mail" type="email" defaultValue="ops@staff.example" /><FieldDescription>Station offline and tank full.</FieldDescription></Field>
                <div><Button type="submit" size="sm">Save changes</Button></div>
              </form>
            </>}
          </AppShell>
        </div>
      </Spec>
      <Spec level="reference" title="Where things go">
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead className="w-44">Slot</TableHead><TableHead>Holds</TableHead><TableHead>Keep out</TableHead></TableRow></TableHeader>
            <TableBody>
              {[
                ["App bar, left", "App selector, then the breadcrumb", "Organization switcher, page actions"],
                ["App bar, right", "Search, theme, account", "Navigation, counts, approvals"],
                ["Sidebar, top", "Scope selector: the organization the pages below it are about", "App name or logo"],
                ["Sidebar", "This app's pages. Labelled groups fold; only the one you are in is open. A count when something waits", "Links to other apps, everything at once"],
                ["Sidebar of a separate area", "\"Back to app\" first, then only that area's pages, as in Developer", "The main sidebar's pages"],
                ["Page header", "Title, one line of context, the page's actions", "A second breadcrumb"],
              ].map(([slot, holds, out]) => <TableRow key={slot}><TableCell className="font-medium">{slot}</TableCell><TableCell className="whitespace-normal">{holds}</TableCell><TableCell className="whitespace-normal text-muted-foreground">{out}</TableCell></TableRow>)}
            </TableBody>
          </Table>
        </div>
      </Spec>
      <Spec level="atom" title="Brand mark sizes">
        <Panel className="flex items-end gap-4">
          <Logo className="size-5" /><Logo className="size-6" /><Logo className="size-8" /><Logo className="size-12" />
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground"><AppWindow className="size-3.5" /> Calm Green, follows theme</span>
        </Panel>
      </Spec>
      <Spec level="reference" title="Use it in another frontend">
        <Panel>
          <pre className="overflow-x-auto font-mono text-xs leading-5 text-muted-foreground">{`npm i @noovoleum/ui

<AppShell
  app={{ id: "nexus", title: "Nexus" }}
  apps={apps}
  crumbs={[{ label: org.name, link: <Link to="/" /> }, { label: "Stations" }]}
  onSearch={openPalette}
  account={{ name, email, onSignOut }}
  scope={<ScopeSelector label="organization" items={orgs} current={org} onSelect={setOrgId} />}
  nav={[{ name: "Organization", items: [
    { title: "Stations", icon: MapPin, link: <Link to="/stations" />, active: true, count: 3 },
  ] }]}>
  <Outlet />
</AppShell>`}</pre>
        </Panel>
      </Spec>
    </Page>
  )
}
