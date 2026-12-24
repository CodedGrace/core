import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateSnapshotRestoreTarget } from "../soroban/snapshotRestoreValidation";
import { createSorobanServer } from "../shared/serverFactory";
import type { ContractSnapshot } from "../soroban/contractSnapshot";

vi.mock("../shared/serverFactory", () => ({
  createSorobanServer: vi.fn(),
}));

// A valid-looking Soroban contract address (56 chars, starts with C)
const VALID_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const OTHER_CONTRACT_ID = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBSC4";
const RPC_URL = "https://soroban-testnet.stellar.org";

function makeSnapshot(overrides: Partial<ContractSnapshot> = {}): ContractSnapshot {
  return {
    id: "snap-001",
    contractId: VALID_CONTRACT_ID,
    label: "test-snapshot",
    timestamp: new Date().toISOString(),
    state: { executable: "wasm", wasmHash: "deadbeef" },
    ...overrides,
  };
}

function mockServerWithEntries(entries: unknown[]): void {
  const mockServer = {
    getLedgerEntries: vi.fn().mockResolvedValue({ entries }),
  };
  (createSorobanServer as ReturnType<typeof vi.fn>).mockReturnValue(mockServer);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("validateSnapshotRestoreTarget", () => {
  describe("contract ID checks", () => {
    it("returns valid=true when target matches the snapshot contract ID", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot(),
        VALID_CONTRACT_ID,
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.valid).toBe(true);
      expect(result.data.issues).toHaveLength(0);
      expect(result.data.targetContractId).toBe(VALID_CONTRACT_ID);
      expect(result.data.snapshotContractId).toBe(VALID_CONTRACT_ID);
      expect(result.data.contractExistsOnChain).toBe(true);
    });

    it("reports CONTRACT_ID_MISMATCH when target differs from snapshot", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot({ contractId: VALID_CONTRACT_ID }),
        OTHER_CONTRACT_ID,
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.valid).toBe(false);
      const issue = result.data.issues.find((i) => i.code === "CONTRACT_ID_MISMATCH");
      expect(issue).toBeDefined();
      expect(issue?.message).toContain(VALID_CONTRACT_ID);
      expect(issue?.message).toContain(OTHER_CONTRACT_ID);
    });

    it("reports SNAPSHOT_MISSING_ID when snapshot has no contractId", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const snap = makeSnapshot({ contractId: "" as any });
      const result = await validateSnapshotRestoreTarget(RPC_URL, snap, VALID_CONTRACT_ID);

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.valid).toBe(false);
      const issue = result.data.issues.find((i) => i.code === "SNAPSHOT_MISSING_ID");
      expect(issue).toBeDefined();
    });
  });

  describe("network passphrase checks", () => {
    it("reports NETWORK_MISMATCH when passphrase differs from snapshot's recorded network", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const snap = {
        ...makeSnapshot(),
        networkPassphrase: "Test SDF Network ; September 2015",
      } as unknown as ContractSnapshot;

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        snap,
        VALID_CONTRACT_ID,
        { networkPassphrase: "Public Global Stellar Network ; September 2015" },
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.valid).toBe(false);
      const issue = result.data.issues.find((i) => i.code === "NETWORK_MISMATCH");
      expect(issue).toBeDefined();
      expect(issue?.message).toContain("Test SDF Network");
      expect(issue?.message).toContain("Public Global Stellar Network");
    });

    it("does not report NETWORK_MISMATCH when passphrases match", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const passphrase = "Test SDF Network ; September 2015";
      const snap = { ...makeSnapshot(), networkPassphrase: passphrase } as unknown as ContractSnapshot;

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        snap,
        VALID_CONTRACT_ID,
        { networkPassphrase: passphrase },
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      const networkIssue = result.data.issues.find((i) => i.code === "NETWORK_MISMATCH");
      expect(networkIssue).toBeUndefined();
    });

    it("skips network check when snapshot has no recorded passphrase", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot(), // no networkPassphrase field
        VALID_CONTRACT_ID,
        { networkPassphrase: "Public Global Stellar Network ; September 2015" },
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      const networkIssue = result.data.issues.find((i) => i.code === "NETWORK_MISMATCH");
      expect(networkIssue).toBeUndefined();
    });
  });

  describe("snapshot state checks", () => {
    it("reports SNAPSHOT_EMPTY when snapshot state has no keys", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot({ state: {} }),
        VALID_CONTRACT_ID,
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.valid).toBe(false);
      const issue = result.data.issues.find((i) => i.code === "SNAPSHOT_EMPTY");
      expect(issue).toBeDefined();
      expect(issue?.message).toContain("no state data");
    });
  });

  describe("on-chain existence checks", () => {
    it("reports CONTRACT_NOT_FOUND when RPC returns no entries", async () => {
      mockServerWithEntries([]); // empty entries = contract does not exist

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot(),
        VALID_CONTRACT_ID,
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.valid).toBe(false);
      expect(result.data.contractExistsOnChain).toBe(false);
      const issue = result.data.issues.find((i) => i.code === "CONTRACT_NOT_FOUND");
      expect(issue).toBeDefined();
      expect(issue?.message).toContain(VALID_CONTRACT_ID);
    });

    it("does not report CONTRACT_NOT_FOUND when requireContractExists is false", async () => {
      mockServerWithEntries([]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot(),
        VALID_CONTRACT_ID,
        { requireContractExists: false },
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.contractExistsOnChain).toBe(false);
      const issue = result.data.issues.find((i) => i.code === "CONTRACT_NOT_FOUND");
      expect(issue).toBeUndefined();
    });
  });

  describe("RPC failure handling", () => {
    it("returns an error result when getLedgerEntries throws", async () => {
      const mockServer = {
        getLedgerEntries: vi.fn().mockRejectedValue(new Error("connection refused")),
      };
      (createSorobanServer as ReturnType<typeof vi.fn>).mockReturnValue(mockServer);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot(),
        VALID_CONTRACT_ID,
      );

      expect(result.status).toBe("error");
      if (result.status !== "error") return;
      expect(result.error.code).toBe("CONTRACT_READ_FAILED");
      expect(result.error.message).toContain(VALID_CONTRACT_ID);
      expect(result.error.message).toContain("connection refused");
    });
  });

  describe("read-only guarantee", () => {
    it("only calls getLedgerEntries and never submits a transaction", async () => {
      const mockServer = {
        getLedgerEntries: vi.fn().mockResolvedValue({ entries: [{}] }),
        sendTransaction: vi.fn(),
        simulateTransaction: vi.fn(),
        prepareTransaction: vi.fn(),
      };
      (createSorobanServer as ReturnType<typeof vi.fn>).mockReturnValue(mockServer);

      await validateSnapshotRestoreTarget(RPC_URL, makeSnapshot(), VALID_CONTRACT_ID);

      expect(mockServer.getLedgerEntries).toHaveBeenCalledTimes(1);
      expect(mockServer.sendTransaction).not.toHaveBeenCalled();
      expect(mockServer.simulateTransaction).not.toHaveBeenCalled();
      expect(mockServer.prepareTransaction).not.toHaveBeenCalled();
    });
  });

  describe("message field", () => {
    it("includes a success message when valid", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot(),
        VALID_CONTRACT_ID,
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.message).toContain("passed");
      expect(result.data.message).toContain(VALID_CONTRACT_ID);
    });

    it("includes a failure summary with issue count when invalid", async () => {
      mockServerWithEntries([{ someEntry: true }]);

      const result = await validateSnapshotRestoreTarget(
        RPC_URL,
        makeSnapshot({ contractId: VALID_CONTRACT_ID }),
        OTHER_CONTRACT_ID,
      );

      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.data.message).toContain("failed");
      expect(result.data.message).toContain("issue");
    });
  });
});
