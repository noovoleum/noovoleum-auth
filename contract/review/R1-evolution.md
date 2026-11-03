# R1 — Future-proofing and API evolution

## Evidence and method

Reviewed `contract/v1`, HEAD `4b030854dc2c542a40e4545c23783fde0b74f447`. Static source inspection only; no builds/tests run. Baseline dirt: untracked `contract/review/R1-security.md`. This review changes only this report. References to `P` below mean `node_modules/@better-auth/oauth-provider/dist/authorize-Cmcf5O5Y.mjs` (installed 1.7.15); `J` means `node_modules/better-auth/dist/plugins/jwt/`. Installed Better Auth is also 1.7.15. This is a contract release review, not a claim that the draft's unimplemented features must already exist: implementation gaps are identified explicitly where the draft claims current/published behavior or conflicts with the dependency.

## Findings

### E01 — BLOCKER — VERIFIED — Single-string audience contradicts the pinned OIDC issuer

**Evidence:** §4.1 / CONTRACT.md:90–91 says `aud` is exactly one string. The prescribed OIDC flow requests `openid` (`shared/guide.ts:32–38`, `demo/bff.ts:94–99`). P:788–862, especially 859–862, appends the provider's userinfo audience whenever `openid` is requested and emits an array when there are two audiences. P:1535–1545 controls the final reserved claims. Thus normal tokens violate the new contract; custom claim callbacks cannot simply override `aud`.

**Impact:** strict TS/Go implementations reject the real issuer, or one package silently relaxes the contract. A future partner requesting several resources compounds ambiguity.

**Normative fix:** “`aud` MUST be a string or nonempty array of distinct strings. A verifier MUST require exact membership of its configured audience; substring, URL normalization and wildcard comparison are forbidden. v1 issuance MUST authorize exactly one application resource; the OIDC userinfo audience MAY additionally be present. Authorization MUST use only that application's permissions.” Do not promise string-only unless a separately verified issuance policy removes `openid` from the access-token request while preserving the intended OIDC flow.

**Vectors:** accept `aud=A` and `[A,U]` for A; reject `[B,U]`, `[]`, `[1,A]`; require rejection of multi-application resource issuance at the provider boundary.

### E02 — BLOCKER — VERIFIED — Introspection does not provide the promised instant permission cut-off

**Evidence:** §6.4 (158–160) recommends introspection for instant effect of role/ceiling/parent/membership changes. P:2425–2476 verifies the JWT, client and session and returns the existing JWT payload; it does not recompute ACLs. `server/acl.ts:77–96,121–142` changes/reads ceilings without invalidating sessions. An active session and a signed old permission remain `active:true` after a ceiling change.

**Impact:** firmware/payout consumers following the normative recommendation authorize revoked privileges. Events alone also do not provide an instant guarantee (E13).

**Normative fix:** “RFC 7662 `active:true` establishes token/session validity, not current authorization. Sensitive actions MUST call a current-authorization decision endpoint binding subject, audience, org and exact permission, or require a checked authorization revision with strongly consistent revocation state. On outage these actions MUST deny. Offline permission validity is bounded by token expiry plus configured leeway.” Define that endpoint before claiming instant ACL cut-off; alternatively explicitly remove the instant guarantee.

**Vectors:** issue token with `box:command`, remove grant while retaining session, require current decision to deny although ordinary introspection can remain active; authorization-service timeout denies.

### E03 — MAJOR — VERIFIED — `sid` is not the dependency's refresh-token family identifier; absolute lifetime is absent

**Evidence:** §6.1–2 (155–156) promises 90-day absolute expiry and family=`sid`. P:1722–1740,1787–1794 resets refresh expiry relative to issuance; no original-family deadline is applied in this path. `server/auth.ts:50–52` configures TTL/reuse only. P:2334–2349 invokes `invalidateRefreshFamily(client_id,userId)`; P:1658–1703 deletes by `(client,user)`, not `sid`, and documents a non-atomic invalidation race. `sid` is the Better Auth session id (P:8430,8449; refresh carries it at 2367), potentially shared by several clients.

**Impact:** two independent app sessions can be revoked together while other clients sharing a sid survive; consumers cannot implement logout/audit correlation consistently. Ninety-day lifetime is not enforced by the stated setup.

**Normative fix:** “`sid` identifies the OP browser/authentication session and MUST NOT be interpreted as a refresh-family id. Refresh-family identity is provider-private unless a separate `family_id` is explicitly specified. State the actual revocation scope: reuse currently revokes refresh grants for the same client and user. A 90-day absolute limit MUST be enforced using an immutable original grant timestamp, preserved across rotation; it MUST NOT be claimed until implemented and verified.” Strict per-family revocation needs an upstream/adapter change or wrapper, not a claim callback; record the upstream race as a production gate.

**Vectors:** two sessions same client/user, third session other client; assert the chosen documented revocation set. Rotation at day 89 cannot extend beyond day 90. Concurrent reuse/rotation cannot leave a valid descendant under a strict-family promise. At the dependency's replay boundary, equality is accepted (P:1900); pin whether v1 follows that rule.

### E04 — MAJOR — VERIFIED — Ticket login is an unspecified extension, not an existing OAuth-provider capability

**Evidence:** §5 (118–148) gives a `login_ticket` back-channel authorize flow and `idp_hint`. P:523–540 accepts extra query fields via passthrough but assigns no semantics to either field. P:8372–8378 authorizes through `getSessionFromCtx`; P:8493–8502 redirects to configured `loginPage` with a signed query. `server/auth.ts:46` sets one `/sign-in` page; `server/main.ts:116–122` and `shared/api.ts:64–98` have no ticket-login endpoints. `demo/bff.ts:89–114` uses ordinary browser redirect. Provider hooks support signed `oauth_query` resumption (P:7172–7195), not ticket redemption.

**Impact:** independent BFF implementers invent different flows, ticket storage and MFA continuation. Setting a parameter does not implement the promised behavior.

**Normative fix:** Prefer standard redirect login (Q4). If D4 remains mandatory, label `/v1/login/*` a Noovoleum extension, specify complete schemas and atomic redemption, and publish a supported wrapper proof before freeze. “An adapter MUST establish a provider session and resume the signed OAuth authorization request using supported APIs; unrecognized `login_ticket` or `idp_hint` parameters MUST NOT be treated as authentication.” This source proves native non-support, NOT that a fork is inherently required: a wrapper may be feasible. Do not fork the provider just to disguise a redirect.

**Vectors:** ticket issued for client A/challenge X fails for B or Y; concurrent redemption has one winner; expired/consumed ticket denies; `prompt=login` requires fresh authentication rather than reusing a stale session; unsigned/tampered OAuth query fails.

### E05 — MAJOR — VERIFIED — “Ignore unknown enum values” can silently change authorization semantics

**Evidence:** §1.2 (22–23) forbids failing closed on unknown additional data; §3 (50–54) maps unknown kinds to `unit` and anticipates inheritance in a minor. Neither separates display-only extensions from security-critical semantics. §4/§10 do not define the required field/type set or nested validation.

**Impact:** a new permission restriction/factor/hierarchy mode can be ignored by old validators, while Go zero values and TS `undefined` resolve malformed claims differently. New meaning cannot safely be introduced by adding an ignored field.

**Normative fix:** “Consumers MUST ignore unknown noncritical fields and unknown event types, but MUST deny operations requiring unsupported security semantics. v1 MUST NOT introduce authority or restrictions whose correctness depends on older consumers interpreting a new field. Unknown org kinds MAY be displayed as generic units but MUST NOT grant kind-based privilege. Missing, null or wrong-type required authorization fields MUST invalidate the authorization context; unknown permissions MUST never grant access.” Publish a required-field schema and duplicate-member/duplicate-JSON-key policy. Feature negotiation/critical extension lists must precede any semantics-changing extension, otherwise use v2.

**Vectors:** unknown display field accepted; `permissions:null`, `platform_admin:"false"`, malformed `path`, duplicate org entries rejected; unknown kind grants no special authority; unsupported critical extension rejected.

### E06 — MAJOR — VERIFIED — Permission grammar is contradictory and identifier equality is underspecified

**Evidence:** §2 (37–43) forbids dots through the segment regex while explicitly allowing dotted resources. App id requires two characters while the permission app segment permits one. “≤64 chars” gives no byte/code-point interpretation or exclusions for IDs. Current `server/acl.ts:47,52–57` rejects dots and single-character resource/actions. No normalization or reserved namespace policy is given.

**Impact:** a TS validator and a Go validator disagree on valid catalog keys and international IDs; URL/log escaping and Unicode normalization can accidentally merge identities.

**Normative fix:** “App = `[a-z][a-z0-9_-]{1,31}`; action = `[a-z][a-z0-9_-]{0,31}`; resource = dot-separated nonempty components each `[a-z][a-z0-9_-]{0,31}`, total at most 128 ASCII bytes. Permission = exactly app `:` resource `:` action, matched case-sensitively byte-for-byte. Dots convey namespace only, never wildcard authority. User/org ids MUST be nonempty ASCII strings of 1–64 bytes from a published safe alphabet; clients MUST NOT trim, case-fold, Unicode-normalize or decode them before comparison. Specify reserved names separately.” Keep the chosen actual issuer ID alphabet compatible; this is a proposed restriction before v1 freeze, not permission to rewrite existing IDs.

**Vectors:** accept `ab:box.firmware:read`, reject `a:box:read`, `ab:box..firmware:read`, uppercase, embedded colon, spaces and wildcards; pin component/total boundaries and 64/65-byte ID boundaries.

### E07 — MAJOR — VERIFIED — Hierarchy invariants and mutation atomicity are not defined

**Evidence:** §3 and §4.3 (47–57,95–97) provide depth cap/cycles/path but do not define depth counting, missing-parent policy, deletion, cross-tree reparenting, ancestor order consistency or transaction/concurrency semantics. Current `server/acl.ts:25–28,93–96,122–140` has only local ceilings and no hierarchy traversal or claimed fields. Parent mutation “at next refresh” leaves mixed token and lookup ancestry unspecified.

**Impact:** TS and Go compute different `isWithin`, empty-ceiling and reparent outcomes; two concurrent acyclic checks can create a cycle. A 10k-unit hierarchy cannot safely be changed incrementally without snapshot rules.

**Normative fix:** “Root depth is 0. `parent_id` MUST reference an existing nondeleted org or be null. A path MUST contain distinct ids, start at the root, end in self and have penultimate id equal to nonnull `parent_id`. Reparent MUST atomically validate the entire resulting subtree, enforce the advertised depth cap and prevent cycles under concurrent writes; failure leaves the old tree unchanged. Deletion of an org with children MUST be rejected. Membership MUST NOT be created or removed by reparent. Every token and org-list snapshot MUST use one coherent hierarchy revision.” Define moving to root as explicit `parent_id:null`, and document visibility only for newly issued snapshots (old tokens remain boundedly stale).

**Vectors:** root `[A]`; child `[A,B]`; self-parent, missing parent and A↔B concurrent move reject; depth 8/9 boundaries; moving a subtree checks deepest descendant; descendant membership unchanged.

### E08 — MAJOR — VERIFIED — Nested ceilings and multi-role composition need a total algebra

**Evidence:** §3 says child own ∩ parent effective; §4.4–5 allows multiple roles but does not explicitly define union vs intersection, missing vs empty ceilings, root seed, deny precedence, wildcard expansion or role deletion/rename. Current code unions roles then applies only the local ceiling (`server/acl.ts:132–140`); wildcard local rules exist at 95–96 but the contract does not define them.

**Normative fix:** “Membership grants are the UNION of its roles' grants. Effective permissions are that union intersected with the audience catalog and EVERY ceiling along the root-to-self path. An absent or empty ceiling grants NOTHING; unrestricted authority MUST be explicit. If stored wildcards are supported, expand them against the current catalog before intersection; tokens MUST contain exact permission strings only. There are no deny rules in v1. Role names are not authority; deleting a role removes its grants at next issuance; a rename preserves stable internal role identity or is explicitly delete/create.” Pin role-name syntax including rejection/escaping of commas because the upstream storage is comma-delimited (`better-auth/dist/plugins/organization/permission.mjs:4`; `routes/crud-members.mjs:276`).

**Vectors:** roles {read}/{write} yield both; parent {read} narrows child {read,write} to read; missing ancestor ceiling yields empty; no parent membership inferred; newly cataloged permission appears under wildcard only if explicitly intended.

### E09 — MAJOR — VERIFIED — Overflow does not bound the token and has no interoperable authorization fallback

**Evidence:** §4.6 (102–105) says active-org-only when token exceeds 6 KiB, but never defines active-org selection, selection when none/many, or a single active org exceeding the limit. It does not define wire-byte measurement, endpoint response, pagination or freshness. §10.2–3 requires `orgs[]` for checks, so an unmodified `can()` denies users' nonactive orgs despite fetching a list. Current `/v1/me` is cookie-authenticated (`shared/api.ts:70,79`), not the promised bearer `/v1/me/orgs`.

**Normative fix:** “Budget means 6144 bytes of the complete compact serialized JWT, measured after signing. No issued v1 access token may exceed it. `orgs_overflow:true` means token `orgs` is NOT exhaustive. Omit org claims entirely if even the selected org does not fit. BFFs MUST resolve omitted org authorization through the specified bearer-authenticated, audience-bound endpoint; a partial page MUST NOT be treated as a complete list.” Specify `{items,next_cursor,snapshot_revision,expires_at}`, stable ordering, consistent snapshot pagination, bounded page size and an SDK resolver distinct from pure local `can`. Bind responses to token subject/audience and define fail-closed behavior on error; do not accept arbitrary `aud` to broaden grants. Prefer active-org tokens with explicit selection and endpoint verification over stuffing every site into tokens.

**Vectors:** encoded JWT exactly 6144/6145 bytes; no active org; active org alone over budget; overflow with empty `orgs`; requested authorized nonactive org resolves; wrong-audience lookup denies; duplicate/missing pages cannot produce a complete snapshot; removed membership during pagination follows one specified revision.

### E10 — MAJOR — VERIFIED — Desired-state registration is unsafe across rolling versions and unknown-field evolution

**Evidence:** §1.2 permits new fields; §7.1,3,5 (180–187) defines replacement and only optional `If-Match`. An older deployment can replace a newer manifest, dropping permissions or future configuration it never understood. Confirmation syntax is separate from the full permission grammar; concurrency and equal-body semantics are undefined. Current implementation always deletes/reinserts and audits (`server/acl.ts:59–66`), returns only a count (`server/main.ts:87–92`) and uses the old body shape (`shared/api.ts:37–38`).

**Normative fix:** “Replacement applies only to the explicitly versioned registration manifest, not platform-managed OAuth/login policy or unknown server extensions. Existing resources MUST require a strong `If-Match`; missing precondition returns 428, mismatch 412. Creation MUST use `If-None-Match:*`. The manifest revision MUST NOT roll back without explicit operator authorization. Arrays representing action sets are deduplicated and sorted; object key order is irrelevant; equal normalized desired state MUST preserve ETag and emit no audit mutation. Destructive confirmation lists canonical full permission strings and is validated atomically against the compared revision.” Separate operational approval fields from desired-state content. Define how metadata unknown to older clients is preserved (PATCH or server-managed namespace), rather than silently erasing it.

**Vectors:** concurrent same-ETag writers yield one success; old deploy without ETag fails; reordered actions/body keys is no-op; confirmed removal with stale ETag fails; old client cannot erase a new server-managed field.

### E11 — MAJOR — VERIFIED — Audience mutation and stale-grant resurrection violate durable permission identity

**Evidence:** §2 states a permission never changes meaning; §7 permits desired-state audience replacement and intentionally restores grants when a permission reappears (183–187). `server/acl.ts:62` updates the audience in place. Neither app retirement/recreation nor audience migration nor permission tombstones are defined.

**Impact:** a retired permission reused years later can restore old grants to a different operation; an audience rename invalidates clients without `nv` changing. An HTTPS URL alone permits fragments/userinfo/queries and does not establish bytewise comparison rules.

**Normative fix:** “App ids and permission identities MUST never be reassigned, including after deletion. An audience MUST be immutable after first registration; migration creates a new audience/client binding with an explicit overlap/deprecation plan. Audience values MUST be absolute HTTPS URIs without userinfo or fragment and MUST be compared exactly as registered. A removed permission is tombstoned; restoring it restores grants ONLY through an explicit audited restoration of that same semantic identity. Changed meaning requires a new permission string.” Distinguish temporary withdrawal from permanent retirement. Descriptions MAY evolve without changing meaning.

**Vectors:** deleted app id cannot be claimed by a new owner; audience change gets conflict; same-permission explicit restoration preserves original semantics; reused string for a different action rejects; trailing slash/case differences do not silently normalize into matches.

### E12 — MAJOR — VERIFIED — Registration credentials lack a specified machine-token profile

**Evidence:** §7.2 requires `client_credentials` scope `apps:register:{app}`, but §4 presents all access tokens with human identity/org/session fields, while §10 says scope every query through org membership. `server/auth.ts:48` configures only OIDC scopes and `server/main.ts:35–42` uses a shared secret, not such grants. The provider supports `client_credentials` (P:6931–6934) and uses the client id as `sub` for nonuser grants (P:1528); that is not a human identity.

**Normative fix:** “Human and machine tokens are distinct validated profiles. Machine tokens MUST include `nv`, exact registration-API audience, `client_id`/`azp`, `sub` identifying the client, `scope`, issuance and expiry, and MUST NOT imply human membership or `platform_admin`. Registration MUST verify the client-to-app binding and exact granted `apps:register:{app}` scope; possession of a token issued for the target app API is insufficient. Define issuance authorization, credential rotation/revocation and accepted client-auth methods.” Do not invent org memberships for CI jobs. Reserve scope grammar independently from permission grammar.

**Vectors:** app A credential cannot register B; A API-audience token fails registry auth; user token with a similarly spelled permission fails machine profile; correct machine token has no required human `sid`/email/orgs.

### E13 — MAJOR — VERIFIED — Event delivery and invalidation cannot be implemented from §8

**Evidence:** §8 (189–194) specifies only types, HMAC label, per-subject ordering and dedup id. No payload/envelope, subject format, sequence, authorization revision, timestamp units, signature bytes, retry/retention, key rotation or resync protocol exists. §6.4 recommends these events for instant cut-off. Current source has audit rows but no durable event delivery (`server/acl.ts:28–32,115–117`; pre-write audit is not a committed change notification).

**Normative fix:** “Events MUST be committed atomically with the state change via a durable outbox. Envelope MUST contain stable `id`, event schema version, `type`, canonical `subject`, monotonic per-subject `sequence`, RFC3339 UTC `occurred_at`, authorization revision and typed `data`. Ordering applies to first delivery per subject; retries MAY arrive late and consumers MUST ignore already-applied sequences. On gaps, consumers MUST resynchronize authoritative state; event loss/retry exhaustion MUST NOT silently preserve a security-critical grant.” Define the resync API and publication SLA separately from authorization guarantees. “Sign exact ASCII timestamp + `.` + exact raw HTTP body using HMAC-SHA256; define timestamp seconds, signature encoding, constant-time comparison, permitted skew, signed key id/rotation overlap, retry horizon and durable dedup retention. Unknown types MUST still advance/record sequence without gaining authority.” Name all affected subjects for role/ancestor changes, or require revision invalidation rather than unbounded fanout.

**Vectors:** identical raw bytes give identical signature across Go/TS; whitespace modification fails; expired/future timestamp fails; duplicate id no-ops; seq 3 before 2 triggers repair; old retry after 4 cannot restore a grant; committed reparent invalidates descendant ancestry even when only one org event is delivered.

### E14 — MAJOR — VERIFIED — Error handling and factor evolution have no complete wire/state model

**Evidence:** §9 (198–203) lists an illustrative problem object and sample codes but no status matrix or per-code data. §5.5 sends `{next,challenge}` and maps that value directly into `/v1/login/{step}`; schemas, transaction binding and continuation expiry are absent. Unknown `next` redirect fallback does not say how to cancel/retain the pending transaction or resume the original OAuth state. Fixed English strings cannot be the localization contract for future languages.

**Normative fix:** “Error behavior MUST be driven by HTTP status and stable machine `code`, never localized `title`/`detail`. Publish a status/code table including 400 validation, 401 authentication, 403 authorization, 409 domain conflict, 412 stale precondition, 428 missing precondition, 429 rate limit and 503 temporary unavailability. Unknown code retains the HTTP class semantics and MUST NOT trigger unlimited retries. 429/503 retry guidance uses `Retry-After`; 401 includes the appropriate authentication challenge. Field violations use a specified extension array with JSON-pointer locations; sensitive credential errors MUST be indistinguishable in code/status/body policy.” Define `type` URI construction and correlation id without leaking internals. “Login continuation MUST be an opaque expiring transaction bound to client, OAuth state and PKCE. Supported steps have typed request/response schemas; unknown steps cause bounded redirect fallback retaining validated OAuth intent, never a dynamically trusted arbitrary endpoint. Templates own localized messages keyed by stable codes; text MAY change without a contract major.”

**Vectors:** unknown 409 code does not reauthenticate/retry forever; 503 honors Retry-After; malformed body has consistent pointer paths; nonexistent account/wrong password share public error; unknown factor resumes a signed original request or safely restarts; expired continuation cannot be redeemed with another client.

### E15 — MAJOR — VERIFIED — Compatibility timeline and SDK release majors lock operators into avoidable breaks

**Evidence:** §1.3–6 (24–30) offers at least 90 days but no negotiated activation, inventory or telemetry-based retirement condition. Package major MUST equal contract major, precluding an SDK's independent API/toolchain breaking release without `nv:2`. Offline/staggered partner integrations can outlast the minimum window. §3's proposed inheritance minor would alter effective-authority meaning unless constrained (E05/E08).

**Normative fix:** “Clients MUST explicitly register their supported contract majors/capabilities; the issuer MUST NOT silently switch a client. Support retirement requires published dates, identified client owners and observed migration or explicit disabling of unmigrated clients; 90 days is a minimum, not automatic permission to switch. SDK versions follow their own semver and advertise supported wire majors; a package API/runtime breaking change MUST NOT force a wire-major change. Wire-major changes MUST include machine-readable migration vectors and dual verification tests.” Inheritance may be added only as server-side expansion into the existing exact-org grant model with unchanged verifier semantics and explicit opt-in; otherwise v2.

**Vectors:** old pinned client still receives v1 during rollout; unsupported negotiated major fails provisioning, not live user requests; SDK v2 can continue verifying `nv:"1"`; an added restriction cannot be ignored by v1 as harmless additional data.

### E16 — MINOR — VERIFIED — Examples and required token fields are not a publishable schema

**Evidence:** §4 example (67–85) uses root-origin issuer while `server/main.ts:17`, `shared/guide.ts:6` and P:1542 use `/api/auth`. Ellipsis IDs are illustrative, not valid fixtures. The ID-token rule (109–110) is ambiguous about whether standard OIDC claims remain present and whether `email_verified` is an identity field; current `server/auth.ts:53–55` explicitly emits orgs into ID tokens. The issuer shape can be deliberately changed, but not copied unqualified into clients.

**Normative fix:** “The canonical issuer is configured per environment and MUST exactly equal discovery and all tokens; examples are nonnormative. Define the access-token and ID-token JSON schemas separately, preserving mandatory OIDC claims; ID tokens MUST NOT carry authorization orgs. Publish concrete signed fixtures (no ellipses), required/optional/nullability rules and expected verification results.” List which fields differ for machine tokens (E12).

**Vectors:** exact configured issuer accepted, origin-only/path-only mismatch rejected; ID token retains `iss/aud/exp/iat/sub` but no `orgs`; literal illustrative values never enter the fixture suite.

### E17 — MAJOR — VERIFIED — “Every normative rule has a vector” is currently unsupported

**Evidence:** §1.7 and opening status (CONTRACT.md:3–4,31) name `contract/vectors/`. Static directory census finds only CONTRACT.md and review files; no vectors directory or TS/Go conformance packages exist in this contract directory. This is a verified missing release artifact, not a failed test run.

**Normative fix:** “Tagging `contract-v1.0.0` is gated on a versioned schema, immutable golden-vector manifest mapping each MUST to acceptance/rejection cases, and CI evidence that independently implemented TS and Go packages agree. Vectors MUST include verification time, configured issuer/audience, JWKS, encoded token, lookup responses and expected error/authorization result.” Cover negative and boundary cases above; pin canonical sorting, integer time, duplicate keys and malformed nested values. Future-proofing depends on executable agreement, not the sentence promising it.

**Vectors:** the release manifest enumerates every rule; a missing vector/SDK implementation blocks release. Deliberate string-only-audience, inherited-membership and partial-overflow mutations must be caught by both packages.

## Checked and sound

- Stable opaque subject/org ids, no email/slug authorization (§2), are the correct long-lived identity boundary. Alphabet/equality details remain E06.
- Exact permission checks and explicit request org scoping (§10) avoid role-name coupling and first-org confusion. Role union/cap semantics still need E08.
- Explicit non-inherited membership (§3) is a safe default. Root-first path including self is sufficient for ancestry checks when validated and snapshot-consistent (E07).
- Audience-specific grant projection, catalog intersection, sorted/deduplicated permissions (§4.5) match the direction of `server/acl.ts:124–140`; nested ceilings are an extension, not present behavior.
- Dependency defaults to EdDSA (`J/adapter.mjs:6–12`) and serves JWKS with key ids and expiry grace (`J/index.mjs:115–139`). Algorithm allowlisting is sound; define operational rotation overlap and cache TTL before production rather than assuming refetch-on-miss alone covers outages.
- Unknown-`kid` refetch at most once per 60 seconds (§10.1) bounds a common unauthenticated fetch amplifier. Publish future keys before use for at least this cooldown plus propagation time.
- Native OAuth code flow uses S256 checks (P:8361–8370), signs authorization continuation (P:8504–8516), binds codes to user/session/query (P:8465–8490), and adds issuer to callback. These are stronger primitives than inventing a ticket parameter.
- Refresh rotation uses an atomic conditional update for claiming the old row (P:1756–1771); identical retry replay is request-bound and encrypted (P:1916–1925). This does not establish strict family invalidation or absolute lifetime (E03).
- BFF-only web clients and first-party restrictions on password collection (§5/§10) are sound boundaries. Native clients exist in the published guide; v1 should explicitly name whether they are in scope rather than treating “browser-only SPAs unsupported” as “all public clients unsupported.”
- ID-token/authorization separation (§4), distinct OAuth vs application error models (§9), path-versioned application APIs and explicit deprecation (§1) are good choices once precise schemas and compatibility gates are added.

## §11 recommendations

**Q1 — Defer inheritance.** Keep explicit membership and union-of-roles in v1. It avoids privilege propagation across reparenting and matches the current storage. If a real customer needs inheritance, define explicit server-expanded effective grants with provenance, ceiling intersections and revocation semantics first; do not add a verifier-dependent security meaning as an ignored minor field. Nested org structure does not imply nested membership.

**Q2 — Keep 6 KiB as a measured deployment budget, not a proof of scalability.** Count the complete encoded signed JWT and verify actual proxy/header limits (including cookies/other headers) on the production path. Prefer explicitly selected org context for authorization. A bearer-authenticated `/v1/me/orgs` is a reasonable discovery/resolution endpoint only with audience binding, bounded consistent pagination and freshness/SDK resolver rules in E09. A single org with thousands of permissions still needs a bounded fallback. Ten thousand physical boxes should not produce ten thousand token grants.

**Q3 — Keep resource instances in the consuming app.** Use stable org/unit ids in central authorization, exact coarse-grained permissions in tokens, and app-owned site/box/resource ACLs for resource-instance decisions. Check both org scope and resource ownership. Do not create one permission per box or encode site lists in JWTs; that couples IdP scale and token grammar to every product's data model. Introduce centralized fine-grained policy only when a demonstrated cross-product ownership requirement justifies it.

**Q4 — Recommend hosted redirect with per-client branding.** This is the interoperable OAuth/OIDC approach, retains central SSO/MFA and avoids teaching users to give the identity password to every service. The current dependency already implements it. This recommendation conflicts with ratified D4 and therefore needs an explicit user decision: do NOT silently override D4. If D4 stands, first-party-only BFF relay is an explicit security exception and new protocol extension, not a library option; require the bounded adapter proof and full continuation contract in E04/E14. New factor support should not require inventing another password-grant-like API per service.

## Verification limitations

Static findings are verified against the named text/source, not runtime exploit demonstrations. No builds or tests were executed. Proposed vectors are acceptance criteria, not executed results. Final git inspection showed no tracked diff; concurrent untracked additions were `contract/CONSOLE.md` and `contract/review/R1-consumers.md`, alongside the pre-existing security report and this report. They were not edited or reviewed here. Finding-heading census: 17 findings, all VERIFIED; 2 BLOCKER, 14 MAJOR, 1 MINOR.

VERDICT: REVISE (2 blockers, 14 majors, 1 minors)
