# R2 security and consumers delta review

Reviewed auth head: `32e6fbb6eccf16aa00e7898e584152cb222cc4ea` (`contract/v1`). Scope: R1-security.md and R1-consumers.md against CONTRACT.md R1. No builds/tests; source-level evidence only. Initial auth status clean.

## Evidence notation

`C` = `contract/CONTRACT.md`; `OP` = `node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs` (1.7.15). BA paths are relative to `node_modules/better-auth/dist/`. Consumer citations are from `git show`, not their working trees: backend-go `origin/feat/rbac-casbin` = `8fab2b7739f4966748fd2e570f05a889fb65059e`; `origin/feat/trace-r4-signing` = `ed932d66f40121741e095518936febc433e75c63`, in `/home/rpw/noovoleum/.sessions/ucoapp-platform-20261018/monorepo/wt/backend-go` (clean, HEAD `876870c75d73df82bd51ecdd3c767478c2ceb93b`).

RESOLVED below means the design disposition is adequate, not that the unchanged prototype implements it. Explicit real-instance release gates are credited as documented requirements; they are not runtime evidence.

## R1 closure matrix

### Security (all findings)

| R1 | Status | Reason / current evidence |
|---|---|---|
| BLOCKER-1 revocation | RESOLVED | C:212–217 now requires ended/expired-session and banned-user denial including offline_access; real-instance gate C:354. This is required new server work, not native behavior (OP:2333–2371, 2462–2476). |
| BLOCKER-2 login ticket | RESOLVED | Ticket/back-channel credential relay removed in favor of ratified option B (C:175–194). |
| MAJOR-1 password relay | RESOLVED | Credentials terminate at auth-owned ingress/template, not service code (C:175–180); decision not reopened. |
| MAJOR-2 audience string | RESOLVED | C:127–128 accepts string/array membership, including userinfo. |
| MAJOR-3 platform flag | RESOLVED | Removed; permission-bearing scoped root entries replace it (C:132–149). |
| MAJOR-4 impersonation | RESOLVED | C:135–136 explicitly refuses v1 OAuth issuance; future actor semantics critical. |
| MAJOR-5 critical claims | RESOLVED | C:23–34 distinguishes unknown data from critical semantics; act/cnf rejection required. |
| MAJOR-6 limiter | RESOLVED | Shared account/IP/client limiter and progressive challenge now required (C:196–201), rather than claims about the native memory limiter. |
| MAJOR-7 webhook replay | PARTIAL | Signed id/timestamp/raw bytes, tolerance and dedupe now explicit (C:257–260), but constant-time verification and retry-window/dedupe relationship remain unspecified (F7). |
| MAJOR-8 hierarchy authority | RESOLVED | Platform-only protected writes C:66–71 and explicit permission-specific descendant predicate C:143–153 replace implicit ancestry authority; new target-state gap is F3. |
| MAJOR-9 audience mutation | PARTIAL | Immutable admin-set audience C:239–240 closes mutation; mandatory equality to the app client's linked OAuth resource from the prior fix is not stated (F8). |
| MAJOR-10 absolute age | RESOLVED | C:207–209 names token hook + vector; original authTime is available in refresh rows and copied on rotation (OP:2359–2370). No fork is inherently required. |
| MINOR-1 typ | RESOLVED | C:85–97 requires at+jwt. |
| MINOR-2 issuer | RESOLVED | C:102–106 pins exact path-bearing issuer and discovery. |
| MINOR-3 reuse family | RESOLVED | C:210–211 matches all-user/client over-revocation. |
| MINOR-4 overflow deputy | RESOLVED | C:158 derives audience from presenting bearer token; no caller aud parameter. |
| MINOR-5 identity token roles | RESOLVED | C:134 bans roles/orgs in ID token; unchanged prototype callbacks remain implementation work (server/auth.ts:53–55). |
| MINOR-6 key rotation | RESOLVED | C:90–108 specifies kid/alg binding and publish/use/retire windows; key scheduler still needs implementation, not a native-default claim. |
| MINOR-7 client auth | RESOLVED | Relay removed; C:202–203 names token endpoint methods (private_key_jwt first-party). |
| MINOR-8 CSRF/fixation | RESOLVED | C:200–201 explicitly requires same-origin and new session ID. |
| MINOR-9 factor fallback | RESOLVED | Relay next enum removed; shared auth-owned template handles factors/reset (C:191–194); password step throttled C:197–199. |
| MINOR-10 active-org overflow | RESOLVED | C:156–157 uses empty orgs + overflow flag, no unavailable active-org context. |
| MINOR-11 restore stale grants | RESOLVED | C:251 requires confirm_restores and audit. |
| MINOR-12 leeway | RESOLVED | C:95 caps at 30 s. |
| MINOR-13 session ownership | RESOLVED | Shared browser session plus explicit service end route C:224–230 replaces browserless session; endpoint ownership rule still needs F4. |

### Consumers (all findings)

| R1 | Status | Reason / current evidence |
|---|---|---|
| B1 staff descendants | RESOLVED | C:138–153 gives permission-bearing subtree entries and target path lookup; staff need not be explicit child members. New target-ceiling/status gap is F3. |
| M1 EdDSA incompatibility | RESOLVED | ES256 default C:85; trace auth.go:130–141,183 supports P-256/ES256. Prototype jwt() still needs configuration. |
| M2 absolute lifetime | RESOLVED | C:207–209 explicitly requires hook and release vector; authTime row lookup is possible without modifying provider. |
| M3 machine tokens | RESOLVED | C:164–171 pins machine sub/client_id/azp, scope, TTL and absent user/session claims; matches OP:1524–1545 and trace auth.go:188–205. |
| M4 dotted grammar | RESOLVED | C:49–55 resolves segment and whole-permission budgets; Appendix A C:372 acknowledges required server regex fix. |
| M5 reference slug auth | PARTIAL | C:341 commits to changing demo but actual demo/bff.ts:151–166 still authorizes slugs; this correction has no named release gate (F6). |
| M6 migration | PARTIAL | Dual acceptance/browser-to-BFF/email OTP now covered C:332–341; Casbin request-local integration and immutable-org-to-country-domain mapping remain undefined (F6). |
| m1 reuse scope | RESOLVED | C:210–211 matches all user/client sessions. |
| m2 issuer/discovery | RESOLVED | C:102–106 pins canonical path and alias; trace auth.go:66–71 can discover canonical issuer. |
| m3 ticket feasibility | RESOLVED | Superseded by ratified option B, no ticket mechanism remains. |
| m4 overflow/vectors | RESOLVED | C:155–162 specifies bearer-auth empty overflow + pagination; C:347–354 explicitly makes artifacts release deliverables. |
| m5 per-app scopes churn | RESOLVED | C:237–238 uses static apps:register + client/app binding. |
| m6 SSO/passkeys | RESOLVED | C:181–185 specifies shared session and root RP ID with unrelated-host redirect; allowed WebAuthn origins still need F2. |

## Remaining / new findings

### F1 — BLOCKER — VERIFIED — postLogin.shouldRedirect is not the promised per-app authorization gate

**Introduced by R1:** C:292–294 explicitly attributes “no tokens” and access_denied/no_app_access to this hook. OP:8408–8418 passes only headers/user/session/scopes/isContinuation, not validated client/resources, and true means redirect to a configured post-login page; prompt=none instead returns interaction_required. OP:8497–8502 throws if that page is missing. The continuation can also be cleared for a session (OP:338,8494); this is a workflow hook, not a universal issuance guard. Refresh goes directly through OP:2283–2371 and never calls it. The same standard scopes across apps cannot identify which app's membership to check.

**Impact:** literal implementation either loops/fails rather than returning the defined OAuth error, or issues a code/token without the correct app membership check; revoked membership plus existing refresh bypasses the authorize-only promise.

**Concrete replacement:** “A server-side guard, supplied with the provider-validated client and requested application resource, MUST evaluate current active effective membership before code issuance and again before code exchange and refresh. It MUST deny without issuing tokens. On a validated authorization redirect, return access_denied with error_description=no_app_access and the original state/iss; prompt=none also fails closed. postLogin may route onboarding, but is not the security gate. Signed continuation clearance never exempts the guard.” Name the before-endpoint/claims extension and validated client/resource lookup, and add vectors for already-signed-in, direct authorize, continuation, consent, code-exchange membership removal and refresh. No fork has been proven necessary: provider extensions receive ctx/client/resources (OP:405–417); do not claim the existing hook alone provides this behavior.

### F2 — MAJOR — VERIFIED — option B lacks the concrete fixed-issuer / per-host route configuration

C:179–185 names allowedHosts, single issuer and RP ID, but omits the configuration that separates them. BA context/helpers.mjs:116–125 resolves each request's baseURL using basePath (default /api/auth). OP:1542 and 8113 default issuer to that per-request baseURL; allowedHosts alone does not pin it. OP:8495–8502 uses the configured literal loginPage path; current server/auth.ts:46 is /sign-in, outside the only ingress prefix C:176–177. OP:791–792 derives userinfo resource from request baseURL, even with fixed jwt issuer. A single RP ID also does not specify which clientData origins WebAuthn verification accepts; no passkey package is installed in this prototype.

**Impact:** two implementers can emit different issuers/userinfo audiences or leave /auth/* for an app-owned /sign-in page. The chosen option is feasible, but not specified tightly enough to build against.

**Concrete addition:** pin jwt.jwt.issuer to §4.2; require HTTPS exact allowed-host entries, trusted edge Host handling, explicit basePath and an ingress rewrite table for canonical /api/auth/* versus service /auth/*; set login/consent/onboarding/reset paths inside /auth/ and preserve signed oauth_query across factor posts and continuations. State whether canonical token/userinfo/discovery endpoints alone are used, or explicitly support/test per-host aliases and their audience behavior. Specify crossSubDomainCookies.enabled/domain and Secure cookie attributes (BA cookies/index.mjs:22–40 supports them). WebAuthn MUST verify RP ID noovoleum.com AND exact allow-listed HTTPS service origins; unrelated origins use canonical redirect. Require a two-service sign-in/authorize/refresh/passkey vector with unchanged issuer. This does not reopen option B.

### F3 — MAJOR — VERIFIED — subtree can() ignores target suspension and target ceilings

**Introduced by R1:** C:74 says only active orgs contribute permissions and C:76–79 intersects the membership's path ceilings. C:147–149 then authorizes a root subtree permission on any descendant solely from its path. A root member's permission was intersected only with the root path, not with target X's ceilings. Neither target status nor target ceilings occur in the can() inputs: pathOf supplies ancestry only (C:151–153). Example: root subtree has P, child X has an empty ceiling or is suspended; the written algorithm still returns true for P on X. This also affects the new online decision endpoint if it merely repeats that algorithm.

**Impact:** suspension / empty app ceilings do not block root/ancestor access despite the fail-closed org rules; independently implemented TS/Go helpers cannot infer the intended exception.

**Concrete replacement:** “Descendant authorization additionally requires current eligible target status and P allowed by every ceiling on X's path. pathOf resolves an authenticated audience-bound target descriptor including id/path/status/effective target ceiling (or the server returns this decision). Errors/unknown targets deny. If platform access intentionally bypasses tenant status/ceilings, specify a separate explicit platform capability and its limited operations; do not give every subtree role this bypass.” Define duplicate-org entry ordering by (id,scope), per-scope role/grant partitioning, and the resolver's result/error shape. Add same-org/mixed-role, suspended descendant, empty child ceiling, reparent and unknown-path vectors. The root-only B1 fix is otherwise sound.

### F4 — MAJOR — VERIFIED — decisions and session-end routes authenticate a client, not the affected user session

**Introduced by R1:** C:220–223 specifies only client authentication plus caller-supplied {sub,org,permission}; C:227 specifies client-authenticated /sessions/{sid}/end. Neither endpoint binds its subject/session to a grant owned by that client. A positive decision also does not require a live IdP session, non-banned user, non-impersonated actor or app-access gate. There is no sid/token in the decision input with which to check logout; an ended-session BFF retaining a 300 s token can ask about the same sub and receive allow based on memberships alone. A revision number is not such a binding. The existing provider separates client identity from user session identity (OP:2454–2471).

**Impact:** the new sensitive-action cut-off contract can still approve a logged-out/banned actor; session termination can become a cross-client confused deputy if knowledge of another sid is sufficient.

**Concrete addition:** “Decisions require a client-authenticated request carrying the user's access token (or a server-verifiable grant/session reference) issued to that client/audience. Derive sub and sid from that credential, reject body mismatch, and check current user/session/client/app/target eligibility plus §4.4 permissions in one declared revision. End-session accepts only a sid tied to a grant of the authenticated client; platform-wide administrative termination is a separate capability. Both deny on missing binding.” Specify evaluation-time consistency, revision semantics and non-cacheable decisions; add logout→decision-deny, ban→decision-deny, client-A→client-B-session denial and forged-sub cases to §15. Do not promise that a decision transaction can atomically commit a remote service action.

### F5 — MAJOR — VERIFIED — /sign-up/* enforcement misses other account-creation paths and does not authenticate client context

**Introduced by R1:** C:304–306 calls /sign-up/* the server-side policy boundary, while C:318 explicitly enables Authentik just-in-time creation. The pinned OAuth linkage path creates users in oauth2/link-account.mjs:259–285, not under /sign-up/*. Native email registration only checks global disableSignUp (api/routes/sign-up.mjs:143–148), which the current server sets true (server/auth.ts:36). No intrinsic per-client policy exists here. The contract also never defines how “self_serve_org client context” is authenticated; a public client_id/host alone can be selected by the browser and does not prove a valid invite or OAuth transaction.

**Impact:** flipping global sign-up on plus a pathname guard leaves registration behavior inconsistent across email, federation and future factors; forged client context can bypass closed-policy checks or misplace an org under another pool.

**Concrete addition:** “Validate a server-issued, short-lived registration transaction bound to client_id, policy revision, pool, email and invitation where applicable; never accept policy/pool from request data. Enforce at every enabled account-creation path, including email, social/genericOAuth, email OTP/passkey and administrative provisioning, with explicit audited exceptions. Authentik JIT is permitted only for the configured trusted staff provider and never creates membership. Disable unsupported creation paths. Existing-account invitation acceptance checks the verified bound email.” Name before-route/database-create hooks or adapters and add direct native-route, forged-context, closed-client federation and cross-pool vectors. This preserves the ratified closed/self_serve_org choice.

### F6 — MAJOR — VERIFIED — first-consumer migration still treats incompatible consumers as ready

**Carried residue of CONS M5/M6, exposed by revised §13:** C:337–339 says Casbin remains the enforcer with token permissions as policy input, but the actual enforcer accepts subject/domain/object/action and uses persisted role/group policy (internal/pkg/authz/authz.go:117–127; model.conf:1–14). Domains accept only noov and noov/<two-letter-country> (authz.go:106–112), not opaque org IDs or depth-8 paths. Per-request mutation of the shared synced enforcer would mix users' policies. C:341 says the demo switches to IDs but demo/bff.ts:151–166 is still slug-based. §15:349–354 gates neither consumer migration nor the reference pattern.

Traceability machine sub/scope/ES256 are compatible, but it is not yet contract-conformant: services/traceability/internal/auth/auth.go:183 omits typ/nv/nv_crit checks and allows one minute leeway; :159–163 permits unknown-kid refresh every five seconds, not §12's at-most-once/60s. cmd/traceability/main.go:108 still pins audience to the non-resource string traceability. These are required consumer edits, not reasons to change the ratified signing algorithm.

**Concrete addition:** “Consumer cutover is gated on an explicit request-local Casbin adapter (or direct package can), never writing per-token grants into the shared persistent enforcer. Map immutable org IDs to owned tenant/country data and define subtree resolution and data-scope widening without IsSuperadmin role checks. Keep legacy authority isolated during dual acceptance. Before contract-v1.0.0's first-consumer claim, update traceability verification/audience configuration and the org-ID reference BFF, with cross-tenant and concurrent-user vectors.” State migration dependencies and make these evidence gates, rather than silently treating source edits as already complete.

### F7 — MINOR — VERIFIED — webhook verification still omits constant-time comparison and retry horizon

**Carried SEC M7 residue:** C:257–260 pins signed input and a minimum 24 h dedupe window but gives no retry deadline, no required retention for at least the full retry period, and no constant-time MAC comparison. Standard Webhooks naming does not make the listed verification checklist complete for independently implemented Go/TS receivers.

**Concrete addition:** “Verify decoded signatures with constant-time comparison; accept any valid active-rotation signature. Publish the maximum retry horizon; retain event IDs for at least max(24 h, retry horizon), and freshly timestamp/re-sign each delivery attempt without changing event ID.” Add signature/timestamp/rotation/retry vectors. Never count a replay rejected by timestamp as proof of deduplication.

### F8 — MINOR — VERIFIED — immutable registration audience is not tied to the client's resource binding

**Carried SEC M9 residue:** C:237–240 fixes app identity and audience mutation, but drops the prior fix's equality invariant between the admin-set audience and an OAuth resource linked to the app's client. Provider resource resolution separately validates requested resources for the client (OP:8347–8357); custom ACL projection maps audience to app via acl_app (server/acl.ts:124–127). These registries can disagree and produce empty/wrong app claims even though both configurations are individually valid.

**Concrete addition:** “Creating or changing a client/app binding MUST validate that the app's immutable audience is exactly its linked application resource, and that the binding is unique; incompatible bindings fail before activation.” Add a mismatch vector to the app registration release gate.

## Checks that passed / execution limitations

- Option B does not inherently need a fork: dynamic host resolution, explicit jwt issuer, root-domain cookies and relative loginPage are present in the pinned source. F2 asks for exact configuration and evidence, not a different login design.
- 90-day absolute refresh age can be implemented in a before /oauth2/token hook using stored authTime; it is not a native TTL option. Revocation can be guarded before the refresh replay fast path (OP:2333–2342), so do not rely solely on claims callbacks, which that path bypasses. Session FK set-null (OP:6742–6745) requires revoking/capturing originating session state before loss; a delete-after query by the nulled sessionId is insufficient. Expiry must be checked even without a delete event. These are acceptance constraints for the already explicit §7.3/§15 gates, not an allegation that a fork is necessary.
- Machine callbacks tolerate absent users today (server/auth.ts:15–16); OP:1528–1541 pins machine sub and scope as §5 now requires. ES256 keys work with traceability's EC parser.
- Ratified login B, account-versus-access policy, separate repo, GitHub Packages and ES256 were not re-litigated.
- No builds, tests, writes to implementation, dependency installs, remote fetches or delegation. No runtime success is claimed. Prototype nonconformance alone is not counted as a design defect when explicitly assigned to a release gate.

## Final integrity check

Auth HEAD remained `32e6fbb6eccf16aa00e7898e584152cb222cc4ea`; reviewed CONTRACT.md unchanged. Final untracked files: this report and concurrent sibling `contract/review/R2-evolution-console.md` (not written by this reviewer). Consumer HEAD remained `876870c75d73df82bd51ecdd3c767478c2ceb93b`, clean. Programmatic census: 38 prior findings = 34 RESOLVED + 4 PARTIAL + 0 NOT RESOLVED; 8 remaining/new findings = 1 BLOCKER + 5 MAJOR + 2 MINOR. Findings distinguish carried residue from introduced material; no byte-for-byte R0 artifact comparison was needed or claimed.

VERDICT: REVISE (1 blockers, 5 majors, 2 minors)
