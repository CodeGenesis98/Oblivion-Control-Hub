# Security Policy

## Status

This project is in early development. Its security architecture is being designed; it has not yet undergone an independent security audit. Do not rely on it as a hardened security boundary until implementation and testing demonstrate that claim.

## Reporting a vulnerability

Please do not publish exploitable details in a public issue. Contact the repository owner privately through GitHub's available security reporting channel. Include:
- affected commit, release, or component;
- impact and realistic attack prerequisites;
- minimal reproduction steps or a proof of concept;
- any suggested mitigation.

Do not include real credentials, personal data, or private workspace files in a report.

## Security principles

- Deny by default when authorization or identity is uncertain.
- Enforce permissions in trusted Hub code, not in agent prompts.
- Scope filesystem and tool access to the assigned workspace and task.
- Require explicit approval for privileged, destructive, or external side effects.
- Keep secrets out of source control, prompts, task payloads, and logs.
- Validate and size-limit all messages and tool results.
- Treat model output, external content, and tool output as untrusted input.
- Record security-relevant decisions and actions in an auditable local history.
- Provide cancellation, timeouts, and resource limits for workers.

## Repository hygiene

Never commit API keys, access tokens, private keys, passwords, local databases, personal context, private project source, or machine-specific configuration. If a secret is exposed, revoke or rotate it immediately; deleting it from the latest commit is not sufficient.
