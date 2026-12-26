# Command Deck API v1 — read and owner-decision contract

Status: **Portable contract/schema only. No server endpoints or live adapter are implemented by this document.**

Schema: [`schemas/command-deck-api-v1.schema.json`](../../schemas/command-deck-api-v1.schema.json)
Synthetic example: [`examples/command-deck-approval-response-v1.json`](../../examples/command-deck-approval-response-v1.json)

## 1. Design boundary

The Command Deck is a presentation client, not the authority for task state, identity, authorization or execution.

- The Hub remains the source of truth for task, participant, event and approval state.
- Read operations return bounded, typed, versioned data envelopes.
- Owner decisions use a separate command endpoint and request schema.
- Recording an approval decision is not dispatch. The decision response must state `dispatchStatus: NOT_DISPATCHED`.
- Browser code is not given a bearer token. A trusted local host adapter authenticates to the Hub and exposes only the narrow UI adapter contract.
- The API schema is not an authentication, authorization, privacy, output-encoding or worker-isolation boundary. Runtime validation, permission checks, audit and data redaction remain mandatory.

## 2. Response envelope

Every successful response uses:

```json
{
  "schemaVersion": 1,
  "requestId": "req-...",
  "data": {}
}
```

The request ID is a correlation identifier, not an authorization token. Error responses use the same schema version and request ID, with a bounded `error` object:

- `code`: one of the declared stable error codes.
- `message`: safe user-facing message, maximum 500 characters.
- `retryable`: explicit retry advice.
- `fieldErrors`: optional bounded validation details; no stack, filesystem path, SQL, token or internal diagnostic dump.

Unknown fields are rejected. Responses must not include credentials, cookies, authorization headers, private browser/session state, raw local paths or unredacted action payloads.

## 3. Read operations

The proposed provider-neutral operations are:

| Operation | Purpose | Response schema |
|---|---|---|
| `GET /api/v1/overview` | Aggregate task-state, approval and participant counts (including cancelled tasks) | `overviewResponse` |
| `GET /api/v1/tasks?limit=&cursor=` | Bounded task page | `taskCollectionResponse` |
| `GET /api/v1/participants?limit=&cursor=` | Bounded participant page | `participantCollectionResponse` |
| `GET /api/v1/events?limit=&cursor=` | Bounded audit/event page | `eventCollectionResponse` |
| `GET /api/v1/approvals?limit=&cursor=` | Owner-facing approval queue and safe previews | `approvalCollectionResponse` |

These are proposed route shapes, not currently implemented endpoints. The schema allows at most 100 records per page. `hasMore` and `nextCursor` must agree. Cursors are opaque pagination state and are never permissions.

### Data rules

- IDs are bounded and syntax-checked; they remain identifiers, not embedded selectors.
- Every state/risk/priority value uses a finite v1 enum. Future enum changes require a schema revision or an explicit compatibility plan.
- Overview counts cover queued, running, review-required, completed, failed and cancelled tasks, pending approvals and online participants.
- Timestamps use RFC 3339 date-time format.
- Task/participant/event/approval items reject unknown fields.
- Error details are deliberately bounded.
- The browser renders every dynamic string as text, never as HTML.

### Approval preview

An approval record includes the stable operation/resource, risk, revision, payload hash, policy version and a small `preview.entries` list.

Each preview entry is only a redacted display pair (`label`, `value`). The API producer must construct it from a reviewed allowlist and remove secrets, tokens, credentials, personal information and unsafe local paths before it reaches the UI. The schema bounds its size and shape; it does **not** perform DLP or prove that a value is safe. A raw arbitrary parameter object is deliberately not included.

The `payloadHash`, `policyVersion` and `revision` bind the visible preview to the server's pending operation. The UI shows these binding facts; it cannot edit them.

## 4. Owner decision command — separate from read APIs

Proposed route:

```http
POST /api/v1/approvals/{approvalId}/decision
Content-Type: application/json
```

Request body is validated by `$defs.approvalDecisionRequest`:

```json
{
  "schemaVersion": 1,
  "decision": "APPROVE",
  "expectedPayloadHash": "<64 lowercase hex characters>",
  "expectedPolicyVersion": "aegis-v1",
  "expectedRevision": 3,
  "idempotencyKey": "<32–64 lowercase hex characters>",
  "note": "Optional bounded owner note."
}
```

The actor identity is derived from the authenticated owner session by the trusted local adapter/server. The client must not submit an `actorId` or claim to be the owner.

Before recording the decision, the server must:
1. Authenticate the owner session and enforce the owner-only permission.
2. Load the pending approval by ID and verify it is not expired or already terminal.
3. Compare `expectedRevision`, `expectedPayloadHash` and `expectedPolicyVersion` with the current pending record. Any mismatch is a stale-preview conflict; no decision is recorded.
4. Bind the decision to the exact task, operation, resource and immutable payload hash already stored on that approval. The client cannot change these fields.
5. Record one immutable decision event and receipt. Exact retries with the same idempotency key and same request return the same receipt. Reusing the key with a different decision, note, revision or binding returns conflict.
6. Stop after recording the owner decision. Do not start a worker or dispatch an external side effect from this endpoint.

The response is validated by `$defs.approvalDecisionResponse` and must include `dispatchStatus: NOT_DISPATCHED`. The separate Supervisor/dispatch path must subsequently re-evaluate policy and the exact operation binding before any execution is considered.

Expected HTTP outcomes include `401` unauthenticated, `403` non-owner, `404` missing approval, `409` stale revision/payload/policy or idempotency conflict, `410` expired approval, `422` malformed input and `429` rate limit.

No client-side button, displayed status or successful HTTP response is itself an execution capability.

## 5. Pagination and failure behavior

- Page size is 1–100 at the transport adapter boundary; schemas cap returned arrays at 100.
- Cursors are opaque, bounded and scoped to the endpoint/request filter. Do not infer identity or permission from a cursor.
- A disconnected adapter must surface a typed retryable error; it must not fabricate empty success data.
- Invalid schema, unknown enum, unbounded payload, missing identity or stale approval binding fails closed.
- The UI can retry read operations. It must not automatically replay an approval command unless it reuses the exact idempotency key and exact request.
- No automatic resume or dispatch is authorized by a successful approval receipt.

## 6. Implementation sequence

1. Validate this schema and synthetic fixtures in the public test suite.
2. Implement a read-only adapter interface using these response types.
3. Test that adapter against a disposable Hub instance with synthetic records; verify errors, pagination and no secret/path leakage.
4. Connect the UI to the trusted local host adapter only after authentication, session, origin and revocation behavior are proven.
5. Implement the decision command only after owner-session authentication, exact binding, idempotency, audit and no-dispatch behavior have independent negative tests.

This contract does not authorize public release, live endpoint deployment, external provider use, worker dispatch or production approval integration.
