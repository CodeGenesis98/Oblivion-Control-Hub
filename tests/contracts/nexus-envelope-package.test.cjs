'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const packageRoot = path.join(root, 'packages', 'nexus-envelope');
const pkg = require(packageRoot);
const packageManifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const canonicalSchema = JSON.parse(fs.readFileSync(path.join(root, 'schemas', 'nexus-message-v1.schema.json'), 'utf8'));
const packagedSchema = JSON.parse(fs.readFileSync(path.join(packageRoot, 'nexus-message-v1.schema.json'), 'utf8'));
const { vectors, buildEnvelope } = require('./support/vectors.cjs');
const referenceNow = Date.parse(vectors.reference_now);

test('standalone package ships the canonical schema and has no runtime dependencies', () => {
  assert.deepEqual(packagedSchema, canonicalSchema);
  assert.deepEqual(pkg.schema, canonicalSchema);
  assert.equal(packageManifest.name, '@oblivion-control-hub/nexus-envelope');
  assert.equal(packageManifest.license, 'Apache-2.0');
  assert.match(fs.readFileSync(path.join(packageRoot, 'LICENSE'), 'utf8'), /Apache License/);
  assert.equal(packageManifest.engines.node, '>=22.0.0');
  assert.equal(packageManifest.dependencies, undefined);
  assert.equal(packageManifest.devDependencies, undefined);
  assert.equal(typeof pkg.normalizeEnvelope, 'function');
  assert.equal(typeof pkg.validateEnvelope, 'function');
  assert.equal(typeof pkg.NexusEnvelopeError, 'function');
});

for (const vector of vectors.valid) {
  test('package normalizer accepts valid vector: ' + vector.id, () => {
    const normalized = pkg.normalizeEnvelope(buildEnvelope(vector), referenceNow);
    assert.equal(normalized.schemaVersion, 1);
    assert.match(normalized.canonicalHash, /^[a-f0-9]{64}$/);
    assert.equal(typeof normalized.payloadJson, 'string');
    assert.ok(normalized.expiresAt);
  });
}

for (const vector of [...vectors.schema_invalid, ...vectors.runtime_invalid]) {
  test('package normalizer rejects invalid vector: ' + vector.id, () => {
    assert.throws(
      () => pkg.normalizeEnvelope(buildEnvelope(vector), referenceNow),
      error => error instanceof pkg.NexusEnvelopeError && typeof error.code === 'string'
    );
  });
}

test('normalization is deterministic and canonical hash covers payload and delivery semantics', () => {
  const base = buildEnvelope(vectors.valid[0]);
  const first = pkg.normalizeEnvelope(base, referenceNow);
  const retry = pkg.normalizeEnvelope(base, referenceNow);
  assert.equal(first.canonicalHash, retry.canonicalHash);

  const changedPayload = structuredClone(base);
  changedPayload.payload.sample_index += 1;
  const changed = pkg.normalizeEnvelope(changedPayload, referenceNow);
  assert.notEqual(changed.canonicalHash, first.canonicalHash);

  const changedExpiry = structuredClone(base);
  changedExpiry.expires_at = '2026-12-16T20:00:00.000Z';
  const expiryChanged = pkg.normalizeEnvelope(changedExpiry, referenceNow);
  assert.notEqual(expiryChanged.canonicalHash, first.canonicalHash);
});

test('validateEnvelope returns structured errors without throwing', () => {
  const valid = pkg.validateEnvelope(buildEnvelope(vectors.valid[0]), referenceNow);
  assert.equal(valid.valid, true);
  assert.equal(valid.error, null);
  assert.equal(valid.value.schemaVersion, 1);

  const invalid = pkg.validateEnvelope(buildEnvelope(vectors.schema_invalid[0]), referenceNow);
  assert.equal(invalid.valid, false);
  assert.equal(invalid.value, null);
  assert.equal(invalid.error.name, 'NexusEnvelopeError');
  assert.equal(invalid.error.code, 'UNSUPPORTED_NEXUS_ENVELOPE_FIELD');
});

test('normalizer rejects circular payloads and non-JSON object prototypes', () => {
  const circular = buildEnvelope(vectors.valid[0]);
  circular.payload.self = circular.payload;
  assert.throws(
    () => pkg.normalizeEnvelope(circular, referenceNow),
    error => error.code === 'NEXUS_PAYLOAD_CIRCULAR_REFERENCE'
  );

  const withDate = buildEnvelope(vectors.valid[0]);
  withDate.payload.when = new Date(vectors.reference_now);
  assert.throws(
    () => pkg.normalizeEnvelope(withDate, referenceNow),
    error => error.code === 'NEXUS_PAYLOAD_INVALID_OBJECT_PROTOTYPE'
  );
});

test('package constants are immutable views of the v1 contract', () => {
  assert.deepEqual(pkg.MESSAGE_TYPES, canonicalSchema.properties.type.enum);
  assert.deepEqual(pkg.PRIORITIES, canonicalSchema.properties.priority.enum);
  assert.equal(pkg.DEFAULTS.priority, canonicalSchema.properties.priority.default);
  assert.equal(pkg.DEFAULTS.max_attempts, canonicalSchema.properties.max_attempts.default);
  assert.equal(pkg.LIMITS.max_payload_bytes, canonicalSchema['x-runtime-constraints'].max_payload_bytes);
  assert.equal(pkg.LIMITS.max_payload_depth, canonicalSchema['x-runtime-constraints'].max_payload_depth);
  assert.equal(Object.isFrozen(pkg.MESSAGE_TYPES), true);
  assert.equal(Object.isFrozen(pkg.PRIORITIES), true);
});


test('exported schema is deeply immutable', () => {
  assert.equal(Object.isFrozen(pkg.schema), true);
  assert.equal(Object.isFrozen(pkg.schema.properties), true);
  assert.equal(Object.isFrozen(pkg.schema.properties.type.enum), true);
  assert.throws(() => pkg.schema.properties.type.enum.push('UNSUPPORTED'), TypeError);
  assert.equal(pkg.MESSAGE_TYPES.includes('UNSUPPORTED'), false);
});

test('normalizer rejects accessor properties without executing getters', () => {
  const envelope = buildEnvelope(vectors.valid[0]);
  let getterCalls = 0;
  Object.defineProperty(envelope.payload, 'computed', {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 'must-not-be-read';
    }
  });

  assert.throws(
    () => pkg.normalizeEnvelope(envelope, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'NEXUS_PAYLOAD_NON_JSON_PROPERTY'
  );
  assert.equal(getterCalls, 0);

  const rootEnvelope = buildEnvelope(vectors.valid[0]);
  Object.defineProperty(rootEnvelope, 'from', {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 'must-not-be-read';
    }
  });
  assert.throws(
    () => pkg.normalizeEnvelope(rootEnvelope, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'INVALID_NEXUS_ENVELOPE'
  );
  assert.equal(getterCalls, 0);
});

test('normalizer rejects sparse, accessor-backed and augmented arrays', () => {
  for (const [label, value, code] of [
    ['sparse', new Array(1), 'NEXUS_PAYLOAD_SPARSE_ARRAY_OR_EXTRA_PROPERTY'],
    ['augmented', Object.assign(['value'], { extra: true }), 'NEXUS_PAYLOAD_SPARSE_ARRAY_OR_EXTRA_PROPERTY']
  ]) {
    const envelope = buildEnvelope(vectors.valid[0]);
    envelope.payload.items = value;
    assert.throws(
      () => pkg.normalizeEnvelope(envelope, referenceNow),
      error => error instanceof pkg.NexusEnvelopeError && error.code === code,
      label
    );
  }

  const accessorArray = ['safe'];
  Object.defineProperty(accessorArray, '0', {
    enumerable: true,
    configurable: true,
    get() { throw new Error('array getter must not run'); }
  });
  const envelope = buildEnvelope(vectors.valid[0]);
  envelope.payload.items = accessorArray;
  assert.throws(
    () => pkg.normalizeEnvelope(envelope, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'NEXUS_PAYLOAD_SPARSE_ARRAY_OR_ACCESSOR'
  );
});

test('normalizer rejects explicit undefined values instead of treating them as omitted JSON fields', () => {
  const envelope = buildEnvelope(vectors.valid[0]);
  envelope.priority = undefined;
  assert.throws(
    () => pkg.normalizeEnvelope(envelope, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'INVALID_NEXUS_PRIORITY'
  );
});


test('invalid reference-time values are reported as validation errors', () => {
  const envelope = buildEnvelope(vectors.valid[0]);
  const result = pkg.validateEnvelope(envelope, { not: 'a supported time value' });
  assert.equal(result.valid, false);
  assert.equal(result.error.code, 'INVALID_NEXUS_REFERENCE_TIME');
  assert.throws(
    () => pkg.normalizeEnvelope(envelope, { not: 'a supported time value' }),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'INVALID_NEXUS_REFERENCE_TIME'
  );
});


test('normalizer rejects symbol and non-enumerable properties', () => {
  const symbolEnvelope = buildEnvelope(vectors.valid[0]);
  symbolEnvelope.payload[Symbol('hidden')] = 'not-json';
  assert.throws(
    () => pkg.normalizeEnvelope(symbolEnvelope, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'NEXUS_PAYLOAD_SYMBOL_KEY_REJECTED'
  );

  const hiddenPayload = buildEnvelope(vectors.valid[0]);
  Object.defineProperty(hiddenPayload.payload, 'hidden', { value: 'not-json', enumerable: false });
  assert.throws(
    () => pkg.normalizeEnvelope(hiddenPayload, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'NEXUS_PAYLOAD_NON_JSON_PROPERTY'
  );

  const hiddenEnvelope = buildEnvelope(vectors.valid[0]);
  Object.defineProperty(hiddenEnvelope, 'unexpected', { value: true, enumerable: false });
  assert.throws(
    () => pkg.normalizeEnvelope(hiddenEnvelope, referenceNow),
    error => error instanceof pkg.NexusEnvelopeError && error.code === 'INVALID_NEXUS_ENVELOPE'
  );
});
