# Console consolidation mockups (AUTH-46): notes

**Static design mockups for [contract/designs/console-consolidation.md](../../designs/console-consolidation.md) (Option A). Not approved, not built.** Implementation begins as tracer PRs only after owner sign-off.

- **Entry:** `index.html` (24 listed links across 4 consolidated screens, plus dark-theme switch). Every view is `<page>.html?state=<name>[&theme=dark]`.
- **Static self-check (zero dependencies):** `node check.cjs` — validates fixtures, renders all views against `console.js`, checks CSP rules (no inline `style=`, no external URLs, no hard-coded colours in JS), checks explicit percentage column widths (`col-*` summing to `100%` on every table), enforces the 8-item System sidebar, and verifies WCAG AA ≥ 4.5:1 contrast in both themes with exact `@noovoleum/ui` brand tokens (`#0a5914` light; `#5cc26a` on `#06240f` dark).
- **PNG rendering (MacBook lane only, uses `.browser` venv):** `node check.cjs --render` starts a local `127.0.0.1` server and invokes Playwright Chromium from the lane's existing `.browser/bin/python3` venv (no new npm dependency) to capture `png/*.png` at `1440×900` and `390×844` in light and dark, asserting zero `pageerror`, zero horizontal overflow (`scrollWidth <= innerWidth`), and touch targets `≥ 44 px` on every visible interactive control at `390 px`. Never run on the memory-constrained Linux host.

## Fixture voice

Orgs: **Noovoleum** (platform), **Nusantara Energi**, **Bangchak Partners**. People: **Raisal Wardana** (`platform_owner`, Nusantara `owner`), **Devi Anggraini** (`platform_security`, Nusantara `admin`), **Budi Santoso** (Nusantara `owner` / `dispatcher`), **Sari Wulandari** (Nusantara `member`, suspended). Station reference: `SW-JK-00412`. All emails use `.example`. All tokens, keys, and timestamps are synthetic.

## Screen map

| File | Option A destination | Organisms demonstrated | Rendered PNGs (`png/`) |
|---|---|---|---|
| `system-overview.html` | System → **Platform overview** (`/system/overview`) | `FactTile` (3-col grid with C15 provenance + meters), compact `AuditFeed` sidebar (`66% / 34%` split), `QueryState` (`data`, `partial`, `loading`, `empty`, `error`) | `system-overview-data-{1440,390}-{light,dark}.png`, `system-overview-partial-1440-{light,dark}.png`, `system-overview-{loading,empty,error}-1440-light.png` |
| `system-users.html` | System → **Users** (`/system/users`, `/system/users/$id`, merging CONSOLE §2 #4 + #5) | `ListDetail` (`34% / 66%` split on desktop; list-only or detail + ≥44 px sticky back bar on 390 px), `FactTile`, `DataTable`, `StatusBadge`, `QueryState` | `system-users-data-{1440,390}-{light,dark}.png`, `system-users-list-390-{light,dark}.png`, `system-users-{loading,empty,error}-1440-light.png` |
| `system-settings.html` | System → **Settings** (`/system/settings`, merging CONSOLE §2 #10 Security settings + #11 System keys & build) | `SettingsLayout` (`22% / 78%` section nav on desktop; horizontal rail on 390 px; sticky `SaveBar` when dirty), `DataTable`, `StatusBadge`, `QueryState` | `system-settings-security-{1440,390}-{light,dark}.png`, `system-settings-keys-{1440,390}-{light,dark}.png`, `system-settings-{dirty,loading,empty,error}-1440-light.png` |
| `org-members.html` | Org → **Nusantara Energi · Members** (`/orgs/$orgId/members`) | `FactTile` 3-col strip, `DataTable` (toolbar search + role/status selects + explicit `%` columns on desktop + stacked touch cards on 390 px), `StatusBadge`, `QueryState` | `org-members-data-{1440,390}-{light,dark}.png`, `org-members-{loading,empty,error}-1440-light.png`, `org-members-error-390-light.png` |

## Deviations from `web/src/console/dev/design-system/` specimens

Every deviation is deliberate, small, and documented here so production builds can adopt it directly:

1. **Shell content width widened to `1200 px` (specimen shell / current `shell.tsx:73` uses `max-w-[904px]`):** `ListDetail` (`34% / 66%`), `SettingsLayout` (`22% / 78%`), and the 3-column `FactTile` + compact `AuditFeed` split (`66% / 34%`) need ~1140–1200 px on 1440 px desktops to avoid cramped columns and excessive wrapping. Tracked as Owner Decision #4.
2. **Explicit percentage column widths in CSS (specimens use Tailwind `rem`/`fr` utility classes):** every multi-column split (`66% / 34%`, `34% / 66%`, `22% / 78%`) and every `DataTable` (`table-layout: fixed` with `.col-*` classes summing to `100%`) uses explicit percentages so column budgets stay predictable and cannot trigger horizontal scroll.
3. **C15 provenance footer added to `FactTile` (`organisms.tsx` / `molecules.tsx` stat cards omit provenance):** each tile carries `<source> - checked <HH:MM>` and switches border/fill to `--destructive` + `"Unknown"` when its source fails (`system-overview.html?state=partial`), matching [contract/CONSOLE.md:98-99](../../CONSOLE.md#L98-L99).
4. **WCAG AA badge and muted-text contrast floor tightened (specimen `shared.tsx` uses 10–11 px micro-labels and translucent tints):** minimum font size is floored at `12 px` across all labels, timestamps, and badges, and every status badge uses a dedicated high-contrast soft surface (`--tone-*-soft`) achieving ≥ 4.5:1 in both light and dark themes.
5. **Phone touch target floor enforced (`≥ 44 px`):** specimen buttons/tabs use desktop heights (`h-7`/`h-8`); the mockup enforces `min-height: 44px` at `≤ 767 px` on all visible buttons, inputs, selects, tabs, section nav items, and list rows (asserted automatically by `check.cjs --render`).
6. **Plain CSS approximations of `oklch` tokens:** `packages/ui/src/styles.css` defines zinc neutrals in `oklch(...)` and brand/status tones in hex (`#0a5914`, `#5cc26a`, `#06240f`, etc.). `console.css` keeps the exact hex brand/status tokens and maps the zinc neutrals to equivalent sRGB hex values so `check.cjs` can compute exact WCAG contrast without a browser or CSS parser. Production React components continue consuming `@noovoleum/ui` Tailwind tokens directly.
