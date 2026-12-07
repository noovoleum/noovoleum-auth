# AUTH-27 [X2]: Members role descriptions & 390px phone layout — before and after

Before: `cffea0abe22f49b336b4d3addbdc2b6a76907e12` (merge-base on `main`). After: `a9600de86cafa510892961f005e8426f9abd7aa6`. Every frame is the built SPA rendered with synthetic HTTP fixtures (50 Nusantara Energi members including long names, long unbroken emails, and 31–32 char custom role names; no live accounts or secrets). One script captured all 24 frames (12 before, 12 after) across 1440px and 390px in light and dark themes.

## What changed

1. **Members list (50-member realistic fixture).**
   - **Phone (390px):** Replaces the cramped 50/50 2-column table split (where long role triggers hard-clipped at 160px and measured 36px high) with a stacked single-column row inside `<TableRow>`: full-width wrapped name, wrapped email (`break-all sm:truncate`) with `title`, full-width 44px-tall (`min-h-11`) role `Select` showing the entire 32-char role name without clipping, and flush-left 44px-tall `Remove` button.
   - **Desktop (1440px) & breakpoint (768px):** Widens the Role column (`w-44 lg:w-52`), hides `Since` until `lg:` (`max-lg:hidden`) so `Since` dates never collide with `Remove` at 768px, adds proper ellipsis truncation (`block min-w-0 truncate`) to `SelectValue`, and adds `title` tooltips to truncated names, emails, and role triggers.
2. **Row role `Select` open.**
   - **Before:** Raw role strings only (`regional_station_operations_lead`, `owner`, `admin`, `member`, `dispatcher`, `station_observer_readonly_audit`).
   - **After:** Each built-in role shows its one-line description sourced from `contract/CONSOLE.md` §0 / `contract/CONTRACT.md` §3.6; each custom role shows its app permission count (`5 permissions`, `1 permission`, `0 permissions`) computed from the `rolesAtom` payload already loaded by the page. Option accessible names stay exact via `label={role}` and `aria-label={role}` with `aria-describedby` linked to the description.
3. **Add member dialog role `Select` open.**
   - Shows the same built-in descriptions (`member`, `admin`) and custom role permission counts (`dispatcher`, `regional_station_operations_lead`, `station_observer_readonly_audit`) in a popup matched to the trigger width (`w-(--anchor-width) max-w-[calc(100vw-2rem)]`).


## 1440px, light

| State | Before | After |
|---|---|---|
| Members list — 50-member realistic fixture with long names, emails, and custom roles | <img src="img/before-members-large-1440-light.png" width="400" alt="Before: members-large-1440-light"> | <img src="img/after-members-large-1440-light.png" width="400" alt="After: members-large-1440-light"> |
| Row role Select open — built-in role descriptions and custom role permission counts | <img src="img/before-members-large-select-1440-light.png" width="400" alt="Before: members-large-select-1440-light"> | <img src="img/after-members-large-select-1440-light.png" width="400" alt="After: members-large-select-1440-light"> |
| Add member dialog — role Select open with descriptions and permission counts | <img src="img/before-members-add-select-1440-light.png" width="400" alt="Before: members-add-select-1440-light"> | <img src="img/after-members-add-select-1440-light.png" width="400" alt="After: members-add-select-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Members list — 50-member realistic fixture with long names, emails, and custom roles | <img src="img/before-members-large-1440-dark.png" width="400" alt="Before: members-large-1440-dark"> | <img src="img/after-members-large-1440-dark.png" width="400" alt="After: members-large-1440-dark"> |
| Row role Select open — built-in role descriptions and custom role permission counts | <img src="img/before-members-large-select-1440-dark.png" width="400" alt="Before: members-large-select-1440-dark"> | <img src="img/after-members-large-select-1440-dark.png" width="400" alt="After: members-large-select-1440-dark"> |
| Add member dialog — role Select open with descriptions and permission counts | <img src="img/before-members-add-select-1440-dark.png" width="400" alt="Before: members-add-select-1440-dark"> | <img src="img/after-members-add-select-1440-dark.png" width="400" alt="After: members-add-select-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Members list — 50-member realistic fixture with long names, emails, and custom roles | <img src="img/before-members-large-390-light.png" width="400" alt="Before: members-large-390-light"> | <img src="img/after-members-large-390-light.png" width="400" alt="After: members-large-390-light"> |
| Row role Select open — built-in role descriptions and custom role permission counts | <img src="img/before-members-large-select-390-light.png" width="400" alt="Before: members-large-select-390-light"> | <img src="img/after-members-large-select-390-light.png" width="400" alt="After: members-large-select-390-light"> |
| Add member dialog — role Select open with descriptions and permission counts | <img src="img/before-members-add-select-390-light.png" width="400" alt="Before: members-add-select-390-light"> | <img src="img/after-members-add-select-390-light.png" width="400" alt="After: members-add-select-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Members list — 50-member realistic fixture with long names, emails, and custom roles | <img src="img/before-members-large-390-dark.png" width="400" alt="Before: members-large-390-dark"> | <img src="img/after-members-large-390-dark.png" width="400" alt="After: members-large-390-dark"> |
| Row role Select open — built-in role descriptions and custom role permission counts | <img src="img/before-members-large-select-390-dark.png" width="400" alt="Before: members-large-select-390-dark"> | <img src="img/after-members-large-select-390-dark.png" width="400" alt="After: members-large-select-390-dark"> |
| Add member dialog — role Select open with descriptions and permission counts | <img src="img/before-members-add-select-390-dark.png" width="400" alt="Before: members-add-select-390-dark"> | <img src="img/after-members-add-select-390-dark.png" width="400" alt="After: members-add-select-390-dark"> |

Exact copy, accessible names, touch target heights (>= 44px on 390px), and zero-overflow checks at 1440px, 768px, and 390px are asserted by `test/members.browser.py`.
