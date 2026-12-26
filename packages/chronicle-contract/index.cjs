'use strict';

const crypto = require('node:crypto');

const CHECKPOINT_TYPES = Object.freeze([
  'PROGRESS', 'PRE_DISPATCH', 'POST_DISPATCH', 'POST_STEP', 'PRE_SHUTDOWN', 'RECOVERY',
]);
const RESUME_POLICIES = Object.freeze([
  'SAFE_READ_ONLY', 'IDEMPOTENT_ONLY', 'OWNER_REVIEW', 'NEVER',
]);

const CHECKPOINT_ID_RE = /^[a-f0-9]{64}$/;
const RUN_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_ASSIGNMENT_RE = /(?:api[_-]?key|password|passwd|secret|cookie|authorization|access[_-]?token|refresh[_-]?token|private[_-]?key|ssh[_-]?key)\s*[:=]/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i;

function fail(code, statusCode = 400) {
  const normalizedStatus = typeof statusCode === 'number' ? statusCode : 400;
  const error = new TypeError(code);
  error.code = code;
  error.statusCode = normalizedStatus;
  if (typeof statusCode === 'string') error.details = statusCode;
  throw error;
}

function readDataProperty(target, key, label) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) {
    fail('CHECKPOINT_ACCESSOR_REJECTED', label + ' must not contain accessors');
  }
  return descriptor.value;
}

function assertPlainRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_' + label);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail('CHECKPOINT_PROTOTYPE_REJECTED', label + ' must be a plain object');
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      fail('CHECKPOINT_SYMBOL_REJECTED', label + ' must not contain symbol keys');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      fail('CHECKPOINT_ACCESSOR_REJECTED', label + ' must not contain accessors');
    }
    if (!descriptor.enumerable) {
      fail('CHECKPOINT_NON_ENUMERABLE_REJECTED', label + ' must not contain hidden properties');
    }
  }
}

function readArray(value, label, maximum) {
  if (!Array.isArray(value)) fail('INVALID_' + label);
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    fail('CHECKPOINT_ARRAY_PROTOTYPE_REJECTED', label + ' must be a plain array');
  }
  if (value.length > maximum) fail('INVALID_' + label);

  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key === 'symbol')) {
    fail('CHECKPOINT_SYMBOL_REJECTED', label + ' must not contain symbol keys');
  }

  const allowed = new Set(['length']);
  for (let index = 0; index < value.length; index += 1) allowed.add(String(index));
  for (const key of keys) {
    if (!allowed.has(key)) fail('CHECKPOINT_ARRAY_PROPERTY_REJECTED', label + ' must not be augmented');
  }

  const items = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor) fail('CHECKPOINT_SPARSE_ARRAY_REJECTED', label + ' must not be sparse');
    if (!Object.hasOwn(descriptor, 'value')) {
      fail('CHECKPOINT_ACCESSOR_REJECTED', label + ' must not contain accessors');
    }
    if (!descriptor.enumerable) {
      fail('CHECKPOINT_NON_ENUMERABLE_REJECTED', label + ' must not contain hidden elements');
    }
    items.push(descriptor.value);
  }
  return items;
}

function safeString(value, label, maximum, required = false) {
  if (value === undefined || value === null) {
    if (required) fail('INVALID_' + label);
    return null;
  }
  if (typeof value !== 'string') fail('INVALID_' + label);
  const normalized = value.trim();
  if ((required && !normalized) || normalized.length > maximum) {
    fail('INVALID_' + label);
  }
  if (SECRET_ASSIGNMENT_RE.test(normalized) || BEARER_RE.test(normalized)) {
    fail('CHECKPOINT_SECRET_SHAPED_CONTENT_REJECTED');
  }
  return normalized;
}

function normalizeStringArray(value, label, maxItems, maxLength) {
  if (value === undefined) return [];
  return readArray(value, label, maxItems).map(item =>
    safeString(item, label + '_ITEM', maxLength, true)
  );
}

function exactKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('UNSUPPORTED_' + label + '_FIELD');
  }
}

function normalizeStep(value, label, allowedStatuses) {
  assertPlainRecord(value, label.toUpperCase());
  exactKeys(value, new Set(['step_id', 'summary', 'status', 'verification_ref']), label.toUpperCase());

  const step = {
    step_id: safeString(readDataProperty(value, 'step_id', label), label + '_ID', 100, true),
    summary: safeString(readDataProperty(value, 'summary', label), label + '_SUMMARY', 500, true),
    status: safeString(readDataProperty(value, 'status', label), label + '_STATUS', 30, true),
  };
  if (!allowedStatuses.includes(step.status)) fail('INVALID_' + label.toUpperCase() + '_STATUS');

  const verificationRef = readDataProperty(value, 'verification_ref', label);
  if (verificationRef !== undefined && verificationRef !== null) {
    step.verification_ref = safeString(verificationRef, label + '_VERIFICATION_REF', 240, true);
  }
  return step;
}

function normalizeCheckpointState(input) {
  const value = input === undefined ? {} : input;
  assertPlainRecord(value, 'CHECKPOINT_STATE');
  const allowed = new Set([
    'objective', 'completed_steps', 'active_step', 'pending_operation_keys',
    'verified_output_refs', 'blockers', 'next_action', 'progress_percent', 'context_refs',
  ]);
  exactKeys(value, allowed, 'CHECKPOINT_STATE');

  const state = {};
  const objective = readDataProperty(value, 'objective', 'objective');
  if (objective !== undefined) state.objective = safeString(objective, 'OBJECTIVE', 800, true);

  const completedSteps = readDataProperty(value, 'completed_steps', 'completed_steps');
  state.completed_steps = completedSteps === undefined
    ? []
    : readArray(completedSteps, 'COMPLETED_STEPS', 50).map(step =>
      normalizeStep(step, 'completed_step', ['VERIFIED', 'COMPLETED', 'SKIPPED'])
    );

  const activeStep = readDataProperty(value, 'active_step', 'active_step');
  state.active_step = activeStep === undefined || activeStep === null
    ? null
    : normalizeStep(activeStep, 'active_step', ['PENDING', 'RUNNING', 'BLOCKED']);

  state.pending_operation_keys = normalizeStringArray(
    readDataProperty(value, 'pending_operation_keys', 'pending_operation_keys'),
    'PENDING_OPERATION_KEYS',
    50,
    64
  );
  if (state.pending_operation_keys.some(key => !CHECKPOINT_ID_RE.test(key))) {
    fail('INVALID_PENDING_OPERATION_KEY');
  }

  const outputRefs = readDataProperty(value, 'verified_output_refs', 'verified_output_refs');
  state.verified_output_refs = outputRefs === undefined
    ? []
    : readArray(outputRefs, 'VERIFIED_OUTPUT_REFS', 50).map(item => {
      assertPlainRecord(item, 'VERIFIED_OUTPUT_REF');
      exactKeys(item, new Set(['kind', 'ref', 'sha256']), 'VERIFIED_OUTPUT_REF');
      const normalized = {
        kind: safeString(readDataProperty(item, 'kind', 'output kind'), 'OUTPUT_KIND', 40, true),
        ref: safeString(readDataProperty(item, 'ref', 'output ref'), 'OUTPUT_REF', 240, true),
      };
      const sha256 = readDataProperty(item, 'sha256', 'output sha256');
      if (sha256 !== undefined && sha256 !== null) {
        const hash = safeString(sha256, 'OUTPUT_SHA256', 64, true);
        if (!CHECKPOINT_ID_RE.test(hash)) fail('INVALID_OUTPUT_SHA256');
        normalized.sha256 = hash;
      }
      return normalized;
    });

  state.blockers = normalizeStringArray(
    readDataProperty(value, 'blockers', 'blockers'),
    'BLOCKERS',
    30,
    500
  );

  const nextAction = readDataProperty(value, 'next_action', 'next_action');
  state.next_action = nextAction === undefined
    ? ''
    : safeString(nextAction, 'NEXT_ACTION', 500, false);

  const progress = readDataProperty(value, 'progress_percent', 'progress_percent');
  if (progress === undefined) {
    state.progress_percent = null;
  } else {
    if (typeof progress !== 'number' || !Number.isFinite(progress) ||
        progress < 0 || progress > 100) {
      fail('INVALID_PROGRESS_PERCENT');
    }
    state.progress_percent = progress;
  }

  state.context_refs = normalizeStringArray(
    readDataProperty(value, 'context_refs', 'context_refs'),
    'CONTEXT_REFS',
    50,
    240
  );

  return state;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function normalizeCheckpointInput(input) {
  assertPlainRecord(input, 'CHECKPOINT_BODY');
  exactKeys(input, new Set([
    'schema_version', 'checkpoint_type', 'phase', 'resume_policy',
    'idempotency_key', 'source_run_id', 'state',
  ]), 'CHECKPOINT');

  const version = readDataProperty(input, 'schema_version', 'schema_version');
  const schemaVersion = version === undefined ? 1 : version;
  if (schemaVersion !== 1) fail('UNSUPPORTED_CHECKPOINT_SCHEMA_VERSION');

  const checkpointType = safeString(
    readDataProperty(input, 'checkpoint_type', 'checkpoint_type'),
    'CHECKPOINT_TYPE',
    40,
    true
  );
  if (!CHECKPOINT_TYPES.includes(checkpointType)) fail('INVALID_CHECKPOINT_TYPE');

  const phase = safeString(
    readDataProperty(input, 'phase', 'phase'),
    'CHECKPOINT_PHASE',
    100,
    true
  );

  const resumePolicy = safeString(
    readDataProperty(input, 'resume_policy', 'resume_policy'),
    'RESUME_POLICY',
    30,
    true
  );
  if (!RESUME_POLICIES.includes(resumePolicy)) fail('INVALID_RESUME_POLICY');

  const idempotencyKey = safeString(
    readDataProperty(input, 'idempotency_key', 'idempotency_key'),
    'CHECKPOINT_IDEMPOTENCY_KEY',
    64,
    true
  );
  if (!CHECKPOINT_ID_RE.test(idempotencyKey)) fail('INVALID_CHECKPOINT_IDEMPOTENCY_KEY');

  const sourceRunValue = readDataProperty(input, 'source_run_id', 'source_run_id');
  let sourceRunId = null;
  if (sourceRunValue !== undefined && sourceRunValue !== null) {
    sourceRunId = safeString(sourceRunValue, 'SOURCE_RUN_ID', 128, true);
    if (!RUN_ID_RE.test(sourceRunId)) fail('INVALID_SOURCE_RUN_ID');
  }

  const state = normalizeCheckpointState(readDataProperty(input, 'state', 'state'));
  const canonical = JSON.stringify({
    schema_version: 1,
    checkpoint_type: checkpointType,
    phase,
    resume_policy: resumePolicy,
    source_run_id: sourceRunId,
    state,
  });
  const stateHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const frozenState = deepFreeze(state);

  return Object.freeze({
    schemaVersion: 1,
    checkpointType,
    phase,
    resumePolicy,
    idempotencyKey,
    sourceRunId,
    state: frozenState,
    stateJson: JSON.stringify(frozenState),
    stateHash,
  });
}

function verifyPersistedCheckpointHash(record) {
  try {
    assertPlainRecord(record, 'PERSISTED_CHECKPOINT');

    const schemaVersion = readDataProperty(record, 'schema_version', 'schema_version');
    const checkpointType = readDataProperty(record, 'checkpoint_type', 'checkpoint_type');
    const phase = readDataProperty(record, 'phase', 'phase');
    const resumePolicy = readDataProperty(record, 'resume_policy', 'resume_policy');
    const idempotencyKey = readDataProperty(record, 'idempotency_key', 'idempotency_key');
    const sourceRunId = readDataProperty(record, 'source_run_id', 'source_run_id');
    const stateJson = readDataProperty(record, 'state_json', 'state_json');
    const storedHash = readDataProperty(record, 'state_sha256', 'state_sha256');

    if (typeof stateJson !== 'string') {
      return Object.freeze({ valid: false, reason: 'INVALID_STATE_JSON', computedHash: null });
    }

    let state;
    try {
      state = JSON.parse(stateJson);
    } catch {
      return Object.freeze({ valid: false, reason: 'INVALID_STATE_JSON', computedHash: null });
    }

    // Persisted normalized state explicitly represents an omitted progress value as null.
    // Normalize that canonical representation through the producer-input contract.
    if (state && typeof state === 'object' && !Array.isArray(state) && state.progress_percent === null) {
      delete state.progress_percent;
    }

    const normalized = normalizeCheckpointInput({
      schema_version: schemaVersion,
      checkpoint_type: checkpointType,
      phase,
      resume_policy: resumePolicy,
      idempotency_key: idempotencyKey,
      source_run_id: sourceRunId ?? null,
      state,
    });

    if (normalized.stateJson !== stateJson) {
      return Object.freeze({
        valid: false,
        reason: 'NON_CANONICAL_STATE_JSON',
        computedHash: normalized.stateHash,
      });
    }

    if (typeof storedHash !== 'string' || !CHECKPOINT_ID_RE.test(storedHash)) {
      return Object.freeze({
        valid: false,
        reason: 'INVALID_STORED_STATE_HASH',
        computedHash: normalized.stateHash,
      });
    }

    const expected = Buffer.from(normalized.stateHash, 'hex');
    const actual = Buffer.from(storedHash, 'hex');
    const valid = crypto.timingSafeEqual(expected, actual);
    return Object.freeze({
      valid,
      reason: valid ? null : 'CHECKPOINT_HASH_MISMATCH',
      computedHash: normalized.stateHash,
    });
  } catch (error) {
    return Object.freeze({
      valid: false,
      reason: typeof error?.code === 'string' ? error.code : 'INVALID_PERSISTED_CHECKPOINT',
      computedHash: null,
    });
  }
}

module.exports = {
  CHECKPOINT_TYPES,
  RESUME_POLICIES,
  normalizeCheckpointInput,
  verifyPersistedCheckpointHash,
};
