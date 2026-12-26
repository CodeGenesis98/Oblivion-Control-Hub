# Credential Provider & KeePassXC Integration Architecture v1

**Status:** Approved architecture target; implementation and security acceptance are not yet complete.
**Scope:** Public, reusable Oblivion Control Hub product. Per-install Vaults, secrets, associations, browser sessions and personal configuration remain in the Personal Local Layer.
**Related architecture:** [Distribution and Personal Local Layer v1](distribution-and-personal-local-layer-v1.md), [Browser & Identity Operations v1](browser-identity-operations-v1.md), [Adapter Kit v1](../contracts/adapter-kit-v1.md).

## 1. Product decision

Credential management is a generic, optional product capability. The existing public Oblivion Control Hub repository is the canonical home for its reusable contracts, generic Broker implementation, KeePassXC integration, tests, sanitized setup documentation and CI.

Do not create a second private application implementation or a separate kpx repository merely to make this integration work. The product must be usable by a clean installation belonging to an unrelated user, with that user's own local Vault and settings.

KeePassXC is the first provider candidate, not a mandatory Hub dependency. The design must allow another local provider to be added later without changing the Hub's agent/runtime contract or core task model.

## 2. Public source and Personal Local Layer

| Public repository may contain | Personal Local Layer only |
| --- | --- |
| Provider contracts, schemas and validators | Actual KDBX databases and key files |
| Generic Credential Broker and Aegis integration | Master password, unlock state and recovery factors |
| KeePassXC provider implementation and pinned upstream patches | KeePassXC browser-protocol associations and per-install secret state |
| Synthetic fixtures generated for tests, conformance suites and CI | Real entry values, usernames, site/account mappings and TOTP seeds |
| Generic setup, backup and recovery instructions | Cookies, localStorage, browser identities and authenticated sessions |
| Sanitized examples, metadata-only logs and generic release notes | Local preferences, private logs, machine-specific paths and account identifiers |

Public CI must create and use disposable synthetic Vault data at runtime. Never check in a real Vault, real key file, owner account metadata, secret-bearing fixture, or test artifact containing credential values. Release archives must not collect files from a user's Personal Local Layer.

The Personal Local Layer is not a private source-code fork. Generic reusable feature code belongs in the public product; per-install data, secrets and private configuration stay local. The Hub must operate without KeePassXC when the feature is not configured.

## 3. Separate trust boundaries

### 3.1 Credential Provider contract

Credential Provider is a versioned Hub contract and must remain independent from the existing Agent Adapter Kit. Agent/runtime adapters execute bounded work; credential providers retrieve secret material. Combining them would grant unrelated execution adapters access to a more sensitive capability.

The contract is transport- and provider-neutral. At minimum it defines:

- stable provider ID and contract version;
- health and declared capabilities;
- a bounded credential-candidate lookup using a normalized exact HTTPS origin and optional Owner-controlled account hint;
- opaque, provider-scoped candidate references that reveal no secret material;
- a Broker-only secret-lease operation for explicitly requested field classes;
- lock, disconnect, revoke and error/recovery semantics;
- metadata-only audit descriptors and conformance requirements.

Candidate discovery may return a bounded list of opaque references and safe display metadata for the Owner. It must not return passwords, TOTP seeds/codes, recovery codes, key files, raw Vault records or provider association material.

A secret-lease operation is callable only by the local Credential Broker. It must not be exposed as an Agent, Conduit, Nexus, MCP or general-purpose public API operation. The Broker may consume the secret in a tightly bounded callback/lease and pass it only to an authorized Browser Adapter operation. The provider contract returns status/metadata to the caller, not the secret.

### 3.2 Credential Broker

The Hub-owned Credential Broker is the only service allowed to request and handle secret material. It is a trusted local component, not a model tool. It coordinates:

1. actor and participant identity;
2. task and workflow state;
3. browser session/profile ownership;
4. Aegis capability and expiry;
5. exact active page origin;
6. requested field class and operation purpose;
7. provider candidate resolution and ambiguity handling;
8. protected local delivery to the controlled Browser Adapter;
9. redacted result and metadata-only audit.

No provider may independently authorize an agent. A successful provider lookup is not permission to use a credential.

### 3.3 Browser Adapter

The Browser Adapter owns the browser process/session and is the only target for credential injection. Re-validate the page's normalized origin immediately before filling, and again before a sensitive follow-on action when navigation or page state could have changed.

Secret transfer from Broker to Browser Adapter must use an authenticated in-process handoff or a protected, narrowly ACL-scoped local IPC channel. It must never pass through model context, chat history, task envelopes, general-purpose tool results, shell output, command-line arguments or ordinary logs.

## 4. Authorization and origin matching

Every operation is authorized by Aegis at the execution boundary. A capability must bind at least:

- fixed participant identity and task ID;
- exact browser session/profile identity;
- normalized HTTPS origin (scheme, host and effective port);
- requested field classes (for example username, password or TOTP);
- operation purpose and permitted action;
- short expiry and revocation state.

Normalize the origin using a standards-based URL parser. Match exact scheme, hostname and effective port. Reject substring, suffix, parent-domain, wildcard and implicit cross-subdomain matches. Reject non-HTTPS origins unless a future separately reviewed local-development exception is defined. Reject ambiguous candidates until the Owner or authorized Director resolves the choice.

There is no general "read Vault" permission. An unlocked Vault or an existing KeePassXC association does not itself grant an agent access. No per-click approval is required for routine operations already covered by a valid scoped capability, but out-of-scope or consequential actions remain subject to the applicable Owner approval.

Supported field classes must be explicit. Password and TOTP fill are distinct operations. Recovery codes, master-password entry, key-file export, password resets and Vault export remain Owner-controlled and are not part of the initial automation scope.

## 5. KeePassXC provider and kpx

KeePassXC with KDBX is the first provider integration. Its encrypted database and verified backups must remain independently recoverable without ChatGPT, the Hub cloud connection or any model provider. The Owner unlocks the Vault through KeePassXC's normal local UI/recovery path; the Hub must never request the master password in chat, an agent prompt or a generic Hub form.

### 5.1 Upstream candidate

The initial protocol implementation candidate is [jbayardo/kpx](https://github.com/jbayardo/kpx), an MIT-licensed Rust implementation of the KeePassXC browser integration protocol.

The upstream workspace source currently reports version 0.0.1, while its GitHub repository has a v0.0.2 release. These labels must not be assumed to identify the same artifact: the adoption record must include the exact Git commit, tag, Cargo workspace/crate version and source actually built. See the [v0.0.2 release](https://github.com/jbayardo/kpx/releases/tag/v0.0.2) and [published crate](https://docs.rs/crate/kpx/0.0.1).

Upstream describes the project as experimental and its README reports testing only on Ubuntu 24.04.3 x86_64 with KeePassXC 2.7.6. Windows Named Pipe code being present is not Windows compatibility evidence. An associated client may be able to read entries while the database is unlocked without a separate prompt, depending on KeePassXC configuration. Treat association as a powerful credential capability.

### 5.2 Integration and fork policy

- Prefer the Rust library behind the replaceable KeePassXC Provider. Do not expose the kpx CLI, its raw stdout/stderr, command arguments, process handles or association records to agents or browser participants.
- Pin an exact upstream source revision. Record the manifest version, tag/commit, license, dependency tree and required notices.
- First reproduce concrete defects and solve them with a narrow provider adapter or a small reviewable patch. Keep the integration, patch and tests in this public Hub repository.
- Do not create a standalone fork as a speculative precaution. If a necessary upstream defect cannot reasonably be fixed in the adapter or maintained as an upstream patch, keep a clearly isolated MIT-compliant vendor/fork subtree inside this repository. Preserve upstream attribution, LICENSE/NOTICE, patch history, update/rebase instructions and regression tests.
- A separate public kpx repository is a later option only when a documented maintenance or distribution requirement justifies it; it is not the current plan.
- Never silently switch to a different KeePassXC protocol client. A provider replacement requires the same conformance and security gates.

### 5.3 Required Windows proof

Before real-Vault use, build and test the pinned library on the actual Windows target with a newly generated disposable KeePassXC database. Verify at least:

- Named Pipe creation, discovery, permissions and communication;
- browser/native-client association and rejection of an untrusted client;
- exact HTTPS-origin matching and rejection of wildcard/suffix lookups;
- candidate ambiguity and missing-entry behavior;
- locked/unlocked Vault and Owner-unlock handoff;
- password and separately authorized TOTP retrieval/fill;
- cancellation, process exit, timeout, reconnect and lease expiry;
- concurrent isolated requests without cross-session or cross-account leakage;
- no secret values in trace/debug/error logs, stdout/stderr, crash reports, test output or audit metadata.

Only verified platforms and KeePassXC versions may be called supported. Until this proof passes, keep the integration labelled experimental and do not test against the Owner's real Vault.

## 6. Secret-flow and logging policy

- Minimize secret lifetime and copies. Prefer a native memory boundary where practical; do not claim perfect memory zeroization unless the implementation and tests prove it.
- Do not serialize secret material to disk, queues, JSON files, telemetry, crash dumps, model prompts or test reports.
- Metadata-only audit may include provider ID/version, opaque entry reference, normalized origin, task/session/participant IDs, requested field class, outcome category, timestamps and policy decision. Do not include secret values, secret hashes, TOTP values/seeds, recovery codes or raw Vault payloads.
- Treat provider errors and upstream logs as untrusted. Redact at the provider boundary and test with known synthetic sentinel values that must never appear in captured output.
- Store per-install associations and Broker state using an OS-protected local mechanism selected and verified for each platform. Do not assume the upstream CLI's keyring backend is suitable for the Hub's service model or Windows.
- No credential cloud synchronization, remote Vault proxy or account-data relay is included in this design.

## 7. Acceptance gates and delivery order

1. Confirm that the public Hub Host/runtime, participant identity and browser adapter expose the authenticated boundaries required by this contract. The acceptance evidence must be reproducible from a clean public checkout and must not depend on Owner-only services or profiles.
2. Define the versioned Credential Provider contract and synthetic-only conformance tests in the public repository.
3. Implement the KeePassXC Provider behind that contract using pinned kpx library source.
4. Implement the local Broker/Aegis execution boundary and protected Broker-to-Browser Adapter handoff.
5. Pass Windows Named Pipe and disposable-Vault protocol tests, including negative authorization, exact-origin, lock/revoke, reconnect and secret-log scanning.
6. Prove two isolated simultaneous sessions and synthetic credential-fill E2E with separate task/profile capabilities.
7. Only after all prior gates, conduct an optional supervised Owner-attended real-Vault acceptance. The Vault itself remains local and is never copied into the repository or test environment.
8. Update implementation, tests, CI, docs and release notes together. A design, compiling binary or passing mock test alone does not establish a supported feature.

## 8. Current status

This document records approved architecture only. It does not claim that a Credential Provider package, KeePassXC provider, Credential Broker, kpx patch/fork, Windows Named Pipe acceptance, Vault association, real credential fill or public release exists.
