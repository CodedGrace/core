/**
 * Distributed rate-limit adapter contract (#386).
 *
 * In-process rate limiting does not coordinate across horizontally scaled
 * workers. This module defines the adapter interface and a local fallback
 * so callers can plug in Redis, DynamoDB, or any atomic counter backend
 * without changing call sites.
 *
 * Atomicity requirement: increment-and-read must be atomic. Adapters MUST
 * document their atomicity guarantees (e.g. Redis INCR is atomic; a plain
 * in-memory counter is only safe for single-process deployments).
 *
 * Key guidance: keys should identify the endpoint or operation being limited,
 * not the user identity or any secret. Never include tokens, secrets, or
 * account private keys in rate-limit keys.
 *
 * Failure behavior: when the adapter throws, callers SHOULD treat the
 * request as allowed (fail-open) to avoid taking down the service when the
 * rate-limit backend is unavailable. This is documented on the interface.
 */

/**
 * Adapter interface for a distributed rate-limit backend.
 *
 * Implementations must provide atomic increment-and-read semantics and
 * document their atomicity guarantees. When an implementation cannot
 * guarantee atomicity (e.g. a plain in-memory counter in a single process),
 * that limitation must be clearly stated in the class-level JSDoc.
 */
export interface DistributedRateLimitAdapter {
  /**
   * Atomically increment and return the new count. The key must expire after
   * `windowMs` milliseconds. Implementations MUST document their atomicity
   * guarantees.
   *
   * When this method throws, callers should treat the request as allowed
   * (fail-open).
   *
   * @param key      Scoped identifier for the operation or endpoint being limited.
   *                 Must not contain secrets, tokens, or private account keys.
   * @param windowMs Sliding window duration in milliseconds. The key must be
   *                 evicted by the backend after this many milliseconds.
   * @returns        The new counter value after incrementing.
   */
  increment(key: string, windowMs: number): Promise<number>;

  /**
   * Return the current counter value for `key`, or 0 if the key is unset
   * or has already expired.
   */
  get(key: string): Promise<number>;

  /**
   * Reset the counter for `key` immediately, regardless of its expiry time.
   */
  reset(key: string): Promise<void>;
}

/**
 * Configuration for a `DistributedRateLimiter`.
 */
export interface DistributedRateLimitConfig {
  /** Maximum number of requests allowed within `windowMs`. */
  maxRequests: number;

  /** Sliding window duration in milliseconds. */
  windowMs: number;

  /**
   * Optional prefix prepended to every adapter key.
   * Defaults to `"sorokit:rl:"`.
   */
  keyPrefix?: string;

  /**
   * When `true` (default), allow the request if the adapter throws instead
   * of propagating the error. Set to `false` to enforce strict rate limiting
   * at the cost of availability when the backend is unreachable.
   */
  failOpen?: boolean;
}

/** Result returned by `DistributedRateLimiter.check`. */
export interface RateLimitCheckResult {
  /** Whether the request is within the allowed limit. */
  allowed: boolean;
  /** Current counter value for this window. */
  count: number;
  /** Remaining requests available in this window (always >= 0). */
  remaining: number;
}

/**
 * Enforces a distributed rate limit using a pluggable `DistributedRateLimitAdapter`.
 *
 * @example
 * const limiter = new DistributedRateLimiter(redisAdapter, {
 *   maxRequests: 100,
 *   windowMs: 60_000,
 * });
 *
 * const result = await limiter.check("horizon:getAccount");
 * if (!result.allowed) {
 *   res.status(429).json({ error: "Too Many Requests" });
 *   return;
 * }
 */
export class DistributedRateLimiter {
  private readonly adapter: DistributedRateLimitAdapter;
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly keyPrefix: string;
  private readonly failOpen: boolean;

  constructor(adapter: DistributedRateLimitAdapter, config: DistributedRateLimitConfig) {
    this.adapter = adapter;
    this.maxRequests = config.maxRequests;
    this.windowMs = config.windowMs;
    this.keyPrefix = config.keyPrefix ?? "sorokit:rl:";
    this.failOpen = config.failOpen ?? true;
  }

  /**
   * Check whether a request identified by `key` is within the rate limit.
   *
   * The key is prefixed with `keyPrefix` before being passed to the adapter.
   * Never include secrets, tokens, or account private keys in `key`.
   *
   * On adapter error, behavior depends on `failOpen`:
   * - `true` (default): returns `{ allowed: true, count: 0, remaining: maxRequests }`
   * - `false`: rethrows the adapter error
   */
  async check(key: string): Promise<RateLimitCheckResult> {
    const prefixedKey = `${this.keyPrefix}${key}`;
    let count: number;
    try {
      count = await this.adapter.increment(prefixedKey, this.windowMs);
    } catch (err) {
      if (this.failOpen) {
        return { allowed: true, count: 0, remaining: this.maxRequests };
      }
      throw err;
    }
    const allowed = count <= this.maxRequests;
    const remaining = Math.max(0, this.maxRequests - count);
    return { allowed, count, remaining };
  }

  /**
   * Reset the counter for `key` (prefixed with `keyPrefix`) immediately.
   */
  async reset(key: string): Promise<void> {
    const prefixedKey = `${this.keyPrefix}${key}`;
    await this.adapter.reset(prefixedKey);
  }
}

interface CounterEntry {
  count: number;
  expiresAt: number;
}

/**
 * Single-process only. Not safe for multi-worker deployments. Use only in
 * development or tests.
 *
 * Implements `DistributedRateLimitAdapter` using an in-memory `Map`. Because
 * the counter lives in process memory, concurrent workers running in separate
 * processes or containers will each maintain independent counters, defeating
 * the purpose of distributed rate limiting.
 *
 * Atomicity: increment-and-read is synchronous within a single Node.js event
 * loop tick, so it is effectively atomic in a single-process environment.
 * This guarantee does NOT extend to multi-process or multi-threaded runtimes.
 */
export class InMemoryRateLimitAdapter implements DistributedRateLimitAdapter {
  private readonly store = new Map<string, CounterEntry>();

  async increment(key: string, windowMs: number): Promise<number> {
    const now = Date.now();

    // Evict the entry if its window has expired so the new increment starts fresh.
    const existing = this.store.get(key);
    if (existing !== undefined && now >= existing.expiresAt) {
      this.store.delete(key);
    }

    const entry = this.store.get(key);
    if (entry === undefined) {
      this.store.set(key, { count: 1, expiresAt: now + windowMs });
      return 1;
    }

    entry.count += 1;
    return entry.count;
  }

  async get(key: string): Promise<number> {
    const now = Date.now();
    const entry = this.store.get(key);
    if (entry === undefined || now >= entry.expiresAt) {
      return 0;
    }
    return entry.count;
  }

  async reset(key: string): Promise<void> {
    this.store.delete(key);
  }
}

/**
 * Create an `InMemoryRateLimitAdapter` for development and test use.
 *
 * **Not safe for multi-worker deployments.** See `InMemoryRateLimitAdapter`
 * for the full atomicity caveat.
 */
export function createInMemoryRateLimitAdapter(): InMemoryRateLimitAdapter {
  return new InMemoryRateLimitAdapter();
}
