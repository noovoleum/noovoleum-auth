# PR #108: organization delete → restore, framed

Before: `test` (the merge-base, which is `main`). After: `0d0c15ee2b66bd7a52ed1d56913aff58c6ca6fe0`. Every frame is the built console answering synthetic fixture data: no real organization. The flow itself is unchanged by this PR — the before column is n/a because no pixel of the console changes; what is new is that the flow is now driven, asserted and framed by the suite. One script took all 20 frames in one run, at 1440 and 390, light and dark.

## What changed

1. **Org detail, active.** The owner's action row offers **Delete organization**; the actor here has an authenticator enrolled, so the destructive path will step up with a code — never a password.

2. **Delete organization: the step-up dialog.** Titled "Delete Willow Services". The copy says the organization will no longer contribute access and that deleting it does not remove members, so the consequence is scoped before the confirm. The only secret field is **Authenticator code** (the dialog has no "Your password" field — asserted).

3. **Org detail, deleted.** The badge reads "partner · Deleted", the action row swaps to **Restore organization**.

4. **Restore organization: the restore dialog.** Titled "Restore Willow Services", copy "Restores this organization", again an authenticator code.

5. **Org detail, restored.** The badge reads "partner · active" and **Delete organization** is back; the org left and returned through the same step-up.


## 1440px, light

| State | Before | After |
|---|---|---|
| Org detail, Willow Services active | n/a (new) | <img src="img/after-organization-detail-1440-light.png" width="400" alt="After: organization-detail-1440-light"> |
| Delete organization: the step-up dialog | n/a (new) | <img src="img/after-organization-delete-dialog-1440-light.png" width="400" alt="After: organization-delete-dialog-1440-light"> |
| Org detail, deleted | n/a (new) | <img src="img/after-organization-detail-deleted-1440-light.png" width="400" alt="After: organization-detail-deleted-1440-light"> |
| Restore organization: the restore dialog | n/a (new) | <img src="img/after-organization-restore-dialog-1440-light.png" width="400" alt="After: organization-restore-dialog-1440-light"> |
| Org detail, restored | n/a (new) | <img src="img/after-organization-detail-restored-1440-light.png" width="400" alt="After: organization-detail-restored-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Org detail, Willow Services active | n/a (new) | <img src="img/after-organization-detail-1440-dark.png" width="400" alt="After: organization-detail-1440-dark"> |
| Delete organization: the step-up dialog | n/a (new) | <img src="img/after-organization-delete-dialog-1440-dark.png" width="400" alt="After: organization-delete-dialog-1440-dark"> |
| Org detail, deleted | n/a (new) | <img src="img/after-organization-detail-deleted-1440-dark.png" width="400" alt="After: organization-detail-deleted-1440-dark"> |
| Restore organization: the restore dialog | n/a (new) | <img src="img/after-organization-restore-dialog-1440-dark.png" width="400" alt="After: organization-restore-dialog-1440-dark"> |
| Org detail, restored | n/a (new) | <img src="img/after-organization-detail-restored-1440-dark.png" width="400" alt="After: organization-detail-restored-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Org detail, Willow Services active | n/a (new) | <img src="img/after-organization-detail-390-light.png" width="400" alt="After: organization-detail-390-light"> |
| Delete organization: the step-up dialog | n/a (new) | <img src="img/after-organization-delete-dialog-390-light.png" width="400" alt="After: organization-delete-dialog-390-light"> |
| Org detail, deleted | n/a (new) | <img src="img/after-organization-detail-deleted-390-light.png" width="400" alt="After: organization-detail-deleted-390-light"> |
| Restore organization: the restore dialog | n/a (new) | <img src="img/after-organization-restore-dialog-390-light.png" width="400" alt="After: organization-restore-dialog-390-light"> |
| Org detail, restored | n/a (new) | <img src="img/after-organization-detail-restored-390-light.png" width="400" alt="After: organization-detail-restored-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Org detail, Willow Services active | n/a (new) | <img src="img/after-organization-detail-390-dark.png" width="400" alt="After: organization-detail-390-dark"> |
| Delete organization: the step-up dialog | n/a (new) | <img src="img/after-organization-delete-dialog-390-dark.png" width="400" alt="After: organization-delete-dialog-390-dark"> |
| Org detail, deleted | n/a (new) | <img src="img/after-organization-detail-deleted-390-dark.png" width="400" alt="After: organization-detail-deleted-390-dark"> |
| Restore organization: the restore dialog | n/a (new) | <img src="img/after-organization-restore-dialog-390-dark.png" width="400" alt="After: organization-restore-dialog-390-dark"> |
| Org detail, restored | n/a (new) | <img src="img/after-organization-detail-restored-390-dark.png" width="400" alt="After: organization-detail-restored-390-dark"> |

The flow and its copy are asserted by `test/applications.browser.py` (AUTH-13 D3); the frames show the state.
