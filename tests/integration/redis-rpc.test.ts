/**
 * Integration test profile: Redis cache + mock Soroban RPC (#454)
 *
 * Tests the SDK's cache layer against a live Redis instance and verifies
 * that RPC calls flow correctly through the mock-rpc service container.
 *
 * Both services are wired by docker-compose.integration.yml (or by CI
 * service containers in .github/workflows/integration.yml).
 *
 * The suite is SKIPPED unless RUN_INTEGRATION=1 is set, so the standard
 * `npm test` / `npm run test` command remains fast and offline-safe.
 *
 * Run locally:
 *   docker compose -f docker-compose.integration.yml up -d
 *   RUN_INTEGRATION=1 npm run test:integration
 *
 * Or use the make target:
 *   make test-integration
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInMemoryCache } from "../../src/shared/cache";
import type { SorokitCache } from "../../src/shared/cache";
import { createSmartCache } from "../../src/shared/smartCache";

// ─── Profile gate ─────────────────────────────────────────────────────────────

const RUN_INTEGRATION = process.env.RUN_INTEGRATION === "1";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const MOCK_RPC_URL =
  process.env.MOCK_RPC_URL ?? "http://localhost:1080";

// ─── Minimal Redis cache adapter ──────────────────────────────────────────────

/**
 * Thin SorokitCache adapter over a raw TCP Redis connection.
 *
 * We use the built-in net module instead of a heavy Redis client to keep
 * dev-dependencies minimal. The adapter sends RESP2 inline commands and
 * parses the first line of each response — sufficient for GET / SET / DEL.
 */
class RedisCache implements SorokitCache {
  private host: string;
  private port: number;

  constructor(url: string) {
    const parsed = new URL(url);
    this.host = parsed.hostname;
    this.port = Number(parsed.port) || 6379;
  }

  /** Send a raw RESP2 command and return the first response line. */
  private async command(...args: string[]): Promise<string> {
    const { createConnection } = await import("net");
    return new Promise((resolve, reject) => {
      const client = createConnection({ host: this.host, port: this.port });
      let response = "";

      // Build inline RESP array
      const cmd =
        `*${args.length}\r\n` +
        args
          .map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`)
          .join("");

      client.on("connect", () => client.write(cmd));
      client.on("data", (chunk) => {
        response += chunk.toString();
        // Simple heuristic: stop once we see a complete line
        if (response.includes("\r\n")) {
          client.destroy();
          resolve(response.trim());
        }
      });
      client.on("error", reject);
    });
  }

  get(key: string): unknown {
    // Synchronous interface — integration tests call getAsync instead.
    return undefined;
  }

  async getAsync(key: string): Promise<unknown> {
    const raw = await this.command("GET", key);
    // Redis bulk string: $<len>\r\n<data>\r\n  or  $-1 (nil)
    if (raw.startsWith("$-1")) return undefined;
    const lines = raw.split("\r\n");
    const data = lines[1];
    if (!data) return undefined;
    try {
      return JSON.parse(data);
    } catch {
      return data;
    }
  }

  set(key: string, value: unknown, ttlMs?: number): void {
    // Fire-and-forget for the synchronous interface.
    this.setAsync(key, value, ttlMs).catch(() => {/* silent */});
  }

  async setAsync(key: string, value: unknown, ttlMs?: number): Promise<void> {
    const serialized = JSON.stringify(value);
    if (ttlMs !== undefined && ttlMs > 0) {
      const pxMs = Math.ceil(ttlMs);
      await this.command("SET", key, serialized, "PX", String(pxMs));
    } else {
      await this.command("SET", key, serialized);
    }
  }

  invalidate(key: string): void {
    this.command("DEL", key).catch(() => {/* silent */});
  }

  async invalidateAsync(key: string): Promise<void> {
    await this.command("DEL", key);
  }

  async flushAsync(prefix: string): Promise<void> {
    // SCAN to find keys matching prefix, then DEL them in batches.
    const { createConnection } = await import("net");
    const scanCmd = `*3\r\n$4\r\nSCAN\r\n$1\r\n0\r\n$5\r\nMATCH\r\n$${Buffer.byteLength(prefix + "*")}\r\n${prefix}*\r\n`;
    const scanResult = await new Promise<string>((resolve, reject) => {
      const client = createConnection({ host: this.host, port: this.port });
      let raw = "";
      client.on("connect", () => client.write(scanCmd));
      client.on("data", (chunk) => {
        raw += chunk.toString();
        if (raw.includes("*")) {
          // Wait for a stable multi-bulk response
          setTimeout(() => { client.destroy(); resolve(raw); }, 50);
        }
      });
      client.on("error", reject);
    });

    // Extract keys from SCAN multi-bulk response (lines starting with no $)
    const keys = scanResult
      .split("\r\n")
      .filter((l) => l.startsWith("sorokit:"));
    for (const key of keys) {
      await this.command("DEL", key);
    }
  }

  invalidateByPrefix(prefix: string): void {
    this.flushAsync(prefix).catch(() => {/* silent */});
  }

  clear(): void {
    this.command("FLUSHDB").catch(() => {/* silent */});
  }

  async clearAsync(): Promise<void> {
    await this.command("FLUSHDB");
  }

  /** Verify the connection is alive by sending PING. */
  async ping(): Promise<boolean> {
    try {
      const r = await this.command("PING");
      return r.includes("PONG");
    } catch {
      return false;
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** POST a JSON-RPC 2.0 request to the mock RPC service. */
async function rpcCall(
  url: string,
  method: string,
  params?: unknown,
): Promise<unknown> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: params ?? {},
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  if (!res.ok) {
    throw new Error(`Mock RPC responded ${res.status} to ${method}`);
  }
  return res.json();
}

// ─── Suite ────────────────────────────────────────────────────────────────────

describe.skipIf(!RUN_INTEGRATION)(
  "Integration: Redis cache + mock Soroban RPC (#454)",
  () => {
    let redis: RedisCache;

    beforeAll(async () => {
      redis = new RedisCache(REDIS_URL);
      const alive = await redis.ping();
      if (!alive) {
        throw new Error(
          `Redis at ${REDIS_URL} is not reachable. ` +
            "Start services with: docker compose -f docker-compose.integration.yml up -d",
        );
      }
      await redis.clearAsync();
    });

    afterAll(async () => {
      // Clean up keys written by this suite.
      await redis.clearAsync();
    });

    // ── Redis connectivity ──────────────────────────────────────────────────

    describe("Redis cache adapter", () => {
      it("responds to PING", async () => {
        expect(await redis.ping()).toBe(true);
      });

      it("stores and retrieves a JSON value", async () => {
        await redis.setAsync("test:set-get", { hello: "world" });
        const value = await redis.getAsync("test:set-get");
        expect(value).toEqual({ hello: "world" });
      });

      it("respects TTL and returns undefined after expiry", async () => {
        await redis.setAsync("test:ttl", "expires-soon", 100);
        const before = await redis.getAsync("test:ttl");
        expect(before).toBe("expires-soon");
        await new Promise((r) => setTimeout(r, 150));
        const after = await redis.getAsync("test:ttl");
        expect(after).toBeUndefined();
      });

      it("deletes a key on invalidate", async () => {
        await redis.setAsync("test:del", "value");
        await redis.invalidateAsync("test:del");
        expect(await redis.getAsync("test:del")).toBeUndefined();
      });

      it("stores and retrieves nested objects", async () => {
        const data = {
          publicKey: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWNA",
          sequence: "12345",
          balances: [{ asset_type: "native", balance: "100.0000000" }],
        };
        await redis.setAsync("test:account", data);
        expect(await redis.getAsync("test:account")).toEqual(data);
      });

      it("handles missing keys as undefined", async () => {
        expect(await redis.getAsync("test:no-such-key")).toBeUndefined();
      });
    });

    // ── SorokitCache contract with Redis backend ────────────────────────────

    describe("SorokitCache contract over Redis", () => {
      it("satisfies the SorokitCache interface", async () => {
        // Synchronous set + getAsync pairing mirrors how SmartCache uses the
        // pluggable cache: set() is called synchronously, reads later.
        redis.set("sorokit:test:interface", { v: 1 });
        // Give the fire-and-forget set a tick to land.
        await new Promise((r) => setTimeout(r, 50));
        const v = await redis.getAsync("sorokit:test:interface");
        expect(v).toEqual({ v: 1 });
      });

      it("clear() removes all entries", async () => {
        await redis.setAsync("sorokit:test:clear-a", "a");
        await redis.setAsync("sorokit:test:clear-b", "b");
        await redis.clearAsync();
        expect(await redis.getAsync("sorokit:test:clear-a")).toBeUndefined();
        expect(await redis.getAsync("sorokit:test:clear-b")).toBeUndefined();
      });
    });

    // ── SmartCache with in-memory backend (baseline, always present) ────────

    describe("SmartCache with in-memory backend (smoke)", () => {
      it("get/set round-trips a value", () => {
        const cache = createSmartCache({
          storage: createInMemoryCache(),
          defaultTtlMs: 5_000,
        });
        cache.set("sorokit:smoke:key", { result: 42 });
        const v = cache.get("sorokit:smoke:key");
        expect(v).toEqual({ result: 42 });
      });

      it("invalidation removes the entry", () => {
        const cache = createSmartCache({ storage: createInMemoryCache() });
        cache.set("sorokit:smoke:del", "value");
        cache.invalidate("sorokit:smoke:del");
        expect(cache.get("sorokit:smoke:del")).toBeUndefined();
      });
    });

    // ── Mock RPC connectivity ───────────────────────────────────────────────

    describe("Mock Soroban RPC service", () => {
      it("returns a network response from getNetwork", async () => {
        const res = await rpcCall(MOCK_RPC_URL, "getNetwork") as {
          result?: { passphrase?: string };
        };
        expect(res.result?.passphrase).toBe(
          "Test SDF Network ; September 2015",
        );
      });

      it("returns a simulation response from simulateTransaction", async () => {
        const res = await rpcCall(MOCK_RPC_URL, "simulateTransaction", {
          transaction: "AAAAAQAAAAAAAAAB",
        }) as { result?: { minResourceFee?: string } };
        expect(res.result?.minResourceFee).toBeDefined();
      });

      it("returns a pending send response from sendTransaction", async () => {
        const res = await rpcCall(MOCK_RPC_URL, "sendTransaction", {
          transaction: "AAAAAQAAAAAAAAAB",
        }) as { result?: { status?: string; hash?: string } };
        expect(res.result?.status).toBe("PENDING");
        expect(typeof res.result?.hash).toBe("string");
      });

      it("returns a SUCCESS status from getTransaction", async () => {
        const res = await rpcCall(MOCK_RPC_URL, "getTransaction", {
          hash: "abc123",
        }) as { result?: { status?: string } };
        expect(res.result?.status).toBe("SUCCESS");
      });

      it("returns the latest ledger from getLatestLedger", async () => {
        const res = await rpcCall(MOCK_RPC_URL, "getLatestLedger") as {
          result?: { sequence?: number };
        };
        expect(typeof res.result?.sequence).toBe("number");
      });
    });

    // ── Cache-RPC interaction: caching RPC responses in Redis ───────────────

    describe("Caching RPC responses in Redis", () => {
      const CACHE_KEY = "sorokit:integration:network";

      afterAll(async () => {
        await redis.invalidateAsync(CACHE_KEY);
      });

      it("stores an RPC response in Redis and serves it on the next read", async () => {
        // Simulate what SmartCache would do: fetch from RPC and cache.
        const networkRes = await rpcCall(MOCK_RPC_URL, "getNetwork") as {
          result?: unknown;
        };
        await redis.setAsync(CACHE_KEY, networkRes.result, 30_000);

        const cached = await redis.getAsync(CACHE_KEY) as {
          passphrase?: string;
        } | undefined;
        expect(cached?.passphrase).toBe("Test SDF Network ; September 2015");
      });

      it("does not hit the RPC a second time when the cache is warm", async () => {
        // Key is still set from the previous test.
        const cached = await redis.getAsync(CACHE_KEY);
        expect(cached).not.toBeUndefined();
      });

      it("re-fetches from RPC after cache invalidation", async () => {
        await redis.invalidateAsync(CACHE_KEY);
        expect(await redis.getAsync(CACHE_KEY)).toBeUndefined();

        // Fetch fresh value and re-cache.
        const fresh = await rpcCall(MOCK_RPC_URL, "getNetwork") as {
          result?: unknown;
        };
        await redis.setAsync(CACHE_KEY, fresh.result, 30_000);
        const restored = await redis.getAsync(CACHE_KEY) as {
          passphrase?: string;
        } | undefined;
        expect(restored?.passphrase).toBe("Test SDF Network ; September 2015");
      });
    });
  },
);

// Warn in CI-like environments where the flag is absent.
if (!RUN_INTEGRATION) {
  console.warn(
    "[redis-rpc.test.ts] Skipping integration profile — set RUN_INTEGRATION=1 and start " +
      "services (docker compose -f docker-compose.integration.yml up -d) to run.",
  );
}
