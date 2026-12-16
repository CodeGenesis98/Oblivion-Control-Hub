'use strict';

const crypto = require('node:crypto');
const schema = require('./nexus-message-v1.schema.json');

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

deepFreeze(schema);

const MESSAGE_TYPES = Object.freeze([...schema.properties.type.enum]);
const PRIORITIES = Object.freeze([...schema.properties.priority.enum]);
const MESSAGE_TYPE_SET = new Set(MESSAGE_TYPES);
const PRIORITY_SET = new Set(PRIORITIES);

const DEFAULTS = Object.freeze({
  schema_version: schema.properties.schema_version.default ?? schema.properties.schema_version.const,
  priority: schema.properties.priority.default ?? 'NORMAL',
  max_attempts: schema.properties.max_attempts.default ?? 5,
  ttl_seconds: schema['x-runtime-constraints'].default_ttl_seconds
});

const stringSchema = schema.$defs.jsonValue.oneOf.find(item => item.type === 'string');
const arraySchema = schema.$defs.jsonValue.oneOf.find(item => item.type === 'array');
const LIMITS = Object.freeze({
  max_payload_bytes: schema['x-runtime-constraints'].max_payload_bytes,
  max_payload_depth: schema['x-runtime-constraints'].max_payload_depth,
  max_ttl_seconds: schema['x-runtime-constraints'].maximum_ttl_seconds,
  min_future_expiry_seconds: schema['x-runtime-constraints'].minimum_future_expiry_seconds,
  max_string_codepoints: stringSchema.maxLength,
  max_array_items: arraySchema.maxItems,
  max_object_properties: schema.$defs.payloadObject.maxProperties,
  max_property_name_codepoints: schema.$defs.payloadObject.propertyNames.maxLength,
  min_attempts: schema.properties.max_attempts.minimum,
  max_attempts: schema.properties.max_attempts.maximum,
  max_conversation_id_length: schema.properties.conversation_id.maxLength,
  max_task_id_length: schema.properties.task_id.maxLength
});

const ID_RE = new RegExp(schema.properties.idempotency_key.pattern);
const NAME_RE = new RegExp(schema.properties.from.pattern);
const IDENTIFIER_RE = new RegExp(schema.properties.conversation_id.pattern);
const SECRET_KEY_RE = /(?:api[_-]?key|password|passwd|secret|cookie|authorization|access[_-]?token|refresh[_-]?token|private[_-]?key|ssh[_-]?key|credential)/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const RFC3339_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const ALLOWED_FIELDS = new Set(Object.keys(schema.properties));

class NexusEnvelopeError extends Error {
  constructor(code, statusCode = 400) {
    super(code);
    this.name = 'NexusEnvelopeError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fail(code, statusCode = 400) {
  throw new NexusEnvelopeError(code, statusCode);
}

function safeName(value, label) {
  const maxLength = schema.properties[label === 'CORRELATION_ID' ? 'correlation_id' : label === 'SENDER' ? 'from' : 'to'].maxLength;
  if (typeof value !== 'string' || value.length > maxLength || !NAME_RE.test(value)) {
    fail('INVALID_' + label);
  }
  return value;
}

function parseRfc3339DateTime(value) {
  if (typeof value !== 'string') return NaN;
  const match = RFC3339_DATE_TIME_RE.exec(value);
  if (!match) return NaN;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDate = new Date(0);
  calendarDate.setUTCHours(0, 0, 0, 0);
  calendarDate.setUTCFullYear(year, month - 1, day);

  if (calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 ||
      calendarDate.getUTCDate() !== day) {
    return NaN;
  }

  return Date.parse(value);
}

function readOwnDataProperties(value, errorCode, symbolErrorCode = errorCode) {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(errorCode);

  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')) fail(symbolErrorCode);

  const entries = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      fail(errorCode);
    }
    entries.push([key, descriptor.value]);
  }
  return entries;
}

function inspectPayload(value, depth = 0, ancestors = new Set()) {
  if (depth > LIMITS.max_payload_depth) fail('NEXUS_PAYLOAD_TOO_DEEP');
  if (value === null || typeof value === 'boolean') return value;

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('NEXUS_PAYLOAD_INVALID_NUMBER');
    return value;
  }

  if (typeof value === 'string') {
    if (Array.from(value).length > LIMITS.max_string_codepoints ||
        BEARER_RE.test(value) ||
        PRIVATE_KEY_RE.test(value)) {
      fail('NEXUS_SECRET_SHAPED_CONTENT_REJECTED');
    }
    return value;
  }

  if (Array.isArray(value)) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
    const length = lengthDescriptor?.value;
    if (!Number.isSafeInteger(length) || length < 0) fail('NEXUS_PAYLOAD_INVALID_ARRAY');
    if (length > LIMITS.max_array_items) fail('NEXUS_PAYLOAD_ARRAY_LIMIT');
    if (Object.getPrototypeOf(value) !== Array.prototype) fail('NEXUS_PAYLOAD_INVALID_ARRAY');
    if (ancestors.has(value)) fail('NEXUS_PAYLOAD_CIRCULAR_REFERENCE');

    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some(key => typeof key !== 'string')) fail('NEXUS_PAYLOAD_SYMBOL_KEY_REJECTED');
    const propertyKeys = ownKeys.filter(key => key !== 'length');
    if (propertyKeys.length !== length) fail('NEXUS_PAYLOAD_SPARSE_ARRAY_OR_EXTRA_PROPERTY');

    ancestors.add(value);
    const clean = new Array(length);
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable ||
          !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
        fail('NEXUS_PAYLOAD_SPARSE_ARRAY_OR_ACCESSOR');
      }
      clean[index] = inspectPayload(descriptor.value, depth + 1, ancestors);
    }
    ancestors.delete(value);
    return clean;
  }

  if (!value || typeof value !== 'object') fail('NEXUS_PAYLOAD_INVALID');
  if (ancestors.has(value)) fail('NEXUS_PAYLOAD_CIRCULAR_REFERENCE');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail('NEXUS_PAYLOAD_INVALID_OBJECT_PROTOTYPE');
  }

  const entries = readOwnDataProperties(
    value,
    'NEXUS_PAYLOAD_NON_JSON_PROPERTY',
    'NEXUS_PAYLOAD_SYMBOL_KEY_REJECTED'
  );
  if (entries.length > LIMITS.max_object_properties) fail('NEXUS_PAYLOAD_OBJECT_LIMIT');

  ancestors.add(value);
  const clean = {};
  for (const [key, propertyValue] of entries) {
    if (Array.from(key).length > LIMITS.max_property_name_codepoints ||
        SECRET_KEY_RE.test(key)) {
      fail('NEXUS_SECRET_FIELD_REJECTED');
    }
    Object.defineProperty(clean, key, {
      value: inspectPayload(propertyValue, depth + 1, ancestors),
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  ancestors.delete(value);
  return clean;
}

function normalizeEnvelope(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_NEXUS_ENVELOPE');
  }

  const entries = readOwnDataProperties(input, 'INVALID_NEXUS_ENVELOPE');
  if (entries.some(([key]) => !ALLOWED_FIELDS.has(key))) {
    fail('UNSUPPORTED_NEXUS_ENVELOPE_FIELD');
  }
  const fields = new Map(entries);
  const get = key => fields.get(key);
  const has = key => fields.has(key);

  const referenceTime = typeof now === 'number'
    ? now
    : now instanceof Date
      ? Date.prototype.getTime.call(now)
      : typeof now === 'string'
        ? Date.parse(now)
        : NaN;
  if (!Number.isFinite(referenceTime)) fail('INVALID_NEXUS_REFERENCE_TIME');

  const schemaVersion = !has('schema_version')
    ? DEFAULTS.schema_version
    : get('schema_version');
  if (schemaVersion !== DEFAULTS.schema_version) {
    fail('UNSUPPORTED_NEXUS_SCHEMA_VERSION');
  }

  const idempotencyKey = get('idempotency_key');
  if (typeof idempotencyKey !== 'string' || !ID_RE.test(idempotencyKey)) {
    fail('INVALID_NEXUS_IDEMPOTENCY_KEY');
  }

  const conversationId = typeof get('conversation_id') === 'string'
    ? get('conversation_id')
    : '';
  if (!conversationId ||
      conversationId.length > LIMITS.max_conversation_id_length ||
      !IDENTIFIER_RE.test(conversationId)) {
    fail('INVALID_NEXUS_CONVERSATION_ID');
  }

  const taskIdValue = get('task_id');
  const taskId = !has('task_id') || taskIdValue === null ? null : taskIdValue;
  if (taskId !== null &&
      (typeof taskId !== 'string' || taskId.length > LIMITS.max_task_id_length || !IDENTIFIER_RE.test(taskId))) {
    fail('INVALID_NEXUS_TASK_ID');
  }

  const correlationIdValue = get('correlation_id');
  const correlationId = !has('correlation_id') || correlationIdValue === null
    ? null
    : safeName(correlationIdValue, 'CORRELATION_ID');
  const sender = safeName(get('from'), 'SENDER');
  const recipient = safeName(get('to'), 'RECIPIENT');

  const type = get('type');
  if (typeof type !== 'string' || !MESSAGE_TYPE_SET.has(type)) {
    fail('INVALID_NEXUS_MESSAGE_TYPE');
  }

  const priority = !has('priority') ? DEFAULTS.priority : get('priority');
  if (typeof priority !== 'string' || !PRIORITY_SET.has(priority)) {
    fail('INVALID_NEXUS_PRIORITY');
  }

  const maxAttempts = !has('max_attempts')
    ? DEFAULTS.max_attempts
    : get('max_attempts');
  if (typeof maxAttempts !== 'number' ||
      !Number.isInteger(maxAttempts) ||
      maxAttempts < LIMITS.min_attempts ||
      maxAttempts > LIMITS.max_attempts) {
    fail('INVALID_NEXUS_MAX_ATTEMPTS');
  }

  const expiresAt = !has('expires_at')
    ? new Date(referenceTime + DEFAULTS.ttl_seconds * 1000).toISOString()
    : get('expires_at');
  const expiry = parseRfc3339DateTime(expiresAt);
  const minimumExpiry = referenceTime + LIMITS.min_future_expiry_seconds * 1000;
  const maximumExpiry = referenceTime + LIMITS.max_ttl_seconds * 1000;

  if (!Number.isFinite(expiry) ||
      expiry < minimumExpiry ||
      expiry > maximumExpiry) {
    fail('INVALID_NEXUS_EXPIRY');
  }

  const payloadInput = get('payload');
  if (!payloadInput || typeof payloadInput !== 'object' || Array.isArray(payloadInput)) {
    fail('INVALID_NEXUS_PAYLOAD');
  }

  const payload = inspectPayload(payloadInput);
  const payloadJson = JSON.stringify(payload);
  if (Buffer.byteLength(payloadJson, 'utf8') > LIMITS.max_payload_bytes) {
    fail('NEXUS_PAYLOAD_TOO_LARGE');
  }

  const canonical = JSON.stringify({
    schema_version: schemaVersion,
    idempotency_key: idempotencyKey,
    conversation_id: conversationId,
    task_id: taskId,
    correlation_id: correlationId,
    from: sender,
    to: recipient,
    type,
    priority,
    expires_at: expiresAt,
    max_attempts: maxAttempts,
    payload
  });
  const canonicalHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');

  return {
    schemaVersion,
    idempotencyKey,
    conversationId,
    taskId,
    correlationId,
    sender,
    recipient,
    type,
    priority,
    expiresAt,
    maxAttempts,
    payload,
    payloadJson,
    canonicalHash
  };
}

function validateEnvelope(input, now = Date.now()) {
  try {
    return {
      valid: true,
      value: normalizeEnvelope(input, now),
      error: null
    };
  } catch (error) {
    if (!(error instanceof NexusEnvelopeError)) throw error;
    return {
      valid: false,
      value: null,
      error: {
        name: error.name,
        code: error.code,
        statusCode: error.statusCode,
        message: error.message
      }
    };
  }
}

module.exports = {
  schema,
  MESSAGE_TYPES,
  PRIORITIES,
  DEFAULTS,
  LIMITS,
  NexusEnvelopeError,
  parseRfc3339DateTime,
  normalizeEnvelope,
  validateEnvelope
};
