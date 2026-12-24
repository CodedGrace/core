# TTL-Aware Contract Data Reads

Soroban persistent and instance storage entries expire at a known ledger sequence
(`liveUntilLedgerSeq`). Applications should distinguish three states:

| State | Meaning |
|---|---|
| `"present"` | Entry exists and has not expired at the current ledger |
| `"expired"` | Entry exists in the response but its TTL has elapsed |
| `"missing"` | Entry was not in the RPC response (never written or already archived) |

## Classifying entry state

```ts
import { classifyContractDataTtl, buildContractDataTtlResult } from "sorokit-core";

// Low-level classification
const state = classifyContractDataTtl(latestLedger, entry?.liveUntilLedgerSeq);
// → "present" | "expired" | "missing"

// Full result with remainingLedgers
const result = buildContractDataTtlResult(latestLedger, entry?.liveUntilLedgerSeq);
// → { ttlState, liveUntilLedgerSeq?, remainingLedgers?, latestLedger }
```

## Reading with TTL awareness

```ts
import { readContractDataWithTtl } from "sorokit-core";
import { rpc as SorobanRpc, Address, xdr } from "@stellar/stellar-sdk";

const rpc = new SorobanRpc.Server(rpcUrl);
const key = xdr.LedgerKey.contractData(/* ... */);
const response = await rpc.getLedgerEntries(key);
const entry = response.entries[0];

const result = readContractDataWithTtl(
  response.latestLedger,
  entry?.liveUntilLedgerSeq,
  {
    errorOnExpired: true,  // return error instead of ok for expired entries
    errorOnMissing: false, // report missing as ok with ttlState: "missing"
  },
);

if (result.status === "error") {
  // Entry is expired — renew before using
  console.error(result.error.message);
} else {
  const { ttlState, remainingLedgers } = result.data;
  if (ttlState === "missing") {
    // Data was never written or has been archived
  }
}
```

## Renewal guidance

> **Inspection vs. Extension:** Reading TTL (`classifyContractDataTtl`,
> `readContractDataWithTtl`, `calculateStorageRent`) is read-only and free.
> Extending TTL (`renewContractStorage` / `ExtendFootprintTTL`) is a
> state-mutating transaction that incurs fees and requires simulation and
> signing. The `estimatedRenewalCostStroops` field returned by
> `calculateStorageRent` is only a rough pre-simulation heuristic — always
> simulate the built transaction before signing.
>
> See [Contract Data TTL Extension Policy and Fees](./contract-ttl-extension-policy.md)
> for the full decision workflow, simulation and fee budget checks, durability
> rules, and handling of expired or unavailable ledger entries.

```ts
import {
  shouldRenewContractData,
  calculateStorageRent,
  evaluateTtlExtensionPolicy,
  evaluateTtlExtensionFee,
  renewContractStorage,
  simulateTransaction,
} from "sorokit-core";

const rentResult = await calculateStorageRent([contractId], { rpcUrl, networkPassphrase });
if (rentResult.status === "ok") {
  const entry = rentResult.data.entries[0];
  const decision = evaluateTtlExtensionPolicy(
    rentResult.data.ledgerSequence,
    entry?.liveUntilLedgerSeq || undefined,
    { renewThresholdLedgers: 10_000, extendToLedgers: 100_000, durability: "instance" },
  );
  if (decision.status === "ok" && decision.data.action === "extend") {
    const renewal = await renewContractStorage(
      contractId,
      decision.data.recommendedExtendTo!,
      renewOptions,
    );
    if (renewal.status === "ok") {
      const sim = await simulateTransaction(rpcUrl, networkPassphrase, renewal.data.operationXdr);
      if (sim.status === "ok") {
        const feeCheck = evaluateTtlExtensionFee(sim.data, 5_000_000n);
        // Sign and submit only when feeCheck.status === "ok" && feeCheck.data.approved
      }
    }
  }
}
```

## Safe refresh considerations

- **Do not cache stale reads.** When `ttlState === "expired"`, the data may have been
  reset by the protocol. Treat it as unavailable and renew before trusting values.
- **Missing ≠ expired.** A missing entry was never written or has been permanently
  removed; renewing it will not restore data. Check whether the contract must first
  re-initialise the entry.
- **Race window.** Between reading TTL and completing a renewal transaction, the entry
  may expire. Set `thresholdLedgers` conservatively (at least 2–3× the expected
  submission latency in ledgers).

## Wall-clock TTL projection

Ledger TTL values measure progression in ledger sequence numbers, not wall-clock time.
`projectTtlExpiry` converts remaining ledgers to an approximate wall-clock expiry using
an explicit close-time assumption. The assumption defaults to 5 seconds per ledger
(Stellar's target), but networks vary — always state which assumption you used.

```ts
import { projectTtlExpiry } from "sorokit-core";

const result = projectTtlExpiry(
  {
    liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
    latestLedger: response.latestLedger,
    ledgerCloseTimeSeconds: 5, // Testnet/Mainnet target; adjust for your network
  },
);

if (result.status === "error") {
  // TTL missing or invalid inputs — handle before proceeding
  console.error(result.error.message);
} else {
  const { projectedExpiryDate, remainingLedgers, assumptions, warning } = result.data;
  if (warning) console.warn(warning); // ledger data may be stale
  console.log(`Expires ~${projectedExpiryDate} (±network variance)`);
  console.log(`Based on: ${assumptions.note}`);
}
```

> **Note:** `projectedExpiryDate` is an approximation. Ledger close times vary by
> network conditions. Do not rely on this value for contract authorization decisions;
> use it for display and renewal scheduling only.
