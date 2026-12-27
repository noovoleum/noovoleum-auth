# @noovoleum/ui

The Noovoleum design standard, owned by **noovoleum-auth**. Every Noovoleum frontend imports it so the brand, theme and the
app shell (app bar and sidebar) look and behave the same everywhere.

Living gallery: `https://auth.noovoleum.dev/dev/design-system#app-shell`.

## Install

```sh
npm i @noovoleum/ui @fontsource-variable/inter
```

Peer deps: `react`/`react-dom` 19, `tailwindcss` 4, `tw-animate-css`. Popups use `@ui-sdk/react` (headless, browser top layer). `@noovoleum/ui/table` also needs `@tanstack/react-table` 9; the rest of the package does not.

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
      crumbs={[{ label: "Stations" }]}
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
| App bar, left | App selector, `ScopeSelector` (organization; an array for more levels, such as a region of it), then the breadcrumb | Page actions |
| App bar, right | Search, theme, account | Navigation, counts |
| Sidebar | The pages of the area you are in; `count` when something waits | Links to other apps, related pages that could be tabs |
| Sidebar, foot | A `bottom` group: the way into a separate area. Below it, the collapse button and `footer`, one short line such as the version | Account pages |

- `link` is a link element without children (`<Link to="…" />` or `<a href="…" />`); the shell fills it in. If your router marks
  parent links as current, turn that off (TanStack Router: `activeOptions={{ exact: true }}`), because the shell sets
  `aria-current` from `active`.
- The app selector always lists the current app first, so it shows even when `apps` is empty. Other apps are plain links; pass
  `onSelectApp(id)` to switch in place.
- The sidebar never folds or reorders: pass the same `nav` on every page of an area. A group's `label` is only a heading.
- What is not about one organization, such as platform settings, is an area of its own: one link to it in a `bottom` group, and
  there a `nav` that starts with "Back to app" and no `scope`.
- On a phone the breadcrumb moves to the top of the page when the bar holds a `scope`, and shows only with two steps or more.
- The sidebar collapses to icons (Ctrl/Cmd+B, remembered per browser) and becomes a drawer below 768 px. The drawer starts with
  the app and scope selectors at full width, because a phone's bar shows them small and without arrows.
- `fullBleed` gives the page the whole area below the bar, for a map or an embedded reference. `height` renders a preview.

`AppIcon` renders the shared marks by app ID: `auth`, `ucoapp`, `warden`, and `nexus` (also used for `nexus-link`).
Other IDs use a generic grid; an app's `icon` overrides its mark.

## Using the controls

1. Import controls and `cn` from `@noovoleum/ui`, not the underlying SDK or a private copy.
2. Use `DataTable` from `@noovoleum/ui/table` for records and pickers for choices. Reserve side-by-side details for audit and approvals.
3. Reuse `ListToolbar`, `RowMenu`, `Badge`, `QueryState` and `toast` rather than rebuilding them on a page.
4. Mark selection with `bg-accent` and `aria-current` or `aria-selected`. Never add a left stripe, even with a shadow.
5. Name each status in words. Never show Full access or Instance owner in green.
6. Use at most one solid action. Before a destructive action, confirm the target and effect.
7. Show counts once, distinguish loaded from total, and format dates like 2 Dec 2026.
8. Keep desktop tools on one line. Keep every action available on phones and aim for 40px or larger targets.
9. Use theme tokens, show keyboard focus and avoid nested frames around lists.
10. Check loading, empty, failed, filtered and expanded states in both themes at 390px and 1440px.

## Lists: the table's rules

`@noovoleum/ui/table` holds `DataTable`, the one way to show records. The page owns its query, sorting, search, filters and
permissions; the package owns the look of every list and never asks the server.

1. Pass the table built with `useTable` and a `label` that names it. Rows need stable ids (`getRowId`) to open. Give the columns
   their share of the width (`w-[16%]`) with `tableClassName="table-fixed"`: the free width spreads over the columns and a long
   name is cut at its column instead of pushing the others together.
2. A column's `meta.className` goes to its heading and its cells, and a heading starts where its column's text starts.
   `meta.phone` is where a cell sits on a phone: `primary` and `time` on the first line, `secondary` and `status` on the second,
   under the name, `menu` at the end. A column without `phone` is not drawn there, so the opened row repeats what it says.
3. `detail` opens one row in place, under itself and under the name; the primary column's text is the button that opens it, so
   that cell holds plain text. Escape on the name or inside the open row closes it and returns the focus to its name. The disclosure never
   wraps the row menu or a copy button.
4. `limit` draws the first rows. `footer={{ shown, total, onLoadMore }}` says what is shown and offers the rest: an exact
   total only when the whole list is known, otherwise "50 loaded, more exist".
5. Column titles sort when the column has an accessor; `aria-sort` names the order and it never goes away, it only turns.
6. Views are a `ToggleGroup` in a `ListToolbar`: words with a line under the one in use, in the primary colour, each as wide
   as its words. The toolbar stays as long as the list has records, so a search or a view with nothing to show can be left;
   only the table gives way to "no results". The search covers what is loaded, and closing it on a phone clears it.
7. `QueryState` draws loading, a failure with Retry, nothing yet and a list this person may only see. The page hides its write
   actions in the last one.
8. Status is a `Badge tone`: `neutral` for see-only, `info` when exporting is the strongest thing it can do, `warning` for
   the rest. Each tone reads at least 4.5:1 in both themes, also on an open row. One destructive `Button` serves both themes.

## Version notes

0.5.0 moves `scope` from the sidebar to the app bar and the collapse button to the foot of the sidebar. Labelled groups no longer fold. `footer` is new.
`scope` takes an array, and the phone's drawer holds the selectors.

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
