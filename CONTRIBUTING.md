# Contributing to sorokit-core

Thanks for your interest in contributing to `sorokit-core`. This document provides guidelines and instructions for contributing to the project.

## Code of Conduct

Be respectful and constructive. We're building a framework for the Stellar ecosystem, and we want everyone to feel welcome contributing.

## Getting Started

### Prerequisites

- Node.js 18+
- Yarn 4 (via [Corepack](https://nodejs.org/api/corepack.html), which ships with Node 18+)
- Git

### Development Setup

1. **Fork and clone the repository**

   ```bash
   git clone https://github.com/YOUR-USERNAME/sorokit-core.git
   cd sorokit-core
   ```

2. **Enable Corepack and install dependencies**

   The repository declares `"packageManager": "yarn@4.x"` in `package.json`.
   Corepack (bundled with Node.js) activates the correct Yarn version automatically.

   ```bash
   corepack enable
   yarn install
   ```

3. **Verify the setup**

   ```bash
   yarn typecheck
   yarn test
   yarn lint
   ```

## Development Workflow

### Before You Start

- Check [existing issues](https://github.com/Just-Bamford/sorokit-core/issues) to see if the work is already in progress
- For large changes, open a discussion or issue first to get feedback
- Ensure you're working against the latest `main` branch

### Making Changes

1. **Create a branch**

   ```bash
   git checkout -b feature/your-feature-name
   # or
   git checkout -b fix/your-bug-fix-name
   ```

   Use descriptive branch names:
   - `feature/add-contract-deployment` for new features
   - `fix/handle-network-errors` for bug fixes
   - `docs/update-readme` for documentation
   - `chore/upgrade-dependencies` for maintenance

2. **Write or update code**
   - Follow the existing code style (enforced by ESLint)
   - Add tests for new functionality
   - Update TypeScript types as needed
   - Keep functions pure and stateless where possible (aligns with sorokit-core's design)

3. **Run checks locally**

   ```bash
   yarn typecheck   # Check TypeScript types
   yarn lint        # Run ESLint
   yarn test        # Run tests with vitest
   ```

   All checks must pass before opening a PR.

4. **Commit your changes**

   ```bash
   git add src/...
   git commit -m "Description of changes"
   ```

   Keep commits focused and descriptive. Use imperative mood: "Add feature" not "Added feature".

5. **Push and open a pull request**

   ```bash
   git push origin feature/your-feature-name
   ```

   Then open a PR on GitHub with a clear title and description.

## Lockfile Consistency

Every pull request that touches `package.json` or a lockfile is validated by the `lockfile-check.yml` workflow. The job runs `yarn install --immutable`, which exits non-zero if the lockfile would need to be updated. It prints the affected manifest path to the log and fails the check without writing any files.

**What this means for contributors:**

- Always commit `yarn.lock` (or `package-lock.json`) alongside any `package.json` change.
- Run `yarn install` locally after editing `package.json` and include the updated lockfile in the same commit.
- If the lockfile check fails in CI, the error message names the manifest that caused the drift. Update the lockfile locally and push again.

The job never modifies files in the workspace — it only reads them. A cache miss is not an error; the install step always runs and re-populates the cache from the registry on a miss.

## CI Workflow Security

### Fork Safety and E2E Tests

The repository separates credential-free checks from privileged jobs so fork contributors can run the full safe suite without touching secrets.

**`e2e.yml`** contains two jobs:

| Job | Trigger | Secrets | Who can run |
|---|---|---|---|
| `safe-e2e` | All PRs (including forks) + push | None | Everyone |
| `privileged-e2e` | `push` to main/develop + `workflow_dispatch` only | `STELLAR_TESTNET_SOURCE_SECRET` | Maintainers (internal pushes) |

`safe-e2e` creates throwaway Stellar testnet accounts via the public Friendbot API (`https://friendbot.stellar.org`). No secrets are needed. Any contributor from any fork can run it.

`privileged-e2e` never triggers on a `pull_request` event, so GitHub does not expose repository secrets to it during fork PR runs. The job checks that `STELLAR_TESTNET_SOURCE_SECRET` is non-empty before running and fails explicitly if the secret is absent — it does not silently succeed against an empty value.

Both jobs write a step summary at the end so skipped coverage is visible in the workflow log rather than silently absent.

**Network assumptions:** both jobs require outbound HTTPS to `horizon-testnet.stellar.org` and `friendbot.stellar.org`. These are Stellar Foundation public services and are available from GitHub Actions runners without allowlisting.

### Token Permissions

All CI jobs run with the least-privilege token model:

- The top-level `permissions: contents: read` in `ci.yml` restricts every job by default.
- Each job also declares its own `permissions` block to make intent explicit.
- No test, lint, or build job can write to the repository or request an OIDC token.

### Publishing Credentials

Protect version tags and allow only reviewed commits. In npm settings for
`sorokit-core`, add a GitHub Actions trusted publisher for owner `neche-alt`,
repository `core`, workflow `release.yml`, with no environment. Enable direct
publishing. Remove legacy automation credentials after migration.

On GitHub-hosted runners, Node 22 and Corepack use the locked Yarn build.
Only the attestation and npm jobs request OIDC. Only the GitHub release job
can write repository contents. The isolated publisher uses Node 24.11.1
with its bundled npm CLI for registry OIDC, without install or lifecycle
scripts. It needs GitHub OIDC and public npm network access.

Push a tag matching the complete package version. Prereleases use `next`.
The job checks identity availability and dry-runs the package before upload.
Only the actual publish verifies npm trust. Failures block GitHub release
creation. Check the registry version before retrying a partial release.
There is no automatic token fallback. For initial package creation, an
authorized maintainer can publish interactively with 2FA before configuring
trust. Never commit credentials or pass them to PR workflows.

## Pull Request Guidelines

### Before Opening a PR

**CRITICAL: Keep your branch up to date with main**

Before pushing, always rebase/merge the latest main:

```bash
git fetch origin main
git rebase origin/main
# or if conflicts exist, resolve and commit
yarn typecheck && yarn lint && yarn test
git push origin your-branch
```

This prevents conflicts during merge and ensures CI passes on the merge commit.

### PR Title

Keep titles concise and under 70 characters:

- ✅ `Add Soroban contract reader`
- ✅ `Fix network error handling`
- ❌ `Fix a bug that occurs when you try to read a Soroban contract and the network times out`

### PR Description

Include:

- **What** — A clear summary of the changes
- **Why** — Motivation for the change (fixes issue #X, implements feature Y)
- **Testing** — What you tested and how
- **Blockers** — Any known issues or limitations

**Template:**

```markdown
## Summary

Brief description of changes

## Motivation

Fixes #123 / Implements feature X

## Testing

- [ ] Added unit tests
- [ ] Manual testing on testnet
- [ ] Verified types with `npm run typecheck`

## Checklist

- [ ] Code follows project style
- [ ] Tests pass locally
- [ ] No breaking changes (or documented breaking change)
```

### Review Process

**PR Merge Requirements:**

Your PR can only be merged if ALL of the following are true:

1. ✅ **All CI checks pass** — type-check, lint, test, build

> **CI dependency caching**: every job caches `~/.yarn/berry/cache` using a
> key composed of the OS, Node version, a hash of `package.json`
> (which carries the `packageManager` field), and a hash of the lockfile
> (`yarn.lock` or `package-lock.json`). Any change to the declared package
> manager version, the lockfile, or the Node version produces a new cache key
> and forces a full re-install on the next run. On a cache miss the job
> proceeds normally; Yarn fetches from the registry and re-populates the
> cache. Generated build artifacts (`dist/`) are never cached as
> dependencies.
2. ✅ **At least 1 reviewer approval** — code review complete
3. ✅ **No unresolved conversations** — feedback addressed
4. ✅ **Branch is up to date with main** — enforced by GitHub, use "Update branch" button if needed
5. ✅ **No merge conflicts** — resolved before merge attempt

**Process:**

- Address feedback promptly
- Respond to comments even if you disagree
- Use "Update branch" button to sync with main if needed
- CI will re-run after update to verify everything still passes
- If a PR becomes stale (inactive for 2+ weeks), it may be closed

## Testing

### Running Tests

```bash
# Run all tests once
yarn test

# Run in watch mode for development
yarn test:watch

# Run specific test file
yarn test -- account.test.ts
```

### Writing Tests

- Use `vitest` (already configured)
- Place tests alongside source in `src/tests/`
- Test both happy paths and error cases
- Use the `SorokitResult` type for assertion clarity

**Example:**

```ts
import { describe, it, expect } from "vitest";
import { createSorokitClient } from "../client";

describe("account", () => {
  it("returns error when account not found", async () => {
    const client = createSorokitClient({ network: "testnet" });
    if (client.status === "error") throw new Error("Client failed");

    const result = await client.data.account.get("INVALID");
    expect(result.status).toBe("error");
  });
});
```

## Code Style

The project uses ESLint. Run `yarn lint` to check and fix issues automatically where possible:

```bash
yarn lint --fix
```

### Style Guidelines

- **Modules** — Organize code into focused modules (e.g., `wallet/`, `account/`)
- **Exports** — Use barrel exports (`index.ts`) to control public API surface
- **Types** — Keep types alongside implementation, or in `src/types/` for shared types
- **Naming** — Use clear, descriptive names; avoid abbreviations except for well-known terms
- **Comments** — Document complex logic and non-obvious design decisions
- **Result Type** — Every async function returns `SorokitResult<T>`; no try/catch patterns

### Design Principles

When adding new features, keep these principles in mind:

1. **Stateless** — No persistent state in the client; side effects only for network calls
2. **No-throw** — Use `SorokitResult<T>` for error handling
3. **Framework-agnostic** — No dependency on React, Vue, or other frameworks
4. **Type-safe** — Leverage TypeScript for compile-time safety

## Type Checking

TypeScript types must be valid. Run:

```bash
yarn typecheck
```

No `any` without justification. If you must use `any`, add a comment explaining why.

## Documentation

- Update the **README** if you add or change public APIs
- Add inline comments for complex logic
- Include JSDoc comments for exported functions and types
- Update the **CHANGELOG** for user-facing changes (if applicable)

## Dependency Management

- **Avoid new dependencies** unless absolutely necessary
- **Peer dependencies** go in `peerDependencies` (e.g., Stellar Wallets Kit, vitest)
- **Dev dependencies** go in `devDependencies` (e.g., build tools, linters)
- **Runtime dependencies** go in `dependencies` (currently only `@stellar/stellar-sdk`)
- **Pin versions** in package.json for stability

## Versioning

This project follows [Semantic Versioning](https://semver.org/):

- `MAJOR` — Breaking changes
- `MINOR` — New backward-compatible features
- `PATCH` — Bug fixes

Bump the version in `package.json` for releases (maintainers handle this).

## Issues and Discussions

### Found a Bug?

1. Check if it's already reported in [issues](https://github.com/Just-Bamford/sorokit-core/issues)
2. If not, open a new issue with:
   - Clear title
   - Minimal reproduction code
   - Expected vs. actual behavior
   - Environment (Node version, OS, etc.)

### Feature Requests

1. Open a discussion or issue describing the feature
2. Explain the use case and why it's needed
3. Propose an API design (or ask for suggestions)
4. Wait for feedback before starting work

## Build and Release

- **Build:** `yarn build` — Outputs to `dist/` (ESM and CJS)
- **Clean:** `yarn clean` — Removes `dist/`
- **Dev:** `yarn dev` — Watch mode for development

### Tagged releases

Releases are created by pushing a version tag. The `release.yml` workflow runs automatically and enforces the following gates before creating a GitHub release:

1. **Tag validation** — the tag must match `v<major>.<minor>.<patch>` and the `version` field in `package.json` must match the tag (pre-release suffixes are accepted).
2. **Build and test gates** — typecheck, lint, test, and build must all pass on Node.js 22.
3. **Provenance attestation** — a signed SLSA provenance attestation is generated for the dist outputs using GitHub's OIDC token (`actions/attest-build-provenance`).
4. **Release summary** — the GitHub release body records the source commit SHA, tag, and build environment so every published artifact is traceable to an exact commit.

To cut a release:

```bash
# Bump version in package.json first, then:
git tag v1.2.3
git push origin v1.2.3
```

Pre-release tags (e.g. `v1.2.3-beta.1`) are automatically marked as pre-releases on GitHub.

## Asking for Help

- Open a [discussion](https://github.com/Just-Bamford/sorokit-core/discussions) if you have questions
- Tag maintainers in issues if you need clarification
- Check existing docs and code before asking (good learning opportunity!)

## Recognition

Contributors will be recognized in the project. Significant contributions may be mentioned in the README and CHANGELOG.

## License

By contributing, you agree that your contributions are licensed under the MIT license (same as the project).

---

Thank you for contributing to `sorokit-core`. Happy coding!
