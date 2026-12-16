# Project Roadmap

This roadmap describes the intended public product. A checked item must represent verified implementation in this repository, not a local-only prototype or an approved design.

## Phase 0 — Repository and architecture foundation
- [x] Create the public repository with Apache-2.0 licensing.
- [x] Establish project boundaries and security guidance.
- [x] Record the initial local-first control-plane architecture.
- [x] Approve the product component vocabulary and peer-collaboration direction.
- [ ] Define the remaining versioned domain entities and event contracts.
- [x] Publish the first public message contract: Nexus Message Envelope v1 schema and semantics. Draft 2020-12 validation, 62 shared positive/negative/runtime-boundary vectors and private implementation parity pass. Clean-checkout Node 22.24.0 and 24.23.0 each pass all 140 tests; GitHub Actions run 49894185194 completed successfully on both Node 22 and Node 24.
- [x] Configure clean-checkout GitHub Actions for Node 22 and 24. GitHub Actions run 49894185194 completed successfully; both matrix jobs passed checkout, setup, `npm ci` and `npm test`.
- [x] Build the first reusable Nexus envelope validator/normalizer package. Dependency-free `@oblivion-control-hub/nexus-envelope@0.1.0` packs as six intended files, installs in a separate consumer on Node 22, and passes API/security-boundary smoke tests. The full contract suite passes 140/140 on Node 22/24; npm audit reports zero vulnerabilities. Registry publication is a separate release gate and has intentionally not occurred.
- [x] Define the portable Chronicle Checkpoint v1 input contract and reference validator. The merged zero-runtime-dependency `@oblivion-control-hub/chronicle-contract@0.1.0` contains the Draft 2020-12 schema, CommonJS API and TypeScript declarations. Its 22 focused tests pass on Node 22/24; GitHub Actions run 49903445472 passed both matrix jobs. Persistence, sequence allocation, source-run/receipt ownership, recovery assessment and dispatch authorization remain explicitly outside this package. Registry publication is a separate release gate.
- [ ] Define threat model, trust boundaries, abuse cases and worker isolation requirements.
- [ ] Select the first implementation stack through a minimal end-to-end prototype.

## Phase 1 — Durable local foundation
- [ ] SQLite-backed task, participant, workspace, decision and event records.
- [~] **Nexus SQLite Queue v1:** merged on public `main` in PR #10 as `c6ea1c7e843f9d8b4caf6d22871d321cfcc47f41`. The standalone host-injected package consumes the canonical Nexus Envelope validator and includes namespaced schema versioning, idempotent enqueue, recipient listing, priority batch claims, strict cursor claims, hashed leases, conditional token-bound ACK/release, retry/backoff, expiry and dead-letter behavior. Twenty-one focused tests pass on Node 22/24; clean-checkout public suites pass 197/197, `npm audit` reports zero vulnerabilities, and GitHub Actions run 49912317242 passed both matrix jobs. Separate Node 22/24 consumer installs pass. Still outstanding: integration with the live Hub/legacy DB and Director receipt/cursor service, explicit legacy queue migration and registry publication.
- [ ] **Archive:** canonical local persistence and schema migrations.
- [~] **Chronicle contract:** portable checkpoint input schema and deterministic state-hash validator are implemented in `@oblivion-control-hub/chronicle-contract@0.1.0` (merged in `d0c9c436e3931b8cb18e288dc45f2f4b2746e853`). Persistence, append-only sequencing, receipt reconciliation and recovery orchestration remain service-layer work. The complete project progress ledger is not implemented.
- [ ] Restart recovery and idempotency tests.

## Phase 2 — The Director and supervised execution
- [ ] Persistent local coordinator service and lifecycle management.
- [ ] Task creation, assignment, cancellation, completion and recovery.
- [ ] **Aegis:** capability-based, deny-by-default policy engine.
- [ ] Owner approval workflow for elevated, destructive or external side effects.
- [ ] **Atlas:** workspace-scoped filesystem access.
- [ ] **Forge:** first isolated worker with process limits, cancellation and timeout handling.
- [ ] Integration tests for authorization boundaries and worker isolation.

## Phase 3 — Meridian and context lifecycle
- [ ] Provider-neutral model adapter contract.
- [ ] **Meridian:** model routing, context assembly and usage/cost accounting.
- [ ] Per-task, per-provider, per-day and global budgets with hard stops.
- [ ] Compact task packets, progressive retrieval, hashes and delta delivery.
- [ ] Caching, deduplication, bounded retries and circuit breakers.
- [ ] Checkpoint-based session rotation and context-budget tests.

## Phase 4 — Participant collaboration
- [ ] **Conduit:** feasibility proof for a supported, authenticated, bidirectional participant bridge.
- [ ] Structured participant messages through Nexus in both directions.
- [ ] Independent collaboration modes: Level 3 Continuous, Level 2 Event-driven and Level 1 On-demand.
- [ ] Optional, observable fallback and replay after reconnect.
- [ ] Bounded consultation/review workflow and owner escalation.
- [ ] Prove that local work continues during browser, model and network outages.

## Phase 5 — Command Deck and extensibility
- [ ] **Command Deck:** dashboard for tasks, participants, approvals, governance and activity.
- [ ] **WebPilot:** interactive browser agent behind a governed adapter.
- [x] Deliver the first portable Adapter Kit reference package: seven-method adapter contract, bounded/minimized task packet and simulation-only reference adapter. Fourteen dedicated tests pass on Node 22/24; the 154-test clean-checkout public suite, npm audit (zero vulnerabilities) and isolated consumer installs pass locally. PR #6 is merged as `2248ee9aa7bbbb4a52614b9a9ba8993e443b5c43`; post-merge GitHub Actions run `49900692868` passed both Node 22 and 24. This is not yet a full Adapter SDK, OS isolation layer or provider/platform adapter suite; registry publication is a separate release gate.
- [ ] Import/export and local backup/restore.
- [ ] Optional remote model/provider integrations.
- [ ] Packaging, update strategy and release automation.

## Release gates

A feature is not complete until tests pass in this public repository, permission boundaries are reviewed, failure and recovery behavior are tested, and documentation is updated. A local-only implementation or an approved architecture must never be represented as a public implementation or security guarantee.

## Product vocabulary

Use the approved names consistently in product-facing material:

- **The Director** — persistent Supervisor / control plane.
- **Nexus** — Local Message Bus.
- **Archive** — Shared Local Memory.
- **Chronicle** — Project Progress Ledger.
- **Meridian** — Model Gateway.
- **Aegis** — Policy & Permission Engine.
- **Forge** — Worker Runtime.
- **Atlas** — Workspace Manager.
- **Conduit** — participant bridge.
- **Command Deck** — Operations Center.
- **WebPilot** — interactive browser agent.

Keep stable technical identifiers in code and APIs unless a separate migration is reviewed and tested. See [Agent Collaboration Architecture](docs/architecture/agent-collaboration.md) for the full design.
