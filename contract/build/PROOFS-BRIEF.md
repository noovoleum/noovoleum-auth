# Build brief: contract v1 spike proofs (branch `spike/proofs`)

Worktree: `/home/rpw/noovoleum/.sessions/noovoleum-auth-proofs` (branch `spike/proofs`, pushed; commit + push as you go).
Load skills first with skill_view: `terminus-fxbuilder-offload`, `effect-ts-v4-on-bun`, `identity-provider-operations`,
`test-driven-development`. Do NOT use delegate_task.

## Goal
Make the six proofs in `contract/CONTRACT.md` §15 "Spike proofs" pass as real tests against a real server + Postgres,
by changing the server (`server/*.ts`) to implement the contract rules each proof covers. Contract R1.4 is the spec;
`contract/CONSOLE.md` §0, §4.2, §5 for the console-side items. Better Auth is pinned at 1.7.15 — no forks, no patches
to node_modules; use only hooks/plugins/adapters/options. If a proof is impossible without a fork, stop on that one,
write down exactly why (file:line in node_modules) in `contract/review/SPIKE-RESULTS.md`, and continue with the rest.

1. Own JWKS route + `jwks.remoteUrl` + custom `jwt.jwt.sign` with key `not_before`; ES256; JWKS publishes a
   future key, signing never uses it before `not_before`; no eligible key → fail closed (§4.2).
2. Pre-code app-access guard (`hooks.before` on /oauth2/authorize, /oauth2/consent, /oauth2/continue, and
   /oauth2/token for exchange + refresh): a user with no effective permission for the client's app gets
   `access_denied` / `no_app_access` and **no code row is created**; membership removed before exchange → invalid_grant;
   removed before refresh → invalid_grant (§11.2).
3. Pooled-connection audit attribution: trigger-written audit rows on BA tables carry the right actor/op under
   concurrent differently-attributed requests sharing pool connections (CONSOLE §4.2). Postgres triggers +
   AsyncLocalStorage + per-mutation transaction with `set_config(..., true)` on the same connection.
4. Two hosts, one issuer: sign in via host A's `/auth/*` alias, authorize/refresh as host B's client; issuer
   identical; shared cookie domain (§6.1a). Use two local hostnames (e.g. a.localtest.me / b.localtest.me, or Host
   headers) — no real DNS.
5. Refresh refused after ban, after session end (`POST /v1/sessions/{sid}/end` and sign-out), and when `authTime`
   older than 90 days (fake clock or direct DB update) (§7.1, §7.3).
6. `platform_*` roles rejected outside the platform org on create-role, rename, add-member, update-member-role,
   invitation; tenant `owner` of the platform org cannot assign `platform_*` (§3.6, CONSOLE §0).

## How
- Tests: one file `test/proofs.test.ts` (bun test) or a node script; each proof = one `describe`, named P1..P6.
  They must run against a throwaway Postgres (docker on fxbuilder, unique port, removed afterwards) and a server
  process started by the test. Add `bun run proofs` to package.json.
- **All builds/tests run on fxbuilder** (Terminus compute guard blocks bun/tsc locally; exit 126). Sync the worktree to
  fxbuilder (rsync, excluding node_modules/dist), run `bun install` there, run detached with logs, poll logs.
  Keep every tool call under ~60 s of waiting; use `timeout` on long commands. Typecheck must stay clean.
- Keep the existing demo working: `demo-check.mjs` (27) and `acl-smoke.mjs` (13) must still pass, or update them to the
  new contract and say so.
- Write `contract/review/SPIKE-RESULTS.md`: per proof PASS/FAIL, the test name, the mechanism used (files + BA hook),
  and the exact command + log excerpt that shows it passing. Real output only — never fabricate.
- Smallest change that satisfies each proof. No UI work. No production deploy, do not touch the live demo units.

## Done
All six PASS (or documented as impossible with evidence), typecheck clean, demo-check + acl-smoke status reported,
everything committed and pushed on `spike/proofs`. Final chat message: per-proof status, commands run, commit hash. No filler.
