# Performance and Bundle Size Measurement Guide

This guide describes how to run bundle size checks, execute performance benchmarks, record relevant environment metadata, and interpret results for Sorokit Core contributors.

---

## 1. Quick Command Reference

| Task | Command | Purpose | Gate vs Informational |
|---|---|---|---|
| **Bundle size check** | `npm run size:check` | Verifies gzip sizes of root and subpaths against budgets | **Release Gate (Blocking)** |
| **Comprehensive bundle analysis** | `npm run analyze:bundle` | Analyzes tree-shaking, dead exports, and breakdown | **Informational** (or `--ci` blocking) |
| **Micro-benchmarks** | `npm run bench` | Measures operations/sec and latency percentiles via Vitest | **Informational** |
| **Budget regression tests** | `npm run test -- src/tests/budget-regression.test.ts` | Asserts key operations stay within latency budgets | **Release Gate (Blocking)** |
| **Unused export scan** | `npm run analyze:unused` | Scans for unused internal declarations | **Informational** |

---

## 2. Release Gates vs. Informational Metrics

To maintain high throughput without blocking PRs on hardware variances, metrics are strictly classified into **release gates** and **informational metrics**:

### Release Gates (CI Blocking)
These checks run in continuous integration and **must pass** before code can merge:

1. **Root Package Gzip Budget (< 150 KiB)**:
   - Target: `dist/index.mjs`
   - Maximum allowed: `150 KiB` gzip.
   - Purpose: Prevents dependency inflation and keeps the full barrel import bounded.
2. **Subpath Package Budgets**:
   - `dist/wallet/index.mjs`: `< 50 KiB` gzip.
   - `dist/account/index.mjs`: `< 40 KiB` gzip.
   - `dist/lazy/index.mjs`: `< 5 KiB` gzip.
3. **Tree-Shaking Isolation**:
   - Standalone subpaths (`dist/wallet`, `dist/account`, `dist/lazy`) must not import or reference the root barrel (`dist/index`).
4. **Budget Regression Suite (`src/tests/budget-regression.test.ts`)**:
   - Core CPU and memory operations must execute within baseline bounds (on reference Node 20 environment with a maximum allowable regression margin of 20%):
     - `validateAssetCode` / `validateAssetIssuer`: `< 0.5ms` per call
     - `validateTokenAsset` / `normalizePairId`: `< 0.5ms` per call
     - `validateTransaction`: `< 10ms` per call
     - `createSorokitClient`: `< 50ms` per call

### Informational Metrics (Advisory / Trend Tracking)
These checks provide deep diagnostic visibility into performance characteristics but do not fail the build on incidental hardware fluctuations:

1. **Vitest Benchmarks (`npm run bench`)**:
   - Measures operations per second (ops/sec), p75, p99, and margin of error across XDR parsing, fee calculation, result type constructors, and client calls.
   - Tracked across releases to detect long-term macro trends.
2. **Dead Code and Export Health (`npm run analyze:bundle`)**:
   - Reports symbol distribution, export metadata, and unused exports across submodules.
3. **Heap & Memory Profiles**:
   - Evaluates baseline memory consumption and garbage collection impact under high iteration loops.

---

## 3. Running Size Checks

### Fast Budget Check
Run the budget validation script after building the project:

```bash
npm run build
npm run size:check
```

Output:
```text
PASS full SDK: 124.3 KiB gzip (budget 150 KiB)
PASS wallet: 38.1 KiB gzip (budget 50 KiB)
PASS account: 29.4 KiB gzip (budget 40 KiB)
PASS lazy loader: 2.1 KiB gzip (budget 5 KiB)
```

### In-Depth Bundle Analysis
To inspect individual symbol sizes, unminified bytes, and module breakdowns:

```bash
npm run analyze:bundle -- --threshold 5
```

Options:
- `--threshold <KB>`: Filter exports exceeding the given size in KiB (default: 5 KiB).
- `--json`: Output raw machine-readable JSON for CI artifact ingestion.
- `--verbose, -v`: Display full symbol breakdown.
- `--ci`: Exit with code 1 if dead code or budget violations are detected.

---

## 4. Running Benchmarks & Regression Tests

### Micro-Benchmarks
Execute the Vitest benchmarking suite:

```bash
npm run bench
```

This exercises pure computational operations (without network round-trips) using deterministic mocks.

### Budget Regression Suite
Run the regression test suite:

```bash
npm run test -- src/tests/budget-regression.test.ts --reporter=verbose
```

---

## 5. Recording Environment Details

Benchmark numbers and bundle checks are sensitive to runtime conditions. When recording benchmark results or proposing threshold adjustments in pull requests, contributors should capture the following environment details:

```ts
import { captureBenchmarkEnvironment } from "sorokit-core";

const env = captureBenchmarkEnvironment();
console.log(JSON.stringify(env, null, 2));
```

Expected environment payload:
```json
{
  "runtime": "node",
  "nodeVersion": "v20.18.0",
  "platform": "win32",
  "arch": "x64",
  "heapUsedBytes": 32541280,
  "heapTotalBytes": 45613056,
  "timestamp": "2026-11-26T18:00:00.000Z"
}
```

### Recommended Checklist for PR Benchmark Submissions:
- [ ] Node.js version (LTS recommended, e.g. Node 20.x or 22.x)
- [ ] Operating System and CPU architecture (e.g. Linux x86_64, macOS aarch64, Windows x64)
- [ ] Build status: compiled with `npm run build` prior to measurement
- [ ] Baseline vs PR comparison table for any modified operations

---

## 6. Browser Import Selection and the Published Export Map (#328)

Every public entry point is a subpath import resolved through the `exports` map in `package.json`. Choosing a subpath instead of the root barrel is what keeps browser bundles small: bundlers can then drop the modules the application never imports, because the standalone entries do not reference the root bundle (enforced by the tree-shaking check in `scripts/check-bundle-size.mjs`).

### Supported Entry Points for Browser Builds

| Import | Purpose | Browser suitability | Gzip budget (CI gate) |
|---|---|---|---|
| `import { … } from "sorokit-core"` | Root barrel: client, adapters, result helpers | Usable, but pulls the widest surface | 150 KiB (`dist/index.mjs`) |
| `import { createSorokitClient } from "sorokit-core/core"` | Client construction only | Preferred minimal client entry | Covered by the root budget |
| `import { FreighterAdapter } from "sorokit-core/wallet"` | Wallet adapters, connection state, signing | Preferred wallet entry | 50 KiB (`dist/wallet/index.mjs`) |
| `import { getBalances } from "sorokit-core/account"` | Account loading, balances, streaming | Preferred account entry | 40 KiB (`dist/account/index.mjs`) |
| `import { estimateFee } from "sorokit-core/transaction"` | Transaction building, fees, submission | Preferred transaction entry | Covered by the root budget |
| `import { invokeContract } from "sorokit-core/soroban"` | Contract read/invoke/deploy, events | Only when contracts are used | Covered by the root budget |
| `import { resolveNetwork } from "sorokit-core/network"` | Network config, circuit breaker, rate limits | Browser-safe | Covered by the root budget |
| `import { formatAmount } from "sorokit-core/shared"` | Validation, stroop conversion, amount formatting | Browser-safe, dependency-light | Covered by the root budget |
| `import { validateAddress } from "sorokit-core/utility"` | Standalone validation and rate limiting | Browser-safe, dependency-light | Covered by the root budget |
| `import { loadModule } from "sorokit-core/lazy"` | Deferred loading of optional modules | Best cold-start entry | 5 KiB (`dist/lazy/index.mjs`) |
| `import { authenticateSep10 } from "sorokit-core/integration"` | SEP integrations (beta tier) | Large surface; prefer `sorokit-core/lazy` + `loadModule("integration")` | Covered by the root budget |
| `import { createMockClient } from "sorokit-core/testing"` | Test doubles | **Not for browser bundles** — testing tier, development only | none |

`sorokit-core/compliance` is a Node-oriented entry (audit trails) and is not intended for browser bundles; nothing in it is required by the browser entries above.

### Tree-Shaken Import Examples

Only the code behind the imported entry reaches the bundle:

```ts
// Wallet feature only — the account/soroban surfaces are tree-shaken away.
import { FreighterAdapter, connectWallet } from "sorokit-core/wallet";

const adapter = new FreighterAdapter();
if (!adapter.isAvailable()) {
  // Structured failure (WALLET_BROWSER_ONLY) — never a thrown exception.
  console.log("Freighter is unavailable in this runtime.");
}
```

```ts
// Amount formatting without any client, wallet, or contract code.
import { formatAmount, xlmToStroops } from "sorokit-core/shared";
```

```ts
// Optional integrations stay out of the initial bundle until requested.
import { loadModule } from "sorokit-core/lazy";

const integration = await loadModule("integration");
if (integration.status === "error") {
  console.error(integration.error.code, integration.error.message);
} else {
  const auth = await integration.data.authenticateSep10(/* … */);
}
```

Optional peer dependencies follow the same rule: install `@walletconnect/sign-client` or `@creit.tech/stellar-wallets-kit` only when the corresponding adapters are used, and keep `@opentelemetry/api` out of browser builds unless telemetry is explicitly initialized. The mandatory peer is `@stellar/stellar-sdk@13.3.0`.

### Reproducible Measurement Workflow

All measurements below are deterministic and offline: they gzip the built `dist/` files at compression level 9 and never contact the network or require credentials. Only `npm install` (or `yarn install`) needs registry access.

```bash
npm install
npm run build          # produces dist/*.mjs and declarations
npm run size:check     # release gate: gzip budgets + tree-shaking isolation
npm run analyze:bundle # informational: per-export sizes and dead-code report
```

Representative `npm run size:check` output (exact byte counts vary per release; budgets do not):

```text
PASS full SDK: 124.3 KiB gzip (budget 150 KiB)
PASS wallet: 38.1 KiB gzip (budget 50 KiB)
PASS account: 29.4 KiB gzip (budget 40 KiB)
PASS lazy loader: 2.1 KiB gzip (budget 5 KiB)
```

To attach machine-readable numbers to a pull request, run the analyzer with JSON output:

```bash
npm run analyze:bundle -- --json --threshold 5
```

Interpreting the results:

- **A subpath import that grows past its budget fails `size:check`.** Fix it by narrowing the entry's re-exports; do not raise the budget without a measured justification recorded in this guide.
- **A standalone entry referencing `dist/index` fails the tree-shaking check.** That means the subpath silently re-imported the root barrel and defeated subpath selection.
- **`analyze:bundle` reports unused exports and per-symbol estimates.** Treat `--ci` mode as blocking only for dead code and budget violations; per-symbol estimates are informational.
- **When reporting numbers, include the environment checklist from section 5** so regressions can be compared against the reference Node 20 environment.

