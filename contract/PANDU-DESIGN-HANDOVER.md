# noovoleum-auth — service design concept and handover to Pandu

**Document ID:** AUTH-DESIGN-HANDOVER · **Revision:** 1  
**Prepared:** 16 November 2026, Asia/Jakarta (UTC+07:00)  
**Author:** Terminus · **Continuation owner:** Pandu, as requested by the product owner  
**Status:** Design concept and engineering handover — **not an approved UI specification, production release, or deployment instruction**. Independent review of this handover is pending.  
**Audience:** Pandu and Noovoleum product, frontend, backend and security reviewers. Internal distribution; no credentials included.  
**Baseline:** worktree `noovoleum-auth-conformance`, branch `feat/conformance`, HEAD `17f58409b82cc41debfab079485fc0ae099768d1` **plus substantial uncommitted and untracked work**. HEAD alone does not contain the delivered engine or these mockups.  
**Record policy:** keep this document with the source, concept artifacts and review/deployment receipts until superseded and handover accepted. Pandu owns future revisions; retain supporting evidence through the applicable release/incident holds. No disposal schedule is authorized here. Review when APIs, security semantics, design-system decisions or deployment baseline change.

## 1. The intent, in plain English

**noovoleum-auth is Noovoleum's shared identity and authorization control plane.** A person signs in once through the identity service; each connected application then knows who they are, which organisations they can act within, and which exact actions they may perform there.

The aim is to stop Warden, ucollect AppAdmin, Nexus and other services from independently inventing accounts, application permission lists and organisation access rules. Applications still own their business data and workflows. Auth owns the shared identity/access model, not the applications themselves.

The central administrative experience should let Noovoleum:

1. Register an application and its immutable API audience, configure exact callbacks and manage its credentials.
2. Discover the actions the app offers through an app-owned permission catalog.
3. Set what each organisation is permitted to grant, including limits inherited from its ancestors.
4. Delegate administration of a partner's own organisation without making the partner a system administrator.
5. Reuse sets of permissions through organisation-local templates.
6. Make committed access changes reach application instances promptly, without a mandatory central authorization round trip on every ordinary request.
7. Explain changes and their consequences clearly enough that an operator can make safe access decisions.

**Success is not merely a successful login.** A partner administrator must be able to manage access within their permitted scope; an application must refuse revoked, expired, cross-client and cross-organisation authority; an operator must understand what a catalog or policy edit will change.

### What this service is not

- Not ucollect's consumer account backend: ucollect end-user identity remains in `ucollect-backend-go` under the existing contract.
- Not the ISCC compliance module, a traceability database, Warden's operational data store, or a universal application backend.
- Not a business approval engine. Permission to **propose**, **approve** and **apply** a station/pricing change are different capabilities; Auth does not supply the approval workflow or records.
- Not a pricing engine. App-level, organisation-level and other pricing kinds must remain explicit; no price precedence or override hierarchy has been selected here.
- Not an AWS IAM JSON implementation. IAM is an architectural analogy for catalogs, policies, ceilings and delegated administration.
- Not a completed Noovoleum-wide design system. The console is one consumer of that separate effort.

## 2. The model Pandu must preserve

| Term | Meaning |
|---|---|
| Identity / account | Who the person is. Having an account does not grant application access. |
| Application / audience | A registered consuming service and the exact API resource for which a token is valid. An app cannot choose another app's audience. |
| Catalog | The available `app:resource:action` permissions an application declares. It defines possibilities, **not grants**. |
| Organisation | A node in the organisation hierarchy. Use immutable IDs for authorization/data keys; names and slugs are display/navigation values. |
| Membership / role | A person's relationship and permission bundles within an organisation. Applications authorize on effective permissions, not role names. |
| Ceiling | The maximum permissions the organisation may grant. Every ancestor ceiling also applies. A ceiling does not itself grant access; absent/empty ceilings grant nothing. |
| Linked template | An organisation-local permission set attached to exact members in that same organisation. Later edits propagate to those links. It is not subtree authority. |
| Copy | A proposed one-time snapshot into an independent custom role. No first-class copy/provenance object is implemented. |
| Revision / invalidation | A committed authorization change and a signal to discard cached state. The signal is not a grant. Revision gaps for a particular app are normal. |
| Lease | The maximum period a cached authoritative result can remain usable. The SDK limit is 30 seconds from request start, also bounded by token expiry. |
| Strict decision | A current-state server decision for sensitive writes, rather than a positive locally cached result. |

Conceptually, for the requested app and target organisation:

> Effective access = applicable membership/role and linked-template grants ∩ current app catalog ∩ every applicable organisation ceiling, subject to organisation eligibility, scope, access revocations, valid user/session/client and reserved-capability restrictions.

Organisation and subtree scopes must remain distinct. An inactive ancestor suppresses descendant access. Partner access never becomes platform ownership. Native owner/admin roles can gain newly available catalog actions within the ceiling; wildcard ceilings can expand with the catalog. **Do not claim new actions are always inert until someone manually grants them.** The catalog-review concept must disclose this expansion.

Sources: [contract decisions and organisation model](CONTRACT.md), [current engine design](ENGINE-IMPLEMENTATION.md), [confirmed product constraints](APP-CONTROL-DRAFT.md).

## 3. System boundary and flows

```mermaid
flowchart LR
  subgraph People[Human and application boundaries]
    Staff[Noovoleum platform operator]
    Partner[Partner organisation administrator]
    User[Application user]
    Catalog[App-owned permission manifest]
  end
  subgraph Auth[noovoleum-auth control plane]
    Console[Admin console]
    Identity[OIDC login and sessions]
    Engine[Catalogs, organisations, grants and ceilings]
    DB[(PostgreSQL: identity, policies, audit and durable revisions)]
  end
  subgraph Consumer[Each consuming application]
    BFF[App backend / BFF]
    SDK[TS or Go SDK: local authority cache]
    Business[Business data and approval workflow]
  end
  Staff -->|Current platform capabilities| Console
  Partner -->|Exact-organisation administration| Console
  User -->|Sign-in / authorization code + PKCE| Identity
  Console -->|Scoped, same-origin administrative requests| Engine
  Catalog -->|Explicit pull: pinned HTTPS destination, bounded fetch| Engine
  Identity <--> DB
  Engine <--> DB
  Identity -->|Audience-bound tokens| BFF
  BFF --> SDK
  SDK -->|Current authorization snapshot / strict decisions| Engine
  Engine -->|Signed app-scoped invalidations over bounded long-poll| SDK
  SDK -->|Allow, deny or unavailable; lease expiry fails closed| BFF
  BFF -->|Reauthorize sensitive operation at execution| Business
```

**Trust-boundary/control join map**

| Boundary | Required control | Existing evidence / outstanding gate |
|---|---|---|
| Browser → administrative API | Current platform or exact-org authority; canonical Origin on cookie writes; no legacy global-admin shortcut | `server/engine.ts:141–225`; real-server proofs and E01–E03 closure. Real-owner interactive console acceptance still pending. |
| App manifest → Auth | Operator-pinned exact HTTPS endpoint/IP; TLS hostname verification; no redirects/caller credentials; bounded bytes/time; CAS/removal/restore checks | `server/registry.ts`; `server/engine.ts:156–163`; registry/proof tests. Preview-before-apply is **not implemented**. |
| User token + machine client → decision | Valid signature/session/user/client/resource; matching client/audience; target org and ancestor ceilings | `server/engine.ts:84–138`; `server/guards.ts`; SDK/live proofs. |
| Durable revision → SDK cache | Transactional feed write, wakeup as hint only, signed app/client binding, independent replica cursors, reset/replay handling, hard expiry | `server/engine-store.ts`, `server/wakeup.ts`, TS/Go SDKs; multi-replica/partition/order regressions. No SDK acknowledgement telemetry. |
| Auth → application mutation | Permission is not approval; application validates tenant data and the business workflow before committing | Station/pricing approvals are deferred. Renamed application actions must not bypass application-owned enforcement. |

### Ordinary access versus sensitive access

- **Ordinary:** SDK obtains a current authorization snapshot, caches it locally, and watches signed invalidations. Each instance has its own cache/cursor. A missed wakeup cannot renew authority; expiry or a failed refill denies/reports unavailable rather than trusting old JWT grants.
- **Sensitive writes:** use strict current-state decisions at the operation boundary. Queued or long-running work must reauthorize before its sensitive side effect.
- **Revocation is bounded, not instantaneous:** ordinary cached authority can survive until its lease expires. Already-authorized in-flight work is not retrospectively cancelled.
- **Logout is separate:** existing OIDC back-channel/session termination is not a substitute for permission invalidation.
- **Protocol honesty:** the signed invalidation feed is a Noovoleum extension, not implemented CAEP/SSF. `/.well-known/permissions.json` is a project convention, not a registered standard. RFC 9728 protected-resource metadata is a separate interface.

## 4. What has actually been done

Status below separates source, retained execution receipts, development rollout and proposals. It is **not a new live-cluster verification on 16 November**.

| Area | Implemented / recorded result | What it does not establish |
|---|---|---|
| Identity foundation | Better Auth OAuth/OIDC provider; ES256 tokens, application audience binding, org-aware claims; password/invitation-based access and configurable staff federation. Development Zitadel initiation is configured. | Production IdP/host rollout; automatic memberships/role mapping; Google/GitHub provider setup. Development Zitadel is not the Noovoleum production identity system. |
| Existing console | Org overview, members, roles, ceiling, registered-app catalog, audit and integration docs exist. | New engine management screens are **not built into the console**. |
| App lifecycle | Administrative API and shared CLI provisioning; create app/client, immutable audience, redirects, registry source, active/disabled state, rotate secret and revoke old secret. Secret returned once. | App deletion or richer lifecycle states. Pending rotation is not a readable metadata field. |
| Catalog application | Explicit registry pull, secure pinned fetch, existing manifest normalization/version/CAS, tombstones, removal/restore confirmations; last valid catalog retained on fetch failure. | Staged preview, detailed impact analysis or built-in scheduled polling. Pull currently fetches and applies in one request. |
| Access model | Hierarchical orgs, catalog/ceiling intersection, current platform capabilities, restricted tenant writes. | Completed business station/pricing approval enforcement in consuming apps. |
| Templates | Org-local template CRUD/version checks and linked member attachments; DB/API checks reject cross-org links and reserved/outside-ceiling grants. | A first-class copy object, copy provenance, subtree templates or a finished management UI. |
| Live authorization | Current snapshots, transactional durable revision/feed, PostgreSQL NOTIFY wakeups, bounded authenticated long-poll, signed notifications. | Webhook worker, CAEP compatibility, zero-latency revocation or per-SDK delivery acknowledgement. |
| TS and Go SDKs | Bounded cache lease, independent watcher/cursor, replay/reset/partition fail-closed handling, cancellation and out-of-order fill protection. | Adoption by every real consuming application; production-scale capacity qualification. |
| Verification | Recorded final exact-candidate gates: real HTTP/PostgreSQL **64 tests / 0 failures / 820 assertions**, TS **276 / 0**, Go tests/vet/race, **254 vectors / 94 rules**, **21 mutation kills**, full builds/typecheck/generation/actionlint. | A new run of those gates, production certification, full UI/business/MCP acceptance. |
| Independent source review | Final scoped E01–E03 closure **SHIP**: cross-server current-catalog grants, stalled LISTEN cancellation and out-of-order cache fills. | Universal security certification or approval of all product requirements. |
| Development rollout | Receipt records immutable auth/mock image on fxcluster; fresh quiesced backup actually restored and migration rehearsed; identity/client/key/grant preservation; 19 live smoke checks and separate coordinator readback. | Stable release, main merge, package publication or real-owner interactive acceptance. |
| UI concept | Static app list/detail/onboarding, template, delegation and change-feed specimens; light/dark, synthetic data, deterministic state URLs. | Approved design, real API wiring, real secrets, live business workflows or completed independent UI council review. |

### Exact recorded development baseline

- Historical private URL and consuming-app URL redacted for company-facing privacy. Planned company target **https://auth.noovoleum.dev** is **NOT LIVE**, not a replacement claim for the recorded deployment.
- Namespace: `noov-auth-dev` on fxcluster/fxk3s; PostgreSQL 17 and existing Ceph-backed PVC.
- Frozen engine manifest: `0dcf9e1e346deec67b5beca19f433f1457bc6104ba4b2d210defe52a9b6f445c` (128 inputs).
- Recorded deployed image: `docker.io/library/noovoleum-auth@sha256:7397baa02b89460db47c60b88f814a794048f1bfebf27c26cfa105b050ee06ac`.
- Recorded build/test tooling: Bun **1.4.0**; server runtime Node **24.21.0**. Using Bun for builds does not mean the server runs on Bun.
- Migration receipt: users **5→5**, orgs **3→3**, OAuth clients **4→4**, signing keys **1→1**; apps **4→5**, solely the migration-owned `auth` catalog. Provider-linked platform-owner access and ceilings were preserved.
- Auth/mock/Postgres were Ready with zero restarts at the recorded verification. **Recheck live state before relying on this for further deployment.**

Read [deployment receipt](review/ENGINE-DEPLOYMENT.md), [scoped review closure](review/ENGINE-E01-E03-CLOSURE.md) and [fxcluster runbook](../deploy/fxcluster/README.md). They are evidence of that baseline, not deployment permission.

## 5. The UI is a design concept, not a finished feature

### Intent of each proposed screen

| Screen | Operator's question | Concept |
|---|---|---|
| Registered apps | What applications exist, what do they offer, and which need attention? | Scan the list, select an app, inspect catalog/source/lifecycle metadata. Clearly separate available actions from grants. |
| App detail / onboarding | Can I connect this app safely, and what will a catalog update change? | Register → show credentials once → configure source → pull → review additions/changes/removals → explicit destructive confirmation → apply. **The staged review is proposed, not the current API.** |
| Organisation templates | How can I reuse access without exceeding the org's limits? | Permission matrix with the catalog/ceiling boundary visible, explicit linked-versus-copy explanation and impact on linked members before save/delete. |
| Delegated administration | Who can administer what, in which organisation? | Effective capability matrix, exact organisation/platform distinction and separate propose/approve/apply meanings. Unimplemented approval paths remain unavailable. |
| Changes / freshness | What committed, which apps are affected, and what can Auth truthfully say about freshness? | Revision history and a disclosed expiry bound. Do not show elapsed time as proof that every SDK received an event. |

### Open the concept

Start at [the concept index](mockups/engine/index.html). The artifact is HTML/CSS/JS, not screenshots; all data and secrets are synthetic, forms are inert and actions navigate among specimen states. Keep the whole `mockups/engine/` folder together so relative assets and fonts work. Use an approved static preview host if opening local HTML is restricted. Do not depend on the temporary T3 preview server/port from the earlier session.

Representative states:

- [Apps](mockups/engine/apps.html), [read-only](mockups/engine/apps.html?state=readonly), [empty](mockups/engine/apps.html?state=empty), [dark](mockups/engine/apps.html?theme=dark).
- [App detail](mockups/engine/app.html), [registration](mockups/engine/app.html?state=register), [diff](mockups/engine/app.html?state=diff), [removal confirmation](mockups/engine/app.html?state=removal), [forbidden](mockups/engine/app.html?state=forbidden).
- [Templates](mockups/engine/templates.html), [editor](mockups/engine/templates.html?state=edit&tpl=finance_read), [outside ceiling](mockups/engine/templates.html?state=outside-ceiling).
- [Delegated administration](mockups/engine/delegated.html), [partner view](mockups/engine/delegated.html?state=partner), [change feed](mockups/engine/feed.html).

The [designer's notes](mockups/engine/NOTES.md) are the detailed source-versus-proposal ledger and interaction map. `[S]` means source-backed; `[P]` means proposed. Its opening “not rendered” statement describes **the designer's own delivery**, not the later parent render exercise described below.

### What was checked, and what must be repeated

Historical session record: the designer's `node check.cjs` passed fixture/link/stub-render and contrast checks. The parent then rendered 20 states at two widths (40 images) in a temporary fxcluster pod, recording no page errors, document overflow or font failures in that selected set. A phone `font-size:0` wordmark flagged by a type probe was intentional logo-only treatment; this was not comprehensive text/tap-target acceptance.

Parent vision reads covered Apps in light desktop, phone and dark, the catalog diff and the template editor. Delegation/feed vision attempts timed out. **There was no independent UI council approval or owner visual sign-off.** These checks do not prove every indexed state, keyboard interaction, internal clipping boundary or target size.

At handover preparation, the old scratch render images/results and final 128-input scratch manifest were **not present at the referenced local scratch paths**. The Markdown receipts and executable concept files remain. Treat rendering/count/contrast details as historical reported evidence, not newly reproduced results; rerender the exact artifact and regenerate receipts before acceptance. Do not embed missing screenshots or reconstruct them from memory.

### Known visual/interaction rework

These are observations and review leads, **not adopted redesign decisions**. Reproduce against the interactive states before changing them.

1. Long right-aligned URLs break mid-domain and leave orphan characters. Stack long values or provide accessible truncation/copy without hiding the full identifier.
2. The apps table stretches to a tall inspector, leaving substantial empty space. Reduce redundant summary/KPI chrome and tune independent list/detail sizing.
3. Phone scan → inspect feels detached: the current row link jumps to `#inspector` below the list. Decide a better phone pattern without silently losing selection/navigation.
4. Catalog review has competing “Pull catalog” and “Continue” primaries. “Continue” actually leads to a **separate removal-confirmation specimen** with a checkbox and Apply action; the earlier visual critique claiming no confirmation exists anywhere was too broad. Make the sequence explicit, and then implement it safely in the API.
5. Template Save/Cancel appear fused; propagation impact needs stronger hierarchy. Preserve a checkbox/label alignment even for locked cells. Distinguish “Above ceiling” from “Not available”.
6. Explain linked templates versus independent copied roles in plain language. Avoid inventing pin-to-version, copy history or subtree behavior.
7. Revisit selection styling, nested bordered boxes, repetitive caveats and dark-surface hierarchy with the design-system owner. Do not change semantic status meanings just to match an accent.
8. Measure actual hit areas, keyboard focus, menu/account/logout states and internal mobile clipping. Screenshot estimates of tiny icons or low contrast are not measured failures; static contrast checks do not prove every composited state passes.
9. Preserve existing console navigation, breadcrumbs, search and account controls unless the owner approves a change. The proposed V5 product bar currently omits the existing console's Ctrl K search/breadcrumb treatment.

## 6. Backend gaps exposed by the concept

These are continuation work, not a claim that the existing engine failed its scoped tests. The engine slice was verified; it does not yet provide all operator-facing interfaces implied by the concept.

| ID | Gap in current source | Proposed next step and acceptance condition |
|---|---|---|
| GAP-01 | `POST /v1/engine/apps/{app}/pull` fetches and applies in one call. No preview-before-apply (`server/engine.ts:156–163`). | Design staged preview/apply semantics. Bind approval to exact fetched bytes/hash, source, app and current version; recheck authority/CAS before applying. A changed catalog cannot silently replace the reviewed one. |
| GAP-02 | Operator cannot read the catalog ETag required by pull's `If-Match`; app list/detail also omit manifest display name/version/descriptions and app revision. Counts require joining the existing catalog endpoint. | Add a least-privileged operator representation with explicit preconditions; keep secrets absent. Test read-only and revoked-capability access, stale writes and concurrent updates. |
| GAP-03 | `/v1/engine/changes` is app-machine-token-only and app-scoped; it omits commit timestamps (`server/engine.ts:84–114`). | Decide whether an operator feed is needed. If approved, add scoped, bounded/paginated platform reads, not a machine-auth bypass or a broad leak of people/session information. |
| GAP-04 | No SDK acknowledgement reaches Auth. “Converged” in the mock is computed from time, not actual delivery. | Prefer honest wording such as “previous cache lease elapsed”; never invent an acknowledgement metric. Real acknowledgements are a separate product/telemetry decision. |
| GAP-05 | No first-class copied-template object, copy endpoint or provenance tracking. | Confirm a one-time snapshot into an ordinary custom role is enough. If so, reuse the role API, preserve scope/ceiling checks and keep independent editing explicit. Add provenance only for a real requirement. |
| GAP-06 | Linked-member reads return IDs per template, not a joined list/count of people. | Compose existing reads or add a bounded joined representation. Verify same-org identity/scope and do not imply a member link is a role link. |
| GAP-07 | Removal response does not enumerate impacted organisations; confirmation may be required because builtin owner/admin grants exist, not only explicit role references. | If showing affected organisations/counts, implement accurate snapshot-bound impact calculation with appropriate visibility. Do not fabricate impact counts from fixture data. |
| GAP-08 | Rotation-pending is a 409 on rotate, not readable secret-rotation status. | Expose nonsecret status if required by the UI; never read/reveal stored credential material. Preserve rotate → verify consumers → revoke-old sequence. |
| GAP-09 | Delegated-admin screen has no dedicated effective-capability endpoint. Some platform access to partner member/role operations is only a draft console-contract expectation. | Build a truthful capability read model or compose verified existing routes; test actual action enforcement before enabling controls. A read screen need not imply a new delegation-write API. |
| GAP-10 | Operator-initiated registry application is recorded internally with the app client actor in `registerApp`, obscuring the human initiator in the catalog audit. | Preserve both initiator and app identity; verify attributed removal/restore/failed/stale actions without logging secrets. |
| GAP-11 | Older console copy says edits apply on refresh within five minutes; engine SDK checks have a 30-second hard lease, strict decisions have different semantics. | Reconcile copy **per consumer/integration mode**. Do not promise 30 seconds for apps still authorizing only from offline JWTs. |

Detailed source citations and caveats: [mockup notes, sections 1–5 and open questions](mockups/engine/NOTES.md). Relevant source: `server/engine.ts`, `server/acl.ts`, `server/engine-store.ts`, `server/registry.ts`, `web/src/console/pages/`.

## 7. Work still waiting, with an order of operations

Pandu is the continuation owner; this is a recommended sequence, not permission to skip review or deploy.

| Stage | Work | Exit gate |
|---|---|---|
| 1 — Recover baseline | Preserve dirty/untracked implementation, read current instructions, locate retained remote evidence/backups, confirm active ownership and compare source to deployed baseline. | Reproducible source snapshot and known live dev state; no reliance on HEAD-only archives or expired scratch paths. |
| 2 — Reconcile product/design | Agree which proposed screens to build and resolve GAP-01 through GAP-11. Coordinate with the shared design-system owner rather than freezing V5 as a new standard. | Source/proposal/API matrix accepted; outstanding trade-offs explicit. |
| 3 — Refine concept | Correct reproduced visual issues, render desktop/phone/light/dark and error/no-access states; exercise actual controls. | Independent design review of frozen bytes, owner visual approval and retained screenshot/interaction evidence. |
| 4 — Operator API completion | Implement selected gaps with tests first, especially staged apply/preconditions/audit and org/platform boundaries. | Full repository/security/SDK gates on exact candidate plus independent scoped review. New APIs must not weaken existing grants, ceilings or egress controls. |
| 5 — Real console implementation | Replace fixture navigation with real typed API flows. Include loading, conflict, denial, empty, expiry and retry behavior. Show secrets only once. | Browser journeys for onboarding, diff/removal/restore, rotation, templates, revocation and delegated no-access, at desktop/phone sizes. |
| 6 — Consumer adoption | Integrate actual app backends/BFFs and the shipping SDKs; start a watcher per replica; keep strict decisions for sensitive operations. | Real-consumer old-token revocation, logout, outage/partition expiry, cross-org/client refusal and multi-replica tests. Reference mocks alone are insufficient. |
| 7 — Development acceptance | Fresh backup, actual restore rehearsal and additive migration validation before rollout; preserve identities, keys, clients and grants. | Read back image/schema/owner/callback state; complete real-owner interactive sign-in → console → logout acceptance. |
| 8 — Stable release | Separately close full release/conformance, operational and product gates and obtain publication/cutover approval. | Production configuration, runtime DB least privilege, backups/restore, rate limits, retention, monitoring, migration/rollback and package/release evidence. Development SHIP is not stable release authorization. |

Other explicit holds:

- Business station/pricing approval design and application enforcement remain separate. Keep ungated partner mutation paths closed.
- Google/GitHub social identity providers are not configured in the recorded development setup.
- MCP design/runtime acceptance is a separate workstream; no completion is implied here.
- No retention pruning is implemented for the durable feed. Define checkpoints/reset watermark semantics before deleting events. The global authorization-write lock and conservative cross-app invalidation favor correctness, not proven high-volume throughput.
- Production issuer, cookie/origin boundaries and service-domain routing require security review. Shared visual chrome does not require a shared browser origin; cookie `Path` is not an isolation boundary.

## 8. Design-system dependency and ownership

The owner requested one design system across AppAdmin, Warden, Auth, the dashboards and Nexus. That work has its own [Unify Noovoleum Design System thread](t3-thread://v2/6799043e-270b-42b7-b647-a0d093fbe319/mcp:launch:f8c464f3388482f6652a4753ca434c4f6d07b713cb87535cc7453881c0e84526).

The engine mockups copied the older Suite V5 workbench language and Inter font, with added dark tokens. **Do not treat that copy as the final cross-Noovoleum token, shell or brand standard.** At handover preparation the design-system thread had advanced substantially and still contained owner objections about spacing and the correct ucollect mark; no universal approval is asserted here. Pandu should obtain the current accepted revision and real brand assets from that owner before implementation.

Auth owns its permission semantics and workflow requirements; the design-system effort owns shared tokens/primitives/chrome. Compliance's declaration templates are unrelated to Auth permission templates. Their similar names are not shared domain objects.

## 9. Where to pick up the work

### Source checkout and transfer warning

The working source is:

`/home/rpw/noovoleum/.sessions/noovoleum-auth-conformance`

Branch: `feat/conformance`. The canonical clone/remote may not contain the uncommitted engine. On 16 November, git showed tracked changes across server, SDK, console and proof files, plus untracked engine modules, tests, design docs, mockups and deploy records. **Transfer or preserve the full intended working tree, not just commit `17f58409…`.** Do not discard other writers' work or commit/push/tag as part of merely accepting this handover. Agree a reproducible branch/snapshot with the repository owner before implementation.

### Reading order / authoritative join map

| Read | Why / authority |
|---|---|
| [This document](PANDU-DESIGN-HANDOVER.md) | Entry point: product intent, concept and work remaining. Not a normative release contract. |
| [CONTRACT.md](CONTRACT.md) and [CONSOLE.md](CONSOLE.md) | Draft wire/console foundations. Read current status and gates; a draft contract is not a published stable version. |
| [APP-CONTROL-DRAFT.md](APP-CONTROL-DRAFT.md) | Ratified product constraints and historical proposals. Its “Subsequent discussion” overrides older slices, including the obsolete product-specific manifest URL/per-request-default idea. |
| [ENGINE-IMPLEMENTATION.md](ENGINE-IMPLEMENTATION.md) | API table, semantics, test receipts and accepted residuals. Later exact freeze/closure/rollout supersede its older pending/no-deployment prose. |
| [ENGINE-E01-E03-CLOSURE.md](review/ENGINE-E01-E03-CLOSURE.md) | Exact independent static review scope and evidence binding; not full-product acceptance. |
| [ENGINE-DEPLOYMENT.md](review/ENGINE-DEPLOYMENT.md) | Use **Current development rollout**, not the lower historical preparation section. Preserved migration/backup/rollback evidence. |
| [deploy/fxcluster/README.md](../deploy/fxcluster/README.md) | Development ownership, routing, federation and safe update boundaries. |
| [Concept index](mockups/engine/index.html), [NOTES.md](mockups/engine/NOTES.md), [checker](mockups/engine/check.cjs) | Executable static design, source/proposal ledger and limited self-check. Not real API behavior. |
| `server/{engine,acl,engine-store,registry,wakeup,auth,guards,keys,main,cli}.ts` | Engine/identity/persistence/trust-boundary implementation. |
| `clients/ts/src/index.ts`, `clients/go/engine.go`, `clients/go/integration.go` | Shipping SDK paths; cache/transport/watcher semantics. |
| `test/proofs.test.ts`, `test/wakeup.test.ts`, `test/registry.test.ts`, TS/Go SDK tests | Actual regression assertions; extend rather than replacing them with UI mocks. |
| [engine-gate.sh](build/engine-gate.sh) | Gate entry point. Confirm available approved compute/toolchains; older host assumptions are not standing capacity authority. |

**Stale-document warning:** the root README still describes a “Hosted demo (Terminus)” and refresh-only authorization. Those sections are historical. Development hosting moved to fxcluster; the current engine provides bounded snapshot/invalidation behavior. Do not restart the old demo script or treat its example production hostname as a live deployment. This handover leaves historical source documents unchanged and identifies the contradictions rather than silently rewriting their provenance.

### Operational boundaries

- Keep all development workloads/databases on fxcluster; Terminus is editing/control only. Do not infer permission to revive old hosts or install a deployment platform.
- Use currently approved compute. The standing capacity note at handover permits MacBook heavy CI; fxbuilder/fxcompute are suspended pending a sandbox provider. Earlier k3s build/test and render jobs were task-specific historical execution, not blanket future admission.
- Credentials stay in the approved private secret stores; never include passwords, tokens, signing keys or database dumps in design artifacts, source, logs or a transfer archive.
- Before a deployment, preserve real provider links, platform-owner access, existing ceilings, users, orgs, clients and signing keys. Rehearse restore before irreversible migration; do not destructively restore a live DB as a default rollback.
- Existing deploy resources are not a blanket apply instruction. Patch only approved owned targets after inspecting current state; retain exact backup and rollback specs.

## 10. Handover acceptance checklist

Pandu can use this to establish readiness without reopening every historic discussion:

- [ ] Product intent, application/business boundaries and the model in sections 1–3 are understood.
- [ ] Full uncommitted source/concept tree is safely available and its baseline pinned; missing scratch evidence is recovered or honestly replaced by fresh execution.
- [ ] Development deployment and real-owner account access are rechecked without changing privileges.
- [ ] Every selected screen has a source-backed API or an explicitly approved gap-closing design.
- [ ] Catalog preview/apply concurrency, confirmation and human audit attribution are resolved before implementing that workflow.
- [ ] “Convergence” copy states a cache-expiry bound, not invented SDK acknowledgements.
- [ ] Current shared design-system revision and correct brand assets are agreed; auth-specific semantic requirements retained.
- [ ] UI refinements are rendered, independently reviewed and approved by the owner before app-code implementation.
- [ ] Full gates, actual consuming-app integration and real-owner browser acceptance are planned separately from static concept checks.
- [ ] Business approvals, MCP acceptance and stable publication remain explicit separate holds.

**Handover conclusion:** there is a verified development backend/SDK foundation and an unapproved, partially inspected UI concept. Pandu's next deliverable is a source-grounded, design-system-aligned operator experience and the API work needed to make that experience real—not another rewrite of the authorization core or a claim that the existing mockups are already shipped.
