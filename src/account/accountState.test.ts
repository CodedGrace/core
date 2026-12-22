import { describe, it, expect } from "vitest";
import { classifyAccountState, accountStateLabel } from "./accountState";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { AccountInfo } from "./types";

function makeAccount(balances: AccountInfo["balances"] = []): AccountInfo {
  return {
    publicKey: "GABC",
    displayAddress: "GABC...WXYZ",
    sequence: "1",
    subentryCount: 0,
    balances,
  };
}

const nativeBalance = {
  assetType: "native" as const,
  assetCode: "XLM",
  assetIssuer: null,
  balance: "100.0000000",
  balanceFloat: 100,
};

const usdcBalance = {
  assetType: "credit_alphanum4" as const,
  assetCode: "USDC",
  assetIssuer: "GISSUER",
  balance: "50.0000000",
  balanceFloat: 50,
};

describe("classifyAccountState", () => {
  it("returns 'loading' for null", () => {
    expect(classifyAccountState(null)).toBe("loading");
  });

  it("returns 'loading' for undefined", () => {
    expect(classifyAccountState(undefined)).toBe("loading");
  });

  it("returns 'not_found' for ACCOUNT_NOT_FOUND error", () => {
    const result = err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "Account not found: GABC");
    expect(classifyAccountState(result)).toBe("not_found");
  });

  it("returns 'error' for other fetch errors", () => {
    const result = err(SorokitErrorCode.ACCOUNT_FETCH_FAILED, "Network error");
    expect(classifyAccountState(result)).toBe("error");
  });

  it("returns 'empty' for account with only native XLM balance", () => {
    const result = ok(makeAccount([nativeBalance]));
    expect(classifyAccountState(result)).toBe("empty");
  });

  it("returns 'empty' for account with no balances at all", () => {
    const result = ok(makeAccount([]));
    expect(classifyAccountState(result)).toBe("empty");
  });

  it("returns 'ready' for account with at least one non-native asset", () => {
    const result = ok(makeAccount([nativeBalance, usdcBalance]));
    expect(classifyAccountState(result)).toBe("ready");
  });

  it("returns 'ready' for account with only non-native assets (no XLM)", () => {
    const result = ok(makeAccount([usdcBalance]));
    expect(classifyAccountState(result)).toBe("ready");
  });
});

describe("accountStateLabel", () => {
  it("returns a non-empty string for every state", () => {
    const states = ["loading", "not_found", "error", "empty", "ready"] as const;
    for (const state of states) {
      const label = accountStateLabel(state);
      expect(typeof label).toBe("string");
      expect(label.length).toBeGreaterThan(0);
    }
  });

  it("distinguishes empty from error in label text", () => {
    expect(accountStateLabel("empty")).not.toBe(accountStateLabel("error"));
  });

  it("distinguishes not_found from error in label text", () => {
    expect(accountStateLabel("not_found")).not.toBe(accountStateLabel("error"));
  });
});
