'use strict';

const fs = require('node:fs');
const path = require('node:path');

const vectorsPath = path.join(__dirname, '..', 'nexus-message-v1.vectors.json');
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));

function makePayload(generator) {
  switch (generator.type) {
    case 'string-length':
      return { value: 'x'.repeat(generator.length) };
    case 'unicode-codepoints':
      return { value: '😀'.repeat(generator.count) };
    case 'array-items':
      return { items: Array.from({ length: generator.count }, (_, index) => index) };
    case 'root-array':
      return Array.from({ length: generator.count }, (_, index) => index);
    case 'object-properties':
      return Object.fromEntries(Array.from({ length: generator.count }, (_, index) => [
        'key' + String(index).padStart(3, '0'),
        index
      ]));
    case 'property-name-length':
      return { ['k'.repeat(generator.length)]: 'value' };
    case 'depth': {
      let value = 'leaf';
      for (let index = 0; index < generator.depth; index += 1) {
        value = { ['level' + index]: value };
      }
      return value;
    }
    case 'payload-bytes': {
      const payload = {
        data0: '',
        data1: '',
        data2: '',
        data3: '',
        data4: ''
      };
      let remaining = generator.bytes - Buffer.byteLength(JSON.stringify(payload), 'utf8');
      for (const key of Object.keys(payload)) {
        const length = Math.min(4000, remaining);
        payload[key] = 'x'.repeat(length);
        remaining -= length;
      }
      const actualBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
      if (remaining !== 0 || actualBytes !== generator.bytes) {
        throw new RangeError('Unable to build exact payload byte vector: ' + generator.bytes);
      }
      return payload;
    }
    default:
      throw new TypeError('Unknown conformance vector generator: ' + generator.type);
  }
}

function buildEnvelope(vector) {
  const envelope = structuredClone(vectors.base_envelope);
  for (const [key, value] of Object.entries(vector.overrides || {})) {
    envelope[key] = structuredClone(value);
  }
  for (const [key, length] of Object.entries(vector.field_generators || {})) {
    envelope[key] = 'x'.repeat(length);
  }
  for (const key of vector.delete || []) {
    delete envelope[key];
  }
  if (vector.extra) {
    Object.assign(envelope, structuredClone(vector.extra));
  }
  if (vector.payload_generator) {
    envelope.payload = makePayload(vector.payload_generator);
  }
  return envelope;
}

module.exports = {
  vectors,
  buildEnvelope,
  makePayload
};
