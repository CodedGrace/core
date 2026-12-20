# SorokitResult Error Decision Guide

Every public `sorokit-core` operation returns a `SorokitResult<T>` instead of
throwing. This is the short decision guide for inspecting a result and choosing
a recovery action. For the full code-by-code reference, see
[the structured error reference](./error-reference.md).

## Success and error narrowing

Never wrap SDK calls in `try/catch`; branch on `status` instead, because an
`"error"` result is a normal outcome, not an exception:

```ts
import { isOk, isErr, isErrorCode, assertOk, assertNever } from "sorokit-core";

const result = await client.account.get(publicKey);

if (isOk(result)) {
  // result.data is the payload; result.error is null here.
  renderBalances(result.data);
} else if (isErr(result)) {
  // result.error is a SorokitError; result.data is null here.
  handleFailure(result.error);
}

// Narrow to one specific code when a single case needs dedicated handling:
if (isErrorCode(result, SorokitErrorCode.TX_NOT_FOUND)) {
  showMissingTransactionNotice();
}

// In scripts and tests where an error result is a programming failure:
assertOk(result); // throws only when the result is an error

// Exhaustive switches stay exhaustive when new statuses are added:
switch (result.status) {
  case "ok":
    break;
  case "error":
    break;
  default:
    assertNever(result.status);
}
```

Do not turn an error result into a default value. Returning a placeholder from
the error branch hides the failure from callers; propagate the `SorokitError`.

## Retryable versus terminal

Two public signals decide this: `classifyErrorDomain(error)` maps any error to
one failure domain, and `error.recovery.retryable` states whether the SDK
advises a retry. Domain → policy:

| Domain (`classifyErrorDomain`) | Typical codes | Policy |
|---|---|---|
| `invalid_input` | `VALIDATION`, `INVALID_CONFIG`, `INVALID_ADDRESS`, `XDR_INVALID`, `MAINNET_SAFETY_LIMIT` | Terminal — fix the input, then resubmit |
| `wallet_rejection` | `WALLET_SIGN_REJECTED`, `WALLET_NOT_CONNECTED` | Terminal — let the user re-request signing |
| `network_failure` | `NETWORK_ERROR`, `RATE_LIMITED`, `SERVICE_UNAVAILABLE`, `OPERATION_TIMEOUT` | Retryable with backoff |
| `simulation_failure` | `CONTRACT_SIMULATE_FAILED`, `SOROBAN_SIMULATION_FAILED`, `CONTRACT_READ_FAILED` | Terminal — fix arguments or preconditions, re-simulate |
| `ledger_execution_failure` | `TX_SUBMIT_FAILED`, `TX_SEQUENCE_CONFLICT`, `INSUFFICIENT_FEE` | Conditional — refresh sequence or fee, rebuild, re-sign |
| `unknown` | anything not matched above | Terminal — inspect `error.cause` before deciding |

```ts
import { classifyErrorDomain } from "sorokit-core";

function policyFor(error: SorokitError): "retry" | "terminal" {
  if (classifyErrorDomain(error) === "network_failure") return "retry";
  return error.recovery.retryable ? "retry" : "terminal";
}
```

Treat `retryable` as advice, not a licence: network failures may be retried with
backoff (honour `error.recovery.retryAfterMs` when present), while an already
submitted transaction must never be blindly resubmitted — a timeout is not proof
of failure, so confirm the transaction status first.

## Safe user messaging

- Show `error.message`. It is written for display and names the failing value.
- Do not display `error.cause`. Causes are raw RPC/Horizon payloads or contract
  data intended for logs and support, not for users.
- Show `error.code` next to the message when users can report it to support.
- Prefer `error.recovery.action` as the suggested next-step wording.
- Correlate a report with `error.traceId`; attach one when a boundary has its
  own correlation id using `attachTraceId(result, id)`.
- `error.context` is sanitized by the SDK before it is attached — sensitive
  parameter keys are redacted — but avoid echoing parameters into UI regardless.

```ts
import { attachTraceId, SorokitErrorCode } from "sorokit-core";

const traced = attachTraceId(result, requestId);
if (isErr(traced)) {
  reportToUser(traced.error.code, traced.error.message);
  logForSupport(traced.error); // logs may include cause and context
}
```

## Avoid success-shaped fallbacks

Some APIs offer an explicit degraded mode. `simulateContractSafe` with
`allowFail: true` resolves to a fallback fee result instead of an error; that
result carries `fromFallback: true`. Always check `fromFallback` before using
the fee, otherwise a live estimate and a synthetic fallback become
indistinguishable:

```ts
import { simulateContractSafe } from "sorokit-core";

const simulated = await simulateContractSafe(rpcUrl, networkPassphrase, xdr, {
  allowFail: true,
});
if (isOk(simulated)) {
  if (simulated.data.fromFallback) {
    // Simulation failed: the fee is a fallback, not a live estimate.
    flagFeeAsUnverified(simulated.data.fee);
  } else {
    useLiveEstimate(simulated.data.fee);
  }
}
```

Prefer `allowFail: false` (the default) unless a caller genuinely has a
degraded-mode plan; silent fallbacks hide RPC failures.

## Boundaries with throwing code

Third-party callbacks and legacy helpers may still throw. Convert them at the
integration boundary so the rest of the application only sees results:

```ts
import { toSorokitResult } from "sorokit-core";

const result = await toSorokitResult(() => legacyWalletCallback());
// ok(...) on success; INTERNAL with the thrown message on failure.
```

## Deterministic fixture example

Every helper used above is pure, so the decision table can be tested offline
against constructed errors:

```ts
import { err, SorokitErrorCode, classifyErrorDomain } from "sorokit-core";

const network = err(SorokitErrorCode.NETWORK_ERROR, "rpc unreachable");
const input = err(SorokitErrorCode.INVALID_CONFIG, "rpcUrl is missing");

classifyErrorDomain(network.error); // "network_failure" → retryable
classifyErrorDomain(input.error);   // "invalid_input" → terminal
network.error.recovery.retryable;  // true
input.error.recovery.retryable;    // false
```

See `src/tests/result-error-decision-guide.test.ts` for the fixture-based checks
this guide is validated with.
