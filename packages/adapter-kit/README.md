# Oblivion Control Hub Adapter Kit

A small, dependency-free CommonJS package containing the public adapter method contract, a bounded task-packet normalizer and a simulation-only reference adapter.

## Requirements

- Node.js 22 or later.
- No runtime npm dependencies.
- Apache-2.0 license.

## API

### REQUIRED_METHODS and validateAdapter(adapter)

REQUIRED_METHODS is a frozen list of the seven required adapter methods:

- health
- capabilities
- authorize
- dispatch
- poll
- cancel
- collectArtifacts

validateAdapter checks the adapter ID, version and method surface. Methods are inspected through property descriptors; getters are rejected without being invoked. The returned descriptor and method list are immutable.

### HubAdapter

The TypeScript declaration describes the common method surface for adapter authors. The method contract is deliberately transport-neutral. It does not impose a specific worker runtime, storage layer or provider SDK.

### taskPacket(task)

Creates an immutable, minimal task packet from a plain task record. It validates the task ID, project/agent identifiers and priority, bounds title and description lengths, and does not forward unrelated fields such as chat history or database columns.

Accessor properties, symbol keys, non-enumerable properties and custom prototypes are rejected. The helper does not coerce arbitrary objects to strings.

### SimulationAdapter

The reference adapter implements the complete adapter method surface but performs no real task execution.

- Only the simulation.noop operation is authorized.
- Its capabilities explicitly set filesystem, processExecution, network and secrets to false.
- Dispatch returns a synthetic run result and a JSON-shaped simulation report.
- Poll, cancel and artifact collection are bounded to the synthetic result format.

This is a test/reference adapter, not an isolation boundary, sandbox or substitute for Windows PSEC/AppContainer. A capability declaration is metadata; it is not an OS-enforced permission.

## Contract boundary

This package does not include WindowsSandboxProbeAdapter, OpenHands, LocalGateway, PSEC/AppContainer implementation, provider keys, local workspace policy, SQLite, queue storage, transport or authorization policy.

Adapters remain untrusted extensions. The Hub must validate identity, authorization, scope and approvals independently before invoking an adapter. Adapter-level authorize is an operation-specific preflight result, not a substitute for the Hub policy decision.

## Installation

The package is part of the public Oblivion Control Hub repository. A registry release has not been published. For local consumer testing, pack the package directory and install the generated tarball into a separate Node.js project.

## Verification

The public repository includes synthetic-only contract tests for valid and invalid adapter surfaces, data-descriptor handling, task-packet minimization and simulation behavior. Run the clean-checkout suite from the repository root with npm ci followed by npm test.
