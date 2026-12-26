'use strict';

const crypto = require('node:crypto');

const REQUIRED_METHODS = Object.freeze([
  'health',
  'listModels',
  'capabilities',
  'generate',
  'cancel'
]);

const ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,159}$/;
const ROLES = new Set(['system', 'user', 'assistant']);

function fail(code, message) {
  const error = new TypeError(message);
  error.code = code;
  throw error;
}

function ownDataValue(target, key, code = 'MODEL_ADAPTER_ACCESSOR_REJECTED') {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) fail(code, 'Accessor properties are not accepted: ' + key);
  return descriptor.value;
}

function assertPlainRecord(value, label, prefix = 'MODEL_ADAPTER') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(prefix + '_OBJECT_REQUIRED', label + ' must be a plain object');
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail(prefix + '_PROTOTYPE_REJECTED', label + ' must be a plain object');
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') fail(prefix + '_SYMBOL_REJECTED', label + ' cannot contain symbol keys');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      fail(prefix + '_ACCESSOR_REJECTED', label + ' cannot contain getters or setters');
    }
    if (!descriptor.enumerable) fail(prefix + '_NON_ENUMERABLE_REJECTED', label + ' cannot contain non-enumerable keys');
  }
}

function boundedText(value, field, maximum, optional = false) {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value !== 'string' || value.length > maximum || (!optional && value.length === 0)) {
    fail('MODEL_REQUEST_FIELD_INVALID', field + ' is invalid');
  }
  return value;
}

function safeInteger(value, field, minimum, maximum, optional = false) {
  if (optional && value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail('MODEL_REQUEST_FIELD_INVALID', field + ' is invalid');
  }
  return value;
}

function normalizeModelRequest(input) {
  assertPlainRecord(input, 'Model request', 'MODEL_REQUEST');

  const requestId = ownDataValue(input, 'requestId', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  const conversationId = ownDataValue(input, 'conversationId', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  const modelId = ownDataValue(input, 'modelId', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  const messages = ownDataValue(input, 'messages', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
    fail('MODEL_REQUEST_ID_INVALID', 'Request ID is invalid');
  }
  if (typeof conversationId !== 'string' || !REQUEST_ID_RE.test(conversationId)) {
    fail('MODEL_CONVERSATION_ID_INVALID', 'Conversation ID is invalid');
  }
  if (typeof modelId !== 'string' || !MODEL_ID_RE.test(modelId)) {
    fail('MODEL_ID_INVALID', 'Model ID is invalid');
  }
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 32) {
    fail('MODEL_MESSAGES_INVALID', 'Messages must contain 1 to 32 entries');
  }

  let totalCharacters = 0;
  const normalizedMessages = messages.map((message, index) => {
    assertPlainRecord(message, 'Message ' + index, 'MODEL_MESSAGE');
    const role = ownDataValue(message, 'role', 'MODEL_MESSAGE_ACCESSOR_REJECTED');
    const content = ownDataValue(message, 'content', 'MODEL_MESSAGE_ACCESSOR_REJECTED');
    if (!ROLES.has(role)) fail('MODEL_MESSAGE_ROLE_INVALID', 'Unsupported message role');
    if (typeof content !== 'string' || content.length > 12000) {
      fail('MODEL_MESSAGE_CONTENT_INVALID', 'Message content exceeds its bound');
    }
    totalCharacters += content.length;
    return Object.freeze({ role, content });
  });
  if (totalCharacters > 32000) fail('MODEL_CONTEXT_TOO_LARGE', 'Combined message context exceeds 32,000 characters');

  const temperature = ownDataValue(input, 'temperature', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  if (temperature !== undefined && (typeof temperature !== 'number' ||
      !Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    fail('MODEL_TEMPERATURE_INVALID', 'Temperature must be between 0 and 2');
  }

  const maxOutputTokens = ownDataValue(input, 'maxOutputTokens', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  const taskId = ownDataValue(input, 'taskId', 'MODEL_REQUEST_ACCESSOR_REJECTED');
  const purpose = ownDataValue(input, 'purpose', 'MODEL_REQUEST_ACCESSOR_REJECTED');

  return Object.freeze({
    requestId,
    conversationId,
    modelId,
    taskId: taskId === undefined || taskId === null ? null : boundedText(taskId, 'taskId', 128),
    purpose: purpose === undefined ? 'conversation' : boundedText(purpose, 'purpose', 64),
    messages: Object.freeze(normalizedMessages),
    temperature: temperature === undefined ? 0.2 : temperature,
    maxOutputTokens: maxOutputTokens === undefined ? 1024 : safeInteger(maxOutputTokens, 'maxOutputTokens', 1, 8192)
  });
}

function normalizeModelResponse(input, expected = {}) {
  assertPlainRecord(input, 'Model response', 'MODEL_RESPONSE');

  const requestId = ownDataValue(input, 'requestId', 'MODEL_RESPONSE_ACCESSOR_REJECTED');
  const providerId = ownDataValue(input, 'providerId', 'MODEL_RESPONSE_ACCESSOR_REJECTED');
  const modelId = ownDataValue(input, 'modelId', 'MODEL_RESPONSE_ACCESSOR_REJECTED');
  const content = ownDataValue(input, 'content', 'MODEL_RESPONSE_ACCESSOR_REJECTED');
  const finishReason = ownDataValue(input, 'finishReason', 'MODEL_RESPONSE_ACCESSOR_REJECTED');
  const latencyMs = ownDataValue(input, 'latencyMs', 'MODEL_RESPONSE_ACCESSOR_REJECTED');
  const usageInput = ownDataValue(input, 'usage', 'MODEL_RESPONSE_ACCESSOR_REJECTED');

  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId) ||
      (expected.requestId && requestId !== expected.requestId)) {
    fail('MODEL_RESPONSE_REQUEST_ID_MISMATCH', 'Response request ID does not match');
  }
  if (typeof providerId !== 'string' || !ID_RE.test(providerId) ||
      (expected.providerId && providerId !== expected.providerId)) {
    fail('MODEL_RESPONSE_PROVIDER_ID_INVALID', 'Response provider ID is invalid');
  }
  if (typeof modelId !== 'string' || !MODEL_ID_RE.test(modelId) ||
      (expected.modelId && modelId !== expected.modelId)) {
    fail('MODEL_RESPONSE_MODEL_ID_INVALID', 'Response model ID is invalid');
  }
  if (typeof content !== 'string' || content.length > 16000) {
    fail('MODEL_RESPONSE_CONTENT_INVALID', 'Response content is invalid or too large');
  }
  if (!['stop', 'length', 'tool_calls', 'content_filter', 'cancelled', 'error'].includes(finishReason)) {
    fail('MODEL_RESPONSE_FINISH_REASON_INVALID', 'Finish reason is unsupported');
  }
  if (!Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > 30 * 60 * 1000) {
    fail('MODEL_RESPONSE_LATENCY_INVALID', 'Latency is invalid');
  }
  assertPlainRecord(usageInput, 'Usage', 'MODEL_USAGE');
  const inputTokens = safeInteger(ownDataValue(usageInput, 'inputTokens', 'MODEL_USAGE_ACCESSOR_REJECTED'), 'inputTokens', 0, 10_000_000);
  const outputTokens = safeInteger(ownDataValue(usageInput, 'outputTokens', 'MODEL_USAGE_ACCESSOR_REJECTED'), 'outputTokens', 0, 10_000_000);
  const totalTokens = safeInteger(ownDataValue(usageInput, 'totalTokens', 'MODEL_USAGE_ACCESSOR_REJECTED'), 'totalTokens', 0, 20_000_000);
  if (totalTokens !== inputTokens + outputTokens) {
    fail('MODEL_USAGE_TOTAL_MISMATCH', 'Usage total must equal input plus output tokens');
  }

  return Object.freeze({
    requestId,
    providerId,
    modelId,
    content,
    finishReason,
    latencyMs,
    usage: Object.freeze({ inputTokens, outputTokens, totalTokens })
  });
}

function validateModelAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)) {
    fail('MODEL_ADAPTER_INVALID', 'Model adapter must be an object');
  }
  const id = ownDataValue(adapter, 'id');
  const version = ownDataValue(adapter, 'version');
  if (typeof id !== 'string' || !ID_RE.test(id)) fail('MODEL_ADAPTER_ID_INVALID', 'Invalid provider ID');
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    fail('MODEL_ADAPTER_VERSION_INVALID', 'Provider adapter version is required');
  }
  for (const method of REQUIRED_METHODS) {
    const descriptor = Object.getOwnPropertyDescriptor(adapter, method);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') {
      fail('MODEL_ADAPTER_METHOD_INVALID', 'Provider adapter method is missing or unsafe: ' + method);
    }
  }
  return Object.freeze({ id, version, methods: REQUIRED_METHODS });
}

function createModelAdapterRegistry() {
  const adapters = new Map();

  function register(adapter, options = {}) {
    const descriptor = validateModelAdapter(adapter);
    if (adapters.has(descriptor.id)) fail('MODEL_ADAPTER_ALREADY_REGISTERED', 'Provider is already registered');
    adapters.set(descriptor.id, { adapter, enabled: options.enabled !== false });
    return Object.freeze({ ...descriptor, enabled: options.enabled !== false });
  }

  function unregister(id) {
    if (typeof id !== 'string' || !adapters.has(id)) return false;
    adapters.delete(id);
    return true;
  }

  function setEnabled(id, enabled) {
    const record = adapters.get(id);
    if (!record) fail('MODEL_ADAPTER_NOT_FOUND', 'Provider is not registered');
    if (typeof enabled !== 'boolean') fail('MODEL_ADAPTER_ENABLED_INVALID', 'Enabled must be boolean');
    record.enabled = enabled;
    return Object.freeze({ id, enabled });
  }

  function get(id, options = {}) {
    const record = adapters.get(id);
    if (!record || (!record.enabled && options.includeDisabled !== true)) return null;
    return record.adapter;
  }

  function list() {
    return Object.freeze([...adapters.entries()]
      .map(([id, record]) => Object.freeze({
        id,
        version: record.adapter.version,
        enabled: record.enabled
      }))
      .sort((a, b) => a.id.localeCompare(b.id)));
  }

  return Object.freeze({ register, unregister, setEnabled, get, list });
}

function createSimulationModelAdapter(options = {}) {
  const id = options.id || 'simulation-model';
  const version = options.version || '0.1.0';
  const modelId = options.modelId || 'simulation/noop';
  let cancelled = new Set();

  return Object.freeze({
    id,
    version,
    async health() {
      return Object.freeze({ ok: true, checkedAt: new Date().toISOString(), latencyMs: 0 });
    },
    async listModels() {
      return Object.freeze([{ id: modelId, displayName: 'Simulation No-op', local: true }]);
    },
    async capabilities() {
      return Object.freeze({
        chat: true,
        streaming: false,
        tools: false,
        vision: false,
        local: true,
        contextWindow: 4096
      });
    },
    async generate(request) {
      const normalized = normalizeModelRequest(request);
      if (cancelled.has(normalized.requestId)) {
        cancelled.delete(normalized.requestId);
        return normalizeModelResponse({
          requestId: normalized.requestId,
          providerId: id,
          modelId,
          content: '',
          finishReason: 'cancelled',
          latencyMs: 0,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
        });
      }
      const text = options.response || '[simulation only] No model inference was performed.';
      return normalizeModelResponse({
        requestId: normalized.requestId,
        providerId: id,
        modelId,
        content: text,
        finishReason: 'stop',
        latencyMs: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
      }, { requestId: normalized.requestId, providerId: id, modelId });
    },
    async cancel(requestId) {
      if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
        fail('MODEL_CANCEL_REQUEST_ID_INVALID', 'Request ID is invalid');
      }
      cancelled.add(requestId);
      return true;
    }
  });
}

module.exports = {
  REQUIRED_METHODS,
  normalizeModelRequest,
  normalizeModelResponse,
  validateModelAdapter,
  createModelAdapterRegistry,
  createSimulationModelAdapter
};
