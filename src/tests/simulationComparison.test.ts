/**
 * Tests for compareSimulationEndpoints (#377).
 *
 * Verifies:
 *   - Empty endpoints array returns an empty report with no mismatches.
 *   - Single endpoint returns a report with no mismatches.
 *   - Two endpoints with identical results return no mismatches.
 *   - Two endpoints with different fee values return a mismatch for "fee".
 *   - One endpoint failing (status "error") sets anyFailed=true and surfaces a mismatch.
 *   - Disclaimer is always present and contains "not a security".
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { SorokitErrorCode, ok, err } from "../shared/response";
import type { SimulateTransactionResult } from "../soroban/types";

const { mockSimulateTransaction } = vi.hoisted(() => ({
  mockSimulateTransaction: vi.fn(),
}));

vi.mock("../soroban/simulateTransaction", () => ({
  simulateTransaction: mockSimulateTransaction,
}));

import { compareSimulationEndpoints } from "../soroban/simulationComparison";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const TX_XDR = "AAAAAQAAAA==";

function makeSuccessResult(fee: string): ReturnType<typeof ok<SimulateTransactionResult>> {
  return ok<SimulateTransactionResult>({
    success: true,
    fee,
    resourceUsage: {
      instructions: "1000",
      readBytes: 100,
      writeBytes: 50,
      readLedgerEntries: 2,
      writeLedgerEntries: 1,
    },
    feeBreakdown: {
      minResourceFee: fee,
      total: fee,
    },
  });
}

function makeErrorResult(message = "RPC connection refused") {
  return err<SimulateTransactionResult>(
    SorokitErrorCode.TX_SIMULATE_FAILED,
    message,
  );
}

beforeEach(() => {
  mockSimulateTransaction.mockReset();
});

describe("compareSimulationEndpoints (#377)", () => {
  describe("empty endpoints", () => {
    it("returns an empty report with no mismatches and allSucceeded=true", async () => {
      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, []);

      expect(report.endpointResults).toHaveLength(0);
      expect(report.mismatches).toHaveLength(0);
      expect(report.allSucceeded).toBe(true);
      expect(report.anyFailed).toBe(false);
      expect(report.transactionXdr).toBe(TX_XDR);
      expect(report.networkPassphrase).toBe(NETWORK_PASSPHRASE);
      expect(mockSimulateTransaction).not.toHaveBeenCalled();
    });
  });

  describe("single endpoint", () => {
    it("returns a report with one result and no mismatches", async () => {
      mockSimulateTransaction.mockResolvedValueOnce(makeSuccessResult("200"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
      ]);

      expect(report.endpointResults).toHaveLength(1);
      expect(report.endpointResults[0].label).toBe("Provider A");
      expect(report.endpointResults[0].url).toBe("https://rpc-a.example.com");
      expect(report.mismatches).toHaveLength(0);
      expect(report.allSucceeded).toBe(true);
      expect(report.anyFailed).toBe(false);
    });
  });

  describe("two endpoints — identical results", () => {
    it("returns no mismatches when both providers agree", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("300"))
        .mockResolvedValueOnce(makeSuccessResult("300"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      expect(report.mismatches).toHaveLength(0);
      expect(report.allSucceeded).toBe(true);
      expect(report.anyFailed).toBe(false);
    });
  });

  describe("two endpoints — different fee values", () => {
    it("detects a mismatch on the 'fee' field", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("200"))
        .mockResolvedValueOnce(makeSuccessResult("350"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      const feeMismatch = report.mismatches.find((m) => m.field === "fee");
      expect(feeMismatch).toBeDefined();
      expect(feeMismatch?.values["Provider A"]).toBe("200");
      expect(feeMismatch?.values["Provider B"]).toBe("350");
    });

    it("also detects mismatch on feeBreakdown.minResourceFee", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("200"))
        .mockResolvedValueOnce(makeSuccessResult("350"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      const breakdownMismatch = report.mismatches.find(
        (m) => m.field === "feeBreakdown.minResourceFee",
      );
      expect(breakdownMismatch).toBeDefined();
    });
  });

  describe("partial failure — one endpoint fails", () => {
    it("sets anyFailed=true when one endpoint returns an error result", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("200"))
        .mockResolvedValueOnce(makeErrorResult("connection refused"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      expect(report.anyFailed).toBe(true);
      expect(report.allSucceeded).toBe(false);
    });

    it("sets allSucceeded=false when one endpoint fails", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeErrorResult())
        .mockResolvedValueOnce(makeSuccessResult("200"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      expect(report.anyFailed).toBe(true);
      expect(report.allSucceeded).toBe(false);
    });

    it("surfaces the failed endpoint in endpointResults", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("200"))
        .mockResolvedValueOnce(makeErrorResult("timeout"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      const failedResult = report.endpointResults.find((r) => r.label === "Provider B");
      expect(failedResult?.result.status).toBe("error");
      if (failedResult?.result.status === "error") {
        expect(failedResult.result.error.message).toContain("timeout");
      }
    });

    it("detects a mismatch in status between success and error endpoints", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("200"))
        .mockResolvedValueOnce(makeErrorResult("network error"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      expect(report.mismatches.length).toBeGreaterThan(0);
      const statusMismatch = report.mismatches.find((m) => m.field === "status");
      expect(statusMismatch).toBeDefined();
    });
  });

  describe("unexpected promise rejection from endpoint", () => {
    it("wraps rejection in a structured error result, never swallows it", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("200"))
        .mockRejectedValueOnce(new Error("socket hang up"));

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
        { label: "Provider B", url: "https://rpc-b.example.com" },
      ]);

      expect(report.anyFailed).toBe(true);
      const failedResult = report.endpointResults.find((r) => r.label === "Provider B");
      expect(failedResult?.result.status).toBe("error");
      if (failedResult?.result.status === "error") {
        expect(failedResult.result.error.message).toContain("socket hang up");
      }
    });
  });

  describe("disclaimer", () => {
    it("is always present in the report", async () => {
      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, []);
      expect(report.disclaimer).toBeTruthy();
    });

    it("contains 'not a security' or 'not a security or correctness guarantee'", async () => {
      mockSimulateTransaction.mockResolvedValueOnce(makeSuccessResult("200"));
      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
      ]);
      expect(report.disclaimer.toLowerCase()).toContain("not a security");
    });

    it("is consistent across different invocations", async () => {
      const reportA = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, []);

      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("100"))
        .mockResolvedValueOnce(makeSuccessResult("200"));
      const reportB = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "X", url: "https://rpc-x.example.com" },
        { label: "Y", url: "https://rpc-y.example.com" },
      ]);

      expect(reportA.disclaimer).toBe(reportB.disclaimer);
    });
  });

  describe("report structure", () => {
    it("preserves endpoint order in endpointResults", async () => {
      mockSimulateTransaction
        .mockResolvedValueOnce(makeSuccessResult("100"))
        .mockResolvedValueOnce(makeSuccessResult("100"))
        .mockResolvedValueOnce(makeSuccessResult("100"));

      const endpoints = [
        { label: "First", url: "https://first.example.com" },
        { label: "Second", url: "https://second.example.com" },
        { label: "Third", url: "https://third.example.com" },
      ];

      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, endpoints);

      expect(report.endpointResults[0].label).toBe("First");
      expect(report.endpointResults[1].label).toBe("Second");
      expect(report.endpointResults[2].label).toBe("Third");
    });

    it("includes transactionXdr and networkPassphrase in the report", async () => {
      mockSimulateTransaction.mockResolvedValueOnce(makeSuccessResult("200"));
      const report = await compareSimulationEndpoints(TX_XDR, NETWORK_PASSPHRASE, [
        { label: "Provider A", url: "https://rpc-a.example.com" },
      ]);
      expect(report.transactionXdr).toBe(TX_XDR);
      expect(report.networkPassphrase).toBe(NETWORK_PASSPHRASE);
    });
  });
});
