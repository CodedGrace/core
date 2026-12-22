/**
 * Contract authorization expiration detection (#376).
 *
 * Soroban authorization entries carry a ledger sequence expiry. If significant
 * time passes between simulation and submission — due to network congestion,
 * user confirmation delays, or multi-sig coordination — the authorization can
 * expire, producing an avoidable submission failure.
 *
 * This module exposes types and a validator for checking expiration before
 * submission. The validation path is explicit: it requires the caller to supply
 * a current ledger sequence (or a trusted timestamp-based estimate). It never
 * silently falls back to "valid" when expiry metadata is missing.
 *
 * Network and ledger assumptions:
 *   - Ledger closes approximately every 5 seconds on Stellar mainnet/testnet.
 *   - The caller is responsible for supplying a current ledger sequence obtained
 *     from a trusted RPC call (e.g. rpc.getLatestLedger()).
 *   - Clock skew between client and network is not accounted for.
 */

import { xdr } from "@stellar/stellar-sdk";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

/** Authorization entry expiration metadata. */
export interface AuthorizationExpiry {
  /** The ledger sequence at which this authorization entry expires. */
  expiresAtLedger: number;
  /** Ledger sequences remaining until expiry (currentLedger - expiresAtLedger). */
  ledgersRemaining: number;
  /** Whether this authorization has already expired. */
  expired: boolean;
  /** Whether expiry metadata was present. False means the check is uncertain. */
  expiryKnown: boolean;
}

/** Input for validating a single authorization entry. */
export interface AuthExpirationCheckInput {
  /**
   * The authorization entry to check. Provide either an xdr.SorobanAuthorizationEntry
   * or its base64-encoded XDR string.
   */
  authEntry: xdr.SorobanAuthorizationEntry | string;
  /**
   * The current ledger sequence number. Obtain this from your RPC provider
   * via rpc.getLatestLedger() before submission.
   */
  currentLedger: number;
  /**
   * Optional: a grace period in ledgers. An entry expiring within this many
   * ledgers is treated as expired. Defaults to 0 (no grace period).
   * Set to e.g. 2–5 to guard against confirmation delays.
   */
  gracePeriodLedgers?: number;
}

/** Validation result for one authorization entry. */
export interface AuthExpirationCheckResult {
  /** Expiry metadata extracted from the entry. */
  expiry: AuthorizationExpiry;
  /** True when the entry is valid (not expired and expiry is known). */
  valid: boolean;
  /**
   * Describes the validation outcome. When valid is false, this explains
   * why and what the caller should do.
   */
  message: string;
}

/** Input for batch validation across multiple auth entries. */
export interface BatchAuthExpirationInput {
  authEntries: Array<xdr.SorobanAuthorizationEntry | string>;
  currentLedger: number;
  gracePeriodLedgers?: number;
}

/** Batch validation result. */
export interface BatchAuthExpirationResult {
  results: AuthExpirationCheckResult[];
  /** True when all entries passed validation. */
  allValid: boolean;
  /** Entries that failed validation, by index. */
  expiredIndices: number[];
}

function decodeAuthEntry(
  entry: xdr.SorobanAuthorizationEntry | string,
): xdr.SorobanAuthorizationEntry {
  if (typeof entry === "string") {
    return xdr.SorobanAuthorizationEntry.fromXDR(entry, "base64");
  }
  return entry;
}

function extractExpiryLedger(
  entry: xdr.SorobanAuthorizationEntry,
): number | undefined {
  try {
    const credentials = entry.credentials();
    // Address credentials carry a signatureExpirationLedger field
    if (credentials.switch().name === "sorobanCredentialsAddress") {
      const addressCreds = credentials.address();
      const expiry = addressCreds.signatureExpirationLedger();
      if (typeof expiry === "number" && expiry > 0) return expiry;
      if (typeof expiry === "bigint") return Number(expiry);
    }
  } catch {
    // Credentials type or structure not as expected — expiry is unknown.
  }
  return undefined;
}

/**
 * Check whether a single Soroban authorization entry has expired.
 *
 * @param input - The auth entry and current ledger sequence to check against.
 * @returns A {@link SorokitResult} containing an {@link AuthExpirationCheckResult}.
 *
 * @example
 * const result = checkAuthExpiration({ authEntry, currentLedger: 1234567 });
 * if (result.status === "ok" && !result.data.valid) {
 *   console.error("Authorization expired:", result.data.message);
 * }
 */
export function checkAuthExpiration(
  input: AuthExpirationCheckInput,
): SorokitResult<AuthExpirationCheckResult> {
  const { currentLedger, gracePeriodLedgers = 0 } = input;

  if (!Number.isInteger(currentLedger) || currentLedger < 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      `checkAuthExpiration: currentLedger must be a non-negative integer, got ${currentLedger}.`,
    );
  }

  let decoded: xdr.SorobanAuthorizationEntry;
  try {
    decoded = decodeAuthEntry(input.authEntry);
  } catch (cause) {
    return err(
      SorokitErrorCode.XDR_INVALID,
      `checkAuthExpiration: failed to decode authorization entry XDR: ${cause instanceof Error ? cause.message : String(cause)}`,
      cause,
    );
  }

  const expiresAtLedger = extractExpiryLedger(decoded);

  if (expiresAtLedger === undefined) {
    const expiry: AuthorizationExpiry = {
      expiresAtLedger: 0,
      ledgersRemaining: 0,
      expired: false,
      expiryKnown: false,
    };
    return ok({
      expiry,
      valid: false,
      message:
        "Authorization expiry metadata is not available for this entry type. " +
        "Cannot confirm whether the authorization is still valid. " +
        "Re-simulate to obtain a fresh authorization before submitting.",
    });
  }

  const effectiveExpiry = expiresAtLedger - gracePeriodLedgers;
  const ledgersRemaining = effectiveExpiry - currentLedger;
  const expired = currentLedger >= effectiveExpiry;

  const expiry: AuthorizationExpiry = {
    expiresAtLedger,
    ledgersRemaining: Math.max(0, ledgersRemaining),
    expired,
    expiryKnown: true,
  };

  if (expired) {
    return ok({
      expiry,
      valid: false,
      message:
        `Authorization expired at ledger ${expiresAtLedger} (current: ${currentLedger}). ` +
        "Re-simulate the transaction to obtain a fresh authorization entry before submitting.",
    });
  }

  return ok({
    expiry,
    valid: true,
    message: `Authorization valid. Expires at ledger ${expiresAtLedger} (${ledgersRemaining} ledger(s) remaining).`,
  });
}

/**
 * Validate multiple authorization entries in a single call.
 *
 * Returns a {@link BatchAuthExpirationResult} with per-entry results. When any
 * entry fails, `allValid` is false and `expiredIndices` lists the failing positions.
 *
 * @example
 * const batch = checkAuthExpirationBatch({ authEntries, currentLedger: 1234567 });
 * if (!batch.allValid) {
 *   console.error("Expired entries at indices:", batch.expiredIndices);
 * }
 */
export function checkAuthExpirationBatch(
  input: BatchAuthExpirationInput,
): BatchAuthExpirationResult {
  const results: AuthExpirationCheckResult[] = [];
  const expiredIndices: number[] = [];

  for (let i = 0; i < input.authEntries.length; i++) {
    const entry = input.authEntries[i]!;
    const result = checkAuthExpiration({
      authEntry: entry,
      currentLedger: input.currentLedger,
      ...(input.gracePeriodLedgers !== undefined
        ? { gracePeriodLedgers: input.gracePeriodLedgers }
        : {}),
    });

    if (result.status === "error") {
      // A decode or validation error — treat the entry as invalid.
      results.push({
        expiry: { expiresAtLedger: 0, ledgersRemaining: 0, expired: true, expiryKnown: false },
        valid: false,
        message: result.error.message,
      });
      expiredIndices.push(i);
    } else {
      results.push(result.data);
      if (!result.data.valid) expiredIndices.push(i);
    }
  }

  return {
    results,
    allValid: expiredIndices.length === 0,
    expiredIndices,
  };
}
