# PR #97 System page and rotation-request dialog visual gallery (r2)

Fixture-backed synthetic before/after frames. **Before** is merge-base `b7b093c5f56dfae594acdc4a03c1c86c592ba7c1` (reused from gallery `83073b6a0015d3bbf85ded7fc01d0af784c053a4`; merge-base unchanged); **after** is PR head `b30be7d460fd6099fcfe704ab554798e154f88f6`.

## What changed in r2

- **Request rotation dialog (`web/src/console/pages/system.tsx:154`):** updated description copy to `"Create an audited request. The operator CLI publishes the key when it processes the request. The key can sign 24 hours after publication."` to distinguish immediate CLI publication from the 24-hour signing-eligibility delay. The base build has no rotation-request dialog (`n/a (new)`).
- **System page at rest:** all four after frames (`1440`/`390` × `light`/`dark`) are byte-identical (4/4) to gallery `83073b6a0015d3bbf85ded7fc01d0af784c053a4`.

## 1440px, light

| State | Before | After |
|---|---|---|
| System page | <img src="img/before-system-page-1440-light.png" width="480" alt="Before: System page, 1440 light"> | <img src="img/after-system-page-1440-light.png" width="480" alt="After: System page, 1440 light"> |
| Request rotation dialog | n/a (new) | <img src="img/after-request-dialog-1440-light.png" width="480" alt="After: Request rotation dialog, 1440 light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| System page | <img src="img/before-system-page-1440-dark.png" width="480" alt="Before: System page, 1440 dark"> | <img src="img/after-system-page-1440-dark.png" width="480" alt="After: System page, 1440 dark"> |
| Request rotation dialog | n/a (new) | <img src="img/after-request-dialog-1440-dark.png" width="480" alt="After: Request rotation dialog, 1440 dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| System page | <img src="img/before-system-page-390-light.png" width="360" alt="Before: System page, 390 light"> | <img src="img/after-system-page-390-light.png" width="360" alt="After: System page, 390 light"> |
| Request rotation dialog | n/a (new) | <img src="img/after-request-dialog-390-light.png" width="360" alt="After: Request rotation dialog, 390 light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| System page | <img src="img/before-system-page-390-dark.png" width="360" alt="Before: System page, 390 dark"> | <img src="img/after-system-page-390-dark.png" width="360" alt="After: System page, 390 dark"> |
| Request rotation dialog | n/a (new) | <img src="img/after-request-dialog-390-dark.png" width="360" alt="After: Request rotation dialog, 390 dark"> |

## Merged with main (5ecad07d8ce0, PR #96): no signing keys, manager view

After PR #96 landed, the System page shows the empty state when no signing key is stored. PR #97 adds the
request control above it, so a manager can request the first key. Shot by `test/system.browser.py` step 4c
(`shot("keys-empty")`), which also asserts the page has no horizontal overflow and that the only rotate-named
control is "Request rotation". Read-only viewers get no control (step 5).

| Width | Light | Dark |
|---|---|---|
| 1440 | keys-empty-1440-light.png | keys-empty-1440-dark.png |
| 390 | keys-empty-390-light.png | keys-empty-390-dark.png |
