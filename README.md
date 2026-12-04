# PR #82, review round: before and after

Before: `f3c498912d105ff82a01d277d202bae2c6f1313d` (the merge-base). After: `70c35ddc312fde96ef5428a3f6d99399c138dbed`. Every frame is the built page answering with synthetic fixture data. No live IdP login and no real account. One script took all 36 frames in one run on both trees.

## What changed, round 2

1. **Account security, after a refused link.** Before: "Linking didn't finish. Use an account with the same email address, then try again." After: "Linking didn't finish: your organization's sign-in provider didn't confirm your email address as verified, or your sign-in here had changed. Start again, and ask your administrator if it keeps failing." The old advice was wrong for this refusal: the address was the same.

2. **Account security, the SSO row follows the sign-in button's rule.** The row is offered only for an address on a configured SSO domain (`SSO_EMAIL_DOMAINS`). The control row shows an address outside those domains: no SSO row on either tree, 0 changed pixels in all four views.

3. **Unchanged from round 1:** the sign-in refusal (row 1) and the SSO row with `Link` and `Linked` (rows 2 and 5). Their frames are byte-identical to round 1, apart from one before frame that differs by 14 pixels of one shade along a button edge (render jitter, not content).

A server change has no frame: a sign-in through the staff IdP no longer rewrites the account's name or address (`test/proofs.test.ts` proves it on PostgreSQL).


## 1440px, light

| State | Before | After |
|---|---|---|
| Sign-in, refused after Continue with SSO | <img src="img/before-sso-refused-1440-light.png" width="400" alt="Before: sso-refused-1440-light"> | <img src="img/after-sso-refused-1440-light.png" width="400" alt="After: sso-refused-1440-light"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-1440-light.png" width="400" alt="Before: account-security-sso-1440-light"> | <img src="img/after-account-security-sso-1440-light.png" width="400" alt="After: account-security-sso-1440-light"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-1440-light.png" width="400" alt="Before: account-security-unverified-1440-light"> | <img src="img/after-account-security-unverified-1440-light.png" width="400" alt="After: account-security-unverified-1440-light"> |
| Control: address outside the SSO domains | <img src="img/before-account-security-outside-domain-1440-light.png" width="400" alt="Before: account-security-outside-domain-1440-light"> | <img src="img/after-account-security-outside-domain-1440-light.png" width="400" alt="After: account-security-outside-domain-1440-light"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-1440-light.png" width="400" alt="After: account-security-sso-linked-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Sign-in, refused after Continue with SSO | <img src="img/before-sso-refused-1440-dark.png" width="400" alt="Before: sso-refused-1440-dark"> | <img src="img/after-sso-refused-1440-dark.png" width="400" alt="After: sso-refused-1440-dark"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-1440-dark.png" width="400" alt="Before: account-security-sso-1440-dark"> | <img src="img/after-account-security-sso-1440-dark.png" width="400" alt="After: account-security-sso-1440-dark"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-1440-dark.png" width="400" alt="Before: account-security-unverified-1440-dark"> | <img src="img/after-account-security-unverified-1440-dark.png" width="400" alt="After: account-security-unverified-1440-dark"> |
| Control: address outside the SSO domains | <img src="img/before-account-security-outside-domain-1440-dark.png" width="400" alt="Before: account-security-outside-domain-1440-dark"> | <img src="img/after-account-security-outside-domain-1440-dark.png" width="400" alt="After: account-security-outside-domain-1440-dark"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-1440-dark.png" width="400" alt="After: account-security-sso-linked-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Sign-in, refused after Continue with SSO | <img src="img/before-sso-refused-390-light.png" width="400" alt="Before: sso-refused-390-light"> | <img src="img/after-sso-refused-390-light.png" width="400" alt="After: sso-refused-390-light"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-390-light.png" width="400" alt="Before: account-security-sso-390-light"> | <img src="img/after-account-security-sso-390-light.png" width="400" alt="After: account-security-sso-390-light"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-390-light.png" width="400" alt="Before: account-security-unverified-390-light"> | <img src="img/after-account-security-unverified-390-light.png" width="400" alt="After: account-security-unverified-390-light"> |
| Control: address outside the SSO domains | <img src="img/before-account-security-outside-domain-390-light.png" width="400" alt="Before: account-security-outside-domain-390-light"> | <img src="img/after-account-security-outside-domain-390-light.png" width="400" alt="After: account-security-outside-domain-390-light"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-390-light.png" width="400" alt="After: account-security-sso-linked-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Sign-in, refused after Continue with SSO | <img src="img/before-sso-refused-390-dark.png" width="400" alt="Before: sso-refused-390-dark"> | <img src="img/after-sso-refused-390-dark.png" width="400" alt="After: sso-refused-390-dark"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-390-dark.png" width="400" alt="Before: account-security-sso-390-dark"> | <img src="img/after-account-security-sso-390-dark.png" width="400" alt="After: account-security-sso-390-dark"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-390-dark.png" width="400" alt="Before: account-security-unverified-390-dark"> | <img src="img/after-account-security-unverified-390-dark.png" width="400" alt="After: account-security-unverified-390-dark"> |
| Control: address outside the SSO domains | <img src="img/before-account-security-outside-domain-390-dark.png" width="400" alt="Before: account-security-outside-domain-390-dark"> | <img src="img/after-account-security-outside-domain-390-dark.png" width="400" alt="After: account-security-outside-domain-390-dark"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-390-dark.png" width="400" alt="After: account-security-sso-linked-390-dark"> |

Exact copy is asserted by the browser suites (`test/sign-in-v2.browser.py`, `test/applications.browser.py`, `test/step-up.browser.py`); screenshots show the state, not the words.
