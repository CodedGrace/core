import { describe, expect, it } from "vitest";
import { groupRpcErrors, classifyRpcError } from "./rpcErrorGroup";
import { SorokitErrorCode, SorokitErrorCategory } from "./response";
import type { SorokitError } from "./response";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeError(code: string, message = "test error"): SorokitError {
  return {
    code: code as SorokitErrorCode,
    message,
    category: SorokitErrorCategory.UNKNOWN,
  };
}

// ─── groupRpcErrors — empty input ─────────────────────────────────────────────

describe("groupRpcErrors — empty input", () => {
  it("returns empty groups and zeroed counts", () => {
    const { groups, totalErrors, activeGroupCount } = groupRpcErrors([]);
    expect(groups).toHaveLength(0);
    expect(totalErrors).toBe(0);
    expect(activeGroupCount).toBe(0);
  });
});

// ─── groupRpcErrors — category assignment ─────────────────────────────────────

describe("groupRpcErrors — category assignment", () => {
  it("places NETWORK_ERROR in the retry group", () => {
    const { groups } = groupRpcErrors([makeError(SorokitErrorCode.NETWORK_ERROR)]);
    expect(groups[0]!.meta.category).toBe("retry");
    expect(groups[0]!.errors).toHaveLength(1);
  });

  it("places OPERATION_TIMEOUT in the retry group", () => {
    const result = groupRpcErrors([makeError(SorokitErrorCode.OPERATION_TIMEOUT)]);
    expect(result.groups[0]!.meta.category).toBe("retry");
  });

  it("places RATE_LIMITED in the retry group", () => {
    expect(classifyRpcError(SorokitErrorCode.RATE_LIMITED)).toBe("retry");
  });

  it("places INVALID_NETWORK in the reconfigure group", () => {
    expect(classifyRpcError(SorokitErrorCode.INVALID_NETWORK)).toBe("reconfigure");
  });

  it("places INVALID_CONFIG in the reconfigure group", () => {
    expect(classifyRpcError(SorokitErrorCode.INVALID_CONFIG)).toBe("reconfigure");
  });

  it("places CONTRACT_INVOKE_FAILED in the inspect-contract group", () => {
    expect(classifyRpcError(SorokitErrorCode.CONTRACT_INVOKE_FAILED)).toBe("inspect-contract");
  });

  it("places SOROBAN_SIMULATION_FAILED in the inspect-contract group", () => {
    expect(classifyRpcError(SorokitErrorCode.SOROBAN_SIMULATION_FAILED)).toBe("inspect-contract");
  });

  it("places RESOURCE_LIMIT_EXCEEDED in the inspect-contract group", () => {
    expect(classifyRpcError(SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED)).toBe("inspect-contract");
  });

  it("places WALLET_CONNECT_FAILED in the wallet-action group", () => {
    expect(classifyRpcError(SorokitErrorCode.WALLET_CONNECT_FAILED)).toBe("wallet-action");
  });

  it("places WALLET_SIGN_REJECTED in the wallet-action group", () => {
    expect(classifyRpcError(SorokitErrorCode.WALLET_SIGN_REJECTED)).toBe("wallet-action");
  });

  it("places INVALID_ADDRESS in the validation group", () => {
    expect(classifyRpcError(SorokitErrorCode.INVALID_ADDRESS)).toBe("validation");
  });

  it("places TX_BUILD_FAILED in the validation group", () => {
    expect(classifyRpcError(SorokitErrorCode.TX_BUILD_FAILED)).toBe("validation");
  });

  it("places an unknown code in the unknown group", () => {
    expect(classifyRpcError("MY_CUSTOM_ERROR")).toBe("unknown");
  });

  it("heuristic: code starting with WALLET_ → wallet-action", () => {
    expect(classifyRpcError("WALLET_FOO_BAR")).toBe("wallet-action");
  });

  it("heuristic: code starting with CONTRACT_ → inspect-contract", () => {
    expect(classifyRpcError("CONTRACT_CUSTOM")).toBe("inspect-contract");
  });

  it("heuristic: code starting with TX_ → validation", () => {
    expect(classifyRpcError("TX_CUSTOM")).toBe("validation");
  });
});

// ─── groupRpcErrors — multi-error grouping ────────────────────────────────────

describe("groupRpcErrors — multi-error grouping", () => {
  it("groups errors into separate categories", () => {
    const errors = [
      makeError(SorokitErrorCode.NETWORK_ERROR),
      makeError(SorokitErrorCode.INVALID_CONFIG),
      makeError(SorokitErrorCode.CONTRACT_INVOKE_FAILED),
    ];
    const { groups, totalErrors } = groupRpcErrors(errors);
    expect(totalErrors).toBe(3);
    const cats = groups.map((g) => g.meta.category);
    expect(cats).toContain("retry");
    expect(cats).toContain("reconfigure");
    expect(cats).toContain("inspect-contract");
  });

  it("places multiple errors of the same category in one group", () => {
    const errors = [
      makeError(SorokitErrorCode.NETWORK_ERROR),
      makeError(SorokitErrorCode.SERVICE_UNAVAILABLE),
      makeError(SorokitErrorCode.OPERATION_TIMEOUT),
    ];
    const { groups } = groupRpcErrors(errors);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.meta.category).toBe("retry");
    expect(groups[0]!.errors).toHaveLength(3);
  });

  it("omits empty categories from the result", () => {
    const { groups } = groupRpcErrors([makeError(SorokitErrorCode.INVALID_ADDRESS)]);
    const cats = groups.map((g) => g.meta.category);
    expect(cats).not.toContain("retry");
    expect(cats).not.toContain("reconfigure");
    expect(cats).not.toContain("inspect-contract");
  });

  it("preserves error order within a group", () => {
    const e1 = makeError(SorokitErrorCode.NETWORK_ERROR, "first");
    const e2 = makeError(SorokitErrorCode.SERVICE_UNAVAILABLE, "second");
    const { groups } = groupRpcErrors([e1, e2]);
    expect(groups[0]!.errors[0]).toBe(e1);
    expect(groups[0]!.errors[1]).toBe(e2);
  });
});

// ─── groupRpcErrors — category metadata ──────────────────────────────────────

describe("groupRpcErrors — category metadata", () => {
  it("every group has a non-empty label and nextAction", () => {
    const errors = [
      makeError(SorokitErrorCode.NETWORK_ERROR),
      makeError(SorokitErrorCode.INVALID_CONFIG),
      makeError(SorokitErrorCode.CONTRACT_INVOKE_FAILED),
      makeError(SorokitErrorCode.WALLET_CONNECT_FAILED),
      makeError(SorokitErrorCode.INVALID_ADDRESS),
      makeError("MY_UNKNOWN"),
    ];
    const { groups } = groupRpcErrors(errors);
    for (const g of groups) {
      expect(g.meta.label.length, `${g.meta.category} label empty`).toBeGreaterThan(0);
      expect(g.meta.nextAction.length, `${g.meta.category} nextAction empty`).toBeGreaterThan(0);
      expect(g.meta.ariaLabel.length, `${g.meta.category} ariaLabel empty`).toBeGreaterThan(0);
    }
  });

  it("groups are returned in priority order (retry first)", () => {
    const errors = [
      makeError(SorokitErrorCode.INVALID_ADDRESS),
      makeError(SorokitErrorCode.NETWORK_ERROR),
    ];
    const { groups } = groupRpcErrors(errors);
    expect(groups[0]!.meta.category).toBe("retry");
    expect(groups[1]!.meta.category).toBe("validation");
  });

  it("every group starts with expanded=false", () => {
    const { groups } = groupRpcErrors([makeError(SorokitErrorCode.NETWORK_ERROR)]);
    expect(groups[0]!.expanded).toBe(false);
  });
});

// ─── No error hidden ──────────────────────────────────────────────────────────

describe("no error hidden", () => {
  it("totalErrors matches the input length", () => {
    const errors = Array.from({ length: 10 }, (_, i) => makeError(`ERR_${i}`));
    const { totalErrors } = groupRpcErrors(errors);
    expect(totalErrors).toBe(10);
  });

  it("sum of group sizes equals totalErrors", () => {
    const errors = [
      makeError(SorokitErrorCode.NETWORK_ERROR),
      makeError(SorokitErrorCode.WALLET_CONNECT_FAILED),
      makeError("UNKNOWN_FOO"),
      makeError(SorokitErrorCode.CONTRACT_INVOKE_FAILED),
    ];
    const { groups, totalErrors } = groupRpcErrors(errors);
    const sum = groups.reduce((acc, g) => acc + g.errors.length, 0);
    expect(sum).toBe(totalErrors);
  });
});
