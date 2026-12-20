# Contract Storage TTL and Restoration Decisions

Soroban contract instance and persistent storage entries expire. An entry is
live only until the ledger sequence reported as `liveUntilLedgerSeq`; after that
sequence the entry is archived and its data is gone from ledger state. This
guide covers inspecting TTL, deciding urgency, and handling restoration
failures with the `sorokit-core` public API.

## Ledger-based limits and uncertainty

TTL is denominated in ledgers, not wall-clock time:

- A ledger closes roughly every few seconds, but the cadence is not guaranteed.
  Convert ledgers to time only as an estimate, never as a deadline.
- `remainingLedgers` is computed against the `latestLedger` the RPC node
  reported. That value can lag the true closed ledger, so the real remaining TTL
  is equal or lower. Budget a safety margin rather than renewing at the last
  moment.
- `estimatedRenewalCostStroops` on storage entries is an estimate derived from
  remaining TTL. The actual cost is only known from simulating the renewal
  transaction.

## Stage 1 — read-only TTL inspection (no credentials, no transaction)

`calculateStorageRent` batches one `getLedgerEntries` RPC call per contract and
returns the live ledger sequence plus per-entry TTL data. It performs no
transaction, signs nothing, and requires only an RPC endpoint and network
passphrase.

```ts
import { calculateStorageRent } from "sorokit-core";

// Network requirement: a Soroban RPC endpoint for a read-only ledger-entry
// query. Credential requirement: none — this stage never signs anything.
const rent = await calculateStorageRent(
  [contractId],
  { rpcUrl, networkPassphrase },
);

if (rent.status === "error") {
  // NETWORK_ERROR is retryable; every other failure here is terminal for the
  // inspection step and must be surfaced, not swallowed.
  console.error(rent.error.code, rent.error.message);
} else {
  for (const entry of rent.data.entries) {
    console.log(
      entry.contractId,
      entry.liveUntilLedgerSeq,
      entry.remainingLedgers,
      entry.estimatedRenewalCostStroops,
    );
  }
}
```

### Distinguishing expired entries from archived ones

When the node does not return an entry, `calculateStorageRent` reports
`liveUntilLedgerSeq: 0` and `remainingLedgers: 0`. That sentinel is ambiguous:
the entry may have expired and been archived, or it may never have been written.
To separate the cases, classify the raw RPC response with the TTL helpers, which
are pure functions and run without any network access:

```ts
import {
  classifyContractDataTtl,
  buildContractDataTtlResult,
  readContractDataWithTtl,
  shouldRenewContractData,
} from "sorokit-core";

// latestLedger comes from the RPC getLedgerEntries response; liveUntilLedgerSeq
// is undefined when the entry was not present in that response.
const ttlState = classifyContractDataTtl(latestLedger, liveUntilLedgerSeq);
// → "present" | "expired" | "missing"

const annotated = buildContractDataTtlResult(latestLedger, liveUntilLedgerSeq);
// → { ttlState, liveUntilLedgerSeq?, remainingLedgers?, latestLedger }

// Read with explicit failure policy for callers that must not use stale data.
const checked = readContractDataWithTtl(latestLedger, liveUntilLedgerSeq, {
  errorOnExpired: true,
  errorOnMissing: false,
});
```

- `"present"` — the entry exists and has not expired at `latestLedger`.
- `"expired"` — the entry was present but its TTL has elapsed. An entry whose
  `liveUntilLedgerSeq` equals the current ledger is already expired; the
  boundary is inclusive.
- `"missing"` — the node did not return the entry. Renewal cannot restore data
  that was never written; the contract must write the entry again.

`readContractDataWithTtl` returns `CONTRACT_READ_FAILED` errors for expired or
missing entries only when you opt in with `errorOnExpired` / `errorOnMissing`.
Without those options the state is reported as data, so a caller cannot mistake
an expired read for a healthy one without checking `ttlState`.

### Estimating urgency

```ts
import { shouldRenewContractData } from "sorokit-core";

// Advisory threshold: renewal is recommended at or below the threshold. The
// boundary is inclusive, so remainingLedgers === thresholdLedgers returns true.
if (shouldRenewContractData(entry.remainingLedgers, 10_000)) {
  // Move to Stage 2 with enough lead time to survive ledger cadence variance
  // and submission latency.
}
```

## Stage 2 — restoration transaction (approval and credentials required)

Renewal is a separate, transactional stage. `renewContractStorage` assembles an
`ExtendFootprintTTL` transaction envelope for a contract's persistent instance
entry; it does not sign or submit anything. The caller signs the returned
envelope with a wallet and submits it.

```ts
import { renewContractStorage } from "sorokit-core";

// Network requirements: an RPC endpoint and a Horizon endpoint. Credential
// requirement: the account named by publicKey must sign the returned envelope.
const renewal = await renewContractStorage(contractId, 100_000, {
  rpcUrl,
  horizonUrl,
  networkPassphrase,
  publicKey,
});

if (renewal.status === "error") {
  console.error(renewal.error.code, renewal.error.message);
} else {
  // renewal.data.operationXdr holds the ExtendFootprintTTL envelope and
  // renewal.data.suggestedSequence holds the sequence used as the source.
  // Sign operationXdr with the wallet, then submit the signed envelope.
}
```

`extendByLedgers` is a relative TTL delta counted from the last closed ledger —
for example `100_000` ledgers — never an absolute ledger sequence number.

## Restore failure handling

- `NETWORK_ERROR` — the RPC or Horizon call failed. Retry with backoff; the
  transaction was never built, so retrying is safe.
- `ACCOUNT_NOT_FOUND` / `ACCOUNT_FETCH_FAILED` — the renewal source account
  could not be loaded from Horizon. The account must exist and be funded on the
  target network before renewal can proceed.
- `TX_BUILD_FAILED` — the `ExtendFootprintTTL` envelope could not be assembled.
  This is an input error; correct the contract id or extension value and retry.
- Submission failures after signing are reported by the submission API you use
  (`TX_SUBMIT_FAILED`, `TX_SEQUENCE_CONFLICT`); rebuild from a fresh
  `suggestedSequence` rather than resubmitting the same envelope.

Restoration has protocol limits the SDK cannot bypass. Extending TTL keeps a
live entry live. It does not resurrect an entry that already expired and was
archived: for an expired entry the contract must write the value again before
the TTL can be extended. Treat reads that report `"expired"` as unavailable —
never surface stale entry data as if it were current — and treat `"missing"` as
a separate condition requiring an explicit write decision.

## Deterministic fixture example

The classification helpers are pure, so expiry decisions can be tested without a
network:

```ts
import {
  classifyContractDataTtl,
  readContractDataWithTtl,
} from "sorokit-core";

const LATEST_LEDGER = 50_000;

const live = classifyContractDataTtl(LATEST_LEDGER, 51_000); // "present"
const boundary = classifyContractDataTtl(LATEST_LEDGER, 50_000); // "expired"
const archived = classifyContractDataTtl(LATEST_LEDGER, undefined); // "missing"

const expiredRead = readContractDataWithTtl(LATEST_LEDGER, 49_999, {
  errorOnExpired: true,
});
if (expiredRead.status === "error") {
  // CONTRACT_READ_FAILED: the entry expired and must not be used as data.
}
```

See `src/tests/storage-ttl-decision-guide.test.ts` for the fixture-based checks
this guide is validated with, and
[TTL-aware contract data reads](./ttl-aware-contract-reads.md) for the
underlying read API.
