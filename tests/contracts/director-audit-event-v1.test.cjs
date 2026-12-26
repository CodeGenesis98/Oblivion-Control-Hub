'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const root = path.resolve(__dirname, '../..');
const schema = JSON.parse(fs.readFileSync(
  path.join(root, 'schemas/director-audit-event-v1.schema.json'),
  'utf8'
));
const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
addFormats(ajv, { mode: 'full' });
ajv.addKeyword({ keyword: 'x-contract-constraints', schemaType: 'object', valid: true });
ajv.addSchema(schema);
const validate = ajv.getSchema(schema.$id);

const at = '2026-12-18T00:00:00.000Z';
const hash = 'a'.repeat(64);

function event(overrides = {}) {
  return {
    schemaVersion: 1,
    eventId: 'evt_' + '1'.repeat(24),
    streamId: 'director',
    sequence: 1,
    eventType: 'MESSAGE_APPLIED',
    actor: { kind: 'DIRECTOR', id: 'director-v1' },
    subject: {
      taskId: 'task-126',
      messageId: 'msg_' + '2'.repeat(24),
      checkpointId: 'chk_' + '3'.repeat(24)
    },
    occurredAt: at,
    sourcePayloadSha256: hash,
    previousEventHash: null,
    eventHash: 'b'.repeat(64),
    details: { outcome: 'APPLIED' },
    ...overrides
  };
}

function valid(value) {
  return validate(value) === true;
}

test('Director Audit Event v1 schema is strict Draft 2020-12 and carries storage invariants', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.match(schema.$id, /director-audit-event-v1\.schema\.json$/);
  assert.equal(typeof validate, 'function');
  assert.equal(schema['x-contract-constraints'].append_only, true);
  assert.equal(schema['x-contract-constraints'].updates_and_deletes_forbidden, true);
  assert.equal(schema['x-contract-constraints'].no_foreign_key_to_queue_or_task, true);
  assert.equal(schema['x-contract-constraints'].receipt_progress_ack_cursor_audit_same_transaction, true);
  assert.equal(schema['x-contract-constraints'].hash_is_integrity_not_authenticity, true);
});

test('accepts a bounded Director processing event and a linked subsequent stream event', () => {
  assert.equal(valid(event()), true, JSON.stringify(validate.errors));
  const next = event({
    eventId: 'evt_' + '4'.repeat(24),
    sequence: 2,
    previousEventHash: 'b'.repeat(64),
    eventHash: 'c'.repeat(64),
    eventType: 'MESSAGE_REVIEW_REQUIRED',
    details: { outcome: 'REVIEW_REQUIRED', reasonCode: 'CHECKPOINT_INTEGRITY_MISMATCH' }
  });
  assert.equal(valid(next), true, JSON.stringify(validate.errors));
});

test('requires a null genesis predecessor and a digest predecessor after sequence one', () => {
  assert.equal(valid(event({ previousEventHash: hash })), false);
  assert.equal(valid(event({ sequence: 2, previousEventHash: null })), false);
  assert.equal(valid(event({ sequence: 2, previousEventHash: hash })), true);
});

test('rejects unknown fields, raw payloads, credential material and arbitrary metadata', () => {
  const cases = [
    event({ rawPayload: { authorization: ['Bearer ', 'c'.repeat(43)].join('') } }),
    event({ claimToken: 'do-not-store' }),
    event({ details: { outcome: 'APPLIED', freeformPrompt: 'unbounded model content' } }),
    event({ actor: { kind: 'DIRECTOR', id: 'director-v1', accessToken: 'secret-marker' } }),
  ];
  for (const candidate of cases) assert.equal(valid(candidate), false);
});

test('rejects invalid IDs, stream names, sequence values, hashes and timestamps', () => {
  const cases = [
    event({ eventId: 'event-1' }),
    event({ streamId: 'task:../private' }),
    event({ sequence: 0 }),
    event({ eventHash: 'not-a-digest' }),
    event({ previousEventHash: 'not-a-digest' }),
    event({ sourcePayloadSha256: 'not-a-digest' }),
    event({ occurredAt: 'not-a-date' }),
    event({ subject: {} }),
  ];
  for (const candidate of cases) assert.equal(valid(candidate), false);
});

test('binds message outcome and recovery recommendations to their event types', () => {
  assert.equal(valid(event({
    eventType: 'MESSAGE_APPLIED',
    details: { outcome: 'REVIEW_REQUIRED', reasonCode: 'CONFLICT' }
  })), false);
  assert.equal(valid(event({
    eventType: 'MESSAGE_REVIEW_REQUIRED',
    details: { outcome: 'REVIEW_REQUIRED' }
  })), false);
  assert.equal(valid(event({
    eventType: 'RECOVERY_ASSESSED',
    details: { recoveryRecommendation: 'OWNER_REVIEW' }
  })), true);
  assert.equal(valid(event({
    eventType: 'RECOVERY_ASSESSED',
    details: { outcome: 'APPLIED' }
  })), false);
});

test('owner decision events require owner actor, approval reference and immutable decision binding', () => {
  const ownerDecision = event({
    eventType: 'OWNER_DECISION_RECORDED',
    actor: { kind: 'OWNER', id: 'owner-local' },
    subject: { approvalId: 'approval-126', taskId: 'task-126' },
    details: {
      decision: 'DENIED',
      approvalRevision: 4,
      approvalPayloadHash: hash,
      policyVersion: 'aegis-v1',
      idempotencyKey: 'decision:126:approval4'
    }
  });
  assert.equal(valid(ownerDecision), true, JSON.stringify(validate.errors));
  assert.equal(valid({ ...ownerDecision, actor: { kind: 'DIRECTOR', id: 'director-v1' } }), false);
  assert.equal(valid({ ...ownerDecision, subject: { taskId: 'task-126' } }), false);
  assert.equal(valid({
    ...ownerDecision,
    details: { decision: 'DENIED', approvalRevision: 4, approvalPayloadHash: hash }
  }), false);
});

test('does not accept an owner decision with an invalid revision or non-idempotent key shape', () => {
  const base = event({
    eventType: 'OWNER_DECISION_RECORDED',
    actor: { kind: 'OWNER', id: 'owner-local' },
    subject: { approvalId: 'approval-126' },
    details: {
      decision: 'APPROVED',
      approvalRevision: 1,
      approvalPayloadHash: hash,
      policyVersion: 'aegis-v1',
      idempotencyKey: 'decision:126:approval1'
    }
  });
  assert.equal(valid({ ...base, details: { ...base.details, approvalRevision: 0 } }), false);
  assert.equal(valid({ ...base, details: { ...base.details, idempotencyKey: 'short' } }), false);
});
