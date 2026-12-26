import { describe, it, expect } from "vitest";
import {
  classifySimulationFailure,
  diagnoseSimulationResult,
} from "./simulationAuthDiagnostics";
import type { SimulationFailureKind } from "./simulationAuthDiagnostics";

describe("classifySimulationFailure", () => {
  it("classifies auth_missing for auth-related error messages", () => {
    const cases = [
      "auth required",
      "unauthorized invocation",
      "missing credential for transfer",
      "require sign before submitting",
    ];
    for (const msg of cases) {
      const diag = classifySimulationFailure(msg);
      expect(diag.kind).toBe("auth_missing" satisfies SimulationFailureKind);
    }
  });

  it("classifies auth_mismatched for credential mismatch messages", () => {
    const cases = [
      "invalid credential provided",
      "expired credential for account",
      "bad credential in auth entry",
      "signature mismatch detected",
    ];
    for (const msg of cases) {
      const diag = classifySimulationFailure(msg);
      expect(diag.kind).toBe("auth_mismatched" satisfies SimulationFailureKind);
    }
  });

  it("classifies contract_error for non-auth contract errors", () => {
    const cases = [
      "contract panic: overflow",
      "assertion failed in token contract",
      "insufficient balance",
    ];
    for (const msg of cases) {
      const diag = classifySimulationFailure(msg);
      expect(diag.kind).toBe("contract_error" satisfies SimulationFailureKind);
    }
  });

  it("classifies network_error for connection errors", () => {
    const cases = [
      "network unreachable",
      "connection refused",
      "timeout waiting for RPC",
      "fetch failed for endpoint",
      "ECONNREFUSED 127.0.0.1:8080",
    ];
    for (const msg of cases) {
      const diag = classifySimulationFailure(msg);
      expect(diag.kind).toBe("network_error" satisfies SimulationFailureKind);
    }
  });

  it("prioritizes network failures even when the text mentions auth", () => {
    const diag = classifySimulationFailure("network timeout while waiting for auth credentials");
    expect(diag.kind).toBe("network_error" satisfies SimulationFailureKind);
  });

  it("classifies unknown for empty error", () => {
    const diag = classifySimulationFailure("");
    expect(diag.kind).toBe("unknown" satisfies SimulationFailureKind);
  });

  it("classifies unknown for undefined error", () => {
    const diag = classifySimulationFailure(undefined);
    expect(diag.kind).toBe("unknown" satisfies SimulationFailureKind);
  });

  it("extracts message from Error objects", () => {
    const diag = classifySimulationFailure(new Error("auth required"));
    expect(diag.kind).toBe("auth_missing" satisfies SimulationFailureKind);
  });

  it("extracts message from {message: string} objects", () => {
    const diag = classifySimulationFailure({ message: "connection timeout" });
    expect(diag.kind).toBe("network_error" satisfies SimulationFailureKind);
  });

  it("extracts message from {error: {message: string}} objects", () => {
    const diag = classifySimulationFailure({
      error: { message: "contract panic: assertion failed" },
    });
    expect(diag.kind).toBe("contract_error" satisfies SimulationFailureKind);
  });

  it("originalError is preserved verbatim", () => {
    const original = { code: 42, detail: "auth missing" };
    const diag = classifySimulationFailure(original);
    expect(diag.originalError).toBe(original);
  });

  it("originalError is preserved for string errors", () => {
    const original = "auth missing";
    const diag = classifySimulationFailure(original);
    expect(diag.originalError).toBe(original);
  });

  it("originalError is preserved for Error instances", () => {
    const original = new Error("network timeout");
    const diag = classifySimulationFailure(original);
    expect(diag.originalError).toBe(original);
  });

  it("affectedFunctions is empty for contract_error kind", () => {
    const diag = classifySimulationFailure("contract panic: overflow");
    expect(diag.affectedFunctions).toEqual([]);
  });

  it("affectedFunctions is empty for network_error kind", () => {
    const diag = classifySimulationFailure("network timeout");
    expect(diag.affectedFunctions).toEqual([]);
  });

  it("affectedFunctions is empty for unknown kind", () => {
    const diag = classifySimulationFailure("");
    expect(diag.affectedFunctions).toEqual([]);
  });

  it("authCredentials is empty when no auth entries provided", () => {
    const diag = classifySimulationFailure("auth required");
    expect(diag.authCredentials).toEqual([]);
  });

  it("authCredentials is empty when auth entries array is empty", () => {
    const diag = classifySimulationFailure("auth required", []);
    expect(diag.authCredentials).toEqual([]);
  });

  it("hint is non-empty for every classification kind", () => {
    const kinds: Array<{ error: unknown }> = [
      { error: "auth required" },
      { error: "expired credential" },
      { error: "contract panic" },
      { error: "network timeout" },
      { error: "" },
    ];
    for (const { error } of kinds) {
      const diag = classifySimulationFailure(error);
      expect(diag.hint.length).toBeGreaterThan(0);
    }
  });

  it("message is non-empty for every classification kind", () => {
    const errors = [
      "auth required",
      "invalid credential",
      "contract panic",
      "network timeout",
      "",
    ];
    for (const error of errors) {
      const diag = classifySimulationFailure(error);
      expect(diag.message.length).toBeGreaterThan(0);
    }
  });

  it("does not throw on null error", () => {
    expect(() => classifySimulationFailure(null)).not.toThrow();
  });

  it("does not throw on arbitrary object error", () => {
    expect(() => classifySimulationFailure({ arbitrary: true, nested: { data: 1 } })).not.toThrow();
  });
});

describe("diagnoseSimulationResult", () => {
  it("returns error for successful simulation", () => {
    const result = diagnoseSimulationResult({ success: true });
    expect(result.status).toBe("error");
    expect(result.error?.message).toMatch(/successful simulation/);
  });

  it("returns INVALID_CONFIG error code for successful simulation", () => {
    const result = diagnoseSimulationResult({ success: true });
    expect(result.status).toBe("error");
    expect(result.error?.code).toBe("INVALID_CONFIG");
  });

  it("returns ok with diagnostic for failed simulation", () => {
    const result = diagnoseSimulationResult({
      success: false,
      error: "auth required",
    });
    expect(result.status).toBe("ok");
    expect(result.data?.kind).toBe("auth_missing");
  });

  it("returns ok for failed simulation with no error message", () => {
    const result = diagnoseSimulationResult({ success: false });
    expect(result.status).toBe("ok");
    expect(result.data?.kind).toBe("unknown");
  });

  it("passes authEntries through to classification", () => {
    const result = diagnoseSimulationResult({
      success: false,
      error: "auth required",
      authEntries: [],
    });
    expect(result.status).toBe("ok");
    expect(result.data?.authCredentials).toEqual([]);
  });

  it("preserves originalError in the diagnostic", () => {
    const result = diagnoseSimulationResult({
      success: false,
      error: "contract panic: assertion failed",
    });
    expect(result.status).toBe("ok");
    expect(result.data?.originalError).toBe("contract panic: assertion failed");
  });

  it("does not throw for any input shape", () => {
    expect(() => diagnoseSimulationResult({ success: false })).not.toThrow();
    expect(() =>
      diagnoseSimulationResult({ success: false, error: undefined }),
    ).not.toThrow();
  });
});
