# PR #82 — link staff SSO from Account security; name the refused sign-in

Before: `f3c498912d105ff82a01d277d202bae2c6f1313d` (the merge-base). After: `431388707df0b69b384352ce0363d1c2109b405d`. All fixtures are synthetic: each frame is the built page answering with fixture data, not a live Authentik login or a real account link.

Two controls changed:

- **Sign-in, refused after Continue with SSO.** Before: "That sign-in method isn't available. Use your email instead. You can link Google or Microsoft after you sign in." After: "That sign-in method isn't linked to this account yet. Use your email instead. You can link SSO after you sign in, under Account security." Both sides start the same way (`provider: authentik`) and then receive the provider's return with `error=account_not_linked`; the signed query is kept and the error is dropped from the address bar.
- **Account security, Sign-in methods.** A new first row, `SSO`, with `Link`. It reads `Linked` once the account holds the IdP; the before column has no such row, so that state is `n/a (new)`.

## 1440px · light

| State | Before | After |
|---|---|---|
| Sign-in — refused after Continue with SSO | <img src="img/before-sso-refused-1440-light.png" width="400" alt="Before: sso-refused-1440-light"> | <img src="img/after-sso-refused-1440-light.png" width="400" alt="After: sso-refused-1440-light"> |
| Account security — Sign-in methods | <img src="img/before-account-security-sso-1440-light.png" width="400" alt="Before: account-security-sso-1440-light"> | <img src="img/after-account-security-sso-1440-light.png" width="400" alt="After: account-security-sso-1440-light"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-1440-light.png" width="400" alt="After: account-security-sso-linked-1440-light"> |

## 1440px · dark

| State | Before | After |
|---|---|---|
| Sign-in — refused after Continue with SSO | <img src="img/before-sso-refused-1440-dark.png" width="400" alt="Before: sso-refused-1440-dark"> | <img src="img/after-sso-refused-1440-dark.png" width="400" alt="After: sso-refused-1440-dark"> |
| Account security — Sign-in methods | <img src="img/before-account-security-sso-1440-dark.png" width="400" alt="Before: account-security-sso-1440-dark"> | <img src="img/after-account-security-sso-1440-dark.png" width="400" alt="After: account-security-sso-1440-dark"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-1440-dark.png" width="400" alt="After: account-security-sso-linked-1440-dark"> |

## 390px · light

| State | Before | After |
|---|---|---|
| Sign-in — refused after Continue with SSO | <img src="img/before-sso-refused-390-light.png" width="400" alt="Before: sso-refused-390-light"> | <img src="img/after-sso-refused-390-light.png" width="400" alt="After: sso-refused-390-light"> |
| Account security — Sign-in methods | <img src="img/before-account-security-sso-390-light.png" width="400" alt="Before: account-security-sso-390-light"> | <img src="img/after-account-security-sso-390-light.png" width="400" alt="After: account-security-sso-390-light"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-390-light.png" width="400" alt="After: account-security-sso-linked-390-light"> |

## 390px · dark

| State | Before | After |
|---|---|---|
| Sign-in — refused after Continue with SSO | <img src="img/before-sso-refused-390-dark.png" width="400" alt="Before: sso-refused-390-dark"> | <img src="img/after-sso-refused-390-dark.png" width="400" alt="After: sso-refused-390-dark"> |
| Account security — Sign-in methods | <img src="img/before-account-security-sso-390-dark.png" width="400" alt="Before: account-security-sso-390-dark"> | <img src="img/after-account-security-sso-390-dark.png" width="400" alt="After: account-security-sso-390-dark"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-390-dark.png" width="400" alt="After: account-security-sso-linked-390-dark"> |

Exact copy is asserted by the browser suites (`test/sign-in-v2.browser.py`, `test/applications.browser.py`); screenshots show the state, not the words.
