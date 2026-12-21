/**
 * Resource footprint comparison tests (#360).
 *
 * Fixtures are representative Soroban simulation resource reports (CPU
 * instructions, ledger bytes and entries, fee in stroops). All cases are
 * offline and deterministic.
 */
import { describe, expect, it } from "vitest";
import { SorokitErrorCode } from "../shared/response";
import {
  compareResourceFootprints,
  footprintFromSimulation,
} from "./resourceFootprintComparison";
import type { ResourceFootprintSample } from "./resourceFootprintComparison";
import type { SimulateTransactionResult } from "./types";

const CONTRACT_ID = "CCONTRACT";

function sample(
  label: string,
  overrides: Partial<ResourceFootprintSample["resourceUsage"]> = {},
  extra: Partial<ResourceFootprintSample> = {},
): ResourceFootprintSample {
  return {
    label,
    resourceUsage: {
      instructions: "1000000",
      readBytes: 4096,
      writeBytes: 512,
      readLedgerEntries: 4,
      writeLedgerEntries: 1,
      ...overrides,
    },
    fee: "10000",
    context: { contractId: CONTRACT_ID, ledger: 5000, network: "testnet" },
    ...extra,
  };
}

describe("compareResourceFootprints", () => {
  it("computes signed per-metric deltas with units and source labels", () => {
    const result = compareResourceFootprints(
      sample("before-refactor"),
      sample("after-refactor", {
        instructions: "1200000",
        writeBytes: 256,
        writeLedgerEntries: 2,
      }),
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const data = result.data;
      expect(data.before).toEqual({
        label: "before-refactor",
        contractId: CONTRACT_ID,
        ledger: 5000,
        network: "testnet",
      });
      expect(data.after.label).toBe("after-refactor");

      const byKey = new Map(data.metrics.map((metric) => [metric.key, metric]));
      expect(byKey.get("instructions")).toMatchObject({
        unit: "cpu-instructions",
        status: "measured",
        before: "1000000",
        after: "1200000",
        delta: "200000",
        deltaPercent: "20",
      });
      expect(byKey.get("readBytes")).toMatchObject({
        unit: "bytes",
        before: "4096",
        after: "4096",
        delta: "0",
        deltaPercent: "0",
      });
      expect(byKey.get("writeBytes")).toMatchObject({
        unit: "bytes",
        delta: "-256",
        deltaPercent: "-50",
      });
      expect(byKey.get("writeLedgerEntries")).toMatchObject({
        unit: "ledger-entries",
        delta: "1",
      });
      expect(byKey.get("fee")).toMatchObject({
        unit: "stroops",
        before: "10000",
        after: "10000",
        delta: "0",
      });

      expect(data.increased).toEqual(["instructions", "writeLedgerEntries"]);
      expect(data.decreased).toEqual(["writeBytes"]);
      expect(data.resourceUseIncreased).toBe(true);
      expect(data.missingMeasurements).toEqual([]);
    }
  });

  it("reports metrics with a zero baseline without a percentage", () => {
    const result = compareResourceFootprints(
      sample("before", { writeLedgerEntries: 0 }),
      sample("after", { writeLedgerEntries: 3 }),
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const metric = result.data.metrics.find(
        (entry) => entry.key === "writeLedgerEntries",
      );
      expect(metric).toMatchObject({ before: "0", after: "3", delta: "3" });
      expect(metric?.deltaPercent).toBeUndefined();
    }
  });

  it("handles missing measurements explicitly instead of defaulting them", () => {
    const result = compareResourceFootprints(
      sample("before", { readBytes: undefined, writeBytes: undefined }),
      sample("after", { instructions: undefined }),
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const byKey = new Map(
        result.data.metrics.map((metric) => [metric.key, metric]),
      );
      expect(byKey.get("readBytes")).toMatchObject({ status: "missing" });
      expect(byKey.get("writeBytes")).toMatchObject({ status: "missing" });
      expect(byKey.get("instructions")).toMatchObject({
        status: "missing-after",
      });
      expect(result.data.missingMeasurements).toEqual([
        "instructions",
        "readBytes",
        "writeBytes",
      ]);
      // Still-measured metrics keep their deltas.
      expect(byKey.get("readLedgerEntries")).toMatchObject({
        status: "measured",
        delta: "0",
      });
    }
  });

  it("reports a metric measured only on the before side", () => {
    const result = compareResourceFootprints(
      sample("before"),
      sample("after", { readLedgerEntries: undefined }),
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const metric = result.data.metrics.find(
        (entry) => entry.key === "readLedgerEntries",
      );
      expect(metric).toMatchObject({ status: "missing-after" });
      expect(result.data.missingMeasurements).toContain("readLedgerEntries");
    }
  });

  it("is deterministic for the same inputs", () => {
    const before = sample("before");
    const after = sample("after", { instructions: "1500000" });
    const first = compareResourceFootprints(before, after);
    const second = compareResourceFootprints(before, after);
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    if (first.status === "ok" && second.status === "ok") {
      expect(JSON.stringify(second.data)).toBe(JSON.stringify(first.data));
    }
  });

  it("does not flag resource growth when only the fee changes", () => {
    const result = compareResourceFootprints(
      sample("before"),
      sample("after", {}, { fee: "20000" }),
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.increased).toEqual(["fee"]);
      expect(result.data.resourceUseIncreased).toBe(false);
    }
  });

  it("rejects footprints captured for different contracts", () => {
    const result = compareResourceFootprints(
      sample("before"),
      sample("after", {}, {
        context: { contractId: "COTHERCONTRACT", network: "testnet" },
      }),
    );
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain("different contracts");
      expect(result.error.message).toContain("COTHERCONTRACT");
    }
  });

  it("rejects malformed samples instead of comparing them", () => {
    const result = compareResourceFootprints(
      { label: "" } as unknown as ResourceFootprintSample,
      sample("after"),
    );
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain("label");
    }
  });
});

describe("footprintFromSimulation", () => {
  const okSim: SimulateTransactionResult = {
    fee: "10000",
    success: true,
    resourceUsage: {
      instructions: "1000000",
      readBytes: 4096,
      writeBytes: 512,
      readLedgerEntries: 4,
      writeLedgerEntries: 1,
    },
  };

  it("builds a labeled sample with ledger and network context", () => {
    const result = footprintFromSimulation("baseline", okSim, {
      contractId: CONTRACT_ID,
      ledger: 5000,
      network: "testnet",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.label).toBe("baseline");
      expect(result.data.fee).toBe("10000");
      expect(result.data.context).toEqual({
        contractId: CONTRACT_ID,
        ledger: 5000,
        network: "testnet",
      });
    }
  });

  it("rejects a failed simulation with its error message", () => {
    const result = footprintFromSimulation("after", {
      ...okSim,
      success: false,
      error: "host exhausted budget",
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.SOROBAN_SIMULATION_FAILED);
      expect(result.error.message).toContain("failed simulation");
      expect(result.error.message).toContain("host exhausted budget");
    }
  });

  it("rejects a successful simulation that reported no resource usage", () => {
    const { resourceUsage: _omit, ...withoutUsage } = okSim;
    const result = footprintFromSimulation("after", withoutUsage);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toContain("no resource usage");
    }
  });

  it("rejects an empty sample label", () => {
    const result = footprintFromSimulation("  ", okSim);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toContain("label");
    }
  });
});
