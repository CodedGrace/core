# Supported Runtime and Browser Compatibility

Sorokit Core is a framework-agnostic, universal TypeScript SDK engineered to run consistently across Node.js server runtimes, modern browsers, and edge compute platforms.

## Tested Runtime Matrix

All runtimes listed below are verified in continuous integration ([CI Workflow](https://github.com/neche-alt/core/blob/main/.github/workflows/ci.yml)):

| Environment | Supported Versions | Status | Verified Features & Notes |
|-------------|-------------------|--------|---------------------------|
| **Node.js** | `18.x`, `20.x`, `22.x` (LTS) | ✅ Tier 1 Supported | Dual ESM (`import`) / CommonJS (`require`), native `fetch`, native `AbortController`, `node:crypto` / `WebCrypto`. |
| **Modern Browsers** | Chrome ≥ 100, Firefox ≥ 100, Safari ≥ 15, Edge ≥ 100 | ✅ Tier 1 Supported | Standard ECMAScript 2022+, `window.crypto.getRandomValues`, `localStorage` persistence with memory fallback. |
| **Edge Runtimes** | Cloudflare Workers, Vercel Edge, AWS Lambda | ✅ Tier 2 Supported | Stateless SDK operations, Soroban RPC queries, transaction construction, and offline signing. |

### Minimum API Requirements

Regardless of environment, the host runtime must supply:
1. **`fetch`**: For Horizon and Soroban RPC HTTP requests. Present natively in Node.js 18+ and all modern browsers. Can be overridden per-client via `options.fetchFn`.
2. **`AbortController`**: For request timeout cancellation and deadline enforcement.
3. **Cryptographically Secure Random Generation**: Web Crypto `crypto.getRandomValues` in browser/edge, or `crypto.randomBytes` in Node.js.

```ts
import { getRuntimeCapabilities, isBrowser, isNode } from "sorokit-core/shared";

const caps = getRuntimeCapabilities();
console.log(`Environment: ${caps.environment}`);
console.log(`Fetch available: ${caps.hasFetch}`);
console.log(`Storage available: ${caps.hasStorage}`);
```

---

## Peer Dependencies and Optional Requirements

Sorokit Core separates core requirements from specialized optional adapters to minimize bundle footprint:

### 1. Mandatory Peer Dependency

- **`@stellar/stellar-sdk` (13.3.0)**:
  - Required for core Stellar protocol primitives, Keypair operations, and XDR encoding/decoding.
  - Must be installed in every host project:
    ```bash
    npm install @stellar/stellar-sdk@13.3.0
    ```

### 2. Optional Peer Dependencies

- **`@walletconnect/sign-client` (`>=2.0.0`)**:
  - **Purpose**: Enables QR-code and deep-link mobile wallet connections via `WalletConnectAdapter`.
  - **Requirement**: Optional. If not installed, core SDK features and other wallet adapters function normally.
  - **Failure behavior**: If `WalletConnectAdapter.connect()` is called without the peer installed, it returns a structured error:
    `SorokitErrorCode.WALLET_CONNECT_FAILED` ("WalletConnect requires @walletconnect/sign-client. Install it: npm install @walletconnect/sign-client").
  - **Installation** (only if using WalletConnect):
    ```bash
    npm install @walletconnect/sign-client
    ```

- **`@creit.tech/stellar-wallets-kit` (`>=1.0.0`)**:
  - **Purpose**: Powering `SwkSignAdapter` and third-party wallet aggregators.
  - **Requirement**: Optional. Native browser adapters (`FreighterAdapter`, `LobstrAdapter`, `XBullAdapter`, `HanaAdapter`, `AlbedoAdapter`) do not require this package.
  - **Installation** (only if using Stellar Wallets Kit):
    ```bash
    npm install @creit.tech/stellar-wallets-kit
    ```

---

## Browser-Only Features & Guard Semantics

Certain wallet integrations rely on browser-specific window injection (`window.freighter`, `window.xbull`) or pop-up communication (`window.open`, `postMessage`).

### Browser-Only Adapters

The following adapters require a browser environment:
- `FreighterAdapter`
- `LobstrAdapter`
- `XBullAdapter`
- `HanaAdapter`
- `AlbedoAdapter`

### Guard Semantics in Non-Browser Runtimes

When called in Node.js or SSR contexts:
1. `adapter.isAvailable()` immediately returns `false`.
2. Calling `adapter.connect()` or `adapter.signTransaction()` immediately returns a failed `SorokitResult` with:
   - `status`: `"error"`
   - `error.code`: `SorokitErrorCode.WALLET_BROWSER_ONLY`
   - `error.message`: `"<AdapterName> requires a browser environment."`
3. No exceptions are thrown and server execution is not interrupted.

```ts
import { FreighterAdapter } from "sorokit-core/wallet";

const adapter = new FreighterAdapter();
if (!adapter.isAvailable()) {
  console.log("Freighter is not available in this runtime (e.g. Node.js server or extension missing).");
}
```

---

## Storage and SSR Compatibility

In browser runtimes, session persistence and key metadata default to `window.localStorage`. To ensure safety during Server-Side Rendering (SSR) and inside sandboxed iframes (where `localStorage` access may throw a `SecurityError`), Sorokit Core automatically detects access errors and transparently falls back to an in-memory storage provider (`MemoryStorage`).

---

## TypeScript Module Resolution and Consumer Configuration (#329)

`sorokit-core` publishes a Node.js conditional `exports` map. Every subpath exposes three conditions: `types` (declarations), `import` (ESM, `.mjs`), and `require` (CommonJS, `.js`). Which file a consumer receives depends on the module format its own compilation targets, so a mismatched `module`/`moduleResolution` pair selects a different file and produces confusing errors such as `TS1479`, `TS2307`, `ERR_PACKAGE_PATH_NOT_EXPORTED`, or `ERR_REQUIRE_ESM`.

### Resolution Mode Compatibility Table

| Consumer target | `"module"` | `"moduleResolution"` | Selected condition | Resulting file | Notes |
|---|---|---|---|---|---|
| Node.js ESM (`"type": "module"`) | `node16` or `nodenext` | `node16` or `nodenext` | `import` | `dist/<entry>.mjs` | Recommended for modern Node 18+ services. Conditions and file extensions behave exactly as at runtime. |
| Node.js CommonJS | `commonjs` | `node16` or `nodenext` | `require` | `dist/<entry>.js` | Uses the same `exports` map; only the resolved condition differs. Do not mix with `import` syntax without `esModuleInterop`. |
| Bundlers (Vite, webpack 5+, esbuild, Rollup) | `esnext` or `preserve` | `bundler` | `import` | `dist/<entry>.mjs` | Requires package `exports` support (all listed bundlers have it). Keeps `import` syntax without emitting Node-style extensions. |
| Legacy TypeScript | any | `node10` / `node` | none (walks `main`/`types`) | `dist/index.js` | Deprecated by TypeScript. Ignores subpath exports entirely, so `sorokit-core/wallet` fails to resolve with `TS2307`. Migrate to `node16`, `nodenext`, or `bundler`. |

Because the published package ships dual builds for every entry point, both Node formats and every bundler mode above resolve the same public symbols; only the underlying file differs.

### Consumer Configuration Examples

Node.js ESM service (`tsconfig.json`):

```json
{
  "compilerOptions": {
    "module": "node16",
    "moduleResolution": "node16",
    "strict": true
  }
}
```

```ts
import { createSorokitClient } from "sorokit-core";
import { FreighterAdapter } from "sorokit-core/wallet";
```

Node.js CommonJS service (`tsconfig.json`):

```json
{
  "compilerOptions": {
    "module": "commonjs",
    "moduleResolution": "node16",
    "esModuleInterop": true,
    "strict": true
  }
}
```

```ts
import { createSorokitClient } from "sorokit-core";
import { estimateFee } from "sorokit-core/transaction";
```

Bundler-based browser application (`tsconfig.json`):

```json
{
  "compilerOptions": {
    "module": "esnext",
    "moduleResolution": "bundler",
    "strict": true
  }
}
```

```ts
import { connectWallet } from "sorokit-core/wallet";
import type { WalletAdapter } from "sorokit-core/wallet";
```

### Troubleshooting Resolution Failures

| Symptom | Cause | Fix |
|---|---|---|
| `ERR_PACKAGE_PATH_NOT_EXPORTED` when importing `sorokit-core/<deep path>` | The path is not in the `exports` map. Only the subpaths in [`docs/exports-stability.md`](exports-stability.md) are public. | Import a declared subpath (for example `sorokit-core/wallet`, not `sorokit-core/dist/wallet/index.js`). |
| `TS2307: Cannot find module 'sorokit-core/wallet'` | `moduleResolution` is `node10`/`node`, which ignores `exports`. | Switch to `node16`, `nodenext`, or `bundler`. |
| `TS1479: ... can only be default-imported using esModuleInterop` | CommonJS consumer compiled without interop. | Set `"esModuleInterop": true`, or use namespace imports. |
| Two SDK instances / `instanceof` failures | The same package loaded through both the `import` and `require` conditions in one process. | Pick one module format per process boundary and keep the lockfile pinned to a single `sorokit-core` version. |

### Automated Consumer Validation

Each module format is validated against the published package in CI:

- `tests/consumer-exports/` holds consumer fixtures compiled against the built package through the real `exports` map: `consumer-fixture.ts` (Node ESM, `module: node16`), `consumer-fixture-cjs.ts` (Node CommonJS, `module: commonjs`), and `consumer-fixture-bundler.ts` (bundler mode, `moduleResolution: bundler`).
- `tests/consumer-exports/consumer-fixture-broken.ts` deliberately imports a non-exported member and must fail to compile, proving the check rejects bad imports instead of silently passing.
- `scripts/validate-consumer-types.js` compiles all four fixtures (three positive, one negative) and is exercised by `src/tests/consumer-exports.test.ts` in the normal test job.

---

## Linking Compatibility Claims to CI Coverage

Compatibility is continuously validated in the project's GitHub Actions pipeline ([`.github/workflows/ci.yml`](https://github.com/neche-alt/core/blob/main/.github/workflows/ci.yml)):
- **Node.js Automated Test Suite**: Full unit, property, and integration tests executed against Node.js LTS.
- **Simulated Browser Suite**: Browser-specific APIs and DOM bindings executed in a simulated browser environment via `jsdom` (`src/tests/*.jsdom.test.ts`).
- **TypeScript Strict Validation**: `npm run typecheck` asserts type definitions across both ESM and CommonJS consumer surfaces.
