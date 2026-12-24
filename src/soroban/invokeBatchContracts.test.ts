import { describe, it, expect, vi } from "vitest";
import { invokeBatchContracts, summarizeBatchContractResults } from "./invokeBatchContracts";
import { BATCH_INVOCATION_LIMIT } from "./types";
import type {
  BatchContractInvocation,
  BatchContractResult,
  BatchContractFailureStage,
} from "./types";

// Mock invokeContract so we can control per-invocation outcomes
const { mockInvokeContract } = vi.hoisted(() => ({
  mockInvokeContract: vi.fn(),
}));

vi.mock("./invokeContract", () => ({
  invokeContract: mockInvokeContract,
}));

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK_CONFIG = {
  networkPassphrase: "Test SDF Network ; September 2015",
  horizonUrl: "https://horizon-testnet.stellar.org",
  rpcUrl: RPC_URL,
  network: "testnet" as const,
};
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const SIGN_FN = async (xdr: string) => xdr;

function makeInvocation(contractId: string, method: string): BatchContractInvocation {
  return { contractId, method, publicKey: "GCFQYP2MMXX2G2PLAQP5ASKP3WBDX6IDXVBOEQOBE7HC3W3N5YX5IGOB" };
}

function makeOkResult(data = "tx-hash") {
  return { status: "ok" as const, data, error: null };
}

function makeErrResult(message: string) {
  return {
    status: "error" as const,
    data: null,
    error: { code: "UNKNOWN", message },
  };
}

describe("invokeBatchContracts", () => {
  it("returns ok with empty results for empty invocations array", async () => {
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, [], SIGN_FN);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(0);
    }
  });

  it("returns error when batch exceeds BATCH_INVOCATION_LIMIT", async () => {
    const tooMany = Array.from({ length: BATCH_INVOCATION_LIMIT + 1 }, (_, i) =>
      makeInvocation(`CONTRACT_${i}`, "method"),
    );
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, tooMany, SIGN_FN);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toMatch(/exceeds the maximum/i);
      expect(result.error.message).toContain(String(BATCH_INVOCATION_LIMIT));
    }
  });

  it("does not call invokeContract when batch size limit is exceeded", async () => {
    mockInvokeContract.mockReset();
    const tooMany = Array.from({ length: BATCH_INVOCATION_LIMIT + 1 }, (_, i) =>
      makeInvocation(`CONTRACT_${i}`, "method"),
    );
    await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, tooMany, SIGN_FN);
    expect(mockInvokeContract).not.toHaveBeenCalled();
  });

  it("returns ok results for all successful invocations", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract.mockResolvedValue(makeOkResult("hash-1"));

    const invocations = [
      makeInvocation("C1", "transfer"),
      makeInvocation("C2", "mint"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(2);
      expect(result.data[0].status).toBe("ok");
      expect(result.data[1].status).toBe("ok");
    }
  });

  it("captures per-invocation failures in mixed success/failure batch", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract
      .mockResolvedValueOnce(makeOkResult("hash-ok"))
      .mockResolvedValueOnce(makeErrResult("insufficient funds"));

    const invocations = [
      makeInvocation("C1", "transfer"),
      makeInvocation("C2", "burn"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data[0].status).toBe("ok");
      expect(result.data[1].status).toBe("error");
      if (result.data[1].status === "error") {
        expect(result.data[1].error.message).toContain("insufficient funds");
      }
    }
  });

  it("preserves contractId and method on each result for correlation", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract.mockResolvedValue(makeOkResult("hash"));

    const invocations = [makeInvocation("CONTRACT_A", "swap")];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data[0].contractId).toBe("CONTRACT_A");
      expect(result.data[0].method).toBe("swap");
    }
  });

  it("returns results in the same order as invocations", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract
      .mockResolvedValueOnce(makeOkResult("first"))
      .mockResolvedValueOnce(makeErrResult("second fails"))
      .mockResolvedValueOnce(makeOkResult("third"));

    const invocations = [
      makeInvocation("C1", "a"),
      makeInvocation("C2", "b"),
      makeInvocation("C3", "c"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data[0].contractId).toBe("C1");
      expect(result.data[1].contractId).toBe("C2");
      expect(result.data[2].contractId).toBe("C3");
    }
  });

  it("accepts a batch exactly at BATCH_INVOCATION_LIMIT", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract.mockResolvedValue(makeOkResult("hash"));

    const exactly = Array.from({ length: BATCH_INVOCATION_LIMIT }, (_, i) =>
      makeInvocation(`C${i}`, "method"),
    );
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, exactly, SIGN_FN);
    expect(result.status).toBe("ok");
  });

  it("BATCH_INVOCATION_LIMIT is a positive integer", () => {
    expect(typeof BATCH_INVOCATION_LIMIT).toBe("number");
    expect(BATCH_INVOCATION_LIMIT).toBeGreaterThan(0);
    expect(Number.isInteger(BATCH_INVOCATION_LIMIT)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Partial-failure semantics (#364)
// ---------------------------------------------------------------------------

function makeSdkErrResult(code: string, message: string) {
  return {
    status: "error" as const,
    data: null,
    error: {
      code,
      message,
      category: "contract",
      recovery: {
        retryable: false,
        action: "Inspect the simulation inputs before retrying.",
      },
      context: {
        operation: "soroban.invokeContract",
        parameters: { contractId: "C2", method: "burn" },
      },
    },
  };
}

describe("batch partial-failure semantics (#364)", () => {
  it("keeps successful results and stages each call-level failure", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract
      .mockResolvedValueOnce(makeOkResult("hash-ok"))
      .mockResolvedValueOnce(makeSdkErrResult("SOROBAN_SIMULATION_FAILED", "simulation reverted"))
      .mockResolvedValueOnce(makeSdkErrResult("WALLET_SIGN_REJECTED", "user rejected"))
      .mockRejectedValueOnce(new Error("unexpected rejection"))
      .mockResolvedValueOnce(makeOkResult("hash-ok-2"));

    const invocations = [
      makeInvocation("C1", "transfer"),
      makeInvocation("C2", "burn"),
      makeInvocation("C3", "mint"),
      makeInvocation("C4", "swap"),
      makeInvocation("C5", "close"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);

    // Partial failure is NOT a batch-level error: successful calls are preserved.
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(5);
      expect(result.data[0].status).toBe("ok");
      expect(result.data[4].status).toBe("ok");
      expect(result.data[1].status).toBe("error");
      expect(result.data[2].status).toBe("error");
      expect(result.data[3].status).toBe("error");

      const simFailure = result.data[1];
      if (simFailure.status === "error") {
        expect(simFailure.error.code).toBe("SOROBAN_SIMULATION_FAILED");
        expect(simFailure.error.stage).toBe("simulate");
        expect(simFailure.error.retryable).toBe(false);
        expect(simFailure.error.recoveryAction).toContain("simulation");
        expect(simFailure.error.context?.parameters).toEqual({ contractId: "C2", method: "burn" });
      }
      const signFailure = result.data[2];
      if (signFailure.status === "error") {
        expect(signFailure.error.stage).toBe("sign");
        expect(signFailure.error.category).toBe("contract");
      }
      const thrownFailure = result.data[3];
      if (thrownFailure.status === "error") {
        expect(thrownFailure.error.stage).toBe("unexpected");
        expect(thrownFailure.error.message).toContain("unexpected rejection");
      }
    }
  });

  it("summarizes mixed outcomes without implying atomicity", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract
      .mockResolvedValueOnce(makeOkResult("hash-ok"))
      .mockResolvedValueOnce(makeSdkErrResult("SOROBAN_SIMULATION_FAILED", "simulation reverted"))
      .mockRejectedValueOnce(new Error("boom"));

    const invocations = [
      makeInvocation("C1", "transfer"),
      makeInvocation("C2", "burn"),
      makeInvocation("C3", "swap"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const summary = summarizeBatchContractResults(result.data);
      expect(summary.total).toBe(3);
      expect(summary.succeeded).toBe(1);
      expect(summary.failed).toBe(2);
      expect(summary.outcome).toBe("partial-failure");
      expect(summary.fullySucceeded).toBe(false);
      // Distinct stages, sorted, deduplicated — no rollback is implied.
      expect(summary.failureStages).toEqual(["simulate", "unexpected"]);
    }
  });

  it("reports a distinct batch-level error code when the batch is rejected up front", async () => {
    mockInvokeContract.mockReset();
    const tooMany = Array.from({ length: BATCH_INVOCATION_LIMIT + 1 }, (_, i) =>
      makeInvocation(`CONTRACT_${i}`, "method"),
    );
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, tooMany, SIGN_FN);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      // Batch-level failure is distinguishable from any call-level code.
      expect(result.error.code).toBe("BATCH_INVOCATION_FAILED");
      expect(result.error.category).toBe("transaction");
      expect(result.error.message).toContain(String(BATCH_INVOCATION_LIMIT));
      expect(result.error.context?.parameters).toEqual({
        batchSize: tooMany.length,
        batchInvocationLimit: BATCH_INVOCATION_LIMIT,
      });
    }
    expect(mockInvokeContract).not.toHaveBeenCalled();
  });

  it("returns ok with all-failed results rather than a batch-level error", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract.mockResolvedValue(makeSdkErrResult("TX_SUBMIT_FAILED", "rpc rejected"));

    const invocations = [
      makeInvocation("C1", "transfer"),
      makeInvocation("C2", "burn"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const summary = summarizeBatchContractResults(result.data);
      expect(summary.outcome).toBe("all-failed");
      expect(summary.failureStages).toEqual(["submit"]);
      expect(result.data.every((r) => r.status === "error")).toBe(true);
    }
  });

  it("captures a thrown invocation as a per-call failure in sequential mode", async () => {
    mockInvokeContract.mockReset();
    mockInvokeContract
      .mockResolvedValueOnce(makeOkResult("hash-ok"))
      .mockImplementationOnce(() => {
        throw new Error("sync blowup");
      })
      .mockResolvedValueOnce(makeOkResult("hash-ok-2"));

    const invocations = [
      makeInvocation("C1", "transfer"),
      makeInvocation("C2", "burn"),
      makeInvocation("C3", "mint"),
    ];
    const result = await invokeBatchContracts(RPC_URL, NETWORK_CONFIG, HORIZON_URL, invocations, SIGN_FN, {
      parallel: false,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(3);
      expect(result.data[1].status).toBe("error");
      if (result.data[1].status === "error") {
        expect(result.data[1].error.stage).toBe("unexpected");
        expect(result.data[1].error.message).toContain("sync blowup");
      }
      const summary = summarizeBatchContractResults(result.data);
      expect(summary.outcome).toBe("partial-failure");
    }
  });
});

describe("summarizeBatchContractResults", () => {
  const okResult: BatchContractResult = {
    status: "ok",
    data: "hash",
    contractId: "C1",
    method: "transfer",
  };
  const errResult = (stage: BatchContractFailureStage): BatchContractResult => ({
    status: "error",
    error: { code: "SOROBAN_SIMULATION_FAILED", message: "simulation reverted", stage },
    contractId: "C2",
    method: "burn",
  });

  it("classifies an empty batch explicitly", () => {
    const summary = summarizeBatchContractResults([]);
    expect(summary).toEqual({
      total: 0,
      succeeded: 0,
      failed: 0,
      outcome: "empty",
      fullySucceeded: false,
      failureStages: [],
    });
  });

  it("classifies a fully successful batch", () => {
    const summary = summarizeBatchContractResults([okResult, okResult]);
    expect(summary.outcome).toBe("all-succeeded");
    expect(summary.fullySucceeded).toBe(true);
    expect(summary.failureStages).toEqual([]);
  });

  it("deduplicates and sorts observed failure stages", () => {
    const summary = summarizeBatchContractResults([
      errResult("submit"),
      errResult("simulate"),
      errResult("submit"),
      okResult,
    ]);
    expect(summary.failureStages).toEqual(["simulate", "submit"]);
    expect(summary.succeeded).toBe(1);
    expect(summary.failed).toBe(3);
  });
});
