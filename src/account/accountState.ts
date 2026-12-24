import type { SorokitResult } from "../shared/response";
import type { AccountInfo, AssetBalance } from "./types";

/**
 * Distinguishes the UI-meaningful states of an account fetch result.
 *
 * - `"loading"` — no result yet (pass `null` or `undefined`)
 * - `"not_found"` — the account has never been funded (ACCOUNT_NOT_FOUND error)
 * - `"error"` — another fetch failure (network, rate-limit, etc.)
 * - `"empty"` — account exists but has no non-native assets (only XLM or zero balances)
 * - `"ready"` — account exists and has at least one non-native asset
 */
export type AccountLoadState = "loading" | "not_found" | "error" | "empty" | "ready";

/**
 * Classify a `SorokitResult<AccountInfo>` (or null for in-flight) into one of
 * the five UI-meaningful states. Consumers can use this to show distinct
 * accessible labels for empty vs. error vs. loading vs. ready.
 *
 * "Empty" means the account fetched successfully but holds only the native XLM
 * balance with no additional trustlines or non-native assets.
 *
 * @example
 * const state = classifyAccountState(result);
 * if (state === "empty") {
 *   // Show "No assets found. Add a trustline to get started."
 * } else if (state === "error") {
 *   // Show the actual error message from result.error
 * }
 */
export function classifyAccountState(
  result: SorokitResult<AccountInfo> | null | undefined,
): AccountLoadState {
  if (result == null) return "loading";
  if (result.status === "error") {
    if (result.error.code === "ACCOUNT_NOT_FOUND") return "not_found";
    return "error";
  }
  const hasNonNative = result.data.balances.some(
    (b: AssetBalance) => b.assetType !== "native",
  );
  return hasNonNative ? "ready" : "empty";
}

/**
 * Returns an accessible label string for a given account load state.
 * Suitable for use as `aria-label` text in UI components.
 */
export function accountStateLabel(state: AccountLoadState): string {
  switch (state) {
    case "loading":
      return "Loading account…";
    case "not_found":
      return "Account not found. Fund this address to activate it.";
    case "error":
      return "Failed to load account. Check your connection or RPC endpoint.";
    case "empty":
      return "No assets found. Add a trustline to hold non-native assets.";
    case "ready":
      return "Account loaded.";
  }
}
