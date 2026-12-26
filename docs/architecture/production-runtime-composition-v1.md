# Production Runtime Composition v1 — proposal

**Status:** Proposed architecture; not implemented or approved for production activation.

**Scope:** Composition boundaries and lifecycle for an independently installable Control Hub instance.
**Source of truth:** The public product repository contains generic runtime code. Every instance resolves private data through an explicit external Personal Local Layer.

## 1. Design objective

Turn the current contract and disposable conformance work into a real Hub process without binding application code to a developer checkout, a fixed machine path, the legacy mixed local runtime directory, or the owner's project/database/token. A clean installation must start with an empty local profile, local-only operation and integrations disabled until explicitly configured.

The Windows acquisition journal is a filesystem ownership/recovery primitive. RUNTIME_READY attests the initial database/token/data-root/workspace set. It is not equivalent to an HTTP listener being bound, The Director being operational, or the complete Hub being ready. The process must expose a separate HUB_READY/readiness state only after those runtime components pass their own checks.

## 2. Module boundaries

| Boundary | Responsibility | Must not do |
|---|---|---|
| HostBootstrap | Read a minimal trusted launch envelope; acquire the single-instance lock; assemble trusted protected roots; invoke config validation and lifecycle coordinator. | Infer data paths from the installed-code directory; read credentials into a child environment; start workers during validation. |
| RuntimeConfig | Validate schema, instance ID, explicit paths, loopback listener, integration modes and no environment inheritance. | Open SQLite, create directories, read tokens, start listeners or spawn adapters. |
| WindowsPathInspector | Canonicalize existing roots and reject reparse points, aliases and protected-root overlap. | Treat a point-in-time scan as a lease or permission to write later. |
| AcquisitionCoordinator | Enumerate/verify journal roots, write durable intent/outcome records, create only new targets through the handle-relative host helper, and commit a verified acquisition. | Delete by path/name; overwrite collisions; auto-resolve ambiguous journals. |
| RuntimeStore | Open the DB/token provider only after ownership and identity checks; apply versioned schema migrations transactionally; expose repositories to the application. | Recompute paths; use a live/developer DB as a test fixture; expose raw secrets to UI/workers. |
| ApplicationComposition | Inject repositories, event publisher, token verifier, workspace manager, policy engine and adapter interfaces into application services. | Perform startup side effects merely because a module was imported. |
| LoopbackServer | Bind only to configured 127.0.0.1; expose authenticated APIs and a minimal readiness/health view. | Bind a wildcard/public interface by default or expose a general filesystem/SQL proxy. |
| The Director | Consume Nexus/Chronicle state and coordinate task lifecycle according to configured policy. | Start external workers, resume consequential work or perform external side effects without a separate explicit permission and release gate. |
| IntegrationAdapters | Provide replaceable model, browser, tunnel, PSEC and worker connectors under typed capabilities. | Inherit the host process environment or receive owner credentials by default. |
| ShutdownCoordinator | Drain requests, stop The Director and workers, checkpoint/close SQLite, close the listener and release handles in a known order. | Delete committed local data as a shutdown rollback. |

Importing any module below ApplicationComposition must be side-effect-free. The executable entry point owns startup and shutdown. Tests inject paths, database handles, clocks, ports and fake adapters rather than relying on globals.

## 3. Startup protocol and durable boundaries

### Phase A — validation, before filesystem mutation

1. Read the minimal instance launch config from a trusted installation entry point. The installation directory is read-only product code; the configured data root is outside it.
2. Validate the complete config and schema version. Require a unique instance ID, absolute dedicated data/database/token/workspace paths, explicit loopback host/port, explicit Director/integration modes and inheritProcessEnvironment=false.
3. Build the trusted protected-root inventory independently of untrusted config. It includes the current legacy runtime's exact DB/token files, active runtime roots, application installation roots and any other configured instances.
4. Inspect existing path components through Windows handles. Reject reparse points, remote volumes, hard-link identity collisions, overlap/aliasing and unsupported filesystem behavior. Reserve the loopback port and instance lock without starting application modules.
5. Discover acquisition journals under the exact configured journal roots. Verify each root File ID, canonical journal filename, journal File ID, transaction EA, full parse/hash chain and writer state. An active writer, corrupt/torn journal, missing root, changed identity or duplicate transaction ID is a readiness blocker. Do not ignore a malformed candidate.

### Phase B — acquisition and store initialization

1. Open a durable acquisition journal under its pinned root and flush BEGIN.
2. For every path component, flush CREATE_INTENT before atomic FILE_CREATE with transaction/nonce EA. Record the handle-derived File ID as CREATE_CREATED; record collisions as CREATE_COLLISION. Retain verified parent/target handles; never fall back to path-only cleanup.
3. Create the DataRoot, database file, token target and independent Workspace roots. Verify every target belongs to this transaction, has the recorded File ID and expected type, and is disjoint from protected roots before initializing contents.
4. Initialize the database in the acquisition-safe mode (journal_mode=MEMORY, synchronous=FULL). Apply the base application schema and each Archive/Chronicle, Nexus and Director schema module through the migration coordinator using each module's documented transaction boundary. Do not nest transactions: the current Nexus SQLite Queue owns its own BEGIN IMMEDIATE/COMMIT boundary. The acquisition remains uncommitted until every module succeeds and the complete schema is validated. Validate required tables/indexes/triggers, foreign keys and integrity_check.
5. Close and flush the database, reopen it read-only and verify the schema version, integrity and the expected reopened DELETE journal mode. There must be no unexpected SQLite sidecars before the readiness record.
6. Provision a new per-install authentication secret only into the configured local secret provider. The raw secret must not appear in argv, environment variables, logs, journal records, crash reports, UI or worker capabilities. Read it back through the same provider and compare its derived verifier in constant time. Persist only non-secret hashes/identifiers in readiness evidence.
7. Write a database readiness marker binding the instance/transaction ID, schema version, DataRoot/DB/token/Workspace identities and secret verifier hash. Close, flush and reopen the database to verify the marker and all readiness evidence.
8. Flush RUNTIME_READY with the exact identities and verification evidence. Then flush COMMIT. A journaled-runtime lease-only COMMIT is not accepted as proof of this phase; the consumer must inspect the explicit RUNTIME_READY evidence.

Before COMMIT, a failed acquisition can be rolled back only through the transaction's reverse-order, handle-relative, File-ID + EA-bound recovery plan. Existing collisions are preserved. If any observation, journal append, flush, parent identity or deletion outcome is uncertain, preserve the objects and mark recovery blocked; never guess-delete.

After COMMIT, the DB/token/DataRoot/Workspace set is preserved. A subsequent listener/Director failure is a failed process start, not permission to delete or recreate committed user data. Report the failure and use a later controlled restart/recovery path.

### Phase C — process composition and HUB_READY

1. Release or retain OS guard handles according to the final Host lease contract; open the committed DB using the exact validated paths and set journal_mode=WAL, synchronous=FULL, foreign_keys=ON, and a bounded busy timeout.
2. Recheck DB schema version and integrity. Migrations after initial acquisition use a separate versioned migration transaction and restore point; they are not silently mixed into acquisition recovery.
3. Construct the repositories and application services using injected DB, token-verifier, workspace, event, policy and adapter ports. No module independently derives a file path.
4. Bind the HTTP server to the explicit loopback address. Port 0 is test-only; production/development use a reserved explicit port. If bind fails, close what has been opened and preserve committed stores.
5. Start The Director only after the listener is bound and storage is ready. It may read/poll local Nexus and update heartbeat/cursor state; its initial task-dispatch mode is disabled. Observe a successful idle heartbeat and zero unresolved startup errors.
6. Emit HUB_READY only after config, DB, token verification, listener and Director health checks have passed. Keep worker/model/browser/tunnel integrations disabled unless the user separately configures and authorizes them.

The readiness endpoint returns bounded metadata only: instance ID, app/schema version, readiness state, listener state, database integrity/WAL mode, Director state/cursor, integration modes and recovery-blocker count. It must not return raw paths, tokens, token hashes, browser/session state, private project names or local profile contents. A diagnostic owner-only view may expose sanitized details under explicit local authorization.

## 4. Shutdown and crash recovery

Normal shutdown order:

1. Set process state to DRAINING and reject new task/worker dispatch.
2. Stop external worker admission; no new Forge execution is started during drain.
3. Stop The Director and wait for its current local transaction/tick to settle.
4. Close the loopback listener and finish/abort in-flight HTTP requests according to bounded shutdown policy.
5. Checkpoint SQLite WAL, verify checkpoint result, close the DB and flush required store handles.
6. Close the token provider and release the remaining filesystem/listener/instance-lock handles.
7. Keep local profile, database, token provider contents, workspaces and journals. Data deletion is never part of ordinary shutdown.

After process death, the next startup first discovers and validates journals before creating new targets. Pending transactions are observed using the exact parent/File ID/EA identity checks. No automatic recovery apply is enabled in the first production cut: the process reports each deterministic rollback/preserve plan and blocks only the affected instance until the reviewed recovery path is active. Terminal RECOVERY_COMPLETE records are recognized idempotently and are not replayed. A committed transaction is preserved, including when death happened after COMMIT but before HUB_READY.

Journal archive is a separate manual operation. No automatic journal archive, rename, compaction, source deletion or purge is part of startup or shutdown.

## 5. Worker and integration boundaries

- Initial installation and local demo mode run without model accounts, GitHub credentials, a cloud service or third-party API keys.
- Model calls are sent only through Meridian (Model Gateway), using a task-scoped context packet; local profile, secrets, browser profiles and unrelated project data are excluded.
- WebPilot owns browser sessions in the Personal Local Layer. Cookies/session storage are device-bound; they are never committed, copied to a public issue or synced as ordinary profile data.
- Forge workers receive short-lived workspace-scoped capabilities, never the Hub owner token. A worker cannot access the full profile, vault, other workspaces or arbitrary shell unless a separately reviewed capability allows the exact operation.
- PSEC is a process-isolation mechanism, not permission to dispatch work. Production OpenHands dispatch, approval decisions, automatic resume and external side effects remain independently gated.
- Tunnel/Conduit is an optional bridge, not a startup dependency. Loss of Tunnel must not stop local Hub functions.
- A login-required provider is shown as an integration-specific NOT_CONNECTED state; it must not block first-run installation or local mode.

## 6. Failure matrix

| Failure boundary | Required behavior |
|---|---|
| Config/schema/path validation | Stop before any DB/token/listener/integration side effect. |
| Journal discovery ambiguous or corrupt | Preserve all evidence; block acquisition/recovery for that root. |
| Pre-COMMIT create/schema/token/readback fault | Apply only exact proven owned-object rollback; otherwise preserve and mark blocked. |
| RUNTIME_READY flushed, COMMIT absent | Transaction is pending; verify every identity and roll back only via the journal recovery plan. |
| COMMIT durable, listener bind fails | Preserve the committed stores; close process resources; report START_FAILED_AFTER_COMMIT. |
| Director idle start/heartbeat fails | Stop listener/Director safely, close DB; preserve stores; report failed readiness. |
| Worker/integration fails | Keep Hub local control plane available when safe; mark that adapter unavailable. Never roll back the user's data. |
| Shutdown checkpoint fails | Preserve DB/WAL and evidence; do not delete, overwrite or claim clean shutdown. |

## 7. Owner-visible readiness and acceptance gates

A readiness record is a structured result with explicit components, not a green icon alone. At minimum the owner can inspect:

- Product version, package/source version and instance ID.
- Current phase (VALIDATING, RECOVERING, ACQUIRING, RUNTIME_READY, STARTING, HUB_READY, DRAINING, FAILED).
- Config/schema and application DB migration versions.
- Database integrity, WAL mode, checkpoint/close state.
- Token provider state (AVAILABLE, NOT_CONFIGURED, LOCKED, ERROR) without exposing secret values.
- Listener address/port and bound status.
- The Director lifecycle, last heartbeat, cursor and last error.
- Worker and integration modes; explicit indication that dispatch is disabled.
- Recovery candidates, blockers and exact safe next action without auto-applying it.

Production integration is not accepted until the negative config/readiness/archive tests, process crash/restart fixture, actual server-schema + WAL + Director lifecycle tests, data-root separation, restore/rollback drill, Node 22/24 regression, and independent review of the production Host changes pass. The legacy runtime's actual DB/token must not be used as a fixture. The real production switch requires a separately reviewed change and the existing owner authorization gate.

## 8. Implementation sequencing

1. Finish pure archive-preflight evidence evaluation (no filesystem mutation), including explicit journal transaction-EA verification and both pre-copy and post-copy evidence checks.
2. Complete the disposable process-level composition: use actual legacy schema modules only against a fresh synthetic DB; initialize WAL and an idle Director; prove start/stop and recovery-terminal reconciliation.
3. Extract the application schema and service construction into import-side-effect-free public modules with injected dependencies. The legacy server.js remains untouched until parity tests pass.
4. Implement a new isolated launcher against a new Personal Local Layer, never by repointing the existing legacy shortcut or reusing its DB/token/profile.
5. Migrate only after a fully backed-up, verified rehearsal; keep old runtime and data untouched until new install, rollback and restore gates pass.

This proposal intentionally does not authorize or implement production bootstrap integration, automatic recovery/resume, approval enforcement, OpenHands dispatch, external publication or secret migration.
