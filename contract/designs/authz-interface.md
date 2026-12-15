# AuthZ interface: AuthZEN evaluation API, RAR authorization details, CAE posture

**Status:** draft — review pending. **Measured on:** main @ 91fc11d (file:line citations below are at this commit). **Owner decision (2026-12-11):** follow open standards where they exist — AuthZEN, RFC 9396 (RAR), and the continuous-access-evaluation posture — instead of inventing a private authorization interface or swapping the internal engine.

## Summary

The auth server's internal authorization model stays exactly as it is: org-tree ancestry, path ceilings, capability checks, step-up (all in `server/acl.ts` and `server/engine.ts`). What changes is the **outward interface**, which adopts three open standards so relying parties (RPs — the ucollect apps and anything else in the fleet) integrate against contracts, not our private shapes:

1. **AuthZEN Authorization API** (OpenID Foundation AuthZEN WG) — expose the existing evaluator as a standard Policy Decision Point: `POST /v1/authz/evaluation` and `POST /v1/authz/evaluations`.
2. **RFC 9396 Rich Authorization Requests** — carry the per-org permission sets (acl templates already in `acl_attachment`) as `authorization_details` in issued app machine tokens.
3. **CAE posture** — document the freshness contract we already implement (per-request re-evaluation, short token TTL, `endSessions`), instead of building an event-push system we don't need.

Explicitly rejected: replacing the internal model with a Zanzibar engine (OpenFGA/SpiceDB/Keto), swapping to an all-in-one IdP (ZITADEL/Keycloak/Ory), or OPA/Cerbos sidecars. The internal checks are transaction-coupled to the writes they gate and shaped to a domain (path-ceiling intersection with soft-delete ancestry eligibility) that generic tuple languages express poorly; a rewrite is regression without capability.

## Measured today

- `chains()` (server/acl.ts:509): recursive CTE per org — ancestor path, cycle-safe (≤ 8 depth), `eligible` = every ancestor active + rooted + acyclic. Deleted or blocked ancestry poisons descendants.
- `pathCeiling()` (server/acl.ts:520): effective permission of an org for one app = the app's catalog ∩ every ceiling along the ancestor path (CONSOLE §3.5, §4.4).
- Capability checks per route: `platformCapability` / `tenantAdmin` / `policyAdmin` at engine.ts:94, 323, 340, 569–811 (`auth:app:manage`, `auth:org:manage`, `auth:system:read`, `auth:audit.pii:read`, …).
- Resource grants: `acl_template` + `acl_attachment` (acl.ts:408, engine.ts:573) — per-org permission sets granted to apps, with diff/confirm/revoke flows.
- Step-up on destructive routes: `stepUpRoute` (engine.ts:517) + `ConfirmUserAction` in the console.
- Freshness: every authenticated request re-checks the subject and ancestry (main.ts:341); `endSessions` runs inside suspend/delete transactions (engine.ts:1049, 313).

## 1. AuthZEN evaluation API

### Endpoint and shapes

`POST /v1/authz/evaluation` and `POST /v1/authz/evaluations` (batch) on the engine origin, per the AuthZEN Authorization API draft:

```json
{
  "subject":  { "type": "user", "id": "…" },
  "resource": { "type": "org", "id": "…" },
  "action":   { "name": "auth:app:manage" },
  "context":  { "app": "partner-portal" }
}
```

Response: `{ "decision": true, "context": { "reason_admin": "platform capability granted" } }`. Batch requests evaluate each query independently; cap at 50 queries per call.

### Mapping to the existing evaluator

| AuthZEN field | Our decision path |
|---|---|
| `subject.type = "user"` | the authenticated user (verified from the PEP's token, see authN below) |
| `resource.type = "org"` | `tenantAdmin` / `orgAccess` / `chains().eligible` |
| `resource.type = "app"` | `pathCeiling(path, app)` ∩ catalog |
| `resource.type = "platform"` | `platformCapability(user, action.name)` |
| `action.name` | a capability string from the existing vocabulary (`auth:*`) or an `apps:*` scope |
| `context.app` | constrains org evaluations to one app's ceiling (defaults to all) |

### Security model (the part that must be right)

- **PEP authentication**: the calling RP authenticates with its app machine token (the `apps:register` audience machinery already exists). Evaluation requests are authenticated app calls, not anonymous ones.
- **Scope confinement**: an app may only evaluate (a) permissions of users within orgs it holds `acl_attachment` grants for, and (b) ceilings on its own catalog. Cross-app and platform-capability queries are refused `403` — an RP cannot probe an arbitrary user's platform privileges through the PDP. Platform-scoped evaluation (`resource.type = "platform"`) requires the platform staff capability and answers only about the caller's own subject.
- **Read-only by contract**: evaluation never mutates, never debits step-up attempts, and never widens access — it answers the same question the route guards already ask.
- **No PII in decisions**: `context.reason_admin` returns coarse reason codes (`ancestry_blocked`, `capability_absent`, `org_deleted`), never names or emails.
- Subject types beyond `user` (`device`, `agent`) are **non-goals for v1** — they enter when ucollect's object model needs them, behind the same endpoint.

### Non-goals (v1)

Push/event subscription to PEPs (the WG discusses SSE transports — revisit when RPs ask); arbitrary third-party policy bundles; relationship sync from RPs (RP-held objects stay in RP databases; we answer org/app capability questions, which is what we hold).

## 2. RAR — authorization details on issued tokens

RFC 9396 `authorization_details` entries, type `noovoleum.acl`, issued in **app machine tokens** (client-credentials on the `/v1/apps` audience, which already exists):

```json
"authorization_details": [{
  "type": "noovoleum.acl",
  "org_id": "…",
  "permissions": ["partner-portal:box:read", "partner-portal:box:scan"]
}]
```

- Source of truth at issue/refresh time: the app's `acl_attachment` grants ∩ `pathCeiling` for that org — the same intersection the AuthZEN PDP answers with, so token payload and PDP can never disagree about policy, only about freshness.
- **Freshness horizon**: grant changes (template edit, attachment revoke, ceiling change, org deletion) take effect in the payload at the next refresh; hard horizon = access-token TTL. The AuthZEN PDP exists precisely for RPs that need better than TTL freshness.
- **Size guard**: permission arrays are bounded by the catalog intersection; a hard cap (e.g. 200 entries per org, 50 orgs per token) truncates with a `truncated: true` marker so an RP can fall back to PDP evaluation rather than silently under-scope.
- Revoked/deleted org → the org's entry is omitted, never carried with stale permissions.
- User tokens do **not** carry `authorization_details` in v1: users interact through the console, which evaluates server-side per request. Extending to user tokens later is additive.

## 3. CAE posture

What exists and stays: per-request subject + ancestry re-evaluation on every engine route (main.ts:341); `endSessions` inside suspend/delete transactions; short access-token TTL; step-up freshness on destructive actions.

The documented contract to RPs:

1. Token payload (`authorization_details`) is a **cache**, authoritative only for its TTL.
2. Authoritative authorization = the resource server re-validating via its own engine call, or the AuthZEN PDP for delegated checks.
3. Grant/policy changes propagate at worst within the access-token TTL, at best immediately (server-side re-evaluation).

Non-goal for v1: a push/event subscription channel (CAE-style event feed). The AuthZEN endpoint plus short TTLs deliver the practical outcome; add an event feed only if an RP demonstrates a real gap.

## Interaction with pending designs

- **D8 elevated request** (queued): the elevated-request capability ("who may request/approve an owner addition or role change") is a new capability in this same tree — its design (contract/designs/elevated-request.md, pending) must reference this doc's capability vocabulary and the AuthZEN surface for RPs that need to display pending elevations.
- The PDP adds no new capability strings; it exposes the existing ones.

## Glossary

- **PEP** (policy enforcement point): the RP / resource server that enforces a decision.
- **PDP** (policy decision point): this auth server's AuthZEN endpoint.
- **Ceiling**: the maximum permission set an org grants for one app (`pathCeiling`).
- **Eligible org**: rooted, acyclic, every ancestor active (`chains()`).
- **Step-up**: per-action second-factor confirmation gating destructive writes (`stepUpRoute`).

## References

- AuthZEN Authorization API 1.0 (OpenID Foundation AuthZEN WG, draft).
- RFC 9396 — OAuth 2.0 Rich Authorization Requests.
- CONSOLE §1–§4, APPROVALS §8.5, ENGINE-IMPLEMENTATION route notes.
