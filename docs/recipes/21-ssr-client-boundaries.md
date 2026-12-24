# Recipe 21 — SSR client boundaries and hydration-safe initialization

**Problem:** Modern frontend routers (Next.js App Router, Remix, SvelteKit, Nuxt,
TanStack Router) run route loaders and layouts on the server before the page
reaches the browser. Wallet extensions live in the browser and are never
available during server rendering. Calling `createSorokitClient` is safe on the
server because it touches no browser APIs, but passing a wallet adapter or
calling `client.wallet.connect` during server rendering will fail with
`WALLET_BROWSER_ONLY`.

This recipe shows the correct split: create the client anywhere, defer wallet
access to a client-only boundary.

---

## Boundaries at a glance

| Code                                | Runs on server | Runs in browser | Safe? |
|-------------------------------------|:--------------:|:---------------:|-------|
| `createSorokitClient({ network })` | ✓              | ✓               | ✓ Always safe — pure config, no globals |
| `client.account.get(publicKey)`    | ✓              | ✓               | ✓ Network-only, no wallet |
| `client.transaction.buildPayment(…)` | ✓             | ✓               | ✓ Builds XDR, no wallet |
| `new FreighterAdapter(kit)`        | ✗              | ✓               | ✗ Kit references `window` |
| `client.wallet.connect(adapter)`   | ✗              | ✓               | ✗ Calls the extension |
| `client.wallet.signTransaction(adapter, …)` | ✗     | ✓               | ✗ Calls the extension |

---

## Route loader pattern (framework-agnostic)

A route loader runs on the server. It may fetch account data to pre-populate
the page, but it must not create a wallet adapter or call wallet methods.

```ts
// src/loaders/accountLoader.ts
//
// Framework-agnostic loader — works in Next.js server components,
// Remix loaders, SvelteKit load functions, Nuxt server routes, etc.

import { createSorokitClient } from "sorokit-core";
import type { SorokitResult } from "sorokit-core";
import type { AccountInfo } from "sorokit-core/account";

// The client is stateless and cheap to construct. Create it per request in
// serverless environments, or once at module scope in long-lived servers.
// Either way, no wallet adapter is involved.
const client = (() => {
  const result = createSorokitClient({
    network: (process.env.STELLAR_NETWORK as "testnet" | "mainnet") ?? "testnet",
  });
  if (result.status === "error") {
    throw new Error(`Sorokit client init failed: ${result.error.message}`);
  }
  return result.data;
})();

export async function loadAccount(
  publicKey: string,
): Promise<SorokitResult<AccountInfo>> {
  // Safe on the server: reads Horizon over HTTP, never touches the browser.
  return client.account.get(publicKey);
}
```

---

## Client-only wallet initialization

Wallet adapters must not be created at module scope in any file that the server
may import. Gate them behind a runtime check.

```ts
// src/wallet/walletClient.ts
//
// This module must only be imported from client components or
// client-only entry points (e.g. a "use client" file in Next.js,
// or a client-side entry in Remix/SvelteKit).

import { createSorokitClient } from "sorokit-core";
import { FreighterAdapter } from "sorokit-core/wallet";
import type { SorokitClient } from "sorokit-core";
import type { WalletAdapter } from "sorokit-core/wallet";

// createSorokitClient is safe everywhere; store it at module scope.
let _client: SorokitClient | null = null;

function getClient(): SorokitClient {
  if (!_client) {
    const result = createSorokitClient({ network: "testnet" });
    if (result.status === "error") throw new Error(result.error.message);
    _client = result.data;
  }
  return _client;
}

// The adapter references window/extension globals. Only create it in the
// browser and only after the kit has been initialized.
export function buildAdapter(kit: import("@creit.tech/stellar-wallets-kit").StellarWalletsKit): WalletAdapter {
  if (typeof window === "undefined") {
    throw new Error(
      "buildAdapter must only be called in a browser environment. " +
      "Move wallet initialization inside a useEffect or an event handler.",
    );
  }
  return new FreighterAdapter(kit);
}

export async function connectWallet(
  kit: import("@creit.tech/stellar-wallets-kit").StellarWalletsKit,
) {
  const client = getClient();
  const adapter = buildAdapter(kit);
  return client.wallet.connect(adapter);
}
```

---

## Hydration-safe React pattern

```tsx
// src/components/WalletButton.tsx
// Mark this file "use client" in Next.js App Router.

import { useEffect, useState } from "react";
import { connectWallet } from "../wallet/walletClient";
import type { WalletState } from "sorokit-core/wallet";
import type { SorokitResult } from "sorokit-core";

interface WalletButtonProps {
  kit: import("@creit.tech/stellar-wallets-kit").StellarWalletsKit;
}

export function WalletButton({ kit }: WalletButtonProps) {
  // Start with null so the server-rendered HTML and the first browser
  // render are identical — no hydration mismatch.
  const [wallet, setWallet] = useState<SorokitResult<WalletState> | null>(null);
  const [connecting, setConnecting] = useState(false);

  // The kit and adapter are only needed after mount, so the dependency array
  // is intentionally empty — this is a one-time initialization check.
  useEffect(() => {
    // If the page was opened while already connected (e.g. the user refreshed),
    // restore session here rather than calling connectWallet again.
  }, []);

  async function handleConnect() {
    setConnecting(true);
    const result = await connectWallet(kit);
    setWallet(result);
    setConnecting(false);
  }

  if (wallet?.status === "ok") {
    return <span>Connected: {wallet.data.publicKey?.slice(0, 8)}…</span>;
  }

  return (
    <button onClick={handleConnect} disabled={connecting}>
      {connecting ? "Connecting…" : "Connect wallet"}
    </button>
  );
}
```

---

## Remix loader + action example

```ts
// app/routes/portfolio.tsx (Remix)

import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import { loadAccount } from "~/loaders/accountLoader";

// Runs on the server — only account reads, no wallet.
export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const publicKey = url.searchParams.get("key") ?? "";

  if (!publicKey) return json({ account: null, error: "No public key" });

  const result = await loadAccount(publicKey);
  if (result.status === "error") {
    return json({ account: null, error: result.error.message });
  }
  return json({ account: result.data, error: null });
}

export default function Portfolio() {
  const { account, error } = useLoaderData<typeof loader>();
  if (error) return <p>Error: {error}</p>;
  return <pre>{JSON.stringify(account?.balances, null, 2)}</pre>;
}
```

---

## SvelteKit load function example

```ts
// src/routes/portfolio/+page.server.ts (SvelteKit)
// +page.server.ts runs only on the server — wallet access is not possible here.

import type { PageServerLoad } from "./$types";
import { loadAccount } from "$lib/loaders/accountLoader";

export const load: PageServerLoad = async ({ url }) => {
  const publicKey = url.searchParams.get("key") ?? "";
  if (!publicKey) return { account: null };

  const result = await loadAccount(publicKey);
  if (result.status === "error") {
    // SvelteKit propagates this to the nearest +error.svelte boundary.
    return { account: null, error: result.error.message };
  }
  return { account: result.data };
};
```

---

## Error handling

`createSorokitClient` returns `SorokitResult<SorokitClient>`. Calling
`client.wallet.connect(adapter)` server-side returns
`SorokitResult<WalletState>` with code `WALLET_BROWSER_ONLY`. Neither function
throws — both return a typed, structured error you branch on.

```ts
// Branching on the error code lets you distinguish a browser-only failure
// from a network error or a user rejection.

import { SorokitErrorCode } from "sorokit-core";

const result = await client.wallet.connect(adapter);

switch (result.status) {
  case "ok":
    console.log("Connected:", result.data.publicKey);
    break;
  case "error":
    if (result.error.code === SorokitErrorCode.WALLET_BROWSER_ONLY) {
      // Called too early — move this call inside a useEffect or onClick handler.
      console.error("Wallet connect called outside the browser.");
    } else if (result.error.code === SorokitErrorCode.WALLET_SIGN_REJECTED) {
      // User dismissed the extension prompt.
      console.warn("User cancelled.");
    } else {
      console.error(result.error.code, result.error.message);
    }
    break;
}
```

---

## Implementation notes

- `createSorokitClient` performs no network calls and accesses no browser
  globals. It resolves the network config and returns a client object. Creating
  it at module scope on the server is safe.
- Wallet adapters (`FreighterAdapter`, `XBullAdapter`, etc.) call
  `isBrowser()` in both `isAvailable()` and `connect()`. On the server
  `isAvailable()` returns `false` and `connect()` returns
  `{ status: "error", error: { code: "WALLET_BROWSER_ONLY" } }`.
- Never import wallet adapter constructors into server-only files. Even if you
  do not call them, bundlers that do not support tree-shaking may include
  browser-only globals in the server bundle.
- In Next.js App Router, mark files that import wallet adapters with
  `"use client"` at the top. In Remix and SvelteKit, keep them out of server
  entry points (`*.server.ts`, `+page.server.ts`, API routes).
- `SorokitResult<T>` is a frozen discriminated union. It never throws. Write
  `if (result.status === "error")` rather than a try/catch block.

---

## Related

- [Router swap example](../../examples/router-swap/README.md) — full DEX swap in a browser
- [Next.js serverless example](../../examples/next-serverless/README.md) — server-side signing with a secret key
- [SSR route loader example](../../examples/next-serverless/src/routeLoader.ts) — the patterns from this recipe as executable TypeScript
- [Architecture guide](../architecture.md) — module boundaries
- [Workflows reference](../workflows.md) — wallet lifecycle diagrams
