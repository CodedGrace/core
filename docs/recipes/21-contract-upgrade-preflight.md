# Recipe: Contract Upgrade Preflight Checks

## Problem

Before submitting an upgrade transaction for a Soroban contract, you need to confirm that:

1. The correct contract exists at the given address (identity check).
2. The deployed version matches the version you expect to be upgrading from.
3. The existing interface is compatible with your application's baseline snapshot.

Running these checks after preparing a transaction is too late — preflight makes the state visible before any transaction is built.

## Solution

Use `runUpgradePreflight` to run all three checks as read-only operations against the Soroban RPC node. The function returns a structured result with a `safe` convenience flag and individual check details. It never submits or prepares a transaction.

## Network and ledger assumptions

- `rpcUrl` must point to a Soroban RPC node serving the network where the contract is deployed.
- The contract must be a Wasm-based contract. SAC (Stellar Asset Contract) addresses are not supported.
- The advisory version string is extracted from the `contractmetav0` custom section of the contract Wasm. Contracts that do not embed this section will produce a `"unknown"` version check status — this is not an error.
- Preflight results are read-only and do not replace contract authorization or audit review.

## Code

```ts
import {
  createSorokitClient,
  runUpgradePreflight,
  buildContractMetadataSnapshot,
} from "sorokit-core";
import type { ContractMethod } from "sorokit-core";

const rpcUrl = "https://soroban-testnet.stellar.org";
const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

// Optional: the methods your application currently relies on.
// Build this snapshot from your last known-good deployment.
const baselineMethods: ContractMethod[] = [
  { name: "transfer", inputs: [{ name: "amount", type: "i128" }], returnType: "bool" },
  { name: "balance",  inputs: [{ name: "addr",   type: "address" }], returnType: "i128" },
];
const baselineSnapshot = buildContractMetadataSnapshot({
  contractId,
  methods: baselineMethods,
  version: "1.0.0",
});

const result = await runUpgradePreflight(rpcUrl, contractId, {
  // The advisory version you expect to be currently deployed.
  expectedVersion: "1.0.0",
  // A fingerprint-pinned snapshot of the interface your code depends on.
  baselineSnapshot,
});

if (result.status === "error") {
  // The contract could not be reached or does not exist.
  console.error("Preflight failed:", result.error.message);
  process.exit(1);
}

const { safe, identity, versionCheck, compatibilityCheck, checkedAt } = result.data;

console.log(`Preflight ran at ${checkedAt}`);
console.log(`Contract: ${identity.contractId}`);
console.log(`Code hash: ${identity.currentCodeHash}`);
console.log(`Deployed version: ${identity.deployedVersion ?? "(none)"}`);

// Version check
switch (versionCheck.status) {
  case "match":
    console.log("✓ Version matches:", versionCheck.deployedVersion);
    break;
  case "mismatch":
    console.warn("✗ Version mismatch:", versionCheck.message);
    break;
  case "unknown":
    console.warn("? Version unknown:", versionCheck.message);
    break;
  case "unchecked":
    console.log("– Version check skipped (no expectedVersion supplied).");
    break;
}

// Compatibility check
if (compatibilityCheck.checked && compatibilityCheck.report) {
  const { status, changes, errors } = compatibilityCheck.report;
  if (status === "identical") {
    console.log("✓ Interface unchanged.");
  } else if (status === "compatible") {
    console.log("✓ Interface compatible. Added methods:", changes.map((c) => c.method));
  } else if (status === "incompatible") {
    console.warn("✗ Interface incompatible:", errors);
  }
} else {
  console.log("– Compatibility check skipped (no baselineSnapshot supplied).");
}

// Final decision
if (!safe) {
  console.error("Upgrade preflight blocked. Review the checks above before proceeding.");
  process.exit(1);
}

console.log("Preflight passed. You may proceed to prepare the upgrade transaction.");
```

## Check outcomes explained

| Check field | Possible values | Meaning |
|---|---|---|
| `versionCheck.status` | `"match"` | Deployed version equals `expectedVersion`. |
| | `"mismatch"` | Deployed version exists but differs — upgrade blocked. |
| | `"unknown"` | Contract has no version metadata — advisory only. |
| | `"unchecked"` | `expectedVersion` was not supplied. |
| `compatibilityCheck.checked` | `false` | No `baselineSnapshot` was supplied. |
| `compatibilityCheck.report.status` | `"identical"` | Fingerprints match; no change. |
| | `"compatible"` | Only non-breaking additions (new methods). |
| | `"incompatible"` | Breaking changes detected — upgrade blocked. |
| | `"missing"` | Candidate metadata could not be resolved. |

## Failure behavior

- When `fetchContractWasm` fails (contract not found, RPC unreachable), `runUpgradePreflight` returns an error result with `code: "CONTRACT_READ_FAILED"`. The upgrade should not proceed.
- A version fetch failure is non-fatal. The version check reports `"unknown"` and the preflight continues.
- The `safe` flag is `false` when `versionCheck.status === "mismatch"` or when `compatibilityCheck.report.compatible === false`. In all other cases `safe` is `true`.
- Preflight results are point-in-time. A contract can be upgraded between your preflight call and your transaction submission. Always verify on-chain state at submission time.
