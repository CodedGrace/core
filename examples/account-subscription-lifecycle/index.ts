/**
 * Account Subscription Lifecycle — Integration Examples (#292)
 *
 * Shows three usage patterns for AccountSubscriptionManager:
 *   1. Vanilla JS (plain lifecycle hooks)
 *   2. React-style effect (function that returns a cleanup)
 *   3. Vue/Svelte-style onMounted / onUnmounted pair
 *
 * All three patterns are framework-agnostic — they depend only on the public
 * `subscribeToAccountEvents` API and the typed `SorokitResult` model.
 *
 * Runtime assumptions
 * -------------------
 * - `fetch` must be available (native in browsers and Node ≥ 18).
 * - The subscription polls Horizon; no WebSocket is needed.
 * - Errors during polling are non-fatal — the stream keeps retrying unless
 *   `manager.stop()` is called explicitly.
 * - `ACCOUNT_NOT_FOUND` stops the subscription automatically and fires
 *   `onDisconnect` so the UI can remove the component without a re-connection
 *   prompt.
 */

import { AccountSubscriptionManager } from "./subscriptionManager";
import type { AccountSubscriptionState } from "./subscriptionManager";
import type { AccountInfo } from "../../src/account/types";
import type { SorokitError } from "../../src/shared/response";
import { resolveNetwork } from "../../src/network/resolveNetwork";

// ---------------------------------------------------------------------------
// Shared setup
// ---------------------------------------------------------------------------

const networkResult = resolveNetwork("testnet");
if (networkResult.status === "error") {
  throw new Error(`Network resolve failed: ${networkResult.error.message}`);
}
const { horizonUrl } = networkResult.data;

// ---------------------------------------------------------------------------
// Pattern 1: Vanilla JS
//
// Call setup() when the view is shown and teardown() when it is hidden.
// This pattern fits custom routing solutions, Web Components, or any
// non-framework context.
// ---------------------------------------------------------------------------

export function vanillaExample(publicKey: string) {
  let currentAccount: AccountInfo | null = null;

  const manager = new AccountSubscriptionManager(horizonUrl, publicKey, {
    onUpdate(account) {
      currentAccount = account;
      // Replace with your DOM update or state store call.
      console.log("Account updated:", account.publicKey, account.balances);
    },
    onError(error: SorokitError) {
      // Non-fatal — the subscription keeps retrying.
      // Surface the error inline, not as a blocking modal.
      console.warn("Subscription error (retrying):", error.code, error.message);
    },
    onDisconnect(key) {
      // Account removed from the network. Subscription already stopped.
      console.info("Account disconnected:", key);
    },
    onStateChange(state: Readonly<AccountSubscriptionState>) {
      // Optional — useful for reactive state stores.
      console.debug("Subscription state:", state.status, state.consecutiveErrors);
    },
  });

  // ── Setup ──────────────────────────────────────────────────────────────────
  manager.start();

  // ── Cleanup (call when the view is deactivated) ───────────────────────────
  function teardown() {
    manager.stop();
  }

  return { teardown, getAccount: () => currentAccount };
}

// ---------------------------------------------------------------------------
// Pattern 2: React-style effect
//
// Return the cleanup function from useEffect (or any setup/teardown hook).
// The key insight: start() is called once per effect run, stop() is called
// on the cleanup so rerenders with a changed publicKey don't leak the old listener.
// ---------------------------------------------------------------------------

/**
 * Returns an effect-style tuple [start, stop] ready to drop into useEffect:
 *
 *   useEffect(() => {
 *     const [cleanup] = accountEffect(horizonUrl, publicKey, setState);
 *     return cleanup;
 *   }, [publicKey]);
 */
export function accountEffect(
  horizon: string,
  publicKey: string,
  setState: (s: Readonly<AccountSubscriptionState>) => void,
): [cleanup: () => void] {
  const manager = new AccountSubscriptionManager(horizon, publicKey, {
    onUpdate(account) {
      setState({
        status: "active",
        account,
        lastError: null,
        consecutiveErrors: 0,
        lastUpdatedAt: new Date().toISOString(),
      });
    },
    onError(error) {
      setState({
        status: "error",
        account: null,
        lastError: error,
        consecutiveErrors: 1,
        lastUpdatedAt: null,
      });
    },
    onStateChange: setState,
  });

  manager.start();
  return [() => manager.stop()];
}

// ---------------------------------------------------------------------------
// Pattern 3: Vue / Svelte lifecycle (onMounted / onUnmounted)
//
// The pattern is identical — just named to match the respective hooks.
// ---------------------------------------------------------------------------

export function createVueSvelteHooks(publicKey: string, onState: (s: AccountSubscriptionState) => void) {
  const manager = new AccountSubscriptionManager(horizonUrl, publicKey, {
    onUpdate(account) {
      onState({ status: "active", account, lastError: null, consecutiveErrors: 0, lastUpdatedAt: new Date().toISOString() });
    },
    onError(error) {
      onState({ status: "error", account: null, lastError: error, consecutiveErrors: 1, lastUpdatedAt: null });
    },
    onDisconnect() {
      onState({ status: "stopped", account: null, lastError: null, consecutiveErrors: 0, lastUpdatedAt: null });
    },
  });

  /** Call from onMounted / onMount */
  function onMounted() {
    manager.start();
  }

  /** Call from onUnmounted / component destroy */
  function onUnmounted() {
    manager.stop();
  }

  return { onMounted, onUnmounted };
}
