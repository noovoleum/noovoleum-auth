# Company nonprod source foundation — v2

Status: **SOURCE REVIEW CHECKPOINT; NOT LIVE; no GitHub CI execution yet.**
Target: `https://auth.noovoleum.dev`; canonical issuer
`https://auth.noovoleum.dev/api/auth`; exact company IdP callback
`https://auth.noovoleum.dev/api/auth/callback/authentik`.
Nothing in this source work changes a database, IdP, DNS, deployed runtime or infra repository.

## CI and image interface

`.github/workflows/ci.yml` (**CI**) runs for pull requests, `workflow_call`, and
manual `workflow_dispatch` (re-fire a stalled gate without a no-op push; its
runs do NOT populate the PR checks section — read them via the workflow-runs
API for the head SHA);
it contains the consumers, server-web, server-proofs, e2e, container and hygiene jobs.
`.github/workflows/deploy-dev.yml` (**Deploy dev**) runs on main pushes or a
manual dispatch from main, calls CI, publishes the arm64 ECR image and updates
nonprod GitOps. `.github/workflows/deploy-prod.yml` (**Deploy prod**) is a manual,
disabled placeholder until a production target exists. SDK/UI publish workflows
reuse CI. No source dev branch or promotion is authorized.

Check names on pull requests (workflow `CI`, no prefix): `consumers`, `server-web`,
`server-proofs (18, platform-staff)`, `server-proofs (18, rest)`, `e2e`, `container (arm64)`, `hygiene`.
`e2e` drives the owner journeys in Chromium against the built server and a seeded PostgreSQL 18 (`e2e/`).
The `server-proofs (18, step-up)` shard does not run on pull requests. It runs wherever `CI` is
called outside one: `Deploy dev` on `main`, and the SDK and UI tag publishes (`publish.yml`,
`publish-ui.yml`, whose `npm` jobs wait on that verification). `Deploy dev` jobs: `ci / <job>`
for each of those and of `server-proofs (18, step-up)`, then `publish`, `sync-nonprod`.

On main, `Deploy dev` runs CI before `publish` and `sync-nonprod`.

A pull request that changes only UI files, browser tests, designs or mockups skips `server-proofs`; the `hygiene`
job decides, and the exact list is in `ci.yml`. Every run outside a pull request runs all of them, so `main` never
deploys without them.

All CI gates preserve their existing job steps and deadlines. TS and Go package
suites, Go static checks, server proofs and native arm64 container acceptance
remain mandatory. The container gate uses disposable PostgreSQL 18; it does not
prove an RDS restore or memory/capacity safety. On main pushes, Deploy dev tags
the ECR image with the full commit SHA and reads its digest back before updating
the nonprod GitOps values. It does not create a release tag. The production
workflow validates the requested main SHA and image tag, but its promotion job
is disabled until a target is provisioned.

## Federation: implemented refusal and unresolved decisions

Pinned source traced: Better Auth **1.7.15**, `dist/api/routes/account.mjs`,
`dist/api/routes/callback.mjs`, `dist/oauth2/link-account.mjs`, and
`dist/api/routes/session.mjs` (npm distribution of the exact manifest version).

- Implemented `account.accountLinking.disableImplicitLinking=true`. Verified
  email-only matches must not merge users, create an account row or issue a
  session. Added upstream-helper regression with accepting policy-off control,
  and a disposable-DB proof comparing actual user/account rows. Not executed yet.
- Explicit `POST /api/auth/link-social` exists. Its `sessionMiddleware` binds
  `{userId,email}` into OAuth state. Callback resolves exact provider+subject,
  preserves existing links and refuses a subject already owned by another user.
- Different-email links are refused unless `allowDifferentEmails=true`.
  **Not enabled or authorized.** Do not repair this by editing owner/account rows.
- `sessionMiddleware` checks validity, not freshness. Exported
  `freshSessionMiddleware` checks session `createdAt` against configured freshAge
  but is not used by `/link-social`; a remembered SSO session is not fresh upstream
  authentication. **No privileged owner link is authorized.**
- Existing `genericOAuth.overrideUserInfo=true` maps to
  `overrideUserInfoOnSignIn`; `handleOAuthUserInfo` updates local email from the
  linked provider even when its subject is already bound. Different providers
  could oscillate canonical email. This behavior is reported, not changed here.
- 2026-12-04, PR #82: the first proposal below is done for the staff IdP.
  `overrideUserInfo` is left at its default (`false`), so a linked sign-in
  rewrites neither name nor address (`test/federation.test.ts`, and a PostgreSQL
  proof that links through `/link-social`). The privileged-link gate below is
  still not built.

Safest minimal proposal for separate approval: preserve canonical local email
(`overrideUserInfo=false`), keep cross-email linking off, and hold privileged
linking until an application-owned gate requires recent existing-owner
authentication plus fresh upstream authorization bound to that exact subject.
Reuse the pinned session-freshness API with an explicit short window; do not
pretend it establishes upstream auth_time. The initiation state must bind owner,
provider and the fresh-auth operation and be revalidated on completion, with
single-use expiry. Confirm the configured provider's supported prompt/max_age
and returned auth_time before implementing that second check. A before-hook
checking only `/link-social` cannot prove callback-time freshness. No invented
middleware, upstream-role import or live mutation is included in this proposal.

Staff scope remains unanswered: broad Noovoleum groups include shared devops and
support.engineering identities. No client creation or staff-access decision was
made by this child.

## Holds and verification boundary

- Parent independent exact-diff review **before** draft PR/push; existing private
  GitHub CI may execute only after that approval. No local builds, TS/Go tests,
  services or containers were run on Terminus.
- Static lane: bounded Python source/provenance checks, actionlint1.7.12,
  gitleaks8.30.1 with checksum-verified archives, shell syntax and whitespace.
  Gitleaks exceptions are limited to deterministic test JWTs and exact hash-only
  historical receipt matches, not global token/key suppression.
- GITHUB_TOKEN push authority for a pre-existing GHCR package is unknown. A first
  push does not prove private visibility. Existing source credentials lack
  `read:packages`; package privacy and authorized target pull remain unverified.
- Runtime plan: pool2 + separate LISTEN1, migration pool1 while runtime quiesced.
  Ordinary RDS capacity74/peak60 leaves11 after3; this is arithmetic planning,
  not memory approval, a restore rehearsal or authorization for RDS writes.
- Nonprod deploy is automatic by owner decision (merge to main = deployed to dev; PR #23): `Deploy dev`
  bumps infra-deploy-nonprod with `PAT_TOKEN` only from `main` pushes or a `main` dispatch, with no
  reviewer gate. Production stays manual (`Deploy prod`, `environment: production`) and is not provisioned.
- Main merge, tags, SDK/package publication, registry visibility/settings,
  Environment writes, DB/IdP/live runtime changes are not authorized.
- Company-facing personal-domain references are redacted at tip only; history
  was not rewritten. Historical scripts preserve operator-supplied existing
  origins and must not be applied as company configs. Mockups/assets are retained
  without product design changes. UI implementation and dev API/design-board
  delivery remain separate, unapproved scope.
