/**
 * Tests for the redactable diagnostics export helpers (#346).
 */

import { describe, it, expect } from "vitest";
import {
  extractExportFields,
  applyRedactions,
  serializeForExport,
  hasSensitiveFields,
} from "../examples/react-wallet-connect/src/DiagnosticsExport";
import type { DiagnosticsReport } from "../src/shared/diagnostics";

// ─── Shared fixture ───────────────────────────────────────────────────────────

const minimalReport: DiagnosticsReport = {
  status: "healthy" as const,
  version: "1.0.0",
  network: "testnet" as const,
  timestamp: "2024-01-01T00:00:00Z",
  checks: [],
  issues: [],
  recommendations: [],
  summary: { healthy: 0, degraded: 0, unavailable: 0, skipped: 0 },
};

// ─── extractExportFields ─────────────────────────────────────────────────────

describe("extractExportFields", () => {
  it("includes a version field", () => {
    const fields = extractExportFields(minimalReport);
    const field = fields.find((f) => f.key === "version");
    expect(field).toBeDefined();
    expect(field?.value).toBe("1.0.0");
  });

  it("includes a timestamp field", () => {
    const fields = extractExportFields(minimalReport);
    const field = fields.find((f) => f.key === "timestamp");
    expect(field).toBeDefined();
    expect(field?.value).toBe("2024-01-01T00:00:00Z");
  });

  it("includes a status field", () => {
    const fields = extractExportFields(minimalReport);
    const field = fields.find((f) => f.key === "status");
    expect(field).toBeDefined();
    expect(field?.value).toBe("healthy");
  });

  it("includes a per-check field for each check in the report", () => {
    const reportWithCheck: DiagnosticsReport = {
      ...minimalReport,
      checks: [
        {
          id: "horizon",
          name: "Horizon connectivity",
          status: "healthy",
          message: "Horizon is reachable.",
          latencyMs: 42,
          issues: [],
          recommendations: [],
        },
      ],
    };
    const fields = extractExportFields(reportWithCheck);
    const field = fields.find((f) => f.key === "check.horizon");
    expect(field).toBeDefined();
    expect(field?.label).toBe("Horizon connectivity (healthy)");
    expect(field?.value).toBe("Horizon is reachable.");
  });

  it("includes an issues field", () => {
    const fields = extractExportFields(minimalReport);
    const field = fields.find((f) => f.key === "issues");
    expect(field).toBeDefined();
    expect(field?.value).toBe("none");
  });

  it("joins multiple issues with a semicolon", () => {
    const reportWithIssues: DiagnosticsReport = {
      ...minimalReport,
      issues: ["issue one", "issue two"],
    };
    const fields = extractExportFields(reportWithIssues);
    const field = fields.find((f) => f.key === "issues");
    expect(field?.value).toBe("issue one; issue two");
  });
});

// ─── applyRedactions ─────────────────────────────────────────────────────────

describe("applyRedactions", () => {
  it("replaces value with [REDACTED] for fields with redacted: true", () => {
    const fields = [
      {
        key: "version",
        label: "SDK Version",
        value: "1.0.0",
        isSensitive: false,
        redacted: true,
      },
    ];
    const result = applyRedactions(fields);
    expect(result[0].value).toBe("[REDACTED]");
  });

  it("leaves value unchanged for fields with redacted: false", () => {
    const fields = [
      {
        key: "version",
        label: "SDK Version",
        value: "1.0.0",
        isSensitive: false,
        redacted: false,
      },
    ];
    const result = applyRedactions(fields);
    expect(result[0].value).toBe("1.0.0");
  });

  it("does not mutate the original array", () => {
    const fields = [
      {
        key: "status",
        label: "Status",
        value: "healthy",
        isSensitive: false,
        redacted: true,
      },
    ];
    applyRedactions(fields);
    expect(fields[0].value).toBe("healthy");
  });
});

// ─── serializeForExport ───────────────────────────────────────────────────────

describe("serializeForExport", () => {
  it("returns a JSON string", () => {
    const fields = extractExportFields(minimalReport);
    const result = serializeForExport(fields);
    expect(typeof result).toBe("string");
    expect(() => JSON.parse(result)).not.toThrow();
  });

  it("does NOT include fields that were redacted (key absent from parsed JSON)", () => {
    const fields = [
      {
        key: "version",
        label: "SDK Version",
        value: "1.0.0",
        isSensitive: false,
        redacted: true,
      },
      {
        key: "status",
        label: "Status",
        value: "healthy",
        isSensitive: false,
        redacted: false,
      },
    ];
    const result = JSON.parse(serializeForExport(fields));
    expect(result).not.toHaveProperty("version");
  });

  it("DOES include fields that were not redacted", () => {
    const fields = [
      {
        key: "version",
        label: "SDK Version",
        value: "1.0.0",
        isSensitive: false,
        redacted: false,
      },
      {
        key: "status",
        label: "Status",
        value: "healthy",
        isSensitive: false,
        redacted: true,
      },
    ];
    const result = JSON.parse(serializeForExport(fields));
    expect(result).toHaveProperty("version", "1.0.0");
  });

  it("throws when a non-redacted field value contains a secret-like word", () => {
    const fields = [
      {
        key: "token",
        label: "Token",
        value: "secretkey123",
        isSensitive: true,
        redacted: false, // not redacted — should trigger the guard
      },
    ];
    expect(() => serializeForExport(fields)).toThrow();
  });
});

// ─── hasSensitiveFields ───────────────────────────────────────────────────────

describe("hasSensitiveFields", () => {
  it("returns false when no field is sensitive", () => {
    const fields = extractExportFields(minimalReport);
    expect(hasSensitiveFields(fields)).toBe(false);
  });

  it("returns true when at least one field has isSensitive: true", () => {
    const fields = [
      {
        key: "version",
        label: "SDK Version",
        value: "1.0.0",
        isSensitive: false,
        redacted: false,
      },
      {
        key: "token",
        label: "Token",
        value: "some-secret-value",
        isSensitive: true,
        redacted: false,
      },
    ];
    expect(hasSensitiveFields(fields)).toBe(true);
  });
});
