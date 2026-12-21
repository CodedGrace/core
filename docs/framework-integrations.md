# Framework Integrations

sorokit-core is framework-agnostic: it has no dependencies on React, Vue, Svelte, or Solid. This guide shows how to wire SDK subscriptions into each framework's reactive and cleanup lifecycle using only public SDK imports.

Each snippet is a minimal, self-contained example. Network and credential requirements are noted inline.

## Svelte

### Wallet connection store

A Svelte writable store that holds the connected wallet address and cleans up on component destroy.

> **Network requirement:** none — wallet connection uses a browser extension; no RPC URL needed.

```svelte
<!-- WalletStore.svelte (script block only) -->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { writable } from "svelte/store";
  import { connectWallet, disconnectWallet } from "sorokit-core/wallet";
  import type { SorokitResult } from "sorokit-core/shared";

  export const walletAddress = writable<string | null>(null);
  export const walletError = writable<string | null>(null);

  let connected = false;

  export async function connect(walletId: string): Promise<void> {
    walletError.set(null);
    const result: SorokitResult<{ address: string }> = await connectWallet({
      walletId,
    });

    if (result.status === "error") {
      walletError.set(result.error.message);
      return;
    }

    walletAddress.set(result.data.address);
    connected = true;
  }

  // Cleanup: disconnect when the component is destroyed.
  onDestroy(async () => {
    if (connected) {
      await disconnectWallet();
      walletAddress.set(null);
      connected = false;
    }
  });
</script>
```

### Contract event subscription

```svelte
<!-- ContractEvents.svelte -->
<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { writable } from "svelte/store";
  import { subscribeContractEvents } from "sorokit-core/soroban";
  import type { ContractEvent } from "sorokit-core/soroban";

  // Required: a live Horizon testnet URL.
  const HORIZON_URL = "https://horizon-testnet.stellar.org";

  export let contractId: string;

  const events = writable<ContractEvent[]>([]);
  const error = writable<string | null>(null);

  let unsubscribe: (() => void) | null = null;

  onMount(() => {
    // subscribeContractEvents returns an unsubscribe handle.
    unsubscribe = subscribeContractEvents(
      contractId,
      undefined, // no filter
      (event) => {
        events.update((prev) => [event, ...prev].slice(0, 100));
      },
      {
        horizonUrl: HORIZON_URL,
        onError: (e) => error.set(e.message),
      },
    );
  });

  // Cleanup: stop the subscription when the component is destroyed.
  onDestroy(() => {
    unsubscribe?.();
    unsubscribe = null;
  });
</script>

{#if $error}
  <p class="error">{$error}</p>
{/if}

{#each $events as event (event.id)}
  <div>{event.eventType} — ledger {event.ledger}</div>
{/each}
```

### Reactive account balance

```svelte
<!-- AccountBalance.svelte -->
<script lang="ts">
  import { onMount } from "svelte";
  import { writable } from "svelte/store";
  import { getBalances } from "sorokit-core/account";

  // Required: a live Horizon testnet URL and a funded testnet account address.
  const HORIZON_URL = "https://horizon-testnet.stellar.org";

  export let address: string;

  const balances = writable<Array<{ asset: string; balance: string }>>([]);
  const loading = writable(true);
  const error = writable<string | null>(null);

  onMount(async () => {
    const result = await getBalances(address, { horizonUrl: HORIZON_URL });
    loading.set(false);

    if (result.status === "error") {
      error.set(result.error.message);
      return;
    }

    balances.set(result.data);
  });
</script>

{#if $loading}<p>Loading…</p>
{:else if $error}<p class="error">{$error}</p>
{:else}
  {#each $balances as b}<p>{b.asset}: {b.balance}</p>{/each}
{/if}
```

## Solid

### Wallet connection signal

A Solid signal-based wallet connection helper.

> **Network requirement:** none — wallet connection uses a browser extension.

```typescript
// wallet.solid.ts
import { createSignal, onCleanup } from "solid-js";
import { connectWallet, disconnectWallet } from "sorokit-core/wallet";
import type { SorokitResult } from "sorokit-core/shared";

export function createWalletSignal() {
  const [address, setAddress] = createSignal<string | null>(null);
  const [connectError, setConnectError] = createSignal<string | null>(null);
  let connected = false;

  async function connect(walletId: string): Promise<void> {
    setConnectError(null);
    const result: SorokitResult<{ address: string }> = await connectWallet({
      walletId,
    });

    if (result.status === "error") {
      setConnectError(result.error.message);
      return;
    }

    setAddress(result.data.address);
    connected = true;
  }

  // Cleanup: runs when the component that owns this signal is destroyed.
  onCleanup(async () => {
    if (connected) {
      await disconnectWallet();
      setAddress(null);
      connected = false;
    }
  });

  return { address, connectError, connect };
}
```

Usage in a Solid component:

```typescript
// ConnectButton.tsx (Solid JSX)
import { createWalletSignal } from "./wallet.solid";

export function ConnectButton() {
  const { address, connectError, connect } = createWalletSignal();

  return (
    <div>
      <button onClick={() => connect("freighter")}>Connect Freighter</button>
      {address() && <p>Connected: {address()}</p>}
      {connectError() && <p class="error">{connectError()}</p>}
    </div>
  );
}
```

### Contract event subscription

```typescript
// useContractEvents.solid.ts
import { createSignal, onMount, onCleanup } from "solid-js";
import { subscribeContractEvents } from "sorokit-core/soroban";
import type { ContractEvent } from "sorokit-core/soroban";

// Required: a live Horizon testnet URL.
const HORIZON_URL = "https://horizon-testnet.stellar.org";

export function useContractEvents(contractId: string) {
  const [events, setEvents] = createSignal<ContractEvent[]>([]);
  const [streamError, setStreamError] = createSignal<string | null>(null);

  let unsubscribe: (() => void) | null = null;

  onMount(() => {
    unsubscribe = subscribeContractEvents(
      contractId,
      undefined,
      (event) => {
        setEvents((prev) => [event, ...prev].slice(0, 100));
      },
      {
        horizonUrl: HORIZON_URL,
        onError: (e) => setStreamError(e.message),
      },
    );
  });

  // Cleanup: stop the subscription when the component is removed.
  onCleanup(() => {
    unsubscribe?.();
    unsubscribe = null;
  });

  return { events, streamError };
}
```

### Account balance resource

Solid's `createResource` integrates naturally with async SDK calls:

```typescript
// AccountBalance.tsx (Solid JSX)
import { createResource } from "solid-js";
import { getBalances } from "sorokit-core/account";

// Required: a live Horizon testnet URL and a funded testnet account.
const HORIZON_URL = "https://horizon-testnet.stellar.org";

type Balance = { asset: string; balance: string };

async function fetchBalances(address: string): Promise<Balance[]> {
  const result = await getBalances(address, { horizonUrl: HORIZON_URL });
  if (result.status === "error") {
    // Throw so createResource surfaces it as the error() signal.
    throw new Error(result.error.message);
  }
  return result.data;
}

export function AccountBalance(props: { address: string }) {
  const [balances] = createResource(() => props.address, fetchBalances);

  return (
    <div>
      {balances.loading && <p>Loading…</p>}
      {balances.error && <p class="error">{balances.error.message}</p>}
      {balances()?.map((b) => (
        <p>{b.asset}: {b.balance}</p>
      ))}
    </div>
  );
}
```

## Subscription cleanup checklist

Regardless of framework, every subscription must be cleaned up when its component or owner is destroyed:

| Framework | Lifecycle hook | Pattern |
|-----------|---------------|---------|
| Svelte | `onDestroy` | call `unsubscribe()` inside `onDestroy` |
| Solid | `onCleanup` | call `unsubscribe()` inside `onCleanup` |
| React | `useEffect` return value | `return () => unsubscribe()` |
| Vue | `onUnmounted` | call `unsubscribe()` inside `onUnmounted` |

Failing to unsubscribe leaves SSE connections open and accumulates event listeners, causing memory leaks in long-running single-page applications.

## TypeScript notes

All examples above use TypeScript. The public import paths — `sorokit-core/wallet`, `sorokit-core/account`, `sorokit-core/soroban`, `sorokit-core/shared` — are defined in the package's `exports` map and are type-safe. No `@ts-ignore` or `any` casts are needed.

The `SorokitResult<T>` type narrows correctly on `status`:

```typescript
const result = await getBalances(address, { horizonUrl });
if (result.status === "ok") {
  // result.data is Balance[], result.error is null
}
if (result.status === "error") {
  // result.error is SorokitError, result.data is null
}
```
