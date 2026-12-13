# Agent Collaboration Architecture

Status: **Approved product architecture; implementation is staged and must not be inferred from this document.** This public document excludes owner-specific policies, local machine paths, credentials and private integrations.

## 1. Product model

Oblivion Control Hub is a local-first control plane. A persistent local coordinator and external reasoning participants collaborate as peers with distinct responsibilities.

- The local coordinator owns durable task state, scheduling, routing, recovery, resource governance and execution coordination.
- Browser-based assistants, API models and local models contribute reasoning, research, planning, critique and bounded task results.
- The owner remains the authority for scope changes and consequential actions.
- Participants are replaceable; no single model provider or browser session is the source of truth.

## 2. Product component vocabulary

Use these names consistently in product-facing UI, diagrams and documentation. Keep technical identifiers stable in code, schemas and APIs unless a separately reviewed migration is justified.

| Product name | Technical role | Responsibility |
|---|---|---|
| **The Director** | Persistent Supervisor / control plane | Task lifecycle, scheduling, routing, recovery and coordination. |
| **Nexus** | Local Message Bus | Durable event and message transport. |
| **Archive** | Shared Local Memory | Durable local task, project, decision and artifact metadata. |
| **Chronicle** | Project Progress Ledger | Verified progress, checkpoints, blockers, decisions and evidence. |
| **Meridian** | Model Gateway | Provider adapters, model routing, context assembly and cost governance. |
| **Aegis** | Policy & Permission Engine | Capability checks, approval gates and execution-boundary enforcement. |
| **Forge** | Worker Runtime | Worker lifecycle, dispatch, execution and result collection. |
| **Atlas** | Workspace Manager | Project workspaces, scoped files and workspace lifecycle. |
| **Conduit** | Participant Bridge | Authenticated, supported transport between participants and the local Hub. |
| **Command Deck** | Operations Center | Owner-facing controls, status, approvals, audit and observability. |
| **WebPilot** | Interactive Browser Agent | Real browser interaction, navigation and session-aware workflows. |

The product name for the persistent coordinator is **The Director**. Avoid competing product-facing names such as “Orchestra” or “Orchestrator”. Technical identifiers such as `supervisor`, `messageBus`, `modelGateway` and `policyEngine` may remain unchanged.

## 3. Nexus, Archive and Chronicle

Nexus transports bounded, typed messages and events. Archive is the durable source of truth; a transport connection is never the only copy of a task or message.

The foundation requires durable message IDs, task correlation, acknowledgements, retry policy, dead-letter handling and replay cursors; persistent local task/project state; an append-only audit trail; and Chronicle updates for the current objective, verified outcomes, active work, blockers, decisions, next action and evidence references.

## 4. Participant collaboration levels

Each participant/provider is configured independently:

- **Level 3 — Continuous:** persistent event-driven exchange with acknowledgements and replay, where supported by the selected transport.
- **Level 2 — Event-driven:** exchange on relevant events or explicit requests without continuous polling.
- **Level 1 — On-demand handoff:** submit a bounded task packet and receive a structured result when invoked.

Levels 1 and 2 are selectable alternatives to Level 3. Optional fallback from Level 3 to Level 2 and then Level 1 may be configured, with visible connection state and recovery. A participant disconnect must not stop local queues, workers, schedules or progress tracking.

A browser assistant is a participant, not automatically an API provider or guaranteed background service. Integrations must use supported interfaces; do not assume private endpoints, scrape fragile application internals, or extract browser cookies, session tokens or authentication state.

## 5. Context and memory lifecycle

**Durable memory is local; model context is temporary and task-scoped.**

- Assemble compact task packets from the current objective, relevant constraints, decisions, recent changes and evidence references.
- Retrieve supporting files and event ranges progressively instead of sending entire project histories.
- Use hashes, cursors and deltas to avoid resending unchanged information.
- Persist decisions with provenance and status: proposed, accepted, rejected or verified.
- Rotate model sessions from local checkpoints before context limits become a reliability problem.
- Preserve task identity and recovery state when a model or browser session changes.

## 6. Decision and delegation

Either the local coordinator or an authorized participant may request consultation or propose a task through Nexus. Before invoking a model, The Director should inspect local facts: task state, policy, permissions, budgets, provider availability, prior decisions and Chronicle checkpoints.

Messages should carry stable message/task/correlation identifiers, sender and recipient, message type, priority, expiry, bounded payload or payload reference, and acknowledgement state.

Avoid unbounded agent debate. A practical default is one proposal round and one review/correction round; escalate unresolved material disagreements to the owner. Routine reversible choices may be resolved under approved policy. Scope changes, purchases, public deployment, destructive changes, secret access and other consequential operations require appropriate owner approval.

## 7. Meridian: model and cost governance

Meridian is provider-neutral and should support model adapters and policy-based routing; task-scoped context assembly and token/size limits; per-task, per-provider, per-day and global budgets; token/cost accounting with estimates clearly identified; caching, deduplication, bounded retries, backoff and circuit breakers; and hard budget stops.

Prefer deterministic local logic and cached project facts before model calls. Use stronger models only when complexity, uncertainty or risk justifies them. A chat-product subscription must not be treated as API credit.

## 8. Aegis: permissions and trust boundaries

Permissions must be enforced at the execution boundary, not merely described in prompts or displayed in the UI.

- Use capability-based, least-privilege grants scoped by participant, task, workspace, operation and expiry.
- Distinguish read, write, test/execute, browser control, network and consequential external actions.
- Deny by default when identity, policy or authorization cannot be verified.
- Keep credentials, signing keys and browser authentication state outside model context and ordinary logs.
- Require owner approval for destructive, irreversible, paid, public or otherwise high-impact actions.
- Audit proposals, approvals, dispatch, observed completion and verified outcomes separately.

## 9. Recovery and acceptance criteria

Local work must continue when a browser session, external model, bridge or network connection is unavailable. On reconnection, resume from the last acknowledged cursor, replay missing messages and send only the relevant state delta.

Do not claim implementation until tests demonstrate:
1. Bidirectional structured exchange between a participant and the local coordinator through Nexus.
2. Durable acknowledgements, replay and idempotent handling after reconnect.
3. Continued local execution during participant and transport outages.
4. Independent selection of collaboration Levels 1, 2 and 3.
5. Bounded context and session rotation from local checkpoints.
6. Budget enforcement, hard stops and auditable model-routing decisions.
7. Permission enforcement at the actual worker/tool boundary.
8. No credentials or browser authentication state in messages, prompts, logs or progress records.

## 10. Delivery order

1. Define versioned message envelopes, state transitions, event contracts and idempotency rules.
2. Implement Nexus, Archive and Chronicle with durable persistence and restart recovery.
3. Implement The Director as a persistent local service with bounded scheduling and policy-aware dispatch.
4. Implement Meridian with provider-neutral adapters, context assembly and budget enforcement.
5. Prove a supported, authenticated, bidirectional participant bridge before committing to a production browser integration.
6. Add collaboration levels, fallback, decision workflow and Command Deck observability.
7. Harden worker isolation, approval enforcement, replay, outage recovery and long-run behavior.

## 11. Public/private boundary

The public repository contains reusable core code, versioned interfaces, generic documentation, sanitized examples and tests. Owner-specific configuration, local policies, private integrations, runtime databases, logs, credentials, browser profiles, machine-specific paths and proprietary project data remain outside the public repository.

Promote only reviewed, sanitized, reusable changes. Never mirror a complete local workspace or commit private operational context.
