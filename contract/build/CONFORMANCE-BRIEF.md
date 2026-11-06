# Build brief: server conformance with contract v1 (R1.8) and the published clients

Worktree: `/home/rpw/noovoleum/.sessions/noovoleum-auth-conformance`, branch `feat/conformance` (from `contract/v1` c2328b1).
PR target: `contract/v1` (PR #1 into `main` stays open; your branch merges into contract/v1).

## Why
CodeRabbit on PR #1 (verified): the server does not yet emit or serve what `clients/ts` / `clients/go` verify, so the
packages reject this server's tokens and their registration flow 404s/400s. Fix the SERVER to the CONTRACT; never weaken
a client or a vector to match the server. If the contract is ambiguous, STOP and write the question to
`contract/review/CONFORMANCE-NOTES.md` (commit + push), do not guess.

## Scope (all from contract/CONTRACT.md R1.8)
1. **Access-token claims (§4.3, §4.3a, §4.4)** via `customAccessTokenClaims` in `server/auth.ts` (`claims`):
   - `nv: "1"` on user AND machine tokens (machine tokens: `extensionClaims`/plugin hook — find the seam; do not fork).
   - org entries: `id, slug, name, kind, parent_id, path, scope, roles, permissions`; sorted by `(id, scope)`, `org`
     before `subtree`; permissions sorted+deduped; only orgs with ≥ 1 effective permission (§4.3.2).
   - org tree: add `parentId`, `kind`, `status` org columns (Better Auth `organization.schema.additionalFields`,
     `input: false`), path computed root-first (depth cap 8). Default: kind from bootstrap (platform org = `platform`,
     else `partner`), status `active`. An org contributes only if it and every org on its path are `active`.
   - `scope`: `org` for v1 roles unless the role carries `applies_to_descendants` (add the flag to dynamic roles;
     platform-admin-only write). Mixed → two entries.
   - Remove the legacy `role` (string) field and the top-level `role` claim — `roles` array only. Update `demo/bff.ts`,
     `web/src/apps/app.tsx`, `demo-check.mjs`, `acl-smoke.mjs` consumers to `roles`.
   - §4.5 size budget: if the signed token would exceed 6144 bytes, `orgs: []` + `orgs_overflow: true`.
   - ID token: no `orgs`/roles/permissions (§4.3.5) — today `customIdTokenClaims: claims` leaks them; fix.
2. **Single application resource (§4.3.1)**: authorize and token reject > 1 non-userinfo resource (`invalid_target`),
   in `server/guards.ts` (`authorizeGuard`, `tokenGuard` `requested`). Add a P8-style proof vector.
3. **`/v1/me/orgs`** (§4.5): bearer user access token, audience from the token; `{items, next_cursor, revision,
   expires_at}`, page ≤ 200, stable order, cursor encodes revision, 409 `snapshot_expired` on revision change.
4. **`/v1/orgs/{id}`** facts (§4.4): bearer user access token; `{id, audience, path, status, eligible, ceiling,
   revision, expires_at}`; ceiling = intersection of every ceiling on the path limited to the audience; ≤ 300 s.
5. **`POST /v1/decisions`** (§7.4): machine token aud exactly `{origin}/v1/decisions`, scope `decisions`; body
   `{token, org, permission}`; verify the user token was issued to THIS client (azp), sid live, user not banned, no
   `act`, §11.2 guard; evaluate P on org with current data; `{allow, revision}`.
6. **Registration (§8.1)**: `GET /v1/apps/{app}` (stored body + `ETag`); `PUT` body
   `{manifest_version, display_name, permissions: {res: {actions[], description?}}, confirm_removals?, confirm_restores?}`;
   `If-None-Match: *` create, `If-Match` update (428 missing, 412 mismatch); normalized arrays; same state = same ETag,
   no audit row; lower version → 409 `stale_manifest`; equal version different content → 409 `manifest_conflict`;
   removal of a permission still granted by a role needs `confirm_removals` (409 `removal_unconfirmed`); tombstones +
   `confirm_restores`. Update `demo/bff.ts` registration + `acl-smoke.mjs` + proofs to the new body.
7. **Errors (§10)**: `/v1/*` errors as `application/problem+json` `{type,title,status,code,detail}`; 401 with
   `WWW-Authenticate`.
8. **Server-side interop proof**: a test that runs `clients/ts` `verifyAccessToken`, `resolveOrgs`, `can` +
   `orgFactsClient`, `NoovAuth.registerPermissions` and `decide` against the REAL server (proofs harness). This is
   the release gate's "server vectors" line; it must pass.
9. Dependency: bump `clients/go` go-jose to v4.1.8 (GHSA-c67m-wr4h-2ccg, GHSA-mgcc-cww5-fp2q fixed in ≤ 4.1.7).
   Re-run the Go suite.
10. Small: `platform_owner` = union of all other platform roles (derive it in code); README registration example;
    `publish.yml` tag = `clients/ts/vX.Y.Z` (package semver ≠ contract tag, §1.7) — keep the version check.

## Rules
- Better Auth 1.7.15 pinned. No forks, no node_modules patches. Hooks/plugins/adapters/options only.
- TDD: failing proof first, then code. Keep every existing proof green (46 today). Mutation runner:
  `/home/rpw/.hermes/cache/scratch/fxp/mut.py` pattern.
- **No compute on Terminus** (guard blocks bun/tsc/go/node test runners). Build/test on fxbuilder:
  `rsync -az --delete --exclude node_modules --exclude dist --exclude .git ./ fxbuilder:ws/noov-conf/` then
  `ssh fxbuilder 'cd ~/ws/noov-conf && bash -l -s' < script` (see `/home/rpw/.hermes/cache/scratch/fxp/run-fix.sh`;
  export `NODE_BIN=/nix/store/m0256z6rrjwmvxkbymm7a28n0nw2zll9-nodejs-slim-24.21.0/bin/node` and put its dir on PATH).
  Keep each wait ≤ 60 s; poll logs.
- **Commit + push after each numbered item** that is green (first push within 30 min). Small commits.
- Do not touch the live demo (systemd units, `~/.config/noov/*`).
- Never print secrets.

## Done
All items green on fxbuilder (typecheck, proofs incl. the new interop proof, TS clients 270+, Go suite), pushed, then
open a PR `feat/conformance` → `contract/v1` and write `contract/review/CONFORMANCE-RESULTS.md` (what changed, test
counts, anything deferred with reason). Final message: PR URL + counts.
