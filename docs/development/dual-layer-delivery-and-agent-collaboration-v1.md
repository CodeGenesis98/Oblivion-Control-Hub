# Dual-Layer Product Delivery & Agent Collaboration v1

**Status:** Approved development and contribution policy. This document describes the intended public workflow; it does not claim that every delivery or collaboration capability is already implemented.

## 1. One product, two coordinated layers

Oblivion Control Hub is one product with two deliberately separate parts.

### Public Core

The Public Core is the distributable application maintained in this repository. It contains reusable application/runtime code, UI, generic integrations and adapters, versioned contracts, schemas, tests, installer/update code, sanitized examples, and product documentation.

It must be buildable and testable from a clean checkout and usable by an unrelated person on a fresh machine. It must not depend on the original developer's account, credentials, local directories, private database, browser session, services or private project history.

### Personal Local Layer

The Personal Local Layer is per-install data and local configuration: private projects/workspaces, user-selected memories, preferences, private extension configuration, runtime databases, OS-protected credentials, vaults, browser identities and sessions, local logs, and device-bound state.

It belongs outside the public source checkout and is not a second application implementation or private product fork. It configures and stores personal data for the same generic Hub application. The Hub should remain useful when cloud services and GitHub are unavailable.

## 2. Classify work before promoting it

At task intake and every meaningful milestone, classify changed and created artifacts:

| Class | Examples | Destination |
|---|---|---|
| Public generic product | Runtime code, reusable adapters, contracts, schemas, tests, UI, installers, generic docs | This repository |
| Personal Local Layer | User preferences, per-install profile, local DB, vault association, credentials, private extension settings | Per-install local data root |
| Private operational evidence | Local health output, account/session metadata, raw QA logs, device-specific paths, internal checkpoints | Private local records |
| Temporary/generated/obsolete | Build output, transient exports, redundant scripts, scratch data | Keep local only when needed; otherwise clean up deliberately after review |
| Third-party/upstream material | Vendored source, SDKs, patches, external assets | Only after version, provenance, license, notices and update obligations are recorded |

A feature developed first against a local runtime is not automatically private. Extract the reusable implementation into the Public Core; leave only per-install state, private configuration and non-distributable operations in the Personal Local Layer.

Never publish secrets, real databases/vaults, cookies, tokens, user-specific project files, absolute machine paths, private logs, account/session metadata or raw operational checkpoints. Public CI uses runtime-generated synthetic fixtures and must not emit secret-bearing artifacts.

## 3. Incremental public promotion

Do not accumulate large batches of unpublished work and attempt a wholesale sync later.

For every public-capable feature:

1. Define the generic contract and the per-install data boundary.
2. Implement the reusable feature in the Public Core or extract it there from a local prototype.
3. Add positive, negative, boundary and recovery tests. Use synthetic data for identity, credential, session and user-profile behavior.
4. Update generic documentation, README links and roadmap status alongside the source.
5. Verify a clean-checkout build/test, supported-platform behavior, dependency provenance and license/NOTICE obligations.
6. Review exact changed, staged and untracked paths for secrets, private operational state and machine-specific information.
7. Prepare a focused branch/pull request after the milestone is accepted; do not defer public reconciliation until an arbitrary later phase.

Always report local and remote state separately. Matching branch HEAD does not mean synchronization when the working tree is dirty. Show the latest public commit, ahead/behind count, modified paths, untracked paths and unpublished feature groups. Never mass-stage a mixed operational checkout or assume all untracked files belong in the public product.

Public commit/push, pull request, merge, release and deployment follow the repository's Owner approval gates. This policy does not grant automatic publication authority.

## 4. Agent-assisted engineering workflow

Authorized coding agents and reviewers should be used proactively when they offer a measurable advantage. ChatGPT remains responsible for product architecture, task decomposition, coordination, integration, repository stewardship and final verification.

Delegate by actual capability, access boundary, tool permissions, current availability, context capacity and cost. A useful default pattern is an implementation task for a coding agent and a separate independent review for another agent; this is a pattern, not a rigid role assignment. Local model providers may assist with reasoning but are not automatically Hub participants.

All Hub tasks, consultations, progress and results must use the canonical Hub Conversations transcript and Nexus delivery queue through authenticated participant adapters. Do not copy prompts into private agent chat boxes or create direct point-to-point task queues.

Every assignment must state:
- objective and bounded scope;
- exact allowed workspace/files;
- files or directories owned by the agent;
- prohibited paths and data classes;
- acceptance tests and evidence expected;
- whether the task is read-only, implementation or review.

Parallelize independent research, tests and non-overlapping file sets. Do not allow two agents to edit the same file/worktree concurrently without an explicit handoff. Require independent review for contracts, authorization, credentials, migrations, trust boundaries and release-critical changes.

Before dispatch, verify each agent's actual identity, live connection, credential validity and allowed tools. Installed software, a registry entry, an MCP handshake, or a previous successful session is not proof of current availability. If an agent is disconnected or its credential has expired, record the blocker and restore its approved connection through the normal Owner-authenticated flow. Do not bypass the Hub collaboration boundary to make a task appear delegated.

## 5. Review and completion evidence

ChatGPT integrates agent output and independently verifies it. A reported PASS is not accepted without inspectable evidence.

Track these states separately:
- **Designed:** contract/architecture approved.
- **Implemented:** source exists in the correct public or per-install location.
- **Tested:** named tests ran and the results are recorded.
- **Platform-verified:** tested on the actual supported operating system/runtime.
- **Live-verified:** integrated service behavior was observed.
- **Released:** a reviewed public release was actually published.

A local prototype, architecture document, package that compiles, or passing mock test does not alone establish product support.

## 6. Repository hygiene

- Preserve unknown changes and untracked work. Do not use blanket staging, reset, clean, force-checkout, destructive merge or forced push to make the repository look synchronized.
- Keep generated state, real databases, browser profiles, secrets, logs and QA evidence outside source control.
- Review new dependencies and upstream source for provenance, version, license, transitive notices, update strategy, runtime behavior and data egress before adoption.
- Keep reusable product code in this public repository; do not create a second private application implementation.
- Keep private configuration/data out of the public tree; do not mistake the Personal Local Layer for a private source repository.
