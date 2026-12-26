# Chronicle Checkpoint Contract v1

Status: portable producer-input contract and reference validator. This is not a persistence format or a resume authorization.

## Purpose

Chronicle checkpoint records provide a bounded, structured snapshot of task progress and recovery context. The v1 producer contract describes the checkpoint data. The Hub's persistence and recovery services remain responsible for task ownership, append-only sequence allocation, operation-receipt reconciliation and final execution authorization.

## Input envelope

Required:
- schema version 1 (optional on input; defaults to 1);
- checkpoint type;
- phase;
- resume policy;
- SHA-256 idempotency key.

Optional:
- source run identifier;
- checkpoint state.

Checkpoint types: PROGRESS, PRE_DISPATCH, POST_DISPATCH, POST_STEP, PRE_SHUTDOWN and RECOVERY.

Resume policies: SAFE_READ_ONLY, IDEMPOTENT_ONLY, OWNER_REVIEW and NEVER.

## State model

The optional state is a strict object with these fields. The reference runtime applies Node.js UTF-16 code-unit limits for parity with the existing local checkpoint implementation. JSON Schema `maxLength` counts Unicode code points, so schema validation alone is not sufficient for strings containing astral Unicode characters; always run the reference normalizer after schema validation:
- objective (up to 800 characters);
- completed_steps (up to 50 VERIFIED/COMPLETED/SKIPPED records);
- active_step (one PENDING/RUNNING/BLOCKED record, or null);
- pending_operation_keys (up to 50 SHA-256 identifiers);
- verified_output_refs (up to 50 kind/reference records with optional SHA-256);
- blockers (up to 30 strings of up to 500 characters);
- next_action (up to 500 characters, or null);
- progress_percent (finite number from 0 to 100);
- context_refs (up to 50 references of up to 240 characters).

Each step has a required ID (100 characters), summary (500 characters) and status; a verification reference is optional (240 characters).

Unknown fields are rejected. Text is trimmed before normalization. Checkpoint input must be plain JSON-compatible data: accessors are rejected without invoking getters, symbol and non-enumerable properties are rejected, arrays must be dense and unaugmented, and custom prototypes are not accepted.

## Canonical state hash and idempotency

The normalized state is serialized deterministically in a fixed field order. The state SHA-256 covers schema_version, checkpoint_type, phase, resume_policy, source_run_id and normalized state. It deliberately excludes idempotency_key; the idempotency key is an independent caller-supplied deduplication key.

Persistence implementations must bind an idempotency key to one task and its canonical state hash. Reusing the key with materially different checkpoint content is a conflict. The validator does not create IDs, sequence numbers or durable receipts.

## Sensitive data

The reference validator rejects common secret-assignment markers and Bearer-token-shaped strings as defense in depth. This is not complete DLP or data classification. Producers must exclude passwords, API keys, access tokens, private keys, cookies, browser-session state and unrelated personal data before building a checkpoint.

## Responsibility boundaries

This package validates and normalizes checkpoint input, computes a canonical state hash, and verifies a persisted record by re-normalizing its stored JSON and comparing the recomputed digest with the recorded SHA-256 value. The verifier also requires the stored JSON to match the canonical normalized JSON byte-for-byte; malformed, non-canonical or mismatched records fail closed. It does not create database tables, persist checkpoints, allocate sequences/IDs, confirm source-run/operation-receipt ownership, append events, assess recovery, authorize execution or dispatch workers. These are service-layer responsibilities and require their own repository, authorization, idempotency and recovery tests.

The digest is an integrity consistency check, not an authenticated signature or MAC. It can detect accidental corruption or content changes when the recorded digest remains unchanged. It cannot prove who created a record or prevent a local actor with database write access from replacing both the content and its digest.

In particular, checkpoint fields such as SAFE_READ_ONLY or IDEMPOTENT_ONLY are declared intent/policy metadata. They are not approvals. A resume recommendation must never authorize adapter dispatch by itself.

## Package

The dependency-free CommonJS package is @oblivion-control-hub/chronicle-contract. It contains the v1 JSON Schema, TypeScript declarations and Apache-2.0 license. It has not been published to a registry.
