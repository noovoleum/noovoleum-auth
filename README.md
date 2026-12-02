# AUTH-12 — System signing keys: before/after gallery (lane f3e-system-keys)

Fixture-backed synthetic renders (Noovoleum / Nusantara fixture voice; no live data or secrets). Before = merge-base `09a3d16`; after = PR head. Same fixtures, viewports and themes for each pair. The System page, rotation dialog and post-rotation states are new on this branch, so their base cells are `n/a (new)`.

Images are pinned to gallery image commit `654dd1096e0d50367944452c1eda7adcf0ae73f8`.

## System navigation — System item appears only with `auth:system:read`

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| Before (base System group) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/before-nav-system-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/before-nav-system-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/before-nav-system-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/before-nav-system-390-dark.png" width="300"> |
| After (head System group) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-nav-system-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-nav-system-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-nav-system-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-nav-system-390-dark.png" width="300"> |

## System page — build/schema provenance and complete signing-key inventory

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| After (head) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-page-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-page-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-page-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-page-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |

## Rotation dialog — algorithm choice plus authenticator/email step-up, never a password

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| After (head) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotate-dialog-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotate-dialog-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotate-dialog-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotate-dialog-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |

## After scheduling — new key visible, missing image source reads Unknown

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| After (head) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotated-unknown-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotated-unknown-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotated-unknown-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/654dd1096e0d50367944452c1eda7adcf0ae73f8/img/after-rotated-unknown-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |

The phone inventory uses a one-column fact layout rather than a clipped horizontal table, so algorithm, key ID, not-before, age and eligibility are all present without horizontal page overflow.
