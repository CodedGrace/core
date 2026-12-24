# Flaky Test Detection

This document explains the automated flaky-test detection system added in [#303](https://github.com/AlienScroll78/core/issues/303).

---

## What it does

The detection system runs the full test suite multiple times and compares results across runs. It classifies every test into one of three categories:

| Category | Meaning |
|---|---|
| **Flaky** | Passed in some runs, failed in others — non-deterministic behaviour. |
| **Consistently failing** | Failed in every run — a real, reproducible regression. |
| **Clean** | Passed in every run — no action needed. |

A flaky test is different from a consistently failing test. A consistently failing test has a known, stable failure that shows up every time. A flaky test has a hidden dependency — on timing, global state, test-execution order, or an external service — that only surfaces occasionally. Flaky tests are often harder to debug because they do not reproduce reliably.

---

## When the workflow runs

The workflow lives at `.github/workflows/flaky-detection.yml` and triggers on two events:

- **Weekly schedule**: every Wednesday at 07:00 UTC.
- **Manual dispatch**: from the GitHub Actions UI, with an optional `runs` input (default: 3).

---

## How to trigger it manually

1. Go to **Actions** → **Flaky Test Detection** in the GitHub UI.
2. Click **Run workflow**.
3. Optionally set **Number of test runs** (1–10; default 3).
4. Click the green **Run workflow** button.

---

## How the workflow is structured

```
test-runs (matrix: [1, 2, 3])
  └─ Run vitest with --reporter=json, upload vitest-run-N.json

analyze (needs: test-runs)
  └─ Download all JSON artifacts
  └─ node scripts/detect-flaky.mjs
  └─ Write GitHub step summary
  └─ Upload flaky-evidence-<run_id> artifact (30-day retention)
```

Each test run job has `continue-on-error: true`, so all three runs complete regardless of failures and the analysis job always has evidence to work with.

---

## Reading the evidence artifacts

After the workflow finishes, open the run in the GitHub Actions UI and find:

- **`flaky-evidence-<run_id>`** — a zip containing `vitest-run-1.json`, `vitest-run-2.json`, and `vitest-run-3.json` (one per run). These are the raw vitest JSON reporter outputs.
- **Step summary** on the `analyze` job — a formatted table showing which tests are flaky, consistently failing, or clean.

To read a JSON file locally:

```bash
# After downloading and unzipping the artifact:
cat vitest-run-2.json | node -e "
  const d = JSON.parse(require('fs').readFileSync('/dev/stdin','utf8'));
  d.testResults.forEach(f => {
    f.assertionResults.filter(t => t.status !== 'passed').forEach(t =>
      console.log(f.name, '|', t.fullName, '|', t.status)
    );
  });
"
```

---

## Running the detection script locally

```bash
# Default: 3 runs, all tests
node scripts/detect-flaky.mjs

# Custom run count
node scripts/detect-flaky.mjs --runs 5

# Target specific files
node scripts/detect-flaky.mjs --runs 5 --test-pattern "tests/network/*.test.ts"
```

The script writes `vitest-run-{n}.json` files in the working directory and prints a report to stdout. It exits with:

- **0** — all tests clean across all runs.
- **1** — at least one flaky test found.
- **2** — at least one consistently-failing test (and no flaky tests).

---

## Quarantine procedure for flaky tests

When a test is identified as flaky:

1. **Open a tracking issue** with the label `flaky-test`. Include the evidence artifact link and the run ID so the failure is reproducible by anyone reading the issue.

2. **Quarantine the test immediately** by marking it `.skip` in the source file. This prevents it from blocking CI for the rest of the team while the root cause is investigated.

   ```ts
   // TODO(#<issue>): flaky — timing dependency on shared state; quarantined.
   it.skip("my flaky test", () => { ... });
   ```

3. **Investigate the root cause**. Common causes:
   - Shared mutable state between tests (use `beforeEach` / `afterEach` to reset).
   - Timing-dependent assertions (use deterministic mocking instead of `setTimeout`).
   - External service calls in unit tests (mock them).
   - Test-order dependencies (each test should be fully self-contained).

4. **Fix the root cause**, remove the `.skip`, and confirm the test passes cleanly in multiple consecutive local runs before opening a PR.

5. **Close the tracking issue** once the fix merges and the next scheduled detection run shows the test as clean.

---

## Keeping the detection script accurate

The script reads vitest's JSON reporter format (`--reporter=json`). If you upgrade vitest to a version that changes the JSON schema, update `categorizeResults` in `scripts/detect-flaky.mjs` and the corresponding unit tests in `tests/flaky-detection.test.ts`.
