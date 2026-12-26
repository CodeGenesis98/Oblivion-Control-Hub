# Meridian Model Adapter Kit

A dependency-free, provider-neutral contract for model adapters. This package is deliberately separate from the Worker Adapter Kit: a model provider generates reasoning output; it does not receive authority to execute filesystem, process, browser or workspace operations.

## Contract

Every provider adapter implements:

- `health()`
- `listModels()`
- `capabilities({ modelId })`
- `generate(request, { signal })`
- `cancel(requestId)`

The stable adapter identity is `id + version`. Meridian can register, disable, enable or remove adapters without changing the message bus or conversation store.

## Request boundary

The normalizer accepts only a small, task-scoped packet: request/conversation/model IDs, an optional task ID and purpose, a bounded message list, temperature and output-token limit. It rejects getters, symbols, non-enumerable keys, custom prototypes, unsupported roles, oversized context and unknown input fields by omission from the normalized result. It never accepts API keys, raw browser sessions, arbitrary tool definitions or a complete project directory.

The response normalizer accepts only the visible text result, stable provider/model IDs, finish reason, latency and bounded token usage. Provider SDK raw responses and HTTP headers must remain inside the adapter.

## Secret handling

Provider credentials are not part of this package's contract. A provider adapter may close over a host-injected secret resolver, but secrets must never enter a ModelRequest, Nexus envelope, conversation transcript, route decision or ordinary log. The host owns credential retrieval and policy.

## Routing boundary

This package validates and registers adapters only. Meridian owns model selection, local-only defaults, allowed-provider policy, budgets, timeouts, fallback and auditable route decisions. Nexus owns durable delivery and acknowledgements. Conduit owns participant transports. These are separate responsibilities.

## Reference adapter

`createSimulationModelAdapter()` is deterministic and performs no network request or real model inference. It is suitable for tests only.

## Verification

Run `npm test` from this package directory. The contract uses only Node.js built-ins and requires Node.js 22 or later.

## Licence

Apache-2.0.
