'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const schemaPath = path.join(__dirname, '../../../schemas/nexus-message-v1.schema.json');
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  validateFormats: true
});

// This extension is interpreted by the runtime validator below.
ajv.addKeyword({
  keyword: 'x-runtime-constraints',
  schemaType: 'object',
  valid: true
});
addFormats(ajv, { mode: 'full' });

const validateSchema = ajv.compile(schema);

const SECRET_KEY_RE = /(?:api[_-]?key|password|passwd|secret|cookie|authorization|access[_-]?token|refresh[_-]?token|private[_-]?key|ssh[_-]?key|credential)/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/i;

function schemaErrors() {
  return (validateSchema.errors || []).map(error => ({
    path: error.instancePath,
    keyword: error.keyword,
    message: error.message || 'schema validation failed',
    params: error.params
  }));
}

function runtimeErrors(envelope, now) {
  const limits = schema['x-runtime-constraints'];
  const errors = [];

  function add(code, valuePath) {
    errors.push({ code, path: valuePath });
  }

  function inspect(value, depth, valuePath) {
    if (depth > limits.max_payload_depth) {
      add('NEXUS_PAYLOAD_TOO_DEEP', valuePath);
      return;
    }

    if (typeof value === 'string') {
      if (Array.from(value).length > 4000) add('NEXUS_PAYLOAD_STRING_LIMIT', valuePath);
      if (BEARER_RE.test(value) || PRIVATE_KEY_RE.test(value)) {
        add('NEXUS_SECRET_SHAPED_CONTENT_REJECTED', valuePath);
      }
      return;
    }

    if (Array.isArray(value)) {
      if (value.length > 100) add('NEXUS_PAYLOAD_ARRAY_LIMIT', valuePath);
      value.forEach((item, index) => inspect(item, depth + 1, valuePath + '/' + index));
      return;
    }

    if (value && typeof value === 'object') {
      const keys = Object.keys(value);
      if (keys.length > 100) add('NEXUS_PAYLOAD_OBJECT_LIMIT', valuePath);
      for (const key of keys) {
        const keyPath = valuePath + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
        if (Array.from(key).length > 100) add('NEXUS_PAYLOAD_PROPERTY_NAME_LIMIT', keyPath);
        if (SECRET_KEY_RE.test(key)) add('NEXUS_SECRET_FIELD_REJECTED', keyPath);
        inspect(value[key], depth + 1, keyPath);
      }
    }
  }

  inspect(envelope.payload, 0, '/payload');

  const payloadBytes = Buffer.byteLength(JSON.stringify(envelope.payload), 'utf8');
  if (payloadBytes > limits.max_payload_bytes) {
    add('NEXUS_PAYLOAD_TOO_LARGE', '/payload');
  }

  if (envelope.expires_at !== undefined) {
    const nowMs = typeof now === 'number' ? now : Date.parse(now);
    const expiryMs = Date.parse(envelope.expires_at);
    const minExpiry = nowMs + limits.minimum_future_expiry_seconds * 1000;
    const maxExpiry = nowMs + limits.maximum_ttl_seconds * 1000;
    if (expiryMs < minExpiry || expiryMs > maxExpiry) {
      add('INVALID_NEXUS_EXPIRY', '/expires_at');
    }
  }

  return errors;
}

function validateEnvelope(envelope, options = {}) {
  const now = options.now === undefined ? Date.now() : options.now;

  if (!validateSchema(envelope)) {
    return {
      valid: false,
      stage: 'schema',
      errors: schemaErrors()
    };
  }

  const errors = runtimeErrors(envelope, now);
  if (errors.length > 0) {
    return {
      valid: false,
      stage: 'runtime',
      errors
    };
  }

  return {
    valid: true,
    stage: 'accepted',
    errors: []
  };
}

module.exports = {
  schema,
  validateSchema,
  validateEnvelope
};
