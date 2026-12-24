/**
 * Deterministic tests for transaction fee estimate presentation with units,
 * network context, uncertainty, unavailable states, and unusually large values (#344).
 */

import { describe, it, expect } from "vitest";
import {
  DEFAULT_LARGE_FEE_WARNING_STROOPS,
  formatFeeEstimatePresentation,
  formatStroopsToExactXlm,
} from "../transaction/feePresentation";
import { createFeePanel } from "../../examples/transaction-dashboard/fee-panel";
import { SorokitErrorCode } from "../shared/response";

describe("Transaction fee estimate presentation (#344)", () => {
  it("labels both XLM and stroops units, network context, and estimate uncertainty", () => {
    const res = formatFeeEstimatePresentation({
      network: "mainnet",
      kind: "estimate",
      feeStroops: "150",
      minFeeStroops: "100",
      maxFeeStroops: "400",
      congestionLevel: "elevated",
    });

    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    const p = res.data;
    expect(p.available).toBe(true);
    expect(p.kind).toBe("estimate");
    expect(p.kindLabel).toBe("Estimated fee");
    expect(p.networkLabel).toBe("Stellar Mainnet");
    expect(p.stroops).toBe("150");
    expect(p.xlm).toBe("0.0000150");
    expect(p.displayPrimary).toBe(
      "Estimated fee: 0.0000150 XLM (150 stroops) on Stellar Mainnet",
    );
    expect(p.rangeDisplay).toContain("100–400 stroops");
    expect(p.rangeDisplay).toContain("0.0000100–0.0000400 XLM");
    expect(p.uncertainty.level).toBe("moderate");
    expect(p.uncertainty.badge).toMatch(/Estimate/i);
    expect(p.unusuallyLargeWarning).toBeNull();
    expect(p.ariaLabel).toContain("Stellar Mainnet");
    expect(p.devtoolsSummary).toEqual({
      kind: "estimate",
      available: true,
      network: "mainnet",
      networkLabel: "Stellar Mainnet",
      stroops: "150",
      xlm: "0.0000150",
      uncertaintyLevel: "moderate",
      unusuallyLarge: false,
      rangeStroops: { min: "100", max: "400" },
    });
  });

  it("distinguishes final on-chain charges from pre-submission estimates", () => {
    const res = formatFeeEstimatePresentation({
      network: "testnet",
      kind: "final_charge",
      feeStroops: 100,
    });

    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    expect(res.data.kindLabel).toBe("Final fee charged");
    expect(res.data.displayPrimary).toContain("Final fee charged");
    expect(res.data.displayPrimary).toContain("Stellar Testnet");
    expect(res.data.uncertainty.badge).toBe("Finalized");
    expect(res.data.uncertainty.explanation).toMatch(/no longer an estimate/i);
  });

  it("surfaces unavailable estimates explicitly without fabricating 0 stroops", () => {
    const res = formatFeeEstimatePresentation({
      network: "mainnet",
      kind: "estimate",
      feeStroops: null,
      unavailableReason: "Horizon fee_stats endpoint timed out",
    });

    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    expect(res.data.available).toBe(false);
    expect(res.data.stroops).toBeNull();
    expect(res.data.xlm).toBeNull();
    expect(res.data.displayPrimary).toBe(
      "Estimated fee unavailable on Stellar Mainnet",
    );
    expect(res.data.uncertainty.level).toBe("unavailable");
    expect(res.data.uncertainty.explanation).toContain("timed out");
    expect(res.data.devtoolsSummary.available).toBe(false);
  });

  it("handles unusually large values losslessly via BigInt and emits a warning", () => {
    // Value well above Number.MAX_SAFE_INTEGER (9,007,199,254,740,991)
    const hugeStroops = "90071992547409999";
    const res = formatFeeEstimatePresentation({
      network: "mainnet",
      kind: "estimate",
      feeStroops: hugeStroops,
      surgeWarning: true,
    });

    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    expect(res.data.stroops).toBe(hugeStroops);
    expect(res.data.xlm).toBe("9007199254.7409999");
    expect(res.data.uncertainty.level).toBe("high");
    expect(res.data.unusuallyLargeWarning).not.toBeNull();
    expect(res.data.unusuallyLargeWarning).toContain("Unusually large fee");
    expect(res.data.devtoolsSummary.unusuallyLarge).toBe(true);

    // Exact boundary at default 1 XLM threshold
    const atThreshold = formatFeeEstimatePresentation({
      network: "testnet",
      kind: "estimate",
      feeStroops: DEFAULT_LARGE_FEE_WARNING_STROOPS,
    });
    expect(atThreshold.status).toBe("ok");
    if (atThreshold.status === "ok") {
      expect(atThreshold.data.xlm).toBe("1.0000000");
      expect(atThreshold.data.unusuallyLargeWarning).not.toBeNull();
    }
  });

  it("rejects malformed, negative, unsafe-number, or inverted-range inputs (no success fallback)", () => {
    expect(
      formatFeeEstimatePresentation({
        network: "testnet",
        kind: "estimate",
        feeStroops: "-100",
      }).status,
    ).toBe("error");

    expect(
      formatFeeEstimatePresentation({
        network: "testnet",
        kind: "estimate",
        feeStroops: Number.NaN,
      }).status,
    ).toBe("error");

    expect(
      formatFeeEstimatePresentation({
        network: "testnet",
        kind: "estimate",
        feeStroops: Number.MAX_SAFE_INTEGER + 2,
      }).status,
    ).toBe("error");

    const inverted = formatFeeEstimatePresentation({
      network: "testnet",
      kind: "estimate",
      feeStroops: "200",
      minFeeStroops: "500",
      maxFeeStroops: "100",
    });
    expect(inverted.status).toBe("error");
    if (inverted.status === "error") {
      expect(inverted.error.code).toBe(SorokitErrorCode.VALIDATION);
    }
  });

  it("integrates units, network label, and estimate disclaimer into FeePanel snapshots", () => {
    const panel = createFeePanel({ network: "mainnet" });
    const snap = panel.getSnapshot();

    expect(snap.network).toBe("mainnet");
    expect(snap.networkLabel).toBe("Stellar Mainnet");
    expect(snap.estimateDisclaimer).toMatch(/estimate/i);
    expect(snap.selectedFeePresentation.kind).toBe("estimate");
    expect(snap.selectedFeePresentation.displayPrimary).toContain("XLM");
    expect(snap.selectedFeePresentation.displayPrimary).toContain("stroops");
    expect(snap.selectedFeePresentation.displayPrimary).toContain("Stellar Mainnet");
    expect(snap.suggestions[0].label).toContain("Est.");
    expect(snap.suggestions[0].label).toContain("XLM");
    expect(snap.suggestions[0].label).toContain("stroops");
  });

  it("formatStroopsToExactXlm handles zero and exact 7-decimal padding", () => {
    expect(formatStroopsToExactXlm(0n)).toBe("0.0000000");
    expect(formatStroopsToExactXlm(1n)).toBe("0.0000001");
    expect(formatStroopsToExactXlm(10_000_000n)).toBe("1.0000000");
  });
});
