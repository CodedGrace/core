# Recipe 28 – Comparing Contract Resource Footprints

After a contract change, the question that matters for cost and capacity is
concrete: did the new build read or write more ledger entries, move more bytes,
burn more CPU instructions, or cost more in fees? This recipe compares two
simulation or snapshot resource reports and reads the answer per metric.

## Prerequisites

```ts
import {
  simulateTransaction,
  footprintFromSimulation,
  compareResourceFootprints,
} from "sorokit-core";
```

---

## 1. Capture a footprint for each side

Simulate the same invocation against each build of the contract, branch on the
result, and wrap the successful simulations as labeled samples. Ledger and
network context is recorded so the comparison can state where each side came
from:

```ts
const beforeSim = await simulateTransaction(rpcUrl, passphrase, xdrBefore);
if (beforeSim.status === "error") throw new Error(beforeSim.error.message);

const before = footprintFromSimulation("before-refactor", beforeSim.data, {
  contractId: CONTRACT_ID,
  ledger: 5000,
  network: "testnet",
});
if (before.status === "error") throw new Error(before.error.message);
```

`footprintFromSimulation` refuses to build a sample from a failed simulation or
from a success response that carried no resource usage — re-simulate instead of
comparing an invented footprint. Snapshot reports work too: any object shaped
as `{ label, resourceUsage, fee?, context? }` can be compared directly.

## 2. Compare and read each metric with its unit

```ts
const comparison = compareResourceFootprints(before.data, after.data);
if (comparison.status === "error") {
  throw new Error(comparison.error.message);
}

for (const metric of comparison.data.metrics) {
  console.log(
    metric.label,            // "CPU instructions", "Ledger bytes read", …
    metric.unit,             // "cpu-instructions", "bytes", "ledger-entries", "stroops"
    metric.status,           // "measured" | "missing-before" | "missing-after" | "missing"
    metric.before, metric.after, metric.delta, metric.deltaPercent,
  );
}

if (comparison.data.resourceUseIncreased) {
  console.warn("Compute or storage usage grew:", comparison.data.increased);
}
```

Compared metrics, always in this order: CPU instructions (`cpu-instructions`),
ledger bytes read and written (`bytes`), ledger entries read and written
(`ledger-entries`), and the estimated fee (`stroops`). Measured metrics carry
`before`, `after`, a signed `delta`, and a two-decimal `deltaPercent` whenever
the before-side is non-zero.

## 3. Handle missing measurements

A metric present on only one side is reported as `missing-before`,
`missing-after`, or `missing`, and every such key is listed in
`missingMeasurements`. Nothing is defaulted to zero — treat the listing as a
queue of simulations to re-run before trusting the comparison:

```ts
if (comparison.data.missingMeasurements.length > 0) {
  console.warn("Re-capture these measurements:", comparison.data.missingMeasurements);
}
```

## Compatibility and failure behavior

- Samples must carry a non-empty `label` and a `resourceUsage` record; anything
  else returns a typed `INVALID_CONFIG` error.
- When both samples declare a contract id, the ids must match — comparing two
  different contracts returns an error rather than a meaningless delta.
- `resourceUseIncreased` covers compute and storage metrics only; a fee-only
  increase (for example, higher inclusion fees on a congested ledger) does not
  by itself indicate the contract got heavier.
- Deltas are pure arithmetic on the supplied numbers; the comparison adds no
  timestamps or ambient state, so the same inputs always yield the same output.

## Runtime and network assumptions

The comparison itself performs no I/O — no RPC, Horizon, or ledger access. Each
side's numbers come from whatever simulation or snapshot you captured, so pin
the RPC URL and network passphrase per sample and record the ledger sequence:
resource usage is measured against a specific ledger state, and comparing
samples captured far apart in the ledger or on different networks can reflect
ledger-state drift rather than your contract change. Resource deltas are
diagnostics for capacity planning; they complement, and never replace, contract
authorization or audit review.
