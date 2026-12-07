# Approvals + audit mockups: notes

**Static design mockups for `contract/APPROVALS.md` DRAFT R7.2. Not approved, not built.** Owner approval of the rendered images is the A2 gate in §12 ("Mockups approved by the owner"); no real UI is built until then.

- Entry: `index.html` (76 listed views, each a plain relative URL, plus a dark-theme switch). Every state is `<page>.html?state=<name>[&theme=dark]`.
- Self-check: `node check.cjs` → `PASS 9973 checks · 77 index links · 1281 distinct views rendered`. It checks fixture rules (quorum, bucket provenance, no self-vote, persona scope), renders every state against a stub document, follows every link, enforces the kit rules (Suite V5 hash, icon set, 12 px floor, radii, no network, no inline style, no hard-coded colour in JS, NS- station IDs, the banned org name never appears) and WCAG AA contrast in both themes (lowest 5.36:1 light, 5.88:1 dark; brand primary `#0a5914` / `#5cc26a` + `#06240f` asserted exactly).
- Rendered: `png/` (40 PNGs: 36 at 1440×900 full page, 4 at 390×844), served from `python3 -m http.server` on 127.0.0.1 and captured with Playwright Chromium on the MacBook (captured at R7.1; re-render before A2 mockup sign-off if §8.4's Teams channel label is needed in the audit PNGs). `file://` also renders (all assets are relative and same-origin).
- Files: `approvals.js` (fixture + rendering, same structure as `../engine/engine.js`), `approvals.css` (copy of `../engine/engine.css` + additions at the end), `suite.css` + `fonts/inter-latin-var.woff2` (byte-identical Suite V5, hash-pinned), four page shells, `index.html`, `check.cjs`.

**[S]** = specified in APPROVALS.md (section cited) or CONSOLE.md. **[P]** = proposal: presentation, wording or a fact the spec does not define.

## Fixture
Orgs Noovoleum (platform), Nusantara, Bangchak. People: Raisal Wardana (`platform_owner`), Devi Anggraini and Fajar Ramadhan (`platform_approver`; Fajar has no passkey), Citra Maharani (`platform_auditor`), Budi Santoso (Nusantara `owner`), Sari Wulandari (Nusantara `admin`), Agus Setiawan, Putri Handayani, Yoga Saputra (Nusantara members, requesters), Wahyu Hidayat, Dimas Prasetyo, Rina Kartika (Bangchak). Apps: ucollect AppAdmin, Warden, Nexus. Times WIB, 19 Nov 2026 10:42. Digests, ids and proofs are synthetic.

| Gated action | Risk | Approver | State |
|---|---|---|---|
| `appadmin:pricing:update`, `appadmin:station:update` | change | platform | active, legacy floor |
| `warden:payout:approve` | change | org | active |
| `nexus:firmware:deploy` | destructive | both | active |
| `warden:invoice:approve` | change | platform | declared, inert |
| `nexus:box:command` | destructive | both | pending loosening to change, org |

## 1. Inbox (`approvals.html`)
| Element | | Source |
|---|---|---|
| One inbox for app changes (agent rows later, same list) | [S] | O1, §9 |
| Columns: request (`title`), org, requester, risk, votes x/y per bucket, expires in, status | [S]/[P] | `title` §4.2, buckets §6, quorum glossary, expiry §4.2; layout [P] |
| Request title = app-provided `title` field (1–120 chars, plain text, derived from the frozen intent, labelled app-provided, purged with preview, not covered by digest) | [S] | §4.2, §5.1 (`approval_preview.title`), R7.2 owner decision M2 |
| Tabs Waiting for me / All open / Decided / History | [P] | grouping of the §5.1 status set |
| History hides preview text after 30 days, keeps metadata | [S] | §6 `purge_after`, §5.1 |
| Metrics: waiting for you (x of open, %), expiring < 1 h, destructive open, outcome unknown | [P] | counts over the §6 row predicate |
| Same row predicate for list, counts, badge, detail; else 404 | [S] | §6 "See queue and detail" |
| Org owner view: own org rows only, preview shown | [S] | §6 direct owners/admins see metadata + preview |
| Auditor view: metadata only, no preview, no "Waiting for me" | [S] | §6 `auth:approvals:read` |
| Not enabled for an org | [S] | §1 `approvals_not_enabled`, §2.2 |
| Loading / error: never green when the source is unreachable | [S] | CONSOLE §2 (C15) |
| Sidebar: Approvals in Organisation and Platform sections, count badge | [P] | new console route; CONSOLE §2 page inventory has no approvals page yet |

## 2. Request detail (`approval.html`) and 3. phone
| Element | | Source |
|---|---|---|
| Preview as a quoted, labelled, inert block "Described by <app> · app-provided text, not checked by Auth" | [S] | §4.1 (app-derived preview), §10 (auth cannot check it) |
| Digest short + copy (copies the full value) | [S]/[P] | §4.1 digest; copy affordance [P] |
| Requester, org + stored `org_path`, app + client, permission | [S] | §5.1 columns, §6 write-time path |
| Policy: risk, required votes, approver scope, generation (org · app · opt-in) + epoch | [S] | §2, §2.2, §5.1, §8.1 |
| Lifecycle stepper pending → approved → consumed → applied / not applied / outcome unknown; terminal stops (denied, expired, cancelled, invalidated) | [S] | §5.1 status machine |
| Vote timeline with bucket provenance and the proof id per vote | [S] | §5.1 `approval_vote.bucket`, `stepup_id`; §6 |
| Requester read-only, cannot vote, no emergency approval | [S] | §6 "Never votes", "no fallback" |
| Already voted: vote immutable; one person never fills two slots | [S] | §5.1 append-only, §6 `both` |
| Step-up dialog bound to decision (approve/deny), request id, digest, revision, session; 2 min, single use | [S] | §7 purpose `vote` row |
| Step-up failed: UV false, nothing counted | [S] | §7 negatives |
| No passkey: enrolment code (15 min, verified email, this account only); Authentik sign-in never enrols | [S] | §7 Enrolment |
| No eligible voter in a bucket: stays pending until expiry | [S] | §6 last paragraph |
| Approved, waiting for the app; consume rechecks | [S] | §4.2 consume, §5.2 |
| Consumed, applied, not applied (`consume_response_lost`) | [S] | §4.2 outcome, §4.3 |
| Outcome unknown: may have run, never auto-retried, reconcile in the app | [S] | §4.3, §5.1 24 h rule |
| Restore uncertain annotation; never overwrites the known result | [S] | §4.2, §4.3 app-side restore |
| Invalidated: policy generation bump / counted voter lost eligibility / opt-in off; votes kept | [S] | §2, §2.2, §5.2 |
| Expired, denied (one deny ends it), cancelled | [S] | §5.1, §5.2, §4.2 cancel |
| Not found and out of scope share one 404 copy | [S] | §6 "anything else returns 404" |
| Reason field, ≤ 512 chars, purged after 30 days | [S] | §5.3 size, §5.1 reasons in `approval_preview` |
| Phone: the vote panel follows "What it changes"; no sticky vote bar | [S] | R7.2 owner decision M4 (nobody votes before the preview has been on screen) |

## 4. Approval policies (`activation.html`)
| Element | | Source |
|---|---|---|
| Declared (inert) vs active vs pending loosening; legacy floor rows | [S] | §0, §2, §2.1 |
| Wizard step 1: who loses the direct permission, per org, with counts; members left with no ordinary app permission | [S] | §2.1 step 1 |
| Refusal while anyone would be locked out (§11.2 guard) | [S] | §2.1 step 2 |
| Step 2 evidence: kit run on the deployed revision SHA, entry points, direct grant still refused, kill switch, app transaction timeout < 10 min, clock skew < 1 min | [S] | §2.1 step 3, A-C6 |
| Step 3: operator attestation checkbox gates the passkey step-up | [S] | §2.1 step 3 |
| "Tokens already issued keep the permission up to 5 minutes" | [S] | §2.1 step 4 (`ACCESS_TOKEN_TTL` 300 s) |
| Step-up purposes `activate`, `deactivate`, `relax_policy`, `opt_out`, `enable_app` with subject + revision | [S] | §7 purpose table |
| Activated: gate ledger `prepare` + `commit` | [S] | §2.1 gate ledger |
| Deactivate names the activation it supersedes; floor actions cannot be deactivated | [S] | §2.1 step 5, §0 floor |
| Pending loosening: old rule in force until a bound step-up | [S] | §2 "Loosening needs a human" |
| Per-org opt-in table with `optin_generation`, open count; off kills, on never revives | [S] | §2.2 |
| App enablement: one client, resource `/v1/approvals`, scope `approvals`, server-only, no CLI | [S] | §2.3 |
| Refused: ledger append failed (proof not spent); preconditions changed at cutover | [S] | §2.1 (append failure refuses; step 4 re-evaluates) |
| "Approval policies" as Platform console page 12 (activation, org opt-in, app enablement) | [S] | §2.3, R7.2 owner decision M1 |

## 5. Audit & monitoring (`audit.html`)
| Element | | Source |
|---|---|---|
| Semantic events (`approval.*`, `auth.login.failed`, `platform.staff_changed`, `org.ceiling.updated`, `security.alert`) with `(epoch, seq)` | [S] | §8.1, §8.4, CONSOLE §4.1 |
| Filters by class; inspector with write-time org path, masked PII | [S] | §8.2 classes, CONSOLE §2 page 9, §4.4 |
| Per-sink delivery state for the selected event | [P] | derived from cursors |
| Sinks: stdout best effort; OTLP "hop accepted" vs "durable collector ingest"; webhook | [S] | §8.3 |
| Cursor `(epoch, seq)`, lag | [S] | §8.1, §8.3 |
| Hold row (partial OTLP rejection), not resent, Reconcile → audited `sink.reconciled` | [S] | §8.3 |
| Detections: failed sign-in burst, platform role grant, ceiling widened, approval abuse, sink lag; refresh-token reuse deferred | [S] | §8.4 table |
| Channels email + Microsoft Teams (no Discord/Telegram; committed R7.1 PNGs predate this text update) | [S] | §8.4 |
| Storage: outbox % of 2 GiB budget, 4 GiB high-water, free space vs soft floor max(10 GiB, 20 %) and hard minimum max(5 GiB, 10 %) on a 100 GiB volume | [S] | §8.3 |
| Shedding stages 1-3 in the fixed order | [S] | §8.3 high-water list |
| Floor: evidence-producing writes 503; logout/revocation from the 1 GiB allowance (% used, outstanding reservations, sample age) | [S] | §8.3 floors |
| Recovery mode banner: every ordinary projection closed until the whole gate ledger is replayed | [S] | §8.1 step 1, 1b |
| Possible-loss markers `audit.possible_loss` (unknown size) + `audit.unrecoverable` (known range) | [S] | §8.1 step 4 |
| Org owner view: own write-time-path subtree events only, no platform monitoring panels | [S] | §6, CONSOLE §2 page 9, R7.2 owner decision M3 |
| 100 GiB allocated storage, ledger record counts, alert channel names | [P] | fixture values |

## Kit deltas from `../engine/`
- Dark primary is the exact brand `#5cc26a` with `#06240f` text (engine used `#1f7a33`). `--primary-fg` token added; `check.cjs` pins both.
- New: `info` status tone (pending), `danger-fill` (deny step-up), 4-column summary, preview block, lifecycle stepper, vote timeline, meters, wizard steps, `grid3`. Meter widths are set through the CSSOM because the CSP has no `unsafe-inline`.

## Owner decisions folded into R7.2
1. **Where does activation live? (M1 — resolved in R7.2):** New Platform console page 12, **Approval policies**, holds activation (§2.1), org opt-in (§2.2) and app enablement (§2.3) together.
2. **Request title in the inbox (M2 — resolved in R7.2):** `POST /v1/approvals` carries an explicit `title` field (1–120 chars of plain text, derived by the app from the same frozen intent as the preview, shown as the inbox row title, labelled app-provided, stored in `approval_preview.title` and purged with the preview; not covered by the digest; §4.2, §5.1).
3. **Do org owners and admins get an Audit log entry? (M3 — resolved in R7.2):** Yes — org owners and admins get the full audit log for their own subtree under the CONSOLE page 9 org-admin rule (write-time `org_path`, masked IP/email); sinks, detections, storage and recovery stay platform-only (§6).
4. **Phone voting (M4 — resolved in R7.2):** Approve/Deny sit in the vote panel right after the preview, with no sticky bar, so nobody votes without the preview on screen.
