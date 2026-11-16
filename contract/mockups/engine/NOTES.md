# Engine-management mockups: notes

**Static design mockups. Not approved, not built, not rendered.** No source, server, test or deploy file was edited. The parent owns rendering, vision review and the council; nothing here has been seen in a browser by its author, so layout at 1440 and 390 is unverified.

- Entry: `index.html` (77 views, each a plain relative URL, plus a dark-theme switch).
- Self-check: `node check.cjs` (fixture arithmetic, every state renders, every link resolves, icon/type/radius rules, contrast in both themes). It runs the page script against a stub document; it does not lay anything out.
- Files: `index.html`, `apps.html`, `app.html`, `templates.html`, `delegated.html`, `feed.html`, `engine.js` (fixture + rendering), `engine.css` (dark tokens + the components V5 lacks), `suite.css` and `fonts/inter-latin-var.woff2` (byte-identical copies of Suite V5, hash-pinned in `check.cjs`).

Paths below are relative to the worktree `/home/rpw/noovoleum/.sessions/noovoleum-auth-conformance/`. **[S]** = backed by the cited source. **[P]** = proposal: the screen needs something the code does not provide today.

## 1. Registered apps (`apps.html`)

| Element | | Source or gap |
|---|---|---|
| Page name "Registered apps", under Platform | [S] | `web/src/console/shell.tsx:96`, `web/src/console/router.tsx:21` |
| App ID, audience, client ID, catalog URL, content hash, last pull, disabled, redirects | [S] | `server/engine.ts:154` |
| Only staff with app read see this list; only app manage can change it | [S] | `server/engine.ts:42`, `server/engine.ts:152` |
| Status `Active` / `Disabled` | [S] | derived from `disabled` only (`server/engine.ts:154`); there is no other lifecycle field |
| "Registers at deploy" when no catalog URL | [S] | `web/src/console/pages/apps.tsx:12`, `shared/api.ts:94` |
| Auth's own catalog is not listed | [S] | `server/engine.ts:155`, `contract/ENGINE-IMPLEMENTATION.md:31` |
| "Available actions, not grants" | [S] | `contract/APP-CONTROL-DRAFT.md:25` |
| Station and pricing writes marked "not available to organisations" | [S] | `server/acl.ts:13`, `server/acl.ts:376` |
| Action and resource counts | [P] | not in the engine list. `GET /v1/apps` has them (`shared/api.ts:32`, `server/main.ts:76`); the page must join two calls or the list must add counts |
| Display name ("ucollect AppAdmin") | [P] | lives in the manifest `display_name` (`server/acl.ts:180`); no operator endpoint returns it. Shown as the app ID until a catalog exists |
| Catalog version | [P] | `manifest_version` is stored (`server/acl.ts:180`) but not returned to operators |
| Revision per app | [P] | computed server-side (`server/engine.ts:16`) but only the app's own machine client can read it (`server/engine.ts:84`) |
| Partner view: catalog only | [S] | existing page for every signed-in user (`shared/api.ts:78`); engine list returns 403 (`server/engine.ts:152`) |

States: default, selected, `empty`, `loading`, `error`, `readonly` (auditor: `server/acl.ts:34`), `catalog-only` (partner).

## 2. App detail and onboarding (`app.html`)

| Element | | Source or gap |
|---|---|---|
| Register: app ID, audience, redirects, optional catalog URL | [S] | `server/engine.ts:63`, `contract/ENGINE-IMPLEMENTATION.md:19` |
| App ID rule; `auth`, `system`, `platform` refused | [S] | `server/engine.ts:12`, `server/engine.ts:64` |
| HTTPS only, up to 32 redirects | [S] | `server/engine.ts:50`, `server/engine.ts:57` |
| Catalog URL must be `/.well-known/permissions.json` on an operator-approved host | [S] | `server/registry.ts:13`, `contract/ENGINE-IMPLEMENTATION.md:37` |
| "Already exists" refusal | [S] | `server/engine.ts:67` (409) |
| Secret shown once at registration | [S] | `server/engine.ts:80`, `contract/ENGINE-IMPLEMENTATION.md:19` |
| Audience and client cannot change | [S] | `server/engine.ts:183`, `contract/ENGINE-IMPLEMENTATION.md:20` |
| Edit redirects, change catalog URL, disable/enable | [S] | `server/engine.ts:182`–`193` |
| Changing the URL clears last pull and hash | [S] | `server/engine.ts:191` |
| Rotate secret (old stays valid), revoke old, "rotation pending" refusal | [S] | `server/engine.ts:174`–`180`, `server/cli.ts:66` |
| Pull on request, never on a schedule | [S] | `contract/ENGINE-IMPLEMENTATION.md:37` |
| Pull failure keeps the catalog; 5 second limit | [S] | `server/registry.ts:42`, `contract/APP-CONTROL-DRAFT.md:26` |
| Older catalog version refused | [S] | `server/acl.ts:224` |
| Removal needs a confirmation that names each action | [S] | `server/acl.ts:235`, `server/engine.ts:161` |
| Removal is recorded; a returning action needs a restore confirmation | [S] | `server/acl.ts:238`, `server/acl.ts:242` |
| The fetched catalog cannot confirm its own removals | [S] | `server/registry.ts:50` |
| New actions: owners/admins get them within the ceiling; wildcard ceilings include them | [S] | `server/acl.ts:364`, `server/acl.ts:272`; disclosure required by `contract/APP-CONTROL-DRAFT.md:26` |
| Disabled app: no tokens, live checks refused | [S] | `server/engine.ts:186`, `server/engine.ts:125` |
| **Review step before anything is applied (added / changed / removed)** | **[P]** | **the pull applies in the same request (`server/engine.ts:156`–`163`). There is no preview. Only a blocked removal or restore comes back with a list (`server/acl.ts:235`, `:238`); additions and description changes are applied without review** |
| Pull precondition | [P] | the pull needs `If-Match` with the current catalog tag (`server/acl.ts:218`); operators have no endpoint that returns it (`shared/api.ts:98` is app-only) |
| "Still granted in at least one organisation" | [P] | the server does not say where. In practice every removal needs confirmation once any owner or admin exists anywhere (`server/acl.ts:231`) |
| Description-only change shown in the diff | [P] | descriptions are stored (`server/acl.ts:180`) but never returned to the console |
| "2 secrets valid" badge on load | [P] | rotation state is only visible as a 409 on the next rotate (`server/engine.ts:177`) |
| "Step 1 of 2" onboarding framing | [P] | sequence only; both calls exist |

States: default, `register`, `register-invalid`, `register-conflict`, `created`, `no-source`, `edit-source`, `pulling`, `diff`, `removal`, `removal-confirmed`, `restore`, `applied`, `pull-failed`, `stale-version`, `rotated`, `rotation-pending`, `disabled`, `readonly`, `forbidden`, `not-found`, `loading`, `error`.

## 3. Org templates (`templates.html`)

| Element | | Source or gap |
|---|---|---|
| List: ID, name, actions, version | [S] | `server/engine.ts:201` |
| Who may open it: exact-org owner/admin, or platform operator; never the platform organisation | [S] | `server/engine.ts:43`–`48` |
| Another organisation is refused | [S] | `server/engine.ts:47`, proof at `test/proofs.test.ts:1448` |
| Save as next version; "edited elsewhere" refusal | [S] | `server/engine.ts:221`–`222` |
| "Outside ceiling" refusal | [S] | `server/engine.ts:219` |
| Auth/platform actions and station/pricing writes cannot be selected | [S] | `server/engine.ts:214`, `server/acl.ts:13` |
| Locked cell "Above ceiling" | [S] | wording from `web/src/console/pages/permission-grid.tsx:47` |
| Scope: this organisation only, never children | [S] | `server/acl.ts:372` (always `org` scope), `contract/APP-CONTROL-DRAFT.md:10` |
| **Linked** member follows every edit | [S] | `server/engine.ts:206`, `server/acl.ts:368` |
| Only members of the same organisation can be linked | [S] | `server/engine.ts:205`, `server/engine-store.ts:17` |
| Delete detaches every linked member | [S] | `server/engine.ts:212`, `server/engine-store.ts:16` |
| Action no longer offered by the app is ignored | [S] | `server/acl.ts:376`; wording from `web/src/console/pages/permission-grid.tsx:78` |
| **Copied** = "Copy to role" | [P] | no copy exists in the engine. Proposed as creating an ordinary custom role with the same actions through the existing role call (`web/src/console/pages/roles.tsx:86`). Nothing records where a role was copied from, hence "Copies: not tracked" |
| Linked-member count and names in the list | [P] | one call per template (`server/engine.ts:211`) returning member IDs only; names need the organisation call (`web/src/console/data.ts:55`) |
| "Ceiling 13 of 26 (50%)" | [S] | same arithmetic as `web/src/console/pages/overview.tsx:21` |
| Editing drops a stale action | [P] | consequence of `server/engine.ts:219`: a template that still lists a removed action cannot be saved unchanged |

States: default, selected ×2, partner view, `edit`, `new`, `outside-ceiling`, `version-conflict`, `link`, `copy`, `delete`, `empty`, `loading`, `error`, `forbidden`, `cross-org`, `platform-org`.

## 4. Delegated admin (`delegated.html`)

The whole page is **[P]**: no endpoint describes who administers what. It composes rules that are [S]:

| Rule shown | | Source |
|---|---|---|
| Noovoleum owns the system; a partner administers its own organisation only | [S] | `contract/APP-CONTROL-DRAFT.md:6`, `contract/ENGINE-IMPLEMENTATION.md:7` |
| Owners and admins manage members and roles | [S] | `web/src/console/pages/members.tsx:19`, `web/src/console/pages/roles.tsx:40` |
| Owners and admins manage templates | [S] | `server/engine.ts:47` |
| Ceiling is Noovoleum-only | [S] | `server/acl.ts:256`, `web/src/console/pages/ceiling.tsx:35` |
| Registered apps are Noovoleum-only | [S] | `server/engine.ts:42` |
| Platform roles are fixed, not editable roles | [S] | `server/acl.ts:30` |
| Propose, approve and apply are separate | [S] | `contract/APP-CONTROL-DRAFT.md:7`–`8` |
| Station and pricing: propose and approve **not available**, apply **not granted** to any role or template | [S] | `contract/ENGINE-IMPLEMENTATION.md:63`, `:110`; `server/acl.ts:13` |
| Platform operators can do org-owner actions in a partner organisation | draft | `contract/CONSOLE.md:83` (draft contract); only the template path is proven in code (`server/engine.ts:46`) |
| Partner sees "Noovoleum platform operators" without names | [P] | staff listing is platform-only in the draft (`contract/CONSOLE.md:86`) |

"No approval step" in the Propose and Approve columns is literal: every access change today is applied directly.

States: default, selected operator, `partner`, partner + platform row, `forbidden`, `cross-org`, `platform-org`, `loading`, `error`.

## 5. Change feed (`feed.html`)

| Element | | Source or gap |
|---|---|---|
| One shared revision counter; an app's list can skip numbers | [S] | `server/engine-store.ts:25`, `contract/ENGINE-IMPLEMENTATION.md:108` |
| What produces an entry (members, roles, sessions, templates, links, ceilings, app and catalog rows) | [S] | `server/engine-store.ts:53` |
| App and catalog changes reach one app; people, organisation and session changes reach every app | [S] | `server/engine-store.ts:41`–`47`, `contract/ENGINE-IMPLEMENTATION.md:35` |
| A catalog pull is many revisions (one per action row) | [S] | `server/acl.ts:240`–`242`, `server/engine-store.ts:57`, `server/engine.ts:162` |
| "SDK caches converge within a hard lease of 30 seconds or less" | [S] | `server/engine.ts:137`, `contract/ENGINE-IMPLEMENTATION.md:10`, `:63` |
| Sensitive writes are checked every time | [S] | `contract/ENGINE-IMPLEMENTATION.md:10`, `contract/APP-CONTROL-DRAFT.md:35` |
| Already-approved requests are not cancelled | [S] | `contract/APP-CONTROL-DRAFT.md:34` |
| The feed carries no person, organisation or session | [S] | `contract/ENGINE-IMPLEMENTATION.md:35` |
| **Operators reading the feed at all** | **[P]** | **`GET /v1/engine/changes` accepts only an app's machine token and returns only that app's events (`server/engine.ts:84`–`89`). There is no operator or cross-app read** |
| Commit time per entry | [P] | stored (`server/engine-store.ts:28`) but not returned (`server/engine.ts:100`) |
| `Converging` / `Converged` | [P] | computed from commit time + 30 seconds. It is a time bound, not a report from any app; the footnote says so. Nothing tells Auth what an SDK has actually seen |
| Readable entry names | [P] | the feed returns table names (`server/engine.ts:100`); the mapping to plain words is the mockup's |
| Grouping consecutive revisions | [P] | presentation only |

States: default, filtered ×2, selected shared change, `empty`, `loading`, `error`, `forbidden`.

## Shell, visual language

- [S] Nouns and order kept from the console: Organisation (Overview, Members, Roles, Ceiling) and Platform (Registered apps, Audit log, API docs, Demo services) — `web/src/console/shell.tsx:67`–`111`; organisation switcher at the top of the sidebar (`:121`); account menu with email, role line and Sign out (`:178`–`183`); Audit log only for platform staff (`:99`). Existing pages that this work does not change open a local note instead of being redrawn.
- [P] New navigation entries: **Templates** and **Delegated admin** under Organisation, **Change feed** under Platform. New route `app.html` = an app detail page under Registered apps.
- [P] The product bar (app switcher, wordmark, environment, account) is the Suite V5 shell, not today's console header. The console's breadcrumb and Ctrl K search are not drawn.
- Suite V5 reused unchanged: `suite.css` tokens, type scale, radii, status component, register + inspector frame, icon stroke set (`suite-brainstorm/v5/suite.js:12`). `engine.css` adds no new type size below 12px and no new radius.
- [P] **Dark mode is new.** V5 is light only (`suite.css:2`). The dark token set is in `engine.css`; primary is lightened to `#1f7a33` in dark so white button text and the focus ring stay legible; Calm Green `#0A5914` is unchanged in light. Lowest text contrast: 5.36:1 light, 5.88:1 dark (`check.cjs`).
- One status vocabulary: `Active`/`Disabled`; `In effect`/`Above ceiling`/`Not in catalog`; `Allowed`/`Not allowed`; `Not available`/`Not granted` (hollow dot, for things that do not exist yet); `Converging`/`Converged`.

## Interaction map

| From | Control | To |
|---|---|---|
| index | any link | that view; "Dark theme" re-links every view with `theme=dark` |
| any page | sun/moon | same URL with `theme=dark` toggled |
| any page | Menu (phone) | navigation sheet (`?nav=open`) |
| any page | organisation switcher | `templates.html?org=…` |
| apps | row | `apps.html?app=<id>` (inspector; on phone jumps to `#inspector`) |
| apps | Register app | `app.html?state=register` |
| apps | Open <app> | `app.html?app=<id>` |
| register | Register app | `app.html?state=created` |
| created | Pull catalog | `app.html?app=wellspring&fresh=1&state=pulling` |
| app (Warden) | Pull catalog | `state=diff` |
| diff | Continue / Discard | `state=removal` / default |
| removal | tick the checkbox | enables "Remove 1 action and apply" (same as `state=removal-confirmed`) |
| removal | apply / Back | `state=applied` / `state=diff` |
| applied | Watch it in the change feed | `feed.html?app=warden` |
| app | Change catalog URL | `state=edit-source` |
| app | Rotate secret / Revoke old secret | `state=rotated` / default |
| app | Disable app / Enable app | `state=disabled` / default |
| templates | row | `templates.html?tpl=<id>` |
| templates | New template / Edit template | `state=new` / `state=edit&tpl=<id>` |
| templates | Link member / Copy to role / Delete | `state=link` / `state=copy` / `state=delete` (inline in the inspector) |
| delegated | row | `delegated.html?who=<id>` |
| feed | app segment | `feed.html?app=<id>` |
| feed | row | `feed.html?rev=<n>` |

Modifiers on any URL: `theme=dark`; `as=ayu|citra|dewi|agus` (viewer); `org=noovoleum|agrinas`; `nav=open`; `menu=account|org`. Forms are inert: nothing is submitted, typed values are not kept, and the secret shown is the literal text `synthetic-not-a-real-secret-…`.

## Deferred and not available (shown as such, never as working)

- Station and pricing approval gates: no propose, approve or request flow exists. Shown as `Not available` / `Not granted` in Delegated admin, as locked `Not available` cells in the template editor, and as a note on the catalog rows.
- Any approval or request step for access changes.
- Pricing values, kinds or precedence: not drawn at all (`contract/APP-CONTROL-DRAFT.md:9`).
- Scheduled catalog pulls; app-triggered pull requests.
- Deleting an app (no such call).
- Tracking which roles were copied from a template.
- Per-app confirmation that an SDK has seen a revision.
- Push or webhook delivery status (`contract/ENGINE-IMPLEMENTATION.md:168`).
- Managing the list of approved catalog hosts (server configuration, `contract/ENGINE-IMPLEMENTATION.md:37`).
- Sign-in, Overview, Members, Roles, Ceiling, Audit log: unchanged, not redrawn.

## Fixture (synthetic; `check.cjs` proves the sums)

- 4 apps: ucollect AppAdmin 9 actions, Warden 10, Nexus 7, wellspring 0 (disabled, never pulled) = 26 actions across 3 apps.
- Warden pull, version 6 → 7: 9 + 2 added − 1 removed = 10; 1 description change. 22 revisions (1 + 9 + 10 + 1 + 1), 4298–4319.
- Agrinas: 14 members = 3 administrators + 6 template links + 5 others. Ceiling 13 of 26 (50%); 2 actions (station restrict, pricing update) are never grantable.
- Feed: 28 revisions (4292–4319) in 10 entries; "now" is 14:32:21, 14 seconds after the pull, so Warden is the 1 of 4 apps still inside its lease.
- The `created` view reuses wellspring as the just-registered app; elsewhere wellspring is the disabled one.

## Open questions

1. **Review before apply.** Should the server gain a preview of a pull (added / changed / removed, and who is affected) so the review step is real? Without it the first screen an operator sees after "Pull catalog" is either "applied" or a removal block.
2. **Operator feed.** Should platform staff be able to read revisions and commit times across apps? Today the Change feed screen has no data source.
3. **Two freshness numbers.** Existing pages promise "next token refresh (≤ 5 min)" (`web/src/console/pages/members.tsx:24`); the engine promises 30 seconds for apps using the SDK check. Which sentence should Members, Roles and Ceiling show once apps move to the SDK?
4. **Operator pulls in the audit log** are recorded as the app's client, not the operator (`server/acl.ts:244`). Is that acceptable for an operator-initiated removal?
5. **"Copied"**: is a one-time copy into a custom role the intended meaning, and should the copy remember its origin?
6. **Can a platform operator change members and roles inside a partner organisation**, or only templates and the ceiling? Drawn as allowed per the draft console contract.
7. **Should a partner see that Noovoleum operators can administer its organisation**, and at what detail?
8. **Shell**: adopt the suite product bar for Auth now, or keep today's console header until the design-system thread lands?
9. Templates are organisation-scope only. Is a subtree-scope template wanted later (custom roles can already be subtree)?
