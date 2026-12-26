# Upstream Adoption Register v1

**Status:** Research register; no upstream code copied or added as a product dependency in this revision.

**Review date:** 2026-12-18
**Product boundary:** Generic, redistributable components may enter the public Product Core only after source, license, dependency, execution and update provenance review. Private project data and machine-specific plugins remain in the Personal Local Layer.

## Decision summary

| Candidate | Exact candidate | License / distribution evidence | Hub fit | Current decision |
|---|---|---|---|---|
| Fastify | fastify/fastify v5.12.10, commit b6effe0d948fc048c6e24fb98e9c3be5655e73e8 | MIT in tagged package manifest | New HTTP/runtime composition, route schemas and encapsulated plugin modules | **Preferred HTTP framework candidate; prototype before adoption.** |
| Playwright | microsoft/playwright v1.66.1, commit 4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd; package playwright-core v1.66.1 | Apache-2.0 in both published package manifests | Optional WebPilot browser engine/automation adapter | **Optional adapter only; do not make a core dependency or replace accepted WebPilot behavior.** |
| Tauri | tauri-apps/tauri v2.13.1, commit e8a798648533627cda58889c09ec970a47e56dc8 | Root SPDX manifest declares Apache-2.0 and MIT | Future native desktop shell for the installed public application | **Packaging candidate; defer until a real Node runtime is runnable and shell/sidecar capability model is tested.** |
| Electron | electron/electron v45.8.2, commit 829b69e8cb3579771a0412e5ba35f46aabc55de8 | MIT in repository package manifest and root LICENSE | Alternative desktop shell with direct Node integration | **Fallback packaging candidate; higher footprint and bundled Chromium/Node trade-off require measurement.** |
| MCP TypeScript SDK | modelcontextprotocol/typescript-sdk v2.6.0, commit fae78de4b96fac9a5999e8dbbaf089750e60461f; package @modelcontextprotocol/server v2.6.0 | Per-package manifest says Apache-2.0; repository LICENSE states a mixed MIT/Apache-2.0 relicensing transition | Future Conduit/MCP server/client integration | **Hold. Use an exact published package only after package-level source/notice and dependency provenance review; do not vendor repository source wholesale.** |

Release commits above are recorded as immutable candidate references, not an endorsement of current security status. Before integration, re-fetch the exact tag/release, compare its commit, review release notes/security advisories and run a dependency/license inventory against the exact lockfile selected for the Hub.

## 1. Fastify — preferred HTTP runtime candidate

- Upstream: https://github.com/fastify/fastify
- Release: v5.12.10, published 2026-12-18.
- Exact commit: b6effe0d948fc048c6e24fb98e9c3be5655e73e8.
- Tagged package manifest: package name fastify, version 5.12.10, CommonJS entry, MIT license. The supported runtime floor in the Fastify 5 line is Node.js 20+.
- The release notes identify v5.12.10 as a security release fixing GHSA-7qrp-hgc9-5878 / CVE-2026-154395. A dependency pin must include this patched release or a later reviewed fix, never an older 5.x baseline.
- The tagged package lists 15 direct runtime dependencies, including Avvio, Find My Way, Pino, Fast JSON Stringify and the Fastify AJV compiler. This is a material maintenance/dependency cost; review their locked transitive closure and licenses, not just Fastify's own MIT grant.
- Fit: our legacy server is a hand-composed HTTP handler, while the public runtime needs a stable route/adapter composition boundary. Fastify's register/plugin model provides scoped encapsulation for routes, decorations and helpers. That could become the generic plugin boundary and reduce custom HTTP lifecycle code.
- Proposed integration point: a new public apps/hub-runtime server factory with injected Archive, Chronicle, Nexus, Director, policy, Workspace and auth ports. Route plugins must receive only the dependencies/capabilities explicitly passed to them. No plugin may derive a DB path, read the vault, start The Director or dispatch workers during import.
- Cost/risk: converting legacy routes requires explicit request/response parity tests; Fastify schemas/serialization may change edge behavior; additional runtime dependencies increase package/audit work. Do not wrap the old server wholesale and assume its path/token/seed side effects are safe.
- Acceptance before adoption: clean-checkout Node22/24 runtime smoke, route parity for the required read-only routes, plugin-scope isolation tests, request body/response limits, no wildcard bind, no unauthenticated write route, and a lockfile dependency/license/security report.

## 2. Playwright — optional WebPilot engine, not the Hub core

- Upstream: https://github.com/microsoft/playwright
- Release: v1.66.1, published 2026-12-18.
- Exact commit: 4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd.
- The distributable packages playwright and playwright-core are both version 1.66.1 and declare Apache-2.0. Their package manifests require Node.js >=20. playwright depends on playwright-core at the exact matching version.
- Playwright supports launchPersistentContext(userDataDir), which stores browser session data such as cookies and localStorage in the selected user-data directory. Its API notes that two concurrent browser instances cannot use the same user-data directory.
- Fit: a candidate browser engine for a future WebPilot adapter, especially for deterministic cross-browser workflows and explicit per-profile session storage. This is useful only where it fills a measured gap against the current Edge/Profile Host implementation.
- Cost/risk: browser engine binaries add significant disk/update weight; persistent profile ownership and lock lifecycle must remain inside WebPilot's private Personal Local Layer. A profile must be assigned to exactly one active process. The Hub must not package or sync browser cookies/session files as ordinary profile data.
- Decision: keep WebPilot's accepted Pilot Alpha implementation and Edge session ownership. Do not replace it or make Playwright a mandatory dependency. A future adapter may be optional and independently installable behind the existing browser/session contracts.

## 3. Tauri — preferred lightweight desktop-shell candidate, subject to a build proof

- Upstream: https://github.com/tauri-apps/tauri
- Candidate release: Tauri v2.13.1, published in December 2026.
- Exact commit: e8a798648533627cda58889c09ec970a47e56dc8.
- The repository SPDX manifest declares both Apache-2.0 and MIT. The release's crate manifest reports tauri 2.13.1. Tauri's v2.12 release notes raised the Windows minimum supported Rust version to 1.90 and dropped official Windows 7 support.
- Fit: a smaller native shell around the public Command Deck UI. It can provide a Windows installable application while keeping the frontend web-based. A separately managed local runtime can remain the data/control plane.
- Cost/risk: Rust/MSVC build tooling, WebView2, native capability policy and sidecar lifecycle add build and support complexity. If the Node Hub runtime remains a separate sidecar, the installer must version and hash both artifacts, supervise shutdown/restart and preserve the Personal Local Layer on update/rollback. Tauri must not gain arbitrary shell/filesystem capabilities merely because it hosts the UI.
- Decision: retain as the leading desktop-shell candidate, not an adopted dependency. First produce a clean Node runtime and an injected localhost API. Then benchmark packaged install size, cold startup, idle RAM, update/rollback and sidecar lifecycle against Electron.

## 4. Electron — practical but heavier desktop-shell fallback

- Upstream: https://github.com/electron/electron
- Release: v45.8.2, published 2026-12-18.
- Exact commit: 829b69e8cb3579771a0412e5ba35f46aabc55de8 (resolved from the annotated v45.8.2 tag).
- The repository package manifest and root license are MIT. The release notes identify its bundled Chromium version as 156.0.8078.159.
- Fit: direct Node runtime integration is attractive because the Hub's existing core, packages and SQLite adapter are Node-based. It can avoid the initial Rust sidecar bridge.
- Cost/risk: the distributable bundles Chromium and Electron's Node runtime, raising installer/patch size and attack surface. Electron app security depends on a carefully constrained renderer/main/preload boundary, context isolation, sandboxing, navigation restrictions and narrow IPC. Electron's embedded Node version must be checked before using built-in SQLite or native modules; do not assume it matches the system Node version.
- Decision: keep as fallback. No Electron install or dependency was added. Compare it with Tauri on the same Command Deck UI/runtime before selecting a desktop shell.

## 5. MCP TypeScript SDK — hold for package-level provenance

- Upstream: https://github.com/modelcontextprotocol/typescript-sdk
- Candidate release: v2.6.0, published 2026-12-17.
- Exact commit: fae78de4b96fac9a5999e8dbbaf089750e60461f.
- The repository root package is marked private and version 2.0.0-alpha.0 on the candidate tag; do not consume it as if it were the public distributable SDK.
- The release contains separately versioned packages. The inspected @modelcontextprotocol/server package is v2.6.0, declares Apache-2.0 and Node.js >=20. The repository-level LICENSE explicitly says the project is transitioning from MIT to Apache-2.0: contributions without re-licensing consent remain under their original MIT grant; new code/spec contributions are Apache-2.0 and docs (other than specifications) are CC-BY-4.0.
- Fit: future Conduit integration may use the official server/client package rather than reimplementing MCP transport. The local Hub already talks to an existing MCP Gateway, so this is not a prerequisite for the runtime/schema work in progress.
- Risk: repository-level source cannot be treated as wholly Apache-2.0. Package-level distribution, the code actually included in the tagged build, NOTICE/license files and the full dependency closure must be verified before any vendoring or redistribution.
- Decision: do not copy source or add the SDK at this stage. Reassess the exact published package when the Conduit milestone begins; prefer a pinned package dependency over source vendoring if its license and runtime behavior are accepted.

## 6. Existing implementation choices to preserve

- The Command Deck proof is native DOM/ES modules and has no framework dependency. Keep it until measurements show a real need for React/Vue/Svelte; the UI is not a framework-selection blocker.
- The new Hub Storage Schema package is dependency-free and accepts an injected SQLite-compatible handle. Do not couple schema migrations to Fastify, Electron or Tauri.
- The public runtime should use a Host-owned storage adapter and a separately versioned Nexus Queue package. Avoid loading app state in route-module imports.
- The Personal Local Layer remains outside the application install root and public Git checkout. Browser profiles, tokens, private plugins and project records never belong in the public package or desktop installer.
- Node's built-in node:sqlite is used only by the current conformance tests/host prototype. Node.js v24.15.0 moved it to Stability 1.2 (Release candidate); the Node 22 line still reports active development. Production storage remains an injected interface until the supported Node/runtime compatibility policy and restore/upgrade behavior are separately accepted.

## 7. Next adoption experiments

1. Build an isolated Fastify proof in a new public runtime app: one health route, one read-only synthetic Overview route, one versioned plugin, injected DB/store ports, loopback-only bind and close/drain. Do not move legacy routes or access live Hub data.
2. Run the exact same synthetic API/DOM acceptance checks against the current raw Node server and Fastify adapter to measure complexity, startup, idle RAM, response correctness and route/plugin isolation.
3. Before any Fastify dependency is committed, generate a clean npm lockfile, inspect the complete dependency/license tree, run npm audit and pin the resolved integrity hashes.
4. Defer the desktop shell choice until the Node runtime works. Then build equal Tauri/Electron packages from the same public UI with minimal permissions and compare install size, cold startup, idle RAM, updater rollback and private data-root preservation.
5. Revisit Playwright only for a demonstrated WebPilot feature gap, keeping browser session state inside the private profile manager.
6. Revisit the MCP SDK only at the Conduit milestone with per-package and transitive licensing evidence.

No upstream code was copied, installed or added to product dependencies during this research pass.
