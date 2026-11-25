# @noovoleum/ui

The Noovoleum design standard, owned by **noovoleum-auth**. Every Noovoleum frontend imports it so the brand, theme and the
cross-app shell (top bar + app switcher) look and behave the same everywhere.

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

```tsx
import { AppSwitcher, ThemeToggle, TopBar, TopBarBrand } from "@noovoleum/ui"

<TopBar>
  <TopBarBrand appId="nexus" title="Nexus" subtitle="Fleet telemetry" />
  <AppSwitcher current="nexus" apps={apps /* supplied by the host app */} />
  <ThemeToggle />
</TopBar>
```

`TopBar` centres its row at `max-w-7xl` for full-width shells; apps with a side nav pass `contentClassName` (e.g.
`"max-w-none h-14 justify-between px-4 py-0"`) to align it with their content.

`AppSwitcher`: other apps are plain links by default; pass `onSelect(id)` for client-side routing. The current app never
navigates — choosing it just closes the menu, so the host keeps its in-page state.

`AppIcon` renders the shared marks by app ID: `auth`, `ucoapp`, `warden`, and `nexus` (also used for `nexus-link`).
Other IDs use a generic grid. `TopBarBrand` opts in via `appId`; `AppSwitcher` uses each entry’s `id` by default.
Existing explicit `icon` props still override these defaults.

Exports: `Logo`, `AppIcon`, `TopBar`, `TopBarBrand`, `AppSwitcher` (+ `SwitcherApp`), `ThemeToggle`, `useHtmlDark`, `setTheme`,
`THEME_BOOT_SCRIPT`, `cn`.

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
