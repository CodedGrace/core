# Recipe 21 — Handling account empty state

A funded Stellar account with no trustlines holds only the native XLM balance.
Without explicit state classification, this looks identical to a failed fetch.
`classifyAccountState` maps a `SorokitResult<AccountInfo>` to one of five
distinct states: `loading`, `not_found`, `error`, `empty`, or `ready`.

## Usage

```ts
import { getAccount } from "sorokit-core/account";
import { classifyAccountState, accountStateLabel } from "sorokit-core/account";

const result = await getAccount(horizonUrl, publicKey);
const state = classifyAccountState(result);

switch (state) {
  case "loading":
    showSpinner();
    break;
  case "not_found":
    showMessage("Account not found. Fund this address to activate it.");
    break;
  case "error":
    // result.status === "error" here — surface the real error
    showError(result.error.message);
    break;
  case "empty":
    showMessage("No non-native assets. Add a trustline to hold USDC, BTC, or other assets.");
    break;
  case "ready":
    renderBalances(result.data.balances);
    break;
}
```

## Accessible labels

`accountStateLabel(state)` returns a plain-English string suitable for
`aria-label` text:

| State | Label |
|-------|-------|
| `loading` | Loading account… |
| `not_found` | Account not found. Fund this address to activate it. |
| `error` | Failed to load account. Check your connection or RPC endpoint. |
| `empty` | No assets found. Add a trustline to hold non-native assets. |
| `ready` | Account loaded. |

## Error preservation

`classifyAccountState` never swallows the underlying `SorokitResult`. When
state is `"error"` or `"not_found"`, the original result object — including
`result.error.code`, `result.error.message`, and any attached cause — remains
available to callers. Do not replace it with a success-shaped fallback.
