# AUTH-12 — System page: before/after gallery (lane f3e-system-keys, r3)

These are synthetic renders from fixtures (Noovoleum fixture voice, no live data or secrets). Before is the merge base `f3c4989` (origin/main). After is PR head `7e67cb5`. Each pair uses the same fixtures, viewports and themes.

In r3 the page is **read-only**: console key rotation was removed (review F1/B1). The System page is new on this branch, so its base cells read `n/a (new)`. The 1024 px frames have the sidebar expanded (review F11).

Images are pinned to gallery image commit `c7ef508f0fa06d9bfca2128d59ac42923c271621`.

## System navigation: the System item appears only with `auth:system:read` (unchanged in r3)

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| Before (base System group) | <img src="img/before-nav-system-1440-light.png" width="640"> | <img src="img/before-nav-system-1440-dark.png" width="640"> | <img src="img/before-nav-system-390-light.png" width="300"> | <img src="img/before-nav-system-390-dark.png" width="300"> |
| After (head System group) | <img src="img/after-nav-system-1440-light.png" width="640"> | <img src="img/after-nav-system-1440-dark.png" width="640"> | <img src="img/after-nav-system-390-light.png" width="300"> | <img src="img/after-nav-system-390-dark.png" width="300"> |

## System page: build/schema facts, key inventory, and the CLI rotation note (manage only)

| State | Desktop 1440 light | Desktop 1440 dark | 1024 light, sidebar expanded | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|---|
| After (head) | <img src="img/r3-system-page-1440-light.png" width="640"> | <img src="img/r3-system-page-1440-dark.png" width="640"> | <img src="img/r3-system-page-1024-light.png" width="520"> | <img src="img/r3-system-page-390-light.png" width="300"> | <img src="img/r3-system-page-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |

## Missing fields: image SHA, migration version, age and eligibility read Unknown (no NaN, no badge)

| State | Desktop 1440 light | Desktop 1440 dark | 1024 light | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|---|
| After (head) | <img src="img/r3-system-unknown-1440-light.png" width="640"> | <img src="img/r3-system-unknown-1440-dark.png" width="640"> | <img src="img/r3-system-unknown-1024-light.png" width="520"> | <img src="img/r3-system-unknown-390-light.png" width="300"> | <img src="img/r3-system-unknown-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |

## Failed read: the error with a Retry button (44 px on phone), and nothing else

| State | Desktop 1440 light | Desktop 1440 dark | 1024 light | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|---|
| After (head) | <img src="img/r3-system-error-1440-light.png" width="640"> | <img src="img/r3-system-error-1440-dark.png" width="640"> | <img src="img/r3-system-error-1024-light.png" width="520"> | <img src="img/r3-system-error-390-light.png" width="300"> | <img src="img/r3-system-error-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |
