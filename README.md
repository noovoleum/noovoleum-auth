# AUTH-14 A1d: Audit page exact filters, before and after

Before: `fde8b4bc25b6a142b9d8739ff147f0fea92329af` (the merge-base, which is `main`). After: `500dd99dd838248d4cf6cd12fb6119f3cfa163e6`. Every frame is the built page answering with synthetic fixture data (orgs Noovoleum and Nusantara; members Raisal and Devi): no live account and no real detection. One script took all 36 frames in one run on both trees, at 1440 and 390, light and dark.

## What changed

1. **Filter form.** Before: From, To, Actor, Action prefix and Search. After: Type, Class and Subject are added. The Type field suggests the types already loaded for the page's scope.

2. **Every row** now names its event by the semantic type the Type filter matches (`org.member.role_changed`), where it showed the internal evidence name (`member.role`), and shows the subject the Subject filter takes (`org:nusantara`, `app:nexus`). The badge text is unchanged.

3. **Class filter.** All classes and Audit are selectable; the two delivery classes, `contract` and `approval`, are listed as not in this log and cannot be picked, because the evidence log holds audit-class rows only.

4. **A detection alert** (`security.alert`) is listed like any other audit-class row, by its own type and keyed subject (`detection:sink_lag:stdout`). The before column reads `n/a (new)`: the base page has no Type, Class or Subject filter to reach that state with.

Server changes have no frame: `auth.login.failed` evidence on every handled password sign-in failure, the once-a-minute detection worker (failed sign-in bursts, platform role grants, widened ceilings, the sink lag watchdog) writing deduplicated `security.alert` rows, `type`/`class`/`subject` on `GET /v1/audit`, `GET /v1/orgs/:orgId/audit` and the CSV export, and detection alerts kept out of org admins' scope.



## 1440px, light

| State | Before | After |
|---|---|---|
| Audit log: the page as it loads | <img src="img/before-main-1440-light.png" width="400" alt="Before: main-1440-light"> | <img src="img/after-main-1440-light.png" width="400" alt="After: main-1440-light"> |
| Audit log: one row expanded | <img src="img/before-detail-1440-light.png" width="400" alt="Before: detail-1440-light"> | <img src="img/after-detail-1440-light.png" width="400" alt="After: detail-1440-light"> |
| Exact filters applied: Type, Class and Subject | n/a (new) | <img src="img/after-filtered-1440-light.png" width="400" alt="After: filtered-1440-light"> |
| Class filter open | n/a (new) | <img src="img/after-class-open-1440-light.png" width="400" alt="After: class-open-1440-light"> |
| Filtered to one detection alert | n/a (new) | <img src="img/after-alert-1440-light.png" width="400" alt="After: alert-1440-light"> |
| The filter form on its own | <img src="img/before-form-1440-light.png" width="400" alt="Before: form-1440-light"> | <img src="img/after-form-1440-light.png" width="400" alt="After: form-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Audit log: the page as it loads | <img src="img/before-main-1440-dark.png" width="400" alt="Before: main-1440-dark"> | <img src="img/after-main-1440-dark.png" width="400" alt="After: main-1440-dark"> |
| Audit log: one row expanded | <img src="img/before-detail-1440-dark.png" width="400" alt="Before: detail-1440-dark"> | <img src="img/after-detail-1440-dark.png" width="400" alt="After: detail-1440-dark"> |
| Exact filters applied: Type, Class and Subject | n/a (new) | <img src="img/after-filtered-1440-dark.png" width="400" alt="After: filtered-1440-dark"> |
| Class filter open | n/a (new) | <img src="img/after-class-open-1440-dark.png" width="400" alt="After: class-open-1440-dark"> |
| Filtered to one detection alert | n/a (new) | <img src="img/after-alert-1440-dark.png" width="400" alt="After: alert-1440-dark"> |
| The filter form on its own | <img src="img/before-form-1440-dark.png" width="400" alt="Before: form-1440-dark"> | <img src="img/after-form-1440-dark.png" width="400" alt="After: form-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Audit log: the page as it loads | <img src="img/before-main-390-light.png" width="400" alt="Before: main-390-light"> | <img src="img/after-main-390-light.png" width="400" alt="After: main-390-light"> |
| Audit log: one row expanded | <img src="img/before-detail-390-light.png" width="400" alt="Before: detail-390-light"> | <img src="img/after-detail-390-light.png" width="400" alt="After: detail-390-light"> |
| Exact filters applied: Type, Class and Subject | n/a (new) | <img src="img/after-filtered-390-light.png" width="400" alt="After: filtered-390-light"> |
| Class filter open | n/a (new) | <img src="img/after-class-open-390-light.png" width="400" alt="After: class-open-390-light"> |
| Filtered to one detection alert | n/a (new) | <img src="img/after-alert-390-light.png" width="400" alt="After: alert-390-light"> |
| The filter form on its own | <img src="img/before-form-390-light.png" width="400" alt="Before: form-390-light"> | <img src="img/after-form-390-light.png" width="400" alt="After: form-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Audit log: the page as it loads | <img src="img/before-main-390-dark.png" width="400" alt="Before: main-390-dark"> | <img src="img/after-main-390-dark.png" width="400" alt="After: main-390-dark"> |
| Audit log: one row expanded | <img src="img/before-detail-390-dark.png" width="400" alt="Before: detail-390-dark"> | <img src="img/after-detail-390-dark.png" width="400" alt="After: detail-390-dark"> |
| Exact filters applied: Type, Class and Subject | n/a (new) | <img src="img/after-filtered-390-dark.png" width="400" alt="After: filtered-390-dark"> |
| Class filter open | n/a (new) | <img src="img/after-class-open-390-dark.png" width="400" alt="After: class-open-390-dark"> |
| Filtered to one detection alert | n/a (new) | <img src="img/after-alert-390-dark.png" width="400" alt="After: alert-390-dark"> |
| The filter form on its own | <img src="img/before-form-390-dark.png" width="400" alt="Before: form-390-dark"> | <img src="img/after-form-390-dark.png" width="400" alt="After: form-390-dark"> |

The exact copy and the query string are asserted by `test/audit.browser.py`; the frames show the state. The console-consolidation design's shared audit organisms are not on `main` yet, so the page keeps its existing table.
