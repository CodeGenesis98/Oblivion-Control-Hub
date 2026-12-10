# Project Roadmap

This roadmap describes intended work. A checked item must represent verified implementation, not merely a design decision.

## Phase 0 — Repository and architecture foundation
- [x] Create the public repository with Apache-2.0 licensing.
- [x] Establish project boundaries and security guidance.
- [x] Record the initial local-first control-plane architecture.
- [ ] Define core domain entities and versioned event contracts.
- [ ] Define threat model, trust boundaries, and abuse cases.
- [ ] Select the first implementation stack based on a minimal end-to-end prototype.

## Phase 1 — Minimal control-plane prototype
- [ ] Local application shell and configuration loading.
- [ ] SQLite-backed task, agent, workspace, and event records.
- [ ] Local message/event bus with bounded payloads.
- [ ] Agent registry and lifecycle state.
- [ ] Task creation, assignment, cancellation, and completion.
- [ ] Append-only audit events for decisions and tool invocations.

## Phase 2 — Permissions and supervised execution
- [ ] Explicit capability model and deny-by-default policy engine.
- [ ] Human approval workflow for elevated or external side effects.
- [ ] Workspace-scoped filesystem access.
- [ ] Runtime adapter contract and first isolated worker.
- [ ] Process lifecycle, timeout, cancellation, and resource limits.
- [ ] Integration tests for authorization boundaries.

## Phase 3 — Context and multi-agent coordination
- [ ] Context selection and token/size budgeting.
- [ ] File references and change summaries instead of copying large files.
- [ ] Inter-agent handoffs with typed inputs and outputs.
- [ ] Checkpoint and recovery behavior.
- [ ] Multi-agent scheduling with configurable concurrency.

## Phase 4 — Usability and extensibility
- [ ] Dashboard for tasks, agents, approvals, and activity.
- [ ] Adapter SDK and example adapters.
- [ ] Import/export and local backup/restore.
- [ ] Optional remote model/provider integrations.
- [ ] Packaging, update strategy, and release automation.

## Release gates
A feature is not complete until its tests pass, its permission boundaries are reviewed, and its documentation is updated. Never describe a planned control as an implemented security guarantee.
