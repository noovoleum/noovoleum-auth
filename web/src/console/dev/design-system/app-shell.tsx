import { useState } from "react"
import { Activity, Boxes, ChartLine, Radio, Truck, UsersRound } from "lucide-react"
import { AppSwitcher, Logo, ThemeToggle, TopBar, TopBarBrand } from "@noovoleum/ui"
import type { SwitcherApp } from "@noovoleum/ui"
import { Button } from "@/components/ui/button"
import { Page, Panel, Spec } from "./shared"

// Living gallery for @noovoleum/ui — the shared shell every Noovoleum frontend imports.
// onSelect makes the specimen switch apps in place (no navigation), so the board stays on this page.
const APPS: SwitcherApp[] = [
  { id: "nexus", title: "Nexus", description: "Fleet telemetry", href: "#app-shell", icon: <Radio /> },
  { id: "warden", title: "Warden", description: "Pickup routing", href: "#app-shell", icon: <Truck /> },
  { id: "wellspring", title: "Wellspring", description: "Analytics", href: "#app-shell", icon: <ChartLine /> },
  { id: "ucoapp", title: "ucoapp admin", description: "Consumer ops", href: "#app-shell", icon: <UsersRound /> },
  { id: "auth", title: "noovoleum-auth", description: "Orgs, roles, apps", href: "#app-shell", icon: <Boxes /> },
]

export function AppShellPage() {
  const [current, setCurrent] = useState("nexus")
  const app = APPS.find((a) => a.id === current) ?? APPS[0]!
  return (
    <Page title="App shell (@noovoleum/ui)"
      description="The top bar and app switcher every Noovoleum frontend renders, published as @noovoleum/ui. noovoleum-auth owns these and the tokens; apps import them instead of re-styling. The app list comes from the auth registry — what the signed-in user may open."
      composes={["Logo", "TopBar", "TopBarBrand", "AppSwitcher", "ThemeToggle"]}>
      <Spec level="organism" title="Top bar — product app (pick another app to switch the specimen)">
        <Panel className="overflow-hidden p-0">
          <TopBar className="static">
            <TopBarBrand icon={<span className="grid size-9 place-items-center rounded-lg border bg-muted/50 [&_svg]:size-4">{app.icon}</span>}
              title={app.title} subtitle={`${app.description} · Nusantara`} />
            <span className="hidden text-sm text-muted-foreground md:inline">raisal@noovoleum.com</span>
            <AppSwitcher apps={APPS} current={current} onSelect={setCurrent} footer={<a className="hover:text-foreground" href="#app-shell">All apps</a>} />
            <ThemeToggle />
            <Button variant="outline" size="sm">Sign out</Button>
          </TopBar>
        </Panel>
      </Spec>
      <Spec level="organism" title="Top bar — platform (brand mark)">
        <Panel className="overflow-hidden p-0">
          <TopBar className="static">
            <TopBarBrand title="Noovoleum services" subtitle="Every app is an OIDC client of noovoleum-auth" />
            <AppSwitcher apps={APPS} />
            <ThemeToggle />
          </TopBar>
        </Panel>
      </Spec>
      <Spec level="atom" title="Brand mark sizes">
        <Panel className="flex items-end gap-4">
          <Logo className="size-5" /><Logo className="size-6" /><Logo className="size-8" /><Logo className="size-12" />
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground"><Activity className="size-3.5" /> Calm Green, follows theme</span>
        </Panel>
      </Spec>
      <Spec level="reference" title="Install in another frontend">
        <Panel>
          <pre className="overflow-x-auto font-mono text-xs leading-5 text-muted-foreground">{`npm i @noovoleum/ui

/* app.css */
@import "tailwindcss";
@import "tw-animate-css";
@import "@noovoleum/ui/styles.css";

import { AppSwitcher, ThemeToggle, TopBar, TopBarBrand } from "@noovoleum/ui"`}</pre>
        </Panel>
      </Spec>
    </Page>
  )
}
