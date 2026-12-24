# Soroban Error Recovery Matrix

Common Soroban failures grouped by category, each with the correct recovery action: retry, user action, or configuration fix.

> **Rule:** Never retry blindly. A transaction that failed on-chain may already have been applied. Always check transaction status before resubmitting.

## How to read this matrix

Each entry lists:
- **Error / condition** — the SDK error code or error message pattern to match.
- **What happened** — a plain explanation of the failure cause.
- **Recovery type** — one of: **Retry** (safe to retry after the described action), **User action** (the user or caller must fix something), **Config fix** (a configuration or deployment issue).
- **Recommended action** — the specific step to take.
- **Example** — a code snippet using public SDK types.

---

## Simulation failures

| Error / condition | What happened | Recovery type | Recommended action |
|---|---|---|---|
| `TX_SIMULATE_FAILED` + XDR message | Transaction XDR is malformed | User action | Fix argument encoding before retrying. Do not resubmit the same XDR. |
| `TX_SIMULATE_FAILED` + timeout message | RPC request timed out | Retry | Wait for the RPC endpoint to recover, then retry with a fresh simulation. |
| `TX_SIMULATE_FAILED` + network message | Network connectivity issue | Retry | Verify the RPC endpoint URL is correct, then retry after connectivity is restored. |
| `SimulateTransactionResult.success === false` | Contract returned a simulation error | User action | Inspect `SimulateTransactionResult.error`, fix the call arguments or contract state, then resimulate. Do not submit. |
| `SimulateTransactionResult.warning` present | Resource fields missing from RPC response | User action | Fee estimates are unreliable. Re-run the simulation or use `strictResourceValidation: true` to surface the issue as a hard error. |

### Example: handling simulation failures correctly

```typescript
import { simulateTransaction } from "sorokit-core/soroban";
import type { SorokitError } from "sorokit-core";

const result = await simulateTransaction(rpcUrl, networkPassphrase, transactionXdr);

if (result.status === "error") {
  const { code, message } = result.error;
  if (code === "TX_SIMULATE_FAILED") {
    if (/xdr|malformed/i.test(message)) {
      // User action: fix encoding, do not retry the same XDR.
      console.error("Fix argument encoding:", message);
    } else if (/timeout/i.test(message)) {
      // Retry: wait and retry with a fresh simulation.
      console.warn("RPC timeout — retry after backoff:", message);
    } else if (/network|connect/i.test(message)) {
      // Retry: restore connectivity first.
      console.warn("Network error — check endpoint:", message);
    } else {
      console.error("Simulation failed:", code, message);
    }
  }
  return;
}

const sim = result.data;

if (!sim.success) {
  // User action: inspect the error from the contract, do not submit.
  console.error("Contract simulation error:", sim.error);
  return;
}

if (sim.warning) {
  // Warning: resource estimates may be incomplete.
  console.warn("Incomplete resource data:", sim.warning);
}

console.log("Estimated fee (pre-flight):", sim.fee, "stroops");
// Always label fee as an estimate — it is not a confirmed transaction outcome.
```

---

## Authorization failures

| Error / condition | What happened | Recovery type | Recommended action |
|---|---|---|---|
| `INVALID_AUTH` | Signature is invalid or authorization envelope is malformed | User action | Re-sign the transaction with the correct key. Do not retry with the same signed XDR. |
| `UNAUTHORIZED` (contract error code 5) | Caller does not have the required admin or signer role | User action | Ensure the invoking account has the required privileges. Contact the contract admin if the role needs to be granted. |
| Auth entry count mismatch | Simulation returned auth entries that were not all signed | User action | Collect all required auth entries from the simulation result before signing and submitting. |

### Example: handling authorization failures

```typescript
import { decodeContractError, FACTORY_CONTRACT_ERRORS } from "sorokit-core/soroban";
import type { SorokitError } from "sorokit-core";

function handleAuthError(error: SorokitError): void {
  if (error.code === "INVALID_AUTH") {
    // User action: re-sign with the correct key.
    console.error("Invalid auth — re-sign with the correct signing key.");
    return;
  }

  // Decode contract-level UNAUTHORIZED errors.
  const decoded = decodeContractError(error.cause, FACTORY_CONTRACT_ERRORS);
  if (decoded.decoded && decoded.code === "UNAUTHORIZED") {
    console.error("Contract unauthorized:", decoded.message);
    if (decoded.remediation) console.info("Remediation:", decoded.remediation);
    return;
  }

  console.error("Auth error:", error.code, error.message);
}
```

---

## Resource limit failures

| Error / condition | What happened | Recovery type | Recommended action |
|---|---|---|---|
| `RESOURCE_LIMIT_EXCEEDED` | Contract call exceeded CPU, memory, or ledger entry budget | Config fix | Reduce contract work per call: batch fewer operations, simplify logic, or split into multiple calls. This is not a transient failure — retrying the same call will not succeed. |
| `K_INVARIANT_VIOLATED` (router error code 7) | Swap would break pool invariant | User action | Refresh pool state and recalculate amounts before retrying. |
| `ROUTER_INSUFFICIENT_LIQUIDITY` | Pool reserves too low for the requested amount | User action | Reduce the swap amount or choose a different route. Do not retry with the same parameters. |

### Example: distinguishing resource errors from transient failures

```typescript
import { decodeContractError, ROUTER_CONTRACT_ERRORS } from "sorokit-core/soroban";
import type { SorokitError } from "sorokit-core";

function handleResourceError(error: SorokitError): void {
  if (error.code === "RESOURCE_LIMIT_EXCEEDED") {
    // Config fix: do NOT retry — the same call will fail again.
    console.error(
      "Resource limit exceeded. Reduce contract work before retrying:",
      error.message,
    );
    return;
  }

  // Check for contract-level resource errors via the error map.
  const decoded = decodeContractError(error.cause, ROUTER_CONTRACT_ERRORS);
  if (decoded.decoded) {
    console.error("Contract error:", decoded.message);
    if (decoded.remediation) console.info("Remediation:", decoded.remediation);
    // Remediation is defined in ROUTER_CONTRACT_ERRORS — not a blind retry.
    return;
  }

  console.error("Resource error:", error.code, error.message);
}
```

---

## Storage expiration failures

| Error / condition | What happened | Recovery type | Recommended action |
|---|---|---|---|
| Contract entry expired | The contract's ledger entry has passed its TTL | Config fix | Use `calculateStorageRent` to check expiry, then `renewContractStorage` to extend the TTL before the next call. |
| Footprint entry expired during execution | A ledger entry referenced in the footprint expired between simulation and submission | Retry | Re-simulate the transaction to get a fresh footprint, then sign and submit. |
| `estimatedRenewalCostStroops` is 0 | Entry is already expired | User action | The entry cannot be renewed; the contract must be redeployed or the data must be re-initialized. |

### Example: checking and renewing contract storage

```typescript
import { calculateStorageRent, renewContractStorage } from "sorokit-core/soroban";
import type { StorageRentResult } from "sorokit-core/soroban";

async function ensureStorageAlive(
  contractId: string,
  rpcUrl: string,
  networkPassphrase: string,
  sourcePublicKey: string,
): Promise<void> {
  const rentResult = await calculateStorageRent(contractId, { rpcUrl, networkPassphrase });

  if (rentResult.status === "error") {
    console.error("Could not check storage rent:", rentResult.error.message);
    return;
  }

  const { entries } = rentResult.data;

  for (const entry of entries) {
    if (entry.remainingLedgers < 1000) {
      if (entry.estimatedRenewalCostStroops === 0) {
        // User action: entry already expired, cannot be renewed.
        console.error("Entry already expired — contract must be redeployed:", entry.keyXdr);
        continue;
      }

      // Config fix: extend TTL before the next call.
      const renewal = await renewContractStorage(
        contractId,
        entry.keyXdr,
        { rpcUrl, networkPassphrase, sourcePublicKey },
      );

      if (renewal.status === "ok") {
        console.log(
          "Storage TTL extended. Submit this XDR to apply:",
          renewal.data.operationXdr,
        );
        // Note: this returns an unsigned XDR — sign and submit separately.
      } else {
        console.error("Renewal failed:", renewal.error.message);
      }
    }
  }
}
```

---

## Common mistakes to avoid

| Mistake | Why it is wrong | Correct approach |
|---|---|---|
| Retry a `success: false` simulation result | The contract rejected the call — retrying with identical args will fail again. | Fix arguments or contract state, then resimulate. |
| Submit after a `success: false` simulation | The on-chain result will be an error; fees are still charged. | Never submit a transaction that failed simulation. |
| Treat `sim.fee` as the final transaction fee | The fee shown by simulation is a pre-flight estimate. Network congestion can change it. | Use the simulated fee as the starting point; pass it to the transaction builder and accept a margin. |
| Retry an `INVALID_AUTH` error immediately | The same signed XDR will fail again. | Re-sign with the correct key before retrying. |
| Retry a `RESOURCE_LIMIT_EXCEEDED` error | The contract logic is the cause — network conditions are not. | Reduce per-call work in the contract or the caller. |
| Check transaction status and re-submit without sequence refresh | The sequence number may already be used. | Fetch the account's current sequence before rebuilding. |

---

## Recovery type quick reference

| Recovery type | Meaning | Example |
|---|---|---|
| **Retry** | Safe to retry after the described preparatory action (wait, refresh, re-simulate). Never retry the identical request without the fix. | Timeout → wait and re-simulate |
| **User action** | The caller or end user must fix something: encoding, signing, auth, or amount. | XDR malformed → fix args |
| **Config fix** | A deployment or configuration issue: resource budget, TTL, or endpoint URL. Usually not fixable at runtime without code changes. | Resource limit → reduce contract work |

## See also

- [`contractErrors.ts`](../src/soroban/contractErrors.ts) — `decodeContractError`, `FACTORY_CONTRACT_ERRORS`, `ROUTER_CONTRACT_ERRORS`
- [`rpcErrorMapper.ts`](../src/soroban/rpcErrorMapper.ts) — `classifySorobanRpcError`, `mapSorobanRpcError`
- [`simulateTransaction.ts`](../src/soroban/simulateTransaction.ts) — `simulateTransaction`, `extractResourceUsage`, `validateResourceUsageResponse`
- [`storageExpiration.ts`](../src/soroban/storageExpiration.ts) — `calculateStorageRent`, `renewContractStorage`
- [Recipe: Soroban contract invoke](./recipes/04-soroban-invoke.md) — full invoke pipeline with error handling
