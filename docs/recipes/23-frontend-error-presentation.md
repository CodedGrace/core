# Recipe: Frontend Error Presentation Mapping

## Problem

Applications need to interpret low-level `SorokitErrorCode` values to decide
what to show the user, whether a retry button should appear, and how prominently
to surface the error. Doing this ad-hoc in every component leads to
inconsistencies and duplicated switch statements.

## Solution

Use `presentError` (or `presentResult`) from `sorokit-core/shared`. It converts
any `SorokitError` into a `PresentedError` with a user-facing message, severity,
action, and retryability — while retaining the original error in `originalError`
so nothing is suppressed.

## API

```ts
import { presentError, presentResult } from "sorokit-core/shared";
import type { PresentedError, ErrorPresentationAction, ErrorPresentationSeverity } from "sorokit-core/shared";
```

### `PresentedError`

| Field | Type | Description |
|---|---|---|
| `userMessage` | `string` | Short, safe-to-display message |
| `detail` | `string \| undefined` | Optional supplementary text for inline display |
| `retryable` | `boolean` | Whether to offer a retry button |
| `action` | `ErrorPresentationAction` | Recommended UI action (see table below) |
| `severity` | `ErrorPresentationSeverity` | How prominently to surface the error |
| `retryAfterMs` | `number \| undefined` | Suggested wait before auto-retry (from rate-limit responses) |
| `originalError` | `SorokitError` | The raw SDK error — always present, never suppressed |

### Actions

| Action | Suggested UI |
|---|---|
| `retry` | Show a retry button |
| `retry_wallet` | Prompt the user to reconnect their wallet |
| `fix_input` | Highlight the offending field; block retry until corrected |
| `contact_support` | Permanent failure; link to support docs |
| `dismiss` | User-initiated cancellation (e.g. rejected signing); no action needed |

### Severity

| Severity | Suggested treatment |
|---|---|
| `info` | Inline note or toast |
| `warning` | Amber banner |
| `error` | Red inline message |
| `fatal` | Full-page or modal error state |

## Code

### Basic usage

```ts
import { presentError } from "sorokit-core/shared";

const result = await client.account.get(publicKey);
if (result.status === "error") {
  const p = presentError(result.error);

  showBanner({ message: p.userMessage, severity: p.severity });

  if (p.retryable) {
    showRetryButton({ afterMs: p.retryAfterMs });
  }

  // Log the full error without exposing it to the user
  logger.error("account.get failed", { error: p.originalError });
}
```

### With `presentResult` (one-liner)

```ts
import { presentResult } from "sorokit-core/shared";

const result = await client.transaction.submit(xdr);
const presented = presentResult(result);
if (presented) {
  renderError(presented);
}
```

### Branching on action

```ts
const p = presentError(result.error);

switch (p.action) {
  case "retry":
    scheduleRetry(p.retryAfterMs ?? 1_000);
    break;
  case "retry_wallet":
    showWalletReconnectPrompt();
    break;
  case "fix_input":
    highlightField(p.originalError.context?.parameters);
    break;
  case "dismiss":
    // User cancelled — no banner needed
    break;
  case "contact_support":
    showSupportLink(p.originalError.traceId);
    break;
}
```

### React example

```tsx
function useAccountResult(publicKey: string) {
  const [presented, setPresented] = useState<PresentedError | null>(null);

  useEffect(() => {
    client.account.get(publicKey).then((result) => {
      setPresented(presentResult(result));
    });
  }, [publicKey]);

  return presented;
}

function AccountCard({ publicKey }: { publicKey: string }) {
  const error = useAccountResult(publicKey);
  if (!error) return null;

  return (
    <div data-severity={error.severity}>
      <p>{error.userMessage}</p>
      {error.detail && <small>{error.detail}</small>}
      {error.retryable && <button onClick={reload}>Retry</button>}
    </div>
  );
}
```

## Error categories and representative codes

| Category | Example codes | Default action |
|---|---|---|
| Wallet | `WALLET_SIGN_REJECTED`, `WALLET_NOT_CONNECTED` | `dismiss` / `retry_wallet` |
| Network | `NETWORK_ERROR`, `SERVICE_UNAVAILABLE`, `RATE_LIMITED` | `retry` |
| Timeout | `OPERATION_TIMEOUT` | `retry` |
| Contract | `CONTRACT_INVOKE_FAILED`, `SOROBAN_SIMULATION_FAILED` | `fix_input` / `retry` |
| Validation | `INVALID_ADDRESS`, `INVALID_CONFIG` | `fix_input` / `contact_support` |
| Transaction | `TX_SUBMIT_FAILED`, `TX_SEQUENCE_CONFLICT` | `retry` |

## Failure behavior

- Errors are **never suppressed**. `originalError` always contains the full
  `SorokitError` including `code`, `category`, `cause`, and `recovery`.
- When a `SorokitErrorCode` has no per-code override, `presentError` falls back
  to category-level defaults, so future codes still produce a sensible result.
- `recovery.retryable` from the original error takes precedence over the
  action-inferred retryability.

## Testing tips

```ts
import { presentError } from "sorokit-core/shared";
import { SorokitErrorCode, SorokitErrorCategory } from "sorokit-core";

const error = {
  code: SorokitErrorCode.WALLET_SIGN_REJECTED,
  message: "user rejected",
  category: SorokitErrorCategory.WALLET,
  recovery: { retryable: false, action: "dismiss" },
};

const p = presentError(error);
assert(p.action === "dismiss");
assert(p.retryable === false);
assert(p.originalError === error); // never suppressed
```
