/**
 * Network capability cache tests (#366).
 *
 * Verifies that:
 * - Cache keys incorporate the RPC URL and passphrase (endpoint identity)
 * - Switching endpoints with different capabilities triggers a fresh check
 * - Explicit invalidation removes the specific entry
 * - TTL expiry causes a re-fetch
 * - invalidateAll clears all entries
 * - has() correctly reflects live vs. expired entries
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  NetworkCapabilityCache,
  buildCapabilityCacheKey,
} from "./networkCapabilityCache";
import * as networkCapabilitiesModule from "./networkCapabilities";
import type { SorokitResult } from "../shared/response";
import type { NetworkCapabilities } from "./networkCapabilities";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const TESTNET_URL = "https://soroban-testnet.stellar.org";
const MAINNET_URL = "https://soroban-mainnet.stellar.org";
const TESTNET_PASS = "Test SDF Network ; September 2015";
const MAINNET_PASS = "Public Global Stellar Network ; September 2015";

function makeOkResult(protocolVersion = 22): SorokitResult<NetworkCapabilities> {
  return {
    status: "ok",
    data: {
      supported: true,
      protocolVersion,
      passphrase: TESTNET_PASS,
    },
    error: null,
  };
}

function makeErrResult(): SorokitResult<NetworkCapabilities> {
  return {
    status: "error",
    data: null,
    error: {
      code: "UNSUPPORTED_NETWORK" as never,
      message: "Endpoint unreachable",
      category: "network" as never,
    },
  };
}

// ─── buildCapabilityCacheKey ──────────────────────────────────────────────────

describe("buildCapabilityCacheKey", () => {
  it("produces different keys for different URLs", () => {
    const k1 = buildCapabilityCacheKey(TESTNET_URL);
    const k2 = buildCapabilityCacheKey(MAINNET_URL);
    expect(k1).not.toBe(k2);
  });

  it("produces different keys for the same URL with different passphrases", () => {
    const k1 = buildCapabilityCacheKey(TESTNET_URL, TESTNET_PASS);
    const k2 = buildCapabilityCacheKey(TESTNET_URL, MAINNET_PASS);
    expect(k1).not.toBe(k2);
  });

  it("produces the same key regardless of passphrase casing", () => {
    const k1 = buildCapabilityCacheKey(TESTNET_URL, TESTNET_PASS);
    const k2 = buildCapabilityCacheKey(TESTNET_URL, TESTNET_PASS.toUpperCase());
    expect(k1).toBe(k2);
  });

  it("produces the same key regardless of URL trailing whitespace", () => {
    const k1 = buildCapabilityCacheKey(TESTNET_URL);
    const k2 = buildCapabilityCacheKey(`  ${TESTNET_URL}  `);
    expect(k1).toBe(k2);
  });

  it("omits passphrase component when passphrase is undefined", () => {
    const k1 = buildCapabilityCacheKey(TESTNET_URL, undefined);
    const k2 = buildCapabilityCacheKey(TESTNET_URL, "");
    expect(k1).toBe(k2);
  });
});

// ─── NetworkCapabilityCache ───────────────────────────────────────────────────

describe("NetworkCapabilityCache", () => {
  let checkSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    checkSpy = vi
      .spyOn(networkCapabilitiesModule, "checkNetworkCapabilities")
      .mockResolvedValue(makeOkResult());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls checkNetworkCapabilities on first get", async () => {
    const cache = new NetworkCapabilityCache();
    await cache.get({ rpcUrl: TESTNET_URL });
    expect(checkSpy).toHaveBeenCalledOnce();
  });

  it("serves a second request for the same endpoint from cache", async () => {
    const cache = new NetworkCapabilityCache();
    await cache.get({ rpcUrl: TESTNET_URL });
    await cache.get({ rpcUrl: TESTNET_URL });
    expect(checkSpy).toHaveBeenCalledOnce();
  });

  it("triggers a fresh check for a different endpoint", async () => {
    const cache = new NetworkCapabilityCache();
    await cache.get({ rpcUrl: TESTNET_URL });
    await cache.get({ rpcUrl: MAINNET_URL });
    expect(checkSpy).toHaveBeenCalledTimes(2);
  });

  it("triggers a fresh check when passphrase differs", async () => {
    const cache = new NetworkCapabilityCache();
    await cache.get({ rpcUrl: TESTNET_URL, expectedPassphrase: TESTNET_PASS });
    await cache.get({ rpcUrl: TESTNET_URL, expectedPassphrase: MAINNET_PASS });
    expect(checkSpy).toHaveBeenCalledTimes(2);
  });

  it("caches a failed result too (avoids hammering a down endpoint)", async () => {
    checkSpy.mockResolvedValue(makeErrResult());
    const cache = new NetworkCapabilityCache();
    const r1 = await cache.get({ rpcUrl: TESTNET_URL });
    const r2 = await cache.get({ rpcUrl: TESTNET_URL });
    expect(r1.status).toBe("error");
    expect(r2.status).toBe("error");
    expect(checkSpy).toHaveBeenCalledOnce();
  });

  it("re-fetches after TTL expires", async () => {
    vi.useFakeTimers();
    const cache = new NetworkCapabilityCache({ ttlMs: 1_000 });
    await cache.get({ rpcUrl: TESTNET_URL });
    vi.advanceTimersByTime(1_001);
    await cache.get({ rpcUrl: TESTNET_URL });
    expect(checkSpy).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does not re-fetch before TTL expires", async () => {
    vi.useFakeTimers();
    const cache = new NetworkCapabilityCache({ ttlMs: 60_000 });
    await cache.get({ rpcUrl: TESTNET_URL });
    vi.advanceTimersByTime(59_999);
    await cache.get({ rpcUrl: TESTNET_URL });
    expect(checkSpy).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  describe("invalidate", () => {
    it("forces a re-fetch after invalidation", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL, expectedPassphrase: TESTNET_PASS });
      cache.invalidate(TESTNET_URL, TESTNET_PASS);
      await cache.get({ rpcUrl: TESTNET_URL, expectedPassphrase: TESTNET_PASS });
      expect(checkSpy).toHaveBeenCalledTimes(2);
    });

    it("does not affect other endpoints when one is invalidated", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL });
      await cache.get({ rpcUrl: MAINNET_URL });
      cache.invalidate(TESTNET_URL);
      // Only testnet should re-fetch
      await cache.get({ rpcUrl: TESTNET_URL });
      await cache.get({ rpcUrl: MAINNET_URL });
      expect(checkSpy).toHaveBeenCalledTimes(3); // initial x2 + testnet re-fetch
    });
  });

  describe("invalidateByUrlPrefix", () => {
    it("removes all entries matching the URL prefix", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: "https://rpc.example.com/testnet" });
      await cache.get({ rpcUrl: "https://rpc.example.com/mainnet" });
      cache.invalidateByUrlPrefix("https://rpc.example.com");
      await cache.get({ rpcUrl: "https://rpc.example.com/testnet" });
      await cache.get({ rpcUrl: "https://rpc.example.com/mainnet" });
      expect(checkSpy).toHaveBeenCalledTimes(4);
    });
  });

  describe("invalidateAll", () => {
    it("clears all entries", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL });
      await cache.get({ rpcUrl: MAINNET_URL });
      cache.invalidateAll();
      expect(cache.size()).toBe(0);
    });

    it("forces re-fetch for all endpoints after invalidateAll", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL });
      await cache.get({ rpcUrl: MAINNET_URL });
      cache.invalidateAll();
      await cache.get({ rpcUrl: TESTNET_URL });
      await cache.get({ rpcUrl: MAINNET_URL });
      expect(checkSpy).toHaveBeenCalledTimes(4);
    });
  });

  describe("has()", () => {
    it("returns false before any entry is cached", async () => {
      const cache = new NetworkCapabilityCache();
      expect(cache.has(TESTNET_URL)).toBe(false);
    });

    it("returns true after a successful get", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL });
      expect(cache.has(TESTNET_URL)).toBe(true);
    });

    it("returns false after the entry is explicitly invalidated", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL });
      cache.invalidate(TESTNET_URL);
      expect(cache.has(TESTNET_URL)).toBe(false);
    });

    it("returns false after TTL expiry", async () => {
      vi.useFakeTimers();
      const cache = new NetworkCapabilityCache({ ttlMs: 500 });
      await cache.get({ rpcUrl: TESTNET_URL });
      vi.advanceTimersByTime(501);
      expect(cache.has(TESTNET_URL)).toBe(false);
      vi.useRealTimers();
    });
  });

  describe("size()", () => {
    it("reflects the number of distinct entries", async () => {
      const cache = new NetworkCapabilityCache();
      expect(cache.size()).toBe(0);
      await cache.get({ rpcUrl: TESTNET_URL });
      expect(cache.size()).toBe(1);
      await cache.get({ rpcUrl: MAINNET_URL });
      expect(cache.size()).toBe(2);
    });

    it("does not grow when the same endpoint is fetched twice", async () => {
      const cache = new NetworkCapabilityCache();
      await cache.get({ rpcUrl: TESTNET_URL });
      await cache.get({ rpcUrl: TESTNET_URL });
      expect(cache.size()).toBe(1);
    });
  });
});
