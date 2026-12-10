# Architecture Overview

## 1. Purpose

Oblivion Control Hub is a local-first control plane for supervising work performed by multiple AI agents. It coordinates work without surrendering ownership of task state, authorization, workspace boundaries, or audit history to an external runtime.

This document records the intended architecture. It is not evidence that these components have already been implemented.

## 2. Core rule: control plane versus execution plane

**Control plane — owned by the Hub**
- User identity and approval state.
- Agent registration and declared capabilities.
- Task graph, status, ownership, and handoff records.
- Authorization and policy decisions.
- Workspace mapping and file-access grants.
- Context selection and message routing.
- Audit events, checkpoints, and recovery metadata.
- Resource and concurrency policy.

**Execution plane — replaceable**
- Coding-agent runtimes.
- Model/provider clients.
- Tool adapters and external integrations.
- Optional orchestration libraries.

An execution runtime may propose actions and report results. It must not independently grant itself permissions or silently mutate authoritative Hub state.

## 3. Logical components

1. **User Interface:** task board, agent status, approvals, logs, and workspace navigation.
2. **Application/API layer:** validates commands and exposes typed operations.
3. **Policy engine:** evaluates actor, capability, target resource, requested operation, and approval requirements.
4. **Task and agent registry:** maintains lifecycle state and relationships.
5. **Local event/message bus:** transports bounded, typed events between components.
6. **Context router:** selects relevant context and file references for each task or handoff.
7. **Workspace manager:** maps logical workspaces to local paths and enforces access boundaries.
8. **Runtime adapters:** translate Hub task contracts to runtime-specific APIs.
9. **Persistence layer:** stores durable state and audit records locally.
10. **Approval broker:** pauses gated actions until the user approves or rejects them.

## 4. Local-first data flow

- Persist authoritative state locally, initially evaluating SQLite as the simplest durable store.
- Keep large files in their workspace; messages should carry stable file references, hashes, and concise change summaries.
- Send only task-relevant context to an agent, with explicit size limits.
- Keep provider credentials in a local secret store or environment supplied at runtime; never in task messages, logs, or repository files.
- Treat cloud model calls as optional provider operations, not as the location of the Hub's source of truth.

## 5. Agent lifecycle

Proposed lifecycle:

`registered → idle → assigned → running → waiting_approval → running → completed/failed/cancelled`

Transitions must be validated by the Hub. A runtime disconnect must not be interpreted as successful task completion. Recovery should use persisted task state and runtime-specific reconciliation.

## 6. Authorization model

Use capability-based, least-privilege grants. A decision should consider:
- requesting agent and its identity;
- requested operation and target resource;
- workspace and path scope;
- whether the operation has external or irreversible side effects;
- grant expiry and task scope;
- whether explicit human approval is required.

Unknown identity, missing policy, malformed requests, and failed verification must fail closed. Prompt instructions are not an authorization boundary.

## 7. Adapter boundaries

Adapters should expose versioned contracts for:
- runtime start/stop/status;
- task submission and result delivery;
- cancellation and timeout;
- declared tool capabilities;
- health and reconciliation.

The core must not import runtime-specific implementation details. Adapter failures must be surfaced as typed errors and recorded.

## 8. Initial technology evaluation

Candidates are options to evaluate, not mandatory dependencies:
- SQLite for local persistence.
- A lightweight local IPC/event mechanism for component communication.
- LangGraph or another orchestration engine where checkpointing and human-in-the-loop behavior provide measurable value.
- OpenHands or another coding runtime behind an adapter.
- Optional memory systems only if Hub-owned context selection proves insufficient.

Do not adopt multiple overlapping frameworks without a demonstrated requirement. The first implementation should be small enough to run comfortably on a 16 GB RAM development laptop.

## 9. Security and trust boundaries

See [SECURITY.md](../../SECURITY.md). Treat model output, agent messages, tool output, repository files, and remote content as untrusted. Validate schemas at every boundary, constrain paths, minimize credentials, and audit privileged actions.

## 10. Open architecture questions

- Desktop shell and UI technology.
- Core language and process model.
- Local IPC protocol.
- SQLite schema and event versioning.
- Worker isolation strategy on supported operating systems.
- Secret storage abstraction.
- Backup encryption and recovery model.

Resolve these through small prototypes and recorded decision documents, not by adding dependencies speculatively.
