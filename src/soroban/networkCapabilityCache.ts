/**
 * Network capability cache scoped to endpoint identity (#366).
 *
 * Contract features inferred from an RPC endpoint can become stale when
 * clients switch networks or providers. This module provides a cache whose
 * keys include both the RPC URL and the network passphrase so that every
 * distinct endpoint gets its own entry. Switching to a different endpoint or
 * network triggers a fresh capability check without any manual invalidation.
 *
 * The cache also supports explicit TTL-based expiry and a `invalidate` method
 * for callers that need to force a refresh (e.g. after detecting an RPC
 * endpoint rotation).
 *
 * Runtime assumptions
 * -------------------
 * - No network calls are made by the cache itself; it delegates to
 *   `checkNetworkCapabilities` on cache miss.
 * - The passphrase is normalised (trimmed, lower-cased) before being included
 *   in the cache key so superficial casing differences don't produce
 *   duplicate entries.
 * - The cache is in-process only; it does not persist across restarts.
 */

import {
  checkNetworkCapabilities,
  type NetworkCapabilities,
  type NetworkCapabilityCheckOptions,
} from "./networkCapabilities";
import type { SorokitResult } from "../shared/response";

// ─── Cache key ────────────────────────────────────────────────────────────────

/**
 * Build a stable cache key from the two dimensions that identify a unique
 * endpoint context: the RPC URL and the expected network passphrase.
 *
 * Both values are trimmed and lower-cased before concatenation so minor
 * whitespace or casing differences don't produce phantom cache misses.
 */
export function buildCapabilityCacheKey(
  rpcUrl: string,
  passphrase?: string,
): string {
  const url = rpcUrl.trim().toLowerCase();
  const pass = (passphrase ?? "").trim().toLowerCase();
  return pass.length > 0 ? `${url}|${pass}` : url;
}

// ─── Cache entry ──────────────────────────────────────────────────────────────

interface CacheEntry {
  result: SorokitResult<NetworkCapabilities>;
  cachedAt: number;
  key: string;
}

// ─── Cache ────────────────────────────────────────────────────────────────────

/**
 * Options for constructing a {@link NetworkCapabilityCache}.
 */
export interface NetworkCapabilityCacheOptions {
  /**
   * Maximum age of a cached capability result in milliseconds.
   * After this duration the entry is treated as a miss and re-fetched.
   * Default: 5 minutes (300_000 ms).
   */
  ttlMs?: number;
}

/**
 * Endpoint-scoped cache for network capability results.
 *
 * Cache keys incorporate the RPC URL and the expected network passphrase so
 * switching endpoints or networks always triggers a fresh check. Stale entries
 * expire after `ttlMs` milliseconds.
 *
 * @example
 * ```ts
 * const cache = new NetworkCapabilityCache();
 *
 * // First call — hits the network
 * const result = await cache.get({
 *   rpcUrl: "https://soroban-testnet.stellar.org",
 *   expectedPassphrase: "Test SDF Network ; September 2015",
 * });
 *
 * // Subsequent call with the same endpoint — served from cache
 * const cached = await cache.get({
 *   rpcUrl: "https://soroban-testnet.stellar.org",
 *   expectedPassphrase: "Test SDF Network ; September 2015",
 * });
 *
 * // Different endpoint — fresh check, previous entry untouched
 * const mainnet = await cache.get({
 *   rpcUrl: "https://soroban-mainnet.stellar.org",
 *   expectedPassphrase: "Public Global Stellar Network ; September 2015",
 * });
 *
 * // Force a refresh for a specific endpoint
 * cache.invalidate("https://soroban-testnet.stellar.org", "Test SDF Network ; September 2015");
 * ```
 */
export class NetworkCapabilityCache {
  private readonly ttlMs: number;
  private readonly entries: Map<string, CacheEntry> = new Map();

  constructor(options?: NetworkCapabilityCacheOptions) {
    this.ttlMs = options?.ttlMs ?? 300_000; // 5 minutes
  }

  /**
   * Return a cached capability result or perform a live check on cache miss.
   *
   * The cache key is derived from `options.rpcUrl` and
   * `options.expectedPassphrase` so every distinct endpoint context has its
   * own entry.
   */
  async get(
    options: NetworkCapabilityCheckOptions,
  ): Promise<SorokitResult<NetworkCapabilities>> {
    const key = buildCapabilityCacheKey(
      options.rpcUrl,
      options.expectedPassphrase,
    );

    const entry = this.entries.get(key);
    if (entry && Date.now() - entry.cachedAt < this.ttlMs) {
      return entry.result;
    }

    // Cache miss or expired — fetch fresh capabilities
    const result = await checkNetworkCapabilities(options);
    this.entries.set(key, {
      result,
      cachedAt: Date.now(),
      key,
    });
    return result;
  }

  /**
   * Invalidate the cache entry for a specific endpoint and passphrase.
   *
   * The next call to `get` with the same parameters will trigger a live check.
   *
   * @param rpcUrl     - RPC endpoint URL.
   * @param passphrase - Expected network passphrase (optional).
   */
  invalidate(rpcUrl: string, passphrase?: string): void {
    const key = buildCapabilityCacheKey(rpcUrl, passphrase);
    this.entries.delete(key);
  }

  /**
   * Invalidate all entries whose RPC URL starts with the given prefix.
   *
   * Useful when an entire RPC provider is rotated and all endpoints under a
   * domain become stale simultaneously.
   *
   * @param urlPrefix - URL prefix to match (case-insensitive).
   */
  invalidateByUrlPrefix(urlPrefix: string): void {
    const prefix = urlPrefix.trim().toLowerCase();
    for (const [key, entry] of this.entries) {
      if (entry.key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  /**
   * Invalidate all cached entries.
   *
   * Use sparingly — this forces every endpoint to re-check on the next call.
   */
  invalidateAll(): void {
    this.entries.clear();
  }

  /**
   * Return the number of entries currently in the cache (including expired
   * ones not yet evicted).
   */
  size(): number {
    return this.entries.size;
  }

  /**
   * Check whether a live (non-expired) entry exists for the given endpoint.
   *
   * @param rpcUrl     - RPC endpoint URL.
   * @param passphrase - Expected network passphrase (optional).
   */
  has(rpcUrl: string, passphrase?: string): boolean {
    const key = buildCapabilityCacheKey(rpcUrl, passphrase);
    const entry = this.entries.get(key);
    return entry !== undefined && Date.now() - entry.cachedAt < this.ttlMs;
  }
}

/**
 * Module-level shared cache instance.
 *
 * This singleton is suitable for applications that share a single RPC
 * configuration. Applications that manage multiple independent RPC clients
 * should construct their own `NetworkCapabilityCache` instances instead.
 */
export const sharedNetworkCapabilityCache = new NetworkCapabilityCache();
