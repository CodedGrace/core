// errorRecovery.test.ts
// Verifies that the error recovery behaviors documented in
// docs/soroban-error-recovery.md are consistent with the actual
// error classification and decoding functions.

import { describe, it, expect } from "vitest";
import { classifySorobanRpcError } from "./rpcErrorMapper";
import { decodeContractError, FACTORY_CONTRACT_ERRORS, ROUTER_CONTRACT_ERRORS } from "./contractErrors";
import { SorokitErrorCode } from "../shared/response";

describe("Soroban error recovery matrix", () => {
  // ── Simulation failures ────────────────────────────────────────────────────

  describe("simulation failures", () => {
    it("classifies XDR errors as XDR_INVALID", () => {
      const code = classifySorobanRpcError({ message: "invalid xdr encoding" });
      expect(code).toBe(SorokitErrorCode.XDR_INVALID);
    });

    it("classifies rate-limit errors as RATE_LIMITED", () => {
      const code = classifySorobanRpcError({ message: "rate limit exceeded" });
      expect(code).toBe(SorokitErrorCode.RATE_LIMITED);
    });

    it("classifies simulation-failed messages as SOROBAN_SIMULATION_FAILED", () => {
      const code = classifySorobanRpcError({ message: "simulation failed for contract" });
      expect(code).toBe(SorokitErrorCode.SOROBAN_SIMULATION_FAILED);
    });

    it("classifies resource-limit errors as RESOURCE_LIMIT_EXCEEDED", () => {
      const code = classifySorobanRpcError({ message: "resource limit exceeded" });
      expect(code).toBe(SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED);
    });
  });

  // ── Authorization failures ─────────────────────────────────────────────────

  describe("authorization failures", () => {
    it("classifies auth errors as INVALID_AUTH", () => {
      const code = classifySorobanRpcError({ message: "invalid auth entry" });
      expect(code).toBe(SorokitErrorCode.INVALID_AUTH);
    });

    it("decodes UNAUTHORIZED factory error with remediation", () => {
      const decoded = decodeContractError("UNAUTHORIZED", FACTORY_CONTRACT_ERRORS);
      expect(decoded.decoded).toBe(true);
      expect(decoded.code).toBe("UNAUTHORIZED");
      expect(decoded.remediation).toBeTruthy();
      // Remediation must guide the user — not recommend a blind retry
      expect(decoded.remediation).not.toMatch(/retry/i);
    });
  });

  // ── Resource limit failures ────────────────────────────────────────────────

  describe("resource limit failures", () => {
    it("classifies cpu/memory limit errors as RESOURCE_LIMIT_EXCEEDED", () => {
      const cpuCode = classifySorobanRpcError({ message: "cpu limit reached" });
      expect(cpuCode).toBe(SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED);

      const memCode = classifySorobanRpcError({ message: "memory limit exceeded" });
      expect(memCode).toBe(SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED);
    });

    it("decodes K_INVARIANT_VIOLATED router error with remediation", () => {
      const decoded = decodeContractError("K_INVARIANT_VIOLATED", ROUTER_CONTRACT_ERRORS);
      expect(decoded.decoded).toBe(true);
      expect(decoded.remediation).toBeTruthy();
    });

    it("decodes ROUTER_INSUFFICIENT_LIQUIDITY with remediation", () => {
      const decoded = decodeContractError("ROUTER_INSUFFICIENT_LIQUIDITY", ROUTER_CONTRACT_ERRORS);
      expect(decoded.decoded).toBe(true);
      expect(decoded.remediation).toBeTruthy();
      // Should not recommend blind retry
      expect(decoded.remediation).not.toMatch(/retry.*same/i);
    });
  });

  // ── Error map correctness ──────────────────────────────────────────────────

  describe("error map correctness", () => {
    it("decodes all FACTORY_CONTRACT_ERRORS symbolic names", () => {
      const names = ["PAIR_ALREADY_EXISTS", "INVALID_FIRST_TOKEN", "INVALID_SECOND_TOKEN", "IDENTICAL_TOKENS", "UNAUTHORIZED"];
      for (const name of names) {
        const decoded = decodeContractError(name, FACTORY_CONTRACT_ERRORS);
        expect(decoded.decoded).toBe(true);
        expect(decoded.message).toBeTruthy();
      }
    });

    it("decodes all ROUTER_CONTRACT_ERRORS symbolic names", () => {
      const names = [
        "ROUTER_INVALID_PATH",
        "ROUTER_INSUFFICIENT_LIQUIDITY",
        "ROUTER_SLIPPAGE_EXCEEDED",
        "EXPIRED_DEADLINE",
        "EXCESSIVE_INPUT_AMOUNT",
        "EXCESSIVE_OUTPUT_AMOUNT",
        "K_INVARIANT_VIOLATED",
        "MINIMUM_LIQUIDITY",
      ];
      for (const name of names) {
        const decoded = decodeContractError(name, ROUTER_CONTRACT_ERRORS);
        expect(decoded.decoded).toBe(true);
        expect(decoded.message).toBeTruthy();
      }
    });

    it("returns decoded:false for an unknown code", () => {
      const decoded = decodeContractError("COMPLETELY_UNKNOWN_CODE_XYZ");
      expect(decoded.decoded).toBe(false);
    });

    it("does not throw for null input", () => {
      expect(() => decodeContractError(null)).not.toThrow();
    });

    it("does not throw for undefined input", () => {
      expect(() => decodeContractError(undefined)).not.toThrow();
    });
  });

  // ── Recovery type constraints ──────────────────────────────────────────────

  describe("recovery type constraints", () => {
    it("RATE_LIMITED is marked retryable in mapSorobanRpcError output", async () => {
      const { mapSorobanRpcError } = await import("./rpcErrorMapper");
      const mapped = mapSorobanRpcError({ message: "429 too many requests" });
      expect(mapped.recovery?.retryable).toBe(true);
    });

    it("RESOURCE_LIMIT_EXCEEDED is not retryable", async () => {
      const { mapSorobanRpcError } = await import("./rpcErrorMapper");
      const mapped = mapSorobanRpcError({ message: "resource limit exceeded" });
      expect(mapped.recovery?.retryable).toBe(false);
    });

    it("INSUFFICIENT_FEE is retryable with a fresh fee estimate", async () => {
      const { mapSorobanRpcError } = await import("./rpcErrorMapper");
      const mapped = mapSorobanRpcError({ message: "insufficient fee bid" });
      expect(mapped.recovery?.retryable).toBe(true);
      expect(mapped.recovery?.action).toMatch(/fee/i);
    });
  });
});
