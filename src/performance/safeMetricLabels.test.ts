import { describe, expect, it } from "vitest";
import {
  EXCLUDED_LABEL_KEYS,
  REDACTED_LABEL_VALUE,
  buildOperationLabels,
  findUnsafeLabels,
  sanitizeMetricLabels,
} from "./safeMetricLabels";

// ── buildOperationLabels ────────────────────────────────────────────────────

describe("buildOperationLabels", () => {
  it("produces a label set with the four bounded dimensions on success", () => {
    const labels = buildOperationLabels("account.fetch", "mainnet", "success");
    expect(labels).toEqual({ operation: "account.fetch", network: "mainnet", outcome: "success" });
    expect(labels).not.toHaveProperty("error_code");
  });

  it("includes error_code only when outcome is 'error'", () => {
    const labels = buildOperationLabels("transaction.submit", "testnet", "error", "ACCOUNT_NOT_FOUND");
    expect(labels.outcome).toBe("error");
    expect(labels.error_code).toBe("ACCOUNT_NOT_FOUND");
  });

  it("omits error_code when outcome is 'error' but no code is supplied", () => {
    const labels = buildOperationLabels("transaction.submit", "testnet", "error");
    expect(labels).not.toHaveProperty("error_code");
  });

  it("never includes account_id, contract_address, or argument_data", () => {
    const labels = buildOperationLabels("account.fetch", "mainnet", "success") as Record<string, unknown>;
    expect(labels).not.toHaveProperty("account_id");
    expect(labels).not.toHaveProperty("contract_address");
    expect(labels).not.toHaveProperty("args");
  });
});

// ── sanitizeMetricLabels ────────────────────────────────────────────────────

describe("sanitizeMetricLabels", () => {
  it("passes through safe labels unchanged", () => {
    const result = sanitizeMetricLabels({ operation: "account.fetch", network: "testnet", outcome: "success" });
    expect(result).toEqual({ operation: "account.fetch", network: "testnet", outcome: "success" });
  });

  it("replaces every excluded key with the redacted sentinel", () => {
    const unsafe: Record<string, unknown> = {
      operation: "account.fetch",
      account_id: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      contractAddress: "CABC…",
      args: "[amount,100]",
      secret: "S3CR3T",
    };
    const result = sanitizeMetricLabels(unsafe);
    expect(result["operation"]).toBe("account.fetch");
    expect(result["account_id"]).toBe(REDACTED_LABEL_VALUE);
    expect(result["contractAddress"]).toBe(REDACTED_LABEL_VALUE);
    expect(result["args"]).toBe(REDACTED_LABEL_VALUE);
    expect(result["secret"]).toBe(REDACTED_LABEL_VALUE);
  });

  it("truncates values exceeding maxValueLength", () => {
    const longValue = "x".repeat(200);
    const result = sanitizeMetricLabels({ operation: longValue });
    expect(result["operation"]).toHaveLength(64);
  });

  it("respects a custom maxValueLength", () => {
    const result = sanitizeMetricLabels({ operation: "hello-world" }, 5);
    expect(result["operation"]).toBe("hello");
  });

  it("coerces non-string values to strings", () => {
    const result = sanitizeMetricLabels({ retries: 3 });
    expect(result["retries"]).toBe("3");
  });

  it("produces an empty object from an empty input", () => {
    expect(sanitizeMetricLabels({})).toEqual({});
  });
});

// ── findUnsafeLabels ────────────────────────────────────────────────────────

describe("findUnsafeLabels", () => {
  it("returns an empty array for a fully safe label set", () => {
    expect(findUnsafeLabels({ operation: "account.fetch", network: "mainnet" })).toEqual([]);
  });

  it("returns all offending keys when multiple unsafe keys are present", () => {
    const offenders = findUnsafeLabels({
      operation: "account.fetch",
      account_id: "GA5Z…",
      contract_address: "CABC…",
    });
    expect(offenders).toContain("account_id");
    expect(offenders).toContain("contract_address");
    expect(offenders).not.toContain("operation");
  });

  // Checklist: every entry in EXCLUDED_LABEL_KEYS is detected
  it("detects every key in EXCLUDED_LABEL_KEYS", () => {
    for (const key of EXCLUDED_LABEL_KEYS) {
      const offenders = findUnsafeLabels({ [key]: "some-value" });
      expect(offenders, `expected '${key}' to be flagged as unsafe`).toContain(key);
    }
  });
});

// ── Integration: sanitizeMetricLabels removes all unsafe keys ───────────────

describe("sanitizeMetricLabels + findUnsafeLabels integration", () => {
  it("sanitized output passes findUnsafeLabels with no offenders", () => {
    const raw: Record<string, unknown> = {
      operation: "transaction.submit",
      network: "mainnet",
      account_id: "GA5Z…",
      publicKey: "GABC…",
      args: "transfer(100)",
      url: "https://horizon.example.com/accounts/GA5Z/transactions?cursor=now",
    };
    const sanitized = sanitizeMetricLabels(raw);
    expect(findUnsafeLabels(sanitized)).toEqual([]);
  });
});
