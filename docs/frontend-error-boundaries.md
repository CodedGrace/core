# Frontend Error Boundaries

This guide covers patterns for catching and displaying SDK operation results at asynchronous view boundaries. It addresses wallet rejection, offline RPC, and contract failure — the three most common error categories in browser applications — and shows how to keep `SorokitResult.error` inspectable throughout.

## The result contract

Every public SDK operation returns a `SorokitResult<T>`:

```typescript
type SorokitResult<T> =
  | { status: "ok"; data: T; error: null }
  | { status: "error"; data: null; error: SorokitError };
```

A `SorokitError` carries a `code` (from `SorokitErrorCode`), a `category` (from `SorokitErrorCategory`), a human-readable `message`, and a `recovery` hint. Never discard the `.error` field — it contains the information needed to show the user an actionable message.

## Error categories

| Category | Typical codes | User-visible cause |
|----------|---------------|--------------------|
| `wallet` | `WALLET_SIGN_REJECTED`, `WALLET_NOT_CONNECTED`, `WALLET_CONNECT_FAILED` | User dismissed the wallet prompt or the extension is unavailable |
| `network` | `NETWORK_ERROR`, `SERVICE_UNAVAILABLE`, `RATE_LIMITED` | Horizon or Soroban RPC is unreachable |
| `contract` | `CONTRACT_INVOKE_FAILED`, `SOROBAN_SIMULATION_FAILED`, `INVALID_AUTH` | Contract logic rejected the call |
| `transaction` | `TX_BUILD_FAILED`, `TX_SUBMIT_FAILED`, `TX_SEQUENCE_CONFLICT` | Transaction was rejected by the network |
| `validation` | `INVALID_ADDRESS`, `VALIDATION`, `INVALID_CONFIG` | Bad input before anything was sent |
| `timeout` | `OPERATION_TIMEOUT` | Request took too long |

## Mapping errors to user messages

A central mapping function keeps display logic out of business code:

```typescript
import {
  type SorokitError,
  SorokitErrorCategory,
  SorokitErrorCode,
} from "sorokit-core/shared";

export interface UserFacingError {
  title: string;
  detail: string;
  /** Whether the user can retry the same action without changing anything. */
  retryable: boolean;
}

export function toUserFacingError(error: SorokitError): UserFacingError {
  // Wallet-specific codes take priority over the generic category.
  if (error.code === SorokitErrorCode.WALLET_SIGN_REJECTED) {
    return {
      title: "Signing cancelled",
      detail: "You declined the signing request in your wallet. No transaction was submitted.",
      retryable: false,
    };
  }

  if (error.code === SorokitErrorCode.WALLET_NOT_CONNECTED) {
    return {
      title: "Wallet not connected",
      detail: "Connect a wallet before submitting this transaction.",
      retryable: false,
    };
  }

  switch (error.category) {
    case SorokitErrorCategory.NETWORK:
      return {
        title: "Network unavailable",
        detail: "The Stellar network could not be reached. Check your connection and try again.",
        retryable: error.recovery?.retryable ?? true,
      };

    case SorokitErrorCategory.CONTRACT:
      return {
        title: "Contract call failed",
        detail: `The contract rejected the operation: ${error.message}`,
        retryable: false,
      };

    case SorokitErrorCategory.TIMEOUT:
      return {
        title: "Request timed out",
        detail: "The operation took too long. The transaction may or may not have been submitted — check your transaction history before retrying.",
        retryable: false,
      };

    case SorokitErrorCategory.VALIDATION:
      return {
        title: "Invalid input",
        detail: error.message,
        retryable: false,
      };

    default:
      return {
        title: "Something went wrong",
        detail: error.message,
        retryable: error.recovery?.retryable ?? false,
      };
  }
}
```

## Wallet rejection

Wallet operations return `WALLET_SIGN_REJECTED` when the user dismisses the prompt. This is not an error to log as a problem — it is an expected user action. Display a neutral message and allow the user to try again.

```typescript
import { signTransaction } from "sorokit-core/wallet";
import { toUserFacingError } from "./errorMapping";

async function handleSign(xdr: string): Promise<void> {
  setLoading(true);
  setError(null);

  const result = await signTransaction({ xdr, network: "testnet" });

  setLoading(false);

  if (result.status === "error") {
    // Do not throw or rethrow — keep the error inspectable.
    const userError = toUserFacingError(result.error);
    setError(userError);
    return;
  }

  // Proceed with result.data.signedXdr
  await submitSigned(result.data.signedXdr);
}
```

**What not to do:**

```typescript
// ❌ Silently swallows the error
const result = await signTransaction({ xdr, network: "testnet" });
if (result.status === "ok") {
  submit(result.data.signedXdr);
}
// If status === "error", nothing happens and the user sees no feedback.
```

## Offline RPC

Network errors carry `SorokitErrorCategory.NETWORK`. Always check `recovery.retryable` before showing a retry button — a timed-out submission may have already been broadcast and retrying could double-submit.

```typescript
import { getAccount } from "sorokit-core/account";
import { SorokitErrorCategory } from "sorokit-core/shared";

async function loadAccount(address: string): Promise<void> {
  const result = await getAccount(address, {
    horizonUrl: "https://horizon-testnet.stellar.org",
  });

  if (result.status === "error") {
    if (result.error.category === SorokitErrorCategory.NETWORK) {
      showBanner({
        message: "Stellar network is unreachable. Showing cached data.",
        severity: "warning",
        // Only show retry if the SDK says it is safe.
        showRetry: result.error.recovery?.retryable ?? true,
      });
    } else {
      showBanner({ message: result.error.message, severity: "error" });
    }
    return;
  }

  renderAccount(result.data);
}
```

## Contract failure

Contract invocations can fail during simulation (`SOROBAN_SIMULATION_FAILED`) or on-chain execution (`CONTRACT_INVOKE_FAILED`). The `error.message` contains the RPC-level detail; never discard it.

```typescript
import { invokeContract } from "sorokit-core/soroban";
import { SorokitErrorCode } from "sorokit-core/shared";

async function callTransfer(
  contractId: string,
  to: string,
  amount: bigint,
): Promise<void> {
  const result = await invokeContract({
    contractId,
    method: "transfer",
    args: [to, amount],
    network: {
      horizonUrl: "https://horizon-testnet.stellar.org",
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015",
      network: "testnet",
    },
  });

  if (result.status === "error") {
    if (result.error.code === SorokitErrorCode.SOROBAN_SIMULATION_FAILED) {
      // Simulation failure: nothing was submitted — safe to show the error.
      showContractError({
        phase: "simulation",
        detail: result.error.message,
        // Keep the full error for devtools / support diagnostics.
        raw: result.error,
      });
    } else if (result.error.code === SorokitErrorCode.CONTRACT_INVOKE_FAILED) {
      showContractError({
        phase: "execution",
        detail: result.error.message,
        raw: result.error,
      });
    } else {
      showGenericError(result.error);
    }
    return;
  }

  onSuccess(result.data);
}
```

## Async view boundary pattern

Wrap async SDK calls in a consistent boundary that handles loading state, errors, and cleanup:

```typescript
interface BoundaryState<T> {
  status: "idle" | "loading" | "ok" | "error";
  data: T | null;
  error: UserFacingError | null;
}

async function withBoundary<T>(
  operation: () => Promise<SorokitResult<T>>,
  setState: (s: BoundaryState<T>) => void,
): Promise<void> {
  setState({ status: "loading", data: null, error: null });

  const result = await operation();

  if (result.status === "error") {
    setState({
      status: "error",
      data: null,
      error: toUserFacingError(result.error),
    });
    return;
  }

  setState({ status: "ok", data: result.data, error: null });
}
```

Usage:

```typescript
await withBoundary(
  () => signTransaction({ xdr, network: "testnet" }),
  setSignState,
);
```

## Never discard the error field

These patterns are incorrect and lose diagnostic information:

```typescript
// ❌ Converts a typed SorokitError into an untyped thrown exception.
const result = await invokeContract(...);
if (result.status === "error") throw new Error(result.error.message);

// ❌ Returns a success-shaped fallback that hides the failure from the caller.
const result = await getAccount(address, options);
return result.status === "ok" ? result.data : defaultAccount;

// ❌ Logs the error but continues as if the operation succeeded.
const result = await signTransaction({ xdr, network: "testnet" });
if (result.status === "error") console.warn(result.error);
submitSigned(result.data!.signedXdr); // data is null — runtime crash
```

Always surface the error state to the view layer where the user can act on it.

## TypeScript exhaustiveness

Use `assertNever` to guarantee all future `SorokitErrorCategory` values are handled:

```typescript
import { assertNever } from "sorokit-core/shared";
import { SorokitErrorCategory, type SorokitError } from "sorokit-core/shared";

function errorTitle(error: SorokitError): string {
  switch (error.category) {
    case SorokitErrorCategory.WALLET:    return "Wallet error";
    case SorokitErrorCategory.NETWORK:   return "Network error";
    case SorokitErrorCategory.CONTRACT:  return "Contract error";
    case SorokitErrorCategory.TRANSACTION: return "Transaction error";
    case SorokitErrorCategory.VALIDATION: return "Validation error";
    case SorokitErrorCategory.TIMEOUT:   return "Timeout";
    case SorokitErrorCategory.INTERNAL:  return "Internal error";
    case SorokitErrorCategory.UNKNOWN:   return "Unknown error";
    default:                             return assertNever(error.category);
  }
}
```
