# Command Deck â€” local prototype

**Status: local-only UI prototype with an opt-in read-only host sidecar; not a released product or the production Hub service.**

This prototype is a dependency-free browser UI using native ES modules and DOM APIs. Its default Demo mode uses synthetic mock data and makes no network requests. An opt-in Host mode, started as a separate read-only sidecar, serves the same UI over a fixed local asset allowlist and reads a configured SQLite database snapshot or database path. It does not connect to a model provider, browser profile or tunnel.

## Run

Requires Node.js 22 or newer.

```powershell
npm test
npm start
```

Open the loopback URL printed by the server (default `http://127.0.0.1:4173`).

Demo states:
- `/?demo=normal` â€” representative overview, task list and approval.
- `/?demo=empty` â€” empty task and approval collections.
- `/?demo=error` â€” simulated API failure and retry.

## Security and scope

- No runtime dependencies and no package install step.
- No `innerHTML`, `insertAdjacentHTML`, dynamic HTML templates, inline script, or remote assets.
- Untrusted text is placed through `textContent`; IDs are validated before they can be used as action targets.
- State labels and CSS classes come only from static allowlists. Unknown values render as neutral text.
- Demo-mode approval buttons update only the in-memory fixture. They do not approve or dispatch any real operation. Host mode has no approval decision controls; approval details are withheld.
- The dev server binds only to loopback, serves only HTML/CSS/JavaScript module files, and accepts only GET/HEAD.

This is not a security certification or the final Command Deck architecture. It is a local integration proof for safe rendering, keyboard access, read-only data access and host/session boundaries. The browser has no private token, tunnel, shutdown, Windows/PSEC or filesystem API.


## Read-only legacy mapping proof

`src/read-only-adapter.js` remains a pure, independently tested mapping layer around an injected host transport. It exposes only `getOverview`, `listTasks`, `listParticipants`, `listEvents` and `listApprovals`; it does not construct URLs, call `fetch`, read credentials or receive a bearer token. The separate `src/host-bridge.mjs` sidecar is the current browser-facing Host-mode proof and uses its own fixed SQL mapper.

Current legacy-source compatibility is deliberately partial:
- Overview counts, bounded task records and a finite participant status/kind map can be translated to the v1 envelope.
- The old task endpoint is capped at 200 and has no cursor. More than 100 records returns an explicit unavailable error rather than a falsely complete page.
- The old HTTP event feed has no stable v1 cursor. The host sidecar does not use it; it queries the SQLite `events.id` sequence directly and emits HMAC-bound high-water cursors.
- The old approval table has raw `parameters` but no immutable revision, payload hash, policy version or expiry. Approval records are not exposed through v1 and no decision method exists.
- The approval count used by Overview is a scalar only; raw approval parameters are never returned to the browser.

The pure mapper is tested against synthetic legacy-shaped fixtures and the v1 JSON Schema. It is not a trusted transport. The separate host sidecar below performs direct fixed SQL reads against a database path supplied at process startup; it does not call the legacy HTTP endpoints or run the original Hub server.


## Disposable database mapping check

$env:COMMAND_DECK_DISPOSABLE_DB = '<PATH_TO_DISPOSABLE_DB_FILE>'

Run it with a disposable snapshot:

```powershell
$env:COMMAND_DECK_DISPOSABLE_DB = '<PATH_TO_DISPOSABLE_DB_FILE>'
npm test
```

Without the environment variable, that single test is skipped. Use a disposable synthetic snapshot only. The test verifies read-only database mapping and rejects a write attempt; it must not use a live Personal Local Layer database. This remains a database mapping test; the host sidecar HTTP/session behavior is covered separately below.


## Opt-in read-only host bridge proof

$env:OBLIVION_HUB_DB = '<PATH_TO_DISPOSABLE_DB_FILE>'

$env:OBLIVION_HUB_DB = '<PATH_TO_DISPOSABLE_DB_FILE>'
- The process opens the SQLite database with `readOnly: true` and `PRAGMA query_only=ON`. It performs fixed, parameterized SELECT queries only.
- It binds to `127.0.0.1`, serves the Command Deck UI from a fixed static-asset allowlist, and exposes only fixed GET data routes. It does not expose a generic SQL/query, URL, path, HTTP method or upstream forwarding interface.
- A short-lived random session is issued in an `HttpOnly; SameSite=Strict` cookie. The cookie is not available to JavaScript. No Hub bearer token, API key or credential is read or sent to the browser. The process stores only the session hash in memory; process restart revokes all sessions.
- HMAC-authenticated high-water cursors provide bounded pagination for tasks, participants and events. Cursor expiry is five minutes.
- Overview includes only an aggregate pending-approval count. Approval details deliberately return `UNAVAILABLE` until the legacy model has immutable revision/payload/policy/expiry binding and a redacted preview.
- No CORS allowance is emitted. CSP restricts browser connections to the same origin. This is a same-user local desktop boundary, not a multi-user server or a defense against another process already running as the same Windows account.

For development and manual smoke checks, use a disposable synthetic database snapshot only. Never point the bridge at a live Personal Local Layer database. The sidecar remains a prototype, not a supervised installed service:

```powershell
$env:OBLIVION_HUB_DB = '<PATH_TO_DISPOSABLE_DB_FILE>'
npm run start:host
```

Open the loopback origin printed by the supervisor. The Command Deck UI loads in read-only Host mode; Overview, Tasks, Participants and Events are visible, while approval details remain withheld and no decision controls are exposed.

`npm run start:host` now launches a foreground supervisor and a separate fixed child process for `src/host-bridge.mjs`. The supervisor uses the current Node executable, an explicit bridge entry point, `shell: false`, and a minimal child environment containing only the database path, loopback bind and port (plus required Windows runtime variables when present). No secret or ambient `NODE_OPTIONS` is forwarded.

While the supervisor is running, its terminal accepts only these local commands:
- `status` or `health` â€” show child PID, loopback address, port and read-only mode.
- `restart` â€” gracefully stop the current child, revoke its sessions and start a fresh child.
- `stop` â€” close the child database/listener, revoke sessions and exit the supervisor. Ctrl+C follows the same cleanup path.

An unexpected child exit gets at most two automatic restart attempts in a 60-second window. After that, the supervisor remains `FAILED` until an explicit manual `restart`. It never exposes lifecycle commands over HTTP or to browser JavaScript. The browser has a separate read-only `/bridge/v1/status` endpoint; the header reports Host Online, Host Unavailable or Session Expired. An expired session shows a Reopen local session action that reloads the root page to request a new short-lived cookie.

This is still an opt-in foreground developer prototype. It does not register a Windows service, Task Scheduler job, logon autorun, daemon or installed application integration. Stop the supervisor to close the listener and revoke sessions.

The integration test is opt-in:

```powershell
$env:COMMAND_DECK_DISPOSABLE_DB = '<PATH_TO_DISPOSABLE_DB_FILE>'
npm run test:host
```

The test suite opens the specified snapshot read-only and tests API v1 conformance, cursor paging/tamper rejection, session expiry/revocation, Host/Origin checks and write rejection. It does not start the production Hub server or modify the live database.
