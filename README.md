# PR #100: Applications — editable API audience (before and after)

Before: `1bc3d19b3c90232d3100f18e320becf4e850b30f` (merge-base, `main`). After: `c45e6756fdc12b49a414754bf88a366908459fa3`. Every frame is the built console answering with synthetic fixture data (Partner Portal / Nusantara Logistics / Raisal Wardana): no live server or real credentials. One script took all 20 frames on both trees, at 1440px and 390px, light and dark.

## What changed

1. **Application Overview (manager): detail summary + edit form.** Before: `API audience` appeared read-only in the summary list and the edit form held only `Display name` and `Launch URL` with `Save branding`. After: the edit form includes an **API audience** input (`type="url"`, `maxLength=2048`) with the warning copy (*"Changing it breaks tokens and agent clients issued for the old audience; re-provision agent clients after. Access tokens already minted for the old audience stay valid until they expire (5 min)."*) and `Save changes` (which switches to a destructive press-and-hold `ConfirmButton` whenever the audience changes).

2. **Application Overview (manager): after editing API audience.** After holding `Save changes` on `https://api.partner-portal.noovoleum.example`, the detail summary row and input both reflect the new audience. The before build has no audience input, so its column is `n/a (new)`.

3. **Control — Application Overview (read-only viewer).** Viewers without `appManage` see the exact same read-only `API audience` row and zero edit controls (0 changed pixels across all four viewport × theme pairs).


## 1440px, light

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-1440-light.png" width="400" alt="Before: app-detail-form-1440-light"> | <img src="img/after-app-detail-form-1440-light.png" width="400" alt="After: app-detail-form-1440-light"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-1440-light.png" width="400" alt="After: app-audience-updated-1440-light"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-1440-light.png" width="400" alt="Before: app-detail-viewer-1440-light"> | <img src="img/after-app-detail-viewer-1440-light.png" width="400" alt="After: app-detail-viewer-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-1440-dark.png" width="400" alt="Before: app-detail-form-1440-dark"> | <img src="img/after-app-detail-form-1440-dark.png" width="400" alt="After: app-detail-form-1440-dark"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-1440-dark.png" width="400" alt="After: app-audience-updated-1440-dark"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-1440-dark.png" width="400" alt="Before: app-detail-viewer-1440-dark"> | <img src="img/after-app-detail-viewer-1440-dark.png" width="400" alt="After: app-detail-viewer-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-390-light.png" width="400" alt="Before: app-detail-form-390-light"> | <img src="img/after-app-detail-form-390-light.png" width="400" alt="After: app-detail-form-390-light"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-390-light.png" width="400" alt="After: app-audience-updated-390-light"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-390-light.png" width="400" alt="Before: app-detail-viewer-390-light"> | <img src="img/after-app-detail-viewer-390-light.png" width="400" alt="After: app-detail-viewer-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-390-dark.png" width="400" alt="Before: app-detail-form-390-dark"> | <img src="img/after-app-detail-form-390-dark.png" width="400" alt="After: app-detail-form-390-dark"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-390-dark.png" width="400" alt="After: app-audience-updated-390-dark"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-390-dark.png" width="400" alt="Before: app-detail-viewer-390-dark"> | <img src="img/after-app-detail-viewer-390-dark.png" width="400" alt="After: app-detail-viewer-390-dark"> |

Behavioural assertions (including hold-to-confirm gating, Enter refusal, PATCH payload, touch target heights, and read-only viewer isolation) live in `test/applications.browser.py`; server, DB binding, audit, and token-target proofs live in `test/proofs.test.ts` (`app audience edit`).
