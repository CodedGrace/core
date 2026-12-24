/**
 * errorPresentation.ts
 *
 * Typed mapping layer that converts a raw SorokitError into an
 * application-friendly presentation object.
 *
 * Goals
 * -----
 * - Group errors into actionable categories the UI can branch on without
 *   parsing error message strings or low-level codes.
 * - Surface whether the operation can be retried, and with what suggested UX.
 * - Retain the original SorokitError so nothing is suppressed.
 * - Stay browser-safe, framework-agnostic, and free of page globals.
 *
 * Usage
 * -----
 *   import { presentError } from "sorokit-core/shared";
 *
 *   const result = await client.account.get(publicKey);
 *   if (result.status === "error") {
 *     const p = presentError(result.error);
 *     if (p.retryable) showRetryButton(p.userMessage);
 *     else             showInlineError(p.userMessage);
 *   }
 */

import type { SorokitError } from "./response";
import { SorokitErrorCategory, SorokitErrorCode } from "./response";

// ---------------------------------------------------------------------------
// Presentation action — what the UI should offer the user
// ---------------------------------------------------------------------------

/**
 * The UI action most appropriate for this error.
 *
 * | Action           | Meaning |
 * |---|---|
 * | `retry`          | Offer a retry button; the operation is safe to repeat |
 * | `retry_wallet`   | Ask the user to reconnect their wallet and try again |
 * | `fix_input`      | Highlight the offending field; no retry until corrected |
 * | `contact_support`| Permanent or unknown failure; direct user to support |
 * | `dismiss`        | User-initiated cancellation; no action needed |
 */
export type ErrorPresentationAction =
  | "retry"
  | "retry_wallet"
  | "fix_input"
  | "contact_support"
  | "dismiss";

// ---------------------------------------------------------------------------
// Presentation severity — how prominently to surface the error
// ---------------------------------------------------------------------------

/**
 * | Severity  | Suggested UI treatment |
 * |---|---|
 * | `info`    | Inline note; no blocking UI |
 * | `warning` | Amber banner or toast |
 * | `error`   | Red inline message |
 * | `fatal`   | Full-page or modal error state |
 */
export type ErrorPresentationSeverity = "info" | "warning" | "error" | "fatal";

// ---------------------------------------------------------------------------
// Presented error — the value the UI consumes
// ---------------------------------------------------------------------------

export interface PresentedError {
  /**
   * Short, user-facing message suitable for display in a banner or toast.
   * Does not expose internal codes or stack traces.
   */
  userMessage: string;

  /**
   * Optional supplementary detail for inline error display (e.g. below a form
   * field or in an expanded error section). May be undefined when the
   * `userMessage` is already self-contained.
   */
  detail?: string;

  /** Whether the application should offer to retry this operation. */
  retryable: boolean;

  /** The recommended UI action for this error. */
  action: ErrorPresentationAction;

  /** How prominently to surface the error in the UI. */
  severity: ErrorPresentationSeverity;

  /**
   * Milliseconds to wait before auto-retrying, if the error carries a
   * retry-after hint (e.g. rate-limit responses). `undefined` when no hint
   * is available — the application should use its own backoff policy.
   */
  retryAfterMs?: number;

  /**
   * The original SDK error, retained in full so the application can log it,
   * send it to an error tracker, or inspect the raw code without re-fetching.
   * This field is never undefined — errors are never suppressed.
   */
  originalError: SorokitError;
}

// ---------------------------------------------------------------------------
// Per-code overrides
// ---------------------------------------------------------------------------

interface CodeOverride {
  userMessage: string;
  detail?: string;
  action: ErrorPresentationAction;
  severity: ErrorPresentationSeverity;
}

const CODE_OVERRIDES: Partial<Record<SorokitErrorCode, CodeOverride>> = {
  // Wallet errors
  [SorokitErrorCode.WALLET_NOT_FOUND]: {
    userMessage: "No wallet detected.",
    detail: "Install a Stellar wallet extension (e.g. Freighter) and reload the page.",
    action: "retry_wallet",
    severity: "error",
  },
  [SorokitErrorCode.WALLET_NOT_CONNECTED]: {
    userMessage: "Wallet not connected.",
    detail: "Connect your wallet and try again.",
    action: "retry_wallet",
    severity: "warning",
  },
  [SorokitErrorCode.WALLET_CONNECT_FAILED]: {
    userMessage: "Wallet connection failed.",
    detail: "Check that your wallet is unlocked and try connecting again.",
    action: "retry_wallet",
    severity: "error",
  },
  [SorokitErrorCode.WALLET_SIGN_REJECTED]: {
    userMessage: "Transaction rejected.",
    detail: "You declined the signing request. No funds were moved.",
    action: "dismiss",
    severity: "info",
  },
  [SorokitErrorCode.WALLET_SIGN_FAILED]: {
    userMessage: "Transaction signing failed.",
    detail: "Your wallet could not sign this transaction. Try again or reconnect.",
    action: "retry_wallet",
    severity: "error",
  },

  // Network / service errors
  [SorokitErrorCode.NETWORK_ERROR]: {
    userMessage: "Network request failed.",
    detail: "Check your internet connection and try again.",
    action: "retry",
    severity: "warning",
  },
  [SorokitErrorCode.SERVICE_UNAVAILABLE]: {
    userMessage: "Horizon is temporarily unavailable.",
    detail: "The network service is down. The app will retry automatically.",
    action: "retry",
    severity: "warning",
  },
  [SorokitErrorCode.RATE_LIMITED]: {
    userMessage: "Too many requests.",
    detail: "The app has been rate-limited. Please wait a moment before trying again.",
    action: "retry",
    severity: "warning",
  },
  [SorokitErrorCode.OPERATION_TIMEOUT]: {
    userMessage: "Request timed out.",
    detail: "The operation took too long. Confirm it has not already been submitted, then try again.",
    action: "retry",
    severity: "warning",
  },

  // Account errors
  [SorokitErrorCode.ACCOUNT_NOT_FOUND]: {
    userMessage: "Account not found.",
    detail: "This Stellar address does not exist on the network. Check the address and try again.",
    action: "fix_input",
    severity: "error",
  },
  [SorokitErrorCode.ACCOUNT_FETCH_FAILED]: {
    userMessage: "Could not load account data.",
    detail: "Failed to fetch account details from Horizon. Try again.",
    action: "retry",
    severity: "warning",
  },

  // Transaction errors
  [SorokitErrorCode.TX_SUBMIT_FAILED]: {
    userMessage: "Transaction submission failed.",
    detail: "The transaction was rejected by the network. Check the error detail for the result code.",
    action: "retry",
    severity: "error",
  },
  [SorokitErrorCode.TX_BUILD_FAILED]: {
    userMessage: "Could not build the transaction.",
    detail: "One or more transaction parameters are invalid.",
    action: "fix_input",
    severity: "error",
  },
  [SorokitErrorCode.TX_SEQUENCE_CONFLICT]: {
    userMessage: "Sequence number conflict.",
    detail: "Another transaction from this account was submitted simultaneously. Reload the account and try again.",
    action: "retry",
    severity: "warning",
  },
  [SorokitErrorCode.INVALID_TRANSACTION]: {
    userMessage: "Invalid transaction.",
    detail: "The transaction failed validation. Review the parameters and try again.",
    action: "fix_input",
    severity: "error",
  },

  // Contract errors
  [SorokitErrorCode.CONTRACT_INVOKE_FAILED]: {
    userMessage: "Contract call failed.",
    detail: "The Soroban contract returned an error. Check the contract state and your inputs.",
    action: "fix_input",
    severity: "error",
  },
  [SorokitErrorCode.CONTRACT_SIMULATE_FAILED]: {
    userMessage: "Contract simulation failed.",
    detail: "The contract could not be simulated. Verify the contract address and inputs.",
    action: "fix_input",
    severity: "error",
  },
  [SorokitErrorCode.SOROBAN_SIMULATION_FAILED]: {
    userMessage: "Simulation failed.",
    detail: "The Soroban RPC could not simulate this transaction.",
    action: "retry",
    severity: "error",
  },

  // Validation errors
  [SorokitErrorCode.INVALID_ADDRESS]: {
    userMessage: "Invalid Stellar address.",
    detail: "Enter a valid G-address (starts with G, 56 characters).",
    action: "fix_input",
    severity: "error",
  },
  [SorokitErrorCode.INVALID_CONFIG]: {
    userMessage: "Configuration error.",
    detail: "The SDK configuration is invalid. Check the endpoint and network settings.",
    action: "contact_support",
    severity: "fatal",
  },
  [SorokitErrorCode.MAINNET_SAFETY_LIMIT]: {
    userMessage: "Mainnet safety limit reached.",
    detail: "This operation was blocked by a mainnet safety check.",
    action: "fix_input",
    severity: "error",
  },

  // Internal / unknown
  [SorokitErrorCode.INTERNAL]: {
    userMessage: "An unexpected error occurred.",
    action: "contact_support",
    severity: "fatal",
  },
};

// ---------------------------------------------------------------------------
// Category-level defaults (used when no per-code override exists)
// ---------------------------------------------------------------------------

function categoryDefaults(error: SorokitError): Omit<CodeOverride, "userMessage"> & { userMessage: string } {
  switch (error.category) {
    case SorokitErrorCategory.WALLET:
      return {
        userMessage: "A wallet error occurred.",
        detail: "Check your wallet and try again.",
        action: "retry_wallet",
        severity: "error",
      };
    case SorokitErrorCategory.NETWORK:
      return {
        userMessage: "A network error occurred.",
        detail: "Check your connection and try again.",
        action: "retry",
        severity: "warning",
      };
    case SorokitErrorCategory.TIMEOUT:
      return {
        userMessage: "The operation timed out.",
        detail: "Confirm the operation has not already been submitted before retrying.",
        action: "retry",
        severity: "warning",
      };
    case SorokitErrorCategory.VALIDATION:
      return {
        userMessage: "Invalid input.",
        detail: "Correct the highlighted field and try again.",
        action: "fix_input",
        severity: "error",
      };
    case SorokitErrorCategory.CONTRACT:
      return {
        userMessage: "Contract error.",
        detail: "The Soroban contract could not complete the operation.",
        action: "fix_input",
        severity: "error",
      };
    case SorokitErrorCategory.TRANSACTION:
      return {
        userMessage: "Transaction error.",
        detail: "The transaction could not be submitted.",
        action: "retry",
        severity: "error",
      };
    default:
      return {
        userMessage: "An unexpected error occurred.",
        action: "contact_support",
        severity: "fatal",
      };
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Convert a `SorokitError` into a `PresentedError` suitable for display in a
 * frontend application.
 *
 * The original error is always retained in `originalError` — nothing is
 * suppressed. Use `presentError` at the UI boundary after branching on
 * `result.status === "error"`.
 *
 * @example
 * const result = await client.account.get(publicKey);
 * if (result.status === "error") {
 *   const p = presentError(result.error);
 *   showBanner({ message: p.userMessage, severity: p.severity });
 *   if (p.retryable) showRetryButton();
 * }
 */
export function presentError(error: SorokitError): PresentedError {
  const override = CODE_OVERRIDES[error.code];
  const defaults = categoryDefaults(error);

  const userMessage = override?.userMessage ?? defaults.userMessage;
  const detail = override?.detail ?? defaults.detail;
  const action = override?.action ?? defaults.action;
  const severity = override?.severity ?? defaults.severity;

  // `retryable` is authoritative from the error's recovery guidance when
  // present; fall back to inferring from the action.
  const retryable =
    error.recovery?.retryable ??
    (action === "retry" || action === "retry_wallet");

  const retryAfterMs = error.recovery?.retryAfterMs;

  return {
    userMessage,
    ...(detail !== undefined ? { detail } : {}),
    retryable,
    action,
    severity,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    originalError: error,
  };
}

/**
 * Convenience wrapper: maps a `SorokitResult` directly.
 * Returns `null` when the result is ok (no presentation needed).
 *
 * @example
 * const presented = presentResult(result);
 * if (presented) showBanner(presented.userMessage);
 */
export function presentResult<T>(
  result: { status: "ok"; data: T; error: null } | { status: "error"; data: null; error: SorokitError },
): PresentedError | null {
  if (result.status === "ok") return null;
  return presentError(result.error);
}
