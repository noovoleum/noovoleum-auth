# PR #101 — Console consolidation static mockup gallery (AUTH-46)

Static design mockup renders for `contract/designs/console-consolidation.md` (Option A) at commit `93bff1ca0efd0604a48e3f5ded98b125a243b1f2`. All captures use synthetic fixture data (Noovoleum, Nusantara Energi, Bangchak Partners; Raisal Wardana, Devi Anggraini, Budi Santoso, Sari Wulandari) rendered by `contract/mockups/console-consolidation/check.cjs --render` on MacBook lane `auth-d7`.

## 1. Core Option A screens — Desktop 1440 px (Light vs Dark)

| Screen | Light (1440 px) | Dark (1440 px) |
|---|---|---|
| Platform overview (`FactTile` + compact `AuditFeed`) | <img src="img/system-overview-data-1440-light.png" width="520"> | <img src="img/system-overview-data-1440-dark.png" width="520"> |
| Users (`ListDetail` 34% / 66% split) | <img src="img/system-users-data-1440-light.png" width="520"> | <img src="img/system-users-data-1440-dark.png" width="520"> |
| Settings — Security policy (`SettingsLayout` 22% / 78%) | <img src="img/system-settings-security-1440-light.png" width="520"> | <img src="img/system-settings-security-1440-dark.png" width="520"> |
| Settings — Signing keys & build (merged System §2 #11) | <img src="img/system-settings-keys-1440-light.png" width="520"> | <img src="img/system-settings-keys-1440-dark.png" width="520"> |
| Org — Nusantara Energi Members (`DataTable` + `FactTile`) | <img src="img/org-members-data-1440-light.png" width="520"> | <img src="img/org-members-data-1440-dark.png" width="520"> |

## 2. Core Option A screens — Phone 390 px (Light vs Dark, touch targets >= 44 px)

| Screen | Light (390 px) | Dark (390 px) |
|---|---|---|
| Platform overview | <img src="img/system-overview-data-390-light.png" width="320"> | <img src="img/system-overview-data-390-dark.png" width="320"> |
| Users — list view (before drill-down) | <img src="img/system-users-list-390-light.png" width="320"> | <img src="img/system-users-list-390-dark.png" width="320"> |
| Users — detail view (sticky back bar) | <img src="img/system-users-data-390-light.png" width="320"> | <img src="img/system-users-data-390-dark.png" width="320"> |
| Settings — Security policy | <img src="img/system-settings-security-390-light.png" width="320"> | <img src="img/system-settings-security-390-dark.png" width="320"> |
| Settings — Signing keys & build | <img src="img/system-settings-keys-390-light.png" width="320"> | <img src="img/system-settings-keys-390-dark.png" width="320"> |
| Org — Nusantara Energi Members | <img src="img/org-members-data-390-light.png" width="320"> | <img src="img/org-members-data-390-dark.png" width="320"> |

## 3. Query states & C15 provenance (`partial`, `dirty`, `loading`, `empty`, `error`)

| State | Light | Dark / Phone |
|---|---|---|
| Platform overview — Partial failure (C15 Unknown tile) | <img src="img/system-overview-partial-1440-light.png" width="520"> | <img src="img/system-overview-partial-1440-dark.png" width="520"> |
| Settings — Dirty state (sticky `SaveBar`) & Empty keys | <img src="img/system-settings-dirty-1440-light.png" width="520"> | <img src="img/system-settings-empty-1440-light.png" width="520"> |
| Platform overview — Loading / Empty / Error | <img src="img/system-overview-loading-1440-light.png" width="340"> <img src="img/system-overview-empty-1440-light.png" width="340"> | <img src="img/system-overview-error-1440-light.png" width="520"> |
| Users — Loading / Empty / Error | <img src="img/system-users-loading-1440-light.png" width="340"> <img src="img/system-users-empty-1440-light.png" width="340"> | <img src="img/system-users-error-1440-light.png" width="520"> |
| Settings — Loading / Error | <img src="img/system-settings-loading-1440-light.png" width="520"> | <img src="img/system-settings-error-1440-light.png" width="520"> |
| Org Members — Loading / Empty / Error (1440 + 390) | <img src="img/org-members-loading-1440-light.png" width="340"> <img src="img/org-members-empty-1440-light.png" width="340"> | <img src="img/org-members-error-1440-light.png" width="360"> <img src="img/org-members-error-390-light.png" width="220"> |
