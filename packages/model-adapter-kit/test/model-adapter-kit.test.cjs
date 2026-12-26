'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  REQUIRED_METHODS,
  normalizeModelRequest,
  normalizeModelResponse,
  validateModelAdapter,
  createModelAdapterRegistry,
  createSimulationModelAdapter
} = require('../index.cjs');

const validRequest = () => ({
  requestId: 'request-001',
  conversationId: 'conversation-001',
  modelId: 'qwen3.5:4b',
  messages: [
    { role: 'system', content: 'Be concise.' },
    { role: 'user', content: 'Review this code.' }
  ]
});

test('required model adapter methods are immutable and distinct from worker operations', () => {
  assert.deepEqual(REQUIRED_METHODS, ['health', 'listModels', 'capabilities', 'generate', 'cancel']);
  assert.equal(Object.isFrozen(REQUIRED_METHODS), true);
  assert.equal(REQUIRED_METHODS.includes('dispatch'), false);
});

test('normalizes a minimal task-scoped request and applies safe defaults', () => {
  const request = normalizeModelRequest(validRequest());
  assert.equal(request.temperature, 0.2);
  assert.equal(request.maxOutputTokens, 1024);
  assert.equal(request.purpose, 'conversation');
  assert.equal(request.taskId, null);
  assert.equal(Object.isFrozen(request), true);
  assert.equal(Object.isFrozen(request.messages), true);
});

test('normalizes bounded request options and preserves the task reference', () => {
  const request = normalizeModelRequest({
    ...validRequest(),
    taskId: 'task_abc123',
    purpose: 'code-review',
    temperature: 0.7,
    maxOutputTokens: 2048
  });
  assert.equal(request.taskId, 'task_abc123');
  assert.equal(request.purpose, 'code-review');
  assert.equal(request.temperature, 0.7);
  assert.equal(request.maxOutputTokens, 2048);
});

test('rejects request accessors without invoking the getter', () => {
  let invoked = false;
  const input = validRequest();
  Object.defineProperty(input, 'modelId', {
    enumerable: true,
    get() { invoked = true; return 'qwen3.5:4b'; }
  });
  assert.throws(() => normalizeModelRequest(input), error =>
    error && error.code === 'MODEL_REQUEST_ACCESSOR_REJECTED');
  assert.equal(invoked, false);
});

test('rejects symbols, custom prototypes and unsupported input roles', () => {
  const symbolInput = validRequest();
  symbolInput[Symbol('private')] = 'value';
  assert.throws(() => normalizeModelRequest(symbolInput), /symbol/);
  const prototypeInput = Object.assign(Object.create({ extra: true }), validRequest());
  assert.throws(() => normalizeModelRequest(prototypeInput), /plain object/);
  const roleInput = validRequest();
  roleInput.messages[0].role = 'tool';
  assert.throws(() => normalizeModelRequest(roleInput), error =>
    error && error.code === 'MODEL_MESSAGE_ROLE_INVALID');
});

test('rejects oversized context, malformed IDs and unsupported generation limits', () => {
  assert.throws(() => normalizeModelRequest({ ...validRequest(), requestId: 'bad id' }), /Request ID/);
  assert.throws(() => normalizeModelRequest({ ...validRequest(), messages: [] }), /Messages/);
  assert.throws(() => normalizeModelRequest({
    ...validRequest(), messages: [{ role: 'user', content: 'x'.repeat(32001) }]
  }), error => error && error.code === 'MODEL_MESSAGE_CONTENT_INVALID');
  assert.throws(() => normalizeModelRequest({ ...validRequest(), temperature: 2.1 }), /Temperature/);
  assert.throws(() => normalizeModelRequest({ ...validRequest(), maxOutputTokens: 9000 }), /maxOutputTokens/);
});

test('normalizes response and binds it to the request, provider and model IDs', () => {
  const response = normalizeModelResponse({
    requestId: 'request-001',
    providerId: 'ollama-local',
    modelId: 'qwen3.5:4b',
    content: 'Reviewed.',
    finishReason: 'stop',
    latencyMs: 1250,
    usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 }
  }, { requestId: 'request-001', providerId: 'ollama-local', modelId: 'qwen3.5:4b' });
  assert.equal(response.content, 'Reviewed.');
  assert.equal(response.usage.totalTokens, 20);
  assert.equal(Object.isFrozen(response.usage), true);
});

test('rejects response identity mismatch, malformed usage and unsafe extra data', () => {
  const response = {
    requestId: 'request-001',
    providerId: 'ollama-local',
    modelId: 'qwen3.5:4b',
    content: 'ok',
    finishReason: 'stop',
    latencyMs: 1,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }
  };
  assert.throws(() => normalizeModelResponse(response, { requestId: 'request-002' }), /request ID/);
  assert.throws(() => normalizeModelResponse({ ...response, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 9 } }), /Usage total/);
  const unsafe = { ...response, raw: { apiKey: 'secret' } };
  // Unknown provider-owned fields are deliberately not copied into normalized output.
  assert.equal(Object.hasOwn(normalizeModelResponse(unsafe), 'raw'), false);
});

test('registry supports adding, disabling, enabling and removing providers without code changes', async () => {
  const registry = createModelAdapterRegistry();
  const adapter = createSimulationModelAdapter();
  assert.equal(registry.register(adapter).enabled, true);
  assert.equal(registry.get('simulation-model'), adapter);
  assert.equal(registry.setEnabled('simulation-model', false).enabled, false);
  assert.equal(registry.get('simulation-model'), null);
  assert.equal(registry.get('simulation-model', { includeDisabled: true }), adapter);
  assert.equal(registry.setEnabled('simulation-model', true).enabled, true);
  assert.equal(registry.unregister('simulation-model'), true);
  assert.equal(registry.get('simulation-model'), null);
  assert.deepEqual(registry.list(), []);
});

test('registry rejects duplicate IDs and invalid method surfaces', () => {
  const registry = createModelAdapterRegistry();
  const adapter = createSimulationModelAdapter();
  registry.register(adapter);
  assert.throws(() => registry.register(adapter), error =>
    error && error.code === 'MODEL_ADAPTER_ALREADY_REGISTERED');
  assert.throws(() => validateModelAdapter({ id: 'bad provider', version: '1.0.0' }), error =>
    error && error.code === 'MODEL_ADAPTER_ID_INVALID');
});

test('simulation model adapter returns synthetic output and does not make an external request', async () => {
  const adapter = createSimulationModelAdapter({ response: 'synthetic' });
  const result = await adapter.generate(validRequest());
  assert.equal(result.content, 'synthetic');
  assert.equal(result.providerId, 'simulation-model');
  assert.equal(result.usage.totalTokens, 0);
});
