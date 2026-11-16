# Engine deployment coordinator receipt

Historical status (not a current live recheck or company deployment): **DEPLOYED AND VERIFIED — development only**, following explicit ownership transfer to the same implementation writer. Exact E01–E03 review is **SHIP**; no runtime source edits made during deployment. Historical preparation receipt is retained below.

## Current development rollout

- Historical private URL, apps URL and canonical issuer redacted for company-facing privacy. No runtime DNS/exposure/issuer/Zitadel callback changes were made by this source redaction. The planned company target `https://auth.noovoleum.dev` is NOT LIVE.
- Source manifest128 SHA256 **0dcf9e1e346deec67b5beca19f433f1457bc6104ba4b2d210defe52a9b6f445c**, all inputs rechecked unchanged after rollout. Closure `ENGINE-E01-E03-CLOSURE.md` SHIP. Prior fresh gates64/0/820, TS276/0, Go/race, vectors254/94, mutations21 and full builds remain bound to exact source.
- Immutable deployed image **docker.io/library/noovoleum-auth@sha256:7397baa02b89460db47c60b88f814a794048f1bfebf27c26cfa105b050ee06ac**, local alias `dev-engine-0dcf9e1`. Config digest `sha256:f1d78795cddec59e31534ba0ffda0792822d915231debedc6bd9e33c08d8bb20`. Old polling e50623b was NOT promoted.
- Auth pod `auth-79b8b466bb-h8dhq`, mock pod `mock-69d4fc8545-b2kbj`: Ready1/1, zero restarts, exact immutable imageID above, source-manifest/image annotations read back. Actual Node **24.21.0**. Existing postgres pod/PVC unchanged. Same secrets/envFrom/routes/node selector, only auth/mock replica/image/source annotation patches; no blanket manifest apply.

### Linux build / artifact provenance

Frozen source archive extracted and all128 hashes checked inside bounded nonroot k3s build Job `noov-auth-build-e2c3f8e72683/build`, UID namespace `56e12beb-347c-4487-a5bd-ba590bf2b138`, node fxk3s-01. Bun1.4 frozen Linux install, typecheck and full web/server/CLI/demo build each exit0; `LINUX_BUILD_PASS128`. Linux dist archive SHA256 **d1df4537fbd546eaeebf215a5bf7464905591be05e382d3cbef7e876450d79f8**;18 output file hashes recorded. No Mac architecture-native deps copied.

Existing containerd tooling supports OCI export/import. Assembled OCI on approved fxk3s-01 using existing Linux/amd64 Node base manifest **sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4**, then overlaid official Node24.21.0 binary archive SHA256 **6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff** (same archive as verified gate) and hashed Linux bundles. Runtime user1000, workdir/app; no privileged builder/hostPath/docker socket/new platform. Base had Node24.22.2, explicitly replaced binary+NODE_VERSION with pinned24.21.0, confirmed in running container. OCI archive SHA256 **6e40ad5022dc3e94e65691e5321af022b22efe163873706b72268a4073157fed**. Imported immutable digest through `sudo -n k3s ctr images import --platform linux/amd64`; tag+digest reference retained on node.

Live readback matches built server SHA256 `0dde9117645f930a0aa98035a4271ca5dc912a204d2c0cad9023497781812dab`, CLI `507207df9e161d9308cdf64609c5867c3b83c64f3c293992b87a3c3c1edadb80`, mock `48aa8c33214fde90e501b7f2eaa6b9473d94641e0c049a2b44eb977c483df98c`. Full image/dist hashes: `/home/rpw/.hermes/cache/scratch/auth-deploy-image-receipt.json`; retained remote image archive/artifacts `fxk3s-01:~/noov-auth-engine-0dcf9e1/`.

Build/collection distinction: build phases all0 and artifacts collected/hash-verified/imported. The container's subsequent480-second artifact-retention hold expired before explicit release (terminal exit1), NOT a successful Job claim. Retained logs/status record this; final running artifacts independently match. Exact namespace deleted only after terminal exit/log collection/UID check, readback absent; owner-labelled pods0. No shared service cleanup, fxbuilder HOLD unchanged.

### Backup, restore, migration and identity preservation

Fresh current preflight: dev-zitadel-2 auth/mock Ready, PG17 existing2Gi ceph-rbd PVC, users5/orgs3/clients4/apps4/keys1, no acl_revision. Exact local user `TK3vDAAO2KOhNCeMu2B5oakp9XlPIXVP`, Zitadel subject `383437416599388195`, member `platform_owner` in pinned platform org `B2wjqch2WDY834ExHUxa3svwNIKMGI1Z`; existing explicit ceiling `*:*`. No missing ceiling/bootstrap lockout, no widening or global-role promotion.

Scaled auth/mock0, waited actual application pods absent, then `pg_dump -U postgres -d postgres -Fc`. Fresh private dump **86,614 bytes**, SHA256 **e8aea292f86927a2b5e57e7d9c94f8395fec0275a23b3e47662631556866ff16**, retained **fxk3s-01:~/noov-auth-engine-0dcf9e1/pre-engine-quiesced.dump**. Private original replica/image specs and config captured alongside (`rollback.private.json`, `auth-env.private.json`); credentials never printed.

Actually created owned clone `noov_engine_stage_552317ee6f52`, `pg_restore --no-owner --exit-on-error`, exact pre-migration counts matched5/3/4/4/1. Ran immutable candidate against clone using existing secret with DATABASE_URL overridden only to clone; readiness200. Additive migration creates revision/feed/templates and system `auth` app catalog19 permissions (no client): expected apps4→5. Exact canonical full-row table hashes compared live-pre to migrated clone for user/account/member/org/dynamic roles/ceilings/signing_key/OAuth clients/client-resource links, all equal. No owner credential/key/provider/grant changes. Stage pod deleted before dropping only exact clone; absence verified.

Patched only owned auth/mock image/source annotations and restored saved replicas1. Live migration Ready; final users5/orgs3/clients4/apps5/keys1, auth catalog19, revision28 at final sample, clone DB0. Exact owner link/platform_owner/explicit ceiling preserved. Development `ALLOW_DB_OWNER=1`/RUN_MIGRATIONS1 inherited unchanged; not production approval.

### Actual public / authenticated checks

Final smoke exit0, **19 explicit PASS checks**, public browser User-Agent (edge otherwise may403): health/meta/app catalog200, unauth engine apps/changes401, discovery exact issuer, Zitadel exact callback+PKCE S256/state/nonce. Standalone durable federation script also exit0. Wrong test password401; existing explicit `staff@agrinas.test` password login+real code/PKCE exchange succeeds. No real user impersonation or platform grant.

Shipping TS SDK bundled from frozen source for smoke (SHA256 `0db30dc9dd690190ff9709ddd7722367d0b5c479868f80939aa5e3f09655db1c`): current nexus snapshot allows existing `nexus:box:command`, subsequent request cache hit. Authenticated bounded changes read waits; attributed change shortens ONLY freshly created staff test session expiry by1s, commit wakes invalidation, next SDK authorization refills (counter1→2), still correct current allow. Existing signed-feed validation executes in shipping SDK. Cookie engine apps returns403 for test user, no platform authority. Signout200; all3 task-created test sessions read back absent,3 attributed test audit records retained. No membership/role/partner station/pricing edits. Task CLI files removed from pod, no task process left.

Initial smoke incorrectly used session updatedAt no-op, which intentionally does NOT invalidate; assertion failure retained, harness corrected to actual owned test-session expiry change (no runtime edit). A later harness stdin keepalive prevented exit after successful assertions; explicit task CLI exit fixed; final full smoke exit0. No production failure relabeled green. Logs `/home/rpw/.hermes/cache/scratch/auth-deploy-smoke-final.log`, baseline failures retained separately.

### Rollback / gaps / ownership

Rollback target both auth/mock **noovoleum-auth:dev-zitadel-2**, original replicas1; private exact specs retained. On failure patch only those owned deployments back and verify Ready; do NOT destructively restore DB. Migration additive and old rows preserved; fresh retained dump requires a separate safe restore plan before any destructive DB rollback. No rollback needed.

Interactive real-owner Zitadel login/console remains separately UNVERIFIED; no new engine onboarding/template management UI built, do not claim it. Native backchannel preserved by gates, not a real-owner live logout test. Business approvals/pricing/UI deferrals unchanged; operator registry pins mandatory, no network broadening. Stable release/publish/production cutover NOT authorized or performed. Parent coordinator independently read back the deployed effect with `auth-parent-live-verify.py`: auth/mock exact immutable digest above, all three pods Ready with zero restarts; database counts5/3/4/5/1, revision/template schema present and exact provider-linked platform owner preserved; public health/meta/apps200 and unauthenticated engine apps/changes401. All128 source hashes still match. Terminal marker `PARENT_LIVE_READBACK_PASS`. Authenticated19-check smoke remains the deployment owner's separate executed receipt, not a claim of parent-interactive real-owner acceptance.

Reproducible exact deployment scripts and artifact hashes are retained under `/home/rpw/.hermes/cache/scratch/auth-deploy-*`; durable desired image/annotations updated in deploy/fxcluster/resources.json and README. Existing historical script uses obsolete full apply guidance: current README explicitly prohibits blanket applying old resource list over live ownership.

## Historical prepared baseline (not current live)


## Verified inputs and gates

Parent independently recomputed all 59 hashes in `engine-logs/inputs.json`: zero differences from local source. Manifest SHA-256: `e50623b01d3cd5b413f6801a5020e826c26aebc80058eccf48c9a1dbfcd761e8`. Parsed retained `resume2.log`: 62 server checks / 0 failures / 485 assertions; 271 TS checks / 0 failures / 356 assertions; 21 behavioral mutations killed; `INPUTS_UNCHANGED 59`, `ENGINE_GATE_PASS`, `FINAL_EXIT_0`. Full writer receipt remains in `../ENGINE-IMPLEMENTATION.md`.

Built on fxbuilder from the verified workspace, with all 59 source hashes rechecked before Docker build:
- Candidate image: `noovoleum-auth:dev-engine-e50623b`
- Docker image ID: `sha256:78e571186b3ad795566972013f1cc4361d6340c3ab4ab8be977f8e8f830b5e02`
- Build completed `IMAGE_PREPARATION_PASS`, exit 0.
- Image archive transferred to fxk3s-01 and imported into containerd. Exact candidate tag read back from `k3s ctr images ls --quiet`; auth/mock deployment images independently remain `dev-zitadel-2`. Candidate is **not deployed**. Source image ID is not a registry manifest digest or live pod digest.

## Existing fxcluster baseline and rollback preparation

Read back namespace `noov-auth-dev`: auth/mock remain on `noovoleum-auth:dev-zitadel-2`, PostgreSQL on `postgres:17-alpine`; all three deployments had one Ready replica. Existing database: 5 users, 3 orgs, 4 clients, 4 apps; `acl_revision` absent (engine migration not applied).

Private custom-format pg_dump retained on fxk3s-01 at `~/noov-auth-backups/pre-engine-20261109.dump`. Verified `pg_restore --list`, then actually restored into disposable `noov_engine_restore_20261109`; restored counts were 5/3/4/4, matching baseline. Dropped only that owned rehearsal DB after success. No live database data or application deployment changed.

Public baseline with browser User-Agent: `/healthz` 200, `/v1/meta` 200, `/v1/engine/apps` 404. Default Python User-Agent got edge 403; do not mislabel that as application health failure.

## Required before claiming delivery

- Original independent architecture review completed **REVISE** in `ENGINE-ARCHITECTURE-REVIEW.md` against changing baseline `de9220c5`, not the pending wakeup implementation. Findings F-01 (legacy console/admin authority), F-02 (audience validation/conflicts), F-03 (repeated authorization queries), and low/info F-04..F-12 were delivered to the original sole implementation owner for explicit disposition and regression vectors V-A..V-H. The report headline counts two Medium findings but labels F-01/F-02/F-03 Medium; use individual finding IDs rather than that inconsistent total. Wakeup D-01..D-07 still require exact-candidate delta review after the writer freezes. No reviewed-safe deployment is claimed.
- Close the product requirement gap: signed five-second polling is implemented; server-initiated push delivery is not. Finite cache freshness and polling cannot be described as pushed OIDC/CAEP changes.
- Multi-replica/partition and sustained load evidence, then fresh complete gate if implementation changes.
- Safe existing-DB migration, cluster image identity/readiness, public federation/session/refusal and engine/SDK verification, preserving existing users, issuer, keys and grants.
- UI acceptance remains separate; no new management UI has been implemented or approved.
- Partner station/pricing mutations remain restricted. Separate business approvals and pricing resolution are not provided by this authorization engine.

No commits, push, tags, package publication or production cutover performed.
