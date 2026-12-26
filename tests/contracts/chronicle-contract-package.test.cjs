'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Ajv2020 = require('ajv/dist/2020').default;

const packageRoot = path.join(__dirname, '..', '..', 'packages', 'chronicle-contract');
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(packageRoot, 'chronicle-checkpoint-v1.schema.json'), 'utf8'));
const source = fs.readFileSync(path.join(packageRoot, 'index.cjs'), 'utf8');
const api = require(packageRoot);
const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addKeyword({ keyword: 'x-runtime-constraints', schemaType: 'object', valid: true });
const validateSchema = ajv.compile(schema);
const idempotencyKey = 'a'.repeat(64);

function validInput(overrides = {}) {
  return {
    schema_version: 1,
    checkpoint_type: 'POST_STEP',
    phase: 'implementation',
    resume_policy: 'SAFE_READ_ONLY',
    idempotency_key: idempotencyKey,
    state: {
      objective: 'Complete the synthetic acceptance task.',
      completed_steps: [{
        step_id: 'inspect',
        summary: 'Inspected fixture',
        status: 'VERIFIED',
        verification_ref: 'test://fixture/inspect',
      }],
      active_step: {
        step_id: 'verify',
        summary: 'Verify the checkpoint',
        status: 'RUNNING',
      },
      pending_operation_keys: ['b'.repeat(64)],
      verified_output_refs: [{
        kind: 'test-result',
        ref: 'test://result/001',
        sha256: 'c'.repeat(64),
      }],
      blockers: [],
      next_action: 'Run the recovery assertion.',
      progress_percent: 60,
      context_refs: ['test://task/brief'],
    },
    ...overrides,
  };
}

function expectCode(callback, code, statusCode = 400) {
  assert.throws(callback, error =>
    error && error.code === code && error.statusCode === statusCode
  );
}

test('standalone package metadata is portable and dependency-free', () => {
  assert.equal(manifest.name, '@oblivion-control-hub/chronicle-contract');
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.engines.node, '>=22.0.0');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
  assert.match(fs.readFileSync(path.join(packageRoot, 'LICENSE'), 'utf8'), /Apache License/);
  assert.equal(typeof api.normalizeCheckpointInput, 'function');
});

test('the module imports only Node crypto and exposes no runtime I/O adapters', () => {
  assert.match(source, /require\(['"]node:crypto['"]\)/);
  assert.doesNotMatch(source, /require\(['"](?:node:)?(?:fs|child_process|http|https|net|tls|dns|dgram|sqlite|worker_threads)['"]\)/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bprocess\.(?:env|kill|cwd|chdir)\b/);
});

test('schema uses JSON Schema Draft 2020-12, a resolvable public ID and strict compilation', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.$id, 'https://raw.githubusercontent.com/CodeGenesis98/Oblivion-Control-Hub/main/packages/chronicle-contract/chronicle-checkpoint-v1.schema.json');
  assert.equal(schema.additionalProperties, false);
  assert.equal(validateSchema(validInput()), true);
});

test('exports immutable v1 checkpoint and resume enums', () => {
  assert.deepEqual(api.CHECKPOINT_TYPES, [
    'PROGRESS', 'PRE_DISPATCH', 'POST_DISPATCH', 'POST_STEP', 'PRE_SHUTDOWN', 'RECOVERY',
  ]);
  assert.deepEqual(api.RESUME_POLICIES, [
    'SAFE_READ_ONLY', 'IDEMPOTENT_ONLY', 'OWNER_REVIEW', 'NEVER',
  ]);
  assert.equal(Object.isFrozen(api.CHECKPOINT_TYPES), true);
  assert.equal(Object.isFrozen(api.RESUME_POLICIES), true);
  assert.throws(() => api.CHECKPOINT_TYPES.push('UNSAFE'), TypeError);
});

test('normalizes a complete valid checkpoint and computes deterministic state hash', () => {
  const normalized = api.normalizeCheckpointInput(validInput());
  assert.equal(normalized.schemaVersion, 1);
  assert.equal(normalized.checkpointType, 'POST_STEP');
  assert.equal(normalized.resumePolicy, 'SAFE_READ_ONLY');
  assert.equal(normalized.sourceRunId, null);
  assert.equal(normalized.state.completed_steps.length, 1);
  assert.equal(normalized.state.active_step.status, 'RUNNING');
  assert.equal(normalized.state.progress_percent, 60);
  assert.match(normalized.stateHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(normalized.stateJson).objective, 'Complete the synthetic acceptance task.');
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.state), true);
  assert.equal(Object.isFrozen(normalized.state.completed_steps), true);
  assert.equal(Object.isFrozen(normalized.state.completed_steps[0]), true);
});

test('applies version and empty-state defaults', () => {
  const normalized = api.normalizeCheckpointInput({
    checkpoint_type: 'PROGRESS',
    phase: 'planning',
    resume_policy: 'OWNER_REVIEW',
    idempotency_key: idempotencyKey,
  });
  assert.equal(normalized.schemaVersion, 1);
  assert.equal(normalized.state.objective, undefined);
  assert.deepEqual(normalized.state.completed_steps, []);
  assert.equal(normalized.state.active_step, null);
  assert.deepEqual(normalized.state.pending_operation_keys, []);
  assert.deepEqual(normalized.state.verified_output_refs, []);
  assert.deepEqual(normalized.state.blockers, []);
  assert.equal(normalized.state.next_action, '');
  assert.equal(normalized.state.progress_percent, null);
  assert.deepEqual(normalized.state.context_refs, []);
});

test('all declared checkpoint types and resume policies are accepted', () => {
  for (const checkpointType of api.CHECKPOINT_TYPES) {
    for (const resumePolicy of api.RESUME_POLICIES) {
      const result = api.normalizeCheckpointInput(validInput({
        checkpoint_type: checkpointType,
        resume_policy: resumePolicy,
      }));
      assert.equal(result.checkpointType, checkpointType);
      assert.equal(result.resumePolicy, resumePolicy);
    }
  }
});

test('trims text and applies the documented Node.js UTF-16 code-unit boundary', () => {
  const normalized = api.normalizeCheckpointInput(validInput({
    phase: '  phase  ',
    state: { objective: '  ' + '😀'.repeat(400) + '  ' },
  }));
  assert.equal(normalized.phase, 'phase');
  assert.equal(normalized.state.objective.length, 800);
  const astralOverRuntimeLimit = validInput({ state: { objective: '😀'.repeat(401) } });
  assert.equal(validateSchema(astralOverRuntimeLimit), true,
    'JSON Schema maxLength counts Unicode code points, not UTF-16 code units');
  expectCode(() => api.normalizeCheckpointInput(astralOverRuntimeLimit), 'INVALID_OBJECTIVE');
});

test('accepts nullable optional source-run, active-step and output hash fields', () => {
  const normalized = api.normalizeCheckpointInput(validInput({
    source_run_id: null,
    state: {
      completed_steps: [{ step_id: 'step-null-ref', summary: 'nullable ref', status: 'VERIFIED', verification_ref: null }],
      active_step: null,
      verified_output_refs: [{ kind: 'artifact', ref: 'test://artifact/1', sha256: null }],
    },
  }));
  assert.equal(normalized.sourceRunId, null);
  assert.equal(normalized.state.active_step, null);
  assert.equal(Object.hasOwn(normalized.state.completed_steps[0], 'verification_ref'), false);
  assert.equal(validateSchema(validInput({ state: { completed_steps: [{ step_id: 'step-null-ref', summary: 'nullable ref', status: 'VERIFIED', verification_ref: null }] } })), true);
  assert.equal(Object.hasOwn(normalized.state.verified_output_refs[0], 'sha256'), false);
});

test('accepts each completed and active step status only in its designated slot', () => {
  const normalized = api.normalizeCheckpointInput(validInput({
    state: {
      completed_steps: [
        { step_id: 'one', summary: 'verified', status: 'VERIFIED' },
        { step_id: 'two', summary: 'completed', status: 'COMPLETED' },
        { step_id: 'three', summary: 'skipped', status: 'SKIPPED' },
      ],
      active_step: { step_id: 'four', summary: 'blocked', status: 'BLOCKED' },
    },
  }));
  assert.equal(normalized.state.completed_steps.length, 3);
  assert.equal(normalized.state.active_step.status, 'BLOCKED');
  assert.equal(validateSchema(validInput({
    state: { completed_steps: [{ step_id: 'x', summary: 'bad', status: 'RUNNING' }] },
  })), false);
});

test('rejects unsupported top-level and state fields', () => {
  expectCode(() => api.normalizeCheckpointInput({ ...validInput(), actor: 'hidden' }), 'UNSUPPORTED_CHECKPOINT_FIELD');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { objective: 'ok', api_key: 'not-real' },
  })), 'UNSUPPORTED_CHECKPOINT_STATE_FIELD');
});

test('rejects unsupported version, checkpoint type, policy and invalid idempotency key', () => {
  expectCode(() => api.normalizeCheckpointInput(validInput({ schema_version: 2 })), 'UNSUPPORTED_CHECKPOINT_SCHEMA_VERSION');
  expectCode(() => api.normalizeCheckpointInput(validInput({ checkpoint_type: 'UNKNOWN' })), 'INVALID_CHECKPOINT_TYPE');
  expectCode(() => api.normalizeCheckpointInput(validInput({ resume_policy: 'ALWAYS_RESUME' })), 'INVALID_RESUME_POLICY');
  expectCode(() => api.normalizeCheckpointInput(validInput({ idempotency_key: 'not-a-hash' })), 'INVALID_CHECKPOINT_IDEMPOTENCY_KEY');
});

test('rejects malformed or oversized source run references', () => {
  expectCode(() => api.normalizeCheckpointInput(validInput({ source_run_id: '../outside' })), 'INVALID_SOURCE_RUN_ID');
  expectCode(() => api.normalizeCheckpointInput(validInput({ source_run_id: 'x'.repeat(129) })), 'INVALID_SOURCE_RUN_ID');
});

test('rejects invalid steps, references and operation receipt keys', () => {
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { completed_steps: [{ step_id: 'a', summary: 'bad state', status: 'RUNNING' }] },
  })), 'INVALID_COMPLETED_STEP_STATUS');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { active_step: { step_id: 'a', summary: 'bad state', status: 'VERIFIED' } },
  })), 'INVALID_ACTIVE_STEP_STATUS');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { pending_operation_keys: ['not-a-hash'] },
  })), 'INVALID_PENDING_OPERATION_KEY');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { verified_output_refs: [{ kind: 'artifact', ref: 'test://1', sha256: 'bad' }] },
  })), 'INVALID_OUTPUT_SHA256');
});

test('enforces arrays, string fields and progress bounds', () => {
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { completed_steps: Array.from({ length: 51 }, (_, i) => ({ step_id: String(i), summary: 'x', status: 'VERIFIED' })) },
  })), 'INVALID_COMPLETED_STEPS');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { blockers: ['b'.repeat(501)] },
  })), 'INVALID_BLOCKERS_ITEM');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { progress_percent: 100.1 },
  })), 'INVALID_PROGRESS_PERCENT');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { progress_percent: Number.NaN },
  })), 'INVALID_PROGRESS_PERCENT');
});

test('rejects secret-shaped content without pretending to be full DLP', () => {
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { objective: 'api_key = synthetic-marker-only' },
  })), 'CHECKPOINT_SECRET_SHAPED_CONTENT_REJECTED');
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { next_action: ('Send ' + ['Bearer ', 'b'.repeat(43)].join('')) },
  })), 'CHECKPOINT_SECRET_SHAPED_CONTENT_REJECTED');
  assert.match(schema['x-runtime-constraints'].note, /not a complete DLP/i);
});

test('rejects top-level and nested getters without executing them', () => {
  let calls = 0;
  const top = validInput();
  Object.defineProperty(top, 'phase', {
    enumerable: true,
    get() { calls += 1; return 'phase'; },
  });
  expectCode(() => api.normalizeCheckpointInput(top), 'CHECKPOINT_ACCESSOR_REJECTED');

  const nested = validInput({ state: {} });
  Object.defineProperty(nested.state, 'objective', {
    enumerable: true,
    get() { calls += 1; return 'secret'; },
  });
  expectCode(() => api.normalizeCheckpointInput(nested), 'CHECKPOINT_ACCESSOR_REJECTED');
  assert.equal(calls, 0);
});

test('rejects accessors inside arrays without invoking the getter', () => {
  let calls = 0;
  const items = [];
  Object.defineProperty(items, '0', {
    enumerable: true,
    configurable: true,
    get() { calls += 1; return 'blocked'; },
  });
  items.length = 1;
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { blockers: items },
  })), 'CHECKPOINT_ACCESSOR_REJECTED');
  assert.equal(calls, 0);
});

test('rejects symbol, non-enumerable, augmented and sparse arrays', () => {
  const symbolState = { objective: 'ok' };
  symbolState[Symbol('private')] = 'hidden';
  expectCode(() => api.normalizeCheckpointInput(validInput({ state: symbolState })), 'CHECKPOINT_SYMBOL_REJECTED');

  const hiddenState = { objective: 'ok' };
  Object.defineProperty(hiddenState, 'hidden', { value: 'nope' });
  expectCode(() => api.normalizeCheckpointInput(validInput({ state: hiddenState })), 'CHECKPOINT_NON_ENUMERABLE_REJECTED');

  const sparse = [];
  sparse.length = 1;
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { blockers: sparse },
  })), 'CHECKPOINT_SPARSE_ARRAY_REJECTED');

  const augmented = ['safe'];
  augmented.extra = 'not-allowed';
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { blockers: augmented },
  })), 'CHECKPOINT_ARRAY_PROPERTY_REJECTED');
});

test('rejects custom prototypes for checkpoint and nested step objects', () => {
  const custom = Object.assign(Object.create({ id: 'hidden' }), {
    checkpoint_type: 'POST_STEP',
    phase: 'phase',
    resume_policy: 'SAFE_READ_ONLY',
    idempotency_key: idempotencyKey,
  });
  expectCode(() => api.normalizeCheckpointInput(custom), 'CHECKPOINT_PROTOTYPE_REJECTED');

  const nested = Object.assign(Object.create({ status: 'VERIFIED' }), {
    step_id: 'one',
    summary: 'ok',
  });
  expectCode(() => api.normalizeCheckpointInput(validInput({
    state: { completed_steps: [nested] },
  })), 'CHECKPOINT_PROTOTYPE_REJECTED');
});

test('the idempotency key is excluded from canonical state hash', () => {
  const first = api.normalizeCheckpointInput(validInput({ idempotency_key: 'a'.repeat(64) }));
  const second = api.normalizeCheckpointInput(validInput({ idempotency_key: 'b'.repeat(64) }));
  assert.equal(first.stateHash, second.stateHash);

  const changed = api.normalizeCheckpointInput(validInput({
    idempotency_key: 'b'.repeat(64),
    state: { ...validInput().state, progress_percent: 61 },
  }));
  assert.notEqual(first.stateHash, changed.stateHash);
});

test('schema runtime extensions define the implementation-only rules', () => {
  const limits = schema['x-runtime-constraints'];
  assert.equal(limits.reject_secret_assignment_markers, true);
  assert.equal(limits.reject_bearer_token_markers, true);
  assert.equal(limits.reject_accessors_without_invocation, true);
  assert.equal(limits.state_hash_excludes_idempotency_key, true);
  assert.match(limits.json_schema_max_length_unit, /Unicode code points/);
  assert.match(limits.string_length_unit, /UTF-16 code units/);
});


function persistedRecord(overrides = {}) {
  const normalized = api.normalizeCheckpointInput(validInput());
  return {
    schema_version: normalized.schemaVersion,
    checkpoint_type: normalized.checkpointType,
    phase: normalized.phase,
    resume_policy: normalized.resumePolicy,
    idempotency_key: normalized.idempotencyKey,
    source_run_id: normalized.sourceRunId,
    state_json: normalized.stateJson,
    state_sha256: normalized.stateHash,
    ...overrides,
  };
}

test('verifies a canonical persisted checkpoint against its recomputed SHA-256', () => {
  const result = api.verifyPersistedCheckpointHash(persistedRecord());
  assert.deepEqual(result, {
    valid: true,
    reason: null,
    computedHash: persistedRecord().state_sha256,
  });
  assert.equal(Object.isFrozen(result), true);
});

test('detects changed persisted state when the recorded digest is unchanged', () => {
  const record = persistedRecord();
  const changed = JSON.parse(record.state_json);
  changed.progress_percent = 61;
  record.state_json = JSON.stringify(changed);
  const result = api.verifyPersistedCheckpointHash(record);
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'CHECKPOINT_HASH_MISMATCH');
  assert.match(result.computedHash, /^[a-f0-9]{64}$/);
});

test('rejects syntactically valid but non-canonical persisted state JSON', () => {
  const record = persistedRecord();
  const state = JSON.parse(record.state_json);
  state.objective = '  ' + state.objective + '  ';
  record.state_json = JSON.stringify(state);
  const result = api.verifyPersistedCheckpointHash(record);
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'NON_CANONICAL_STATE_JSON');
});

test('binds persisted metadata fields included in the canonical digest', () => {
  const record = persistedRecord({ phase: 'different-phase' });
  const result = api.verifyPersistedCheckpointHash(record);
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'CHECKPOINT_HASH_MISMATCH');
});

test('fails closed on malformed JSON and invalid stored digest encodings', () => {
  const malformed = persistedRecord({ state_json: '{not-json' });
  assert.equal(api.verifyPersistedCheckpointHash(malformed).reason, 'INVALID_STATE_JSON');
  const malformedDigest = persistedRecord({ state_sha256: 'not-a-digest' });
  assert.equal(api.verifyPersistedCheckpointHash(malformedDigest).reason, 'INVALID_STORED_STATE_HASH');
});

test('rejects accessor-backed persisted metadata without invoking getters', () => {
  let calls = 0;
  const record = persistedRecord();
  Object.defineProperty(record, 'state_json', {
    enumerable: true,
    get() { calls += 1; return '{}'; },
  });
  const result = api.verifyPersistedCheckpointHash(record);
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'CHECKPOINT_ACCESSOR_REJECTED');
  assert.equal(calls, 0);
});
