# Authorization Expiration Detection

Soroban authorization entries carry a ledger sequence number at which they expire. If enough time passes between simulation and submission — due to network congestion, a user confirmation delay, or multi-sig coordination — an entry can expire before the transaction reaches the network, causing an avoidable submission failure.

This document describes how to detect that condition before submission using `checkAuthExpiration` and `checkAuthExpirationBatch`.

---

## Background

When you simulate a Soroban contract invocation, the RPC node returns authorization entries (`SorobanAuthorizationEntry`) that must be signed and re-attached to the transaction. Each address-credential entry includes a `signatureExpirationLedger` field. Once the network ledger sequence reaches that number, the authorization is no longer accepted.

On Stellar mainnet and testnet, a ledger closes approximately every **5 seconds**. A simulation result is typically valid for a few hundred ledgers (roughly 10–30 minutes depending on the RPC node's configured window), but that window can shrink under congestion or when multi-sig participants are slow to respond.

---

## Getting the current ledger sequence

Before calling the validation functions, fetch the current ledger sequence from your RPC provider. With `@stellar/stellar-sdk`:

```typescript
import { rpc } from "@stellar/stellar-sdk";

const server = new rpc.Server("https://soroban-testnet.stellar.org");
const { sequence: currentLedger } = await server.getLatestLedger();
```

Pass `currentLedger` directly to `checkAuthExpiration` or `checkAuthExpirationBatch`.

---

## Validating a single entry

```typescript
import { checkAuthExpiration } from "sorokit-core";

// authEntry is an xdr.SorobanAuthorizationEntry, or its base64-encoded XDR string.
const result = checkAuthExpiration({
  authEntry,
  currentLedger,
});

if (result.status === "error") {
  // Input validation error or XDR decode failure.
  console.error(result.error.code, result.error.message);
} else if (!result.data.valid) {
  // Entry is expired or its expiry could not be determined.
  console.error("Cannot submit:", result.data.message);
  // Re-simulate to get a fresh authorization.
} else {
  const { expiresAtLedger, ledgersRemaining } = result.data.expiry;
  console.log(`Authorization valid — expires at ledger ${expiresAtLedger} (${ledgersRemaining} ledger(s) remaining).`);
}
```

### Return shape

`checkAuthExpiration` returns a `SorokitResult<AuthExpirationCheckResult>`:

| Field | Type | Description |
|-------|------|-------------|
| `expiry.expiresAtLedger` | `number` | The raw expiry ledger from the entry (0 if unknown). |
| `expiry.ledgersRemaining` | `number` | Ledgers until expiry, clamped to 0 when already expired. |
| `expiry.expired` | `boolean` | True when `currentLedger >= effectiveExpiry`. |
| `expiry.expiryKnown` | `boolean` | False when the entry type carries no expiry metadata. |
| `valid` | `boolean` | True only when the entry is not expired and expiry is known. |
| `message` | `string` | Human-readable description of the outcome and suggested action. |

**Missing expiry metadata is not treated as valid.** Source-account credential entries do not carry a `signatureExpirationLedger`. When encountered, `valid` is `false` and `expiryKnown` is `false`. The message tells the caller to re-simulate.

---

## Validating multiple entries at once

```typescript
import { checkAuthExpirationBatch } from "sorokit-core";

const batch = checkAuthExpirationBatch({
  authEntries,   // Array<xdr.SorobanAuthorizationEntry | string>
  currentLedger,
});

if (!batch.allValid) {
  console.error("Expired entries at positions:", batch.expiredIndices);
  // Re-simulate to refresh all authorization entries before retrying.
} else {
  console.log("All authorization entries are valid.");
}
```

`checkAuthExpirationBatch` never throws. Per-entry decode or validation errors are recorded in `results[i]` and the index is added to `expiredIndices`.

---

## Grace period

Network propagation and queue time means a transaction submitted at ledger `N` may not execute until ledger `N+2` or later. Set `gracePeriodLedgers` to treat entries expiring within that window as already expired:

```typescript
const result = checkAuthExpiration({
  authEntry,
  currentLedger,
  gracePeriodLedgers: 5, // reject entries expiring within 5 ledgers (~25 s)
});
```

A value of **2–5** is a reasonable default. A value of 0 (the default) performs a strict boundary check.

The effective expiry is computed as:

```
effectiveExpiry = expiresAtLedger - gracePeriodLedgers
expired         = currentLedger >= effectiveExpiry
```

---

## Full workflow

```typescript
import { rpc, xdr } from "@stellar/stellar-sdk";
import { checkAuthExpirationBatch } from "sorokit-core";

async function submitWithExpirationCheck(
  server: rpc.Server,
  authEntries: xdr.SorobanAuthorizationEntry[],
  submitFn: () => Promise<void>,
): Promise<void> {
  const { sequence: currentLedger } = await server.getLatestLedger();

  const batch = checkAuthExpirationBatch({
    authEntries,
    currentLedger,
    gracePeriodLedgers: 3,
  });

  if (!batch.allValid) {
    throw new Error(
      `Authorization entries at indices [${batch.expiredIndices.join(", ")}] have expired. ` +
      "Re-simulate the transaction before submitting.",
    );
  }

  await submitFn();
}
```

---

## Network assumptions

- Ledger close time is approximately **5 seconds** on Stellar mainnet and testnet. This is an average; under congestion it may be longer.
- `checkAuthExpiration` does not make network calls. The caller must supply a trusted `currentLedger` obtained immediately before submission.
- Clock skew between the client and the network is not accounted for. Fetching `currentLedger` from the same RPC node used for submission is the safest approach.
- The functions in this module are pure and synchronous; network calls are the caller's responsibility.

---

## Error codes

| Code | Condition |
|------|-----------|
| `VALIDATION` | `currentLedger` is not a non-negative integer. |
| `XDR_INVALID` | A base64 string could not be decoded as a `SorobanAuthorizationEntry`. |
