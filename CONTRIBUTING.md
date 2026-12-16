# Contributing

Thanks for your interest in Oblivion Control Hub. The project is in an early architecture phase, so focused proposals are especially useful.

## Before opening a change

- Check existing issues and documentation for related work.
- For foundational design changes, explain the problem, alternatives, trade-offs, and migration impact.
- Keep pull requests focused and reasonably small.
- Do not include secrets, private user data, local databases, or proprietary workspace files.

## Local verification

Use Node.js 22 or 24. From the repository root, run:

```sh
npm ci
npm test
```

The Nexus contract subset can be run with `npm run test:contracts`.

## Engineering expectations

- Validate inputs at process and adapter boundaries.
- Keep authorization decisions in the Hub's trusted control plane.
- Add tests for normal behavior, failure behavior, and permission-denial cases.
- Avoid introducing a framework when a small interface or standard-library solution is sufficient.
- Document new configuration and security-sensitive behavior.
- Do not claim tests passed unless they were actually run.

## Pull request checklist

- [ ] Scope and rationale are clear.
- [ ] Tests cover the change and relevant failure paths.
- [ ] Documentation and roadmap are updated.
- [ ] No secrets or private data are included.
- [ ] Security and permission implications are described.
