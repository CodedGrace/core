/**
 * Benchmark suite for stable, deterministic SDK operations.
 *
 * Rules:
 * - No network calls. Every benchmark must be fully self-contained.
 * - Each benchmark should complete well under 2 seconds per iteration.
 * - Operations must be deterministic so results are comparable across runs.
 *
 * Run with: yarn bench
 */

import { bench, describe } from "vitest";
import * as bip39 from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { createCache } from "../../src/performance/cacheStrategy";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const FIXED_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** A realistic transaction envelope shape, serialized to JSON in benchmarks. */
const TRANSACTION_FIXTURE = {
  id: "tx_01HZQKJ3V8F2X9YMND5R6WBPCT",
  network: "testnet",
  sourceAccount: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
  sequence: "1234567890",
  fee: 100,
  timeBounds: {
    minTime: 0,
    maxTime: 1893456000,
  },
  memo: { type: "text", value: "sorokit-bench" },
  operations: [
    {
      type: "payment",
      destination: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGZWA6BIQLN5EJYW5YNKOW",
      asset: { type: "native" },
      amount: "1000.0000000",
    },
    {
      type: "payment",
      destination: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGZWA6BIQLN5EJYW5YNKOW",
      asset: {
        type: "credit_alphanum4",
        code: "USDC",
        issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      },
      amount: "500.0000000",
    },
  ],
  signatures: [
    {
      hint: "aabb",
      signature:
        "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899",
    },
  ],
};

const TRANSACTION_JSON = JSON.stringify(TRANSACTION_FIXTURE);

// Pre-populate a cache for hit-path benchmarks.
const POPULATED_CACHE = createCache<string>().ttl(60_000);

(async () => {
  for (let i = 0; i < 100; i++) {
    await POPULATED_CACHE.get(`key:${i}`, async () => `value-${i}`);
  }
})();

// ─── BIP-39 / Key-derivation benchmarks ──────────────────────────────────────

describe("BIP-39 operations", () => {
  bench("generateMnemonic (128-bit entropy)", () => {
    bip39.generateMnemonic(wordlist, 128);
  });

  bench("generateMnemonic (256-bit entropy)", () => {
    bip39.generateMnemonic(wordlist, 256);
  });

  bench("validateMnemonic - valid phrase", () => {
    bip39.validateMnemonic(FIXED_MNEMONIC, wordlist);
  });

  bench("validateMnemonic - invalid phrase", () => {
    bip39.validateMnemonic("not a real mnemonic phrase at all ever", wordlist);
  });

  bench("mnemonicToEntropy", () => {
    bip39.mnemonicToEntropy(FIXED_MNEMONIC, wordlist);
  });
});

// ─── JSON serialization benchmarks ───────────────────────────────────────────

describe("JSON serialization", () => {
  bench("JSON.stringify - transaction envelope", () => {
    JSON.stringify(TRANSACTION_FIXTURE);
  });

  bench("JSON.parse - transaction envelope", () => {
    JSON.parse(TRANSACTION_JSON);
  });

  bench("JSON.stringify then JSON.parse - round-trip", () => {
    JSON.parse(JSON.stringify(TRANSACTION_FIXTURE));
  });

  bench("JSON.stringify - small payment op", () => {
    JSON.stringify(TRANSACTION_FIXTURE.operations[0]);
  });
});

// ─── Cache lookup benchmarks ──────────────────────────────────────────────────

describe("Cache operations", () => {
  bench("createCache - instantiation", () => {
    createCache<string>().ttl(5_000);
  });

  bench("cache.get - cache hit (populated cache, 100 entries)", async () => {
    // Pick a key that is definitely in the cache.
    await POPULATED_CACHE.get("key:50", async () => "fallback");
  });

  bench("cache.get - cache miss then populate", async () => {
    const c = createCache<number>().ttl(5_000);
    await c.get("bench-key", async () => 42);
  });

  bench("cache.peek - no fetch (populated cache)", () => {
    POPULATED_CACHE.peek("key:10");
  });

  bench("cache getStats", () => {
    POPULATED_CACHE.getStats();
  });
});
