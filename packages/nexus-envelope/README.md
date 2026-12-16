# Nexus Message Envelope v1

A small, dependency-free CommonJS package for validating and normalizing producer-supplied Nexus Message Envelope v1 values.

## Requirements

- Node.js 22 or later.
- No runtime npm dependencies. Uses only Node.js built-ins.

## Installation

The package is part of the Oblivion Control Hub public repository. Once a reviewed package release is published, install the released package version from the configured npm registry.

For local development in this repository, require the package directory directly:

```js
const {
  normalizeEnvelope,
  validateEnvelope
} = require('./packages/nexus-envelope');

const result = validateEnvelope(message, Date.now());

if (!result.valid) {
  throw new Error(result.error.code);
}

const normalized = result.value;
```

## API

### normalizeEnvelope(input, now)

Validates and normalizes a producer envelope. It returns a normalized object containing the envelope identifiers, sender/recipient, message type, priority, expiry, attempt limit, normalized payload, serialized payload and canonical SHA-256 fingerprint.

The optional reference time accepts a Unix-millisecond number, a Date, or a date-time string. Supplying a fixed reference time makes expiry checks deterministic in tests.

Invalid input throws NexusEnvelopeError with a stable code and HTTP-oriented statusCode. Inputs must be plain JSON-compatible data: accessors, symbol/non-enumerable properties, sparse or augmented arrays, custom object prototypes, and explicit `undefined` values are rejected. Accessor getters are never invoked during validation.

### validateEnvelope(input, now)

A non-throwing wrapper that returns:

- valid: true with value set when accepted.
- valid: false with error details when rejected.

### Constants

- MESSAGE_TYPES and PRIORITIES are immutable lists taken from the packaged v1 schema.
- DEFAULTS and LIMITS expose the schema/runtime defaults and limits.
- schema exposes the packaged JSON Schema as a deeply frozen object.
- parseRfc3339DateTime provides strict date-time parsing with an explicit timezone.

## Contract boundary

This module validates the producer envelope. It does not implement a queue, database, transport, acknowledgement, authorization, worker dispatch or persistence. It is not a DLP system or security audit. Implementations must still classify payload data and authorize actions independently.

The package ships a schema copy so it is independently installable. The repository conformance suite asserts that this copy is semantically identical to the canonical schema at schemas/nexus-message-v1.schema.json.

## License

Apache-2.0.