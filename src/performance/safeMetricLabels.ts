/**
 * Privacy-safe metric label helpers.
 *
 * Raw account IDs, contract arguments, and full URLs create two problems when
 * used as metric label values:
 *
 *  1. High cardinality — a time-series per unique address explodes storage and
 *     makes dashboards unusable within hours of a busy server starting.
 *  2. Data exposure — Prometheus scrape endpoints, Datadog dashboards, and
 *     Grafana panels are often world-readable inside an organisation; labelling
 *     metrics with account IDs or contract arguments leaks user data to anyone
 *     with read access to the metrics backend.
 *
 * This module provides two helpers:
 *
 *  - `sanitizeMetricLabels()` — strips or truncates values that would create
 *    high-cardinality or sensitive dimensions, and replaces them with safe
 *    bounded alternatives.
 *  - `buildOperationLabels()` — the recommended label set for SDK operations:
 *    operation name, network, and optional outcome. Intentionally excludes
 *    account ID, contract address, function name, and argument data.
 *
 * ## What to label (and what not to)
 *
 * | Dimension         | Safe? | Notes                                      |
 * |-------------------|-------|--------------------------------------------|
 * | operation         | ✅    | Small fixed vocabulary (account.fetch, …)  |
 * | network           | ✅    | "mainnet" / "testnet" / "futurenet"        |
 * | outcome           | ✅    | "success" / "error"                        |
 * | error_code        | ✅    | Enumerated SDK error codes, never messages |
 * | account_id        | ❌    | Unbounded; leaks user identity             |
 * | contract_address  | ❌    | Unbounded high cardinality                 |
 * | function_name     | ❌    | Contract-specific, unbounded               |
 * | argument_data     | ❌    | May contain amounts, secrets, or PII       |
 * | full_url          | ❌    | Query params may contain tokens or IDs     |
 */

/** Keys that must never appear as metric label dimensions. */
export const EXCLUDED_LABEL_KEYS = [
  "account_id",
  "accountId",
  "account",
  "publicKey",
  "public_key",
  "contract_address",
  "contractAddress",
  "contract",
  "function_name",
  "functionName",
  "argument",
  "arguments",
  "args",
  "url",
  "full_url",
  "secret",
  "seed",
  "mnemonic",
  "password",
  "token",
  "authorization",
] as const;

export type ExcludedLabelKey = (typeof EXCLUDED_LABEL_KEYS)[number];

/** Well-known outcome values for the `outcome` label. */
export type OperationOutcome = "success" | "error";

/** Bounded label set for SDK operation metrics. */
export interface OperationLabels {
  /** SDK operation name, e.g. "account.fetch", "transaction.submit". */
  operation: string;
  /** Stellar network: "mainnet", "testnet", or "futurenet". */
  network: string;
  /** Whether the operation succeeded or produced an error. */
  outcome: OperationOutcome;
  /**
   * Enumerated error code (e.g. "ACCOUNT_NOT_FOUND").
   * Only present when outcome is "error". Never contains a free-form message.
   */
  error_code?: string;
}

/**
 * Returns a safe `OperationLabels` object ready to pass to any metrics
 * backend. Never includes account IDs, contract addresses, or argument data.
 */
export function buildOperationLabels(
  operation: string,
  network: string,
  outcome: OperationOutcome,
  errorCode?: string,
): OperationLabels {
  const labels: OperationLabels = { operation, network, outcome };
  if (outcome === "error" && errorCode !== undefined) {
    labels.error_code = errorCode;
  }
  return labels;
}

/** Label value present in a sanitized output when a key was excluded. */
export const REDACTED_LABEL_VALUE = "[excluded]";

/**
 * Removes keys that would create high-cardinality or sensitive dimensions
 * from an arbitrary label map.
 *
 * Keys in `EXCLUDED_LABEL_KEYS` are replaced with `REDACTED_LABEL_VALUE`.
 * String values longer than `maxValueLength` are truncated to prevent
 * unbounded label cardinality from long identifiers or encoded data.
 *
 * @param labels        Input label map — may contain unsafe keys.
 * @param maxValueLength  Truncate values longer than this. @default 64
 */
export function sanitizeMetricLabels(
  labels: Record<string, unknown>,
  maxValueLength = 64,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if ((EXCLUDED_LABEL_KEYS as readonly string[]).includes(key)) {
      result[key] = REDACTED_LABEL_VALUE;
      continue;
    }
    const str = typeof value === "string" ? value : String(value);
    result[key] = str.length > maxValueLength ? str.slice(0, maxValueLength) : str;
  }
  return result;
}

/**
 * Checks whether a label map contains any excluded keys with non-redacted values.
 *
 * Returns the list of offending keys. An empty array means the map is safe.
 * Use this in tests or CI checks to prevent raw identifiers from slipping
 * into metric dimensions.
 */
export function findUnsafeLabels(labels: Record<string, unknown>): string[] {
  return Object.keys(labels).filter((key) =>
    (EXCLUDED_LABEL_KEYS as readonly string[]).includes(key),
  );
}
