/**
 * Request-scoped network configuration (#383).
 *
 * A shared server process may handle requests for multiple Stellar networks
 * concurrently. Using a module-level mutable default risks one request's
 * network setting leaking into another request's execution.
 *
 * This module provides:
 * - `resolveRequestNetwork()` — resolve an immutable NetworkConfig for a
 *   single request from a header, query param, or explicit override
 * - `NetworkScope` — a frozen, immutable per-request config container
 * - `withNetworkScope()` — wrap a request handler with an isolated scope
 *
 * No global mutable state is used. Each call returns a new frozen object.
 */

import { resolveNetwork } from "./resolveNetwork";
import type { NetworkConfig, NetworkType } from "./config";
import type { SorokitResult } from "../shared/response";
import { ok } from "../shared/response";

export interface NetworkScope {
  /** The resolved, immutable network configuration for this request. */
  readonly config: NetworkConfig;
  /** The network type ("mainnet" | "testnet" | "futurenet"). */
  readonly network: NetworkType;
}

export interface RequestNetworkOptions {
  /**
   * Explicit network override. Takes priority over header/query strategies.
   * Pass this from a trusted source (e.g. authenticated session, server config).
   */
  network?: NetworkType;
  /**
   * Optional URL overrides for the resolved network.
   */
  horizonUrl?: string;
  rpcUrl?: string;
  /**
   * Fallback network when no explicit network is provided. Default: "testnet".
   */
  defaultNetwork?: NetworkType;
}

/**
 * Resolve an immutable `NetworkScope` for a single request.
 *
 * Uses `options.network` when provided, otherwise falls back to
 * `options.defaultNetwork` (default: `"testnet"`). URL overrides are
 * validated by the underlying `resolveNetwork` call.
 *
 * Returns a `SorokitResult` so callers can handle configuration errors
 * explicitly rather than catching thrown exceptions.
 *
 * @example
 * const result = resolveRequestNetwork({ network: "mainnet" });
 * if (result.status === "error") {
 *   return res.status(400).json({ error: result.error.message });
 * }
 * const { config } = result.data;
 */
export function resolveRequestNetwork(
  options?: RequestNetworkOptions,
): SorokitResult<NetworkScope> {
  const networkType: NetworkType =
    options?.network ?? options?.defaultNetwork ?? "testnet";

  const resolved = resolveNetwork(networkType, {
    horizonUrl: options?.horizonUrl,
    rpcUrl: options?.rpcUrl,
  });

  if (resolved.status === "error") {
    return resolved;
  }

  const scope: NetworkScope = Object.freeze({
    config: Object.freeze(resolved.data),
    network: networkType,
  });

  return ok(scope);
}

/**
 * Wrap a request handler with an isolated, immutable `NetworkScope`.
 *
 * Resolves the scope from `options`, then calls `handler(scope)`. Throws
 * an `Error` if the network configuration is invalid — use this when the
 * calling code already validates network parameters upstream and treats a
 * bad config as an unrecoverable programming error.
 *
 * Callers that need the `SorokitResult` shape (e.g. to return structured
 * error responses) should call `resolveRequestNetwork` directly instead.
 *
 * @example
 * app.get("/balance", (req, res) => {
 *   withNetworkScope({ network: req.session.network }, async (scope) => {
 *     const balance = await getBalance(scope.config, req.query.address);
 *     res.json(balance);
 *   });
 * });
 */
export async function withNetworkScope<T>(
  options: RequestNetworkOptions,
  handler: (scope: NetworkScope) => Promise<T>,
): Promise<T> {
  const result = resolveRequestNetwork(options);

  if (result.status === "error") {
    throw new Error(result.error.message);
  }

  return handler(result.data);
}
