# Company nonprod source foundation — v2

Status: **SOURCE REVIEW CHECKPOINT; NOT LIVE; no GitHub CI execution yet.**
Target: `https://auth.noovoleum.dev`; canonical issuer
`https://auth.noovoleum.dev/api/auth`; exact company IdP callback
`https://auth.noovoleum.dev/api/auth/callback/authentik`.
Nothing in this source work changes a database, IdP, DNS, deployed runtime or infra repository.

## CI and image interface

`.github/workflows/contract.yml` (**Consumer contract**) runs for pull requests,
main pushes and `workflow_call`. `.github/workflows/image.yml` (**Nonprod image**)
runs only for dev pushes, calls that same gate at the calling SHA, then publishes
only on its explicit success. No source dev branch or promotion is authorized.
The existing SDK-tag `publish.yml` is unchanged; do not create SDK tags.

Prescribed image-run Jobs API names (NOT observed; confirm against the first real
image-run jobs API before relying on them):

- `verify / consumers`
- `verify / server-web`
- `verify / server-proofs (16, step-up)`
- `verify / server-proofs (16, rest)`
- `verify / server-proofs (18, step-up)`
- `verify / server-proofs (18, rest)`
- `verify / container (arm64)`
- `verify / hygiene`
- `image`

All gates are mandatory, with existing deadlines preserved. TS full-package
execution includes engine tests; Go full/vet/race remains mandatory. The live Go
proof is separately run against the disposable server; it is precompiled before
that case's unchanged deadline. Mocked LISTEN tests run in a separate Bun process
so their `pg` mock cannot contaminate DB proofs. Generator hashes are captured
before dependency setup or any generator invocation. Proof launch itself reads
`PROOFS_PG_IMAGE`; its matrix uses PostgreSQL 16 and 18, fail-fast false.
Clean PG18 compatibility does **not** prove an RDS restore or memory/capacity safety.

Native amd64/arm64 container gates build and run image-only CLI migrate, user/org
bootstrap and platform pin against disposable PG18. Runtime uses the separate DML
role, `RUN_MIGRATIONS=0`, `ALLOW_DB_OWNER=0`, pool 2; migration uses pool 1. Gates
check Node24/nonroot/platform, health, web index/Scalar and exact discovery issuer.
The COPY-only target stage receives `dist` from build-platform Bun1.4.4. Both base
images are pinned multiarch index digests, and emitted native `.node` files are
rejected. Native acceptance remains required before claiming portable bundles.

Publication uses plain Docker CLI and the workflow token, only on the image job.
It emits `ghcr.io/noovoleum/noovoleum-auth:sha-<40hex>` only, with exactly two Linux
children (amd64/arm64), no attestations. Children have revision/source/title/
description/commit-created/version labels; index has revision/source annotations.
Readback validates the index, both child labels, and an actual native arm64 pull
by index digest plus Node execution, before uploading the receipt.

Artifact name `image-provenance`, file `image-provenance.json`, exact schema:

```json
{
  "schema": 1,
  "repository": "noovoleum/noovoleum-auth",
  "workflow": ".github/workflows/image.yml",
  "event": "push",
  "source_ref": "refs/heads/dev",
  "source_sha": "<40 lowercase hex>",
  "image": "ghcr.io/noovoleum/noovoleum-auth",
  "image_digest": "sha256:<64 lowercase hex>",
  "platforms": ["linux/amd64", "linux/arm64"],
  "ci_run_id": "<run id>",
  "image_run_id": "<same run id>",
  "run_attempt": "<current attempt>"
}
```

`upload-artifact` uses `overwrite: true` and `if-no-files-found: error`: a successful
rerun replaces the old artifact. If a rerun fails before upload, an older artifact
may still exist. Consumers MUST require the run's current successful attempt,
matching receipt `run_attempt`, successful full job set and exact source SHA;
never certify a stale artifact or merely download by run ID/name. No cross-repo
credential, dispatch or source write to infra exists.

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
- Protected auth-gitops Environment/main restriction/human reviewers and two
  separately approved credentials remain parent-owned gates. No infra changes.
- Main merge, tags, SDK/package publication, registry visibility/settings,
  Environment writes, DB/IdP/live runtime changes are not authorized.
- Company-facing personal-domain references are redacted at tip only; history
  was not rewritten. Historical scripts preserve operator-supplied existing
  origins and must not be applied as company configs. Mockups/assets are retained
  without product design changes. UI implementation and dev API/design-board
  delivery remain separate, unapproved scope.
