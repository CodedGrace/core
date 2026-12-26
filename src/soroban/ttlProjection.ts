/**
 * Ledger-aware TTL projection helper (#362).
 *
 * Contract TTL values are expressed in ledger sequence numbers, not wall-clock time.
 * This module converts remaining ledgers to an approximate wall-clock expiry using an
 * explicit ledger-close-time assumption. The assumption is stated in every result so
 * callers can record and surface it to users.
 *
 * **Caution:** Projected dates are advisory only. Ledger close times vary with network
 * conditions. Do not use them for authorization decisions; use them for display and
 * renewal scheduling.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

// ─── Network assumptions ──────────────────────────────────────────────────────

/**
 * Default network assumptions used when no override is supplied.
 *
 * Stellar Testnet and Mainnet both target a 5-second ledger close time, though
 * actual close times vary. Futurenet and local networks may differ significantly.
 */
export const TTL_PROJECTION_ASSUMPTIONS = {
  /**
   * Target ledger close time in seconds for Stellar Testnet and Mainnet.
   * Use this as a starting point; override `ledgerCloseTimeSeconds` for other networks.
   */
  DEFAULT_LEDGER_CLOSE_TIME_SECONDS: 5,
  NOTE: "Projected expiry is an approximation. Stellar Testnet and Mainnet target 5 s/ledger, but actual close times vary. Do not use this value for authorization decisions.",
} as const;

// ─── Interfaces ───────────────────────────────────────────────────────────────

/**
 * Inputs required to project a TTL value to a wall-clock expiry.
 */
export interface TtlProjectionInput {
  /** The ledger sequence at which the entry expires (`liveUntilLedgerSeq` from the RPC response). */
  liveUntilLedgerSeq: number;
  /** The latest ledger returned by the RPC node at the time of the read. */
  latestLedger: number;
  /**
   * Assumed close time per ledger in seconds.
   * Defaults to {@link TTL_PROJECTION_ASSUMPTIONS.DEFAULT_LEDGER_CLOSE_TIME_SECONDS} (5 s).
   * Override this for networks that close at a different rate.
   */
  ledgerCloseTimeSeconds?: number;
}

/**
 * Result of a TTL projection, including the projected expiry and the assumptions used.
 */
export interface TtlProjectionResult {
  /** Number of ledgers remaining until the entry expires. `0` means already expired. */
  remainingLedgers: number;
  /** The ledger close time assumption used for this projection, in seconds. */
  ledgerCloseTimeSeconds: number;
  /**
   * Approximate milliseconds from `nowMs` until expiry.
   * `0` when the entry is already expired.
   */
  projectedExpiryMs: number;
  /**
   * Approximate wall-clock expiry as an ISO 8601 string.
   * When expired, this is set to the current time (or `nowMs`).
   */
  projectedExpiryDate: string;
  /** The assumptions used to compute this projection. Always present in the result. */
  assumptions: {
    ledgerCloseTimeSeconds: number;
    latestLedger: number;
    liveUntilLedgerSeq: number;
    note: string;
  };
  /**
   * TTL lifecycle state.
   * - `"present"` — entry is live at `latestLedger`.
   * - `"expired"` — entry's TTL has elapsed.
   */
  state: "present" | "expired";
  /**
   * Advisory warning issued when `latestLedger` appears stale (i.e. more than
   * `staleAfterLedgers` behind the expected head). Present only when triggered.
   */
  warning?: string;
}

/**
 * Options for {@link projectTtlExpiry}.
 */
export interface ProjectTtlOptions {
  /**
   * Override for the current time, expressed as milliseconds since the Unix epoch.
   * Useful for deterministic testing. Defaults to `Date.now()`.
   */
  nowMs?: number;
  /**
   * Number of ledgers beyond which the provided `latestLedger` is considered
   * potentially stale. A warning is added to the result when
   * `liveUntilLedgerSeq - latestLedger` exceeds this value because that implies
   * the latestLedger value itself may not reflect the true chain head.
   * Default: `50`.
   */
  staleAfterLedgers?: number;
}

// ─── Projection function ──────────────────────────────────────────────────────

/**
 * Project a contract ledger entry's TTL to an approximate wall-clock expiry.
 *
 * @param input   - Ledger values from the RPC response and optional close-time assumption.
 * @param options - Optional overrides for `nowMs` and stale-ledger threshold.
 *
 * @returns `SorokitResult<TtlProjectionResult>` — an error when `liveUntilLedgerSeq`
 *   is `undefined`/`null` (missing entry) or when inputs are out of range.
 *
 * @example
 * ```ts
 * const result = projectTtlExpiry({
 *   liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
 *   latestLedger: response.latestLedger,
 * });
 * if (result.status === "ok") {
 *   console.log(result.data.projectedExpiryDate);
 * }
 * ```
 */
export function projectTtlExpiry(
  input: TtlProjectionInput,
  options?: ProjectTtlOptions,
): SorokitResult<TtlProjectionResult> {
  // Guard: missing TTL
  if (input.liveUntilLedgerSeq === undefined || input.liveUntilLedgerSeq === null) {
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      "Cannot project TTL: liveUntilLedgerSeq is absent. The entry may be missing or was never written.",
    );
  }

  // Guard: invalid numeric inputs
  if (!Number.isFinite(input.liveUntilLedgerSeq) || input.liveUntilLedgerSeq < 0) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Invalid liveUntilLedgerSeq: ${input.liveUntilLedgerSeq}. Must be a non-negative finite number.`,
    );
  }
  if (!Number.isFinite(input.latestLedger) || input.latestLedger < 0) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Invalid latestLedger: ${input.latestLedger}. Must be a non-negative finite number.`,
    );
  }

  const ledgerCloseTimeSeconds =
    input.ledgerCloseTimeSeconds ??
    TTL_PROJECTION_ASSUMPTIONS.DEFAULT_LEDGER_CLOSE_TIME_SECONDS;

  if (!Number.isFinite(ledgerCloseTimeSeconds) || ledgerCloseTimeSeconds <= 0) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Invalid ledgerCloseTimeSeconds: ${ledgerCloseTimeSeconds}. Must be a positive finite number.`,
    );
  }

  const nowMs = options?.nowMs ?? Date.now();
  const staleAfterLedgers = options?.staleAfterLedgers ?? 50;
  if (!Number.isFinite(staleAfterLedgers) || staleAfterLedgers < 0) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Invalid staleAfterLedgers: ${staleAfterLedgers}. Must be a non-negative finite number.`,
    );
  }
  if (!Number.isFinite(nowMs)) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Invalid nowMs: ${nowMs}. Must be a finite number.`,
    );
  }

  const remainingLedgers = Math.max(0, input.liveUntilLedgerSeq - input.latestLedger);
  const isExpired = input.liveUntilLedgerSeq <= input.latestLedger;

  const projectedExpiryMs = isExpired
    ? 0
    : remainingLedgers * ledgerCloseTimeSeconds * 1000;

  const projectedExpiryDate = new Date(nowMs + projectedExpiryMs).toISOString();

  const assumptions = {
    ledgerCloseTimeSeconds,
    latestLedger: input.latestLedger,
    liveUntilLedgerSeq: input.liveUntilLedgerSeq,
    note: TTL_PROJECTION_ASSUMPTIONS.NOTE,
  };

  const result: TtlProjectionResult = {
    remainingLedgers,
    ledgerCloseTimeSeconds,
    projectedExpiryMs,
    projectedExpiryDate,
    assumptions,
    state: isExpired ? "expired" : "present",
  };

  // Staleness check: when remainingLedgers exceeds `staleAfterLedgers`, the
  // latestLedger value supplied by the caller may not reflect the current chain
  // head (e.g. it was cached from an earlier RPC call). Warn so callers can
  // decide whether to refresh before trusting the projection.
  if (remainingLedgers > staleAfterLedgers) {
    result.warning =
      `latestLedger (${input.latestLedger}) may not reflect the current chain head — ` +
      `${remainingLedgers.toLocaleString()} ledger(s) remain until expiry, which exceeds the ` +
      `staleness threshold of ${staleAfterLedgers}. ` +
      `Fetch a fresh latestLedger from the RPC node for more accurate projections.`;
  }

  return ok(result);
}

// ─── Convenience helper for missing entries ───────────────────────────────────

/**
 * Convenience function that returns a typed error for entries where `liveUntilLedgerSeq`
 * is absent (the entry is missing from the RPC response).
 *
 * Use this when you have already determined that an entry is missing and want a
 * consistent error shape without calling {@link projectTtlExpiry} with `undefined`.
 *
 * @example
 * ```ts
 * if (!entry) {
 *   const missing = projectTtlFromMissing();
 *   console.error(missing.error.message);
 * }
 * ```
 */
export function projectTtlFromMissing(): SorokitResult<TtlProjectionResult> {
  return err(
    SorokitErrorCode.CONTRACT_READ_FAILED,
    "Cannot project TTL for a missing entry. The contract data was not returned by the RPC node — it may never have been written or has been archived.",
  );
}
