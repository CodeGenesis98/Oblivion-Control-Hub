# Distribution and Personal Local Layer v1

**Status:** Owner-approved product direction; installer, updater and complete runtime are not implemented yet.

**Product:** One public Oblivion Control Hub application with a separately stored, per-install Personal Local Layer.
**Public source:** https://github.com/CodeGenesis98/Oblivion-Control-Hub

## 1. Product promise

A person other than the original developer must be able to obtain a clean, generic Oblivion Control Hub build, install it, create their own local profile and use local/demo functionality without inheriting the developer's projects, browser sessions, accounts, credentials, data or machine paths.

There is one distributable product source. The private layer is not a second edition, private fork, hidden source tree or parallel product implementation. It is instance-owned data and optional local extensions managed by public product code.

## 2. The two product layers

### A. Public Product Core — source and distribution

The public GitHub repository contains every generic, distributable application component:

- Application runtime, user interface, Command Deck and core services.
- The Director, Nexus, Archive, Chronicle, Meridian, Aegis, Forge, Atlas, Conduit and WebPilot generic implementations.
- Stable schemas, versioned APIs, migration logic, installers, updater and rollback code.
- Generic built-in plugins, plugin interfaces, plugin manager, capability declarations and adapter integrations.
- Generic workflows, examples, synthetic fixtures, tests, documentation and CI.
- Reusable upstream dependencies, adapters or legally reviewed source integrations, with provenance and license notices.

The public source must build from a clean checkout using documented supported toolchains. It must not depend on files from the original developer's machine, a private repository, a personal GitHub token, a local browser profile or an existing installation.

### B. Personal Local Layer — data and private extensions

Every installation owns a distinct data root, outside the application installation and Git checkout. The default Windows target is:

%LOCALAPPDATA%\OblivionControlHub

Proposed layout:

| Directory | Contents | Distribution/sync default |
|---|---|---|
| profile | Local user profile, preferences, selected memories, personal policies and project references | Local only; explicitly selected non-secret items may be exported/encrypted for sync |
| state | SQLite databases, message queues, task state, checkpoints, indexes and recovery metadata | Device-bound; never Git-synced |
| vault | API keys, passwords, OAuth tokens, Hub authentication secret, signing/encryption keys | OS-protected or dedicated local vault; never ordinary profile sync |
| browser-profiles | WebPilot browser profiles, cookies, session storage and authenticated site state | Device-bound; never public or ordinary sync |
| plugins/local | User-created/private plugin code, private connector adapters and proprietary tools | Private by default; excluded from public builds |
| extensions/local | User-installed private extensions and machine-specific UI customizations | Private by default; excluded from public builds |
| workflows/local | Personal prompts, workflow templates, project playbooks and automation recipes | Local by default; selected export requires review |
| logs | Local operational and diagnostic output | Local only; redacted before deliberate sharing |
| sync | Encrypted portable-profile packages, manifests, pending changes and conflict records | Opt-in only; explicit item allowlist |

The exact final schema and ACLs are implementation gates, not claims that this directory layout is already active. The current mixed legacy directory must not be moved or split wholesale.

## 3. Built-in, shared and private plugins

- Built-in generic plugins and their reusable code belong in the public product repository.
- Generic third-party connectors intended to ship with the product also belong in public source, with separate provenance, license and security review.
- A user's own plugins, scripts, private API connectors, prompts, project-specific adapters and machine-bound extension settings belong in plugins/local or extensions/local.
- Local plugins are not silently copied to GitHub, included in a release archive, attached to an issue, sent to a model or synced to another device.
- Exporting a local plugin requires an explicit user action and a portability review. Credentials, cookies, private project paths and embedded personal data must be removed. The user must have rights to publish the code and dependencies.
- Plugin manifests declare required capabilities. The host grants none by default; permissions are bound to the plugin, task and resource and are visible/revocable by the user.
- A plugin may be privately installed without making the Hub application itself private. Other users still install the same public core and add their own local extensions.

This boundary intentionally supports two extension classes without maintaining two codebases: generic shareable extensions in public source, and owner-specific extensions in the local layer.

## 4. Install, update and rollback contract

The intended installation path is a versioned artifact produced from a reviewed public source revision, not a Git checkout. A normal user must not need Git or a GitHub developer account to run the installed application.

A clean installation must:

1. Install only product binaries and generic public assets under the application install root.
2. Create a new, empty Personal Local Layer and a fresh per-install identity/secret.
3. Start in local/demo mode with no model, cloud, tunnel, browser or external execution account required.
4. Ask separately for optional provider logins when that integration is first enabled; show NOT_CONNECTED without blocking the base product.
5. Never import the original developer's profile, database, token, projects or browser state.

An application update must replace only the versioned product installation. It must not reset or silently overwrite the Personal Local Layer. Data migrations require a verified restore point, explicit versioned migration, post-migration integrity checks and rollback/recovery support. Application rollback restores the prior binaries without deleting or downgrading the user's data. Uninstall preserves user data by default; deleting the data root is a separate explicit action.

A release must publish a build manifest that identifies the source commit, version, toolchain, dependency lock, artifact hashes and supported operating systems. Install/update paths must verify the artifact before replacement and retain at least one known-good prior application version during the rollback window.

## 5. GitHub is the public engineering and distribution channel

GitHub is used for:

- Canonical public product source and version history.
- Issues and public feature/bug decisions.
- Branches and Pull Requests for reviewable changes.
- Actions for clean-checkout tests and reproducible build checks.
- Releases for signed or hash-verified installer artifacts and release notes.
- Dependency provenance, security advisories and contribution history.

GitHub is not used as storage for the Personal Local Layer. Do not place personal project databases, owner tokens, browser profiles, private prompts, operational logs or local extension secrets in repositories, issues, pull requests, CI artifacts or release bundles.

A normal user may download and run a published installer without GitHub authentication. GitHub credentials may be needed for contributing, accessing a private upstream service, or invoking an optional provider that explicitly requires sign-in; none is a prerequisite for the local Hub itself.

## 6. Reusing other public GitHub projects

Using existing projects is a deliberate engineering advantage, but a public repository is not automatically public-domain code and visibility alone does not grant general permission to redistribute source. Before adopting any upstream code:

1. Identify the canonical upstream repository, owner, exact release/commit and source files.
2. Identify the explicit license and SPDX expression for the repository and the specific component. No license or an ambiguous license means do not copy or ship the code until rights are established.
3. Review compatibility with the Hub's Apache-2.0 distribution, any transitive dependencies, patent/notice/source-disclosure conditions and any separate assets, fonts, icons or model/data licenses.
4. Prefer a version-pinned dependency or a narrow adapter over copying a whole upstream codebase. This keeps updates and attribution manageable.
5. If code is vendored or modified, preserve the required copyright/license notices, include the appropriate third-party notices, record the upstream commit and local modifications, and keep a reproducible provenance record.
6. Pin versions and integrity hashes; review maintainer activity, security advisories, dependency tree and install/build scripts before execution.
7. Run the required tests and inspect network, filesystem, process, telemetry and credential behavior before enabling an integration.
8. Keep upstream code and user-installed plugin code inside explicit capability boundaries. An upstream license grant does not imply technical trust.

GitHub's licensing guidance explains that without a license the default copyright rules remain in force, and its code-reuse guidance explicitly recommends checking the license before reuse. This repository therefore treats license/provenance review as a mandatory intake gate rather than assuming that a public URL is permission to redistribute.

## 7. Repository and release acceptance criteria

The product is not considered independently installable until all of these are proven from a clean environment:

- Clean checkout and clean build without the original developer's machine paths or state.
- Supported installer for the target operating system, tested on a non-developer profile.
- Fresh-install smoke test creates an empty profile and starts the local/demo Command Deck.
- No GitHub login, model API key or cloud account is required for basic local use.
- Public package contains only product binaries, generic assets, dependencies and notices; it contains no local data, tokens, private extensions or browser state.
- Data root can be placed independently of the install root and survives application upgrades.
- Migration, backup, rollback and uninstall-preserves-data drills pass.
- Local plugins are discovered only from the user's configured local extension roots and receive no implicit filesystem/network/process privileges.
- Dependency and license inventory, provenance, artifact hashes and CI evidence are attached to the release.
- The public README clearly distinguishes released capabilities, local prototypes and planned functionality.

## 8. Current state

As of this proposal, the GitHub repository has an Apache-2.0 license, reusable contract/packages and a local-only Command Deck preview, but not a complete independently runnable Hub product or installer. The current legacy local runtime directory still contains operational application files and personal runtime data together. The target installed-app and Personal Local Layer directories have not been migrated or activated.

The correct next step is controlled public source consolidation and injection-based runtime extraction, followed by a clean installer. Do not repoint the current legacy desktop shortcut or migrate its database/token/profile as part of this design-only step.
