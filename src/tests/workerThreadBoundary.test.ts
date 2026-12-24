/**
 * Worker thread data boundary tests (issue #325).
 *
 * Verifies that SorokitResult values are plain-object serialisable
 * (structured-clone safe) and that non-serialisable state is correctly
 * identified as main-process-only.
 *
 * These tests run in the main thread without spawning real workers so they
 * do not require a live network connection.
 */

import { describe, it, expect } from "vitest";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

/** Simulate structured-clone by round-tripping through JSON. */
function simulateStructuredClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("Worker thread data boundary", () => {
  describe("SorokitResult serialisability", () => {
    it("ok result with plain data survives structured-clone", () => {
      const result = ok({ xdr: "AAAAAQAAA...", ledger: 42 });
      const cloned = simulateStructuredClone(result);
      expect(cloned.status).toBe("ok");
      expect(cloned.data).toEqual({ xdr: "AAAAAQAAA...", ledger: 42 });
      expect(cloned.error).toBeNull();
    });

    it("error result survives structured-clone with all fields intact", () => {
      const result = err<string>(
        SorokitErrorCode.TX_BUILD_FAILED,
        "Missing source account",
      );
      const cloned = simulateStructuredClone(result);
      expect(cloned.status).toBe("error");
      expect(cloned.error).not.toBeNull();
      expect(cloned.error!.code).toBe(SorokitErrorCode.TX_BUILD_FAILED);
      expect(cloned.error!.message).toBe("Missing source account");
      expect(cloned.error!.category).toBe("transaction");
      expect(cloned.data).toBeNull();
    });

    it("error result with recovery guidance survives structured-clone", () => {
      const result = err<void>(
        SorokitErrorCode.NETWORK_ERROR,
        "Connection refused",
        undefined,
        undefined,
        {
          recovery: {
            retryable: true,
            action: "Check connectivity and retry.",
            retryAfterMs: 2000,
          },
        },
      );
      const cloned = simulateStructuredClone(result);
      expect(cloned.status).toBe("error");
      expect(cloned.error!.recovery?.retryable).toBe(true);
      expect(cloned.error!.recovery?.retryAfterMs).toBe(2000);
    });

    it("ok result with string XDR survives structured-clone", () => {
      const xdr = "AAAAAgAAAABx5R..."; // typical Stellar XDR string
      const result = ok({ xdr });
      const cloned = simulateStructuredClone(result);
      expect(cloned.data?.xdr).toBe(xdr);
    });
  });

  describe("Non-serialisable state identification", () => {
    it("functions are not transferable across worker boundary", () => {
      const withCallback = {
        onEvent: () => {},
        contractId: "CABC123",
      };
      // JSON round-trip drops the function — confirms it cannot be cloned.
      const cloned = simulateStructuredClone(withCallback);
      expect(cloned.onEvent).toBeUndefined();
      expect(cloned.contractId).toBe("CABC123");
    });

    it("plain network config is fully transferable", () => {
      const networkConfig = {
        horizonUrl: "https://horizon-testnet.stellar.org",
        rpcUrl: "https://soroban-testnet.stellar.org",
        networkPassphrase: "Test SDF Network ; September 2015",
        network: "testnet" as const,
      };
      const cloned = simulateStructuredClone(networkConfig);
      expect(cloned).toEqual(networkConfig);
    });

    it("transaction parameter objects are fully transferable", () => {
      const params = {
        type: "payment" as const,
        source: "GABC123",
        destination: "GDEF456",
        asset: "native",
        amount: "10.0000000",
      };
      const cloned = simulateStructuredClone(params);
      expect(cloned).toEqual(params);
    });
  });

  describe("Error propagation pattern", () => {
    it("worker error result is distinguishable from ok result", () => {
      const workerError: SorokitResult<{ xdr: string }> = {
        status: "error",
        data: null,
        error: {
          code: SorokitErrorCode.INTERNAL,
          message: "Worker crashed: out of memory",
          category: "internal" as const,
          recovery: { retryable: false, action: "Restart the worker." },
        },
      };
      const cloned = simulateStructuredClone(workerError);
      expect(cloned.status).toBe("error");
      expect(cloned.error!.code).toBe("INTERNAL");
    });

    it("main thread can branch on status without re-throwing", () => {
      const results: Array<SorokitResult<number>> = [
        ok(1),
        err(SorokitErrorCode.TX_BUILD_FAILED, "Bad input"),
        ok(3),
      ];

      const successes: number[] = [];
      const failures: string[] = [];

      for (const r of results) {
        if (r.status === "ok") {
          successes.push(r.data);
        } else {
          failures.push(r.error.code);
        }
      }

      expect(successes).toEqual([1, 3]);
      expect(failures).toEqual([SorokitErrorCode.TX_BUILD_FAILED]);
    });
  });
});
