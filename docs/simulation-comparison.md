# Multi-Endpoint Simulation Comparison

> **Opt-in troubleshooting tool.** Provider agreement is **not** a security or correctness guarantee. Use this utility to diagnose discrepancies between RPC nodes, not to validate transaction safety.

## Overview

`compareSimulationEndpoints` runs the same Soroban transaction simulation against multiple configured RPC endpoints concurrently and returns a structured report. The report labels each provider's result and explicitly highlights any fields that differ between providers.

This utility was introduced in issue #377 to help SDK users diagnose situations where different RPC providers return inconsistent fee estimates or resource usage numbers for the same transaction.

## Important Disclaimer

Provider agreement is **not** a security or correctness guarantee. Multiple providers may:

- Share the same underlying data source (e.g. the same archival node or ledger state feed).
- Exhibit correlated failures during network incidents.
- Reflect different ledger states at the moment of simulation due to propagation delays.

**Do not use this utility as a consensus mechanism.** Use it for troubleshooting only.

## Ledger State Differences

Each Soroban RPC node maintains its own view of the ledger. At any given moment, two nodes may be at different ledger heights. This means:

- Resource estimates (CPU instructions, read/write bytes) may legitimately differ between nodes.
- A simulation that succeeds on one node may fail on another if ledger state has advanced.
- Disagreement on resource estimates does **not** indicate a contract bug.

## Configuration

Pass an array of `SimulationEndpoint` objects, each with a human-readable `label` and an RPC `url`:

```typescript
import { compareSimulationEndpoints } from "sorokit-core/soroban";

const report = await compareSimulationEndpoints(transactionXdr, networkPassphrase, [
  { label: "Provider A", url: "https://rpc-a.example.com" },
  { label: "Provider B", url: "https://rpc-b.example.com" },
  { label: "Provider C", url: "https://rpc-c.example.com" },
]);
```

| Parameter            | Type                   | Description                                     |
|----------------------|------------------------|-------------------------------------------------|
| `transactionXdr`     | `string`               | XDR-encoded transaction to simulate             |
| `networkPassphrase`  | `string`               | Network passphrase for all simulations          |
| `endpoints`          | `SimulationEndpoint[]` | Array of labeled RPC endpoints to query         |

## Return Value: `SimulationComparisonReport`

```typescript
interface SimulationComparisonReport {
  transactionXdr: string;
  networkPassphrase: string;
  endpointResults: EndpointSimulationResult[];
  mismatches: SimulationMismatch[];
  allSucceeded: boolean;
  anyFailed: boolean;
  disclaimer: string;
}
```

### `endpointResults`

One entry per endpoint, in the same order as the input array. Each entry contains:

- `label` — the label you configured.
- `url` — the RPC URL that was queried.
- `result` — a `SorokitResult<SimulateTransactionResult>` with status `"ok"` or `"error"`.

Errors from individual providers are **never swallowed**. If a provider's simulation throws an unexpected error, it is wrapped in a structured `SorokitResult` with error code `TX_SIMULATE_FAILED`.

### `mismatches`

An array of `SimulationMismatch` objects. Each mismatch names a field path that differs between at least two endpoints:

```typescript
interface SimulationMismatch {
  field: string;              // e.g. "fee", "resourceUsage.instructions"
  values: Record<string, unknown>; // keyed by endpoint label
}
```

Fields compared include:

| Field path                        | Description                              |
|-----------------------------------|------------------------------------------|
| `status`                          | `"success"`, `"simulation_error"`, or `"error"` |
| `fee`                             | Estimated fee in stroops                 |
| `resourceUsage.instructions`      | CPU instruction count                    |
| `resourceUsage.readBytes`         | Bytes read from ledger                   |
| `resourceUsage.writeBytes`        | Bytes written to ledger                  |
| `resourceUsage.readLedgerEntries` | Number of ledger entries read            |
| `resourceUsage.writeLedgerEntries`| Number of ledger entries written         |
| `feeBreakdown.minResourceFee`     | Minimum resource fee component           |
| `error`                           | Simulation error message (if any)        |

An empty `mismatches` array means every endpoint returned the same values for all compared fields.

### `allSucceeded`

`true` only when every endpoint returned a successful simulation (`status === "ok"` and `data.success === true`).

### `anyFailed`

`true` when at least one endpoint returned a `SorokitResult` with `status === "error"`.

### `disclaimer`

A string that always reads:

> "Provider agreement is not a security or correctness guarantee. Providers may share data sources or exhibit correlated failures. Use this comparison for troubleshooting only."

## Usage Example

```typescript
import { compareSimulationEndpoints } from "sorokit-core/soroban";

const report = await compareSimulationEndpoints(txXdr, networkPassphrase, [
  { label: "SDF Mainnet RPC",   url: "https://soroban-rpc.mainnet.stellar.gateway.fm" },
  { label: "Ankr Mainnet RPC",  url: "https://rpc.ankr.com/stellar_soroban" },
]);

if (report.anyFailed) {
  const failed = report.endpointResults
    .filter((r) => r.result.status === "error")
    .map((r) => `${r.label}: ${r.result.error?.message}`);
  console.error("One or more endpoints failed:", failed);
}

if (report.mismatches.length > 0) {
  console.warn("Simulation mismatch detected:");
  for (const mismatch of report.mismatches) {
    console.warn(`  ${mismatch.field}:`, mismatch.values);
  }
} else {
  console.log("All endpoints agree.");
}

// Always log the disclaimer when acting on comparison results.
console.info(report.disclaimer);
```

## No Automatic Consensus

This utility deliberately does not implement any consensus or majority-vote logic. It is a diagnostic tool. The choice of which provider's result to trust — and how — is left entirely to the caller.
