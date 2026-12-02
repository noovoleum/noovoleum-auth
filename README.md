# AUTH-8 — Platform overview: before/after gallery (lane f3a-overview)

Fixture-backed synthetic renders (orgs Nusantara / Bangchak, people Raisal / Devi / Budi / Sari — no live data).
Before = merge-base `origin/main` build; after = PR head. Same fixtures, same viewports/themes on both trees.
The Platform-overview **page** is new on this branch, so base cells are `n/a (new)`.

Images are pinned to the gallery commit `fe0b50efd4afa5ec82f2b221673b05d745ca9e54`.

## System nav — "Platform overview" first item when the capability is present

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| Before (base: no Platform overview item) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/before-nav-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/before-nav-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/before-nav-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/before-nav-390-dark.png" width="300"> |
| After (head: Platform overview first, highlighted on the page) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-nav-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-nav-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-nav-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-nav-390-dark.png" width="300"> |

Note: the after-nav captures are taken on `/system/overview` (the after tree can reach it; the base cannot), so the after
frames also show the new page behind the sidebar. The nav difference itself — first System item — is the paired state.

## Platform overview page (`/system/overview`)

| State | Desktop 1440 light | Desktop 1440 dark | Phone 390 light | Phone 390 dark |
|---|---|---|---|---|
| After (head) | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-page-1440-light.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-page-1440-dark.png" width="640"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-page-390-light.png" width="300"> | <img src="https://raw.githubusercontent.com/noovoleum/noovoleum-auth/fe0b50efd4afa5ec82f2b221673b05d745ca9e54/img/after-page-390-dark.png" width="300"> |
| Before (base) | n/a (new) | n/a (new) | n/a (new) | n/a (new) |

The page fixture deliberately includes one failed tile (`sessions`: `permission denied`) to show the C15 state: the tile
renders **Unknown** in muted text with the error line, while the other tiles keep values; every tile carries its
`database · checked HH:MM` provenance.
