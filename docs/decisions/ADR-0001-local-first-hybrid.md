# ADR-0001: Local-First Hybrid Architecture

- Status: Accepted
- Date: 2026-12-10
- Scope: Public, reusable Control Hub architecture

## Context

The Hub must coordinate multiple agents and workspaces while preserving local ownership of project data, permissions, task state, approvals, and audit history. It must support both local and hosted model providers and must not require one agent runtime or orchestration framework.

A local-only model policy would impose avoidable capability and hardware constraints. A cloud-only control plane would weaken local data ownership and make core operation provider-dependent.

## Decision

Adopt a **Local-First Hybrid** architecture.

The Hub remains the authoritative control plane. By default, the following remain local:

- Workspace mappings and project files.
- Task, agent, and workflow metadata.
- Permission grants and approval decisions.
- Context selection, handoff records, and audit events.
- Runtime configuration and provider credentials.

Model inference and agent execution are replaceable execution-plane services. They may run locally or remotely according to task policy, provider availability, privacy classification, and resource limits.

No model provider, agent runtime, orchestration library, vector database, or source-hosting service is mandatory to the core.

## Architectural boundaries

### Hub-owned control plane

The Hub is authoritative for identities, capabilities, task lifecycle, workspace scope, approval state, policy decisions, audit records, and recovery metadata.

An external framework may manage an execution graph or agent conversation, but it must not grant permissions, redefine workspace scope, or silently become the source of truth for Hub task state.

### Replaceable execution plane

Providers, coding runtimes, tools, and optional orchestration engines connect through versioned adapters. Each adapter must expose health, capability declarations, lifecycle operations, cancellation, timeout behavior, and typed results.

Cloud requests must use explicit data-egress policy. Secrets must never be embedded in prompts, task payloads, logs, or public repository files.

## Preliminary technology evaluation

These are candidates for measured prototypes, not unconditional dependencies:

| Concern | Candidate | Evaluation position |
|---|---|---|
| Workflow orchestration | LangGraph | Preferred candidate for stateful graphs, checkpoints, and human-in-the-loop pauses; keep behind an adapter. |
| Coding runtime | OpenHands Software Agent SDK / Agent Server | Preferred candidate for a coding-worker adapter; validate isolation and lifecycle behavior before adoption. |
| Lightweight coding worker | Aider | Useful alternative for bounded Git-oriented tasks; not the Hub supervisor. |
| Local model serving | Ollama | First local-provider candidate because it offers a local API and OpenAI-compatible endpoints. |
| Alternative local serving | llama.cpp server | Evaluate for quantized CPU/GPU inference and API compatibility. |
| Local persistence | SQLite | Preferred initial store for Hub-owned records and audit events. |
| Semantic retrieval | Chroma / Qdrant | Deferred until measured retrieval needs justify another service. |
| API | FastAPI | Candidate for a local application API; confirm process and packaging design in the prototype. |
| UI | React + TypeScript | Candidate for the dashboard; not a prerequisite for validating the control plane. |

The Hub should first implement deterministic task, permission, and approval logic itself. LangGraph may coordinate complex workflows, but its checkpoints are not a substitute for the Hub's authoritative database.

## Resource policy

The system must support bounded concurrency and model routing. It must not assume that several local models can remain resident simultaneously. When memory is constrained, local inference should queue or yield to an allowed remote provider; it must not destabilize the host.

Model selection must be based on measured task quality, tool-call reliability, latency, memory use, and cost—not model names or parameter counts alone.

## Security requirements

- Default-deny authorization enforced by trusted Hub code.
- Per-workspace and per-task capability grants.
- Explicit approval for destructive, privileged, or external side effects.
- Explicit data-egress classification before sending context to a remote provider.
- Runtime isolation, process limits, timeouts, cancellation, and auditable tool execution.
- Treat model output, repository content, tool output, and external documents as untrusted.
- No personal, machine-specific, credential, or unrelated private-project information in this public repository.

## Consequences

### Benefits

- Local ownership of sensitive state with access to stronger remote models when policy permits.
- Reduced vendor and runtime lock-in.
- Independent development of the control plane and execution adapters.
- A practical path to multiple isolated workspaces and agent teams.

### Costs and risks

- Adapter contracts and data-egress policy add engineering work.
- Local and remote execution have different failure, latency, and security characteristics.
- A hybrid system requires clear observability and resource scheduling.
- Framework checkpoints and Hub task state must be reconciled carefully.

## Validation gates

Before selecting production dependencies, build a small end-to-end prototype and verify:

1. Create, assign, pause, approve, resume, cancel, and recover a task.
2. Run one coding worker in a restricted workspace.
3. Prove that a worker cannot access an ungranted path or tool.
4. Switch between a local and remote model provider without changing task contracts.
5. Resume after process interruption without losing authoritative Hub state.
6. Measure memory, latency, and concurrency under realistic workloads.

No candidate is considered adopted until these gates and the relevant security tests pass.
