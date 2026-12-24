/**
 * Transaction fee presentation with units, network context, and uncertainty (#344).
 *
 * Ensures developer tools, dashboards, and UIs never display a bare fee number
 * without units (`stroops` and `XLM`), network context, or clear distinction
 * between pre-submission estimates and final on-chain charges.
 *
 * All stroop arithmetic uses `BigInt` so unusually large fee values never lose
 * precision through IEEE-754 floating-point conversion.
 */

import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

// ─── Constants ────────────────────────────────────────────────────────────────

export const STROOPS_PER_XLM_BIGINT = 10_000_000n;

/**
 * Default threshold at or above which a fee triggers an unusually-large warning
 * (10,000,000 stroops = 1.0000000 XLM).
 */
export const DEFAULT_LARGE_FEE_WARNING_STROOPS = 10_000_000n;

// ─── Types ────────────────────────────────────────────────────────────────────

export type FeeChargeKind = "estimate" | "final_charge";

export type FeeUncertaintyLevel = "low" | "moderate" | "high" | "unavailable";

export interface FeePresentationInput {
  /** Network identifier (e.g. "mainnet", "testnet", "futurenet", or custom label). */
  network: string;
  /** Whether this value is a pre-submission estimate or a settled on-chain charge. */
  kind: FeeChargeKind;
  /**
   * Fee in stroops (integer string, safe integer number, or bigint).
   * Pass `null` or `undefined` when the fee estimate is unavailable — the
   * presenter will surface an explicit unavailable state instead of fabricating 0.
   */
  feeStroops: string | number | bigint | null | undefined;
  /** Optional lower bound for an estimated fee range, in stroops. */
  minFeeStroops?: string | number | bigint | null;
  /** Optional upper bound for an estimated fee range, in stroops. */
  maxFeeStroops?: string | number | bigint | null;
  /** Optional congestion state from CongestionMonitor. */
  congestionLevel?: "healthy" | "elevated" | "congested";
  /** True when fee surge detection triggered (> 2× recent median). */
  surgeWarning?: boolean;
  /** Optional reason explaining why an estimate is unavailable. */
  unavailableReason?: string;
  /**
   * Stroop threshold at or above which `unusuallyLargeWarning` is surfaced.
   * Defaults to {@link DEFAULT_LARGE_FEE_WARNING_STROOPS} (1 XLM).
   */
  largeFeeWarningThresholdStroops?: bigint;
}

export interface FeeUncertaintyInfo {
  level: FeeUncertaintyLevel;
  badge: string;
  explanation: string;
}

export interface FeeDevtoolsSummary {
  kind: FeeChargeKind;
  available: boolean;
  network: string;
  networkLabel: string;
  stroops: string | null;
  xlm: string | null;
  uncertaintyLevel: FeeUncertaintyLevel;
  unusuallyLarge: boolean;
  rangeStroops: { min: string; max: string } | null;
}

export interface FormattedFeePresentation {
  /** False when fee data is unavailable (never fabricated as 0). */
  available: boolean;
  kind: FeeChargeKind;
  /** Explicit label distinguishing "Estimated fee" from "Final fee charged". */
  kindLabel: "Estimated fee" | "Final fee charged";
  network: string;
  networkLabel: string;
  /** Exact integer stroops string, or null when unavailable. */
  stroops: string | null;
  /** Exact 7-decimal XLM string computed via BigInt, or null when unavailable. */
  xlm: string | null;
  /** Primary formatted display string including kind, units, and network. */
  displayPrimary: string;
  /** Formatted estimated range when bounds are supplied, else null. */
  rangeDisplay: string | null;
  /** Explicit uncertainty metadata distinguishing estimates from final charges. */
  uncertainty: FeeUncertaintyInfo;
  /** Explicit warning when the fee meets or exceeds the large-fee threshold. */
  unusuallyLargeWarning: string | null;
  /** Complete screen-reader accessible description. */
  ariaLabel: string;
  /** Structured plain object suitable for DevTools panels and logs. */
  devtoolsSummary: FeeDevtoolsSummary;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function resolveNetworkLabel(network: string): string {
  const normalized = network.trim().toLowerCase();
  if (normalized === "mainnet" || normalized === "public") return "Stellar Mainnet";
  if (normalized === "testnet") return "Stellar Testnet";
  if (normalized === "futurenet") return "Stellar Futurenet";
  return `Stellar (${network.trim()})`;
}

function parseNonNegativeStroops(
  raw: string | number | bigint,
  fieldName: string,
): SorokitResult<bigint> {
  if (typeof raw === "bigint") {
    if (raw < 0n) {
      return err(
        SorokitErrorCode.VALIDATION,
        `${fieldName} must be a non-negative integer in stroops.`,
      );
    }
    return ok(raw);
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) {
      return err(
        SorokitErrorCode.VALIDATION,
        `${fieldName} must be a finite non-negative integer in stroops.`,
      );
    }
    if (!Number.isSafeInteger(raw)) {
      return err(
        SorokitErrorCode.VALIDATION,
        `${fieldName} exceeds Number.MAX_SAFE_INTEGER; pass a string or bigint to avoid precision loss.`,
      );
    }
    return ok(BigInt(raw));
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return err(
        SorokitErrorCode.VALIDATION,
        `${fieldName} must be a non-negative integer string in stroops.`,
      );
    }
    return ok(BigInt(trimmed));
  }
  return err(
    SorokitErrorCode.VALIDATION,
    `${fieldName} must be an integer string, number, or bigint in stroops.`,
  );
}

/**
 * Convert an integer stroop amount to an exact 7-decimal XLM string using
 * BigInt arithmetic (1 XLM = 10,000,000 stroops).
 */
export function formatStroopsToExactXlm(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM_BIGINT;
  const frac = (abs % STROOPS_PER_XLM_BIGINT).toString().padStart(7, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

function deriveEstimateUncertainty(
  input: FeePresentationInput,
  minStroops: bigint | null,
  maxStroops: bigint | null,
): FeeUncertaintyInfo {
  if (input.kind === "final_charge") {
    return {
      level: "low",
      badge: "Finalized",
      explanation:
        "Final fee charged on-chain after ledger inclusion; no longer an estimate.",
    };
  }

  if (input.surgeWarning || input.congestionLevel === "congested") {
    return {
      level: "high",
      badge: "Estimate · High uncertainty",
      explanation:
        "Network congestion or fee surge detected. Final ledger fee may differ significantly from this estimate.",
    };
  }

  const hasWideRange =
    minStroops !== null &&
    maxStroops !== null &&
    minStroops > 0n &&
    maxStroops >= minStroops * 2n;

  if (input.congestionLevel === "elevated" || hasWideRange) {
    return {
      level: "moderate",
      badge: "Estimate · Moderate uncertainty",
      explanation:
        "This is a pre-submission estimate. Final charged fee may vary with ledger demand at submission time.",
    };
  }

  return {
    level: "low",
    badge: "Estimate",
    explanation:
      "Pre-submission estimate based on current network conditions; actual charged fee is finalized at ledger inclusion.",
  };
}

// ─── Main Formatter ───────────────────────────────────────────────────────────

/**
 * Format a transaction fee estimate or final charge with explicit units
 * (`XLM` and `stroops`), network label, uncertainty semantics, unavailable
 * handling, and unusually-large-fee warnings (#344).
 */
export function formatFeeEstimatePresentation(
  input: FeePresentationInput,
): SorokitResult<FormattedFeePresentation> {
  if (!input || typeof input !== "object") {
    return err(
      SorokitErrorCode.VALIDATION,
      "Fee presentation input must be an object.",
    );
  }
  if (typeof input.network !== "string" || input.network.trim().length === 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "network must be a non-empty network identifier (e.g. 'testnet' or 'mainnet').",
    );
  }
  if (input.kind !== "estimate" && input.kind !== "final_charge") {
    return err(
      SorokitErrorCode.VALIDATION,
      `Invalid fee kind "${String(input.kind)}". Expected "estimate" or "final_charge".`,
    );
  }

  const largeThreshold =
    input.largeFeeWarningThresholdStroops ?? DEFAULT_LARGE_FEE_WARNING_STROOPS;
  if (largeThreshold <= 0n) {
    return err(
      SorokitErrorCode.VALIDATION,
      "largeFeeWarningThresholdStroops must be greater than 0n.",
    );
  }

  const network = input.network.trim();
  const networkLabel = resolveNetworkLabel(network);
  const kindLabel: "Estimated fee" | "Final fee charged" =
    input.kind === "estimate" ? "Estimated fee" : "Final fee charged";

  // Explicit unavailable state — never synthesize "0 stroops".
  if (input.feeStroops === null || input.feeStroops === undefined) {
    const reason =
      input.unavailableReason?.trim() ||
      "Fee data could not be retrieved from the network.";
    const uncertainty: FeeUncertaintyInfo = {
      level: "unavailable",
      badge: "Unavailable",
      explanation: reason,
    };
    const displayPrimary = `${kindLabel} unavailable on ${networkLabel}`;
    return ok({
      available: false,
      kind: input.kind,
      kindLabel,
      network,
      networkLabel,
      stroops: null,
      xlm: null,
      displayPrimary,
      rangeDisplay: null,
      uncertainty,
      unusuallyLargeWarning: null,
      ariaLabel: `${displayPrimary}. ${reason}`,
      devtoolsSummary: {
        kind: input.kind,
        available: false,
        network,
        networkLabel,
        stroops: null,
        xlm: null,
        uncertaintyLevel: "unavailable",
        unusuallyLarge: false,
        rangeStroops: null,
      },
    });
  }

  const parsedFee = parseNonNegativeStroops(input.feeStroops, "feeStroops");
  if (parsedFee.status === "error") return parsedFee;

  let parsedMin: bigint | null = null;
  let parsedMax: bigint | null = null;

  if (input.minFeeStroops !== undefined && input.minFeeStroops !== null) {
    const minRes = parseNonNegativeStroops(input.minFeeStroops, "minFeeStroops");
    if (minRes.status === "error") return minRes;
    parsedMin = minRes.data;
  }
  if (input.maxFeeStroops !== undefined && input.maxFeeStroops !== null) {
    const maxRes = parseNonNegativeStroops(input.maxFeeStroops, "maxFeeStroops");
    if (maxRes.status === "error") return maxRes;
    parsedMax = maxRes.data;
  }
  if (parsedMin !== null && parsedMax !== null && parsedMin > parsedMax) {
    return err(
      SorokitErrorCode.VALIDATION,
      `minFeeStroops (${parsedMin.toString()}) cannot exceed maxFeeStroops (${parsedMax.toString()}).`,
    );
  }

  const stroopsBig = parsedFee.data;
  const stroopsStr = stroopsBig.toString();
  const xlmStr = formatStroopsToExactXlm(stroopsBig);

  const rangeDisplay =
    parsedMin !== null && parsedMax !== null
      ? `Estimated range: ${parsedMin.toString()}–${parsedMax.toString()} stroops (${formatStroopsToExactXlm(parsedMin)}–${formatStroopsToExactXlm(parsedMax)} XLM)`
      : null;

  const uncertainty = deriveEstimateUncertainty(input, parsedMin, parsedMax);
  const unusuallyLarge = stroopsBig >= largeThreshold;
  const unusuallyLargeWarning = unusuallyLarge
    ? `Unusually large fee on ${networkLabel}: ${xlmStr} XLM (${stroopsStr} stroops) meets or exceeds the ${formatStroopsToExactXlm(largeThreshold)} XLM warning threshold. Verify operations and resource limits before signing.`
    : null;

  const displayPrimary = `${kindLabel}: ${xlmStr} XLM (${stroopsStr} stroops) on ${networkLabel}`;
  const ariaParts = [
    displayPrimary,
    uncertainty.explanation,
    ...(rangeDisplay ? [rangeDisplay] : []),
    ...(unusuallyLargeWarning ? [unusuallyLargeWarning] : []),
  ];

  return ok({
    available: true,
    kind: input.kind,
    kindLabel,
    network,
    networkLabel,
    stroops: stroopsStr,
    xlm: xlmStr,
    displayPrimary,
    rangeDisplay,
    uncertainty,
    unusuallyLargeWarning,
    ariaLabel: ariaParts.join(" "),
    devtoolsSummary: {
      kind: input.kind,
      available: true,
      network,
      networkLabel,
      stroops: stroopsStr,
      xlm: xlmStr,
      uncertaintyLevel: uncertainty.level,
      unusuallyLarge,
      rangeStroops:
        parsedMin !== null && parsedMax !== null
          ? { min: parsedMin.toString(), max: parsedMax.toString() }
          : null,
    },
  });
}
