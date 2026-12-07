# PR #96 ([X1] AUTH-26): console empty states — before and after

Before: `cffea0abe22f49b336b4d3addbdc2b6a76907e12` (the merge-base with `origin/main`). After: `ea776070bcd7928532d5dd8c378ce9537eb26949`. Every frame is the built SPA answering with synthetic fixture data (org Nusantara Energi, user Raisal Wardana; no live accounts or secrets). One script captured all 96 frames (12 states × 4 viewports/themes) on both trees.

## What changed

1. **Shared primitive (`web/src/components/ui/empty-state.tsx`).** Extracted the design-board empty-state molecule (`EmptyState`, supporting `tone="empty"` first-run dashed card and `tone="no-results"` solid card) and reused it on the design board (`molecules.tsx`).
2. **Org pages (`members.tsx`, `roles.tsx`, `ceiling.tsx`).** Replaced blank table / bare text / empty border with `EmptyState`, one explanatory sentence, and one next action (`Add member`, `New role`, `Register application` / `View applications` / `View roles`), omitting duplicate header CTAs when empty.
3. **Applications (`applications.tsx`).** Distinguished truly empty (`No applications registered yet` + `Register application` / `Refresh`) from no search match (`No matching applications` + `Clear search`).
4. **System pages (`system.tsx`, `sessions.tsx`, `staff.tsx`, `audit.tsx`, `access.tsx`).** Replaced bare text / hand-rolled empty boxes with `EmptyState` and one existing action (`Refresh`, `First page`, `Find a user`, `Clear filters`, `Clear search`, `Add user`, `Create organization`, `View organization`). `system-overview.tsx` renders five fixed fact tiles with C15 `Unknown` handling and cannot realistically be empty.


## 1440px, light

| State | Before | After |
|---|---|---|
| Org → Members (no members) | <img src="img/before-members-empty-1440-light.png" width="400" alt="Before: members-empty-1440-light"> | <img src="img/after-members-empty-1440-light.png" width="400" alt="After: members-empty-1440-light"> |
| Org → Roles (no custom roles) | <img src="img/before-roles-empty-1440-light.png" width="400" alt="Before: roles-empty-1440-light"> | <img src="img/after-roles-empty-1440-light.png" width="400" alt="After: roles-empty-1440-light"> |
| Org → Allowed permissions / Ceiling (no registered app permissions) | <img src="img/before-ceiling-empty-1440-light.png" width="400" alt="Before: ceiling-empty-1440-light"> | <img src="img/after-ceiling-empty-1440-light.png" width="400" alt="After: ceiling-empty-1440-light"> |
| System → Applications (no registered apps) | <img src="img/before-applications-empty-1440-light.png" width="400" alt="Before: applications-empty-1440-light"> | <img src="img/after-applications-empty-1440-light.png" width="400" alt="After: applications-empty-1440-light"> |
| System → Applications (search filter matches nothing) | <img src="img/before-applications-no-match-1440-light.png" width="400" alt="Before: applications-no-match-1440-light"> | <img src="img/after-applications-no-match-1440-light.png" width="400" alt="After: applications-no-match-1440-light"> |
| System → System (no signing keys stored) | <img src="img/before-system-keys-empty-1440-light.png" width="400" alt="Before: system-keys-empty-1440-light"> | <img src="img/after-system-keys-empty-1440-light.png" width="400" alt="After: system-keys-empty-1440-light"> |
| System → Sessions (no live sessions) | <img src="img/before-sessions-empty-1440-light.png" width="400" alt="Before: sessions-empty-1440-light"> | <img src="img/after-sessions-empty-1440-light.png" width="400" alt="After: sessions-empty-1440-light"> |
| System → Platform staff (no platform staff) | <img src="img/before-staff-empty-1440-light.png" width="400" alt="Before: staff-empty-1440-light"> | <img src="img/after-staff-empty-1440-light.png" width="400" alt="After: staff-empty-1440-light"> |
| System → Audit log (no audit events) | <img src="img/before-audit-empty-1440-light.png" width="400" alt="Before: audit-empty-1440-light"> | <img src="img/after-audit-empty-1440-light.png" width="400" alt="After: audit-empty-1440-light"> |
| System → Audit log (active filter matches nothing) | <img src="img/before-audit-no-match-1440-light.png" width="400" alt="Before: audit-no-match-1440-light"> | <img src="img/after-audit-no-match-1440-light.png" width="400" alt="After: audit-no-match-1440-light"> |
| System → Users (no users) | <img src="img/before-users-empty-1440-light.png" width="400" alt="Before: users-empty-1440-light"> | <img src="img/after-users-empty-1440-light.png" width="400" alt="After: users-empty-1440-light"> |
| Personal → My apps (no accessible apps) | <img src="img/before-my-apps-empty-1440-light.png" width="400" alt="Before: my-apps-empty-1440-light"> | <img src="img/after-my-apps-empty-1440-light.png" width="400" alt="After: my-apps-empty-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Org → Members (no members) | <img src="img/before-members-empty-1440-dark.png" width="400" alt="Before: members-empty-1440-dark"> | <img src="img/after-members-empty-1440-dark.png" width="400" alt="After: members-empty-1440-dark"> |
| Org → Roles (no custom roles) | <img src="img/before-roles-empty-1440-dark.png" width="400" alt="Before: roles-empty-1440-dark"> | <img src="img/after-roles-empty-1440-dark.png" width="400" alt="After: roles-empty-1440-dark"> |
| Org → Allowed permissions / Ceiling (no registered app permissions) | <img src="img/before-ceiling-empty-1440-dark.png" width="400" alt="Before: ceiling-empty-1440-dark"> | <img src="img/after-ceiling-empty-1440-dark.png" width="400" alt="After: ceiling-empty-1440-dark"> |
| System → Applications (no registered apps) | <img src="img/before-applications-empty-1440-dark.png" width="400" alt="Before: applications-empty-1440-dark"> | <img src="img/after-applications-empty-1440-dark.png" width="400" alt="After: applications-empty-1440-dark"> |
| System → Applications (search filter matches nothing) | <img src="img/before-applications-no-match-1440-dark.png" width="400" alt="Before: applications-no-match-1440-dark"> | <img src="img/after-applications-no-match-1440-dark.png" width="400" alt="After: applications-no-match-1440-dark"> |
| System → System (no signing keys stored) | <img src="img/before-system-keys-empty-1440-dark.png" width="400" alt="Before: system-keys-empty-1440-dark"> | <img src="img/after-system-keys-empty-1440-dark.png" width="400" alt="After: system-keys-empty-1440-dark"> |
| System → Sessions (no live sessions) | <img src="img/before-sessions-empty-1440-dark.png" width="400" alt="Before: sessions-empty-1440-dark"> | <img src="img/after-sessions-empty-1440-dark.png" width="400" alt="After: sessions-empty-1440-dark"> |
| System → Platform staff (no platform staff) | <img src="img/before-staff-empty-1440-dark.png" width="400" alt="Before: staff-empty-1440-dark"> | <img src="img/after-staff-empty-1440-dark.png" width="400" alt="After: staff-empty-1440-dark"> |
| System → Audit log (no audit events) | <img src="img/before-audit-empty-1440-dark.png" width="400" alt="Before: audit-empty-1440-dark"> | <img src="img/after-audit-empty-1440-dark.png" width="400" alt="After: audit-empty-1440-dark"> |
| System → Audit log (active filter matches nothing) | <img src="img/before-audit-no-match-1440-dark.png" width="400" alt="Before: audit-no-match-1440-dark"> | <img src="img/after-audit-no-match-1440-dark.png" width="400" alt="After: audit-no-match-1440-dark"> |
| System → Users (no users) | <img src="img/before-users-empty-1440-dark.png" width="400" alt="Before: users-empty-1440-dark"> | <img src="img/after-users-empty-1440-dark.png" width="400" alt="After: users-empty-1440-dark"> |
| Personal → My apps (no accessible apps) | <img src="img/before-my-apps-empty-1440-dark.png" width="400" alt="Before: my-apps-empty-1440-dark"> | <img src="img/after-my-apps-empty-1440-dark.png" width="400" alt="After: my-apps-empty-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Org → Members (no members) | <img src="img/before-members-empty-390-light.png" width="400" alt="Before: members-empty-390-light"> | <img src="img/after-members-empty-390-light.png" width="400" alt="After: members-empty-390-light"> |
| Org → Roles (no custom roles) | <img src="img/before-roles-empty-390-light.png" width="400" alt="Before: roles-empty-390-light"> | <img src="img/after-roles-empty-390-light.png" width="400" alt="After: roles-empty-390-light"> |
| Org → Allowed permissions / Ceiling (no registered app permissions) | <img src="img/before-ceiling-empty-390-light.png" width="400" alt="Before: ceiling-empty-390-light"> | <img src="img/after-ceiling-empty-390-light.png" width="400" alt="After: ceiling-empty-390-light"> |
| System → Applications (no registered apps) | <img src="img/before-applications-empty-390-light.png" width="400" alt="Before: applications-empty-390-light"> | <img src="img/after-applications-empty-390-light.png" width="400" alt="After: applications-empty-390-light"> |
| System → Applications (search filter matches nothing) | <img src="img/before-applications-no-match-390-light.png" width="400" alt="Before: applications-no-match-390-light"> | <img src="img/after-applications-no-match-390-light.png" width="400" alt="After: applications-no-match-390-light"> |
| System → System (no signing keys stored) | <img src="img/before-system-keys-empty-390-light.png" width="400" alt="Before: system-keys-empty-390-light"> | <img src="img/after-system-keys-empty-390-light.png" width="400" alt="After: system-keys-empty-390-light"> |
| System → Sessions (no live sessions) | <img src="img/before-sessions-empty-390-light.png" width="400" alt="Before: sessions-empty-390-light"> | <img src="img/after-sessions-empty-390-light.png" width="400" alt="After: sessions-empty-390-light"> |
| System → Platform staff (no platform staff) | <img src="img/before-staff-empty-390-light.png" width="400" alt="Before: staff-empty-390-light"> | <img src="img/after-staff-empty-390-light.png" width="400" alt="After: staff-empty-390-light"> |
| System → Audit log (no audit events) | <img src="img/before-audit-empty-390-light.png" width="400" alt="Before: audit-empty-390-light"> | <img src="img/after-audit-empty-390-light.png" width="400" alt="After: audit-empty-390-light"> |
| System → Audit log (active filter matches nothing) | <img src="img/before-audit-no-match-390-light.png" width="400" alt="Before: audit-no-match-390-light"> | <img src="img/after-audit-no-match-390-light.png" width="400" alt="After: audit-no-match-390-light"> |
| System → Users (no users) | <img src="img/before-users-empty-390-light.png" width="400" alt="Before: users-empty-390-light"> | <img src="img/after-users-empty-390-light.png" width="400" alt="After: users-empty-390-light"> |
| Personal → My apps (no accessible apps) | <img src="img/before-my-apps-empty-390-light.png" width="400" alt="Before: my-apps-empty-390-light"> | <img src="img/after-my-apps-empty-390-light.png" width="400" alt="After: my-apps-empty-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Org → Members (no members) | <img src="img/before-members-empty-390-dark.png" width="400" alt="Before: members-empty-390-dark"> | <img src="img/after-members-empty-390-dark.png" width="400" alt="After: members-empty-390-dark"> |
| Org → Roles (no custom roles) | <img src="img/before-roles-empty-390-dark.png" width="400" alt="Before: roles-empty-390-dark"> | <img src="img/after-roles-empty-390-dark.png" width="400" alt="After: roles-empty-390-dark"> |
| Org → Allowed permissions / Ceiling (no registered app permissions) | <img src="img/before-ceiling-empty-390-dark.png" width="400" alt="Before: ceiling-empty-390-dark"> | <img src="img/after-ceiling-empty-390-dark.png" width="400" alt="After: ceiling-empty-390-dark"> |
| System → Applications (no registered apps) | <img src="img/before-applications-empty-390-dark.png" width="400" alt="Before: applications-empty-390-dark"> | <img src="img/after-applications-empty-390-dark.png" width="400" alt="After: applications-empty-390-dark"> |
| System → Applications (search filter matches nothing) | <img src="img/before-applications-no-match-390-dark.png" width="400" alt="Before: applications-no-match-390-dark"> | <img src="img/after-applications-no-match-390-dark.png" width="400" alt="After: applications-no-match-390-dark"> |
| System → System (no signing keys stored) | <img src="img/before-system-keys-empty-390-dark.png" width="400" alt="Before: system-keys-empty-390-dark"> | <img src="img/after-system-keys-empty-390-dark.png" width="400" alt="After: system-keys-empty-390-dark"> |
| System → Sessions (no live sessions) | <img src="img/before-sessions-empty-390-dark.png" width="400" alt="Before: sessions-empty-390-dark"> | <img src="img/after-sessions-empty-390-dark.png" width="400" alt="After: sessions-empty-390-dark"> |
| System → Platform staff (no platform staff) | <img src="img/before-staff-empty-390-dark.png" width="400" alt="Before: staff-empty-390-dark"> | <img src="img/after-staff-empty-390-dark.png" width="400" alt="After: staff-empty-390-dark"> |
| System → Audit log (no audit events) | <img src="img/before-audit-empty-390-dark.png" width="400" alt="Before: audit-empty-390-dark"> | <img src="img/after-audit-empty-390-dark.png" width="400" alt="After: audit-empty-390-dark"> |
| System → Audit log (active filter matches nothing) | <img src="img/before-audit-no-match-390-dark.png" width="400" alt="Before: audit-no-match-390-dark"> | <img src="img/after-audit-no-match-390-dark.png" width="400" alt="After: audit-no-match-390-dark"> |
| System → Users (no users) | <img src="img/before-users-empty-390-dark.png" width="400" alt="Before: users-empty-390-dark"> | <img src="img/after-users-empty-390-dark.png" width="400" alt="After: users-empty-390-dark"> |
| Personal → My apps (no accessible apps) | <img src="img/before-my-apps-empty-390-dark.png" width="400" alt="Before: my-apps-empty-390-dark"> | <img src="img/after-my-apps-empty-390-dark.png" width="400" alt="After: my-apps-empty-390-dark"> |

Exact copy, actions, and phone touch-target heights (>= 44 px) are asserted by `test/{members,applications,system,sessions,platform-staff,audit,users}.browser.py`.
