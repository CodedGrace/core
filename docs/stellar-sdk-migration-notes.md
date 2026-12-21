# Stellar SDK Upgrade Migration & Peer Compatibility Notes

A comprehensive guide to supported upstream `@stellar/stellar-sdk` versions, compatibility expectations, breaking XDR shifts, and migration verification checks for `sorokit-core` integrators.

---

## 1. Supported Upstream Versions

`sorokit-core` declares `@stellar/stellar-sdk` as a peer dependency:

| SDK Version | Protocol Support | Compatibility Status | Release Notes / Verification |
|---|---|---|---|
| **`@stellar/stellar-sdk@13.3.0`** | Protocols 20, 21, 22 | âœ… Fully Supported (Target Peer) | Tested in CI; full Soroban RPC v22 support |
| **`@stellar/stellar-sdk@13.2.x`** | Protocols 20, 21 | âœ… Supported | Verified against core XDR types |
| **`@stellar/stellar-sdk@13.0.x - 13.1.x`** | Protocols 20, 21 | âš ï¸  Compatible with deprecations | Simulation response payload differences |
| **`@stellar/stellar-sdk@<13.0.0` (v11/v12)** | Protocol 20 early drafts | â Œ Unsupported | Breaking XDR and RPC class structures |

---

## 2. Compatibility Expectations & SemVer Boundary

### How Sorokit Core Insulates Consumers

`sorokit-core` acts as a framework-agnostic execution layer. While it utilizes `@stellar/stellar-sdk` internally for transaction serialization and XDR handling:

1. **Structured Errors (`SorokitResult<T>`)**: We never throw raw SDK exceptions across the public API boundary. All Horizon or Soroban RPC errors are classified into stable `SorokitErrorCode` enums.
2. **Abstract Wallet Adapters**: Changes to underlying wallet injection APIs (e.g., Freighter API updates) are contained inside adapters.
3. **Stable Common Types**: Account balances, network configurations, and transaction results have permanent TypeScript definitions independent of upstream SDK changes.

---

## 3. Upstream Evolution: Key Breaking Changes (v12 â†’ v13)

When upgrading legacy Stellar projects to `@stellar/stellar-sdk` v13 and `sorokit-core`:

### A. Horizon Server vs. Soroban RPC Separation
- **Old (v11/v12):** Horizon `Server` mixed classical Stellar operations with early Soroban endpoints.
- **New (v13):** Horizon `Server` is dedicated to classic Stellar ledger queries, while `rpc.Server` handles Soroban RPC. `sorokit-core` manages this split transparently through `client.networkConfig`.

### B. Address and ScVal Handling
- **Old (v12):** Manipulated raw `xdr.ScAddress` or keypair buffers directly.
- **New (v13):** Uses `Address` and `nativeToScVal`:
  ```ts
  import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

  // Address conversion
  const scAddress = new xdr.ScVal.scvAddress(
    Address.fromString("GBZXN7PIRZGNMHGA728VY3CW2QEMPLPDGQDPO4P7TXA7SM7DPRWMI2CV").toScAddress()
  );

  // BigInt conversion for i128
  const amountScVal = nativeToScVal(1000000n, { type: "i128" });
  ```

### C. Simulation Response Format
- **v13 Changes:** Simulation results provide granular resource bounds (CPU instructions, memory bytes, and ledger read/write bytes) and an explicit `auth` tree for authorization entries.

---

## 4. Migration Verification Checklist for Integrators

Follow these verification checks when upgrading your project's dependencies:

1. **Audit `package.json`**:
   - Ensure `@stellar/stellar-sdk` matches `^13.0.0` or `13.3.0`.
   - Ensure `@creit.tech/stellar-wallets-kit` is `>=1.0.0` if using browser wallet adapters.
2. **Verify XDR Serialization Roundtrip**:
   - Verify that all custom contract arguments convert to valid `xdr.ScVal` without runtime exceptions.
3. **Check Network Passphrases**:
   - Testnet: `"Test SDF Network ; September 2015"`
   - Mainnet: `"Public Global Stellar Network ; July 2015"`
4. **Execute Compatibility Tests**:
   - Run our automated test suite for XDR and version compatibility:
     ```bash
     npm test src/tests/stellarSdkMigration.test.ts
     ```

---

## 5. Consumer Upgrade Checklist for the Stellar SDK Peer (#327)

Work through this checklist whenever the `@stellar/stellar-sdk` peer dependency moves in a consumer application. It resolves the version, updates the lockfile deliberately, and surfaces upstream breakage as compile or test failures instead of silent runtime changes.

### Step 1 — Read the compatibility signals before changing anything

1. **Peer pin**: Inspect the installed package's declaration:
   ```bash
   node -p "require('sorokit-core/package.json').peerDependencies['@stellar/stellar-sdk']"
   ```
   `sorokit-core` pins an exact upstream version (currently `13.3.0`, see the table in section 1). Installing any other version is outside the tested range.
2. **Supported-version table**: Section 1 of this guide is the authoritative compatibility matrix; treat `Unsupported` rows as compile-time red flags, not runtime advice.
3. **Changelog and workflows**: Read the installed release notes in [`CHANGELOG.md`](../CHANGELOG.md). Upstream dependency updates are additionally exercised by the repository's compatibility and Node matrix workflows (`.github/workflows/compatibility.yml`, `.github/workflows/node-matrix.yml`) before merge, so a released `sorokit-core` has already type-checked, tested, and built against its pinned peer.

### Step 2 — Install the target version and update the lockfile

Pick the version matching the peer pin and record it in the lockfile in the same change:

```bash
# npm
npm install @stellar/stellar-sdk@13.3.0

# yarn
yarn up @stellar/stellar-sdk@13.3.0

# pnpm (lockfile-only update, install later in CI)
pnpm update @stellar/stellar-sdk@13.3.0 --lockfile-only
```

Commit `package.json` together with `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml` so every environment resolves the identical upstream release. Never resolve the peer by hand-editing the lockfile.

### Step 3 — Type-check and run the XDR/transaction compatibility tests

```bash
npm run typecheck
npm test src/tests/stellarSdkMigration.test.ts
```

- `typecheck` fails loudly when upstream renames XDR types or RPC response shapes (`TS2339`, `TS2345`, missing declarations) — fix these before shipping; do not silence them with `any` or `@ts-ignore`.
- `src/tests/stellarSdkMigration.test.ts` verifies ScVal conversions, envelope parsing, and version boundary conditions offline. It requires no network and no credentials.
- Exercise transaction building and Soroban simulation paths in your own suite, since those are where XDR and RPC changes appear first.

### Step 4 — Smoke test against testnet (optional, labeled)

A live smoke check needs **network access** to Horizon/Soroban testnet endpoints and, for signing, a **testnet-only keypair**. Never use a mainnet secret key for upgrade verification:

```bash
RUN_E2E=1 npm test tests/e2e/testnet.test.ts   # requires network access
```

Failures here are reported as structured `SorokitResult` errors with stable `SorokitErrorCode` values — inspect `result.error.code` and `result.error.message`; nothing is swallowed or reported as success.

### Sorokit breaking changes vs. upstream breaking changes

- **Sorokit breaking change**: public exports, `SorokitResult` shapes, or `SorokitErrorCode` values change. The `sorokit-core` version moves, consult [`docs/migration-guide.md`](migration-guide.md) and [`docs/exports-stability.md`](exports-stability.md), and recompile against the new types.
- **Upstream breaking change**: `@stellar/stellar-sdk` types, XDR definitions, or RPC payloads change while the Sorokit public API is unchanged. Your lockfile moved outside the supported range — re-pin to the peer version declared by your installed `sorokit-core` and re-run Step 3.
- Both categories are detected at compile or test time. If an upgrade fails in a way this checklist cannot explain, open an issue with the pinned versions of `sorokit-core` and `@stellar/stellar-sdk`, the failing command, and its output.

---

## 6. Related Test References

- [`src/tests/stellarSdkMigration.test.ts`](../src/tests/stellarSdkMigration.test.ts): Verifies ScVal conversions, XDR envelope parsing, and version boundary conditions.
- [`src/tests/validation.test.ts`](../src/tests/validation.test.ts): Validates address formats, hashes, and network configurations.
