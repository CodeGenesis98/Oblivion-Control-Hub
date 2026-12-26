# Atlas Workspace Catalog v1 â€” Contract (backend slice)

Status: public contract; Host implementation and packaged UI are not included in this promotion. Installation-specific workspace paths and project metadata remain in the Personal Local Layer.
This is a safe, read-only catalog of already-approved roots â€” not a file browser.

## Authority and source of truth

- The only accepted roots are the trusted Windows lease descriptors produced by
  RuntimeConfig + the Windows Runtime Lease (`lease.report.canonicalPaths.workspaceRoots`).
  RuntimeConfig already enforces 1â€“20 `workspaceRoots`, no overlap with protected roots
  or each other; the lease pins handles and rejects reparse paths.
- `startWindowsLocalHost` passes `config.instanceId` and those lease descriptors into
  `createLocalHostServer`. The lease is preserved for the Host lifetime.
- No raw path, cwd, or any renderer/request input is ever accepted as a workspace root.
  A missing/invalid lease fails Host startup exactly as before; there is no fallback
  to unverified paths.

## Identity

- Workspace ID is derived deterministically per Host start:
  `ws_` + full SHA-256 hex of `instanceId + "\0" + fileIdentity` (UTF-8).
- The ID is a stable identifier for a given instance + directory identity. It is an
  identifier only, never a credential, and reveals nothing about the root path.

## Service (`apps/hub-runtime/atlas-workspaces.cjs`)

In-memory `Map` built from lease descriptors on every Host start. No SQLite table,
migration, Personal Local Layer path record, folder creation, rename/delete, write
capability, or Git process exists in this milestone.

Descriptor validation (fail closed, no partial catalog):

- instanceId required (`WORKSPACE_INSTANCE_ID_REQUIRED`).
- 1..20 descriptors (`WORKSPACE_ROOTS_INVALID`).
- Each descriptor must carry string `inputPath`, `canonicalPath`, `fileIdentity`
  (â‰¤1024 chars, no control characters), optional string `volumeSerial`/`fileId`,
  optional boolean `created`, and `isDirectory === true`
  (`WORKSPACE_DESCRIPTOR_INVALID` / `WORKSPACE_ROOT_NOT_DIRECTORY`).
- `inputPath` basename must be a usable name (not a bare drive/volume root).
- Duplicate `fileIdentity`, duplicate canonical path, or duplicate derived ID is
  rejected (`WORKSPACE_DESCRIPTOR_DUPLICATE`).

Public view â€” `listWorkspaces()` returns only:

```json
{ "id": "ws_<64 hex>", "name": "<basename of trusted inputPath>", "status": "AVAILABLE", "source": "RUNTIME_CONFIG" }
```

`inputPath`, `canonicalPath`, `fileIdentity`, `volumeSerial`, and `fileId` never
appear in responses, logs, notices, or errors.

Internal resolver â€” `resolveWorkspaceRoot(workspaceId)` returns the registered
`canonicalPath` to backend modules only. Unknown IDs fail closed with
`WORKSPACE_NOT_REGISTERED` (404). The resolver is **not** exposed over HTTP.

Unconfigured catalog: test compositions without roots get an explicitly
unconfigured service (`configured: false`); listing throws `NOT_CONFIGURED` (503)
and resolving always fails closed. Production startup via the Windows lease always
requires 1â€“20 valid roots.

## HTTP API

- `GET /api/v1/workspaces` (Local Host only, owner-authenticated `preHandler`):
  returns `{ "items": [sanitized workspace objects] }`.
- Missing/unconfigured service â†’ `503 { "error": "NOT_CONFIGURED" }`.
- Unauthenticated â†’ `401` (existing owner-auth behaviour unchanged).
- No POST/PUT/DELETE endpoint exists. The read-only Demo does not publish the route.
- Existing same-origin rules, rate limits, `no-store` headers, and error conventions
  are preserved.

## Explicit non-goals (v1)

- No persistence of root paths (no DB schema/migration, no Personal Local Layer record).
- No file browsing, directory listing, file picker, rename/delete, or write capability.
- No Git/local/remote repository status and no GitHub adapter (next milestone, bound
  to Atlas workspace IDs only).
- No UI changes in this backend slice (Projects/Atlas view follows after review).

## Tests

- `apps/hub-runtime/test/atlas-workspaces.test.cjs` â€” deterministic ID derivation,
  identity/instance sensitivity, malformed/non-directory/duplicate rejection,
  unknown-ID denial, and public-view path/identity redaction.
- `apps/hub-runtime/test/host.test.cjs` â€” `GET /api/v1/workspaces` requires owner
  auth (401 unauthenticated), returns only sanitized metadata with no raw path or
  identity in JSON, 503 when unconfigured, no per-workspace HTTP route, and no
  workspace data in read-only Demo.
