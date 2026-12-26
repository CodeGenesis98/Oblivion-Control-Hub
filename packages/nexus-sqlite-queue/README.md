# Nexus SQLite Queue v1

A dependency-injected SQLite queue and leased-delivery state machine for Oblivion Nexus. It is designed to work with the public Nexus Message Envelope v1 normalizer without duplicating envelope validation.

## Requirements

- Node.js 22.5 or later when using Node's built-in `node:sqlite`.
- A synchronous SQLite-compatible database handle with prepared statements and SQLite `RETURNING` support.
- No runtime npm dependencies. The host supplies the database connection and the public envelope normalizer.

## Local usage

```js
const { DatabaseSync } = require('node:sqlite');
const { normalizeEnvelope } = require('../nexus-envelope');
const { createNexusQueue } = require('../nexus-sqlite-queue');

const db = new DatabaseSync('./hub.sqlite');
const nexus = createNexusQueue({ db, normalizeEnvelope });
nexus.ensureSchema();

const message = nexus.enqueue({
  schema_version: 1,
  idempotency_key: 'a'.repeat(64),
  conversation_id: 'task_example',
  task_id: 'task_example',
  from: 'chatgpt',
  to: 'director',
  type: 'TASK_PROGRESS',
  payload: { phase: 'review', progress_percent: 50 }
});

console.log(message.message_id);
```

The example is intentionally minimal. Applications remain responsible for authentication, payload classification, task/recipient authorization and policy enforcement.

## API

- `createNexusQueue({ db, normalizeEnvelope, clock?, randomBytes?, onTransition? })` creates a queue bound to a host-owned DB handle. The injected normalizer should be `normalizeEnvelope` from `@oblivion-control-hub/nexus-envelope`. `onTransition` is an optional synchronous, transactional observer for participant claim/ack/release/expiry transitions; an observer failure rolls the queue transaction back.
- `ensureSchema()` applies the component's versioned schema and indexes. Call it during application initialization, outside any caller-owned transaction.
- `enqueue(input)` validates through the injected canonical envelope normalizer, inserts an idempotent message and returns the existing message on an exact replay. Reusing an idempotency key with changed canonical content raises `NEXUS_IDEMPOTENCY_CONFLICT`.
- `list(recipient, options)` returns a bounded sequence page.
- `claim(recipient, options)` claims a bounded batch ordered by priority then sequence.
- `claimNext(recipient, afterSequence, options)` provides strict sequence processing for a cursor-based consumer. It never skips an earlier active lease or deferred sequence.
- `acknowledge(messageId, recipient, claimToken, at?)` acknowledges only the exact active claim.
- `release(messageId, recipient, claimToken, reason?, at?)` releases the exact active claim with bounded retry/backoff or dead-letters it.
- `stats(recipient?)` returns counts without exposing claim-token hashes.

## Claim and transaction safety

A plaintext claim token is returned only to the successful claimant; only its SHA-256 hash is stored. ACK and release use conditional SQL updates that include message ID, CLAIMED state, recipient, token hash and unexpired lease. They either own a short immediate transaction or participate in an existing caller-owned transaction without committing or rolling it back.

The queue uses an immediate transaction for schema setup, enqueue and batch claim selection/update. `claim()` invokes `onTransition` inside that same transaction. `acknowledge()` and `release()` open an immediate transaction only when no caller transaction exists; inside a caller-owned transaction they participate without committing or rolling it back. This lets the Host commit queue state, reply state and audit rows atomically. `claimNext()` remains the cursor-based Director path and does not invoke the participant transition observer. ACK/release use conditional statements with `RETURNING`, so a stale claimant cannot clear or acknowledge a newer lease.

Release reasons have control characters removed, common secret-shaped values redacted, and are bounded so the complete persisted error field stays within 160 characters.

## State model

`QUEUED → CLAIMED → ACKNOWLEDGED`

A claimed message may return to QUEUED while attempts remain, or transition to DEAD_LETTER when the retry budget is exhausted. An elapsed message TTL moves QUEUED or CLAIMED messages to EXPIRED. Terminal states do not transition back.

The Director's receipt records and sequence cursor are intentionally outside this package. The optional transition observer receives bounded metadata only; it must not persist message bodies, bearer credentials or claim tokens. The Hub's Conduit audit observer records participant identity, claim, reply/ack, explicit release, lease expiry and message TTL expiry on a separate append-only hash chain. It is not the Director audit stream. This package does not decide whether a task may resume, authorize an adapter or dispatch work.

## Schema

The package owns a namespaced `nexus_queue_messages` table and `nexus_queue_schema_meta` version record. The current schema version is 1; initial setup is idempotent and a higher, unsupported schema version fails closed. It does not silently adopt or migrate the legacy local `nexus_messages` table. A future host integration must explicitly map/migrate existing local queue data, and future package schema versions must add ordered migrations.

## License

Apache-2.0.
