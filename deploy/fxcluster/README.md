# fxcluster development deployment

All development runtimes belong on fxcluster/fxk3s, never Terminus. Terminus is editing/control only; fxbuilder is build/test only.

## Running
- Namespace: noov-auth-dev; auth, mock BFF and Postgres.
- URL: https://noov-auth.entelechia.cloud ; existing issuer/secrets/client registrations preserved.
- Image: noovoleum-auth:dev-zitadel-2 (as pinned in resources.json).
- Source: merged conformance 17f5840 plus critical-claim refusal fix and Zitadel federation; development snapshot, NOT a stable release.
- Image built on fxbuilder, imported into fxk3s-01 containerd. App pods pinned to that node; import on all nodes/remove selector when HA is required.
- Postgres: postgres:17-alpine with 2Gi explicit ceph-rbd PVC. Restored counts match source: 4 users, 3 orgs, 4 clients.
- Secrets auth-env/postgres-env provisioned privately. DATABASE_URL uses postgres:5432; AUTH_INTERNAL=http://auth:3998. Never commit credentials.
- Dev-only ALLOW_DB_OWNER=1 inherited; migrations on boot. Not production approval.
- Requests per component 50m CPU/128Mi; limits 512Mi memory. Caps, not measured usage.

## Federated testing
Zitadel issuer `https://auth.entelechia.cloud`, configured with `ZITADEL_ISSUER`, `ZITADEL_CLIENT_ID`, `ZITADEL_CLIENT_SECRET` in auth-env. Exact callback: `https://noov-auth.entelechia.cloud/api/auth/callback/zitadel`. Existing staff SSO button uses `/api/auth/sign-in/social` (the pinned provider no longer has `/sign-in/oauth2`). PKCE/state/nonce required; verified-email gate retained; no imported roles or automatic org memberships. New identities receive no app access. Password login remains available. Run `python3 deploy/fxcluster/check-federation.py` to check initiation; actual login completion uses the user's own Zitadel session. Google/GitHub social login is out of scope by decision; Zitadel itself is the federated provider.

## Routing and verification
fxk3s-public Cloudflare tunnel: /apps prefix -> mock.noov-auth-dev.svc.cluster.local:4001; catch-all -> auth.noov-auth-dev.svc.cluster.local:3998. DNS moved from Terminus to this tunnel; existing Access configuration preserved.

Verified: all 3 pods Ready, zero restarts; public console/apps/health HTTP200; canonical discovery; actual staff password login and session cookie; unauthenticated org endpoints HTTP401. Source writers stopped before dump; pg_restore succeeded. Old Terminus services disabled/stopped, DB container stopped with restart policy no; no listeners on 3998/4001/55440. Old DB volume and private scratch noov-migration/source.dump retained for rollback, not deleted. Move backup into scheduled cluster backup policy before anything beyond development.

## Updates
Build on fxbuilder, import immutable versioned image into selected cluster node, provision secrets privately, apply resources.json through fxk3s-01 sudo k3s kubectl. Verify image identity and public authenticated/refusal paths. Never start a development service on Terminus.
