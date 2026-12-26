# Chronicle Checkpoint Contract

A dependency-free CommonJS module for validating and canonically hashing portable Chronicle checkpoint input, and verifying a persisted checkpoint record against that canonical hash. This package deliberately excludes persistence and recovery orchestration.

## Requirements

- Node.js 22 or later.
- No runtime npm dependencies.
- Apache-2.0 license.

## API

### CHECKPOINT_TYPES and RESUME_POLICIES

Frozen arrays of the accepted v1 checkpoint types and resume policies.

### normalizeCheckpointInput(input)

Validates and normalizes a producer-supplied checkpoint. It returns an immutable record containing:
- schema version, checkpoint type, phase, resume policy, idempotency key and optional source run reference;
- a normalized, deeply frozen checkpoint state;
- deterministic state JSON;
- a SHA-256 hash of the canonical state-bearing checkpoint fields.

The idempotency key is deliberately excluded from the canonical state hash. This preserves the local implementation's state-hash meaning: the hash identifies the checkpoint's material state and semantics, not its caller-provided replay key.

Input must be plain JSON-compatible data. Accessors are rejected without invoking getters. Symbol and non-enumerable properties, sparse/augmented/accessor-backed arrays and custom prototypes are rejected. Strings are trimmed before validation. Secret-shaped assignment markers and Bearer-token-shaped content are rejected as defense in depth; this is not a DLP or data-classification system.

## Contract scope

The package validates checkpoint content only. It does not create SQLite tables, persist checkpoints, allocate checkpoint IDs or per-task sequence numbers, validate source-run or operation-receipt ownership against a live database, append events, maintain project ledgers, determine whether a task is safe to resume, authorize adapter dispatch or perform automatic resume.

These are persistence, orchestration, policy and execution responsibilities. Keep them behind explicit Hub-owned interfaces and approval controls.

## State limits

- objective: 800 UTF-16 code units;
- completed steps: 50, each with a 100-code-unit ID, 500-code-unit summary and a VERIFIED/COMPLETED/SKIPPED status;
- active step: one PENDING/RUNNING/BLOCKED step;
- pending operation keys: 50 SHA-256 identifiers;
- verified output references: 50, with optional SHA-256;
- blockers: 30 strings of up to 500 characters;
- next action: up to 500 characters;
- progress: finite number from 0 through 100;
- context references: 50 strings of up to 240 characters.

The reference runtime measures string limits in Node.js UTF-16 code units to preserve parity with the existing local implementation. JSON Schema `maxLength` measures Unicode code points, so the schema may admit an astral-Unicode string that the runtime normalizer subsequently rejects. Consumers must apply the runtime validator after schema validation. Runtime-only secret-marker checks and canonical hashing are tested separately.

## Installation

The package is included in the public repository. It has not been published to a registry. For independent consumer testing, pack the package directory and install the tarball into a separate Node.js project.

## Verification

The public test suite uses synthetic fixtures and validates the package/schema boundary, defaults, enums, content limits, hashing, and rejection of accessor-backed or non-JSON object shapes.
