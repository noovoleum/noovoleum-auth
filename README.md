# PR #59 — critical-action confirmation and authenticator setup

Before: `72cac193e1e916129a42eba56fe96f78eacca5b2` UI. After: `1df70bb7a7f4875792f2a8504d9897802da8843b` UI. All fixtures are synthetic. The old UI has no email or automatic recovery screens; the before column shows what the old UI offered at that point, not a simulated old email workflow. The old stale-setup error is captured after the same HTTP refusal.

## 1440px · light

| State | Before | After |
|---|---|---|
| Critical action — initial prompt | <img src="img/before-step-up-authenticator-1440-light.png" width="400" alt="Before: Critical action — initial prompt"> | <img src="img/after-step-up-authenticator-1440-light.png" width="400" alt="After: Critical action — initial prompt"> |
| Incorrect confirmation | <img src="img/before-step-up-authenticator-wrong-1440-light.png" width="400" alt="Before: Incorrect confirmation"> | <img src="img/after-step-up-authenticator-wrong-1440-light.png" width="400" alt="After: Incorrect confirmation"> |
| Choose email, before sending | <img src="img/before-step-up-authenticator-1440-light.png" width="400" alt="Before: Choose email, before sending"> | <img src="img/after-step-up-email-before-send-1440-light.png" width="400" alt="After: Choose email, before sending"> |
| Email sent | <img src="img/before-step-up-authenticator-1440-light.png" width="400" alt="Before: Email sent"> | <img src="img/after-step-up-email-1440-light.png" width="400" alt="After: Email sent"> |
| Email-only account | <img src="img/before-step-up-authenticator-1440-light.png" width="400" alt="Before: Email-only account"> | <img src="img/after-step-up-email-only-1440-light.png" width="400" alt="After: Email-only account"> |
| No eligible method | <img src="img/before-step-up-authenticator-1440-light.png" width="400" alt="Before: No eligible method"> | <img src="img/after-step-up-unavailable-1440-light.png" width="400" alt="After: No eligible method"> |
| Passwordless authenticator setup | <img src="img/before-account-security-no-password-1440-light.png" width="400" alt="Before: Passwordless authenticator setup"> | <img src="img/after-account-security-no-password-1440-light.png" width="400" alt="After: Passwordless authenticator setup"> |
| Setup email sent | <img src="img/before-account-security-no-password-1440-light.png" width="400" alt="Before: Setup email sent"> | <img src="img/after-account-security-enrol-sent-1440-light.png" width="400" alt="After: Setup email sent"> |
| Stale setup replaced | <img src="img/before-account-security-password-again-1440-light.png" width="400" alt="Before: Stale setup replaced"> | <img src="img/after-account-security-setup-restarted-1440-light.png" width="400" alt="After: Stale setup replaced"> |
| Too many authenticator tries | <img src="img/before-account-security-unconfirmed-1440-light.png" width="400" alt="Before: Too many authenticator tries"> | <img src="img/after-account-security-enrol-totp-limit-1440-light.png" width="400" alt="After: Too many authenticator tries"> |
| Authenticator already set up | <img src="img/before-account-security-1440-light.png" width="400" alt="Before: Authenticator already set up"> | <img src="img/after-account-security-already-set-up-1440-light.png" width="400" alt="After: Authenticator already set up"> |
| Persistent setup mismatch | <img src="img/before-account-security-password-again-1440-light.png" width="400" alt="Before: Persistent setup mismatch"> | <img src="img/after-account-security-contact-support-1440-light.png" width="400" alt="After: Persistent setup mismatch"> |
| Stale setup on a password account | <img src="img/before-account-security-password-again-1440-light.png" width="400" alt="Before: Stale setup on a password account"> | <img src="img/after-account-security-password-again-1440-light.png" width="400" alt="After: Stale setup on a password account"> |
| Email availability loading | <img src="img/before-account-security-no-password-1440-light.png" width="400" alt="Before: Email availability loading"> | <img src="img/after-account-security-meta-pending-1440-light.png" width="400" alt="After: Email availability loading"> |
| Email availability failed | <img src="img/before-account-security-no-password-1440-light.png" width="400" alt="Before: Email availability failed"> | <img src="img/after-account-security-meta-retry-1440-light.png" width="400" alt="After: Email availability failed"> |

## 390px · light

| State | Before | After |
|---|---|---|
| Critical action — initial prompt | <img src="img/before-step-up-authenticator-390-light.png" width="400" alt="Before: Critical action — initial prompt"> | <img src="img/after-step-up-authenticator-390-light.png" width="400" alt="After: Critical action — initial prompt"> |
| Incorrect confirmation | <img src="img/before-step-up-authenticator-wrong-390-light.png" width="400" alt="Before: Incorrect confirmation"> | <img src="img/after-step-up-authenticator-wrong-390-light.png" width="400" alt="After: Incorrect confirmation"> |
| Choose email, before sending | <img src="img/before-step-up-authenticator-390-light.png" width="400" alt="Before: Choose email, before sending"> | <img src="img/after-step-up-email-before-send-390-light.png" width="400" alt="After: Choose email, before sending"> |
| Email sent | <img src="img/before-step-up-authenticator-390-light.png" width="400" alt="Before: Email sent"> | <img src="img/after-step-up-email-390-light.png" width="400" alt="After: Email sent"> |
| Email-only account | <img src="img/before-step-up-authenticator-390-light.png" width="400" alt="Before: Email-only account"> | <img src="img/after-step-up-email-only-390-light.png" width="400" alt="After: Email-only account"> |
| No eligible method | <img src="img/before-step-up-authenticator-390-light.png" width="400" alt="Before: No eligible method"> | <img src="img/after-step-up-unavailable-390-light.png" width="400" alt="After: No eligible method"> |
| Passwordless authenticator setup | <img src="img/before-account-security-no-password-390-light.png" width="400" alt="Before: Passwordless authenticator setup"> | <img src="img/after-account-security-no-password-390-light.png" width="400" alt="After: Passwordless authenticator setup"> |
| Setup email sent | <img src="img/before-account-security-no-password-390-light.png" width="400" alt="Before: Setup email sent"> | <img src="img/after-account-security-enrol-sent-390-light.png" width="400" alt="After: Setup email sent"> |
| Stale setup replaced | <img src="img/before-account-security-password-again-390-light.png" width="400" alt="Before: Stale setup replaced"> | <img src="img/after-account-security-setup-restarted-390-light.png" width="400" alt="After: Stale setup replaced"> |
| Too many authenticator tries | <img src="img/before-account-security-unconfirmed-390-light.png" width="400" alt="Before: Too many authenticator tries"> | <img src="img/after-account-security-enrol-totp-limit-390-light.png" width="400" alt="After: Too many authenticator tries"> |
| Authenticator already set up | <img src="img/before-account-security-390-light.png" width="400" alt="Before: Authenticator already set up"> | <img src="img/after-account-security-already-set-up-390-light.png" width="400" alt="After: Authenticator already set up"> |
| Persistent setup mismatch | <img src="img/before-account-security-password-again-390-light.png" width="400" alt="Before: Persistent setup mismatch"> | <img src="img/after-account-security-contact-support-390-light.png" width="400" alt="After: Persistent setup mismatch"> |
| Stale setup on a password account | <img src="img/before-account-security-password-again-390-light.png" width="400" alt="Before: Stale setup on a password account"> | <img src="img/after-account-security-password-again-390-light.png" width="400" alt="After: Stale setup on a password account"> |
| Email availability loading | <img src="img/before-account-security-no-password-390-light.png" width="400" alt="Before: Email availability loading"> | <img src="img/after-account-security-meta-pending-390-light.png" width="400" alt="After: Email availability loading"> |
| Email availability failed | <img src="img/before-account-security-no-password-390-light.png" width="400" alt="Before: Email availability failed"> | <img src="img/after-account-security-meta-retry-390-light.png" width="400" alt="After: Email availability failed"> |

## 1440px · dark

| State | Before | After |
|---|---|---|
| Critical action — initial prompt | <img src="img/before-step-up-authenticator-1440-dark.png" width="400" alt="Before: Critical action — initial prompt"> | <img src="img/after-step-up-authenticator-1440-dark.png" width="400" alt="After: Critical action — initial prompt"> |
| Incorrect confirmation | <img src="img/before-step-up-authenticator-wrong-1440-dark.png" width="400" alt="Before: Incorrect confirmation"> | <img src="img/after-step-up-authenticator-wrong-1440-dark.png" width="400" alt="After: Incorrect confirmation"> |
| Choose email, before sending | <img src="img/before-step-up-authenticator-1440-dark.png" width="400" alt="Before: Choose email, before sending"> | <img src="img/after-step-up-email-before-send-1440-dark.png" width="400" alt="After: Choose email, before sending"> |
| Email sent | <img src="img/before-step-up-authenticator-1440-dark.png" width="400" alt="Before: Email sent"> | <img src="img/after-step-up-email-1440-dark.png" width="400" alt="After: Email sent"> |
| Email-only account | <img src="img/before-step-up-authenticator-1440-dark.png" width="400" alt="Before: Email-only account"> | <img src="img/after-step-up-email-only-1440-dark.png" width="400" alt="After: Email-only account"> |
| No eligible method | <img src="img/before-step-up-authenticator-1440-dark.png" width="400" alt="Before: No eligible method"> | <img src="img/after-step-up-unavailable-1440-dark.png" width="400" alt="After: No eligible method"> |
| Passwordless authenticator setup | <img src="img/before-account-security-no-password-1440-dark.png" width="400" alt="Before: Passwordless authenticator setup"> | <img src="img/after-account-security-no-password-1440-dark.png" width="400" alt="After: Passwordless authenticator setup"> |
| Setup email sent | <img src="img/before-account-security-no-password-1440-dark.png" width="400" alt="Before: Setup email sent"> | <img src="img/after-account-security-enrol-sent-1440-dark.png" width="400" alt="After: Setup email sent"> |
| Stale setup replaced | <img src="img/before-account-security-password-again-1440-dark.png" width="400" alt="Before: Stale setup replaced"> | <img src="img/after-account-security-setup-restarted-1440-dark.png" width="400" alt="After: Stale setup replaced"> |
| Too many authenticator tries | <img src="img/before-account-security-unconfirmed-1440-dark.png" width="400" alt="Before: Too many authenticator tries"> | <img src="img/after-account-security-enrol-totp-limit-1440-dark.png" width="400" alt="After: Too many authenticator tries"> |
| Authenticator already set up | <img src="img/before-account-security-1440-dark.png" width="400" alt="Before: Authenticator already set up"> | <img src="img/after-account-security-already-set-up-1440-dark.png" width="400" alt="After: Authenticator already set up"> |
| Persistent setup mismatch | <img src="img/before-account-security-password-again-1440-dark.png" width="400" alt="Before: Persistent setup mismatch"> | <img src="img/after-account-security-contact-support-1440-dark.png" width="400" alt="After: Persistent setup mismatch"> |
| Stale setup on a password account | <img src="img/before-account-security-password-again-1440-dark.png" width="400" alt="Before: Stale setup on a password account"> | <img src="img/after-account-security-password-again-1440-dark.png" width="400" alt="After: Stale setup on a password account"> |
| Email availability loading | <img src="img/before-account-security-no-password-1440-dark.png" width="400" alt="Before: Email availability loading"> | <img src="img/after-account-security-meta-pending-1440-dark.png" width="400" alt="After: Email availability loading"> |
| Email availability failed | <img src="img/before-account-security-no-password-1440-dark.png" width="400" alt="Before: Email availability failed"> | <img src="img/after-account-security-meta-retry-1440-dark.png" width="400" alt="After: Email availability failed"> |

## 390px · dark

| State | Before | After |
|---|---|---|
| Critical action — initial prompt | <img src="img/before-step-up-authenticator-390-dark.png" width="400" alt="Before: Critical action — initial prompt"> | <img src="img/after-step-up-authenticator-390-dark.png" width="400" alt="After: Critical action — initial prompt"> |
| Incorrect confirmation | <img src="img/before-step-up-authenticator-wrong-390-dark.png" width="400" alt="Before: Incorrect confirmation"> | <img src="img/after-step-up-authenticator-wrong-390-dark.png" width="400" alt="After: Incorrect confirmation"> |
| Choose email, before sending | <img src="img/before-step-up-authenticator-390-dark.png" width="400" alt="Before: Choose email, before sending"> | <img src="img/after-step-up-email-before-send-390-dark.png" width="400" alt="After: Choose email, before sending"> |
| Email sent | <img src="img/before-step-up-authenticator-390-dark.png" width="400" alt="Before: Email sent"> | <img src="img/after-step-up-email-390-dark.png" width="400" alt="After: Email sent"> |
| Email-only account | <img src="img/before-step-up-authenticator-390-dark.png" width="400" alt="Before: Email-only account"> | <img src="img/after-step-up-email-only-390-dark.png" width="400" alt="After: Email-only account"> |
| No eligible method | <img src="img/before-step-up-authenticator-390-dark.png" width="400" alt="Before: No eligible method"> | <img src="img/after-step-up-unavailable-390-dark.png" width="400" alt="After: No eligible method"> |
| Passwordless authenticator setup | <img src="img/before-account-security-no-password-390-dark.png" width="400" alt="Before: Passwordless authenticator setup"> | <img src="img/after-account-security-no-password-390-dark.png" width="400" alt="After: Passwordless authenticator setup"> |
| Setup email sent | <img src="img/before-account-security-no-password-390-dark.png" width="400" alt="Before: Setup email sent"> | <img src="img/after-account-security-enrol-sent-390-dark.png" width="400" alt="After: Setup email sent"> |
| Stale setup replaced | <img src="img/before-account-security-password-again-390-dark.png" width="400" alt="Before: Stale setup replaced"> | <img src="img/after-account-security-setup-restarted-390-dark.png" width="400" alt="After: Stale setup replaced"> |
| Too many authenticator tries | <img src="img/before-account-security-unconfirmed-390-dark.png" width="400" alt="Before: Too many authenticator tries"> | <img src="img/after-account-security-enrol-totp-limit-390-dark.png" width="400" alt="After: Too many authenticator tries"> |
| Authenticator already set up | <img src="img/before-account-security-390-dark.png" width="400" alt="Before: Authenticator already set up"> | <img src="img/after-account-security-already-set-up-390-dark.png" width="400" alt="After: Authenticator already set up"> |
| Persistent setup mismatch | <img src="img/before-account-security-password-again-390-dark.png" width="400" alt="Before: Persistent setup mismatch"> | <img src="img/after-account-security-contact-support-390-dark.png" width="400" alt="After: Persistent setup mismatch"> |
| Stale setup on a password account | <img src="img/before-account-security-password-again-390-dark.png" width="400" alt="Before: Stale setup on a password account"> | <img src="img/after-account-security-password-again-390-dark.png" width="400" alt="After: Stale setup on a password account"> |
| Email availability loading | <img src="img/before-account-security-no-password-390-dark.png" width="400" alt="Before: Email availability loading"> | <img src="img/after-account-security-meta-pending-390-dark.png" width="400" alt="After: Email availability loading"> |
| Email availability failed | <img src="img/before-account-security-no-password-390-dark.png" width="400" alt="Before: Email availability failed"> | <img src="img/after-account-security-meta-retry-390-dark.png" width="400" alt="After: Email availability failed"> |
