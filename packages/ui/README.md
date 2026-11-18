# @noovoleum/ui

The Noovoleum design standard, owned by **noovoleum-auth**. Every Noovoleum frontend imports it so the brand, theme and the
cross-app shell (top bar + app switcher) look and behave the same everywhere.

Living gallery: `https://auth.noovoleum.dev/dev/design-system#app-shell`.

## Install

```sh
npm i @noovoleum/ui
```

Peer deps: `react`/`react-dom` 19, `tailwindcss` 4, `tw-animate-css`.

## Setup

```css
/* app.css */
@import "tailwindcss";
@import "tw-animate-css";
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
  <TopBarBrand title="Nexus" subtitle="Fleet telemetry" />
  <AppSwitcher current="nexus" apps={apps /* from noovoleum-auth's registry */} />
  <ThemeToggle />
</TopBar>
```

Exports: `Logo`, `TopBar`, `TopBarBrand`, `AppSwitcher` (+ `SwitcherApp`), `ThemeToggle`, `useHtmlDark`, `setTheme`,
`THEME_BOOT_SCRIPT`, `cn`.

Theme contract: the `dark` class on `<html>`; `localStorage.theme` (`"dark" | "light"`) overrides the OS preference.

## Release

Source lives in `packages/ui/` of noovoleum-auth; the console and mock apps consume it from source. Bump `version`,
then push tag `ui/vX.Y.Z` — CI reruns the contract suite and publishes to npmjs (requires the `NPM_TOKEN` repo secret).
