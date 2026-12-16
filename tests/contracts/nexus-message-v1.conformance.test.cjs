'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { vectors, buildEnvelope } = require('./support/vectors.cjs');
const { schema, validateSchema, validateEnvelope } = require('./support/validate-envelope.cjs');

const referenceNow = Date.parse(vectors.reference_now);

test('Nexus v1 schema is Draft 2020-12 and compiles with full format validation', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.additionalProperties, false);
  assert.equal(typeof validateSchema, 'function');
  assert.equal(validateSchema(buildEnvelope(vectors.valid[0])), true);
});

for (const vector of vectors.valid) {
  test('accepts shared valid vector: ' + vector.id, () => {
    const envelope = buildEnvelope(vector);
    const result = validateEnvelope(envelope, { now: referenceNow });
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.equal(result.stage, 'accepted');
  });
}

for (const vector of vectors.schema_invalid) {
  test('rejects shared schema-invalid vector: ' + vector.id, () => {
    const envelope = buildEnvelope(vector);
    const result = validateEnvelope(envelope, { now: referenceNow });
    assert.equal(result.valid, false);
    assert.equal(result.stage, 'schema');
    assert.ok(result.errors.length > 0);
  });
}

for (const vector of vectors.runtime_invalid) {
  test('rejects shared runtime-invalid vector: ' + vector.id, () => {
    const envelope = buildEnvelope(vector);
    assert.equal(validateSchema(envelope), true, 'vector must satisfy the JSON Schema');
    const result = validateEnvelope(envelope, { now: referenceNow });
    assert.equal(result.valid, false);
    assert.equal(result.stage, 'runtime');
    assert.ok(result.errors.length > 0);
  });
}

test('runtime limits are read from the published schema extension', () => {
  const limits = schema['x-runtime-constraints'];
  assert.equal(limits.max_payload_bytes, 16384);
  assert.equal(limits.max_payload_depth, 8);
  assert.equal(limits.default_ttl_seconds, 86400);
  assert.equal(limits.maximum_ttl_seconds, 604800);
  assert.equal(limits.minimum_future_expiry_seconds, 60);
  assert.equal(limits.reject_secret_shaped_property_names, true);
  assert.equal(limits.reject_bearer_token_markers, true);
  assert.equal(limits.reject_pem_private_key_markers, true);
});
