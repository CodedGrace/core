/**
 * TTL-aware contract data reads (#51).
 *
 * Contract instance and persistent data expire at a known ledger sequence.
 * Applications need to distinguish three states: data is present and live,
 * data is present but expired, or data is absent entirely. This module
 * provides utilities to classify ledger entry state and read contract data
 * with explicit TTL awareness.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { SimulateTransactionResult } from "./types";

// ─── TTL state classification ─────────────────────────────────────────────────

/**
 * The TTL lifecycle state of a single contract ledger entry.
 *
 * - `"present"` — the entry exists and has not expired at the given ledger.
 * - `"expired"` — the entry exists in the response but its TTL has elapsed.
 * - `"missing"` — the entry was not returned by the RPC node (never existed or was archived).
 */
export type ContractDataTtlState = "present" | "expired" | "missing";

/**
 * Annotated result for a single contract data entry read.
 */
export interface ContractDataTtlResult {
  /** TTL lifecycle state at the time of the read. */
  ttlState: ContractDataTtlState;
  /** Ledger sequence at which the entry expires; `undefined` for missing entries. */
  liveUntilLedgerSeq?: number;
  /** Ledgers remaining until expiry; `0` for expired; `undefined` for missing. */
  remainingLedgers?: number;
  /** The latest ledger returned by the RPC node. */
  latestLedger: number;
}

/**
 * Classify a contract ledger entry's TTL state given the RPC response values.
 *
 * @param latestLedger     - The current ledger sequence from the RPC node.
 * @param liveUntilLedgerSeq - The entry's expiry ledger, or `undefined` if absent.
 *
 * @example
 * ```ts
 * const state = classifyContractDataTtl(50_000, 51_000); // "present"
 * const expired = classifyContractDataTtl(51_001, 51_000); // "expired"
 * const missing = classifyContractDataTtl(50_000, undefined); // "missing"
 * ```
 */
export function classifyContractDataTtl(
  latestLedger: number,
  liveUntilLedgerSeq: number | undefined,
): ContractDataTtlState {
  if (liveUntilLedgerSeq === undefined) return "missing";
  if (liveUntilLedgerSeq <= latestLedger) return "expired";
  return "present";
}

/**
 * Build a {@link ContractDataTtlResult} from raw RPC values.
 *
 * @param latestLedger        - Current ledger from the RPC response.
 * @param liveUntilLedgerSeq  - Entry expiry ledger, or `undefined` if not in response.
 */
export function buildContractDataTtlResult(
  latestLedger: number,
  liveUntilLedgerSeq: number | undefined,
): ContractDataTtlResult {
  const ttlState = classifyContractDataTtl(latestLedger, liveUntilLedgerSeq);
  const remainingLedgers =
    liveUntilLedgerSeq === undefined
      ? undefined
      : Math.max(0, liveUntilLedgerSeq - latestLedger);

  return {
    ttlState,
    ...(liveUntilLedgerSeq !== undefined ? { liveUntilLedgerSeq } : {}),
    ...(remainingLedgers !== undefined ? { remainingLedgers } : {}),
    latestLedger,
  };
}

// ─── TTL-aware read ───────────────────────────────────────────────────────────

/**
 * Options for {@link readContractDataWithTtl}.
 */
export interface ReadContractDataWithTtlOptions {
  /**
   * When `true`, an expired entry returns an error instead of a TTL result.
   * This is useful when callers must not use stale data.
   * Default: `false` — expired entries are reported but do not error.
   */
  errorOnExpired?: boolean;
  /**
   * When `true`, a missing entry returns an error.
   * Default: `false` — missing entries are reported as `ttlState: "missing"`.
   */
  errorOnMissing?: boolean;
}

/**
 * Read contract data TTL information from a pre-fetched ledger entry response.
 *
 * This function is intentionally decoupled from network I/O so it can be used
 * in tests with fixture data and in production with real RPC responses.
 *
 * @param latestLedger        - Current ledger sequence from the RPC node.
 * @param liveUntilLedgerSeq  - Entry's `liveUntilLedgerSeq`, or `undefined` if absent.
 * @param options             - Control whether expired/missing entries error.
 *
 * @example
 * ```ts
 * // With a real RPC response:
 * const rpc = new SorobanRpc.Server(rpcUrl);
 * const response = await rpc.getLedgerEntries(key);
 * const entry = response.entries[0];
 * const result = readContractDataWithTtl(
 *   response.latestLedger,
 *   entry?.liveUntilLedgerSeq,
 *   { errorOnExpired: true },
 * );
 * ```
 */
export function readContractDataWithTtl(
  latestLedger: number,
  liveUntilLedgerSeq: number | undefined,
  options?: ReadContractDataWithTtlOptions,
): SorokitResult<ContractDataTtlResult> {
  const ttlResult = buildContractDataTtlResult(latestLedger, liveUntilLedgerSeq);

  if (ttlResult.ttlState === "missing" && options?.errorOnMissing) {
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      "Contract data entry is missing — it may never have been written or has been archived.",
    );
  }

  if (ttlResult.ttlState === "expired" && options?.errorOnExpired) {
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      `Contract data entry expired at ledger ${liveUntilLedgerSeq} ` +
        `(current ledger: ${latestLedger}). Renew the entry before reading.`,
    );
  }

  return ok(ttlResult);
}

// ─── Refresh guidance ─────────────────────────────────────────────────────────

/**
 * Determine whether a contract data entry should be renewed based on its remaining TTL.
 *
 * Returns `true` when remaining ledgers fall at or below `thresholdLedgers`.
 * This is advisory — the caller decides whether and when to renew.
 *
 * @param remainingLedgers  - Ledgers until expiry (use 0 for already-expired entries).
 * @param thresholdLedgers  - Minimum acceptable remaining TTL. Default: 100.
 *
 * @example
 * ```ts
 * if (shouldRenewContractData(entry.remainingLedgers)) {
 *   await renewContractStorage(contractId, 100_000, renewOptions);
 * }
 * ```
 */
export function shouldRenewContractData(
  remainingLedgers: number,
  thresholdLedgers = 100,
): boolean {
  return remainingLedgers <= thresholdLedgers;
}

// ─── TTL extension decision workflow (#375) ───────────────────────────────────

/** Soroban contract storage durability class. */
export type ContractStorageDurability = "persistent" | "temporary" | "instance";

/**
 * Action recommended after inspecting a ledger entry's TTL state:
 * - `"none"`             — Entry is live with remaining TTL above `renewThresholdLedgers`.
 * - `"extend"`           — Entry is live and within the renewal window; build + simulate `ExtendFootprintTTL`.
 * - `"restore_required"` — Persistent/instance entry has expired; `ExtendFootprintTTL` alone cannot revive it
 *                          and `RestoreFootprint` (with simulation + fee approval) is required first.
 * - `"unavailable"`      — Entry is missing (never written / pruned / unavailable) or an expired temporary
 *                          entry that cannot be restored.
 */
export type TtlExtensionAction =
  | "none"
  | "extend"
  | "restore_required"
  | "unavailable";

/** Policy inputs for deciding whether and how to extend a contract data entry's TTL. */
export interface TtlExtensionPolicy {
  /** Renew when remaining ledgers are at or below this threshold (>= 0 integer). */
  renewThresholdLedgers: number;
  /**
   * Relative TTL target in ledgers from the last closed ledger (LCL) passed to
   * `Operation.extendFootprintTtl({ extendTo })`. Must be a positive integer.
   */
  extendToLedgers: number;
  /** Storage durability class of the inspected entry. Defaults to `"persistent"`. */
  durability?: ContractStorageDurability;
}

/** Structured decision returned by {@link evaluateTtlExtensionPolicy}. */
export interface TtlExtensionDecision {
  action: TtlExtensionAction;
  ttlState: ContractDataTtlState;
  durability: ContractStorageDurability;
  latestLedger: number;
  liveUntilLedgerSeq?: number;
  remainingLedgers?: number;
  /** Suggested relative `extendTo` value when `action === "extend"`. */
  recommendedExtendTo?: number;
  /** `true` when the next step is a state-mutating Soroban operation that must be simulated first. */
  requiresSimulation: boolean;
  /** Human-readable explanation of the policy outcome. */
  reason: string;
}

/** Result of evaluating a simulated TTL extension fee against an optional stroop cap. */
export interface TtlFeeEvaluation {
  approved: boolean;
  minResourceFee: string;
  totalFee: string;
  maxFeeStroops?: string;
  reason: string;
}

function parseNonNegativeStroops(
  value: string | bigint | undefined,
  fieldName: string,
): SorokitResult<bigint> {
  if (typeof value === "bigint") {
    if (value < 0n) {
      return err(
        SorokitErrorCode.VALIDATION,
        `${fieldName} must be a non-negative stroop integer.`,
      );
    }
    return ok(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return ok(BigInt(value.trim()));
  }
  return err(
    SorokitErrorCode.VALIDATION,
    `${fieldName} must be a non-negative integer string or bigint in stroops.`,
  );
}

/**
 * Evaluate a contract storage entry's TTL inspection result against an explicit
 * extension policy (#375).
 *
 * This helper is pure and read-only: it distinguishes inspection from extension,
 * never submits transactions, and does not replace contract authorization or
 * security audit review.
 */
export function evaluateTtlExtensionPolicy(
  latestLedger: number,
  liveUntilLedgerSeq: number | undefined,
  policy: TtlExtensionPolicy,
): SorokitResult<TtlExtensionDecision> {
  if (!Number.isInteger(latestLedger) || latestLedger < 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "latestLedger must be a non-negative integer.",
    );
  }
  if (
    liveUntilLedgerSeq !== undefined &&
    (!Number.isInteger(liveUntilLedgerSeq) || liveUntilLedgerSeq < 0)
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      "liveUntilLedgerSeq must be a non-negative integer when provided.",
    );
  }
  if (
    !Number.isInteger(policy.renewThresholdLedgers) ||
    policy.renewThresholdLedgers < 0
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      "renewThresholdLedgers must be a non-negative integer.",
    );
  }
  if (!Number.isInteger(policy.extendToLedgers) || policy.extendToLedgers <= 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "extendToLedgers must be a positive integer (relative ledgers from LCL).",
    );
  }

  const durability: ContractStorageDurability = policy.durability ?? "persistent";
  const inspected = buildContractDataTtlResult(latestLedger, liveUntilLedgerSeq);

  if (inspected.ttlState === "missing") {
    return ok({
      action: "unavailable",
      ttlState: inspected.ttlState,
      durability,
      latestLedger,
      requiresSimulation: false,
      reason:
        "Ledger entry is missing or unavailable from RPC; it cannot be extended blindly. Verify whether the entry was never written, already archived, or pruned.",
    });
  }

  if (inspected.ttlState === "expired") {
    if (durability === "temporary") {
      return ok({
        action: "unavailable",
        ttlState: inspected.ttlState,
        durability,
        latestLedger,
        ...(inspected.liveUntilLedgerSeq !== undefined
          ? { liveUntilLedgerSeq: inspected.liveUntilLedgerSeq }
          : {}),
        remainingLedgers: 0,
        requiresSimulation: false,
        reason:
          "Temporary storage entry has expired and cannot be extended or restored; the contract must recreate it if still needed.",
      });
    }

    return ok({
      action: "restore_required",
      ttlState: inspected.ttlState,
      durability,
      latestLedger,
      ...(inspected.liveUntilLedgerSeq !== undefined
        ? { liveUntilLedgerSeq: inspected.liveUntilLedgerSeq }
        : {}),
      remainingLedgers: 0,
      requiresSimulation: true,
      reason: `Expired ${durability} entry cannot be renewed with ExtendFootprintTTL alone; simulate and submit RestoreFootprint before extending TTL.`,
    });
  }

  const remaining = inspected.remainingLedgers ?? 0;
  if (shouldRenewContractData(remaining, policy.renewThresholdLedgers)) {
    return ok({
      action: "extend",
      ttlState: inspected.ttlState,
      durability,
      latestLedger,
      ...(inspected.liveUntilLedgerSeq !== undefined
        ? { liveUntilLedgerSeq: inspected.liveUntilLedgerSeq }
        : {}),
      remainingLedgers: remaining,
      recommendedExtendTo: policy.extendToLedgers,
      requiresSimulation: true,
      reason: `Remaining TTL (${remaining} ledgers) is within the ${policy.renewThresholdLedgers}-ledger renewal threshold; build and simulate ExtendFootprintTTL(${policy.extendToLedgers}) before signing.`,
    });
  }

  return ok({
    action: "none",
    ttlState: inspected.ttlState,
    durability,
    latestLedger,
    ...(inspected.liveUntilLedgerSeq !== undefined
      ? { liveUntilLedgerSeq: inspected.liveUntilLedgerSeq }
      : {}),
    remainingLedgers: remaining,
    requiresSimulation: false,
    reason: `Remaining TTL (${remaining} ledgers) exceeds the ${policy.renewThresholdLedgers}-ledger threshold; no extension needed.`,
  });
}

/**
 * Validate a simulated TTL extension transaction against an optional maximum
 * fee budget in stroops (#375).
 *
 * Returns an error result if simulation failed or produced unparseable fees —
 * never falls back to approving an unsimulated or failed transaction.
 */
export function evaluateTtlExtensionFee(
  simulation: SimulateTransactionResult,
  maxFeeStroops?: string | bigint,
): SorokitResult<TtlFeeEvaluation> {
  if (!simulation.success) {
    return err(
      SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
      `Cannot approve TTL extension fee for a failed simulation: ${
        simulation.error ?? "unknown simulation error"
      }`,
    );
  }

  const minFeeStr = simulation.feeBreakdown?.minResourceFee ?? simulation.fee;
  const totalFeeStr = simulation.feeBreakdown?.total ?? minFeeStr;

  const parsedMin = parseNonNegativeStroops(minFeeStr, "minResourceFee");
  if (parsedMin.status === "error") return parsedMin;

  const parsedTotal = parseNonNegativeStroops(totalFeeStr, "totalFee");
  if (parsedTotal.status === "error") return parsedTotal;

  if (maxFeeStroops === undefined) {
    return ok({
      approved: true,
      minResourceFee: parsedMin.data.toString(),
      totalFee: parsedTotal.data.toString(),
      reason:
        "Simulation succeeded; no maxFeeStroops ceiling configured. Review fees before signing.",
    });
  }

  const parsedMax = parseNonNegativeStroops(maxFeeStroops, "maxFeeStroops");
  if (parsedMax.status === "error") return parsedMax;

  const approved = parsedTotal.data <= parsedMax.data;
  return ok({
    approved,
    minResourceFee: parsedMin.data.toString(),
    totalFee: parsedTotal.data.toString(),
    maxFeeStroops: parsedMax.data.toString(),
    reason: approved
      ? `Simulated TTL extension fee (${parsedTotal.data.toString()} stroops) is within maxFeeStroops (${parsedMax.data.toString()}).`
      : `Simulated TTL extension fee (${parsedTotal.data.toString()} stroops) exceeds maxFeeStroops (${parsedMax.data.toString()}).`,
  });
}
