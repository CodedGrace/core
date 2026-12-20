# Recipe: Framework-Neutral Account Subscription Lifecycle

## Problem

Subscribing to account updates in a component-based app is straightforward, but
stopping the subscription on unmount is easy to forget. A forgotten listener
polls Horizon indefinitely, wastes connections, and can trigger state updates on
unmounted components.

## Solution

Use `subscribeToAccountEvents` with an `AbortController` and always call
`unsubscribe()` in the cleanup path of your component lifecycle hook. The
`AccountSubscriptionManager` in
[`examples/account-subscription-lifecycle/`](../../examples/account-subscription-lifecycle/)
wraps this into a reusable class with explicit status tracking.

## Lifecycle

```
start() ──► events arrive ──► handle disconnect ──► stop()
  │                                                    │
  └── idle → active                        active → stopped
```

## Code

### Minimal pattern (any framework)

```ts
import { subscribeToAccountEvents } from "sorokit-core/account";
import { resolveNetwork } from "sorokit-core/network";

const { data: { horizonUrl } } = resolveNetwork("mainnet");

// ── Setup ─────────────────────────────────────────────────────────────────
const controller = new AbortController();

const subscription = subscribeToAccountEvents(
  horizonUrl,
  "GABC…XYZ",
  ["balance_updated"],
  (event) => {
    // event.account contains the latest AccountInfo
    console.log("Balance updated:", event.account.balances);
  },
  { signal: controller.signal },
);

// ── Cleanup ───────────────────────────────────────────────────────────────
// Call either of these — both stop the stream cleanly.
subscription.unsubscribe();
// or: controller.abort();
```

### React

```tsx
import { useEffect, useState } from "react";
import { subscribeToAccountEvents } from "sorokit-core/account";
import type { AccountInfo } from "sorokit-core/account";

function AccountPanel({ horizonUrl, publicKey }: { horizonUrl: string; publicKey: string }) {
  const [account, setAccount] = useState<AccountInfo | null>(null);

  useEffect(() => {
    const sub = subscribeToAccountEvents(
      horizonUrl,
      publicKey,
      ["balance_updated"],
      (event) => setAccount(event.account),
    );
    // Cleanup prevents listener leaks across re-renders.
    return () => sub.unsubscribe();
  }, [horizonUrl, publicKey]); // re-subscribe when publicKey changes

  if (!account) return <p>Loading…</p>;
  return <ul>{account.balances.map((b) => <li key={b.assetCode}>{b.assetCode}: {b.balance}</li>)}</ul>;
}
```

### Vue (Composition API)

```ts
import { ref, onMounted, onUnmounted } from "vue";
import { subscribeToAccountEvents } from "sorokit-core/account";
import type { AccountInfo } from "sorokit-core/account";

export function useAccount(horizonUrl: string, publicKey: string) {
  const account = ref<AccountInfo | null>(null);
  let sub: { unsubscribe(): void } | null = null;

  onMounted(() => {
    sub = subscribeToAccountEvents(
      horizonUrl,
      publicKey,
      ["balance_updated"],
      (event) => { account.value = event.account; },
    );
  });

  // Listener is released when the component unmounts.
  onUnmounted(() => sub?.unsubscribe());

  return { account };
}
```

### Svelte

```svelte
<script lang="ts">
  import { onMount } from "svelte";
  import { subscribeToAccountEvents } from "sorokit-core/account";
  import type { AccountInfo } from "sorokit-core/account";

  export let horizonUrl: string;
  export let publicKey: string;

  let account: AccountInfo | null = null;

  onMount(() => {
    const sub = subscribeToAccountEvents(
      horizonUrl,
      publicKey,
      ["balance_updated"],
      (event) => { account = event.account; },
    );
    // onMount cleanup stops the stream when the component is destroyed.
    return () => sub.unsubscribe();
  });
</script>
```

## Handling disconnect

`subscribeToAccountEvents` stops automatically when the account is not found
(`ACCOUNT_NOT_FOUND`). To detect this at the poll level, use `streamAccount`
directly:

```ts
import { streamAccount } from "sorokit-core/account";
import { SorokitErrorCode } from "sorokit-core";

const ac = new AbortController();

for await (const result of streamAccount(horizonUrl, publicKey, {}, ac.signal)) {
  if (result.status === "error") {
    if (result.error.code === SorokitErrorCode.ACCOUNT_NOT_FOUND) {
      // Account removed from network — stop and notify the user.
      showDisconnectBanner(publicKey);
      break;
    }
    // Other errors are transient — log and continue.
    console.warn("Poll error:", result.error.message);
    continue;
  }
  renderAccount(result.data);
}
```

## Failure behavior

| Scenario | Outcome |
|---|---|
| Network error mid-stream | Error result yielded; stream keeps retrying |
| `ACCOUNT_NOT_FOUND` | Stream stops; `subscribeToAccountEvents` returns silently |
| `unsubscribe()` called twice | No-op on the second call |
| Component remounts with same `publicKey` | New subscription started; old one was cleaned up |

## Testing tips

```ts
import { vi, expect } from "vitest";
import { subscribeToAccountEvents } from "sorokit-core/account";

vi.mock("sorokit-core/account", () => ({
  subscribeToAccountEvents: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
}));

// mount your component, then unmount it
// assert the mock's unsubscribe was called once
const sub = vi.mocked(subscribeToAccountEvents).mock.results[0]!.value;
expect(sub.unsubscribe).toHaveBeenCalledOnce();
```

No real Horizon connection needed in unit tests — mock `subscribeToAccountEvents`
and drive the event callback directly.
