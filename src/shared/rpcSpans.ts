/**
 * Optional RPC and transaction lifecycle span instrumentation (#385).
 *
 * Wraps RPC calls and transaction state transitions with OpenTelemetry spans
 * when instrumentation is enabled. When no manager is provided, all functions
 * are pass-through with zero overhead.
 *
 * Sensitive values (secret keys, signing payloads, raw XDR) are never
 * included in span attributes.
 */

import type { OpenTelemetryManager } from "./openTelemetry";

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface RpcSpanOptions {
  /** Manager instance. When undefined, instrumentation is a no-op. */
  manager?: OpenTelemetryManager;
  /** RPC endpoint URL (host only, no credentials). */
  rpcUrl?: string;
  /** Stellar network name for span attributes. */
  network?: string;
}

export type TransactionLifecyclePhase =
  | "build"
  | "simulate"
  | "sign"
  | "submit"
  | "confirm";

// ─── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Extracts the host-only portion of a URL, stripping path and credentials.
 * Returns the original string unchanged if parsing fails.
 */
function extractHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return url;
  }
}

// ─── Public API ────────────────────────────────────────────────────────────────

/**
 * Wraps an async RPC call with an optional span.
 * Never includes request/response bodies in span attributes.
 */
export async function withRpcSpan<T>(
  operation: string,
  fn: () => Promise<T>,
  options?: RpcSpanOptions,
): Promise<T> {
  if (!options?.manager) {
    return fn();
  }

  const { manager, rpcUrl, network } = options;

  const attributes: Record<string, unknown> = {};
  if (rpcUrl !== undefined) {
    attributes["rpc.url"] = extractHost(rpcUrl);
  }
  if (network !== undefined) {
    attributes["network"] = network;
  }

  const span = manager.startSpan(`rpc.${operation}`, {
    kind: "client",
    attributes,
  });

  try {
    const result = await fn();
    span.setStatus("ok");
    return result;
  } catch (error) {
    span.setAttribute(
      "error.type",
      error instanceof Error ? error.constructor.name : "UnknownError",
    );
    span.setStatus("error");
    throw error;
  } finally {
    span.end();
  }
}

/**
 * Wraps a transaction lifecycle phase with an optional span.
 * Never records signing keys or raw XDR payloads in attributes.
 */
export async function withTransactionSpan<T>(
  phase: TransactionLifecyclePhase,
  fn: () => Promise<T>,
  options?: RpcSpanOptions & { transactionId?: string; contractId?: string },
): Promise<T> {
  if (!options?.manager) {
    return fn();
  }

  const { manager, network, rpcUrl, transactionId, contractId } = options;

  const attributes: Record<string, unknown> = {
    "transaction.phase": phase,
  };
  if (transactionId !== undefined) {
    attributes["transaction.id"] = transactionId;
  }
  if (contractId !== undefined) {
    attributes["contract.id"] = contractId;
  }
  if (network !== undefined) {
    attributes["network"] = network;
  }
  if (rpcUrl !== undefined) {
    attributes["rpc.url"] = extractHost(rpcUrl);
  }

  const span = manager.startSpan(`transaction.${phase}`, {
    kind: "client",
    attributes,
  });

  try {
    const result = await fn();
    span.setStatus("ok");
    return result;
  } catch (error) {
    span.setAttribute(
      "error.type",
      error instanceof Error ? error.constructor.name : "UnknownError",
    );
    span.setStatus("error");
    throw error;
  } finally {
    span.end();
  }
}

/**
 * Records a span status and timing for an already-completed operation
 * (e.g. from a cached result). No-op when manager is undefined.
 */
export function recordInstantSpan(
  operation: string,
  durationMs: number,
  status: "ok" | "error",
  options?: RpcSpanOptions,
): void {
  if (!options?.manager) {
    return;
  }

  const { manager, rpcUrl, network } = options;

  const now = Date.now();
  const startTime = now - Math.max(0, durationMs);

  const attributes: Record<string, unknown> = {};
  if (rpcUrl !== undefined) {
    attributes["rpc.url"] = extractHost(rpcUrl);
  }
  if (network !== undefined) {
    attributes["network"] = network;
  }

  const span = manager.startSpan(`rpc.${operation}`, {
    kind: "client",
    attributes,
    startTime,
  });

  span.setStatus(status);
  span.end(now);
}
