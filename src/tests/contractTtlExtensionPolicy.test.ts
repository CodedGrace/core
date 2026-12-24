/**
 * Deterministic tests for contract data TTL extension policy and fee checks (#375).
 *
 * Uses mocked RPC/Horizon providers — no live network calls are made.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  evaluateTtlExtensionPolicy,
  evaluateTtlExtensionFee,
} from "../soroban/contractDataTtl";
import type { SimulateTransactionResult } from "../soroban/types";
import { SorokitErrorCode } from "../shared/response";
import { summarizeSimulationDiagnostics } from "../soroban/simulationDiagnostics";

const {
  mockGetLedgerEntries,
  mockLoadAccount,
  mockSimulateTransaction,
  mockIsSimulationSuccess,
  mockIsSimulationError,
} = vi.hoisted(() => ({
  mockGetLedgerEntries: vi.fn(),
  mockLoadAccount: vi.fn(),
  mockSimulateTransaction: vi.fn(),
  mockIsSimulationSuccess: vi.fn(),
  mockIsSimulationError: vi.fn(),
}));

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: vi.fn().mockImplementation(() => ({
        getLedgerEntries: mockGetLedgerEntries,
        simulateTransaction: mockSimulateTransaction,
      })),
      Api: {
        ...actual.rpc.Api,
        isSimulationError: mockIsSimulationError,
        isSimulationSuccess: mockIsSimulationSuccess,
      },
    },
    Horizon: {
      ...actual.Horizon,
      Server: vi.fn().mockImplementation(() => ({
        loadAccount: mockLoadAccount,
      })),
    },
  };
});

import {
  calculateStorageRent,
  renewContractStorage,
} from "../soroban/storageExpiration";
import { simulateTransaction } from "../soroban/simulateTransaction";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const PUBLIC_KEY = "GCFQYP2MMXX2G2PLAQP5ASKP3WBDX6IDXVBOEQOBE7HC3W3N5YX5IGOB";
const CONTRACT_KEY_XDR_B64 =
  "AAAABgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAB";
const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const PASSPHRASE = "Test SDF Network ; September 2015";

describe("evaluateTtlExtensionPolicy (#375)", () => {
  const basePolicy = {
    renewThresholdLedgers: 10_000,
    extendToLedgers: 100_000,
  };

  it("returns action 'none' when live entry has remaining TTL above threshold", () => {
    const res = evaluateTtlExtensionPolicy(50_000, 65_000, basePolicy);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.action).toBe("none");
      expect(res.data.ttlState).toBe("present");
      expect(res.data.remainingLedgers).toBe(15_000);
      expect(res.data.requiresSimulation).toBe(false);
      expect(res.data.recommendedExtendTo).toBeUndefined();
    }
  });

  it("returns action 'extend' with requiresSimulation=true when remaining TTL is at or below threshold", () => {
    // Boundary: remainingLedgers === renewThresholdLedgers (10_000)
    const res = evaluateTtlExtensionPolicy(50_000, 60_000, {
      ...basePolicy,
      durability: "instance",
    });
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.action).toBe("extend");
      expect(res.data.ttlState).toBe("present");
      expect(res.data.durability).toBe("instance");
      expect(res.data.remainingLedgers).toBe(10_000);
      expect(res.data.recommendedExtendTo).toBe(100_000);
      expect(res.data.requiresSimulation).toBe(true);
    }
  });

  it("returns action 'restore_required' for expired persistent or instance entries (including boundary ledger)", () => {
    const persistentExpired = evaluateTtlExtensionPolicy(50_000, 50_000, {
      ...basePolicy,
      durability: "persistent",
    });
    expect(persistentExpired.status).toBe("ok");
    if (persistentExpired.status === "ok") {
      expect(persistentExpired.data.action).toBe("restore_required");
      expect(persistentExpired.data.ttlState).toBe("expired");
      expect(persistentExpired.data.remainingLedgers).toBe(0);
      expect(persistentExpired.data.requiresSimulation).toBe(true);
      expect(persistentExpired.data.reason).toMatch(/RestoreFootprint/i);
    }

    const instanceExpired = evaluateTtlExtensionPolicy(50_000, 49_000, {
      ...basePolicy,
      durability: "instance",
    });
    expect(instanceExpired.status).toBe("ok");
    if (instanceExpired.status === "ok") {
      expect(instanceExpired.data.action).toBe("restore_required");
    }
  });

  it("returns action 'unavailable' for expired temporary entries (cannot be restored)", () => {
    const res = evaluateTtlExtensionPolicy(50_000, 49_500, {
      ...basePolicy,
      durability: "temporary",
    });
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.action).toBe("unavailable");
      expect(res.data.ttlState).toBe("expired");
      expect(res.data.durability).toBe("temporary");
      expect(res.data.requiresSimulation).toBe(false);
    }
  });

  it("returns action 'unavailable' when entry is missing from RPC", () => {
    const res = evaluateTtlExtensionPolicy(50_000, undefined, basePolicy);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.action).toBe("unavailable");
      expect(res.data.ttlState).toBe("missing");
      expect(res.data.liveUntilLedgerSeq).toBeUndefined();
      expect(res.data.remainingLedgers).toBeUndefined();
      expect(res.data.requiresSimulation).toBe(false);
    }
  });

  it("rejects invalid ledger or policy inputs explicitly instead of falling back", () => {
    const negLedger = evaluateTtlExtensionPolicy(-1, 100, basePolicy);
    expect(negLedger.status).toBe("error");
    if (negLedger.status === "error") {
      expect(negLedger.error.code).toBe(SorokitErrorCode.VALIDATION);
    }

    const negLiveUntil = evaluateTtlExtensionPolicy(100, -5, basePolicy);
    expect(negLiveUntil.status).toBe("error");

    const negThreshold = evaluateTtlExtensionPolicy(100, 200, {
      renewThresholdLedgers: -10,
      extendToLedgers: 1000,
    });
    expect(negThreshold.status).toBe("error");

    const zeroExtend = evaluateTtlExtensionPolicy(100, 200, {
      renewThresholdLedgers: 50,
      extendToLedgers: 0,
    });
    expect(zeroExtend.status).toBe("error");
  });
});

describe("evaluateTtlExtensionFee (#375)", () => {
  const okSim: SimulateTransactionResult = {
    success: true,
    fee: "250000",
    feeBreakdown: {
      minResourceFee: "250000",
      total: "250100",
    },
  };

  it("approves simulated fee within maxFeeStroops budget using exact BigInt comparison", () => {
    const res = evaluateTtlExtensionFee(okSim, "250100");
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.approved).toBe(true);
      expect(res.data.minResourceFee).toBe("250000");
      expect(res.data.totalFee).toBe("250100");
      expect(res.data.maxFeeStroops).toBe("250100");
    }
  });

  it("rejects approval (approved=false) when simulated fee exceeds maxFeeStroops", () => {
    const res = evaluateTtlExtensionFee(okSim, 250_000n);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.approved).toBe(false);
      expect(res.data.reason).toMatch(/exceeds maxFeeStroops/i);
    }
  });

  it("approves with advisory note when no maxFeeStroops ceiling is set", () => {
    const res = evaluateTtlExtensionFee(okSim);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.data.approved).toBe(true);
      expect(res.data.maxFeeStroops).toBeUndefined();
    }
  });

  it("returns SOROBAN_SIMULATION_FAILED error for a failed simulation (no success fallback)", () => {
    const failedSim: SimulateTransactionResult = {
      success: false,
      fee: "0",
      error: "HostError: archived entry requires RestoreFootprint",
    };
    const res = evaluateTtlExtensionFee(failedSim, 1_000_000n);
    expect(res.status).toBe("error");
    expect(res.data).toBeNull();
    if (res.status === "error") {
      expect(res.error.code).toBe(SorokitErrorCode.SOROBAN_SIMULATION_FAILED);
    }
  });

  it("returns VALIDATION error for negative or malformed fee ceilings", () => {
    expect(evaluateTtlExtensionFee(okSim, -1n).status).toBe("error");
    expect(evaluateTtlExtensionFee(okSim, "12.5").status).toBe("error");
    expect(
      evaluateTtlExtensionFee({ success: true, fee: "not-a-number" }).status,
    ).toBe("error");
  });
});

describe("End-to-end mocked TTL inspection -> build -> simulate -> fee check workflow (#375)", () => {
  beforeEach(() => {
    mockGetLedgerEntries.mockReset();
    mockLoadAccount.mockReset();
    mockSimulateTransaction.mockReset();
    mockIsSimulationError.mockReset();
    mockIsSimulationError.mockReturnValue(false);
    mockIsSimulationSuccess.mockReset();
    mockIsSimulationSuccess.mockReturnValue(true);
  });

  it("inspects TTL, decides to extend, builds ExtendFootprintTTL, simulates, and approves fee", async () => {
    mockGetLedgerEntries.mockResolvedValue({
      latestLedger: 50_000,
      entries: [
        {
          liveUntilLedgerSeq: 52_000,
          key: { toXDR: () => CONTRACT_KEY_XDR_B64 },
        },
      ],
    });
    mockLoadAccount.mockResolvedValue({
      accountId: () => PUBLIC_KEY,
      sequence: "42",
      sequenceNumber: () => "42",
      incrementSequenceNumber: vi.fn(),
    });
    mockSimulateTransaction.mockResolvedValue({
      id: "sim-1",
      latestLedger: 50_000,
      minResourceFee: "180000",
      cost: { cpuInsns: "10000", memBytes: "4096" },
      transactionData: {
        resources: () => ({
          instructions: () => "10000",
          readBytes: () => 512,
          writeBytes: () => 256,
          footprint: () => ({ readOnly: [1], readWrite: [] }),
        }),
      },
      results: [],
    });

    const rent = await calculateStorageRent([CONTRACT_ID], {
      rpcUrl: RPC_URL,
      networkPassphrase: PASSPHRASE,
    });
    expect(rent.status).toBe("ok");
    if (rent.status === "error") return;

    const entry = rent.data.entries[0];
    expect(entry).toBeDefined();
    if (!entry) return;

    const decision = evaluateTtlExtensionPolicy(
      rent.data.ledgerSequence,
      entry.liveUntilLedgerSeq,
      {
        renewThresholdLedgers: 10_000,
        extendToLedgers: 100_000,
        durability: "instance",
      },
    );
    expect(decision.status).toBe("ok");
    if (decision.status === "error") return;
    expect(decision.data.action).toBe("extend");

    const built = await renewContractStorage(
      CONTRACT_ID,
      decision.data.recommendedExtendTo!,
      {
        rpcUrl: RPC_URL,
        networkPassphrase: PASSPHRASE,
        horizonUrl: HORIZON_URL,
        publicKey: PUBLIC_KEY,
      },
    );
    expect(built.status).toBe("ok");
    if (built.status === "error") return;

    const sim = await simulateTransaction(
      RPC_URL,
      PASSPHRASE,
      built.data.operationXdr,
    );
    expect(sim.status).toBe("ok");
    if (sim.status === "error") return;

    const diag = summarizeSimulationDiagnostics(sim.data);
    expect(diag.success).toBe(true);
    expect(diag.fees.minResourceFee).toBe("180000");

    const feeDecision = evaluateTtlExtensionFee(sim.data, 500_000n);
    expect(feeDecision.status).toBe("ok");
    if (feeDecision.status === "ok") {
      expect(feeDecision.data.approved).toBe(true);
    }
  });

  it("documentation covers inspection vs extension, simulation/fees, expired/unavailable handling, and audit disclaimer", () => {
    const docPath = path.resolve(
      __dirname,
      "../../docs/contract-ttl-extension-policy.md",
    );
    const content = fs.readFileSync(docPath, "utf8");

    expect(content).toMatch(/Inspection vs\. Extension/i);
    expect(content).toMatch(/Simulation and Fee Estimation/i);
    expect(content).toMatch(/Expired and Unavailable Ledger Entries/i);
    expect(content).toMatch(/RestoreFootprint/);
    expect(content).toMatch(/do \*\*not\*\* replace contract-level authorization|audit review/i);
  });
});
