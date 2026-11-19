# App control and live authorization — draft

User direction: central app onboarding; app exposes permission registry for auth to consume; permission changes take effect ASAP. Proposed details below are not yet a reviewed normative contract or implementation.

## Confirmed product constraints
- ucoappadmin is organization-scoped. Noovoleum owns the system; Nusantara receives delegated access to its organization, not system-owner authority. Application access never implies access to another organization's records.
- Some delegated changes require Noovoleum approval, including adding/modifying stations and controlled pricing changes. Separate permission to propose a change from permission to approve/apply it. Approval is a later business-workflow gate, not a side effect of a role or permission template. Until implemented, a gated change must remain restricted to authorized Noovoleum operators; do not enable an ungated partner write path.
- Authorization and approval are distinct: permission to request a change does not authorize committing it. Auth supplies identity and scoped capabilities; the owning application enforces its business workflow. These requirements do not yet choose where approval records are stored or whether future MCP approvals share infrastructure.
- Pricing has distinct app-level, organization-level (including Noovoleum and Nusantara), and other not-yet-defined kinds. Do not collapse these into one global price or infer inheritance, precedence, fallback, or override rights. Keep scope/kind explicit; pricing values and resolution belong to the pricing domain, not JWT claims or the permission registry.
- Reusable permission templates must retain explicit organization scope and inherited ceilings; attaching a template cannot bypass Noovoleum approval requirements or grant platform ownership.

## Subsequent discussion superseding initial proposals
- Prefer RFC 9728 protected-resource discovery. A richer permission manifest remains an extension; `/.well-known/permissions.json` is the preferred manifest convention if needed, not a claimed registered standard. The product-specific URL in the original slices below is superseded.
- Default direction is signed change notifications with local enforcement, durable delivery and bounded cache freshness, not a remote decision on every request. OIDC back-channel logout handles session termination; CAEP/SSF is the standards candidate for authorization-change notifications. Strict online decisions remain available for operations requiring current-state enforcement. Exact freshness limits and notification contracts remain draft.
- IAM is the architectural precedent: application action catalogs, org-scoped policies/templates, inherited permission ceilings and delegated administration. This does not adopt AWS IAM JSON syntax or replace the existing authorization engine.

## Existing foundation
- CLI creates app, immutable audience and bound confidential OAuth client.
- In Registered apps, platform app managers can set or clear launcher URLs; the permission catalog remains read-only (web/src/console/pages/apps.tsx).
- CONTRACT §8 conditional manifests implement normalization, version/CAS, removal/restore confirmations and tombstones.
- POST /v1/decisions verifies machine + same-client user token, checks current session/user and evaluates current ACL in a read snapshot (server/main.ts). Offline JWT verification does not do these current-state checks.

## Proposed slices
1. App onboarding UI and protected administrative API: name/id, audience, exact redirects, registry URL. Require current platform capability; do not extend the legacy global admin flag. Generate credentials shown once; rotate through existing mechanism. Disable/audit actions. Mockup approval before real UI changes.
2. Pull permission discovery: app serves HTTPS GET /.well-known/noov-permissions.json using the existing versioned manifest format. Register one exact source per app. Auth refreshes on demand and periodically; optional machine-authenticated notification requests a fetch rather than supplying arbitrary data/URLs. Scoped fetch credentials held server-side if required. App can define available permissions, NEVER assign grants, change audience or raise org ceilings.
3. Reuse conditional manifest application: fetch -> validate bound app identity + schema -> staged diff -> existing registerApp path. Preserve stale-version protection/tombstones/removal and restore confirmations. No grant edits from registry. New permissions are inert until granted; wildcard expansion remains subject to the existing contract and requires explicit disclosure in the diff. Fetch failure retains last valid manifest, surfaces stale/error status and never empties the catalog. Record source version, hash and last successful fetch. Removal/restoration stays pending until authorized confirmation.
4. Live authorization: make SDK online authorization (existing decisions endpoint) the default for actions requiring ASAP enforcement; check every request without positive caching. Offline JWTs remain useful signed identity/claim snapshots but do not promise immediate revocation. No global signing-key rotation for an individual user. Ending sessions/revoking refresh tokens is separate from recomputing current permissions.

## Fetch trust boundary
Operator controls exact registry endpoint; app notification cannot choose it. HTTPS/certificate verification, no redirects, bounded response size/time, validated manifest, no userinfo in URLs. Reject loopback/link-local/metadata targets, unsafe ports and DNS rebinding. Private fxcluster service sources require an explicit operator-controlled destination allowlist/egress policy, not a blanket private-network exception. Do not forward caller cookies/tokens. Test destination resolution and connection binding; a preflight DNS check alone is insufficient.

## Revocation semantics
- ACL edit commits atomically with audit (and durable event if events are introduced).
- An online decision whose snapshot starts after that commit sees the new grants; no promise to cancel an already-authorized in-flight side effect.
- No positive decision cache for strict mode; auth/network failure denies or reports unavailable, never falls back to JWT claims.
- Downstream apps must use the SDK online check for every protected action, including existing app/BFF sessions. Consumer-local Casbin checks from stale claims alone are not strict mode.
- Removal denies without requiring logout; additions appear on next online check, even if JWT claims are old. UI may refresh claims for display.
- Streaming/long-running work requires reauthorization at operation boundaries; queued destructive work checks immediately before execution.
- Invalid JWT/session/client remains refused, and a request cannot supply a different subject/client to gain authority.
- Revision checks/webhook invalidation may optimize later, but polling/TTL/event-only invalidation provides bounded staleness, not zero-staleness. A failed event delivery cannot leave grants valid indefinitely.

## Acceptance
Real-server/SDK proof: issue token and app session, revoke/change role/ceiling/membership while token remains cryptographically valid; next post-commit online request denies. Addition becomes usable without re-login. End session, ban and disable client also deny. Test dependency outage/no JWT fallback, cross-client and unrelated-org refusal, ancestor changes and in-flight semantics. Registry tests: old rollout cannot overwrite new manifest, timeout retains catalog, removal requires confirmation, cross-app source binding, redirect/DNS-rebinding/metadata/oversize rejection. Mockup + independent security review before claiming design approved; full gates and fxcluster deployment verification before delivery.
