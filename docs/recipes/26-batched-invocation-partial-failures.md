# Recipe 26 – Partial-Failure Semantics for Batched Contract Invocations

`invokeBatchContracts` runs each Soroban call through the full prepare → sign →
submit → poll pipeline. When only part of the batch fails, you need to know
exactly which calls committed and which did not — without pretending the batch
was atomic. This recipe shows how the batch result distinguishes batch-level
from call-level failures, and how to react to each.

## Prerequisites

```ts
import {
  invokeBatchContracts,
  summarizeBatchContractResults,
} from "sorokit-core";
```

---

## 1. Batch-level vs call-level failures

The outer `SorokitResult` reports **batch-level** problems only — conditions
rejected before any invocation runs:

| Batch-level failure | Error code | Behavior |
|---|---|---|
| More than `BATCH_INVOCATION_LIMIT` (20) invocations | `BATCH_INVOCATION_FAILED` | Returns before any network I/O; `error.context.parameters` records `batchSize` and `batchInvocationLimit` |

Everything that happens **per call** — a failed simulation, a wallet signature
rejection, an RPC submission error, a thrown error — is reported inside the
ok result's `data` array, in invocation order:

```ts
const result = await invokeBatchContracts(
  rpcUrl,
  networkConfig,
  horizonUrl,
  invocations,
  signFn,
);

if (result.status === "error") {
  // Batch-level rejection: nothing was simulated, signed, or submitted.
  console.error(result.error.code, result.error.message, result.error.context);
  return;
}

const summary = summarizeBatchContractResults(result.data);
console.log(summary.outcome); // "all-succeeded" | "partial-failure" | "all-failed" | "empty"
console.log(summary.succeeded, "/", summary.total);
console.log(summary.failureStages); // e.g. ["simulate", "sign"]
```

## 2. Triage each failed call by stage

Every call-level error carries a `stage` naming where the invocation failed,
plus the diagnostic data the pipeline already attaches to errors (`category`,
`retryable`, `recoveryAction`, and the sanitized `context`):

```ts
for (const call of result.data) {
  if (call.status === "ok") {
    console.log(`committed ${call.contractId}.${call.method} -> ${call.data}`);
    continue;
  }
  switch (call.error.stage) {
    case "simulate":
      // Pre-flight failure: nothing was signed or submitted for this call.
      // Safe to correct inputs and retry this call alone.
      break;
    case "sign":
      // Wallet rejected the request — user action required, do not auto-retry.
      break;
    case "submit":
      // RPC transport/submission failure; check `error.retryable` before retrying.
      break;
    case "poll":
      // Submitted but confirmation unknown — reconcile by transaction hash,
      // never resubmit blindly.
      break;
    default:
      // "prepare" or "unexpected": inspect error.message before acting.
  }
}
```

## 3. Retry only the failed calls

```ts
const failedInvocations = result.data
  .filter((call): call is Extract<typeof call, { status: "error" }> =>
    call.status === "error" && call.error.stage === "simulate")
  .map((call) => invocations.find(
    (inv) => inv.contractId === call.contractId && inv.method === call.method,
  ))
  .filter((inv): inv is BatchContractInvocation => inv !== undefined);

if (failedInvocations.length > 0) {
  const retry = await invokeBatchContracts(
    rpcUrl, networkConfig, horizonUrl, failedInvocations, signFn,
  );
}
```

## Atomicity — what is *not* guaranteed

Each invocation is a separate transaction. There is no cross-call atomicity:
when the summary reports `partial-failure`, the successful calls have already
committed on the ledger and cannot be rolled back because a sibling call failed.
Only the failed calls are candidates for an individual retry; re-running the
entire batch duplicates every committed call.

## Configuration

- `parallel: false` runs invocations sequentially; partial-failure reporting is
  identical in both modes, including capture of thrown errors as per-call
  results.
- `pollConfig` and `logger` are forwarded to every invocation.
- Batch size is capped at `BATCH_INVOCATION_LIMIT` (20); split larger sets into
  chunks.

## Failure behavior and network assumptions

Per-call errors are never swallowed into a success-shaped result, and a partial
failure never turns the outer result into an error — doing so would hide the
transaction hashes of calls that committed. Simulations and submissions run
against the Soroban RPC and network passphrase you pass in; ledger confirmation
depends on your `pollConfig`. Call-level diagnostics complement, and never
replace, contract authorization or audit review.
