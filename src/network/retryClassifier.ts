import { isNetworkConnectivityError, isTimeoutError } from "../shared/errors";
import { parseRetryAfter } from "./adaptiveRateLimiter";

/**
 * Broad category of a provider error, used to drive server retry policy.
 *
 * - `transport`  — network-layer failure (unreachable host, connection reset, timeout)
 * - `throttled`  — server returned HTTP 429; may carry a Retry-After hint
 * - `permanent`  — request is semantically invalid (4xx other than 429); retrying won't help
 * - `unknown`    — anything else; not retried by default
 */
export type ProviderErrorCategory = "transport" | "throttled" | "permanent" | "unknown";

/** Typed envelope returned by `classifyProviderError`. */
export interface ClassifiedProviderError {
  /** Broad retry category. */
  category: ProviderErrorCategory;
  /** Whether the caller should attempt a retry for this error. */
  retryable: boolean;
  /**
   * How long in milliseconds the caller should wait before retrying.
   * Present only for `throttled` errors whose response included a valid
   * `Retry-After` header.
   */
  retryAfterMs?: number;
  /**
   * Raw HTTP status code extracted from the error when available.
   * Sourced from `cause.response?.status` or `cause.status`.
   */
  statusCode?: number;
  /** The original error value, always preserved for logging. */
  cause: unknown;
}

/** HTTP status codes that indicate a permanent, non-retryable client error. */
const PERMANENT_STATUS_CODES = new Set([400, 401, 403, 404, 410, 422]);

function extractStatusCode(cause: unknown): number | undefined {
  if (cause === null || typeof cause !== "object") return undefined;
  const record = cause as Record<string, unknown>;

  // Prefer cause.response.status (axios / fetch-style error objects)
  const response = record["response"];
  if (response !== null && typeof response === "object") {
    const status = (response as Record<string, unknown>)["status"];
    if (typeof status === "number") return status;
  }

  // Fall back to cause.status (some SDK error objects)
  if (typeof record["status"] === "number") return record["status"];

  return undefined;
}

function extractRetryAfter(cause: unknown): number | undefined {
  if (cause === null || typeof cause !== "object") return undefined;
  const record = cause as Record<string, unknown>;
  const response = record["response"];
  if (response === null || typeof response !== "object") return undefined;

  const headers = (response as Record<string, unknown>)["headers"];
  if (headers === null || typeof headers !== "object") return undefined;

  const headersObj = headers as Record<string, unknown>;

  // Fetch-style Headers object with a `.get()` method
  if (typeof headersObj["get"] === "function") {
    const raw = (headersObj as { get(name: string): string | null }).get("Retry-After");
    return parseRetryAfter(raw);
  }

  // Plain object with a `retry-after` or `Retry-After` key
  const raw =
    (headersObj["retry-after"] ?? headersObj["Retry-After"]) as string | undefined;
  return parseRetryAfter(raw ?? null);
}

/**
 * Classify a raw provider error into a typed `ClassifiedProviderError`.
 *
 * Use this at the boundary between your HTTP transport layer and business
 * logic to avoid parsing arbitrary message strings in retry loops.
 */
export function classifyProviderError(cause: unknown): ClassifiedProviderError {
  const statusCode = extractStatusCode(cause);

  // Transport errors — network connectivity or timeout
  if (isNetworkConnectivityError(cause) || isTimeoutError(cause)) {
    return { category: "transport", retryable: true, statusCode, cause };
  }

  // Throttled — HTTP 429
  if (statusCode === 429) {
    const retryAfterMs = extractRetryAfter(cause);
    return {
      category: "throttled",
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      statusCode,
      cause,
    };
  }

  // Permanent — well-known non-retryable 4xx codes
  if (statusCode !== undefined && PERMANENT_STATUS_CODES.has(statusCode)) {
    return { category: "permanent", retryable: false, statusCode, cause };
  }

  // Unknown — not enough information to classify
  return { category: "unknown", retryable: false, statusCode, cause };
}

/**
 * Returns `true` when the caller should attempt a retry for `cause`.
 *
 * Convenience wrapper around `classifyProviderError` for use in simple
 * boolean guards.
 */
export function isRetryableProviderError(cause: unknown): boolean {
  return classifyProviderError(cause).retryable;
}
