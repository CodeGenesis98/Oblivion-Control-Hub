'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const root = path.resolve(__dirname, '../..');
const schema = JSON.parse(fs.readFileSync(path.join(root, 'schemas/command-deck-api-v1.schema.json'), 'utf8'));
const approvalExample = JSON.parse(fs.readFileSync(path.join(root, 'examples/command-deck-approval-response-v1.json'), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
addFormats(ajv, { mode: 'full' });
ajv.addKeyword({ keyword: 'x-contract-constraints', schemaType: 'object', valid: true });
ajv.addSchema(schema);

const validateResponse = ajv.getSchema(schema.$id);
const validateDecisionRequest = ajv.compile({
  $ref: schema.$id + '#/$defs/approvalDecisionRequest'
});

const at = '2026-12-17T19:00:00Z';
const base = { schemaVersion: 1, requestId: 'req-120' };

function task(overrides = {}) {
  return {
    id: 'task-120',
    title: 'Review API contract',
    projectId: 'project-hub',
    projectName: 'Control Hub',
    agentId: 'agent-director',
    agentName: 'The Director',
    priority: 'NORMAL',
    status: 'RUNNING',
    createdAt: at,
    updatedAt: at,
    ...overrides
  };
}

function participant(overrides = {}) {
  return {
    id: 'agent-director',
    name: 'The Director',
    kind: 'SUPERVISOR',
    status: 'RUNNING',
    role: 'Local supervisor',
    lastSeenAt: at,
    ...overrides
  };
}

function event(overrides = {}) {
  return {
    id: 'event-120',
    type: 'TASK_STATUS_CHANGED',
    actorLabel: 'The Director',
    message: 'Task moved to review',
    taskId: 'task-120',
    occurredAt: at,
    ...overrides
  };
}

function approval(overrides = {}) {
  return {
    id: 'approval-120',
    taskId: 'task-120',
    agentName: 'Local worker',
    summary: 'Modify a shared project configuration',
    preview: {
      entries: [
        { label: 'Path', value: 'workspace/configuration' },
        { label: 'Change', value: 'Update the project configuration file.' }
      ]
    },
    operation: 'filesystem.write',
    resource: 'workspace/configuration',
    risk: 'HIGH',
    status: 'PENDING',
    revision: 3,
    payloadHash: 'a'.repeat(64),
    policyVersion: 'aegis-v1',
    createdAt: at,
    expiresAt: '2026-12-17T20:00:00Z',
    ...overrides
  };
}

function collection(items = []) {
  return { items, page: { hasMore: false, nextCursor: null } };
}

function validResponses() {
  return [
    {
      ...base,
      data: {
        generatedAt: at,
        counts: {
          queuedTasks: 2,
          runningTasks: 1,
          reviewRequiredTasks: 1,
          completedTasks: 12,
          failedTasks: 0,
          cancelledTasks: 0,
          pendingApprovals: 1,
          onlineParticipants: 3
        }
      }
    },
    { ...base, data: collection([task()]) },
    { ...base, data: collection([participant()]) },
    { ...base, data: collection([event()]) },
    { ...base, data: collection([approval()]) },
    {
      ...base,
      data: {
        approvalId: 'approval-120',
        decisionId: 'decision-120',
        decision: 'APPROVED',
        revision: 4,
        recordedAt: at,
        replayed: false,
        dispatchStatus: 'NOT_DISPATCHED'
      }
    },
    {
      ...base,
      error: {
        code: 'UNAVAILABLE',
        message: 'The local data source is temporarily unavailable.',
        retryable: true
      }
    }
  ];
}

test('Command Deck API v1 schema is Draft 2020-12, versioned and strict', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.match(schema.$id, /command-deck-api-v1.schema.json$/);
  assert.equal(typeof validateResponse, 'function');
  assert.equal(schema['x-contract-constraints'].maximum_page_size, 100);
  assert.equal(schema['x-contract-constraints'].approval_preview_requires_server_side_redaction, true);
  assert.equal(schema['x-contract-constraints'].approval_preview_render_as_text, true);
  assert.equal(schema['x-contract-constraints'].approval_command_is_not_dispatch, true);
});

test('all seven public response envelope shapes validate', () => {
  for (const response of validResponses()) {
    assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  }
});

test('checked-in synthetic approval example conforms to the v1 response schema', () => {
  assert.equal(validateResponse(approvalExample), true, JSON.stringify(validateResponse.errors));
});

test('task, participant, event and approval collections accept bounded typed records', () => {
  for (const [items, mutate] of [
    [[task()], (item) => { item.status = 'UNKNOWN'; }],
    [[participant()], (item) => { item.kind = 'UNBOUNDED_RUNTIME'; }],
    [[event()], (item) => { item.type = 'RAW_INTERNAL_EVENT'; }],
    [[approval()], (item) => { item.payloadHash = 'not-a-hash'; }]
  ]) {
    const response = { ...base, data: collection(items) };
    mutate(items[0]);
    assert.equal(validateResponse(response), false);
  }
});

test('read responses reject unknown fields and raw action parameters', () => {
  const unknownTop = { ...base, data: collection([task()]), apiKey: 'secret-marker' };
  const secretOnTask = { ...base, data: collection([{ ...task(), accessToken: 'secret-marker' }]) };
  const rawPrivateParams = { ...base, data: collection([{ ...approval(), parameters: { password: 'secret-marker' } }]) };
  const malformedPreview = { ...base, data: collection([{ ...approval(), preview: { entries: [{ label: 'Change', value: 'Update config' }], rawPayload: { password: 'secret-marker' } } }]) };
  for (const response of [unknownTop, secretOnTask, rawPrivateParams, malformedPreview]) {
    assert.equal(validateResponse(response), false);
  }
});

test('approval preview stays a bounded text-only display contract', () => {
  const response = {
    ...base,
    data: collection([approval({ preview: { entries: [{ label: 'Change', value: '<script>alert(1)</script>' }] } })])
  };
  assert.equal(validateResponse(response), true);
});

test('page cursor state is internally consistent and page size is bounded', () => {
  const validMore = { ...base, data: { items: [task()], page: { hasMore: true, nextCursor: 'cursor-abc-123' } } };
  const invalidMore = { ...base, data: { items: [task()], page: { hasMore: true, nextCursor: null } } };
  const invalidEnd = { ...base, data: { items: [task()], page: { hasMore: false, nextCursor: 'cursor-abc-123' } } };
  const tooMany = { ...base, data: collection(Array.from({ length: 101 }, (_, index) => task({ id: 'task-' + index }))) };
  assert.equal(validateResponse(validMore), true);
  assert.equal(validateResponse(invalidMore), false);
  assert.equal(validateResponse(invalidEnd), false);
  assert.equal(validateResponse(tooMany), false);
});

test('error envelopes are bounded and never accept stack traces or arbitrary diagnostics', () => {
  const oversized = {
    ...base,
    error: { code: 'INTERNAL_ERROR', message: 'x'.repeat(501), retryable: false }
  };
  const withStack = {
    ...base,
    error: { code: 'INTERNAL_ERROR', message: 'Failed.', retryable: false, stack: 'private stack' }
  };
  const malformedFieldErrors = {
    ...base,
    error: {
      code: 'VALIDATION_ERROR',
      message: 'Invalid request.',
      retryable: false,
      fieldErrors: [{ field: 'title', code: 'TOO_LONG', message: 'Too long.', internalPath: 'D:/private' }]
    }
  };
  for (const response of [oversized, withStack, malformedFieldErrors]) {
    assert.equal(validateResponse(response), false);
  }
});

test('approval decision command is a separate strict request contract', () => {
  const request = {
    schemaVersion: 1,
    decision: 'APPROVE',
    expectedPayloadHash: 'a'.repeat(64),
    expectedPolicyVersion: 'aegis-v1',
    expectedRevision: 3,
    idempotencyKey: 'b'.repeat(64),
    note: 'Reviewed against the displayed operation and resource.'
  };
  assert.equal(validateDecisionRequest(request), true, JSON.stringify(validateDecisionRequest.errors));
  assert.equal(validateResponse(request), false, 'a command request is not a read/response envelope');
  assert.equal(validateDecisionRequest({ ...request, actorId: 'agent-worker' }), false);
  assert.equal(validateDecisionRequest({ ...request, idempotencyKey: 'short' }), false);
  assert.equal(validateDecisionRequest({ ...request, decision: 'EXECUTE' }), false);
  assert.equal(validateDecisionRequest({ ...request, expectedRevision: 0 }), false);
});

test('approval decision receipt proves a decision was recorded but never dispatches work', () => {
  const receipt = {
    ...base,
    data: {
      approvalId: 'approval-120',
      decisionId: 'decision-120',
      decision: 'APPROVED',
      revision: 4,
      recordedAt: at,
      replayed: false,
      dispatchStatus: 'NOT_DISPATCHED'
    }
  };
  assert.equal(validateResponse(receipt), true);
  assert.equal(validateResponse({
    ...receipt,
    data: { ...receipt.data, dispatchStatus: 'DISPATCHED' }
  }), false);
});

test('unknown, oversized and malformed IDs are rejected throughout public records', () => {
  const badTask = { ...base, data: collection([task({ id: '<img src=x>' })]) };
  const longApproval = { ...base, data: collection([approval({ id: 'a'.repeat(81) })]) };
  const invalidDate = { ...base, data: collection([event({ occurredAt: 'not-a-date' })]) };
  for (const response of [badTask, longApproval, invalidDate]) {
    assert.equal(validateResponse(response), false);
  }
});
