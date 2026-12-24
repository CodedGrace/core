# Distributed Rate Limiting for Horizontally Scaled Workers

## Why in-process limits fall short

`AdaptiveRateLimiter` tracks counters in process memory. When you run two or
more workers behind a load balancer, each worker maintains its own counter.
Worker A may let through 100 requests per minute while Worker B does the same,
effectively doubling — or multiplying by _N_ — the traffic you send to an
upstream endpoint.

Distributed rate limiting solves this by keeping counters in a shared atomic
store (Redis, DynamoDB, etc.) that all workers read from and write to.

---

## The adapter interface

```typescript
import type { DistributedRateLimitAdapter } from "sorokit-core/network";

// Implement this interface for any atomic counter backend.
interface DistributedRateLimitAdapter {
  // Atomically increment and return the new count.
  // The key MUST expire after windowMs milliseconds.
  increment(key: string, windowMs: number): Promise<number>;

  // Return the current count, or 0 if the key is unset or expired.
  get(key: string): Promise<number>;

  // Reset the counter for key immediately.
  reset(key: string): Promise<void>;
}
```

**Atomicity requirement.** The `increment` call must be atomic — read and write
in a single operation. Redis `INCR` with `PEXPIRE` satisfies this requirement
when the two commands are sent in a pipeline or Lua script. A plain variable
in memory does not, unless it only runs in one process.

---

## Redis adapter skeleton

```typescript
import type { DistributedRateLimitAdapter } from "sorokit-core/network";
// Replace with your actual Redis client import, e.g.:
// import { createClient } from "redis";

type RedisClient = {
  incr(key: string): Promise<number>;
  pExpire(key: string, ms: number): Promise<void>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<void>;
};

/**
 * Redis-backed adapter. Redis INCR is atomic; PEXPIRE sets the TTL in
 * milliseconds so the key evicts automatically after the window.
 *
 * Atomicity note: INCR + PEXPIRE are two round-trips. For strict atomicity
 * use a Lua script:
 *
 *   local n = redis.call("INCR", KEYS[1])
 *   if n == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
 *   return n
 */
export class RedisRateLimitAdapter implements DistributedRateLimitAdapter {
  constructor(private readonly redis: RedisClient) {}

  async increment(key: string, windowMs: number): Promise<number> {
    const count = await this.redis.incr(key);
    // Set the TTL only on the first increment so the window is fixed from
    // the first request, not sliding with every write.
    if (count === 1) {
      await this.redis.pExpire(key, windowMs);
    }
    return count;
  }

  async get(key: string): Promise<number> {
    const raw = await this.redis.get(key);
    return raw === null ? 0 : parseInt(raw, 10);
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(key);
  }
}
```

---

## Using `DistributedRateLimiter` in Express middleware

```typescript
import {
  DistributedRateLimiter,
  createInMemoryRateLimitAdapter,
} from "sorokit-core/network";
import type { Request, Response, NextFunction } from "express";

// In production, replace InMemoryRateLimitAdapter with your Redis adapter.
const adapter = createInMemoryRateLimitAdapter();

const limiter = new DistributedRateLimiter(adapter, {
  maxRequests: 100,   // requests per window
  windowMs: 60_000,   // 1-minute window
  keyPrefix: "myapp:rl:",
  failOpen: true,     // allow requests if the backend is unreachable
});

export async function rateLimitMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  // Key on the route path, not on the caller identity or any secret.
  const key = req.path;

  const { allowed, remaining } = await limiter.check(key);

  res.setHeader("X-RateLimit-Remaining", String(remaining));

  if (!allowed) {
    res.status(429).json({ error: "Too Many Requests" });
    return;
  }

  next();
}
```

---

## Key naming guidance

Rate-limit keys identify the _resource_ being protected, not the _caller_:

| Good key                        | Bad key                                      |
|---------------------------------|----------------------------------------------|
| `"horizon:getAccount"`          | `"horizon:getAccount:GBXXXX..."` (public key) |
| `"rpc:simulateTransaction"`     | `"rpc:token:eyJhbGciOi..."` (token)          |
| `"api:/v1/submit"`              | `"api:secret:a1b2c3..."` (secret)            |

Keys are stored in your backend (Redis, DynamoDB) and may appear in logs,
metrics, or dashboards. Never include secrets, authentication tokens, or
Stellar private keys in a rate-limit key.

---

## Fail-open vs fail-closed

| Setting              | Behavior when backend is unavailable         | Use when…                                             |
|----------------------|----------------------------------------------|-------------------------------------------------------|
| `failOpen: true` (default) | Request is allowed through               | Availability matters more than strict enforcement     |
| `failOpen: false`    | Error is rethrown to the caller              | Strict enforcement is required; loss of backend = outage |

Fail-open is the default because a rate-limit backend failure should not
cascade into a full service outage. If you operate in a security-critical
environment where over-limit requests must never reach upstream, set
`failOpen: false` and ensure your backend has sufficient redundancy.

---

## Development and testing

Use `InMemoryRateLimitAdapter` (or `createInMemoryRateLimitAdapter()`) in
local development and unit tests. It is **not safe for multi-worker
deployments** — each process holds its own counter — but it requires no
external dependencies and correctly simulates window expiry behavior.

```typescript
import {
  DistributedRateLimiter,
  createInMemoryRateLimitAdapter,
} from "sorokit-core/network";

const limiter = new DistributedRateLimiter(createInMemoryRateLimitAdapter(), {
  maxRequests: 5,
  windowMs: 1_000,
});

// In a test:
for (let i = 1; i <= 5; i++) {
  const r = await limiter.check("op");
  console.assert(r.allowed === true);
}
const over = await limiter.check("op");
console.assert(over.allowed === false);
```
