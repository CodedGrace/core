/**
 * RPC error grouping for the devtools error panel (#339).
 *
 * Groups a list of SorokitError records into actionable categories so
 * developers can quickly determine whether to retry, change configuration,
 * or inspect a contract — without reading a wall of low-level error text.
 *
 * Rules:
 * - Every error falls into exactly one category.
 * - Original error details are preserved and available via the `errors` array.
 * - No error is hidden or mislabelled as success.
 * - Categories carry a clear label and a concrete next-action description.
 */

import { SorokitErrorCode } from "./response";
import type { SorokitError } from "./response";

// ─── Types ────────────────────────────────────────────────────────────────────

/** Actionable category for a group of RPC errors. */
export type RpcErrorCategory =
  | "retry"
  | "reconfigure"
  | "inspect-contract"
  | "wallet-action"
  | "validation"
  | "unknown";

/** Human-readable metadata for one error category. */
export interface RpcErrorCategoryMeta {
  /** Stable machine-readable category identifier. */
  category: RpcErrorCategory;
  /** Short label shown as the group header, e.g. "Retry". */
  label: string;
  /** One-sentence description of the recommended next action. */
  nextAction: string;
  /** aria-label for the category group element. */
  ariaLabel: string;
}

/** A group of errors sharing the same actionable category. */
export interface RpcErrorGroup {
  meta: RpcErrorCategoryMeta;
  /** All errors assigned to this category, in the order they were received. */
  errors: SorokitError[];
  /** Whether this group has been expanded in a UI (default false). */
  expanded: boolean;
}

/** Result of grouping a list of errors. */
export interface RpcErrorGroupResult {
  /** Error groups, ordered by category priority (retry first, unknown last). */
  groups: RpcErrorGroup[];
  /** Total number of errors grouped. */
  totalErrors: number;
  /** Number of groups that contain at least one error. */
  activeGroupCount: number;
}

// ─── Category metadata ────────────────────────────────────────────────────────

const CATEGORY_META: Record<RpcErrorCategory, RpcErrorCategoryMeta> = {
  retry: {
    category: "retry",
    label: "Retry",
    nextAction:
      "These errors are transient. Wait a moment and retry the operation. Check your internet connection if the problem persists.",
    ariaLabel: "Retry — transient errors that may resolve on retry",
  },
  reconfigure: {
    category: "reconfigure",
    label: "Reconfigure",
    nextAction:
      "These errors indicate a configuration problem. Review your network passphrase, RPC endpoint URL, or SDK client options.",
    ariaLabel: "Reconfigure — errors caused by incorrect configuration",
  },
  "inspect-contract": {
    category: "inspect-contract",
    label: "Inspect contract",
    nextAction:
      "These errors originate from contract execution or simulation. Review the contract address, function arguments, auth entries, and resource limits.",
    ariaLabel: "Inspect contract — errors from contract execution or simulation",
  },
  "wallet-action": {
    category: "wallet-action",
    label: "Wallet action required",
    nextAction:
      "The wallet rejected or could not complete the request. Check that the wallet extension is installed, unlocked, and that the user approved the prompt.",
    ariaLabel: "Wallet action required — errors from wallet interaction",
  },
  validation: {
    category: "validation",
    label: "Fix input",
    nextAction:
      "The request contained invalid data. Check the transaction XDR, public key format, network passphrase, and other parameters.",
    ariaLabel: "Fix input — errors caused by invalid request parameters",
  },
  unknown: {
    category: "unknown",
    label: "Unknown",
    nextAction:
      "These errors could not be categorised automatically. Expand each entry for the full error code and message.",
    ariaLabel: "Unknown — errors that could not be categorised automatically",
  },
};

/** Display order for category groups. */
const CATEGORY_ORDER: RpcErrorCategory[] = [
  "retry",
  "reconfigure",
  "inspect-contract",
  "wallet-action",
  "validation",
  "unknown",
];

// ─── Classifier ───────────────────────────────────────────────────────────────

const RETRY_CODES = new Set<string>([
  SorokitErrorCode.NETWORK_ERROR,
  SorokitErrorCode.SERVICE_UNAVAILABLE,
  SorokitErrorCode.OPERATION_TIMEOUT,
  SorokitErrorCode.RATE_LIMITED,
  SorokitErrorCode.TX_SUBMIT_FAILED,
  SorokitErrorCode.TX_SIMULATE_FAILED,
  SorokitErrorCode.ACCOUNT_FETCH_FAILED,
  SorokitErrorCode.TX_FETCH_FAILED,
]);

const RECONFIGURE_CODES = new Set<string>([
  SorokitErrorCode.INVALID_NETWORK,
  SorokitErrorCode.INVALID_CONFIG,
  SorokitErrorCode.MAINNET_SAFETY_LIMIT,
]);

const CONTRACT_CODES = new Set<string>([
  SorokitErrorCode.CONTRACT_INVOKE_FAILED,
  SorokitErrorCode.CONTRACT_READ_FAILED,
  SorokitErrorCode.CONTRACT_PREPARE_FAILED,
  SorokitErrorCode.CONTRACT_SIMULATE_FAILED,
  SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
  SorokitErrorCode.INSUFFICIENT_FEE,
  SorokitErrorCode.INVALID_AUTH,
  SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED,
  SorokitErrorCode.XDR_INVALID,
]);

const WALLET_CODES = new Set<string>([
  SorokitErrorCode.WALLET_NOT_FOUND,
  SorokitErrorCode.WALLET_NOT_CONNECTED,
  SorokitErrorCode.WALLET_CONNECT_FAILED,
  SorokitErrorCode.WALLET_SIGN_REJECTED,
  SorokitErrorCode.WALLET_SIGN_FAILED,
  SorokitErrorCode.WALLET_BROWSER_ONLY,
]);

const VALIDATION_CODES = new Set<string>([
  SorokitErrorCode.INVALID_ADDRESS,
  SorokitErrorCode.INVALID_TRANSACTION,
  SorokitErrorCode.TX_BUILD_FAILED,
  SorokitErrorCode.TX_SEQUENCE_CONFLICT,
  SorokitErrorCode.ROUTER_INVALID_PATH,
  SorokitErrorCode.ROUTER_INSUFFICIENT_LIQUIDITY,
  SorokitErrorCode.ROUTER_SLIPPAGE_EXCEEDED,
  SorokitErrorCode.ROUTER_SWAP_FAILED,
  SorokitErrorCode.VALIDATION,
]);

function classifyErrorCode(code: string): RpcErrorCategory {
  if (RETRY_CODES.has(code)) return "retry";
  if (RECONFIGURE_CODES.has(code)) return "reconfigure";
  if (CONTRACT_CODES.has(code)) return "inspect-contract";
  if (WALLET_CODES.has(code)) return "wallet-action";
  if (VALIDATION_CODES.has(code)) return "validation";
  // Heuristic fallbacks for unknown or dynamic codes.
  if (code.startsWith("WALLET_")) return "wallet-action";
  if (code.startsWith("CONTRACT_") || code.startsWith("SOROBAN_")) return "inspect-contract";
  if (code.startsWith("ROUTER_") || code.startsWith("TX_")) return "validation";
  return "unknown";
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Group an array of `SorokitError` records into actionable categories.
 *
 * Empty groups are omitted from the result. The `groups` array is ordered
 * by category priority (retry → reconfigure → inspect-contract →
 * wallet-action → validation → unknown).
 *
 * @param errors - Raw SorokitError records to categorise.
 * @returns Grouped result. Never throws; unknown codes produce an "unknown" group.
 *
 * @example
 * const { groups } = groupRpcErrors(errorList);
 * for (const group of groups) {
 *   console.log(group.meta.label, group.meta.nextAction);
 *   for (const e of group.errors) console.log(" -", e.code, e.message);
 * }
 */
export function groupRpcErrors(errors: SorokitError[]): RpcErrorGroupResult {
  const buckets = new Map<RpcErrorCategory, SorokitError[]>();
  for (const cat of CATEGORY_ORDER) buckets.set(cat, []);

  for (const error of errors) {
    const cat = classifyErrorCode(error.code);
    buckets.get(cat)!.push(error);
  }

  const groups: RpcErrorGroup[] = [];
  for (const cat of CATEGORY_ORDER) {
    const errs = buckets.get(cat)!;
    if (errs.length === 0) continue;
    groups.push({
      meta: CATEGORY_META[cat],
      errors: errs,
      expanded: false,
    });
  }

  return {
    groups,
    totalErrors: errors.length,
    activeGroupCount: groups.length,
  };
}

/**
 * Classify a single error code into an actionable category.
 * Exported for use in custom UI layers and tests.
 */
export function classifyRpcError(code: string): RpcErrorCategory {
  return classifyErrorCode(code);
}
