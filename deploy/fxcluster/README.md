# Historical private development deployment — not the company target

This is a historical receipt, not current company deployment guidance. The company target `https://auth.noovoleum.dev` is NOT LIVE. Do not apply these manifests or change the existing private issuer, secrets or callback from these redacted examples. Terminus is editing/control only; fxbuilder/fxcompute are suspended.

## Running
- Namespace: noov-auth-dev; auth, mock BFF and Postgres.
- Historical URL redacted for company-facing privacy; existing issuer/secrets/client registrations must remain unchanged.
- Image: `docker.io/library/noovoleum-auth@sha256:7397baa02b89460db47c60b88f814a794048f1bfebf27c26cfa105b050ee06ac` (local alias `dev-engine-0dcf9e1`). Both auth/mock Ready, zero restarts at acceptance.
- Source: SHIP-reviewed128-input manifest `0dcf9e1e346deec67b5beca19f433f1457bc6104ba4b2d210defe52a9b6f445c`; development snapshot, NOT stable release.
- Linux Bun1.4 frozen install/typecheck/full build in bounded k3s Job. OCI built on fxk3s-01 from existing pinned Node24 Debian base plus pinned Node24.21.0 binary and hashed Linux JS/web bundles; no Mac native dependencies, Docker socket, privileged builder or fxbuilder execution. App pods pinned to fxk3s-01; import on all nodes/remove selector only with HA approval.
- Postgres17 and existing2Gi ceph-rbd PVC unchanged. Quiesced fresh dump restored/migrated in owned clone before rollout; clone removed. Users5/orgs3/clients4/keys1 preserved, apps4→5 solely migration-owned auth catalog (no client). Exact Zitadel-linked owner/platform_owner and explicit existing *:* ceiling preserved.
- Secrets auth-env/postgres-env provisioned privately. DATABASE_URL uses postgres:5432; AUTH_INTERNAL=http://auth:3998. Never commit credentials.
- Dev-only ALLOW_DB_OWNER=1 inherited; migrations on boot. Not production approval.
- Requests per component 50m CPU/128Mi; limits 512Mi memory. Caps, not measured usage.

## Federated testing
Historical private issuer redacted; configured with `ZITADEL_ISSUER`, `ZITADEL_CLIENT_ID`, `ZITADEL_CLIENT_SECRET` in auth-env. Exact callback: `$PUBLIC_URL/api/auth/callback/zitadel` (operator-supplied existing URL, not the company target). Existing staff SSO button uses `/api/auth/sign-in/social` (the pinned provider no longer has `/sign-in/oauth2`). PKCE/state/nonce required; verified-email gate retained; no imported roles or automatic org memberships. New identities receive no app access. Password login remains available. The historical initiation checker now requires explicit `PUBLIC_URL`, `FEDERATION_PROVIDER` and `FEDERATION_AUTHORIZE_URL`; it does not infer a live target. Run it only with operator-approved existing settings; actual login completion uses the user's own Zitadel session. No Google/GitHub IdPs are configured in Zitadel yet.

## Routing and verification
fxk3s-public Cloudflare tunnel: /apps prefix -> mock.noov-auth-dev.svc.cluster.local:4001; catch-all -> auth.noov-auth-dev.svc.cluster.local:3998. DNS moved from Terminus to this tunnel; existing Access configuration preserved.

Verified: all 3 pods Ready, zero restarts; public console/apps/health HTTP200; canonical discovery; actual staff password login and session cookie; unauthenticated org endpoints HTTP401. Source writers stopped before dump; pg_restore succeeded. Old Terminus services disabled/stopped, DB container stopped with restart policy no; no listeners on 3998/4001/55440. Old DB volume and private scratch noov-migration/source.dump retained for rollback, not deleted. Move backup into scheduled cluster backup policy before anything beyond development.

## Updates
Use approved Mac/k3s compute; fxbuilder HOLD remains. Recheck source freeze/review, build Linux artifacts, retain OCI config+manifest digests, import immutable digest on selected node. Do NOT blanket apply this historical full resources list: preserve live secrets/env/PVC/services/routes and patch only owned deployment image/source annotations. Quiesce auth/mock for fresh dump, prove restore on exact owned clone, stage additive migration and compare identity/grant/key records before live rollout. Retain private rollback replica/specs and dump; rollback images only on failure, never destructively restore live DB without a separate safe plan.

Current receipt: `contract/review/ENGINE-DEPLOYMENT.md`. Cluster private backup: `fxk3s-01:~/noov-auth-engine-0dcf9e1/pre-engine-quiesced.dump` (SHA256 e8aea292f86927a2b5e57e7d9c94f8395fec0275a23b3e47662631556866ff16), exact rollback specs beside it. No secret output. Current checks: public health/meta/catalog/discovery, Zitadel initiation with exact callback+PKCE/state/nonce, wrong password refusal, existing explicit staff test password/OIDC+PKCE, shipping SDK current snapshot and signed invalidation refill, test identity platform403 and signout. Interactive real-owner login and new engine management UI remain unverified/unimplemented. Station/pricing approval deferrals unchanged; no registry pin/network broadening. Never start development services on Terminus.
