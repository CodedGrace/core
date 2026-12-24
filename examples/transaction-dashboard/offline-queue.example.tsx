/**
 * offline-queue.example.tsx
 *
 * Demonstrates the distinct lifecycle states a Stellar transaction can pass
 * through when connectivity is intermittent.  The states below model what
 * happens *before* and *after* a transaction reaches the network, making it
 * clear to users that "queued" is NOT a completed payment.
 *
 * Offline flow:
 *   prepared → signed → queued → submitted → confirmed
 *                                         └──────────→ failed
 */

import React from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Every distinct phase a transaction can be in during an offline-first flow.
 *
 * - prepared:  Transaction envelope built; not yet signed.
 * - signed:    Signed locally; awaiting network connectivity to submit.
 * - queued:    Handed to the local queue; not yet sent to the Stellar network.
 * - submitted: Sent to Horizon/Soroban RPC; awaiting ledger confirmation.
 * - confirmed: Included in a closed ledger — this is a completed payment.
 * - failed:    Rejected by the network or timed out; will not retry unless
 *              explicitly re-queued.
 */
export type OfflineTxState =
  | "prepared"
  | "signed"
  | "queued"
  | "submitted"
  | "confirmed"
  | "failed";

// ---------------------------------------------------------------------------
// Label + description maps
// ---------------------------------------------------------------------------

/** Short human-readable label for each state, suitable for badges or headings. */
export const OfflineTxStateLabel: Record<OfflineTxState, string> = {
  prepared: "Prepared",
  signed: "Signed",
  queued: "Queued",
  submitted: "Submitted",
  confirmed: "Confirmed",
  failed: "Failed",
};

/**
 * One-line description for each state.
 *
 * Non-terminal descriptions deliberately use phrases like "not yet", "awaiting",
 * or "held" so users cannot mistake an in-progress state for a completed payment.
 */
export const OfflineTxStateDescription: Record<OfflineTxState, string> = {
  prepared:
    "Transaction built but not yet signed — awaiting your authorization.",
  signed:
    "Signed locally and awaiting connectivity before it can be submitted.",
  queued:
    "Held locally — not yet sent to the network.",
  submitted:
    "Sent to the network and awaiting ledger confirmation.",
  confirmed:
    "Included in a closed ledger — payment is complete.",
  failed:
    "Rejected or timed out — the payment did not go through.",
};

// ---------------------------------------------------------------------------
// Pure helper functions
// ---------------------------------------------------------------------------

/**
 * Returns `true` when the transaction is already in-flight and resubmitting
 * it would risk a duplicate operation.
 *
 * Gate any "submit" action on `!isDuplicateSubmissionRisk(state)`.
 */
export function isDuplicateSubmissionRisk(state: OfflineTxState): boolean {
  return state === "queued" || state === "submitted";
}

/**
 * Returns `true` when no further state changes are expected.
 * A terminal transaction should not be retried automatically.
 */
export function isTerminalState(state: OfflineTxState): boolean {
  return state === "confirmed" || state === "failed";
}

// ---------------------------------------------------------------------------
// Icon map (semantic — not color-only)
// ---------------------------------------------------------------------------

const STATE_ICON: Record<OfflineTxState, string> = {
  prepared: "🔧",
  signed: "✍",
  queued: "⏳",
  submitted: "📡",
  confirmed: "✅",
  failed: "❌",
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface OfflineTransactionStatusProps {
  /** Current lifecycle state of the transaction. */
  state: OfflineTxState;
  /** Unique transaction identifier (hash or local ID). */
  txId: string;
  /** Error message rendered in an alert region when state is "failed". */
  errorMessage?: string;
  /**
   * How many submission attempts have been made so far.
   * Displayed when provided alongside `maxRetries`.
   */
  retryCount?: number;
  /**
   * Maximum number of automatic retries allowed.
   * Displayed when provided alongside `retryCount`.
   */
  maxRetries?: number;
}

/**
 * `OfflineTransactionStatus` renders the current state of an offline-queued
 * transaction with accessible live-region announcements.
 *
 * The `data-state` attribute on the container lets callers gate re-submission:
 *
 * ```tsx
 * const ref = useRef<HTMLDivElement>(null);
 * const canSubmit = ref.current?.dataset.state !== "queued" &&
 *                   ref.current?.dataset.state !== "submitted";
 * ```
 */
export function OfflineTransactionStatus({
  state,
  txId,
  errorMessage,
  retryCount,
  maxRetries,
}: OfflineTransactionStatusProps): React.ReactElement {
  const icon = STATE_ICON[state];
  const label = OfflineTxStateLabel[state];
  const description = OfflineTxStateDescription[state];

  const showRetry =
    retryCount !== undefined &&
    maxRetries !== undefined &&
    (state === "queued" || state === "failed");

  return (
    <div
      data-state={state}
      style={{ fontFamily: "sans-serif", padding: "1rem", maxWidth: 480 }}
    >
      {/* Live region: announces state changes to screen readers */}
      <div role="status" aria-live="polite" aria-atomic="true">
        <span
          aria-label={label}
          style={{ fontSize: "1.5rem", marginRight: "0.5rem" }}
        >
          {icon}
        </span>
        <strong>{label}</strong>
        <p style={{ margin: "0.25rem 0 0" }}>{description}</p>
      </div>

      {/* Transaction ID */}
      <p
        style={{
          fontSize: "0.8rem",
          color: "#555",
          marginTop: "0.5rem",
          wordBreak: "break-all",
        }}
      >
        TX: {txId}
      </p>

      {/* Retry counter */}
      {showRetry && (
        <p style={{ fontSize: "0.85rem", marginTop: "0.25rem" }}>
          Retry {retryCount}/{maxRetries}
        </p>
      )}

      {/* Error alert — only rendered when the transaction failed */}
      {state === "failed" && errorMessage && (
        <div
          role="alert"
          style={{
            marginTop: "0.75rem",
            padding: "0.5rem 0.75rem",
            background: "#fef2f2",
            border: "1px solid #fca5a5",
            borderRadius: 4,
            color: "#991b1b",
            fontSize: "0.875rem",
          }}
        >
          {errorMessage}
        </div>
      )}
    </div>
  );
}

export default OfflineTransactionStatus;
