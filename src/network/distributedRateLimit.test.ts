import { describe, it, expect, vi } from "vitest";
import {
  InMemoryRateLimitAdapter,
  DistributedRateLimiter,
  createInMemoryRateLimitAdapter,
} from "./distributedRateLimit";
import type { DistributedRateLimitAdapter } from "./distributedRateLimit";

// ─── InMemoryRateLimitAdapter ─────────────────────────────────────────────────

describe("InMemoryRateLimitAdapter", () => {
  it("returns sequential counts on repeated increments within the same window", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    const key = "test:seq";
    const windowMs = 60_000;

    expect(await adapter.increment(key, windowMs)).toBe(1);
    expect(await adapter.increment(key, windowMs)).toBe(2);
    expect(await adapter.increment(key, windowMs)).toBe(3);
  });

  it("resets to 1 on the first increment after the window expires", async () => {
    vi.useFakeTimers();
    try {
      const adapter = new InMemoryRateLimitAdapter();
      const key = "test:expire";
      const windowMs = 1_000;

      expect(await adapter.increment(key, windowMs)).toBe(1);
      expect(await adapter.increment(key, windowMs)).toBe(2);

      // Advance past the window expiry.
      vi.advanceTimersByTime(windowMs + 1);

      // The expired entry should be evicted, so the count restarts at 1.
      expect(await adapter.increment(key, windowMs)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("get returns current count within the window", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    const key = "test:get";
    const windowMs = 60_000;

    expect(await adapter.get(key)).toBe(0);
    await adapter.increment(key, windowMs);
    await adapter.increment(key, windowMs);
    expect(await adapter.get(key)).toBe(2);
  });

  it("get returns 0 for an unknown key", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    expect(await adapter.get("nonexistent")).toBe(0);
  });

  it("get returns 0 after the window expires", async () => {
    vi.useFakeTimers();
    try {
      const adapter = new InMemoryRateLimitAdapter();
      const key = "test:get-expire";
      const windowMs = 500;

      await adapter.increment(key, windowMs);
      expect(await adapter.get(key)).toBe(1);

      vi.advanceTimersByTime(windowMs + 1);

      expect(await adapter.get(key)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reset deletes the counter immediately", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    const key = "test:reset";
    const windowMs = 60_000;

    await adapter.increment(key, windowMs);
    await adapter.increment(key, windowMs);
    expect(await adapter.get(key)).toBe(2);

    await adapter.reset(key);
    expect(await adapter.get(key)).toBe(0);
  });

  it("reset on a missing key does not throw", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    await expect(adapter.reset("does-not-exist")).resolves.toBeUndefined();
  });
});

// ─── createInMemoryRateLimitAdapter factory ───────────────────────────────────

describe("createInMemoryRateLimitAdapter", () => {
  it("returns a fresh InMemoryRateLimitAdapter instance", async () => {
    const adapter = createInMemoryRateLimitAdapter();
    expect(adapter).toBeInstanceOf(InMemoryRateLimitAdapter);
    expect(await adapter.increment("k", 1000)).toBe(1);
  });
});

// ─── DistributedRateLimiter ───────────────────────────────────────────────────

describe("DistributedRateLimiter", () => {
  it("allows requests while under the limit", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    const limiter = new DistributedRateLimiter(adapter, {
      maxRequests: 3,
      windowMs: 60_000,
    });

    const r1 = await limiter.check("op");
    expect(r1.allowed).toBe(true);
    expect(r1.count).toBe(1);
    expect(r1.remaining).toBe(2);

    const r2 = await limiter.check("op");
    expect(r2.allowed).toBe(true);
    expect(r2.count).toBe(2);
    expect(r2.remaining).toBe(1);

    const r3 = await limiter.check("op");
    expect(r3.allowed).toBe(true);
    expect(r3.count).toBe(3);
    expect(r3.remaining).toBe(0);
  });

  it("denies requests at and over the limit", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    const limiter = new DistributedRateLimiter(adapter, {
      maxRequests: 2,
      windowMs: 60_000,
    });

    await limiter.check("op"); // count = 1, allowed
    await limiter.check("op"); // count = 2, allowed (at limit)

    const r3 = await limiter.check("op"); // count = 3, denied
    expect(r3.allowed).toBe(false);
    expect(r3.count).toBe(3);
    expect(r3.remaining).toBe(0);

    const r4 = await limiter.check("op"); // count = 4, denied
    expect(r4.allowed).toBe(false);
    expect(r4.count).toBe(4);
    expect(r4.remaining).toBe(0);
  });

  it("remaining counts down correctly to 0 and does not go negative", async () => {
    const adapter = new InMemoryRateLimitAdapter();
    const limiter = new DistributedRateLimiter(adapter, {
      maxRequests: 2,
      windowMs: 60_000,
    });

    const r1 = await limiter.check("op");
    expect(r1.remaining).toBe(1);

    const r2 = await limiter.check("op");
    expect(r2.remaining).toBe(0);

    // Over limit — remaining must not go negative.
    const r3 = await limiter.check("op");
    expect(r3.remaining).toBe(0);
  });

  it("applies the key prefix before passing the key to the adapter", async () => {
    const calls: string[] = [];
    const mockAdapter: DistributedRateLimitAdapter = {
      async increment(key) {
        calls.push(key);
        return 1;
      },
      async get() { return 0; },
      async reset() { /* no-op */ },
    };

    const limiter = new DistributedRateLimiter(mockAdapter, {
      maxRequests: 10,
      windowMs: 60_000,
      keyPrefix: "myapp:rl:",
    });

    await limiter.check("getAccount");
    expect(calls).toEqual(["myapp:rl:getAccount"]);
  });

  it("uses the default key prefix 'sorokit:rl:' when none is specified", async () => {
    const calls: string[] = [];
    const mockAdapter: DistributedRateLimitAdapter = {
      async increment(key) {
        calls.push(key);
        return 1;
      },
      async get() { return 0; },
      async reset() { /* no-op */ },
    };

    const limiter = new DistributedRateLimiter(mockAdapter, {
      maxRequests: 10,
      windowMs: 60_000,
    });

    await limiter.check("submit");
    expect(calls[0]).toBe("sorokit:rl:submit");
  });

  it("delegates reset to the adapter with the correct prefixed key", async () => {
    const resetCalls: string[] = [];
    const mockAdapter: DistributedRateLimitAdapter = {
      async increment() { return 1; },
      async get() { return 0; },
      async reset(key) { resetCalls.push(key); },
    };

    const limiter = new DistributedRateLimiter(mockAdapter, {
      maxRequests: 10,
      windowMs: 60_000,
      keyPrefix: "prefix:",
    });

    await limiter.reset("myKey");
    expect(resetCalls).toEqual(["prefix:myKey"]);
  });

  // ─── Fail-open behavior ───────────────────────────────────────────────────

  it("returns allowed:true when adapter throws and failOpen is true (default)", async () => {
    const brokenAdapter: DistributedRateLimitAdapter = {
      async increment() { throw new Error("Redis connection refused"); },
      async get() { return 0; },
      async reset() { /* no-op */ },
    };

    const limiter = new DistributedRateLimiter(brokenAdapter, {
      maxRequests: 5,
      windowMs: 60_000,
      // failOpen defaults to true
    });

    const result = await limiter.check("op");
    expect(result.allowed).toBe(true);
    expect(result.count).toBe(0);
    expect(result.remaining).toBe(5);
  });

  it("returns allowed:true when adapter throws and failOpen is explicitly true", async () => {
    const brokenAdapter: DistributedRateLimitAdapter = {
      async increment() { throw new Error("timeout"); },
      async get() { return 0; },
      async reset() { /* no-op */ },
    };

    const limiter = new DistributedRateLimiter(brokenAdapter, {
      maxRequests: 10,
      windowMs: 60_000,
      failOpen: true,
    });

    const result = await limiter.check("op");
    expect(result.allowed).toBe(true);
  });

  // ─── Fail-closed behavior ─────────────────────────────────────────────────

  it("rethrows when adapter throws and failOpen is false", async () => {
    const adapterError = new Error("DynamoDB throttled");
    const brokenAdapter: DistributedRateLimitAdapter = {
      async increment() { throw adapterError; },
      async get() { return 0; },
      async reset() { /* no-op */ },
    };

    const limiter = new DistributedRateLimiter(brokenAdapter, {
      maxRequests: 5,
      windowMs: 60_000,
      failOpen: false,
    });

    await expect(limiter.check("op")).rejects.toThrow("DynamoDB throttled");
  });
});
