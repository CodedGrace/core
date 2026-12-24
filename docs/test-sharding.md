# Test Sharding

This document explains how the unit test suite is split across parallel shards in CI and how to work with shards locally.

## How shards are assigned

The CI workflow uses vitest's built-in `--shard=INDEX/TOTAL` flag. Vitest sorts test files deterministically (by file path) and divides them into `TOTAL` equally-sized buckets. Shard `INDEX` runs exactly one bucket, so every test file belongs to exactly one shard and is never run twice or skipped.

With four shards (`TOTAL=4`), files are distributed roughly evenly:

| Shard | Runs |
|-------|------|
| 1/4   | first ~25 % of test files |
| 2/4   | next ~25 % of test files  |
| 3/4   | next ~25 % of test files  |
| 4/4   | last ~25 % of test files  |

The assignment is stable across runs as long as no test files are added or removed. Adding files shifts the distribution, which is expected and harmless.

## Reproducing a shard locally

Run any shard exactly as CI does by passing the same flag:

```bash
# Run shard 2 of 4 locally
npx vitest --run --shard=2/4

# Run with verbose output (matches CI)
npx vitest --run --reporter=verbose --shard=2/4
```

Replace `2` with any value from `1` to `4` to target a specific shard.

## Finding which shard a failing test ran in

Each shard uploads a JUnit XML artifact on completion (even on failure). In GitHub Actions:

1. Open the failing workflow run.
2. Scroll to the **Artifacts** section at the bottom of the Summary page.
3. Download `test-results-shard-N` for the shard you want to inspect.
4. Open `results.xml` — it lists every test case with `classname` and `name` attributes.

Alternatively, look at the job names in the matrix: the failing job is labelled **Test (shard N/4)**, which tells you directly which shard to download.

## Branch protection configuration

Point your branch protection rule at the **`Test Summary`** job, not at the individual shard jobs. Because `Test Summary` runs `if: always()` and exits non-zero when any shard failed, it provides a single, reliable signal regardless of how many shards the matrix contains.

Steps in GitHub repository settings:

1. **Settings → Branches → Branch protection rules** for `main`.
2. Enable **Require status checks to pass before merging**.
3. Add `Test Summary` as a required check.

Do **not** add the individual `Test (shard N/4)` jobs as required checks — they appear as separate entries per matrix value and would need updating whenever the shard count changes.

## What happens when a shard fails

1. The failing shard job exits non-zero and is marked red in the Actions UI.
2. The JUnit artifact for that shard is still uploaded (the upload step runs `if: always()`), so test output is available for inspection.
3. The `Test Summary` job checks `needs.test.result`. If any matrix job failed, `result` is `failure`, and `Test Summary` exits 1.
4. The branch protection rule blocks the PR until the underlying test failures are fixed and all shards pass.

## Adding or changing shard count

To change from 4 shards to N shards, update two places in `.github/workflows/ci.yml`:

- `strategy.matrix.shard` list: `[1, 2, 3, ..., N]`
- The denominator in `--shard=${{ matrix.shard }}/N`

No changes to test files are required. Vitest recalculates ownership automatically.
