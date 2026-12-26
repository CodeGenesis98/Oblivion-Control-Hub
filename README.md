# Oblivion Control Hub

**A local-first, modular control plane for supervised AI-agent work.**

Oblivion coordinates agents, model providers and tools while keeping identity, permissions, task state, operational history and personal project data under the installation owner's control.

> **Project status:** experimental Public Core. This repository contains reusable contracts, portable packages, schemas, tests, sanitized examples and a Command Deck UI prototype. It is not yet a complete end-user installer or production-ready Hub runtime. Architecture proposals and local proofs must not be presented as shipped capabilities.

## One product, two coordinated layers

Oblivion is one product with two parts:

1. **Public Core** — the generic, redistributable application and its reusable runtime, UI, adapters, schemas, installer/update mechanisms and tests.
2. **Personal Local Layer** — the data and configuration root belonging to one installation: projects, preferences, local databases, credentials, vault associations, browser profiles, sessions and private extensions.

The Personal Local Layer is not a second application codebase. A fresh installation must be useful without inheriting the original developer's account, machine, projects, credentials or runtime state. Core features must continue to work locally when cloud providers or GitHub are unavailable.

See [Distribution and Personal Local Layer v1](docs/architecture/distribution-and-personal-local-layer-v1.md) and [Dual-Layer Product Delivery](docs/development/dual-layer-delivery-and-agent-collaboration-v1.md).

## Product principles

- **Local-first and provider-neutral:** no single model, agent, browser, vault, cloud service or source host is mandatory.
- **Owner authority:** permissions are explicit, bounded and enforced at the execution boundary.
- **Replaceable adapters:** agents, model providers, tools and storage implementations connect through versioned contracts.
- **Least privilege:** identities, workspaces, credentials, browser sessions and capabilities are isolated.
- **Durable operations:** tasks, conversations, checkpoints, audit and recovery state have clear ownership and transactional boundaries.
- **Observable execution:** the Owner can inspect current work, permissions, handoffs, failures and recovery state.

## Public repository contents

| Area | Purpose | Current maturity |
|---|---|---|
| Adapter Kit and Nexus Envelope | Versioned participant/tool and message contracts | Contract packages |
| Nexus SQLite Queue | Durable delivery, leases, replay and acknowledgement | Reusable package with tests |
| Chronicle Contract | Portable checkpoint validation | Reusable package with tests |
| Hub Storage Schema | Versioned fresh-install SQLite schema | Reusable package with tests |
| Model Adapter Kit | Provider-neutral model adapter boundary | Reusable package with tests |
| Personal Local Layer | Per-install profile and non-secret local-state primitives | Reusable package with tests |
| Runtime Config | Instance configuration and path-validation primitives | Reusable package with tests |
| Command Deck | Owner-facing interaction model and UI proof | Prototype; not a packaged application |

The public architecture also describes the intended runtime composition, agent collaboration, browser operations and credential-provider boundary. A design document is not evidence that the corresponding runtime integration is implemented.

### Package guides

- [Adapter Kit](packages/adapter-kit/README.md)
- [Nexus Envelope](packages/nexus-envelope/README.md)
- [Nexus SQLite Queue](packages/nexus-sqlite-queue/README.md)
- [Chronicle Contract](packages/chronicle-contract/README.md)
- [Hub Storage Schema](packages/hub-storage-schema/README.md)
- [Model Adapter Kit](packages/model-adapter-kit/README.md)
- [Personal Local Layer](packages/personal-local-layer/README.md)
- [Runtime Config](packages/runtime-config/README.md)
- [Command Deck UI prototype](apps/command-deck-prototype/README.md)

## Architecture documents

- [Architecture overview](docs/architecture/overview.md)
- [Agent collaboration architecture](docs/architecture/agent-collaboration.md)
- [Production runtime composition](docs/architecture/production-runtime-composition-v1.md)
- [Native desktop application](docs/architecture/native-desktop-application-v1.md)
- [Credential Provider and KeePassXC integration](docs/architecture/credential-provider-integration-v1.md)
- [Browser and identity operations](docs/architecture/browser-identity-operations-v1.md)
- [Distribution and Personal Local Layer](docs/architecture/distribution-and-personal-local-layer-v1.md)
- [Dual-layer delivery and contributor workflow](docs/development/dual-layer-delivery-and-agent-collaboration-v1.md)
- [Project roadmap](ROADMAP.md)
- [Security policy](SECURITY.md)
- [Contributing guide](CONTRIBUTING.md)

## Development and verification

**Requirements:** Node.js 22 or newer.

From a clean checkout:

    npm ci
    npm test

CI runs the repository-level package/contract suite and Command Deck prototype checks on Ubuntu and Windows with Node.js 22 and 24. Optional tests requiring a disposable database are skipped unless that fixture is supplied.

Tests must use disposable synthetic identities, projects, databases and credentials. Do not point test commands at a real Personal Local Layer or a live Host data root.

## Security and privacy boundary

This repository is for generic, reusable product source only. Never commit real databases, vaults, key files, cookies, tokens, private project files, account/session metadata, machine-specific paths, local operational logs, raw QA evidence or device-bound configuration.

Installation-specific credentials and browser state remain in the Personal Local Layer. Public CI uses generated synthetic data and must not emit secret-bearing artifacts. Review exact changed paths, dependencies, licenses and data flows before publication.

See [SECURITY.md](SECURITY.md) for reporting and security requirements.

## License

The public Hub source is distributed under Apache-2.0 unless a file or bundled dependency carries a separate notice. Third-party components retain their own licenses and notices.
