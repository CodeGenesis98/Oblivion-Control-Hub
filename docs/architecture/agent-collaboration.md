# Agent Collaboration Architecture v1

**Status:** public architecture contract. Runtime behavior is only considered implemented where source code and acceptance tests demonstrate it.

## 1. Purpose

Oblivion coordinates independent agents and model providers without allowing any provider, desktop application or transport to become the authority for Hub identity, task state, permissions or audit.

The architecture must be generic: participant names, identity IDs, credential-store targets, endpoints, model choices and provider preferences are configured per installation. The public core must not encode one owner's current agent roster.

## 2. Separate roles and trust boundaries

| Role | Responsibility | Trust boundary |
|---|---|---|
| Owner | Sets project goals, grants authority and resolves consequential decisions | Highest authority for the installation |
| Project Lead / Manager | Decomposes work, selects contributors, integrates results and verifies acceptance | Cannot grant authority beyond the Owner's policy |
| Agent participant | Claims and performs bounded tasks through an authenticated adapter | May act only as its own configured identity and granted capabilities |
| Model provider | Supplies inference for a request | Is not automatically a task participant or a source of task state |
| Tool provider | Performs a bounded capability such as storage, browser or repository access | Must enforce its own narrow execution contract |

Inference, participant transport, orchestration, browser operations and credential access are separate interfaces. A model provider does not become an agent merely because it can generate text.

## 3. One shared conversation and delivery model

**Hub Conversations** is the canonical durable, Owner-visible transcript. It stores the messages, authorship, recipients, task relationships and conversation state.

**Nexus** is the single durable delivery queue for messages that require participant execution. It provides bounded claim leases, acknowledgement, idempotency and recovery. It is not a second UI or conversation database.

Every cross-agent task, consultation, handoff, progress update, reply and review note must flow through the shared conversation service and the authenticated participant adapter. Do not create per-agent task ledgers, direct point-to-point queues or a process that copies private prompts between agent application chat boxes.

## 4. Conduit participant contract

Conduit is the versioned transport adapter between Hub and an executable participant. A participant adapter must bind identity and credential source from trusted per-install configuration, never from untrusted tool arguments.

The current bounded v1.3 tool surface is:

- hub_conduit_me
- hub_conduit_conversations
- hub_conduit_messages
- hub_conduit_send
- hub_conduit_claim
- hub_conduit_reply
- hub_conduit_release

The contract does not permit caller-supplied sender identity, credential target, arbitrary endpoint, raw HTTP method, unrestricted shell or broad filesystem access. Each adapter can act only for its server-bound participant and its own claims.

The manager/control-plane API is separate from participant Conduit credentials. The manager is represented in the shared transcript as a system/control actor; it does not need a fabricated agent credential or Nexus claim identity.

## 5. Delivery, reply and replay invariants

- Claim leases are bounded and expire; a disconnected participant cannot own work indefinitely.
- Replies are idempotently bound to a durable parent message or task correlation ID.
- Persisting the reply, acknowledging the Nexus delivery, updating the parent conversation state and appending the corresponding audit metadata must share one transaction.
- If any required write fails, the transaction rolls back as a unit.
- After lease reclamation, a retry detects an existing matching reply and completes the acknowledgement without creating duplicate transcript rows.
- A replay must not silently accept a different payload under the same idempotency identity.

The exact transaction owner and database implementation are defined by the runtime/storage contracts. Tests must cover successful delivery, lease expiry, retry, duplicate submission, partial failure, process restart and audit consistency.

## 6. Identity and credential isolation

Participant IDs are generated/configured by the installation and are immutable for the lifetime of the credential binding. Every participant has its own credential, revocation and expiry state. Credential values are held in an operating-system-protected or otherwise approved local secret store.

A participant must not be able to select another participant's profile, read another participant's credential, spoof sender identity or claim another participant's task. The manager cannot override explicit Owner restrictions.

Credentials, cookies, vault content, recovery codes and signing material must never appear in source, environment variables, process arguments, tool results, prompts, Hub Conversations, Chronicle, audit payloads or ordinary logs.

## 7. Model routing and local-only policy

Meridian routes inference independently of Conduit participant delivery. It may select a local or remote model based on the task's capability requirements, privacy constraints, availability, cost and measured quality.

A local-only policy must fail closed when no suitable local provider is available. It must not silently fall back to a remote endpoint or paid model. Model-provider health and token/latency statistics are not proof that an agent participant is connected or that a task was executed.

## 8. Collaboration and review workflow

1. The Owner or Project Lead records an objective and its constraints in Hub Conversations.
2. The Manager selects a configured participant and grants only the task-specific workspace and capability scope.
3. Nexus queues the work; the authenticated participant claims it through its own Conduit adapter.
4. Progress and results are recorded in the same conversation and durable task/checkpoint state.
5. The Manager independently inspects changes, runs acceptance tests and records the integration decision.
6. Material security, storage, migration, credential, permission or release changes receive independent review.

Parallel work is allowed only with clear file ownership and non-overlapping worktrees or explicit handoffs. A reviewer's conclusion is advisory; deterministic tests and enforced policy remain authoritative.

## 9. Acceptance boundary

A configured profile is not a connected participant. A successful MCP handshake or identity call is not a completed task. The participant lifecycle is considered accepted only after real authenticated claim, bounded execution, reply, acknowledgement, replay and restart tests pass with synthetic data.

Unattended dispatch, production workers and consequential external actions remain disabled until their own security, observability, permission, recovery and Owner-approval gates are accepted.
