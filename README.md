# AUTH-34 — audit PII before/after

Fixture-backed screenshots of the same Audit log component from base `4ca0ed8` and the implementation. The fixtures mirror the HTTP proof: an auditor no longer sees the name, and a security reader can still see the audit evidence after the subject's fields are erased. No production data.

| State | View | Before | After |
|---|---|---|---|
| Auditor: name | Desktop light | <img src="img/before/audit-name-1440-light.png"> | <img src="img/after/audit-name-1440-light.png"> |
| Auditor: name | Desktop dark | <img src="img/before/audit-name-1440-dark.png"> | <img src="img/after/audit-name-1440-dark.png"> |
| Auditor: name | Phone light | <img src="img/before/audit-name-390-light.png"> | <img src="img/after/audit-name-390-light.png"> |
| Auditor: name | Phone dark | <img src="img/before/audit-name-390-dark.png"> | <img src="img/after/audit-name-390-dark.png"> |
| Security: erasure | Desktop light | <img src="img/before/audit-erasure-1440-light.png"> | <img src="img/after/audit-erasure-1440-light.png"> |
| Security: erasure | Desktop dark | <img src="img/before/audit-erasure-1440-dark.png"> | <img src="img/after/audit-erasure-1440-dark.png"> |
| Security: erasure | Phone light | <img src="img/before/audit-erasure-390-light.png"> | <img src="img/after/audit-erasure-390-light.png"> |
| Security: erasure | Phone dark | <img src="img/before/audit-erasure-390-dark.png"> | <img src="img/after/audit-erasure-390-dark.png"> |
