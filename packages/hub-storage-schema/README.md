# @oblivion-control-hub/hub-storage-schema

Fresh-install SQLite schema migrations for the generic Oblivion Control Hub storage model.

## Scope

This package owns the generic Core, Chronicle, Director, Conversation and append-only Director/Conduit audit table/index/trigger DDL. It delegates the Nexus queue schema to the canonical @oblivion-control-hub/nexus-sqlite-queue package through an injected callback, because that package owns its schema and transaction boundary.

The package is a schema/migration layer only. It does not open a database file, discover paths, create directories, read/write a token, configure SQLite pragmas, seed projects/users, bind a listener, start The Director, start workers, or connect integrations.

The caller supplies an already-open SQLite-compatible handle and owns:
- Canonical path/identity protection and data-root selection.
- SQLite journal mode, synchronous level, foreign-key pragma and busy timeout.
- Database creation, close, fsync, backup/restore and process lifecycle.
- Token/vault provisioning, loopback listener and app-service composition.
- Policy, permissions, private profile data, local plugins and project records.

## Fresh-install API

    const { DatabaseSync } = require('node:sqlite');
    const { createNexusQueue } = require('@oblivion-control-hub/nexus-sqlite-queue');
    const { normalizeEnvelope } = require('@oblivion-control-hub/nexus-envelope');
    const {
      migrateHubStorage,
      verifyHubStorageSchema
    } = require('@oblivion-control-hub/hub-storage-schema');

    const db = new DatabaseSync(':memory:'); // Replace with a Host-owned, validated handle.
    db.exec('PRAGMA foreign_keys=ON;');

    const queue = createNexusQueue({ db, normalizeEnvelope });
    const result = migrateHubStorage(db, {
      ensureNexusQueueSchema: () => queue.ensureSchema()
    });

    console.log(result.status); // verified
    console.log(verifyHubStorageSchema(db).integrity); // ok

The example is intentionally an in-memory illustration. A real Host must obtain the DB handle only after the Windows path/ownership/acquisition gate has completed and must configure SQLite using its own storage policy.

## Migration order and ownership

| Migration | Owner | Work |
|---|---|---|
| 001-core-v1 | This package | Generic projects/tasks/agents/permissions/governance/approvals/workspace receipts tables and indexes. |
| 002-chronicle-v1 | This package | Chronicle task checkpoints table and index. |
| 003-nexus-queue-v1 | @oblivion-control-hub/nexus-sqlite-queue | Calls its injected ensureSchema; validates the expected version-1 queue tables, columns and indexes. |
| 004-director-v1 | This package | Director consumer state, receipts/progress tables, indexes and cleanup triggers. |
| 005-director-audit-v1 | This package | Independent append-only Director audit ledger and hash-chain guards. |
| 006-conversations-v1 | This package | Durable conversations, participants, messages and runs. |
| 007-conduit-audit-v1 | This package | Participant-scoped append-only Conduit lifecycle audit ledger and hash-chain guards. |
| 008-conduit-audit-message-sent-v1 | This package | Metadata-only message-sent audit event allowlist extension. |

Each migration has a stable ID, owner and SHA-256 checksum recorded in hub_schema_migrations. Core/Chronicle/Director DDL and their APPLIED ledger state are committed within one SQLite transaction per migration. The Nexus migration uses a durable STARTED ledger row, then invokes the queue package outside any caller-owned transaction, verifies its resulting objects/schema version, and finally marks that migration APPLIED in its own transaction. If the owner process stops after the queue package commits but before the Hub ledger is updated, the next migration pass safely re-invokes the queue package's idempotent ensureSchema and reconciles the ledger. Do not wrap that callback in an outer transaction.

The first use is restricted to a fresh database. If any non-SQLite schema objects already exist but this package has no ledger, the operation returns UNTRACKED_SCHEMA_OBJECTS_PRESENT before changing the database. It does not silently adopt a legacy DB, infer ownership from table names, alter old schema or remove existing objects. A database with a populated but unknown/mismatched ledger, a changed migration checksum, an unknown migration ID, or incompatible Nexus schema is rejected.

## Data-separation guarantees

- No project, agent, permission, task, approval, event, credential, browser-session or private-workspace rows are seeded.
- director_consumer_state remains empty after schema migration; the Director runtime creates its own consumer state when explicitly started.
- The Nexus Queue package creates its own schema metadata row as part of its schema versioning; this is schema metadata, not a user/project seed.
- No local file paths, project names, local runtime configuration or private profile content are included in these migration assets.
- Schema migration does not authorize task dispatch, automatic resume, approval decisions, OpenHands execution or any network/external integration.
- The legacy approvals table is carried forward as a generic historical storage shape only. It includes a raw parameters JSON field and does not provide the immutable revision/payload-hash/policy/expiry binding required for a safe decision endpoint. This package does not expose approval detail/action APIs or imply that the old approval model is accepted for execution.

## Verification

The package is tested using fresh in-memory SQLite instances and the canonical public Nexus Envelope/Queue package. Tests cover clean initialization, object/ledger ownership, zero private seed rows, idempotent rerun, independent transaction boundaries, interrupted Nexus reconciliation, unknown/untracked legacy schema refusal, checksum/ledger mismatch, integrity and foreign-key verification.

The package targets Node.js >=22.5.0 as its test/runtime compatibility floor for the built-in SQLite used by the conformance suite. Its public API accepts an injected SQLite-compatible handle and does not itself hard-depend on node:sqlite. The Host must validate the exact supported Node runtime before selecting this provider.

## Licence

Apache-2.0. Upstream components remain separately licensed and retain their own attribution/notices.
