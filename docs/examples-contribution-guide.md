# Examples Contribution Guide

This guide explains how to validate, update, and review examples in the `examples/` directory. Examples span multiple frameworks and runtime modes; keeping them accurate as the public API evolves requires consistent checks at each stage.

---

## Overview

The `examples/` directory contains reference applications. Each demonstrates a specific integration pattern against the public `sorokit-core` API:

| Example | Framework | Key pattern |
|---------|-----------|-------------|
| `next-serverless` | Next.js / serverless API | Server-side signing, batch operations |
| `react-wallet-connect` | React 18+ / SPA | Wallet connection, balance queries, payment |
| `router-swap` | Vanilla TypeScript / Vite | DEX routing, atomic swap, settlement |
| `transaction-dashboard` | React + Vue components | Transaction timeline, fee analytics |
| `vue-soroban` | Vue 3 / Composition API | Contract invocation, simulation feedback, state streaming |

Examples that require a live wallet or network are labelled **requires credentials** in this guide. All other examples run against fixtures or the public testnet without signing.

---

## Validation commands

Run these from the workspace root before opening or merging a PR that touches examples.

### Typecheck

```bash
# Typecheck the router-swap example (the CI-covered baseline)
npm run typecheck:examples

# Typecheck any other example directly
npx tsc --noEmit -p examples/next-serverless/tsconfig.json
npx tsc --noEmit -p examples/react-wallet-connect/tsconfig.json
npx tsc --noEmit -p examples/vue-soroban/tsconfig.json
npx tsc --noEmit -p examples/transaction-dashboard/tsconfig.json
```

Typecheck must produce zero errors. A type error in an example means the example has drifted from the current public API.

### Core test suite

```bash
npm run test
```

The core test suite does not execute example code directly, but it validates the public exports that examples depend on. A failing core test suite blocks example updates too.

### Lint

```bash
npm run lint
```

The linter covers `src/` only. For examples, run the type checker as the primary correctness check.

---

## Network-free fixture expectations

Most examples can be statically type-checked without a network connection. The following assumptions hold for network-free validation:

- `createSorokitClient()` accepts any `network` value at construction time and does not make network calls during construction.
- `resolveNetwork()` returns a synchronous result with no I/O.
- `createMockClient()` (from `sorokit-core/testing`) provides stub implementations of all client methods; use it in unit tests that must not reach the network.
- Simulation examples that call `client.soroban.simulate()` or `simulateTransaction()` **require an RPC endpoint**. Mock them in tests with `createMockClient()`.

When an example calls a live RPC or Horizon endpoint, label that call with a comment:

```ts
// NETWORK: requires a live testnet RPC endpoint
const result = await client.soroban.simulate(xdr);
```

This makes network dependencies explicit and prevents silent failures in offline CI environments.

---

## Examples that require manual credentials

The following examples make calls that cannot be executed without a funded account or a connected wallet:

| Example | Credential requirement |
|---------|------------------------|
| `next-serverless` | A testnet secret key (`SK...`) in `STELLAR_SECRET_KEY` env var |
| `react-wallet-connect` | Freighter extension installed with a funded testnet account |
| `vue-soroban` | Freighter extension for the invoke path; read-only paths run without credentials |
| `router-swap` | No credentials required for quote simulation; swap execution requires a funded testnet account |

Do not include real secret keys (`S...` strings) in example source. Use environment variables or the public testnet friendbot for funded accounts. Never commit mainnet credentials.

---

## Adding a new example

1. Create a new directory under `examples/` with a descriptive name:

   ```bash
   mkdir examples/my-new-example
   ```

2. Add a `tsconfig.json` that extends the root config and sets `"noEmit": true`:

   ```json
   {
     "extends": "../../tsconfig.json",
     "compilerOptions": {
       "noEmit": true
     },
     "include": ["src/**/*.ts", "src/**/*.tsx"]
   }
   ```

3. Import only from public SDK paths. Never import from `../../src/`:

   ```ts
   // ✅ correct
   import { createSorokitClient } from "sorokit-core";
   import { simulateTransaction } from "sorokit-core/soroban";
   import { createMockClient } from "sorokit-core/testing";

   // ❌ wrong — internal path, subject to change without notice
   import { something } from "../../src/shared/something";
   ```

4. Verify the new example typechecks cleanly:

   ```bash
   npx tsc --noEmit -p examples/my-new-example/tsconfig.json
   ```

5. Add a `README.md` covering:
   - What the example demonstrates
   - Which credential or network requirements apply
   - How to run it locally (if it has a dev server)

6. Add a row to the index table in `examples/README.md`.

7. If the example requires network access to run, label each network call with a `// NETWORK:` comment as described above.

---

## Updating an existing example after an API change

When a public API changes (renamed export, changed signature, removed method), update affected examples before or alongside the API change PR:

1. Run `npx tsc --noEmit -p examples/<name>/tsconfig.json` to identify broken call sites.
2. Fix each error by using the new API. Do not add `// @ts-ignore` or `any` casts to silence errors — fix the root cause.
3. If the change is breaking, update the example's `README.md` to describe the new usage.
4. Re-run typecheck to confirm zero errors.
5. If the example uses `createMockClient()` in tests, update mock method signatures to match the new API.

---

## Reviewing an example PR

When reviewing a PR that adds or modifies an example, verify these properties:

- **Public API only.** No imports from `../../src/` or other internal paths.
- **Result pattern.** SDK methods that return `SorokitResult<T>` must be checked via `result.status === "error"`. No `try/catch` around SDK calls that already return a result type.
- **No hardcoded secrets.** Credentials go in environment variables.
- **Network calls labelled.** Any call that reaches a live endpoint has a `// NETWORK:` comment.
- **Typecheck passes.** The reviewer runs `npx tsc --noEmit -p examples/<name>/tsconfig.json` locally or confirms CI passed.
- **README present.** The example has a README describing what it demonstrates and any credential requirements.

---

## CI coverage

The CI workflow (`ci.yml`) runs `npm run typecheck:examples`, which checks `examples/router-swap`. The other examples are typechecked manually or via direct `tsc` invocations during review.

To add a new example to CI typecheck coverage, add a step to `.github/workflows/ci.yml`:

```yaml
- name: Typecheck examples
  run: |
    npx tsc --noEmit -p examples/router-swap/tsconfig.json
    npx tsc --noEmit -p examples/my-new-example/tsconfig.json
```

---

## See also

- [`examples/README.md`](../examples/README.md) — example index and quick-start instructions
- [`CONTRIBUTING.md`](../CONTRIBUTING.md) — general contribution workflow
- [`docs/testing-strategy.md`](testing-strategy.md) — SDK test organization and writing guidelines
- [`sorokit-core/testing`](../src/testing) — `createMockClient()` and test utilities
