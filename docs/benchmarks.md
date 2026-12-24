# Benchmarks

sorokit-core ships a vitest benchmark suite that tracks the performance of core SDK operations over time. Results are **advisory** — they never block CI or a release.

## Running benchmarks locally

```bash
yarn bench
```

This runs every file matched by vitest's `bench` glob (currently `tests/benchmarks/sdk-operations.bench.ts`). vitest prints ops/sec and the relative margin of error (±%) for each benchmark directly to the terminal.

To capture output as JSON for use with the report script:

```bash
yarn bench --reporter=json --outputFile=benchmark-results.json
```

## Scheduled results on GitHub Actions

The workflow `.github/workflows/benchmarks.yml` runs every **Tuesday at 08:00 UTC** (and on manual `workflow_dispatch`). After each run:

1. Navigate to the **Actions** tab in the repository.
2. Open the **Scheduled Benchmark Regression Report** workflow.
3. Select the run you want to inspect.
4. Download the `benchmark-results-<run_id>` artifact — it contains a `benchmark-results.json` file with the raw vitest output.

## Interpreting the report

After the benchmark run, `scripts/benchmark-report.mjs` prints a table like:

```
Suite: BIP-39 operations
Benchmark                                              ops/sec  ±%        Δ vs base  Status
──────────────────────────────────────────────────────────────────────────────────────────
generateMnemonic (128-bit entropy)                      12,345  ±1.23%       +2.1%  OK ↑
generateMnemonic (256-bit entropy)                       8,901  ±0.98%       -5.0%  OK
validateMnemonic - valid phrase                        234,567  ±0.45%      -22.3%  WARN
```

| Column | Meaning |
|--------|---------|
| **ops/sec** | Operations per second (higher is faster). |
| **±%** | Relative margin of error. Values above ~5% indicate measurement noise. |
| **Δ vs base** | Percentage change compared to the baseline file, if one was provided. |
| **Status** | `OK` — within threshold. `OK ↑` — improved. `WARN` — regressed more than 20%. |

A **WARN** means a benchmark ran more than 20% slower than the baseline. This is a signal to investigate, not a hard failure.

## Environment noise

Shared CI runners are subject to CPU throttling and memory pressure that can skew results by 5–15% between runs. If a benchmark run is unusually noisy (vitest exits non-zero), the workflow logs "Benchmark run was noisy - results are advisory" and continues. Never treat a single noisy run as a confirmed regression — compare multiple runs before acting.

## Updating baselines

To update the baseline used for regression comparisons:

1. Run the benchmarks and produce a fresh results file:

   ```bash
   yarn bench --reporter=json --outputFile=benchmark-results.json
   ```

2. Copy or rename the file to serve as your baseline:

   ```bash
   cp benchmark-results.json benchmark-baseline.json
   ```

3. Pass both files to the report script to verify the delta looks reasonable:

   ```bash
   node scripts/benchmark-report.mjs benchmark-results.json benchmark-baseline.json
   ```

4. Commit `benchmark-baseline.json` if you want it tracked in the repository, or store it as a separate artifact/branch reference if you prefer to keep it out of the main history.
