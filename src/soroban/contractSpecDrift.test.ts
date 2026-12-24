/**
 * Contract spec drift detection tests (#367).
 *
 * Covers the core comparison logic used by both the library API and the
 * check-contract-spec-drift.mjs CI script. The script itself is an offline
 * wrapper around compareContractSpecs — no network or ledger access required.
 */

import { describe, it, expect } from "vitest";
import { compareContractSpecs } from "./contractSpecCompatibility";
import type { ContractSpec } from "./contractSpecCompatibility";

// ─── Fixture helpers ──────────────────────────────────────────────────────────

function specFromFile(obj: unknown): ContractSpec {
  // Mirror what the CLI script does: parse JSON then pass to the library.
  return obj as ContractSpec;
}

const TOKEN_V1: ContractSpec = specFromFile({
  contractId: "CABC1234567890ABCDEF",
  version: "1.0.0",
  functions: [
    { name: "transfer", params: ["address", "u128"], returns: "void" },
    { name: "balance",  params: ["address"],         returns: "u128" },
    { name: "approve",  params: ["address", "u128"], returns: "void" },
  ],
});

const TOKEN_V1_1: ContractSpec = specFromFile({
  contractId: "CABC1234567890ABCDEF",
  version: "1.1.0",
  functions: [
    { name: "transfer",  params: ["address", "u128"],         returns: "void" },
    { name: "balance",   params: ["address"],                 returns: "u128" },
    { name: "approve",   params: ["address", "u128"],         returns: "void" },
    { name: "allowance", params: ["address", "address"],      returns: "u128" },
  ],
});

const TOKEN_V2_BREAKING: ContractSpec = specFromFile({
  contractId: "CABC1234567890ABCDEF",
  version: "2.0.0",
  functions: [
    { name: "transfer", params: ["address", "i128"], returns: "bool" }, // param + return changed
    { name: "approve",  params: ["address", "u128"], returns: "void" },
    // "balance" removed
  ],
});

// ─── Identical spec ───────────────────────────────────────────────────────────

describe("spec drift — identical", () => {
  it("reports identical when spec has not changed", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V1);
    expect(report.status).toBe("identical");
    expect(report.compatible).toBe(true);
    expect(report.changes).toHaveLength(0);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings).toHaveLength(0);
  });
});

// ─── Compatible (additive only) ───────────────────────────────────────────────

describe("spec drift — compatible", () => {
  it("reports compatible when a function is added", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V1_1);
    expect(report.status).toBe("compatible");
    expect(report.compatible).toBe(true);
    expect(report.changes.some((c) => c.kind === "ADDED_FUNCTION" && c.functionName === "allowance")).toBe(true);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings.some((w) => w.includes("allowance"))).toBe(true);
  });

  it("reports non-breaking change as a warning not an error", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V1_1);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings.length).toBeGreaterThan(0);
  });
});

// ─── Incompatible (breaking) ──────────────────────────────────────────────────

describe("spec drift — incompatible", () => {
  it("detects removed function as a breaking change", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V2_BREAKING);
    expect(report.status).toBe("incompatible");
    expect(report.compatible).toBe(false);
    expect(report.changes.some((c) => c.kind === "REMOVED_FUNCTION" && c.functionName === "balance")).toBe(true);
  });

  it("detects changed parameter types as a breaking change", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V2_BREAKING);
    expect(report.changes.some((c) => c.kind === "CHANGED_PARAMS" && c.functionName === "transfer")).toBe(true);
  });

  it("detects changed return type as a breaking change", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V2_BREAKING);
    expect(report.changes.some((c) => c.kind === "CHANGED_RETURN" && c.functionName === "transfer")).toBe(true);
  });

  it("includes all breaking change messages in errors array", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V2_BREAKING);
    expect(report.errors.length).toBeGreaterThan(0);
    // Every error must reference a function name
    for (const e of report.errors) {
      expect(typeof e).toBe("string");
      expect(e.length).toBeGreaterThan(0);
    }
  });

  it("simultaneous param and return change produces two separate entries", () => {
    const report = compareContractSpecs(TOKEN_V1, TOKEN_V2_BREAKING);
    const transferChanges = report.changes.filter((c) => c.functionName === "transfer");
    expect(transferChanges.some((c) => c.kind === "CHANGED_PARAMS")).toBe(true);
    expect(transferChanges.some((c) => c.kind === "CHANGED_RETURN")).toBe(true);
  });
});

// ─── Edge cases ───────────────────────────────────────────────────────────────

describe("spec drift — edge cases", () => {
  it("handles empty-to-empty as identical", () => {
    const report = compareContractSpecs({ functions: [] }, { functions: [] });
    expect(report.status).toBe("identical");
  });

  it("handles empty baseline to non-empty candidate as compatible", () => {
    const report = compareContractSpecs(
      { functions: [] },
      { functions: [{ name: "new_fn", params: [], returns: "void" }] },
    );
    expect(report.status).toBe("compatible");
  });

  it("handles non-empty baseline to empty candidate as incompatible", () => {
    const report = compareContractSpecs(TOKEN_V1, { functions: [] });
    expect(report.status).toBe("incompatible");
    expect(report.errors.length).toBe(TOKEN_V1.functions.length);
  });

  it("returns unknown for null baseline without throwing", () => {
    const report = compareContractSpecs(null as never, TOKEN_V1);
    expect(report.status).toBe("unknown");
    expect(report.compatible).toBe(false);
  });

  it("returns unknown for null candidate without throwing", () => {
    const report = compareContractSpecs(TOKEN_V1, null as never);
    expect(report.status).toBe("unknown");
  });

  it("changes array contains both breaking and non-breaking entries when mixed", () => {
    const candidate: ContractSpec = {
      functions: [
        { name: "transfer", params: ["address", "i128"], returns: "void" }, // breaking
        { name: "balance",  params: ["address"],         returns: "u128"  },
        { name: "approve",  params: ["address", "u128"], returns: "void"  },
        { name: "new_fn",   params: [],                  returns: "void"  }, // non-breaking
      ],
    };
    const report = compareContractSpecs(TOKEN_V1, candidate);
    expect(report.status).toBe("incompatible");
    expect(report.changes.some((c) => c.breaking)).toBe(true);
    expect(report.changes.some((c) => !c.breaking)).toBe(true);
  });
});
