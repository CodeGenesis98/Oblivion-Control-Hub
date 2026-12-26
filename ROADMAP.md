# Oblivion Control Hub — Public Product Roadmap

**Last reviewed:** 2026-12-26

**Status:** experimental Public Core; no production release is declared.

This roadmap describes the intended product, not the private operating state of any one installation. Implementation, test, platform and release status must be reported separately.

## 1. Product model

Oblivion is one product with two coordinated layers:

- **Public Core:** generic installable application source, runtime, UI, contracts, adapters, schemas, packaging and tests.
- **Personal Local Layer:** per-install projects, preferences, databases, identities, credentials, vault associations, browser profiles, sessions and private extensions.

The Personal Local Layer is data/configuration for the same product, not a second application codebase. Reusable features must be promoted into the Public Core; installation-specific state must never enter source control.

## 2. Public foundation currently present

The current repository contains the following reusable source packages and contracts:

- Adapter Kit and Nexus message-envelope contracts.
- Nexus SQLite Queue package for durable message delivery, bounded leases, acknowledgement and replay.
- Chronicle Checkpoint contract and validator.
- Hub Storage Schema package with versioned fresh-install migrations.
- Model Adapter Kit for provider-neutral model integration.
- Personal Local Layer package for per-install profile and bounded non-secret state.
- Runtime Config package for validated instance configuration and Windows path inspection primitives.
- Schemas, examples and contract tests for the public interfaces.
- A Command Deck UI prototype, explicitly not a complete application or production integration.

The presence of a package does not imply that every subsystem using it is integrated into a distributable runtime.

## 3. Capability status

| Capability | Current status | Next evidence required |
|---|---|---|
| Versioned public contracts | Implemented in repository | Compatibility and clean-checkout CI |
| Nexus delivery queue | Implemented as a reusable package | Host integration and live recovery acceptance |
| Chronicle checkpoint validation | Implemented as a reusable package | Host-owned persistence and recovery integration |
| Hub storage schema | Implemented as a reusable package | Fresh-install and upgrade lifecycle in the packaged runtime |
| Model adapter boundary | Implemented as a reusable package | Provider adapters, routing policy and measured fallback behavior |
| Personal Local Layer primitives | Implemented as a reusable package | Secure data-root creation, migration, backup and recovery in the installer |
| Runtime configuration and path validation | Implemented as a reusable package | Full Host lifecycle and supported-platform verification |
| Command Deck | UI prototype | Live API integration, accessibility and end-to-end user workflows |
| Native desktop application | Architecture defined; shell not implemented | Compare Tauri 2 and Electron with a real Host sidecar, then prove clean install, lifecycle, recovery and update/rollback |
| General agent registry and Conduit | Architecture defined; generic runtime promotion remains open | Per-install configurable identities, isolated credentials and real claim/reply/replay tests |
| Credential Provider / KeePassXC | Architecture defined; integration not implemented | Provider contract, Broker, Windows Named Pipe proof, exact-origin controls and secret-safe fill |
| Browser operations | Architecture defined; integration not implemented | Restricted Browser Adapter, session ownership, Owner Monitor and isolated concurrency tests |
| Installer and updater | Not implemented | Signed package, update/rollback, data preservation and clean-machine acceptance |

## 4. Active development order

### Phase A — Public contracts and portable foundations

Maintain the existing versioned packages, schemas and tests. Keep migrations immutable after release, and preserve compatibility across supported Node.js versions and operating systems.

### Phase B — Generic Host runtime

Promote the reusable runtime composition into the Public Core only after installation-specific identities and settings are removed from source. The runtime must accept injected storage, configuration, credential and provider interfaces; bind only to a validated local listener; and implement health, readiness, orderly shutdown, crash recovery and data-root ownership.

### Phase C — Agent collaboration and orchestration

Build a configurable participant registry and one shared collaboration flow:

- Hub Conversations is the canonical durable Owner-visible transcript.
- Nexus is the single durable delivery queue.
- Conduit is the bounded participant transport.
- The manager/control plane is distinct from executable agent participants.
- Each installation provisions its own identities and credentials outside source control.
- Claims, replies, queue acknowledgement, transcript state and audit must have defined atomicity and idempotent replay behavior.

Do not enable unattended or consequential execution until identity, permission, recovery and end-to-end acceptance gates pass.

### Phase D — Model and tool interoperability

Keep inference providers, agent participants and tools as separate replaceable adapter classes. Route work according to task capability, privacy policy, availability, cost and measured quality. A local-only request must not silently fall back to a remote or paid provider.

### Phase E — Local credentials and browser operations

Implement the public Credential Provider contract and a local-only Credential Broker. KeePassXC is an optional provider; kpx is an experimental upstream candidate, not an accepted production dependency. Do not fork it unless a concrete, tested upstream defect requires a maintainable patch.

Build browser support behind a provider-neutral adapter. Browser identities, persistent storage, credentials and sessions remain in each installation's Personal Local Layer. Raw cookies, passwords, recovery codes and tokens must never enter agent context, transcripts or normal logs.

### Phase F — Native desktop application shell

Build the real local desktop application described in [Native Desktop Application v1](docs/architecture/native-desktop-application-v1.md). Compare Tauri 2 and Electron with the same small vertical slice; select only after measuring startup, idle/peak memory, Node Host integration, WebView2/runtime behavior, security boundary, packaging, update/rollback, licensing and maintenance. The shell must own exactly one supervised Host instance, keep the listener loopback-only, preserve the Personal Local Layer and recover safely after process/app restart. A browser tab, localhost site, PWA or app-mode browser window does not satisfy this phase.

### Phase G — Owner-selected visual system after native shell

Only after Phase F and the core desktop workflows pass acceptance, apply the selected premium dark Glassmorphism language: deep obsidian/navy, subdued ambient background, restrained violet/cyan accents, glass limited to app chrome/navigation/selected summaries, opaque high-contrast data surfaces, mirrored RTL/LTR navigation, and independent page exit-before-enter and active-marker motion. Respect reduced motion, accessibility and Windows scaling. Do not spend the current runtime/integration phase polishing the browser prototype.

### Phase H — Distribution and release

Produce a clean-installable, signed desktop application with a separately provisioned Personal Local Layer, safe update/rollback, dependency/license inventory, migration and backup recovery, accessibility testing, clean-machine acceptance and a documented Windows support matrix.

## 5. Release acceptance gates

A public release requires all applicable gates:

1. Clean-checkout install and deterministic test suite on the supported runtime matrix.
2. Generic configuration; no installation-specific identities, paths, credentials, endpoints or project state in source.
3. Dependency provenance, license compatibility, notices and vulnerability review.
4. Owner authentication, least-privilege permissions and fail-closed behavior for invalid or expired credentials.
5. Data-root isolation, backup/restore and restart/crash recovery tests using disposable data.
6. No secret leakage through prompts, transcripts, logs, CLI arguments, environment variables, test output or CI artifacts.
7. End-to-end tests for every feature described as live or supported.
8. Signed package, update/rollback and clean-machine verification before distribution claims.

## 6. Explicit non-claims

The current repository state is not a production-ready Hub, installer, updater, unattended agent platform, Credential Broker, browser-session manager or credential auto-fill product. Architecture documents and prototypes are design/implementation inputs, not evidence that these gates have passed.

Keep this roadmap focused on the public product. Per-install configuration, credentials, operational logs and private checkpoints belong outside the repository.
