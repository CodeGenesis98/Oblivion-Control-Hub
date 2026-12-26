# Native Desktop Application Architecture v1

**Status:** required product direction; not implemented.
**Product target:** a locally installed Windows desktop application. A browser tab, localhost website, PWA or app-mode browser window is not the final product.

## 1. Product outcome

Oblivion Control Hub must launch, operate, recover and close as a desktop application owned by the local installation. The Owner should not need to open a general-purpose browser or remember a loopback URL to use the Hub.

The desktop application is the user-facing shell. The local Hub Host, Director, Nexus, Meridian, storage, policy services and selected local providers remain separate supervised components with typed interfaces and explicit lifecycles.

## 2. Required composition

1. **Desktop Shell:** native installable application, window lifecycle, OS integration and secure renderer boundary.
2. **Command Deck UI:** the existing product UI, packaged as a local renderer inside the desktop shell. It must not depend on a hosted site, CDN, remote fonts or network availability.
3. **Local Host Supervisor:** starts or attaches to exactly one authorized Primary Host instance, observes health/readiness, handles graceful shutdown and recovers only through the approved Host runner. It must never create a second competing Host.
4. **Hub Host:** owner authentication, local API, Conversations, Nexus, storage, Meridian and other backend services. The default listener remains loopback-only and uses the configured installation endpoint; a network restart must not silently change the product endpoint.
5. **Personal Local Layer:** a separate, persistent user-data root containing projects, profile, databases, credentials, vault associations, browser identities/sessions, local extensions, backups and recovery state. Updating or reinstalling the application must not overwrite this root.
6. **Provider adapters:** browser, model, participant, credential and tool providers remain replaceable and cannot bypass Hub authorization or Aegis.

## 3. Native shell decision — Tauri versus Electron

Do not select a shell based solely on a visual demo or package size. Build the same minimal vertical slice in each viable candidate and compare:

- cold start, warm start, idle memory, peak memory during two concurrent Hub tasks, CPU and renderer responsiveness;
- Windows 10/11 compatibility, WebView2 availability/recovery and offline startup;
- integration with the existing Node.js Host and supervised sidecar processes;
- IPC/message validation, origin isolation, local API authentication and filesystem boundary;
- native window/menu/notification/file-picker behavior, keyboard accessibility and RTL/LTR rendering;
- installer size, signing requirements, updates, rollback, migration and clean uninstall that preserves Personal Local Layer data;
- maintenance burden, license, ecosystem maturity and reproducible CI/build tooling.

Tauri 2 and Electron are the initial candidates. A small proof of concept must start the real local Host, render the Command Deck without a browser tab, perform authenticated local API calls, close/reopen cleanly and preserve data. Record measured evidence and the decision before committing to one shell. Do not migrate the entire UI stack merely to obtain glass effects.

## 4. Host and application lifecycle

The desktop shell must use an explicit state machine:

STOPPED -> STARTING -> HOST_READY -> UI_READY -> ACTIVE

with controlled paths for OWNER_AUTH_REQUIRED, HOST_UNAVAILABLE, RECOVERY_REQUIRED, SHUTTING_DOWN, FAILED and UPDATE_PENDING.

- Acquire one installation-scoped singleton before starting a Host. If the Host is already healthy, attach to it rather than starting another.
- Show a useful local diagnostic if the configured listener is occupied or unhealthy; never silently select a random port or point the UI at a different Host.
- Do not restart a healthy Secure MCP Tunnel, Gateway or other independently supervised service as a side effect of opening the desktop window.
- On orderly exit, stop accepting new work, persist Hub-owned state, wait for or explicitly cancel active operations according to policy, checkpoint storage and shut down only processes owned by the app supervisor.
- A crash or forced termination must leave durable task, queue, checkpoint, audit and recovery state consistent. The next launch must run recovery checks before enabling writes.
- UI closure must not silently cancel a durable task or kill an independently owned service.
- Keep local APIs loopback-only; do not expose the Host listener to the LAN.

## 5. Packaging, installation and updates

A production desktop package must provide:

- a signed, reproducible Windows installer and a stable application identity/icon;
- clean first-run setup, Owner authentication and creation/validation of an independent Personal Local Layer;
- install location for program files separated from the user-data root;
- upgrade without data-root replacement, schema downgrade or credential loss;
- explicit backup/restore and rollback behavior for both application version and compatible data migrations;
- a clean uninstall flow that removes program files while preserving user data unless the Owner explicitly chooses otherwise;
- offline launch and useful status when optional cloud/model providers are unavailable;
- CI coverage for supported Node.js versions and Windows packaging smoke tests.

Do not claim installability because a dev server or app-mode browser window can display the UI.

## 6. UI and visual-system sequence

The current Command Deck HTML/JavaScript prototype is a navigation and interaction proof only. It is not the final desktop shell.

**Sequence is mandatory:**

1. Complete the native desktop shell and the supervised Host lifecycle.
2. Package the full Command Deck navigation and real Hub workflows inside that shell.
3. Validate startup, sign-in, offline behavior, restart recovery, accessibility, RTL/LTR, scaling and resource use.
4. Only then apply the Owner-selected visual system and motion behavior.

The selected visual direction is a restrained premium dark Glassmorphism language:

- deep obsidian/navy surfaces and a subdued ambient background;
- restrained violet/cyan highlights, not a bright gradient wash or excessive neon;
- frosted/translucent glass only for app chrome, navigation, global status strip and selected summary/panel surfaces;
- predominantly opaque, high-contrast surfaces for task boards, tables, Local Message Bus payloads, logs, diffs, audit, security/approval details, forms and editable controls;
- thin cool surface edges and controlled depth; no decorative card sprawl;
- Persian RTL navigation mirrors to the right, English LTR mirrors to the left, using logical layout properties;
- no runtime CDN, remote fonts or hosted icon dependencies.

Two independent transitions are required: the outgoing page exits before the next page enters, and the active navigation marker glides independently. Keep motion restrained (approximately 130–150 ms exit followed by 160–190 ms entrance), cancel stale transitions on rapid navigation and respect reduced-motion settings. Never animate dense data or cryptographic identifiers.

The design must be implemented against the actual native shell and real product pages, not as a standalone browser theme exercise.

## 7. Acceptance gates

The desktop application is accepted only when:

1. A clean Windows machine can install and launch it without a browser tab or development server.
2. The app starts or safely attaches to one Host, confirms readiness and fails visibly when startup is blocked.
3. Owner authentication and local API calls work inside the desktop boundary.
4. The UI can use local Hub services with network access disabled.
5. Two independent tasks can be observed without cross-session or workspace leakage.
6. App close/reopen and forced-crash tests preserve database integrity, Nexus state, Conversations, Chronicle and audit.
7. Upgrade, rollback and uninstall preserve the Personal Local Layer.
8. The chosen native shell has documented benchmark, compatibility, license and maintenance evidence.
9. Only after the native shell gates pass, visual acceptance covers the selected dark-glass direction, transitions, reduced motion, RTL/LTR, keyboard, contrast and Windows 100/125/150/200% scaling.

A browser preview, passing UI unit test or architecture document does not satisfy these gates.
