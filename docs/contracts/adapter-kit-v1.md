# Adapter Kit v1 — public method contract

Status: portable reference interface. This contract does not grant execution authority or provide process isolation.

## Adapter identity

An adapter exposes a stable lowercase ID and a non-empty version string. The current public reference package validates IDs against a lowercase alphanumeric/hyphen format and accepts a short version identifier.

## Required methods

| Method | Contract |
| --- | --- |
| \`health()\` | Return readiness/health details. A healthy adapter is not automatically authorized. |
| \`capabilities()\` | Return a declarative capability description. These values are metadata, not OS-enforced permissions. |
| \`authorize(packet, operation)\` | Return whether this adapter accepts this operation for this packet. The Hub still performs its own identity, policy, scope and approval checks. |
| \`dispatch(packet)\` | Accept bounded work and return adapter-specific run metadata. Real dispatch is governed by the Hub. |
| \`poll(runId)\` | Return a bounded status for an adapter run. |
| \`cancel(runId)\` | Request cancellation of a run. External side effects may require separate reconciliation. |
| \`collectArtifacts(result)\` | Return descriptors/references for output artifacts; do not silently apply proposed changes to the source project. |

## Task packet

The public helper creates a frozen minimal record with:
- task ID;
- bounded title and description;
- optional project and agent IDs;
- a validated LOW/NORMAL/HIGH/CRITICAL priority;
- optional creation timestamp.

It deliberately excludes unrelated task/database fields and chat history. It accepts plain data records only and rejects accessors without invoking getters, symbol keys, non-enumerable properties and custom prototypes.

## Simulation reference

The reference SimulationAdapter implements the required methods but performs no operating-system operation. It permits only \`simulation.noop\`, declares filesystem/process/network/secrets capabilities false, and returns synthetic output/artifact metadata.

Simulation is useful for API conformance tests. It is not a security sandbox, an execution approval, or evidence that another adapter's capabilities are technically enforced.

## Security and composition boundary

Adapter implementations are untrusted extensions. Hub policy remains authoritative. Never treat a successful adapter authorize response, a capability declaration, or a method contract as permission to bypass OS isolation, workspace scoping, approval requirements, secret handling or external-action gates.

The first package intentionally excludes Windows/PSEC, OpenHands, LocalGateway, provider credentials, local database/persistence and owner-specific configuration. Those integrations require separate portable boundaries and platform-specific acceptance evidence.
