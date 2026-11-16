# PR5 review follow-up — source disposition

Baseline: `9ffb7f343a3c3ee8526974c6da489ad0f8200d63`.
The original 206-file reviewed freeze remains historical and is not overwritten.
The parent reports all seven Consumer contract jobs passed in run 43868404134;
that run predates these fixes. No release/deployment/UI approval is inferred.

## Inline roots

| Root | Disposition | Regression / evidence |
|---|---|---|
| 4586025176 | Fix: Go short response/JWT lease projected onto request-start monotonic clock; no unconditional 30-second extension. | `TestAuthorizationLeaseMonotonicBound`: response ceiling 2/5/300 seconds, monotonic component retained. |
| 4586025192 | Fix: authenticated Go cursor-ahead reset adopts lower cursor, evicts grants and invalidates pre-reset fills/floors. Sync-version compare-and-swap rejects every late response from an earlier accepted sync. Old-fill cleanup cannot remove the new generation's fill. | `TestAuthenticatedCursorResetOrdering`: unsigned and non-reset rewinds denied; signed reset, stale fill, lower recovery fill, late higher feed and lower reset. |
| 4586025197 | Equivalent TS fix, preserving the complete signed-envelope issuer/client/app/events/expiry checks. | `authenticated cursor reset drops old grants/floors and rejects late feed/fill responses`. |
| 4586025202 | Fix shared TS request signal: shutdown and ten-second timeout composed with AbortSignal.any. | `watcher request composes shutdown with ten-second timeout`: timeout and shutdown tested independently. |
| 4586025207 | Fix: PG18 readiness explicitly uses TCP loopback, excluding socket-only temporary initialization. | Source-contract assertion plus both native image-only PG18 acceptance jobs. |
| 4586025216 | Fix: one shared input enumerator used before/after; dictionary comparison covers added/removed/modified paths. | Real stdlib snapshot CLI positive and three mutation controls in source-check.py. |
| 4586025225 | Fix explicit disabled state takes precedence over fresh registration. No layout/style redesign. | check.cjs explicit fresh+disabled render. |
| 4586025235 | Fix Enable app carries explicit enabled state and app identity; renderer honors it. | check.cjs follows actual enable link and verifies Disable action/no disabled notice. |
| 4586025244 | Fix parenthesized state conditional preserves stale-action warning alongside error notices. | check.cjs edit/outside-ceiling/version-conflict each with finance_read. |
| 4586025251 | Accepted operational ceiling, not speculative trigger/retention architecture change in this batch. | Trace below; live traffic remains held. |
| 4586025264 | Fix validated redirects atomically update redirectUris, grantTypes, responseTypes and postLogoutRedirectUris in the same transaction. | P16 empty/add/replace redirect checks and invalid-input rollback, both PG versions. |
| 4586025294 | Fix absolute PROOF_TMP from resolve(TMPDIR ?? os.tmpdir()) for CA directory and cross-cwd live fixture. | Source-contract binding checks; real live Go proof remains mandatory. |

## Additional review notes (eight, no inline roots)

1. `server/manifest-error.ts`: LGTM, no action.
2. `server/registry.ts`: LGTM, no action.
3. `server/main.ts:229-230`: traced exact npm `@better-auth/oauth-provider@1.7.15`, `dist/authorize-Cmcf5O5Y.mjs`: `resolveClientRegistrationResources` lines4331–4345 resolves every resource and refuses missing/disabled before persistence; `persistClientRegistration` invokes it at4622 and only then creates links at4683–4693. Resource schema declares a cascading foreign key. Normal provider-managed legacy clients cannot acquire an orphan resource link through that registration path. Existing disabled/missing-resource rejection is intentional fail-closed; do not auto-enable resources or import upstream authority. Arbitrary manually corrupted/historical external DB states still require restore/migration inventory and are not certified by source tracing.
4. `server/auth.ts`: same pinned source, `assertResourcePrivileges`3782–3792 explicitly awaits the hook. Create/list/read/update/delete/link/unlink handlers await that helper at5879/5909/5915/5931/5979/6011/6061. Promise truthiness bypass is refuted. No auth callback change needed.
5. `test/wakeup.test.ts`: full unit loop in contract.yml invokes each file with a separate `bun test "$file"` process; proof job invokes only proofs.test.ts. Mock pg.Client cannot replace real Pool across those processes. No test isolation change required.
6. `container-check.py`: bot correctly withdrew alleged grant gap. cli migrate runs before RUN_MIGRATIONS=0 and grants the login-only DML role. Native acceptance remains required.
7. `check.cjs`: bot correctly withdrew DOM-stub concern. Renderer builds strings; no-op addEventListener does not run init. Added state checks use that same harness, not a browser/UI approval claim.
8. `db-config.test.ts`: bot correctly withdrew cwd concern. Supported per-file test runs at repository root; fresh child inherits it. No cwd refactor required.

## Session feed operating ceiling (4586025251)

The statement trigger takes the global acl_revision lock even for keepalive-only
session updates. The row trigger suppresses feed/revision writes for updatedAt-only
keepalives, but not that lock. Sign-in/sign-out/authority transitions fan out one
row to every bound app, retained indefinitely today. The 200-event response window
is a reset threshold, NOT a retention policy.

Do not delete rows merely older than the latest 200 globally: per-app max revision
is currently derived from acl_change, so pruning must preserve a durable per-app
watermark and detect a cursor falling behind a retained floor before returning a
normal response. A blind retention job could silently drop invalidations. Keep
this explicit ceiling while nonprod/live activation remains held. Before real
traffic, measure revision-row lock wait, session write rate, app fanout and feed
storage; approve a bounded retention/watermark design if needed. Per-app sharding
or moving to row-level lock triggers requires transaction lock-order proof and
is not an incidental review cleanup. No database job or live trigger changed.

## Verification boundary

Local execution is static-only: actionlint, source-contract Python, shell syntax,
secret and whitespace checks. TS/Go/mockup/container acceptance belongs to the
full private GitHub run on the final pushed SHA. No weakened deadlines/assertions,
no delegate, no local builds/services, no image/SDK publication, no dev promotion,
no main merge/tag/settings/credentials/DB/IdP/runtime change.
