# Hub Runtime Isolation Configuration v1

Status: **Proposed public configuration contract. No legacy runtime wiring or isolated server launcher is implemented by this document.**

## 1. Purpose

Every Hub process must receive an explicit instance configuration. The database, token file, listener, workspace grants, Director startup and execution integrations must not be inferred from __dirname, a process-wide default or the presence of files in a neighboring folder.

The schema is schemas/hub-runtime-config-v1.schema.json.

This contract is the prerequisite to building a disposable integration environment. It does not by itself make a process isolated: JSON Schema cannot resolve Windows reparse points, symbolic links, junctions, case-folding, 8.3 paths, mount aliases, or existing protected runtime roots. Those checks must execute inside the trusted host bootstrap before any directory creation, token read/write, SQLite open, listener bind, Director start or adapter initialization.

## 2. Per-instance configuration

Required fields:

- instanceId: stable, unique ID for a running instance. Concurrent instances cannot share an ID.
- environment: production, development, or test.
- paths.dataRoot: dedicated data directory for this instance.
- paths.databaseFile: SQLite database file, canonically contained by dataRoot.
- paths.tokenFile: token file, canonically contained by dataRoot, separate from the DB.
- paths.workspaceRoots: explicit list of permitted workspace roots; never silently default to the project root or user profile.
- network.host: fixed to 127.0.0.1.
- network.port: explicit port; 0 is permitted only for an ephemeral test listener. Production and development require 1–65535.
- startup.director: disabled, manual-simulation (test-only deterministic fake), manual, or automatic. Test mode rejects manual/automatic real Director startup.
- integrations.workers, integrations.psec, integrations.tunnel: explicit execution modes.
- inheritProcessEnvironment: always false; children receive a minimal allowlisted environment assembled by the host.

Secrets do not belong in this document. The token is provisioned by a host-owned token provider or a tightly permissioned file under the instance data root.

## 3. Host bootstrap validation (mandatory)

Validation order is security-sensitive. A conforming host must:

1. Parse and schema-validate the config without starting any runtime component.
2. Resolve and normalize paths using the platform filesystem APIs. Resolve existing parent directories and canonicalize case/drive aliases where the OS supports it.
3. Reject relative paths, traversal, UNC/network shares unless a future version explicitly permits them, device paths, reserved device names, alternate data streams, and paths outside the allowed local volume policy.
4. Reject symbolic links, junctions and reparse points in every path component that could redirect data or workspace access outside the approved root. Do not follow a path and assume a string-prefix check is sufficient.
5. Confirm databaseFile and tokenFile resolve inside dataRoot, are different files, and do not resolve to the active instance's DB/token or any protected production path.
6. Confirm dataRoot is disjoint from all protected runtime roots, and workspace roots do not overlap one another or protected roots. Treat ancestor/descendant overlap as a conflict, not only exact equality.
7. For environment test, require an ephemeral port (0), Director startup disabled/manual-simulation only, workers disabled/simulation, PSEC disabled/mock and Tunnel disabled/mock. A test must never manually start the real Director.
8. Reserve the resolved listener and reject collisions or non-loopback binds. Return the actual ephemeral port after binding.
9. Construct child environment from an explicit allowlist. Never spread/copy process.env; do not pass Hub tokens, browser session variables, signing keys or unrelated credentials to child processes.
10. Only after every validation succeeds may the host create the data directory, provision its token, open SQLite, bind the listener or initialize background components.

The list of protected live roots is trusted host state, not user-editable configuration. A test config must not be allowed to remove its own path from that denylist.

## 4. Test fixture contract

A disposable integration fixture must create a unique temporary root for each run, containing isolated data/, workspace/ and token/database paths. It must:

- use network.port = 0 and expose the actual selected port to the test process;
- use startup.director = disabled by default; tests that need a Director must select manual-simulation and start only the injected deterministic fake consumer;
- use workers=simulation, PSEC=mock and tunnel=mock or disabled;
- create no junctions/symlinks and reject any that appear during execution;
- install a fake token that is unique to the fixture and never reuse the live Hub token;
- verify the fixture DB file identity is distinct from the protected production DB before the first write;
- capture child processes and terminate only the exact PIDs/process handles started by the fixture;
- snapshot fixture-only database/event/queue counts, then close SQLite and remove only the fixture root after all children stop;
- prove that the protected live DB counts, event high-water and Director cursor did not change across the test.

The live-test environment variable is an intent gate only. It is not a substitute for this fixture or for adapter isolation.

## 5. Migration rules for the legacy local runtime

- Preserve current production defaults until a controlled migration changes them.
- Make the runtime accept one validated configuration object and pass derived paths/ports into composed modules; do not let modules independently recompute paths from __dirname.
- Separate pure application composition from the side-effecting bootstrap. Importing a module must not create data directories, write tokens, open the live database, start Director, launch PSEC or bind a port.
- The bootstrap owns resource acquisition and explicit shutdown of Director, adapters, DB and HTTP server.
- Refactor API test helpers to accept injected host, port, database path and credential provider. Tests must never depend on a deployment's live listener or Personal Local Layer.
- Introduce fake adapter interfaces for workers, PSEC and Tunnel. No test mode may resolve to real adapters by default.
- Keep this refactor small and reversible. Do not bulk-copy the mixed legacy runtime into the public repo; extract modules one at a time after source-map and licensing review.

## 6. Acceptance criteria

A conforming implementation must demonstrate:

1. Schema validation on Node 22 and 24.
2. Missing, relative, malformed and traversal paths rejected before filesystem mutation.
3. Symlink/junction/reparse-point escapes rejected, including a workspace root that resolves outside its grant.
4. Database and token paths are separate and inside the data root.
5. A test instance cannot target the active DB/token, any protected live root or the production listener.
6. Two concurrent disposable instances get different instance IDs, data roots and ephemeral ports.
7. Importing app modules has no filesystem, SQLite, network, Director or child-process side effects.
8. Test mode refuses real worker, PSEC and Tunnel adapter selection.
9. A fake Director can be started/stopped manually; the default fixture starts no background consumer.
10. After the fixture stops, only its own child processes and files are removed; the live Hub DB, cursor, events, token, Tunnel and workspaces are byte/identity/count unchanged.

## 7. Explicit non-deliverables

This is a schema and architecture proposal only. It does not:
- modify the legacy server.js;
- create or launch a second Hub process;
- copy or migrate live data;
- add auto-start or a Windows service;
- switch the current Hub port/database/token path;
- authorize real workers, PSEC or Tunnel integration in tests;
- implement Chronicle persistence, DirectorStore, audit ledger or recovery dispatch.

These are subsequent implementation gates and must be proven against disposable files/processes before any live integration.