import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  withRpcSpan,
  withTransactionSpan,
  recordInstantSpan,
} from "../shared/rpcSpans";
import {
  createOpenTelemetryManager,
  OpenTelemetryManager,
} from "../shared/openTelemetry";

describe("RPC and transaction lifecycle spans (#385)", () => {
  let manager: OpenTelemetryManager;

  beforeEach(() => {
    manager = createOpenTelemetryManager({
      enabled: true,
      serviceName: "sorokit-test",
      serviceVersion: "1.0.0",
      exporter: "memory",
    });
  });

  afterEach(async () => {
    await manager.shutdown();
  });

  // ── 1. withRpcSpan – no-op without manager ─────────────────────────────────

  it("withRpcSpan - no-op without manager: wrapped function still runs and returns its result", async () => {
    const result = await withRpcSpan("test-call", async () => 42);
    expect(result).toBe(42);
  });

  // ── 2. withRpcSpan – records span on success ───────────────────────────────

  it("withRpcSpan - records span on success: name rpc.test-call, status ok, durationMs >= 0", async () => {
    await withRpcSpan(
      "test-call",
      async () => "response",
      { manager, rpcUrl: "https://soroban-testnet.stellar.org/rpc", network: "testnet" },
    );

    const spans = manager.getExportedSpans();
    expect(spans.length).toBe(1);

    const span = spans[0];
    expect(span).toBeDefined();
    expect(span!.name).toBe("rpc.test-call");
    expect(span!.status.code).toBe("ok");
    expect(span!.durationMs).toBeGreaterThanOrEqual(0);
    // host only, no path
    expect(span!.attributes["rpc.url"]).toBe("soroban-testnet.stellar.org");
    expect(span!.attributes["network"]).toBe("testnet");
  });

  // ── 3. withRpcSpan – records error status on failure ──────────────────────

  it("withRpcSpan - records error status on failure: status is error, message not in attributes, error propagates", async () => {
    const sensitiveMessage = "secret token abc123 in payload";

    await expect(
      withRpcSpan(
        "failing-call",
        async () => {
          throw new Error(sensitiveMessage);
        },
        { manager },
      ),
    ).rejects.toThrow(sensitiveMessage);

    const spans = manager.getExportedSpans();
    expect(spans.length).toBe(1);

    const span = spans[0];
    expect(span!.status.code).toBe("error");

    // The error message must NOT appear in any span attribute value (security)
    const attributeValues = Object.values(span!.attributes).map(String);
    expect(attributeValues.some((v) => v.includes(sensitiveMessage))).toBe(false);

    // error.type should be the constructor name, not the message
    expect(span!.attributes["error.type"]).toBe("Error");
  });

  // ── 4. withTransactionSpan – records phase attribute ──────────────────────

  it("withTransactionSpan - records phase attribute: transaction.phase and transaction.id present", async () => {
    const txId = "abc123def456";

    await withTransactionSpan(
      "submit",
      async () => ({ hash: txId }),
      { manager, transactionId: txId, network: "mainnet" },
    );

    const spans = manager.getExportedSpans();
    expect(spans.length).toBe(1);

    const span = spans[0];
    expect(span!.name).toBe("transaction.submit");
    expect(span!.attributes["transaction.phase"]).toBe("submit");
    expect(span!.attributes["transaction.id"]).toBe(txId);
    expect(span!.attributes["network"]).toBe("mainnet");
    expect(span!.status.code).toBe("ok");
  });

  // ── 5. withTransactionSpan – no signing key in attributes ─────────────────

  it("withTransactionSpan - no signing key in attributes: secretKey is not a span attribute key", async () => {
    // Simulate a phase function that internally uses a secret key
    const mockSecretKey = "SCZANGBA5RLMQ4DQLA7MXZEETWZBWCFX5YWVSRDMQQ76LVXECRTW7QN";

    await withTransactionSpan(
      "sign",
      async () => {
        // The secret key is used internally but must never reach the span
        void mockSecretKey;
        return "signed-xdr-payload";
      },
      { manager, contractId: "CABC123" },
    );

    const spans = manager.getExportedSpans();
    expect(spans.length).toBe(1);

    const span = spans[0];
    const attributeKeys = Object.keys(span!.attributes);

    // "secretKey" must not be a span attribute key
    expect(attributeKeys).not.toContain("secretKey");

    // No attribute value should be a Stellar secret key (S + 55 uppercase base32 chars)
    const stellarSecretPattern = /^S[A-Z2-7]{55}$/;
    const attributeValues = Object.values(span!.attributes).map(String);
    expect(attributeValues.some((v) => stellarSecretPattern.test(v))).toBe(false);
  });

  // ── 6. recordInstantSpan – no-op without manager ──────────────────────────

  it("recordInstantSpan - no-op without manager: does not throw", () => {
    expect(() => recordInstantSpan("cache-hit", 5, "ok")).not.toThrow();
  });

  // ── 7. recordInstantSpan – emits span with correct duration ───────────────

  it("recordInstantSpan - emits span with correct duration: durationMs within acceptable range", () => {
    const targetDurationMs = 42;

    recordInstantSpan("cache-hit", targetDurationMs, "ok", {
      manager,
      rpcUrl: "https://horizon.stellar.org",
      network: "mainnet",
    });

    const spans = manager.getExportedSpans();
    expect(spans.length).toBe(1);

    const span = spans[0];
    expect(span!.name).toBe("rpc.cache-hit");
    expect(span!.status.code).toBe("ok");
    // Allow ±5 ms tolerance for timing imprecision
    expect(span!.durationMs).toBeGreaterThanOrEqual(targetDurationMs - 5);
    expect(span!.durationMs).toBeLessThanOrEqual(targetDurationMs + 5);
    // host only
    expect(span!.attributes["rpc.url"]).toBe("horizon.stellar.org");
    expect(span!.attributes["network"]).toBe("mainnet");
  });
});
