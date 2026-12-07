# PR #100 (r2): Applications — editable API audience + step-up (before and after)

Before: `1bc3d19b3c90232d3100f18e320becf4e850b30f` (merge-base, `main`). After: `ee6a36a0ddb5e783d21805ccd0f1cb4b41982972`. Every frame is the built console answering with synthetic fixture data (Partner Portal / Nusantara Logistics / Raisal Wardana): no live server or real credentials. One script took all 24 frames (8 before + 16 after) on both trees, at 1440px and 390px, light and dark.

## What changed

1. **Application Overview (manager): detail summary + edit form.** Before: `API audience` appeared read-only in the summary list and the edit form held only `Display name` and `Launch URL` with `Save branding`. After: the edit form includes an **API audience** input (`type="url"`, `maxLength=2048`) with the warning copy (*"Changing it breaks tokens and agent clients issued for the old audience; re-provision agent clients after. Access tokens already minted for the old audience stay valid until they expire (5 min)."*, lifetime rendered from `/v1/meta` `accessTokenTtlSeconds` with fallback *"until they expire"*) and `Save changes` (which switches to a destructive press-and-hold `ConfirmButton` whenever the audience changes, and omits untouched `audience` / `launch_url` fields on submit).

2. **Application Overview (manager): step-up confirmation dialog.** After holding `Save changes` on an audience change (or submitting any other application `PATCH`), `403 step_up_required` opens the shared `ConfirmUserAction` dialog (`Authenticator app` / `Email me a code`) before re-sending the `PATCH` with `{...body, method, code}`. The before build has no step-up dialog on this page, so its column is `n/a (new)`.

3. **Application Overview (manager): after editing API audience.** After completing step-up on `https://api.partner-portal.noovoleum.example`, the detail summary row and input both reflect the new audience. The before build has no audience input, so its column is `n/a (new)`.

4. **Control — Application Overview (read-only viewer).** Viewers without `appManage` see the exact same read-only `API audience` row and zero edit controls (byte-identical across all four viewport × theme pairs).

## 1440px, light

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-1440-light.png" width="400" alt="Before: app-detail-form-1440-light"> | <img src="img/after-app-detail-form-1440-light.png" width="400" alt="After: app-detail-form-1440-light"> |
| Application Overview (manager): step-up confirmation dialog on audience save | n/a (new) | <img src="img/after-app-audience-step-up-1440-light.png" width="400" alt="After: app-audience-step-up-1440-light"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-1440-light.png" width="400" alt="After: app-audience-updated-1440-light"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-1440-light.png" width="400" alt="Before: app-detail-viewer-1440-light"> | <img src="img/after-app-detail-viewer-1440-light.png" width="400" alt="After: app-detail-viewer-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-1440-dark.png" width="400" alt="Before: app-detail-form-1440-dark"> | <img src="img/after-app-detail-form-1440-dark.png" width="400" alt="After: app-detail-form-1440-dark"> |
| Application Overview (manager): step-up confirmation dialog on audience save | n/a (new) | <img src="img/after-app-audience-step-up-1440-dark.png" width="400" alt="After: app-audience-step-up-1440-dark"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-1440-dark.png" width="400" alt="After: app-audience-updated-1440-dark"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-1440-dark.png" width="400" alt="Before: app-detail-viewer-1440-dark"> | <img src="img/after-app-detail-viewer-1440-dark.png" width="400" alt="After: app-detail-viewer-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-390-light.png" width="400" alt="Before: app-detail-form-390-light"> | <img src="img/after-app-detail-form-390-light.png" width="400" alt="After: app-detail-form-390-light"> |
| Application Overview (manager): step-up confirmation dialog on audience save | n/a (new) | <img src="img/after-app-audience-step-up-390-light.png" width="400" alt="After: app-audience-step-up-390-light"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-390-light.png" width="400" alt="After: app-audience-updated-390-light"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-390-light.png" width="400" alt="Before: app-detail-viewer-390-light"> | <img src="img/after-app-detail-viewer-390-light.png" width="400" alt="After: app-detail-viewer-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Application Overview (manager): detail summary + edit form | <img src="img/before-app-detail-form-390-dark.png" width="400" alt="Before: app-detail-form-390-dark"> | <img src="img/after-app-detail-form-390-dark.png" width="400" alt="After: app-detail-form-390-dark"> |
| Application Overview (manager): step-up confirmation dialog on audience save | n/a (new) | <img src="img/after-app-audience-step-up-390-dark.png" width="400" alt="After: app-audience-step-up-390-dark"> |
| Application Overview (manager): after editing API audience | n/a (new) | <img src="img/after-app-audience-updated-390-dark.png" width="400" alt="After: app-audience-updated-390-dark"> |
| Control — Application Overview (read-only viewer): no edit controls | <img src="img/before-app-detail-viewer-390-dark.png" width="400" alt="Before: app-detail-viewer-390-dark"> | <img src="img/after-app-detail-viewer-390-dark.png" width="400" alt="After: app-detail-viewer-390-dark"> |
