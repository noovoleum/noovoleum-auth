# Key rotation request (f3e-2)

**Status.** Implemented in this PR. This design makes the System console able to ask for signing-key rotation without giving the runtime database role any write path to signing keys.

## Problem and decision

Signing keys are high-value because JWKS publishes every stored row. The existing runtime-role proof therefore keeps `signing_key` and `signing_key_rsa` read-only to the runtime role ([test/proofs.test.ts:3136-3184](../../test/proofs.test.ts#L3136-L3184)). A direct console rotation route cannot write those tables without breaking that invariant.

The chosen model is a deferred, owner-materialised request:

1. A platform-security operator chooses `ES256` or `RS256`, passes step-up, and commits a pending `key_rotation_request` row and its `key_rotation.requested` console audit row in one transaction.
2. The request stores the operator id, algorithm, creation time, state and an opaque reference to the spent step-up proof. It never stores key material.
3. An operator later runs `cli key rotate --requests` with the owner/migration database role. That command locks the oldest pending row, publishes through the existing `addKey` path, marks the row done, and commits key, state and `key_rotation.completed` audit evidence atomically.
4. A failure before commit is marked failed in a separate owner transaction with a stable error name, never a raw exception message. A commit whose outcome is uncertain is left for a later operator run instead of being marked failed.
5. No scheduled owner job is built here. Requests wait for an operator run. A later migrate-step integration or scheduled owner job remains an owner decision.

This is intentionally smaller than an automatic rotation system. It does not change token algorithms, key retirement, `ID_TOKEN_ALG`, event delivery, or access-token signing.

## Sequence

```mermaid
sequenceDiagram
    participant O as Platform security operator
    participant W as System console
    participant E as Engine/runtime role
    participant D as PostgreSQL
    participant C as Operator CLI (owner role)
    participant K as Signing-key table
    O->>W: choose algorithm, Request rotation
    W->>O: step-up dialog
    O->>W: authenticator or emailed code
    W->>E: POST /v1/engine/system/key-rotation-requests
    E->>E: capability, origin, body and step-up checks
    E->>D: transaction: spend proof; insert pending request; write request audit
    D-->>E: commit
    E-->>W: 201 {id}
    Note over D: request remains pending; no key exists yet
    C->>D: cli key rotate --requests
    C->>D: lock ACL fence and oldest pending row
    C->>K: insert generated key (not_before = +24h)
    C->>D: mark request done; write completion audit; commit
    C-->>C: print kid
    W->>E: GET /v1/engine/system
    E-->>W: key inventory plus pending/done/failed requests
```

## Data flow diagram

```mermaid
flowchart LR
    operator[Platform security operator] --> browser[System console]
    browser -->|session, Origin, alg, step-up code| route[Engine rotation-request route]
    route --> fence[ACL revision fence]
    fence --> request[(key_rotation_request)]
    route --> audit[(acl_audit)]
    cli[cli key rotate --requests\nowner/migration role] --> fence
    fence --> request
    cli --> keys[(signing_key / signing_key_rsa)]
    cli --> audit
    runtime[Runtime database role] -->|INSERT/SELECT only| request
    runtime -. no INSERT/UPDATE/DELETE/TRUNCATE .-> keys
    jwks[JWKS/signing] -->|SELECT only| keys
```

## Controls

| # | Control | Implementation and evidence |
|---|---|---|
| 1 | Requests are additive and carry exactly the operational facts needed: id, requester, algorithm, creation time, state, proof reference, done/failed time, error and resulting kid. | DDL and state trigger in [server/key-rotation-requests.ts:18-85](../../server/key-rotation-requests.ts#L18-L85). |
| 2 | A request is created only as `pending`; terminal rows cannot return to pending, immutable request fields cannot change, and a terminal state must carry its matching outcome fields. | The guard trigger in [server/key-rotation-requests.ts:35-77](../../server/key-rotation-requests.ts#L35-L77). |
| 3 | The runtime role may insert and select requests, but update, delete and truncate are revoked. Key tables remain write-closed to it. | Grants in [server/acl.ts:233-246](../../server/acl.ts#L233-L246); invariant proof at [test/proofs.test.ts:3223-3239](../../test/proofs.test.ts#L3223-L3239). |
| 4 | There is no runtime-callable key-writing function or `SECURITY DEFINER` path. The migration drops the historical writer and the proof scans executable public functions. | Migration drop in [server/acl.ts:156-163](../../server/acl.ts#L156-L163); scan proof at [test/proofs.test.ts:3234-3237](../../test/proofs.test.ts#L3234-L3237). |
| 5 | Request writes are privileged and therefore need actor attribution. An unattributed insert is refused. | Audited-table registration in [server/acl.ts:184-190](../../server/acl.ts#L184-L190); proof at [test/proofs.test.ts:3241-3244](../../test/proofs.test.ts#L3241-L3244). |
| 6 | Every mutation takes the ACL revision fence. Request rows join the invalidation lock without participating in authorization invalidation. | Lock trigger in [server/engine-store.ts:239-240](../../server/engine-store.ts#L239-L240). |
| 7 | Console creation requires `auth:system:manage`, the request origin, a strict body and a fresh step-up proof. `auth:system:manage` is now one of the actions for which emailed step-up codes may be issued. | Action list at [server/engine.ts:106](../../server/engine.ts#L106); route at [server/engine.ts:566-582](../../server/engine.ts#L566-L582). |
| 8 | The stored proof reference is opaque and method-qualified (`totp:` or `email:`). It is enough to correlate the request with the spent step-up record, but is not the code and is not returned by the System read. | Proof construction at [server/engine.ts:178](../../server/engine.ts#L178); response omission at [server/engine.ts:587-594](../../server/engine.ts#L587-L594). |
| 9 | Intent and request audit commit together. The console audit event carries only request id and algorithm. | Route transaction at [server/engine.ts:572-581](../../server/engine.ts#L572-L581); audit allowlist at [server/audit-write.ts:53-56](../../server/audit-write.ts#L53-L56). |
| 10 | CLI processing is exactly-once at the database state machine: the oldest pending row is selected `FOR UPDATE`; key insert, terminal done state and completion audit are one transaction. A second run sees no pending row. | Processing in [server/key-rotation-requests.ts:89-132](../../server/key-rotation-requests.ts#L89-L132); proof at [test/proofs.test.ts:3269-3281](../../test/proofs.test.ts#L3269-L3281). |
| 11 | Key publication still goes through the existing `addKey` validation/generation/encryption path. The request flow adds no new key format or signing behaviour. | Existing key path at [server/keys.ts:37-50](../../server/keys.ts#L37-L50); the client hook in [server/cli.ts:130-141](../../server/cli.ts#L130-L141). |
| 12 | Failure evidence is stable and bounded. Raw exception text is not persisted or audited. | Error-name handling and failed transition in [server/key-rotation-requests.ts:86-132](../../server/key-rotation-requests.ts#L86-L132). |
| 13 | The System page makes pending, done and failed state visible to readers, while only managers get the request control. The control uses the existing step-up dialog rather than a parallel proof implementation. | Page in [web/src/console/pages/system.tsx:99-156](../../web/src/console/pages/system.tsx#L99-L156); browser assertions in [test/system.browser.py:120-135](../../test/system.browser.py#L120-L135). |
| 14 | The route is deliberately inventoried. | Classification entry in [contract/build/routes.ts:120](../../contract/build/routes.ts#L120) and generated inventory row in [contract/routes.json:987-991](../../contract/routes.json#L987-L991). |

## Join map

| Row / object | Joins to | Rule |
|---|---|---|
| `key_rotation_request.requester` | `user.id` | informational only; no foreign key. A user deletion must not erase rotation evidence. |
| `key_rotation_request.kid` | `signing_key.kid` or `signing_key_rsa.kid` according to `alg` | informational only; key rows are never deleted in the current design. The CLI writes both values in one transaction. |
| `key_rotation_request.step_up_proof` | method-qualified opaque reference to the spent TOTP replay marker or emailed issuance | correlation only; never a secret and never a reusable authorization. |
| System read `rotation_requests[]` | `key_rotation_request` newest first, bounded to 20 | read-only projection; `step_up_proof` omitted. |
| Completion audit `requestId` | `key_rotation_request.id` | stable evidence key. |

## API and CLI contract

- `POST /v1/engine/system/key-rotation-requests` accepts exactly `{alg, method, code}` with `alg` `ES256` or `RS256`; success is `201 {ok:true,id}`.
- `GET /v1/engine/system` adds `rotation_requests`, newest first. Existing key inventory and build facts are unchanged.
- `cli key rotate --requests` takes no algorithm or delay arguments. It prints the published kid when it serves one request, or `no pending requests`.
- Direct `cli key rotate [--alg …]` remains unchanged for immediate operator rotation.

## Phased delivery and gates

| Phase | Contents | Gate |
|---|---|---|
| 1, this PR | Table, grants, state trigger, console route, System-page list and request control, CLI processing, contract and route inventory updates. | Typecheck/build/source gates; focused `f3e-2 key rotation request` proofs; synthetic System browser suite. |
| 2, owner decision | Optionally invoke request processing from a controlled migrate/deploy step. | Owner approval and exactly-once concurrency proof for the invoking environment. |
| 3, owner decision | Optional scheduled owner job. | Separate design covering scheduler identity, alerting, overlap prevention, failure recurrence and rollback. |
| Explicitly not planned here | Automatic key retirement, algorithm switching, token-signing changes, events outbox. | Separate designs. |

## Glossary

- **Rotation request:** durable intent to publish one new signing key; not itself a key.
- **Owner/migration role:** the database role allowed to write schema and signing keys.
- **Runtime role:** the application database role; it can read keys and insert/read rotation requests, never write keys.
- **Step-up proof reference:** an opaque method-qualified correlation value recorded after the proof is spent.
- **Exactly once:** one request produces at most one key publication and one terminal state; concurrent or repeated CLI runs do not republish it.

## Verified evidence

The behavior proofs are labelled `f3e-2 key rotation request`: runtime key-write protections and privilege shape ([test/proofs.test.ts:3223-3239](../../test/proofs.test.ts#L3223-L3239)), unattributed insert refusal ([test/proofs.test.ts:3241-3244](../../test/proofs.test.ts#L3241-L3244)), and step-up, audit, exactly-once CLI processing plus System state ([test/proofs.test.ts:3246-3284](../../test/proofs.test.ts#L3246-L3284)). Browser state assertions live in [test/system.browser.py:120-135](../../test/system.browser.py#L120-L135).
