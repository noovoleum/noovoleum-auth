# PR #99: Platform staff role descriptions (AUTH-41) — before and after

Before: `1bc3d19b3c90232d3100f18e320becf4e850b30f` (`origin/main` merge-base). After: `410c841b7b2cb620078b997bddd471760c8333e0` (`feat/staff-role-descriptions`). Every frame is captured against the built SPA with synthetic HTTP fixtures (Noovoleum / Nusantara fixture voice; no live accounts or secrets). One script captured all 24 frames (12 before, 12 after; 3 states × 4 viewports/themes) across both trees at 1440 px and 390 px, light and dark.

## What changed

1. **Change roles form (`staff-roles`).** Before: five bare checkboxes (`Owner`, `Admin`, `Security`, `Auditor`, `Support`) in a wrapping inline row with no descriptions. After: vertical stack (`grid grid-cols-[auto_minmax(0,1fr)]`) with each checkbox aligned to its role label on line 1 and its plain-language `CONSOLE §0` description (`text-xs text-muted-foreground`) on line 2, preserving `aria-label` and `pointer-coarse:min-h-11` with zero horizontal overflow at 390 px.

2. **Add staff form (`staff-add`).** Uses the same `RoleForm` component, now showing all five role descriptions cleanly stacked above the hint and action buttons at both desktop and 390 px phone widths.

3. **Control: read-only view (`staff-reader`).** Viewers without `staffManage` see the same staff list and notice with no role form; all four before/after frames are byte-for-byte identical (0 changed bytes).


## 1440px, light

| State | Before | After |
|---|---|---|
| Change roles form open (Devi Lestari) | <img src="img/before-staff-roles-1440-light.png" width="400" alt="Before: staff-roles-1440-light"> | <img src="img/after-staff-roles-1440-light.png" width="400" alt="After: staff-roles-1440-light"> |
| Add staff form open (Sari Wulandari) | <img src="img/before-staff-add-1440-light.png" width="400" alt="Before: staff-add-1440-light"> | <img src="img/after-staff-add-1440-light.png" width="400" alt="After: staff-add-1440-light"> |
| Control: read-only view without staff management | <img src="img/before-staff-reader-1440-light.png" width="400" alt="Before: staff-reader-1440-light"> | <img src="img/after-staff-reader-1440-light.png" width="400" alt="After: staff-reader-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Change roles form open (Devi Lestari) | <img src="img/before-staff-roles-1440-dark.png" width="400" alt="Before: staff-roles-1440-dark"> | <img src="img/after-staff-roles-1440-dark.png" width="400" alt="After: staff-roles-1440-dark"> |
| Add staff form open (Sari Wulandari) | <img src="img/before-staff-add-1440-dark.png" width="400" alt="Before: staff-add-1440-dark"> | <img src="img/after-staff-add-1440-dark.png" width="400" alt="After: staff-add-1440-dark"> |
| Control: read-only view without staff management | <img src="img/before-staff-reader-1440-dark.png" width="400" alt="Before: staff-reader-1440-dark"> | <img src="img/after-staff-reader-1440-dark.png" width="400" alt="After: staff-reader-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Change roles form open (Devi Lestari) | <img src="img/before-staff-roles-390-light.png" width="400" alt="Before: staff-roles-390-light"> | <img src="img/after-staff-roles-390-light.png" width="400" alt="After: staff-roles-390-light"> |
| Add staff form open (Sari Wulandari) | <img src="img/before-staff-add-390-light.png" width="400" alt="Before: staff-add-390-light"> | <img src="img/after-staff-add-390-light.png" width="400" alt="After: staff-add-390-light"> |
| Control: read-only view without staff management | <img src="img/before-staff-reader-390-light.png" width="400" alt="Before: staff-reader-390-light"> | <img src="img/after-staff-reader-390-light.png" width="400" alt="After: staff-reader-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Change roles form open (Devi Lestari) | <img src="img/before-staff-roles-390-dark.png" width="400" alt="Before: staff-roles-390-dark"> | <img src="img/after-staff-roles-390-dark.png" width="400" alt="After: staff-roles-390-dark"> |
| Add staff form open (Sari Wulandari) | <img src="img/before-staff-add-390-dark.png" width="400" alt="Before: staff-add-390-dark"> | <img src="img/after-staff-add-390-dark.png" width="400" alt="After: staff-add-390-dark"> |
| Control: read-only view without staff management | <img src="img/before-staff-reader-390-dark.png" width="400" alt="Before: staff-reader-390-dark"> | <img src="img/after-staff-reader-390-dark.png" width="400" alt="After: staff-reader-390-dark"> |

The exact five descriptions, unchanged checkbox accessible names, phone touch target heights, and 390 px no-overflow check are asserted by `test/platform-staff.browser.py`.
