# Stellar SDK Compatibility Checks

This document describes the automated compatibility check for `@stellar/stellar-sdk` (issue #305).

## Why this exists

`sorokit-core` pins `@stellar/stellar-sdk` at an exact version in both `devDependencies` and `peerDependencies`. Consumers run against whatever SDK version their own project chooses, so a new Stellar SDK release can silently break type-checking or the build before anyone notices. The scheduled workflow catches that regression automatically, before a consumer reports it.

## How the scheduled check works

The workflow `.github/workflows/stellar-sdk-compat.yml` runs every **Monday at 09:00 UTC**.

Steps:

1. Checks out the repository with the pinned dependencies intact.
2. Installs the pinned dev dependencies with `yarn install --no-immutable`.
3. Resolves the latest published version of `@stellar/stellar-sdk` from the npm registry (via `npm view … version`).
4. Installs that version on top with `yarn add --no-immutable`, temporarily overriding the pinned version in `node_modules` without touching `package.json` or `yarn.lock`.
5. Runs `yarn typecheck` and `yarn build` against the overridden version.
6. Writes a `compat-report.json` artifact summarising the pinned version, the tested version, and the pass/fail result.

The workflow does **not** commit any files. `package.json` and `yarn.lock` are unchanged by the run.

## How to trigger it manually

Go to **Actions → Stellar SDK Compatibility → Run workflow** in the GitHub UI, or use the CLI:

```bash
# Test the latest published SDK
gh workflow run stellar-sdk-compat.yml --ref main

# Test a specific version
gh workflow run stellar-sdk-compat.yml --ref main -f sdk_version=13.4.0
```

The optional `sdk_version` input accepts any version string that `npm view @stellar/stellar-sdk@<version> version` can resolve: a bare semver (`13.4.0`), a dist-tag (`latest`, `next`), or a semver range resolved to its maximum satisfying version.

## Reading the results

After a run, open the workflow summary to see:

- **Pinned version** – the version currently in `package.json`.
- **Tested version** – the version installed during the run.
- **typecheck** / **build** – pass or fail for each step.

The `compat-report.json` artifact (retained for 90 days) contains the same information in JSON form for scripted consumption.

## What to do when it fails

A failure means the new Stellar SDK release introduced a breaking change (usually a changed or removed type) that our source code does not handle yet.

**Steps to resolve:**

1. Check the workflow log for the first failing step (`typecheck` or `build`) and read the compiler/bundler errors to understand what changed.
2. Review the [Stellar SDK CHANGELOG](https://github.com/stellar/js-stellar-sdk/blob/main/CHANGELOG.md) for the new version.
3. Open a PR to this repository that:
   - Updates the source code to match the new SDK's types or API.
   - Bumps `@stellar/stellar-sdk` in both `devDependencies` and `peerDependencies` in `package.json` to the new version.
   - Updates `yarn.lock` by running `yarn install`.
4. The PR title should follow the pattern: `chore: bump @stellar/stellar-sdk to <new version>`.
5. Reference the failing compatibility workflow run in the PR description so reviewers have context.

## Failure modes and their meaning

| Failure mode | Likely cause | Action |
|---|---|---|
| `typecheck` fails, `build` passes | A type was renamed, removed, or made stricter in the new SDK. | Fix the TypeScript usage; the runtime contract likely still works. |
| `build` fails, `typecheck` passes | A runtime export was removed or renamed (unusual). | Check the new SDK's exports and update call sites. |
| Both fail | A large breaking-change release. | Treat as a significant migration; check the SDK's migration guide. |
| Workflow itself errors before the checks | npm registry unavailable, or the `yarn add` step failed. | Re-run manually; if the issue persists, check npm status or the yarn version. |

## The compatibility check script

`scripts/check-stellar-sdk-compat.mjs` is the backing script. Run it locally to replicate what the workflow does:

```bash
# Test the latest published version
node scripts/check-stellar-sdk-compat.mjs

# Test a specific version
node scripts/check-stellar-sdk-compat.mjs 13.4.0
```

The script exits with code `0` on success and `1` on any failure, so it is safe to use in other automation.
