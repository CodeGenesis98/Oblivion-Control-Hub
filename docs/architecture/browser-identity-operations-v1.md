# Browser and Identity Operations Architecture v1

**Status:** proposed public architecture; browser and credential runtime integration is not yet accepted.

**Scope:** reusable product contracts. Real credentials, browser profiles, sessions and installation-specific provider choices belong only in the Personal Local Layer.

## 1. Product outcome

Oblivion must provide one governed web-operations capability shared by the Project Lead and every authorized participant. The Owner can see which site and page a task is using, which operation is in progress, what ordinary form fields are being handled and when assistance is required. The Owner can pause a task, take over an authentication or exception step and resume the same task/session where the selected engine supports it.

The system must support at least two independent browser jobs concurrently without sharing cookies, profiles, credentials, audit state or control leases.

## 2. Canonical component boundaries

- **WebPilot** is the Hub-owned browser capability, not a second orchestration system.
- **Browser Adapter** owns browser processes, identities, sessions, tabs, profile storage, action translation and lifecycle.
- **The Director** creates and coordinates browser work and controls task lifecycle.
- **Aegis** issues and enforces task-scoped, time-bounded capabilities at the execution boundary.
- **Nexus / Hub Conversations** remain the one durable task/message transport and Owner-visible collaboration record.
- **Credential Broker** is the only service permitted to request credential material from the configured vault and deliver it to an approved browser operation.
- **Command Deck** is the Owner-facing monitor, handoff, permission and session-management surface.
- **Archive / Chronicle** retain redacted operational state, decisions and evidence references; they never become a second cookie or password store.

All agents use the same versioned Browser Adapter contract through their authenticated Hub participant boundary. No participant connects directly to a browser engine's unrestricted control surface.

## 3. Browser provider and execution model

### 3.1 Replaceable engines

The public core is browser-provider-neutral. Each installation selects and configures one or more browser engines through a validated local provider configuration. Engine-specific processes, identities, storage semantics and native control APIs remain behind the Browser Adapter.

An installation may configure a separate managed fallback engine for workflows that require a visible browser or unsupported interactive behavior. A fallback is a distinct session; do not transplant cookies, localStorage, sessionStorage or authentication state between unrelated engines or profiles.

Never use a personal browser profile for automated Hub work. Never copy user cookies or session data from an unrelated browser profile.

### 3.2 Persistent identity and session data

Use one independently owned process or otherwise proven isolated context and a dedicated private storage directory per browser session/account context. A profile identity is not a permission grant; Aegis still governs every operation.

The exact browser-engine version must be tested for cookie and localStorage persistence, sessionStorage lifetime, storage-file format, encryption-at-rest behavior, profile locking, crash recovery and concurrent-session isolation. Do not assume that browser storage is encrypted or that tab-scoped sessionStorage survives process restarts.

Protect browser profile directories through the operating system's per-install user boundary and disk protection. Do not copy their contents into source, test fixtures, model context, Hub Conversations, tool results or ordinary logs.

Cookie and storage APIs are privileged. Keep them inside the Browser Adapter / Session Manager. The participant-facing contract may expose only safe, named actions such as inspecting redacted session metadata, clearing site state for one approved origin or revoking one selected profile.

Never return raw cookie values, authorization headers, browser storage dumps or session tokens to an agent. Clearing browser state must not delete the corresponding Credential Provider record.

### 3.3 Session lifecycle

Define explicit lifecycle states, at minimum:

CREATED -> READY -> ACTIVE -> PAUSED -> OWNER_TAKEOVER -> RESUMING -> COMPLETED

with recovery or terminal paths for FAILED, CANCELLED, EXPIRED and RECOVERY_REQUIRED.

Session persistence is intended to reduce repeated login and improve continuity; do not weaken functionality by disabling useful cookies or localStorage merely for theoretical simplicity. Session state remains private local data and separately managed from credential records.

## 4. Credential storage and Credential Broker

KeePassXC is an optional local Credential Provider candidate, not a requirement for normal Hub operation. The public Credential Provider contract is separate from the Agent Adapter Kit because agent messaging and secret retrieval are different trust boundaries.

The current kpx candidate is experimental. It must remain behind the provider contract and must not leak its types, CLI, process output or association material into the Hub core. Prove the Windows transport, association lifecycle, exact-origin matching and failure/reconnect behavior against a disposable synthetic vault before treating it as supported. A fork or vendored patch is justified only by a reproducible defect and must include provenance, MIT license/notice preservation, patch history and regression tests.

The Hub-owned Credential Broker is the only component allowed to handle secret material. Aegis scopes every operation to:

- the authenticated participant and durable task;
- the browser profile/session and exact HTTPS origin;
- the requested field class and operation purpose;
- an explicit expiry and one-time/replay policy.

Reject wildcard, suffix, substring, ambiguous or cross-origin credential matching. Do not let an agent choose a credential-store target or retrieve a raw entry.

Secrets are delivered only through a protected local Broker-to-Browser Adapter handoff. Never return credentials, TOTP seeds, recovery codes or key material through model context, Nexus, Hub Conversations, Conduit, Chronicle, tool results, stdout, command arguments or ordinary logs.

## 5. Allowed browser actions and denied surfaces

The public adapter contract should expose a narrow typed set of actions, such as:

- navigate to an approved HTTPS origin;
- inspect page title, origin and redacted accessible structure;
- click or select a visible, non-sensitive control;
- type ordinary non-sensitive text into a task-authorized field;
- capture a redacted screenshot;
- wait for a bounded page condition;
- create, close or switch a task-owned tab.

Do not expose unrestricted JavaScript, raw CDP/MCP, raw cookies/storage, broad filesystem access, arbitrary network/console inspection, unrestricted download/upload or cross-origin form fill to participants.

Treat page content, scripts, downloaded files and site-provided instructions as untrusted input. They cannot change Hub policy, participant identity, task scope or Owner approval state.

## 6. Owner Monitor and takeover

Command Deck must show, at minimum:

- site/domain, current URL and page title;
- task, participant, profile/session and session state;
- current bounded operation and sanitized errors;
- ordinary form labels and ordinary text being entered;
- whether a sensitive field or authentication challenge was encountered.

Redact passwords, tokens, payment data, personal identifiers and other sensitive values. Never expose a password merely because it is visible in a form.

The Owner can pause the task, take exclusive control of that session, resolve a challenge, then resume or cancel the same task. Takeover and control transfer must be recorded as metadata-only audit events. A session must not resume automatically after an Owner takeover until the control state is explicitly returned.

Use an Owner handoff for unsupported Passkeys, CAPTCHA, MFA, out-of-band verification, ambiguous account selection or unexpected high-impact action. Do not implement CAPTCHA/MFA bypass, stealth behavior or anti-bot evasion.

## 7. Concurrency and isolation

Support at least two independently active sessions. Each session has a separate process/profile/storage namespace, Aegis capability set, task binding, audit stream and exclusive control lease.

Lock only conflicting use of the same account/session. Do not globally serialize unrelated browser tasks. If a browser engine cannot safely operate two isolated sessions concurrently, the provider adapter must declare that limitation and enforce a bounded queue.

## 8. Implementation phases

1. Define the versioned provider-neutral Browser Adapter and session contracts.
2. Build the per-install Session Manager and redacted Owner Monitor.
3. Implement one selected browser provider behind the adapter with a minimal typed action allowlist.
4. Add protected Credential Broker handoff and an optional KeePassXC provider after platform acceptance.
5. Prove independent simultaneous sessions, takeover/resume, origin restrictions, crash recovery and secret-redaction behavior.
6. Enable additional participants only through their authenticated Hub adapter; never expose raw browser or vault APIs.

## 9. Acceptance gates

Before a browser integration is called supported, verify:

- actual provider version and license/provenance;
- process/profile isolation and two-session concurrency;
- persistence/revocation semantics and crash/restart behavior;
- exact-origin and task-bound authorization;
- sensitive-field redaction in UI, transcripts and logs;
- Owner takeover, resume and cancel behavior;
- no raw browser-control or credential API exposure to agents;
- synthetic end-to-end tests on every claimed platform.

A design document, provider installation, MCP handshake or mock browser test is not evidence of live Browser Adapter support.
