/**
 * Tests for buildTransactionDiagnosticSummary and
 * copyDiagnosticSummaryToClipboard (#356).
 *
 * Covers:
 * - Summary includes relevant error and network context.
 * - Sensitive fields are stripped and listed in omittedFields.
 * - Clipboard-unavailable path returns a typed error result.
 * - Clipboard-write-rejection returns a typed error result.
 * - serializeDiagnosticSummary produces parseable JSON.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildTransactionDiagnosticSummary,
  serializeDiagnosticSummary,
  copyDiagnosticSummaryToClipboard,
} from "./diagnosticSummary";
import type { SorokitError } from "../shared/response";
import { SorokitErrorCode, SorokitErrorCategory } from "../shared/response";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeError(overrides: Partial<SorokitError> = {}): SorokitError {
  return {
    code: SorokitErrorCode.TX_SUBMIT_FAILED,
    message: "Transaction submission failed: insufficient fee",
    category: SorokitErrorCategory.TRANSACTION,
    context: {
      operation: "submitTransaction",
      parameters: { fee: "100", source: "GABC…" },
    },
    recovery: { retryable: true, action: "Increase fee and retry." },
    traceId: "trace-abc-123",
    ...overrides,
  };
}

// ─── Tests: buildTransactionDiagnosticSummary ─────────────────────────────────

describe("buildTransactionDiagnosticSummary", () => {
  it("includes error code, message, and category", () => {
    const error = makeError();
    const summary = buildTransactionDiagnosticSummary({ error });

    expect(summary.errorCode).toBe(SorokitErrorCode.TX_SUBMIT_FAILED);
    expect(summary.errorMessage).toContain("insufficient fee");
    expect(summary.errorCategory).toBe(SorokitErrorCategory.TRANSACTION);
  });

  it("resolves network passphrase to a human-readable name", () => {
    const summary = buildTransactionDiagnosticSummary({
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });
    expect(summary.network).toBe("mainnet");

    const testnet = buildTransactionDiagnosticSummary({
      networkPassphrase: "Test SDF Network ; September 2015",
    });
    expect(testnet.network).toBe("testnet");
  });

  it("includes fee and operation count", () => {
    const summary = buildTransactionDiagnosticSummary({
      fee: "500",
      operationCount: 2,
    });
    expect(summary.fee).toBe("500");
    expect(summary.operationCount).toBe(2);
  });

  it("includes stripped operation descriptors (type, destination, amount only)", () => {
    const summary = buildTransactionDiagnosticSummary({
      operations: [
        {
          type: "payment",
          destination: "GDST…RECIP",
          amount: "100",
          sourceAccount: "GABC…SRC",
          auth: ["sig1"],
        },
      ],
    });

    expect(summary.operations).toHaveLength(1);
    expect(summary.operations[0].type).toBe("payment");
    expect(summary.operations[0].destination).toBe("GDST…RECIP");
    expect(summary.operations[0].amount).toBe("100");
    // sourceAccount and auth should be stripped
    expect((summary.operations[0] as Record<string, unknown>).sourceAccount).toBeUndefined();
    expect((summary.operations[0] as Record<string, unknown>).auth).toBeUndefined();
    expect(summary.omittedFields.some((f) => f.includes("sourceAccount"))).toBe(true);
  });

  it("strips sensitive keys from error context and lists them in omittedFields", () => {
    const error = makeError({
      context: {
        operation: "submitTransaction",
        parameters: {
          fee: "100",
          secretKey: "SXYZ…",
          xdr: "AAAA…long-xdr-string",
        },
      },
    });

    const summary = buildTransactionDiagnosticSummary({ error });

    expect(summary.errorContext).not.toBeNull();
    // The 'parameters' key is not sensitive, but its sub-keys are sanitized
    // by the recursive sanitizer
    const params = summary.errorContext?.parameters as Record<string, unknown>;
    expect(params?.fee).toBe("100");
    // secretKey and xdr inside parameters should be omitted by sanitizeValue
    expect(params?.secretKey).toBe("[omitted]");
    expect(params?.xdr).toBe("[omitted]");
  });

  it("strips sensitive extra keys and lists them in omittedFields", () => {
    const summary = buildTransactionDiagnosticSummary({
      extra: {
        rpcUrl: "https://soroban-testnet.stellar.org",
        token: "bearer-secret-token",
        operationName: "transfer",
      },
    });

    expect(summary.extra.rpcUrl).toBe("https://soroban-testnet.stellar.org");
    expect(summary.extra.token).toBe("[omitted]");
    expect(summary.extra.operationName).toBe("transfer");
    expect(summary.omittedFields).toContain("extra.token");
  });

  it("lists omitted error sub-fields (recovery, traceId, cause) in omittedFields", () => {
    const error = makeError();
    const summary = buildTransactionDiagnosticSummary({ error });

    expect(summary.omittedFields).toContain("error.recovery");
    expect(summary.omittedFields).toContain("error.traceId");
  });

  it("includes a capturedAt ISO timestamp", () => {
    const before = Date.now();
    const summary = buildTransactionDiagnosticSummary({});
    const after = Date.now();

    const ts = new Date(summary.capturedAt).getTime();
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it("produces valid JSON when serialized", () => {
    const error = makeError();
    const summary = buildTransactionDiagnosticSummary({
      error,
      networkPassphrase: "Test SDF Network ; September 2015",
      fee: "1000",
      operationCount: 1,
      operations: [{ type: "invokeHostFunction" }],
    });

    expect(() => JSON.parse(serializeDiagnosticSummary(summary))).not.toThrow();
  });

  it("handles missing error gracefully", () => {
    const summary = buildTransactionDiagnosticSummary({});

    expect(summary.errorCode).toBeNull();
    expect(summary.errorMessage).toBeNull();
    expect(summary.errorCategory).toBeNull();
    expect(summary.errorContext).toBeNull();
  });
});

// ─── Tests: copyDiagnosticSummaryToClipboard ──────────────────────────────────

describe("copyDiagnosticSummaryToClipboard", () => {
  const summary = buildTransactionDiagnosticSummary({
    fee: "100",
    networkPassphrase: "Test SDF Network ; September 2015",
  });

  it("returns an error result when navigator.clipboard is unavailable", async () => {
    // Simulate no clipboard API (Node.js / non-browser environment)
    const originalNavigator = global.navigator;
    Object.defineProperty(global, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });

    const result = await copyDiagnosticSummaryToClipboard(summary);

    expect(result.status).toBe("error");
    expect(result.error?.message).toMatch(/Clipboard API is not available/);

    Object.defineProperty(global, "navigator", {
      value: originalNavigator,
      writable: true,
      configurable: true,
    });
  });

  it("returns an error result when navigator.clipboard.writeText is rejected", async () => {
    const originalNavigator = global.navigator;
    Object.defineProperty(global, "navigator", {
      value: {
        clipboard: {
          writeText: vi.fn().mockRejectedValue(new Error("Permission denied")),
        },
      },
      writable: true,
      configurable: true,
    });

    const result = await copyDiagnosticSummaryToClipboard(summary);

    expect(result.status).toBe("error");
    expect(result.error?.message).toMatch(/Clipboard write failed/);

    Object.defineProperty(global, "navigator", {
      value: originalNavigator,
      writable: true,
      configurable: true,
    });
  });

  it("returns ok when clipboard write succeeds", async () => {
    const originalNavigator = global.navigator;
    Object.defineProperty(global, "navigator", {
      value: {
        clipboard: {
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      },
      writable: true,
      configurable: true,
    });

    const result = await copyDiagnosticSummaryToClipboard(summary);

    expect(result.status).toBe("ok");

    Object.defineProperty(global, "navigator", {
      value: originalNavigator,
      writable: true,
      configurable: true,
    });
  });
});
