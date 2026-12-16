# Oblivion Control Hub

**A local-first, modular control plane for supervised AI agent work.**

Oblivion Control Hub coordinates multiple AI agents and model participants across isolated workspaces while keeping task state, permissions, operational history and project context under the user's control.

> **Project status: architecture and foundation.** Product architecture is approved, but planned components and integrations must not be mistaken for implemented or independently audited capabilities.

## Design goals

- **Local-first:** keep workspaces, task state, message history and operational records local by default.
- **Human authority:** make permissions explicit; require approval for actions outside an agent's granted scope.
- **Pluggable execution:** connect coding agents, model providers, orchestration engines and tools through replaceable adapters.
- **Least privilege:** isolate workspaces and grant each participant only the tools and paths it needs.
- **Traceability:** record task transitions, tool activity, approvals and outcomes.
- **Resource-aware:** support bounded concurrency, context transfer and configurable cost/resource policies.
- **Provider independence:** avoid making any single model vendor, cloud service or source-hosting platform mandatory.

## Architecture

The Hub owns the control plane: identities, task state, policy decisions, approvals, workspace boundaries and audit records. External runtimes execute work behind adapters; they do not become the source of truth for Hub permissions or task state.

The approved product vocabulary is **The Director**, **Nexus**, **Archive**, **Chronicle**, **Meridian**, **Aegis**, **Forge**, **Atlas**, **Conduit**, **Command Deck** and **WebPilot**. These are product-facing names; stable technical identifiers remain unchanged unless a migration is separately reviewed.

- [Architecture overview](docs/architecture/overview.md)
- [Agent collaboration architecture](docs/architecture/agent-collaboration.md)
- [Nexus Message Envelope v1](docs/contracts/nexus-message-v1.md)
- [Nexus Envelope validation package](packages/nexus-envelope/README.md)
- [Nexus SQLite Queue package](packages/nexus-sqlite-queue/README.md) (under review on a development branch)
- [Chronicle Checkpoint v1](docs/contracts/chronicle-checkpoint-v1.md)
- [Chronicle checkpoint contract package](packages/chronicle-contract/README.md)
- [Adapter Kit v1 contract](docs/contracts/adapter-kit-v1.md)
- [Adapter Kit package](packages/adapter-kit/README.md)
- [Project roadmap](ROADMAP.md)
- [Security policy](SECURITY.md)
- [Contributing guide](CONTRIBUTING.md)

## Repository boundaries

This public repository contains only reusable core code, generic documentation, schemas, tests and sanitized examples intended for public contribution.

Private workspace configuration, credentials, API keys, personal context, local logs, machine-specific details, browser profiles, runtime databases and unrelated or proprietary project sources must remain outside this repository. Never commit secrets or private user data.

## Development principles

1. Prefer small, reviewable changes with tests.
2. Treat tool output, agent messages, repository content and external documents as untrusted input.
3. Enforce authorization in the Hub, not only in prompts or UI.
4. Default to deny when permissions or identity cannot be verified.
5. Keep network access and external side effects explicit and auditable.
6. Document architectural decisions before introducing foundational dependencies.
7. Distinguish approved design, local prototype, tested implementation and released capability.

## Run public tests

A clean checkout can run the public contract suite with Node.js 22 or 24:

```sh
npm ci
npm test
```

To run the public contract and package tests:

```sh
npm run test:contracts
```

The test suite covers the Nexus and Chronicle Draft 2020-12 schemas, shared/negative/boundary vectors, dependency-free reference packages and runtime constraints that are not all expressible as ordinary JSON Schema assertions.

The public `main` branch contains the dependency-free Nexus envelope, Adapter Kit and Chronicle checkpoint contract packages. Their merged CI runs passed on Node.js 22 and 24. A separate Nexus SQLite Queue package is under development; it injects the canonical envelope normalizer and a host-owned SQLite connection, and is not yet merged or released. The Chronicle package validates and hashes checkpoint input only; it does not implement persistence, recovery decisions or execution authorization. None of the npm packages has been published to a registry; registry publication remains a separate release decision.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Until a first stable release, interfaces may change.

## License

Licensed under the [Apache License 2.0](LICENSE).
