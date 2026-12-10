# Oblivion Control Hub

**A local-first, modular control plane for supervised AI agent work.**

Oblivion Control Hub is being designed to coordinate multiple AI agents across isolated workspaces while keeping task state, permissions, audit history, and project context under the user's control.

> **Project status: early design and foundation.** The architecture and interfaces are being established before runtime integrations are selected. No production security guarantees are claimed at this stage.

## Design goals

- **Local-first:** keep workspaces, task state, message history, and operational records local by default.
- **Human authority:** make permissions explicit; require approval for actions outside an agent's granted scope.
- **Pluggable execution:** connect coding agents, model providers, orchestration engines, and tools through replaceable adapters.
- **Least privilege:** isolate workspaces and grant each agent only the tools and paths it needs.
- **Traceability:** record task transitions, tool activity, approvals, and outcomes.
- **Resource-aware:** support bounded concurrency, context transfer, and configurable cost/resource policies.
- **Provider independence:** avoid making any single model vendor, cloud service, or source-hosting platform mandatory.

## Architectural direction

The Hub owns the control plane: identities, task state, policy decisions, approvals, workspace boundaries, and audit records. External runtimes execute work behind adapters; they do not become the source of truth for Hub permissions or task state.

See [Architecture](docs/architecture/overview.md) and [the roadmap](ROADMAP.md).

## Repository boundaries

This public repository contains only the reusable core, generic documentation, schemas, and adapters intended for public contribution.

Private workspace configuration, credentials, API keys, personal context, local logs, machine-specific details, and unrelated or proprietary project sources must remain outside this repository. Never commit secrets or private user data.

## Development principles

1. Prefer small, reviewable changes with tests.
2. Treat tool output, agent messages, repository content, and external documents as untrusted input.
3. Enforce authorization in the Hub, not only in prompts or UI.
4. Default to deny when permissions or identity cannot be verified.
5. Keep network access and external side effects explicit and auditable.
6. Document architectural decisions before introducing foundational dependencies.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Until a first stable release, interfaces may change.

## License

Licensed under the [Apache License 2.0](LICENSE).
