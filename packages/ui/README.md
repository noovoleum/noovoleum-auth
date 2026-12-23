# @noovoleum/ui

The Noovoleum design standard, owned by **noovoleum-auth**. Every Noovoleum frontend imports it so the brand, theme and the
app shell (app bar and sidebar) look and behave the same everywhere.

Living gallery: `https://auth.noovoleum.dev/dev/design-system#app-shell`.

## Install

```sh
npm i @noovoleum/ui @fontsource-variable/inter
```

Peer deps: `react`/`react-dom` 19, `tailwindcss` 4, `tw-animate-css`. Popups use `@ui-sdk/react` (headless, browser top layer).

## Setup

```css
/* app.css */
@import "tailwindcss";
@import "tw-animate-css";
@import "@fontsource-variable/inter"; /* the standard typeface; without it the stack falls back to the system UI font */
@import "@noovoleum/ui/styles.css"; /* tokens + dark variant + base layer; also @source-s the package */
```

```html
<!-- <head>, before paint: applies the saved/OS theme without a flash -->
<script>/* paste THEME_BOOT_SCRIPT from @noovoleum/ui */</script>
```

## Use

`AppShell` is the whole frame: one app bar over one sidebar. An app passes data and its router's link elements, and never
styles the frame itself.

```tsx
import { useState } from "react"
import { Link, Outlet } from "@tanstack/react-router"
import { MapPin } from "lucide-react"
import { AppShell, ScopeSelector } from "@noovoleum/ui"
import type { ScopeItem, ShellApp } from "@noovoleum/ui"

// From your API: the other apps this person can open, and their organizations.
const apps: ShellApp[] = [{ id: "warden", title: "Warden", description: "Field operations", href: "https://warden.example" }]
const orgs: ScopeItem[] = [{ id: "org_1", name: "Nusantara Energi", detail: "owner", keywords: ["nusantara"] }]

export function Layout() {
  const [orgId, setOrgId] = useState("org_1")
  const org = orgs.find((o) => o.id === orgId)!
  return (
    <AppShell
      app={{ id: "nexus", title: "Nexus" }}
      apps={apps}
      crumbs={[{ label: org.name, link: <Link to="/" /> }, { label: "Stations" }]}
      onSearch={openPalette /* yours; runs from the search button and Ctrl/Cmd+K */}
      account={{ name: "Ari Pratama", email: "ari@staff.example", onSignOut: signOut }}
      scope={<ScopeSelector label="organization" items={orgs} current={org} onSelect={setOrgId} />}
      nav={[{ name: "Organization", items: [{ title: "Stations", icon: MapPin, link: <Link to="/stations" />, active: true, count: 3 }] }]}
    >
      <Outlet />
    </AppShell>
  )
}
```

| Slot | Holds | Keep out |
|---|---|---|
| App bar, left | App selector, then the breadcrumb | Organization switcher, page actions |
| App bar, right | Search, theme, account | Navigation, counts |
| Sidebar, top | `ScopeSelector`: what the pages below it are about | App name or logo |
| Sidebar | This app's pages in groups; `count` when something waits | Links to other apps, everything at once |

- `link` is a link element without children (`<Link to="…" />` or `<a href="…" />`); the shell fills it in. If your router marks
  parent links as current, turn that off (TanStack Router: `activeOptions={{ exact: true }}`), because the shell sets
  `aria-current` from `active`.
- The app selector always lists the current app first, so it shows even when `apps` is empty. Other apps are plain links; pass
  `onSelectApp(id)` to switch in place.
- Give a nav group a `label` to make it fold. Only the group holding the current page starts open (the first one when none
  does), and a folded group shows the sum of its counts. Groups without a label always show.
- An area with its own pages, such as Developer, gets its own `nav`: a "Back to app" link in the first group, then only that
  area's pages. Link to it from the main sidebar with one entry.
- The sidebar collapses to icons (Ctrl/Cmd+B, remembered per browser) and becomes a drawer below 768 px.
- `fullBleed` gives the page the whole area below the bar, for a map or an embedded reference. `height` renders a preview.

`AppIcon` renders the shared marks by app ID: `auth`, `ucoapp`, `warden`, and `nexus` (also used for `nexus-link`).
Other IDs use a generic grid; an app's `icon` overrides its mark.

Exports: `AppShell`, `ScopeSelector` and their types, `AppIcon`, `Logo`, `ThemeToggle`, `useHtmlDark`, `setTheme`,
`THEME_BOOT_SCRIPT`, `cn`.

0.4.0 removes `TopBar`, `TopBarBrand` and `AppSwitcher`; `AppShell` replaces all three.
The `SwitcherApp` type is now `ShellApp`.

Theme contract: the `dark` class on `<html>`; `localStorage.theme` (`"dark" | "light"`) overrides the OS preference
(blocked storage falls back to the OS preference).

## Release

Source lives in `packages/ui/` of noovoleum-auth; the console and mock apps consume it from source. Bump `version`, then
push tag `ui/vX.Y.Z` — `publish-ui.yml` reruns the contract suite and publishes to npmjs from the `npm-publish` environment.

Who can release: `ui/v*` tags are restricted to repo admins (tag ruleset `ui-release-tags`), and the `npm-publish`
environment only accepts `ui/v*` tag refs.

Auth is **npm trusted publishing** (OIDC from GitHub Actions — no stored token, no 2FA bypass). npm only lets you configure
a trusted publisher on a package that already exists, so the name is claimed once by hand with a placeholder:

1. On npmjs.com, create the `noovoleum` organization (claims the `@noovoleum` scope).
2. From your own machine (interactive login + 2FA, nothing stored in CI), publish an empty placeholder:
   ```sh
   mkdir -p ~/ui-placeholder && cd ~/ui-placeholder
   printf '{"name":"@noovoleum/ui","version":"0.0.0","description":"placeholder - see 0.1.0+","license":"MIT"}\n' > package.json
   npm login && npm publish --access public
   ```
3. On npmjs.com → `@noovoleum/ui` → Settings → Trusted Publisher → GitHub Actions: organization `noovoleum`, repository
   `noovoleum-auth`, workflow `publish-ui.yml`, environment `npm-publish`, allow `npm publish`.
4. Within 2 days (npm expires an unused trusted-publisher config), push `ui/v0.1.0`. CI publishes it via OIDC.
5. Lock it down: package Settings → Publishing access → **Require two-factor authentication and disallow tokens**, and
   `npm deprecate @noovoleum/ui@0.0.0 "placeholder"`.

No `NPM_TOKEN` secret is needed at any point (the workflow only uses one if present).
