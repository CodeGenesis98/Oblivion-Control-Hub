'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const schema = JSON.parse(fs.readFileSync(path.join(root, 'schemas/nexus-message-v1.schema.json'), 'utf8'));
const example = JSON.parse(fs.readFileSync(path.join(root, 'examples/nexus-message-v1.json'), 'utf8'));

test('Nexus envelope schema is strict and versioned', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.properties.schema_version.const, 1);
  assert.equal(schema.additionalProperties, false);
  assert.ok(schema.required.includes('idempotency_key'));
  assert.ok(schema.required.includes('conversation_id'));
  assert.ok(schema.required.includes('from'));
  assert.ok(schema.required.includes('to'));
  assert.ok(schema.required.includes('type'));
  assert.ok(schema.required.includes('payload'));
});

test('public example conforms to the declared v1 envelope fields', () => {
  for (const required of schema.required) assert.ok(Object.hasOwn(example, required), 'missing ' + required);
  for (const key of Object.keys(example)) assert.ok(Object.hasOwn(schema.properties, key), 'unknown field ' + key);
  assert.equal(example.schema_version, schema.properties.schema_version.const);
  assert.match(example.idempotency_key, new RegExp(schema.properties.idempotency_key.pattern));
  assert.ok(example.idempotency_key.length >= schema.properties.idempotency_key.minLength);
  assert.ok(example.idempotency_key.length <= schema.properties.idempotency_key.maxLength);
  assert.match(example.conversation_id, new RegExp(schema.properties.conversation_id.pattern));
  assert.match(example.from, new RegExp(schema.properties.from.pattern));
  assert.match(example.to, new RegExp(schema.properties.to.pattern));
  assert.ok(schema.properties.type.enum.includes(example.type));
  assert.ok(schema.properties.priority.enum.includes(example.priority));
  assert.ok(example.max_attempts >= schema.properties.max_attempts.minimum);
  assert.ok(example.max_attempts <= schema.properties.max_attempts.maximum);
  assert.equal(typeof example.payload, 'object');
  assert.ok(!Array.isArray(example.payload));
  assert.ok(Object.keys(example.payload).length <= schema['$defs'].payloadObject.maxProperties);
});

test('payload runtime limits are explicit and security claims are bounded', () => {
  const limits = schema['x-runtime-constraints'];
  assert.equal(limits.max_payload_bytes, 16384);
  assert.equal(limits.max_payload_depth, 8);
  assert.equal(limits.maximum_ttl_seconds, 604800);
  assert.match(limits.note, /not a complete DLP/i);
});
