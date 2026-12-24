# Contract Data TTL Extension Policy and Fees

Soroban contract storage entries (instance, persistent, and temporary) carry a time-to-live (`liveUntilLedgerSeq`). Inspecting an entry's TTL tells you how many ledgers remain, **not** whether extending it is safe, what the actual network fee will be, or whether a different operation (`RestoreFootprint`) is required.

This guide defines a safe, explicit decision workflow for Soroban client and backend applications using `sorokit-core`.

> **Scope & Security Boundary:** `sorokit-core` provides Soroban client tooling and diagnostics — it does **not** ship a production smart contract. SDK diagnostics, TTL classification, and fee policy helpers are advisory safeguards and do **not** replace contract-level authorization design, keeper/budget controls, or formal smart contract security audit review.

---

## 1. Inspection vs. Extension

Keep read-only TTL inspection strictly separate from state-mutating TTL extension:

| Phase | SDK Helpers | Network Impact | Cost / Signing | Failure Behavior |
|---|---|---|---|---|
| **Inspection (read-only)** | `getLedgerEntries`, `calculateStorageRent`, `classifyContractDataTtl`, `readContractDataWithTtl`, `evaluateTtlExtensionPolicy` | Single read against Soroban RPC | Free; no signature or sequence increment | Returns `SorokitResult` error on RPC/validation failure |
| **Preparation & Simulation** | `renewContractStorage`, `simulateTransaction`, `summarizeSimulationDiagnostics`, `evaluateTtlExtensionFee` | Horizon `loadAccount` + Soroban RPC `simulateTransaction` | Pre-flight only; no ledger state change | Must fail closed — never submit an unsimulated or failed simulation |
| **Extension (state-mutating)** | Sign assembled XDR + submit transaction | Consumes fee-payer sequence and writes new TTL to ledger | Pays inclusion fee + Soroban resource/rent fee; requires source-account signature | Verify confirmation on-chain; handle sequence/fee errors explicitly |

### Important Semantics of `extendTo`

`Operation.extendFootprintTtl({ extendTo })` — and therefore `renewContractStorage(contractId, extendByLedgers, options)` — expects a **relative ledger duration** measured from the last closed ledger (LCL), **not** an absolute ledger sequence number.

- Passing `100_000` means "ensure the entry remains live for at least `100_000` ledgers past the current ledger" (~5.8 days at ~5 s/ledger).
- If the entry's current TTL already exceeds `LCL + extendTo`, the operation is a no-op for that entry (it never shortens TTL), though you still pay the base inclusion fee if submitted.

---

## 2. Handling Expired and Unavailable Ledger Entries

TTL inspection produces three distinct states (`"present"`, `"expired"`, `"missing"`), and the safe action depends on both state and **storage durability**:

| Durability | `"present"` (above threshold) | `"present"` (at/below threshold) | `"expired"` (`liveUntilLedgerSeq <= latestLedger`) | `"missing"` (not returned by RPC) |
|---|---|---|---|---|
| **Persistent** | `action: "none"` | `action: "extend"` (`ExtendFootprintTTL`) | `action: "restore_required"` — `ExtendFootprintTTL` **cannot** revive an expired persistent entry; you must simulate and submit **`RestoreFootprint`** first. | `action: "unavailable"` — never written, already archived outside node lookup, or unavailable from RPC. Do not blindly extend. |
| **Instance** | `action: "none"` | `action: "extend"` (`ExtendFootprintTTL`) | `action: "restore_required"` — contract instance (and code) must be restored via **`RestoreFootprint`** before invoking or extending. | `action: "unavailable"` — contract may not exist on this network or RPC state is incomplete. |
| **Temporary** | `action: "none"` | `action: "extend"` (`ExtendFootprintTTL`) | `action: "unavailable"` — expired temporary entries are permanently evicted and **cannot** be restored. | `action: "unavailable"` — never written or already evicted. |

Use `evaluateTtlExtensionPolicy` to encode these rules explicitly:

```ts
import { evaluateTtlExtensionPolicy } from "sorokit-core";

const decision = evaluateTtlExtensionPolicy(latestLedger, entry?.liveUntilLedgerSeq, {
  renewThresholdLedgers: 17_280, // ~1 day buffer at ~5s/ledger
  extendToLedgers: 518_400,      // ~30 days relative from LCL
  durability: "persistent",
});

if (decision.status === "error") {
  // Invalid ledger or policy configuration — fix config, do not fall back.
  throw new Error(decision.error.message);
}

switch (decision.data.action) {
  case "none":
    // Healthy TTL; no transaction required.
    break;
  case "extend":
    // Proceed to build + simulate ExtendFootprintTTL.
    break;
  case "restore_required":
    // Expired persistent/instance entry — route to RestoreFootprint workflow.
    break;
  case "unavailable":
    // Missing entry or expired temporary entry — surface to operator/caller.
    break;
}
```

---

## 3. Simulation and Fee Estimation Workflow

Never sign or submit a TTL extension using only `BASE_FEE` or the heuristic `estimatedRenewalCostStroops` from `calculateStorageRent`.

- `calculateStorageRent(...).entries[i].estimatedRenewalCostStroops` is a **rough pre-simulation heuristic** only. Actual rent fees depend on ledger entry byte size, network rent-rate parameters, persistent vs. temporary rent multipliers, and current ledger congestion.
- Always run **RPC simulation** (`simulateTransaction`) on the built `ExtendFootprintTTL` transaction, inspect resource and fee diagnostics (`summarizeSimulationDiagnostics`), and check the simulated fee against an explicit `maxFeeStroops` policy cap (`evaluateTtlExtensionFee`) before assembling and signing.

### Step-by-Step Safe Workflow

```ts
import {
  calculateStorageRent,
  evaluateTtlExtensionPolicy,
  evaluateTtlExtensionFee,
  renewContractStorage,
  simulateTransaction,
  summarizeSimulationDiagnostics,
} from "sorokit-core";

// 1. Inspect current TTL (read-only)
const rent = await calculateStorageRent([contractId], { rpcUrl, networkPassphrase });
if (rent.status === "error") {
  return rent; // Preserve original RPC error; do not return a success fallback.
}

const entry = rent.data.entries[0];
const liveUntil = entry && entry.liveUntilLedgerSeq > 0 ? entry.liveUntilLedgerSeq : undefined;

// 2. Decide action based on durability and policy thresholds
const decision = evaluateTtlExtensionPolicy(rent.data.ledgerSequence, liveUntil, {
  renewThresholdLedgers: 17_280,
  extendToLedgers: 172_800,
  durability: "instance",
});
if (decision.status === "error") return decision;
if (decision.data.action !== "extend") {
  // Explicitly handle "none", "restore_required", or "unavailable".
  return decision;
}

// 3. Build unsigned ExtendFootprintTTL transaction
const built = await renewContractStorage(
  contractId,
  decision.data.recommendedExtendTo!,
  { rpcUrl, networkPassphrase, horizonUrl, publicKey: feePayerPublicKey },
);
if (built.status === "error") return built;

// 4. Simulate against Soroban RPC to obtain authoritative footprint and resource fees
const sim = await simulateTransaction(rpcUrl, networkPassphrase, built.data.operationXdr, {
  strictResourceValidation: true,
});
if (sim.status === "error") return sim;

const diagnostics = summarizeSimulationDiagnostics(sim.data);
const feeCheck = evaluateTtlExtensionFee(sim.data, 5_000_000n /* 0.5 XLM cap */);
if (feeCheck.status === "error") return feeCheck;

if (!feeCheck.data.approved) {
  // Exceeded policy fee budget — abort cleanly and alert operator.
  throw new Error(feeCheck.data.reason);
}

// 5. Assemble with simulation transactionData/minResourceFee, sign with fee payer, and submit.
// (Diagnostics completeness: diagnostics.completeness === "complete")
```

### Failure Handling Rules

- **Failed simulation (`simulation.success === false`):** `evaluateTtlExtensionFee` returns `SorokitErrorCode.SOROBAN_SIMULATION_FAILED`. Never fall back to signing with `BASE_FEE`.
- **Incomplete RPC response:** Enable `strictResourceValidation: true` on `simulateTransaction` (or inspect `diagnostics.completeness`) if your policy requires complete resource metrics before automated signing.
- **Invalid policy inputs:** Negative thresholds, non-positive `extendToLedgers`, or malformed `maxFeeStroops` return `SorokitErrorCode.VALIDATION` immediately.

---

## 4. Authorization and Operational Cost Implications

- **Protocol-level footprint operations (`ExtendFootprintTTL`, `RestoreFootprint`):** Any funded Stellar account can pay the fee to extend or restore a contract ledger entry by signing the transaction as the source account. These host-level operations do **not** execute contract Wasm code or require contract admin authorization.
- **Contract-level TTL extensions (`env.storage().*.extend_ttl(...)`):** When TTL is bumped inside a contract invocation, any contract-defined `require_auth()` rules still apply and must be audited as part of the contract itself.
- **Keeper / relayer budget controls:** Automated backend keepers extending TTLs on behalf of users should enforce per-transaction `maxFeeStroops`, per-contract allowlists, and rate limits so a misconfigured contract or rent spike cannot drain the fee-payer account.

---

## 5. Network and Ledger Assumptions

- **Ledger close time:** Stellar Mainnet and Testnet average ~5 seconds per ledger (~17,280 ledgers/day, ~518,400 ledgers/30 days). Actual close times vary slightly under network load.
- **Protocol TTL bounds:** Each network enforces protocol-level `minPersistentEntryTTL`, `minTempEntryTTL`, and `maxEntryTTL` ledger settings (which can change via validator upgrades). Requesting an `extendToLedgers` value above the network's `maxEntryTTL` will fail simulation or be rejected by validators.
- **Inspection-to-submission race window:** Ledgers continue closing between `getLedgerEntries` inspection and transaction inclusion. Set `renewThresholdLedgers` with at least 2–3× your expected signing, queueing, and submission latency (and much higher for manual or multi-sig approval workflows).
- **RPC lag:** An RPC node slightly behind the network tip may report a smaller `latestLedger` than validators; always verify with fresh simulation right before signing.
