/**
 * subscriptionManager.ts
 *
 * Framework-agnostic account subscription lifecycle manager.
 *
 * Encapsulates setup, state updates, error tracking, and cleanup for a single
 * account subscription.  One instance per "mounted component" or "active view".
 *
 * Usage — framework-neutral:
 *
 *   const manager = new AccountSubscriptionManager(horizonUrl, publicKey, {
 *     onUpdate: (account) => renderAccount(account),
 *     onError:  (err)     => renderError(err),
 *   });
 *
 *   manager.start();   // call when the component/view is activated
 *   manager.stop();    // call when the component/view is deactivated
 *
 * Framework integration notes:
 *
 *   React:
 *     useEffect(() => { manager.start(); return () => manager.stop(); }, [publicKey]);
 *
 *   Vue (Composition API):
 *     onMounted(() => manager.start());
 *     onUnmounted(() => manager.stop());
 *
 *   Svelte:
 *     onMount(() => { manager.start(); return () => manager.stop(); });
 *
 *   Vanilla JS:
 *     manager.start();
 *     window.addEventListener("beforeunload", () => manager.stop(), { once: true });
 */

import { subscribeToAccountEvents } from "../../src/account/subscriptions";
import type { AccountEvent, EventSubscription } from "../../src/account/subscriptions";
import type { AccountInfo } from "../../src/account/types";
import type { SorokitError } from "../../src/shared/response";

export type SubscriptionStatus =
  | "idle"      // not yet started
  | "active"    // receiving events
  | "error"     // last event was an error; still retrying
  | "stopped";  // explicitly stopped; safe to discard

export interface AccountSubscriptionState {
  status: SubscriptionStatus;
  /** Most recently received account data, or null before the first event. */
  account: AccountInfo | null;
  /**
   * Most recent error — present when status is "error".
   * Cleared on the next successful event.
   */
  lastError: SorokitError | null;
  /** Number of consecutive errors since the last successful event. */
  consecutiveErrors: number;
  /** ISO timestamp of the last successful account update. */
  lastUpdatedAt: string | null;
}

export interface AccountSubscriptionManagerOptions {
  /** Called whenever the account state updates successfully. */
  onUpdate: (account: AccountInfo) => void;
  /**
   * Called when the subscription encounters a network or fetch error.
   * The subscription continues retrying — call `manager.stop()` explicitly
   * if you want to halt after an error.
   */
  onError?: (error: SorokitError) => void;
  /**
   * Called whenever the internal state changes (useful for reactive binding).
   * Receives the full state snapshot.
   */
  onStateChange?: (state: Readonly<AccountSubscriptionState>) => void;
  /**
   * Called when the account is disconnected (not found on-chain).
   * The subscription stops automatically on `ACCOUNT_NOT_FOUND`.
   */
  onDisconnect?: (publicKey: string) => void;
  /** Polling interval in milliseconds. Default: 5 000. */
  pollIntervalMs?: number;
}

const ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND";

export class AccountSubscriptionManager {
  private readonly horizonUrl: string;
  private readonly publicKey: string;
  private readonly options: AccountSubscriptionManagerOptions;

  private state: AccountSubscriptionState = {
    status: "idle",
    account: null,
    lastError: null,
    consecutiveErrors: 0,
    lastUpdatedAt: null,
  };

  private subscription: EventSubscription | null = null;
  private abortController: AbortController | null = null;

  constructor(
    horizonUrl: string,
    publicKey: string,
    options: AccountSubscriptionManagerOptions,
  ) {
    this.horizonUrl = horizonUrl;
    this.publicKey = publicKey;
    this.options = options;
  }

  /** Current state snapshot. */
  getState(): Readonly<AccountSubscriptionState> {
    return { ...this.state };
  }

  /**
   * Start the subscription.  Safe to call from a component mount hook.
   * Calling `start()` on an already-active manager is a no-op.
   */
  start(): void {
    if (this.state.status === "active") return;

    this.abortController = new AbortController();
    this._setState({ ...this.state, status: "active" });

    this.subscription = subscribeToAccountEvents(
      this.horizonUrl,
      this.publicKey,
      ["balance_updated"],
      (event: AccountEvent) => this._handleEvent(event),
      {
        signal: this.abortController.signal,
        polling: { intervalMs: this.options.pollIntervalMs ?? 5_000 },
      },
    );
  }

  /**
   * Stop the subscription and release all resources.
   * Safe to call from a component unmount hook.
   * Calling `stop()` more than once is a no-op.
   */
  stop(): void {
    if (this.state.status === "stopped") return;

    this.subscription?.unsubscribe();
    this.subscription = null;

    this.abortController?.abort();
    this.abortController = null;

    this._setState({ ...this.state, status: "stopped" });
  }

  /**
   * Restart the subscription (e.g. after a network recovery).
   * Stops the current subscription cleanly before starting a new one.
   * The existing account state is preserved so the UI does not flash to empty.
   */
  restart(): void {
    if (this.subscription) {
      this.subscription.unsubscribe();
      this.subscription = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    // Reset to idle so start() will proceed
    this._setState({ ...this.state, status: "idle" });
    this.start();
  }

  private _handleEvent(event: AccountEvent): void {
    // `subscribeToAccountEvents` only calls this callback with successful
    // account data — it skips error results internally when polling.
    const updatedState: AccountSubscriptionState = {
      ...this.state,
      status: "active",
      account: event.account,
      lastError: null,
      consecutiveErrors: 0,
      lastUpdatedAt: new Date().toISOString(),
    };
    this._setState(updatedState);
    this.options.onUpdate(event.account);
  }

  /**
   * Handle a subscription-level error.  Called by the external error boundary
   * or by callers that detect a network failure and want to record it.
   *
   * `subscribeToAccountEvents` does not expose per-poll errors to the event
   * callback. If the application needs error visibility at the poll level, use
   * `streamAccount` directly and check `result.status === "error"` in the loop.
   * This method provides a consistent way to push those errors into the manager
   * state from an outer wrapper.
   */
  reportError(error: SorokitError): void {
    const isDisconnect = error.code === ACCOUNT_NOT_FOUND;

    const updatedState: AccountSubscriptionState = {
      ...this.state,
      status: isDisconnect ? "stopped" : "error",
      lastError: error,
      consecutiveErrors: isDisconnect ? 0 : this.state.consecutiveErrors + 1,
    };
    this._setState(updatedState);

    if (isDisconnect) {
      this.stop();
      this.options.onDisconnect?.(this.publicKey);
    } else {
      this.options.onError?.(error);
    }
  }

  private _setState(next: AccountSubscriptionState): void {
    this.state = next;
    this.options.onStateChange?.(this.state);
  }
}
