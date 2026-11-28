# PR #57 — before / after: press-and-hold on destructive controls

**Before** = the base of this PR (`769b3cb`, what the branch was started from). **After** = this PR (`0957589`).
Same test fixture and the same page state on both sides; only the interface differs.

## What changes

| Control | Before | After |
|---|---|---|
| **Remove member** (organization page) | A plain click opens a **browser popup**: "Remove Nara Putri from this organization? This does not delete their account." OK removes the member at once. | No popup. A short click does nothing and shows **"Hold to confirm"** under the button. The member is removed only after a **1.2-second press-and-hold**. Releasing early, moving off the button or leaving the window cancels. |
| **Save redirects** when a saved URI is removed | A plain click saves at once, so one click can drop a redirect URI that sign-in depends on. | A short click does nothing and shows **"Hold to confirm"**. The save needs a **press-and-hold**. Adding URIs only is still one click. |

The browser popup can't be photographed (the browser draws it, not the page), so for "Remove member" the Before
column below shows the page right after a click with the popup answered OK.

## Desktop, light (1440 px)

| Control | State | Before | After |
|---|---|---|---|
| Remove member | At rest | <img src="img/before-ba57-member-remove-rest-1440-light.png" width="400"> | <img src="img/after-ba57-member-remove-rest-1440-light.png" width="400"> |
| Remove member | After a short click (0.5 s) | <img src="img/before-ba57-member-remove-shortclick-1440-light.png" width="400"> | <img src="img/after-ba57-member-remove-shortclick-1440-light.png" width="400"> |
| Remove member | After a full hold (1.5 s) | <img src="img/before-ba57-member-remove-hold-1440-light.png" width="400"> | <img src="img/after-ba57-member-remove-hold-1440-light.png" width="400"> |
| Save redirects | At rest | <img src="img/before-ba57-redirect-save-rest-1440-light.png" width="400"> | <img src="img/after-ba57-redirect-save-rest-1440-light.png" width="400"> |
| Save redirects | After a short click (0.5 s) | <img src="img/before-ba57-redirect-save-shortclick-1440-light.png" width="400"> | <img src="img/after-ba57-redirect-save-shortclick-1440-light.png" width="400"> |
| Save redirects | After a full hold (1.5 s) | <img src="img/before-ba57-redirect-save-hold-1440-light.png" width="400"> | <img src="img/after-ba57-redirect-save-hold-1440-light.png" width="400"> |

## Desktop, dark (1440 px)

| Control | State | Before | After |
|---|---|---|---|
| Remove member | At rest | <img src="img/before-ba57-member-remove-rest-1440-dark.png" width="400"> | <img src="img/after-ba57-member-remove-rest-1440-dark.png" width="400"> |
| Remove member | After a short click (0.5 s) | <img src="img/before-ba57-member-remove-shortclick-1440-dark.png" width="400"> | <img src="img/after-ba57-member-remove-shortclick-1440-dark.png" width="400"> |
| Remove member | After a full hold (1.5 s) | <img src="img/before-ba57-member-remove-hold-1440-dark.png" width="400"> | <img src="img/after-ba57-member-remove-hold-1440-dark.png" width="400"> |
| Save redirects | At rest | <img src="img/before-ba57-redirect-save-rest-1440-dark.png" width="400"> | <img src="img/after-ba57-redirect-save-rest-1440-dark.png" width="400"> |
| Save redirects | After a short click (0.5 s) | <img src="img/before-ba57-redirect-save-shortclick-1440-dark.png" width="400"> | <img src="img/after-ba57-redirect-save-shortclick-1440-dark.png" width="400"> |
| Save redirects | After a full hold (1.5 s) | <img src="img/before-ba57-redirect-save-hold-1440-dark.png" width="400"> | <img src="img/after-ba57-redirect-save-hold-1440-dark.png" width="400"> |

## Phone, light (390 px)

| Control | State | Before | After |
|---|---|---|---|
| Remove member | At rest | <img src="img/before-ba57-member-remove-rest-390-light.png" width="400"> | <img src="img/after-ba57-member-remove-rest-390-light.png" width="400"> |
| Remove member | After a short click (0.5 s) | <img src="img/before-ba57-member-remove-shortclick-390-light.png" width="400"> | <img src="img/after-ba57-member-remove-shortclick-390-light.png" width="400"> |
| Remove member | After a full hold (1.5 s) | <img src="img/before-ba57-member-remove-hold-390-light.png" width="400"> | <img src="img/after-ba57-member-remove-hold-390-light.png" width="400"> |
| Save redirects | At rest | <img src="img/before-ba57-redirect-save-rest-390-light.png" width="400"> | <img src="img/after-ba57-redirect-save-rest-390-light.png" width="400"> |
| Save redirects | After a short click (0.5 s) | <img src="img/before-ba57-redirect-save-shortclick-390-light.png" width="400"> | <img src="img/after-ba57-redirect-save-shortclick-390-light.png" width="400"> |
| Save redirects | After a full hold (1.5 s) | <img src="img/before-ba57-redirect-save-hold-390-light.png" width="400"> | <img src="img/after-ba57-redirect-save-hold-390-light.png" width="400"> |

## Phone, dark (390 px)

| Control | State | Before | After |
|---|---|---|---|
| Remove member | At rest | <img src="img/before-ba57-member-remove-rest-390-dark.png" width="400"> | <img src="img/after-ba57-member-remove-rest-390-dark.png" width="400"> |
| Remove member | After a short click (0.5 s) | <img src="img/before-ba57-member-remove-shortclick-390-dark.png" width="400"> | <img src="img/after-ba57-member-remove-shortclick-390-dark.png" width="400"> |
| Remove member | After a full hold (1.5 s) | <img src="img/before-ba57-member-remove-hold-390-dark.png" width="400"> | <img src="img/after-ba57-member-remove-hold-390-dark.png" width="400"> |
| Save redirects | At rest | <img src="img/before-ba57-redirect-save-rest-390-dark.png" width="400"> | <img src="img/after-ba57-redirect-save-rest-390-dark.png" width="400"> |
| Save redirects | After a short click (0.5 s) | <img src="img/before-ba57-redirect-save-shortclick-390-dark.png" width="400"> | <img src="img/after-ba57-redirect-save-shortclick-390-dark.png" width="400"> |
| Save redirects | After a full hold (1.5 s) | <img src="img/before-ba57-redirect-save-hold-390-dark.png" width="400"> | <img src="img/after-ba57-redirect-save-hold-390-dark.png" width="400"> |

## Reading the rows

- **At rest**: the control before anything is pressed. Remove member is identical on both sides; Save redirects
  differs only by its wording.
- **After a short click (0.5 s)**: this is the change. Before, the action has already run. After, nothing happened and
  "Hold to confirm" is shown.
- **After a full hold (1.5 s)**: the action has run on both sides. Same end result.

Captured with the PR's own browser-test fixture against the built app. Source:
`test/applications.browser.py` with a capture block; both sides built from the same commit's tooling.
