# @oblivion-control-hub/runtime-config

Dependency-free runtime configuration, Windows path inspection, guarded bootstrap and acquisition-journal primitives for the Oblivion Control Hub.

- **License:** Apache-2.0
- **Node.js:** 22 or newer
- **Platform scope:** configuration validation is portable; the path inspector, guarded bootstrap and durable Windows journal adapters are Windows-specific.

## Public root API

| API | Purpose |
|---|---|
| normalizeRuntimeConfig | Validate, normalize and deeply freeze a versioned runtime configuration. Throws RuntimeConfigError on invalid input. |
| validateRuntimeConfig | Non-throwing validation result for untrusted configuration input. |
| inspectWindowsRuntimeConfig | Inspect configured Windows paths with OS-level file identity checks. |
| acquireWindowsRuntimeLease | Create approved missing data/workspace roots and empty placeholders while retaining guard handles in a live lease. |
| RuntimeConfigError | Typed validation failure with a stable error code. |
| WindowsPathInspectionError | Typed Windows path-inspection failure. |
| WindowsRuntimeBootstrapError | Typed guarded-bootstrap failure. |
| WindowsRuntimeLease | Explicit owner for the live helper and its retained path guards. |

The package also exports immutable enumerations for environment, Director, Worker and external-integration modes. Type declarations are provided in index.d.ts.

## Configuration invariants

A valid instance configuration is versioned and explicit. It declares:

- a dedicated data root;
- a database file and token file that are strict, distinct descendants of that root;
- one or more workspace roots that do not overlap protected data;
- a loopback-only listener;
- an explicit environment, startup mode and integration mode;
- disabled inheritance of the caller's ambient process environment.

The caller supplies protectedRoots separately from the configuration. This list must come from trusted host-owned state; never derive it from the untrusted configuration being validated.

Test configurations require an ephemeral listener and simulated or mocked integrations. Non-test configurations require an explicitly configured nonzero listener port. A local-only configuration must not silently enable a remote service or inherit ambient credentials.

## Windows path inspection

inspectWindowsRuntimeConfig invokes the trusted Windows inspector and returns canonical path descriptors and file identities.

The inspector is read-only with respect to application targets. It does not create data roots, open the application database, read token contents, start listeners or start integrations. It rejects unsupported drive types and reparse-point paths and reports its remaining race/hard-link boundaries.

## Guarded Windows bootstrap

acquireWindowsRuntimeLease is a separate operation with a stricter caller contract:

- allowedRoots must be trusted, existing directories owned by the installation;
- protectedRoots must include all existing live database/token and other protected paths;
- the configuration is validated before any create operation;
- missing data/workspace directories and zero-length database/token placeholders may be created beneath approved roots;
- the returned live lease retains path-guard handles until explicit release or helper-process/pipe termination.

This operation does not open SQLite, read token contents, bind a network listener or start integrations. It is not a complete Host startup sequence, service manager, installer, backup engine or whole-machine crash-recovery guarantee. The caller must own lifecycle, recovery, logging and error handling. Do not point tests at a real Personal Local Layer.

## Acquisition journal subpaths

The package exposes separate subpaths so that transaction journaling is not confused with general runtime configuration:

- acquisition-journal: append-only journal record construction, validation and recovery-plan calculation.
- acquisition-journal-store: Windows durable storage and file-identity-bound append operations.
- acquisition-journal-recovery: recovery operations against explicitly validated transaction-owned targets.
- acquisition-journal-retention: retention and archive planning; automatic deletion or compaction is not enabled by this contract.

These modules do not turn an incomplete transaction into a successful runtime. Runtime readiness must be explicitly attested before a transaction is accepted as fully initialized. A lease-only transaction is not equivalent to a ready Host.

## Usage boundary

Pass validated configuration and trusted root information from the local installation manager. Keep all installation-specific paths, credentials, database locations, browser profiles and project data in the Personal Local Layer.

The package must not receive secret contents. It validates a token-file path but does not read or return the token. Never place credential values in configuration JSON, logs, command arguments, test fixtures or model context.

## Tests

The repository contract suite covers schema compatibility, invalid and overlapping path shapes, environment isolation, Windows path inspection, guarded bootstrap and transaction/recovery behavior using disposable synthetic fixtures.

A passing package test does not by itself prove power-loss safety, physical media fault handling, production Host integration or complete installation recovery.
