/**
 * Transaction submission lifecycle callbacks (#278).
 *
 * Browser UIs need to render meaningful state between transaction
 * preparation, wallet signing, submission, and confirmation without
 * polling internal SDK state. This module exposes a subscription API for
 * those transitions.
 *
 * ## Event ordering
 *
 * A successful submission produces events in this order (no duplicates):
 *
 *   building → signing → submitting → confirmed
 *
 * A failure produces events up to and including the failed stage:
 *
 *   building → signing → submitting → failed
 *   building → signing → rejected            (user rejected the wallet prompt)
 *   building → signing → submitting → timeout
 *
 * Terminal events (`confirmed`, `failed`, `rejected`, `timeout`) are never
 * emitted more than once per submission. No event is emitted after a
 * terminal event for the same `submissionId`.
 *
 * ## Thread-safety
 *
 * JavaScript is single-threaded; listener registration and dispatch both run
 * synchronously on the event loop, so no additional locking is needed.
 *
 * ## Browser safety
 *
 * This module has no top-level side effects. It does not access `window`,
 * `document`, or any other page global at import time.
 */

import type { SorokitError } from "../shared/response";

// ─── Event types ─────────────────────────────────────────────────────────────

/**
 * Non-terminal lifecycle stages. These are emitted at most once per
 * `submissionId` and always precede any terminal event.
 */
export type TransactionLifecycleStage =
  | "building"    // Transaction XDR is being assembled
  | "signing"     // Wallet prompt is open — waiting for user approval
  | "submitting"; // Signed XDR has been sent to Horizon

/**
 * Terminal lifecycle outcomes. After one of these is emitted for a given
 * `submissionId`, no further events will be emitted for that id.
 */
export type TransactionLifecycleOutcome =
  | "confirmed"   // Transaction landed in a ledger successfully
  | "failed"      // Horizon rejected the transaction or a network error occurred
  | "rejected"    // User dismissed the wallet signing prompt
  | "timeout";    // Submission succeeded but Horizon did not confirm within its window

/**
 * All lifecycle event names (stage + outcome).
 */
export type TransactionLifecycleEventName =
  | TransactionLifecycleStage
  | TransactionLifecycleOutcome;

// ─── Discriminated event union ────────────────────────────────────────────────

/** Emitted when the SDK starts assembling a transaction. */
export interface BuildingEvent {
  event: "building";
  submissionId: string;
  timestamp: string;
}

/** Emitted when the wallet prompt is opened. */
export interface SigningEvent {
  event: "signing";
  submissionId: string;
  timestamp: string;
}

/** Emitted when the signed XDR has been dispatched to Horizon. */
export interface SubmittingEvent {
  event: "submitting";
  submissionId: string;
  /** Transaction hash derived from the signed XDR, available once the envelope is parsed. */
  txHash?: string | undefined;
  timestamp: string;
}

/** Emitted when the transaction is confirmed in a ledger. */
export interface ConfirmedEvent {
  event: "confirmed";
  submissionId: string;
  /** Transaction hash as returned by Horizon. */
  txHash: string;
  ledger: number;
  timestamp: string;
}

/** Emitted when the transaction is rejected by Horizon or a network error occurs. */
export interface FailedEvent {
  event: "failed";
  submissionId: string;
  txHash?: string | undefined;
  error: SorokitError;
  timestamp: string;
}

/** Emitted when the user rejects the wallet signing prompt. */
export interface RejectedEvent {
  event: "rejected";
  submissionId: string;
  error: SorokitError;
  timestamp: string;
}

/**
 * Emitted when Horizon accepted the submission but did not confirm it within
 * its timeout window. The transaction may still land in a future ledger.
 */
export interface TimedOutEvent {
  event: "timeout";
  submissionId: string;
  txHash?: string | undefined;
  timestamp: string;
}

/**
 * Discriminated union of all transaction lifecycle events.
 *
 * Switch on `event` to narrow to the specific shape:
 *
 * @example
 * onTransactionLifecycle((e) => {
 *   switch (e.event) {
 *     case "building":   setStatus("Building transaction…"); break;
 *     case "signing":    setStatus("Waiting for wallet approval…"); break;
 *     case "submitting": setStatus("Submitting to network…"); break;
 *     case "confirmed":  setStatus(`Confirmed in ledger ${e.ledger}`); break;
 *     case "failed":     setStatus(`Failed: ${e.error.message}`); break;
 *     case "rejected":   setStatus("Rejected by wallet"); break;
 *     case "timeout":    setStatus("Timed out — may still confirm"); break;
 *   }
 * });
 */
export type TransactionLifecycleEvent =
  | BuildingEvent
  | SigningEvent
  | SubmittingEvent
  | ConfirmedEvent
  | FailedEvent
  | RejectedEvent
  | TimedOutEvent;

// ─── Listener type ────────────────────────────────────────────────────────────

/**
 * A callback invoked for each lifecycle event. The callback is synchronous
 * from the SDK's perspective — a thrown exception is caught and logged but
 * does not interrupt the transaction flow.
 */
export type TransactionLifecycleListener = (
  event: TransactionLifecycleEvent,
) => void;

/** Returned by {@link onTransactionLifecycle}. Call to remove the listener. */
export interface LifecycleUnsubscribe {
  (): void;
}

// ─── Internal registry ────────────────────────────────────────────────────────

const _listeners = new Set<TransactionLifecycleListener>();

/**
 * Track which submissionIds have already emitted a terminal event so we
 * never emit a second terminal event for the same submission.
 *
 * Keys are submissionId values. We use a simple Set; entries are pruned
 * lazily when the set grows large to keep memory bounded.
 */
const _terminated = new Set<string>();

const _TERMINATED_PRUNE_THRESHOLD = 500;

function maybeTerminated(submissionId: string): boolean {
  return _terminated.has(submissionId);
}

function markTerminated(submissionId: string): void {
  if (_terminated.size >= _TERMINATED_PRUNE_THRESHOLD) {
    // Prune the oldest half. Sets preserve insertion order.
    const iter = _terminated.values();
    const half = Math.floor(_terminated.size / 2);
    for (let i = 0; i < half; i++) {
      const v = iter.next().value;
      if (v !== undefined) _terminated.delete(v);
    }
  }
  _terminated.add(submissionId);
}

// ─── Public subscription API ──────────────────────────────────────────────────

/**
 * Subscribe to transaction submission lifecycle events.
 *
 * The listener receives every {@link TransactionLifecycleEvent} emitted for
 * any in-flight submission. Use `submissionId` to correlate events that
 * belong to the same operation.
 *
 * Returns an unsubscribe function. Call it when the subscribing component
 * unmounts or the subscription is no longer needed to prevent memory leaks.
 *
 * @example
 * // React component
 * useEffect(() => {
 *   const unsub = onTransactionLifecycle((e) => {
 *     if (e.submissionId !== mySubmissionId) return;
 *     dispatch({ type: "TX_LIFECYCLE", payload: e });
 *   });
 *   return unsub; // cleanup on unmount
 * }, [mySubmissionId]);
 *
 * @param listener - Callback invoked for each lifecycle event.
 * @returns An unsubscribe function.
 */
export function onTransactionLifecycle(
  listener: TransactionLifecycleListener,
): LifecycleUnsubscribe {
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}

/**
 * Remove all registered lifecycle listeners and reset all internal state.
 *
 * Intended for use in tests and to clean up module state between renders
 * during hot-module replacement. Not intended for production call sites.
 */
export function clearLifecycleListeners(): void {
  _listeners.clear();
  _terminated.clear();
}

/**
 * Returns the count of currently registered lifecycle listeners.
 * Useful for diagnostics and tests.
 */
export function getLifecycleListenerCount(): number {
  return _listeners.size;
}

// ─── Internal dispatch (not exported from the public index) ──────────────────

/**
 * Emit a lifecycle event to all registered listeners.
 *
 * Rules enforced here:
 * - Terminal events (`confirmed`, `failed`, `rejected`, `timeout`) are
 *   emitted at most once per `submissionId`. Subsequent calls for the same
 *   id are silently ignored.
 * - Listener exceptions are caught and logged to `console.error` so one
 *   misbehaving listener cannot abort the transaction flow.
 *
 * This function is intentionally not part of the public SDK surface. It is
 * called internally by `submitTransaction` and related helpers.
 *
 * @internal
 */
export function emitLifecycleEvent(event: TransactionLifecycleEvent): void {
  const isTerminal =
    event.event === "confirmed" ||
    event.event === "failed" ||
    event.event === "rejected" ||
    event.event === "timeout";

  if (isTerminal) {
    if (maybeTerminated(event.submissionId)) {
      // A terminal event was already emitted for this submission — drop it.
      return;
    }
    markTerminated(event.submissionId);
  }

  for (const listener of _listeners) {
    try {
      listener(event);
    } catch (err) {
      // Surface the error without letting it abort the loop.
      // eslint-disable-next-line no-console
      console.error(
        "[sorokit] Transaction lifecycle listener threw an error:",
        err,
      );
    }
  }
}

// ─── Submission ID generator ─────────────────────────────────────────────────

let _counter = 0;

/**
 * Generate a unique submission ID for one transaction lifecycle.
 *
 * Uses a monotonic counter combined with a timestamp so IDs are unique
 * across page loads within the same session. The ID is not cryptographically
 * random — it is only used for event correlation within a single page session.
 *
 * @internal
 */
export function generateSubmissionId(): string {
  _counter += 1;
  return `sub_${Date.now()}_${_counter}`;
}
