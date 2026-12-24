# CI Workflow Inventory

This document is the authoritative list of every active GitHub Actions workflow
in this repository. Update it whenever a workflow file is added, renamed, or
removed so that purpose and ownership remain discoverable.

---

## Active workflows

### `ci.yml`

| Property | Value |
|---|---|
| **File** | `.github/workflows/ci.yml` |
| **Purpose** | Primary CI pipeline: typechecks, lints, tests, builds, and security-audits the package on every push and pull request |
| **Triggers** | `push` → `main`, `develop`; `pull_request` → `main`, `develop` |
| **Permissions** | Default (`contents: read`) — no elevated permissions required |
| **Owning area** | Core SDK (`src/`, `packages/`) |

**Jobs:**

| Job | What it does |
|---|---|
| `typecheck` | Runs `npm run typecheck` (`tsc --noEmit`) to verify TypeScript types compile cleanly |
| `lint` | Runs `npm run lint` (`eslint src --ext .ts`) to enforce style rules |
| `test` | Runs `npm run test` (Vitest) with an increased Node.js heap for large test suites |
| `build` | Runs `npm run build` (tsup + tsc declaration emit) and an optional bundle-size check |
| `security` | Runs `npm audit --audit-level=moderate` to surface high-severity dependency vulnerabilities |
| `workflow-inventory` | (PR only) Verifies that every `.github/workflows/*.yml` basename appears in this file — exits non-zero if a workflow is undocumented |

---

## Stale entries

A workflow entry is **stale** when the corresponding `.yml` file has been
deleted or renamed but the entry in this document was not updated. Stale entries
are misleading and should be removed.

To check locally:

```bash
for f in .github/workflows/*.yml; do
  name="$(basename "$f")"
  if ! grep -qF "$name" docs/ci-workflow-inventory.md; then
    echo "UNDOCUMENTED: $f"
  fi
done
```

The `workflow-inventory` CI job runs the equivalent check on every pull request.

---

## How to update this inventory

**Adding a workflow:**
1. Create the `.github/workflows/<name>.yml` file.
2. Add an entry to the [Active workflows](#active-workflows) section above with
   file path, purpose, triggers, permissions, and owning area.
3. Include a job table if the workflow has more than one job.

**Renaming a workflow:**
1. Rename the `.yml` file.
2. Update the entry's file path in this document.

**Deleting a workflow:**
1. Delete the `.yml` file.
2. Remove its entry from this document (or move it to an optional "Retired
   workflows" section if the history is worth preserving).

The `workflow-inventory` CI job enforces that every existing `.yml` basename is
present in this file, so a missing entry will block the PR until the doc is
updated.

---

## Permissions policy

1. **No elevated permissions for fork pull requests.** Use `pull_request`
   (not `pull_request_target`) for jobs triggered by external contributors.
   `pull_request_target` runs with write access to the base repository and must
   not check out untrusted code.

2. **Least privilege by default.** All workflow jobs inherit the repository
   default (`contents: read`). Jobs that need additional permissions (for
   example, `packages: write` for publishing) must declare them explicitly on
   the job, not at the top level, and must only run on `push` to `main` or a
   manual `workflow_dispatch` — never on a pull request.

3. **Secrets are not available to `pull_request` jobs from forks.** Do not
   reference `secrets.*` in a job that uses the `pull_request` trigger from a
   fork — the values will be empty. Use environments with required reviewers to
   gate secret access for deployment jobs.

**Current permissions summary:**

| Workflow | Top-level permissions | Elevated job permissions |
|---|---|---|
| `ci.yml` | default (`contents: read`) | None |
