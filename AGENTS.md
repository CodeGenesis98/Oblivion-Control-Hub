# Contributor and Agent Rules

These rules apply to every human contributor, coding agent, reviewer and automated workflow working in this public repository.

## 1. Product and repository boundary

Oblivion is one product with two coordinated parts:

- **Public Core:** generic, reusable and redistributable application source, runtime, UI, contracts, adapters, schemas, tests, packaging and documentation.
- **Personal Local Layer:** per-install data and configuration such as projects, preferences, local databases, credentials, vault associations, browser profiles, sessions and private extensions.

The Personal Local Layer is not a second application implementation. Reusable capabilities belong in the Public Core; user-specific values and state do not. The product target is a locally installed native desktop application; a browser tab, localhost website, PWA or app-mode browser window is only a development/prototype surface, not the finished product. Do not implement the selected visual theme before the native shell and its Host lifecycle are accepted.

## 2. Classify every artifact

Before creating or promoting an artifact, classify it as:

1. Public generic product source.
2. Per-install local data or configuration.
3. Private operational evidence.
4. Temporary, generated or obsolete material.
5. Third-party or upstream material.

Only the first category belongs in this repository by default. Third-party material requires provenance, exact version, license, notices, update strategy and review of its dependency closure.

Never publish real databases, vaults, key files, cookies, credentials, tokens, private project contents, account/session metadata, user or machine names, absolute local paths, private logs, QA checkpoints or device-bound settings.

## 3. Generic implementation rules

- Do not hard-code an installation's agent identities, credential-store targets, account names, filesystem paths, network ports or provider preferences into reusable core code.
- Load per-install identities, provider choices and local settings from a validated Personal Local Layer configuration.
- Keep provider-specific behavior behind replaceable, versioned adapters.
- Separate model inference, participant transport, task orchestration, browser control and credential handling. Similar-looking interfaces do not imply shared trust boundaries.
- Keep schemas and migrations versioned. Never edit an already-released migration in place.
- Use synthetic disposable data for tests and examples.

## 4. Agent collaboration and permissions

The Hub's shared Conversations transcript is the canonical collaboration record; Nexus is the durable delivery queue. Conduit adapters authenticate participants and bind each request to a server-owned identity and bounded capability set.

Do not create a second task ledger, direct agent-to-agent queue or workflow that copies private prompts between application chat boxes. Agent tasks, consultations, progress and results must use the authorized Hub transport whenever it is available.

Before delegating, verify the participant's live identity, connection, credential validity, permitted tools, workspace and task scope. A registered integration or successful handshake is not proof of task execution. If the approved transport is unavailable, record the blocker rather than bypassing it.

Give every assignment a bounded objective, exact workspace/file ownership, prohibited data classes, acceptance tests and expected evidence. Avoid concurrent edits to the same files or worktree. Independent review is advisory; the project lead integrates and verifies the result.

No agent receives real vault contents, browser cookies, private local databases, Owner session tokens or unrelated personal data.

## 5. Verification and status language

Keep these states distinct:

- **Designed:** a contract or architecture is documented.
- **Implemented:** source code exists in the intended layer.
- **Tested:** named tests ran and results are recorded.
- **Platform-verified:** behavior was checked on the claimed operating system/runtime.
- **Live-verified:** the integrated service was observed operating.
- **Released:** the reviewed artifact was actually published.

A mock, prototype, passing unit test or architecture document does not establish production support.

Run the repository test suite and relevant package tests. For changes to authorization, credentials, storage, migrations, recovery, process isolation, external I/O, dependencies or CI, add deterministic negative and failure-path tests.

## 6. Repository hygiene

- Inspect exact modified, staged and untracked paths before every public change.
- Never blanket-stage a mixed working tree.
- Preserve unknown work; do not reset, clean, overwrite, force-checkout, destructive-merge or force-push to manufacture a clean state.
- Keep build output, runtime state, generated databases, logs, credentials and browser profiles outside source control.
- Review dependency provenance, license compatibility, notices and data egress before adoption.
- Do not add a new paid dependency or service without explicit approval.

## 7. Publication and release gates

Public commits, pushes, pull requests, merges, releases and deployments require the applicable Owner authorization. Before publication, verify the exact outgoing diff, clean-checkout installation, supported-runtime tests, privacy scan, license inventory and CI result.

Never claim that local-only work is published. Report local and remote state separately, and identify any work intentionally withheld because it is private, unverified or not yet generic.
