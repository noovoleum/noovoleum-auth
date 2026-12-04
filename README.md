# PR #82: before and after

Before: `9a609719bf8282658cf794961fc1321f00e83d99` (the merge-base, which is `main`). After: `b06402d4b68b8431982cedf56aa485b508e85926`. Every frame is the built page answering with synthetic fixture data: no live IdP login and no real account. One script took all 40 frames in one run on both trees, at 1440 and 390, light and dark.

## What changed

1. **Sign-in, after the staff SSO refused this account.** Before: "That sign-in method isn't available. Use your email instead. You can link Google or Microsoft after you sign in." After: "That sign-in method isn't linked to this account yet. Sign in another way. If SSO is available under Account security, link it there; if it is not, ask your administrator." The sentence promises no method, and the SSO row only where Account security offers it. Nothing else on the page moves.

2. **Account security, Sign-in methods.** A new first row, `SSO`, on the same row template as Google and Microsoft. Not linked: `Link`. Linked: `Linked` with `Unlink`. The link cannot be removed as the only way to sign in, and a platform owner never unlinks with a session alone; the server refuses both. The before column has no such row, so the linked state is `n/a (new)`.

3. **Account security, after a refused link.** Before: "Linking didn't finish. Use an account with the same email address, then try again." After: "Linking didn't finish: your organization's sign-in provider didn't confirm your email address as verified, or your sign-in here had changed. Start again, and ask your administrator if it keeps failing." The old advice was wrong for that refusal: the address was the same.

4. **Control: an address outside the SSO domains, with no link yet.** The row follows the sign-in button's rule, so no link is offered there. No SSO row on either tree.

5. **A link that already exists stays listed**, whatever the domains say now, so it can be unlinked. The before column has no such row: `n/a (new)`.

Server changes have no frame: a sign-in through the staff IdP no longer rewrites the account's name or address, and a link verifies an address that is not verified here yet, on the IdP's assertion of that same address, and a first login is refused, before anything is written, for an address the IdP does not assert as verified. `test/proofs.test.ts` proves all three against a real server on PostgreSQL.


## 1440px, light

| State | Before | After |
|---|---|---|
| Sign-in, after the staff SSO refused this account | <img src="img/before-sso-refused-1440-light.png" width="400" alt="Before: sso-refused-1440-light"> | <img src="img/after-sso-refused-1440-light.png" width="400" alt="After: sso-refused-1440-light"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-1440-light.png" width="400" alt="Before: account-security-sso-1440-light"> | <img src="img/after-account-security-sso-1440-light.png" width="400" alt="After: account-security-sso-1440-light"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-1440-light.png" width="400" alt="Before: account-security-unverified-1440-light"> | <img src="img/after-account-security-unverified-1440-light.png" width="400" alt="After: account-security-unverified-1440-light"> |
| Control: address outside the SSO domains, no link yet | <img src="img/before-account-security-outside-domain-1440-light.png" width="400" alt="Before: account-security-outside-domain-1440-light"> | <img src="img/after-account-security-outside-domain-1440-light.png" width="400" alt="After: account-security-outside-domain-1440-light"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-1440-light.png" width="400" alt="After: account-security-sso-linked-1440-light"> |
| Account security, SSO linked, address now outside the SSO domains | n/a (new) | <img src="img/after-account-security-sso-linked-outside-domain-1440-light.png" width="400" alt="After: account-security-sso-linked-outside-domain-1440-light"> |

## 1440px, dark

| State | Before | After |
|---|---|---|
| Sign-in, after the staff SSO refused this account | <img src="img/before-sso-refused-1440-dark.png" width="400" alt="Before: sso-refused-1440-dark"> | <img src="img/after-sso-refused-1440-dark.png" width="400" alt="After: sso-refused-1440-dark"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-1440-dark.png" width="400" alt="Before: account-security-sso-1440-dark"> | <img src="img/after-account-security-sso-1440-dark.png" width="400" alt="After: account-security-sso-1440-dark"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-1440-dark.png" width="400" alt="Before: account-security-unverified-1440-dark"> | <img src="img/after-account-security-unverified-1440-dark.png" width="400" alt="After: account-security-unverified-1440-dark"> |
| Control: address outside the SSO domains, no link yet | <img src="img/before-account-security-outside-domain-1440-dark.png" width="400" alt="Before: account-security-outside-domain-1440-dark"> | <img src="img/after-account-security-outside-domain-1440-dark.png" width="400" alt="After: account-security-outside-domain-1440-dark"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-1440-dark.png" width="400" alt="After: account-security-sso-linked-1440-dark"> |
| Account security, SSO linked, address now outside the SSO domains | n/a (new) | <img src="img/after-account-security-sso-linked-outside-domain-1440-dark.png" width="400" alt="After: account-security-sso-linked-outside-domain-1440-dark"> |

## 390px, light

| State | Before | After |
|---|---|---|
| Sign-in, after the staff SSO refused this account | <img src="img/before-sso-refused-390-light.png" width="400" alt="Before: sso-refused-390-light"> | <img src="img/after-sso-refused-390-light.png" width="400" alt="After: sso-refused-390-light"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-390-light.png" width="400" alt="Before: account-security-sso-390-light"> | <img src="img/after-account-security-sso-390-light.png" width="400" alt="After: account-security-sso-390-light"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-390-light.png" width="400" alt="Before: account-security-unverified-390-light"> | <img src="img/after-account-security-unverified-390-light.png" width="400" alt="After: account-security-unverified-390-light"> |
| Control: address outside the SSO domains, no link yet | <img src="img/before-account-security-outside-domain-390-light.png" width="400" alt="Before: account-security-outside-domain-390-light"> | <img src="img/after-account-security-outside-domain-390-light.png" width="400" alt="After: account-security-outside-domain-390-light"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-390-light.png" width="400" alt="After: account-security-sso-linked-390-light"> |
| Account security, SSO linked, address now outside the SSO domains | n/a (new) | <img src="img/after-account-security-sso-linked-outside-domain-390-light.png" width="400" alt="After: account-security-sso-linked-outside-domain-390-light"> |

## 390px, dark

| State | Before | After |
|---|---|---|
| Sign-in, after the staff SSO refused this account | <img src="img/before-sso-refused-390-dark.png" width="400" alt="Before: sso-refused-390-dark"> | <img src="img/after-sso-refused-390-dark.png" width="400" alt="After: sso-refused-390-dark"> |
| Account security, address on an SSO domain | <img src="img/before-account-security-sso-390-dark.png" width="400" alt="Before: account-security-sso-390-dark"> | <img src="img/after-account-security-sso-390-dark.png" width="400" alt="After: account-security-sso-390-dark"> |
| Account security, after a refused link | <img src="img/before-account-security-unverified-390-dark.png" width="400" alt="Before: account-security-unverified-390-dark"> | <img src="img/after-account-security-unverified-390-dark.png" width="400" alt="After: account-security-unverified-390-dark"> |
| Control: address outside the SSO domains, no link yet | <img src="img/before-account-security-outside-domain-390-dark.png" width="400" alt="Before: account-security-outside-domain-390-dark"> | <img src="img/after-account-security-outside-domain-390-dark.png" width="400" alt="After: account-security-outside-domain-390-dark"> |
| Account security, SSO linked | n/a (new) | <img src="img/after-account-security-sso-linked-390-dark.png" width="400" alt="After: account-security-sso-linked-390-dark"> |
| Account security, SSO linked, address now outside the SSO domains | n/a (new) | <img src="img/after-account-security-sso-linked-outside-domain-390-dark.png" width="400" alt="After: account-security-sso-linked-outside-domain-390-dark"> |

The exact words are asserted by the browser suites (`test/sign-in-v2.browser.py`, `test/applications.browser.py`, `test/account.browser.py`); the frames show the state.
