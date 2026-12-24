/**
 * SSR client-boundary patterns for modern frontend routers (#285).
 *
 * This module demonstrates the correct split between code that runs in a route
 * loader (server-side) and code that must only run in the browser. The same
 * patterns apply to Next.js App Router, Remix, SvelteKit, Nuxt, TanStack
 * Router, and any other framework that runs loaders before the page hydrates.
 *
 * Rules enforced here:
 *
 *  1. `createSorokitClient` is safe on the server — it accesses no browser
 *     globals and makes no network calls during construction.
 *  2. Wallet adapters and `client.wallet.connect` must only be called in the
 *     browser. The adapters check `typeof window` / `isBrowser()` internally
 *     and return `WALLET_BROWSER_ONLY` when called on the server.
 *  3. Never pass a signing secret from an env variable to the browser. Keep
 *     all secret-key operations in server-only files.
 *
 * In your own app the deep `../../../src/…` imports below become:
 *
 *   import { createSorokitClient } from "sorokit-core";
 *   import type { SorokitResult } from "sorokit-core";
 */

import { createSorokitClient } from "../../../src/client/createSorokitClient";
import { SorokitErrorCode } from "../../../src/shared/response";
import type { SorokitResult } from "../../../src/shared/response";
import type { SorokitClient } from "../../../src/client/createSorokitClient";
import type { NetworkType } from "../../../src/network/config";
import type { AccountInfo } from "../../../src/account/types";
import type { WalletAdapter, WalletState } from "../../../src/wallet/types";

// ── Server-safe client factory ────────────────────────────────────────────────
//
// `createSorokitClient` resolves the network config and returns a typed client.
// It performs no network I/O and accesses no browser globals, so it is safe to
// call at module scope on the server.
//
// In a serverless environment (Vercel, Netlify Functions, AWS Lambda) a new
// function instance may be created for each request; constructing the client
// at module scope is still correct — the cost is a simple object allocation.

export function buildServerClient(
  network: NetworkType = "testnet",
): SorokitResult<SorokitClient> {
  return createSorokitClient({ network });
}

// ── Route loader ──────────────────────────────────────────────────────────────
//
// A route loader runs on the server before the page is sent to the browser.
// It may fetch public account data from Horizon (network-only, no wallet), but
// it must not create a wallet adapter or call `client.wallet.connect`.

export interface LoadedAccountData {
  account: AccountInfo | null;
  error: string | null;
}

/**
 * Fetch account data for a given public key — safe to call from any server
 * route loader.
 *
 * Returns `{ account: null, error: message }` on failure so the UI can display
 * a user-readable message without a try/catch.
 *
 * @example
 * // Next.js App Router (server component)
 * const data = await loadAccountForRoute(params.key, "mainnet");
 *
 * // Remix loader
 * export async function loader({ params }) {
 *   return json(await loadAccountForRoute(params.key));
 * }
 *
 * // SvelteKit +page.server.ts
 * export const load: PageServerLoad = async ({ params }) =>
 *   loadAccountForRoute(params.key);
 */
export async function loadAccountForRoute(
  publicKey: string,
  network: NetworkType = "testnet",
): Promise<LoadedAccountData> {
  if (!publicKey) {
    return { account: null, error: "No public key provided." };
  }

  const clientResult = buildServerClient(network);
  if (clientResult.status === "error") {
    return { account: null, error: clientResult.error.message };
  }

  const result = await clientResult.data.account.get(publicKey);
  if (result.status === "error") {
    return { account: null, error: result.error.message };
  }

  return { account: result.data, error: null };
}

// ── Hydration-safe wallet initialization ──────────────────────────────────────
//
// Wallet adapters reference browser extension APIs via `window`. They must
// only be constructed and called after the page has mounted in the browser.
//
// The function below documents the correct call site: inside a framework
// lifecycle hook that only runs in the browser (useEffect, onMount,
// defineClientComponent, etc.). It also shows how to handle WALLET_BROWSER_ONLY
// if the boundary is ever crossed by mistake.
//
// This function is intentionally NOT async at the outer level so it cannot be
// awaited directly in a server loader.

/**
 * Connect a wallet adapter in a browser-only context.
 *
 * Call this inside a client lifecycle hook — never from a server loader:
 *
 * ```tsx
 * // React (Next.js / Remix)
 * useEffect(() => {
 *   connectBrowserWallet(adapter).then(setWalletState);
 * }, []);
 *
 * // Svelte
 * onMount(async () => {
 *   walletState = await connectBrowserWallet(adapter);
 * });
 *
 * // Vue
 * onMounted(async () => {
 *   walletState.value = await connectBrowserWallet(adapter);
 * });
 * ```
 *
 * Returns `WALLET_BROWSER_ONLY` when accidentally called outside the browser.
 * Returns `WALLET_SIGN_REJECTED` when the user cancels the extension prompt.
 * Never throws — always returns a `SorokitResult`.
 */
export async function connectBrowserWallet(
  adapter: WalletAdapter,
  network: NetworkType = "testnet",
): Promise<SorokitResult<WalletState>> {
  // The adapters perform this check themselves, but doing it here as well makes
  // the boundary explicit and surfaces a clear error from the application layer
  // rather than from deep inside an adapter.
  if (typeof window === "undefined") {
    const { err } = await import("../../../src/shared/response");
    return err(
      SorokitErrorCode.WALLET_BROWSER_ONLY,
      "connectBrowserWallet must only be called in a browser environment. " +
        "Move this call inside useEffect, onMount, or an event handler.",
    );
  }

  const clientResult = buildServerClient(network);
  if (clientResult.status === "error") return clientResult as SorokitResult<WalletState>;

  return clientResult.data.wallet.connect(adapter);
}

// ── Error boundary helper ─────────────────────────────────────────────────────
//
// Map a SorokitResult error into a user-readable string without reaching into
// the error object directly in UI code.

/**
 * Describe a wallet connection failure in terms a UI can present to the user.
 * Returns `null` when the result is a success.
 */
export function describeWalletError(
  result: SorokitResult<WalletState>,
): string | null {
  if (result.status === "ok") return null;

  switch (result.error.code) {
    case SorokitErrorCode.WALLET_BROWSER_ONLY:
      return "Wallet access is only available in the browser. If you see this during server rendering, check that wallet initialization is deferred to a client-only lifecycle hook.";
    case SorokitErrorCode.WALLET_SIGN_REJECTED:
      return "You cancelled the wallet connection request.";
    case SorokitErrorCode.WALLET_NOT_FOUND:
      return "No wallet extension detected. Install the Freighter extension and reload the page.";
    case SorokitErrorCode.WALLET_CONNECT_FAILED:
      return `Wallet connection failed: ${result.error.message}`;
    default:
      return result.error.message;
  }
}
