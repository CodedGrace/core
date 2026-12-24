# Bundle Size Budget

> **Issue**: #302 — Enforce a bundle-size budget for public browser entry points

The `bundle-budget` CI workflow measures the gzip size of every public browser
ESM entry point after each build and fails the job when any entry exceeds its
configured budget.  This prevents accidental size regressions from landing
silently on `main`.

---

## Measured entry points

Only ESM (`.mjs`) files are measured.  These are the files a browser bundler
(Vite, webpack, Rollup) consumes when a consumer imports from `sorokit-core`.
CJS (`.js`) outputs are for Node.js environments and are intentionally excluded.

| Export path | Build output | Rationale |
|---|---|---|
| `sorokit-core` | `dist/index.mjs` | Full SDK barrel — worst-case import |
| `sorokit-core/wallet` | `dist/wallet/index.mjs` | Wallet-connection helpers |
| `sorokit-core/account` | `dist/account/index.mjs` | Account read/write helpers |
| `sorokit-core/lazy` | `dist/lazy/index.mjs` | Registry + `import()` stubs only |
| `sorokit-core/soroban` | `dist/soroban/index.mjs` | Contract encoding, XDR codec |
| `sorokit-core/transaction` | `dist/transaction/index.mjs` | Transaction builder + signing |
| `sorokit-core/network` | `dist/network/index.mjs` | Endpoint registry + failover pool |

An entry point without a corresponding `.mjs` file is **skipped** with a log
note.  Absence of a browser build is not counted as a budget failure.

---

## Compression method

Sizes are measured with **gzip level 9** — the maximum compression level used
by most CDNs and static-file hosts (Cloudflare, Netlify, Vercel).  Level 9
gives a conservative (smaller) number; real-world transfer sizes may be
slightly larger depending on the host's configuration.

The check script (`scripts/check-bundle-size.mjs`) delegates compression to
`node:zlib`'s `gzipSync` with `{ level: 9 }`.

---

## Current budgets

| Entry point | Budget | Rationale |
|---|---|---|
| full SDK | 150 KiB | Upper bound; a consumer importing everything |
| wallet | 50 KiB | Wallet-connection helpers, no heavy crypto |
| account | 40 KiB | Account helpers, no contract codec |
| lazy loader | 5 KiB | Intentionally tiny — registry stubs only (#682) |
| soroban | 60 KiB | Includes XDR codec and contract encoding |
| transaction | 40 KiB | Transaction builder + signing helpers |
| network | 20 KiB | Endpoint pool + registry, no heavy deps |

Budgets are intentionally set above the current measured sizes to allow normal
organic growth.  The initial headroom is roughly 20-30% over the measured
baseline at the time the budget was introduced.

---

## Updating a budget

When a budget needs to increase legitimately (new feature, upgraded dependency
with a larger footprint), follow these steps:

1. **Justify the increase** in your PR description.  Include the previous and
   new gzip sizes, what caused the growth, and why it cannot be avoided.

2. **Edit `scripts/check-bundle-size.mjs`** — change the `budget` field (in
   bytes) for the affected entry.  Keep the comment that explains why the
   budget is set to that value.

3. **Update this table** in `docs/bundle-budget.md` to reflect the new budget
   and add a row to the history section below.

4. Get a review from at least one maintainer before merging.

### Budget change history

| Date | Entry | Old budget | New budget | Reason |
|---|---|---|---|---|
| 2025-01-01 | _(initial budgets)_ | — | see table above | #302 |

---

## Reading the step summary in a PR

After the `Bundle Size Budget` workflow runs, open the **Summary** tab of the
workflow run.  You will see a table like:

| Entry point | gzip (KiB) | Budget (KiB) | Status |
|---|---|---|---|
| `full SDK` | 98.4 | 150.0 | check |
| `wallet` | 31.2 | 50.0 | check |
| `soroban` | 44.7 | 60.0 | check |
| ... | ... | ... | ... |

A passing status means the entry is within budget.  A failing status means it
has exceeded its budget and the job has failed — the PR cannot be merged until
the size is reduced or the budget is updated with justification.

---

## Size delta reporting

When the workflow runs on a pull request it attempts to download the most
recent `bundle-size-report.json` from the target branch (`main` or `develop`)
and passes it to the script as a baseline.  The script then prints the delta
for each entry alongside the absolute size:

```
[bundle-size] PASS 44.7 KiB gzip (budget 60.0 KiB)  soroban  delta +1.2 KB (+2.8%)
```

Delta reporting is **informational only** — it never causes the job to fail.

### When to be concerned

A size delta of more than **+5%** on any entry point warrants a comment on
the PR asking the author to explain the increase.  Deltas under 5% are
considered normal variation from dependency updates or minor feature additions.

A delta of **more than 10%** on a sub-entry (e.g. `network`, `lazy`) should
be treated as a likely accidental import of a heavier module and investigated
before merging.

---

## Machine-readable report

Every run writes `bundle-size-report.json` to the working directory and
uploads it as a CI artifact (retained for 30 days).  The format is:

```json
{
  "timestamp": "2025-01-15T12:00:00.000Z",
  "entries": [
    {
      "name": "full SDK",
      "file": "dist/index.mjs",
      "gzipBytes": 100761,
      "budget": 153600,
      "pass": true
    }
  ]
}
```

This artifact can be consumed by external tooling (dashboards, size-trend
graphs) without parsing log output.
