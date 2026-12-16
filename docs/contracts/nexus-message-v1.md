# Nexus Message Envelope v1

Status: first public contract candidate. This document defines a provider- and runtime-neutral producer envelope. It is not an authorization grant.

## Purpose

Nexus carries bounded, typed messages between Hub components and authorized participants. A message carries task/conversation identity and a structured payload; it must not carry credentials or browser authentication state.

## Producer envelope

The JSON Schema in `../../schemas/nexus-message-v1.schema.json` defines the producer input. Required properties are:

- `idempotency_key`: lowercase SHA-256 hex string, exactly 64 characters.
- `conversation_id`: stable conversation/workflow identifier.
- `from` and `to`: sender and recipient identifiers.
- `type`: one of the versioned message types.
- `payload`: a bounded JSON object.

Optional fields are `schema_version` (defaults to 1), `task_id`, `correlation_id`, `priority` (defaults to NORMAL), `expires_at`, and `max_attempts` (defaults to 5).

Unknown top-level fields are rejected. Producers must not send transport-owned fields such as sequence numbers, queue status, claim tokens, retry counters or acknowledgement timestamps.

## Message types

| Type | Intent |
| --- | --- |
| `TASK_REQUEST` | Request bounded task work. |
| `TASK_PROGRESS` | Report a checkpoint or progress reference. |
| `TASK_RESULT` | Return a structured task result. |
| `CONSULTATION_REQUEST` / `CONSULTATION_RESPONSE` | Ask for or return a bounded review. |
| `DECISION_PROPOSED` / `DECISION_FINAL` | Record a proposal or a committed decision. |
| `RECOVERY_PROPOSAL` / `RECOVERY_APPROVED` / `RECOVERY_DENIED` | Coordinate recovery preparation and authorization. |
| `SYSTEM_NOTICE` | Report bounded system or transport information. |

A message type describes intent; it does not authorize the operation described in the payload. Authorization is evaluated independently by the Hub.

## Defaults, expiry and idempotency

The normal defaults are schema version 1, NORMAL priority, five maximum delivery attempts and a 24-hour time-to-live. A producer may request an expiry between one minute and seven days in the future. The transport validates the time window.

The idempotency fingerprint is computed from the normalized envelope, including its material payload and delivery semantics. Reusing the same idempotency key with the same normalized envelope returns the original message; reusing it with different material content is a conflict. When the producer omits `expires_at`, a replay retains the original stored expiry rather than calculating a fresh TTL.

## Payload limits and sensitive data

The runtime constraints are:

- Maximum serialized payload: 16 KiB.
- Maximum nesting depth: 8.
- Maximum array length and object property count: 100 each.
- Maximum string length: 4,000 characters; property names are limited to 100 characters.
- Reject secret-shaped property names, Bearer-token markers and PEM private-key markers.

These checks reduce accidental disclosure but are not a complete DLP control. Producers must classify data and exclude passwords, API keys, access tokens, private keys, cookies, browser session state and unrelated personal data before building a message.

Large artifacts and source files belong in an authorized workspace. Messages should carry stable references, hashes and concise metadata rather than embedding file contents.

## Delivery record and lifecycle

The transport assigns a unique `message_id` and monotonically increasing recipient sequence. Delivery records expose the normalized envelope plus server-owned timestamps and status.

Supported states are:

`QUEUED → CLAIMED → ACKNOWLEDGED`

A failed claim may return to `QUEUED` with bounded backoff. Expired messages transition to `EXPIRED`; attempts exhausted or leases that cannot be safely retried transition to `DEAD_LETTER`.

A claim returns an ephemeral claim token. A compliant implementation stores only a hash of this token. Claim tokens must never be embedded in the message payload or persisted in ordinary logs.

Consumers acknowledge only after the corresponding processing result is durably committed. Consumers that require strict FIFO must not skip a leased or deferred head message and process later messages out of order. Replay after restart must be idempotent and cursor state durable.

## Compatibility and evolution

- A receiver rejects an unsupported `schema_version`.
- Additive changes require a new optional field and a compatibility review; strict v1 implementations may reject unknown top-level fields.
- Any change to required fields, field meaning, canonical idempotency semantics, payload safety limits or delivery guarantees requires a new schema version.
- Provider-specific content belongs inside a task-specific payload contract, not in this transport envelope.
- The transport remains provider- and runtime-neutral.

## Conformance and runtime validation

The public repository includes a sanitized example at `examples/nexus-message-v1.json`, a schema smoke test at `tests/contracts/nexus-message-v1.test.cjs`, and full conformance tests at `tests/contracts/nexus-message-v1.conformance.test.cjs`.

The conformance suite validates the schema with Ajv against JSON Schema Draft 2020-12 and enables the standard `date-time` format through `ajv-formats`. It consumes the shared vectors in `tests/contracts/nexus-message-v1.vectors.json`, covering accepted envelopes, malformed fields, unsupported values, and boundary cases.

The schema's `x-runtime-constraints` extension describes checks that are not ordinary JSON Schema assertions: the 16 KiB serialized payload limit, depth/array/object/property limits, secret-shaped property names and content markers, and expiry relative to a supplied reference time. The test validator evaluates these constraints separately after schema validation.

Run the suite from a clean checkout with:

```sh
npm ci
npm test
```

The conformance suite improves contract correctness; it is not a complete DLP control, authorization system, transport implementation or security audit.

## Reference validation package

The working branch includes a dependency-free CommonJS reference package at `packages/nexus-envelope`. It exposes `normalizeEnvelope`, `validateEnvelope`, the allowed message/priority values, the v1 defaults/limits and the packaged schema. The package does not create queues or storage and does not perform authorization, transport, acknowledgement, worker dispatch or persistence.

The package ships its own schema file so it can be installed independently. The conformance suite asserts semantic equality with the canonical repository schema and compares the package's output/error codes with the active local implementation. A local tarball was installed into a separate temporary project and its API smoke test passed. The package has not been published to a registry or released.

## Implementation boundary

The public contract describes the portable interface, not a specific local database schema or owner configuration. Implementations may use different storage and transports provided they preserve the envelope, idempotency, expiry, bounded payload and delivery semantics.

The initial local implementation is tested against this contract's field set, enum sets, defaults and acceptance behavior. Local storage paths, owner policies, private integrations and operational credentials are outside this public specification.
