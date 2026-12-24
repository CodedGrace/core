/**
 * Deterministic tests for propagating cancellation from server request handlers
 * to RPC and Horizon work (#382).
 *
 * Uses mocked server providers — no real network calls are made.
 */

import { EventEmitter } from "node:events";
import { Keypair, TransactionBuilder, Operation, Asset, Account, BASE_FEE } from "@stellar/stellar-sdk";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSorokitClient } from "../client/createSorokitClient";
import { createInMemoryCache } from "../shared/cache";
import { retryWithBackoff } from "../shared/utils";
import { runWithTimeout, isOperationTimeoutError } from "../shared/timeout";
import {
  createRequestCancellation,
  runCancellableContractRead,
  runCancellableSimulation,
} from "../../examples/next-serverless/src/requestCancellation";
import type {
  NodeAbortableRequest,
  NodeAbortableResponse,
} from "../../examples/next-serverless/src/requestCancellation";

const { mockCreateHorizonServer, mockCreateSorobanServer } = vi.hoisted(() => ({
  mockCreateHorizonServer: vi.fn(),
  mockCreateSorobanServer: vi.fn(),
}));

vi.mock("../shared/serverFactory", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../shared/serverFactory")>();
  return {
    ...actual,
    createHorizonServer: mockCreateHorizonServer,
    createSorobanServer: mockCreateSorobanServer,
  };
});

const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const CONTRACT_ID =
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

function makeSampleUnsignedXdr(publicKey: string): string {
  const account = new Account(publicKey, "100");
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({
        destination: publicKey,
        asset: Asset.native(),
        amount: "1",
      }),
    )
    .setTimeout(30)
    .build();
  return tx.toXDR();
}

function hangUntilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) {
      reject(
        (signal as { reason?: unknown }).reason ??
          Object.assign(new Error("The operation was aborted"), {
            name: "AbortError",
          }),
      );
      return;
    }
    const guardTimer = setTimeout(() => {
      reject(new Error("Test guard timeout — signal was never aborted"));
    }, 5_000);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(guardTimer);
        reject(
          (signal as { reason?: unknown }).reason ??
            Object.assign(new Error("The operation was aborted"), {
              name: "AbortError",
            }),
        );
      },
      { once: true },
    );
  });
}

describe("Server request cancellation propagation (#382)", () => {
  let publicKey: string;

  beforeEach(() => {
    publicKey = Keypair.random().publicKey();
    mockCreateHorizonServer.mockReset();
    mockCreateSorobanServer.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("propagates HTTP client disconnect to soroban.simulate and never returns a success fallback", async () => {
    const observedSignals: (AbortSignal | undefined)[] = [];
    mockCreateSorobanServer.mockImplementation(
      (_url: string, opts?: { signal?: AbortSignal }) => {
        observedSignals.push(opts?.signal);
        return {
          simulateTransaction: () => hangUntilAborted(opts?.signal),
        };
      },
    );

    const created = createSorokitClient({ network: "testnet" });
    expect(created.status).toBe("ok");
    if (created.status === "error") return;

    const req = new EventEmitter() as EventEmitter & NodeAbortableRequest;
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
    }) as EventEmitter & NodeAbortableResponse;

    const xdr = makeSampleUnsignedXdr(publicKey);
    const pending = runCancellableSimulation(created.data, xdr, { req, res });

    // Simulate HTTP client disconnect while simulation is in flight.
    setTimeout(() => req.emit("aborted"), 15);

    const outcome = await pending;

    expect(outcome.cancelled).toBe(true);
    expect(outcome.statusCode).toBe(499);
    expect(outcome.result.status).toBe("error");
    expect(outcome.result.data).toBeNull();
    if (outcome.result.status === "error") {
      expect(outcome.result.error.code).not.toBe("OPERATION_TIMEOUT");
      expect(outcome.result.error.cause).toBeInstanceOf(Error);
    }

    // Cancellation reached the underlying RPC provider.
    expect(observedSignals).toHaveLength(1);
    expect(observedSignals[0]?.aborted).toBe(true);

    // Deterministic cleanup detached all Node HTTP listeners.
    expect(req.listenerCount("aborted")).toBe(0);
    expect(res.listenerCount("close")).toBe(0);
  });

  it("propagates Web Request.signal cancellation to soroban.read and preserves original abort cause", async () => {
    const rpcSignals: (AbortSignal | undefined)[] = [];
    const horizonSignals: (AbortSignal | undefined)[] = [];

    mockCreateHorizonServer.mockImplementation(
      (_url: string, opts?: { signal?: AbortSignal }) => {
        horizonSignals.push(opts?.signal);
        return {
          loadAccount: async () => new Account(publicKey, "10"),
        };
      },
    );
    mockCreateSorobanServer.mockImplementation(
      (_url: string, opts?: { signal?: AbortSignal }) => {
        rpcSignals.push(opts?.signal);
        return {
          simulateTransaction: () => hangUntilAborted(opts?.signal),
        };
      },
    );

    const created = createSorokitClient({ network: "testnet" });
    expect(created.status).toBe("ok");
    if (created.status === "error") return;

    const requestAbort = new AbortController();
    const customReason = Object.assign(new Error("client_socket_gone"), {
      name: "AbortError",
    });

    const pending = runCancellableContractRead(
      created.data,
      {
        contractId: CONTRACT_ID,
        publicKey,
        method: "balance",
        args: [],
      },
      { signal: requestAbort.signal },
    );

    setTimeout(() => requestAbort.abort(customReason), 15);

    const outcome = await pending;

    expect(outcome.cancelled).toBe(true);
    expect(outcome.statusCode).toBe(499);
    expect(outcome.result.status).toBe("error");
    expect(outcome.result.data).toBeNull();
    if (outcome.result.status === "error") {
      expect(outcome.result.error.cause).toBe(customReason);
    }

    expect(horizonSignals[0]).toBeDefined();
    expect(rpcSignals[0]?.aborted).toBe(true);
  });

  it("short-circuits pre-aborted reads without hitting cache or RPC (no success fallback)", async () => {
    const cache = createInMemoryCache();
    const created = createSorokitClient({ network: "testnet", cache });
    expect(created.status).toBe("ok");
    if (created.status === "error") return;

    const controller = new AbortController();
    controller.abort(new Error("already disconnected"));

    const result = await created.data.soroban.read(
      {
        contractId: CONTRACT_ID,
        publicKey,
        method: "balance",
        args: [],
        cache,
      },
      { signal: controller.signal },
    );

    expect(result.status).toBe("error");
    expect(result.data).toBeNull();
    expect(mockCreateHorizonServer).not.toHaveBeenCalled();
    expect(mockCreateSorobanServer).not.toHaveBeenCalled();
  });

  it("propagates cancellation to account.getAccountsBatch and does not return partial ok() fallback", async () => {
    const key1 = Keypair.random().publicKey();
    const key2 = Keypair.random().publicKey();
    const controller = new AbortController();
    let calls = 0;

    mockCreateHorizonServer.mockImplementation(
      (_url: string, opts?: { signal?: AbortSignal }) => ({
        loadAccount: async () => {
          calls += 1;
          if (calls === 1) {
            // Abort after the first chunk finishes before the second chunk starts.
            controller.abort(new Error("disconnect between chunks"));
            return {
              sequence: "1",
              subentry_count: 0,
              balances: [{ asset_type: "native", balance: "10.0000000" }],
            };
          }
          return hangUntilAborted(opts?.signal);
        },
      }),
    );

    const created = createSorokitClient({ network: "testnet" });
    expect(created.status).toBe("ok");
    if (created.status === "error") return;

    const result = await created.data.account.getAccountsBatch([key1, key2], {
      signal: controller.signal,
      concurrency: 1,
    });

    expect(result.status).toBe("error");
    expect(result.data).toBeNull();
    // Second chunk was never started after cancellation.
    expect(calls).toBe(1);
  });

  it("stops retryWithBackoff immediately when aborted instead of retrying", async () => {
    const controller = new AbortController();
    const fn = vi.fn().mockImplementation(async () => {
      controller.abort(new Error("client disconnected"));
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });

    await expect(
      retryWithBackoff(fn, {
        maxAttempts: 5,
        initialDelayMs: 50,
        signal: controller.signal,
      }),
    ).rejects.toThrow("aborted");

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("distinguishes server timeout (504) from client disconnect (499) and cleans up deterministically", async () => {
    vi.useFakeTimers();
    const req = new EventEmitter() as EventEmitter & NodeAbortableRequest;
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
    }) as EventEmitter & NodeAbortableResponse;
    const onCancel = vi.fn();

    const handle = createRequestCancellation(
      { req, res },
      { timeoutMs: 200, onCancel },
    );

    expect(req.listenerCount("aborted")).toBe(1);
    expect(res.listenerCount("close")).toBe(1);
    expect(handle.signal.aborted).toBe(false);

    vi.advanceTimersByTime(201);

    expect(handle.signal.aborted).toBe(true);
    expect(handle.reason).toBe("timeout");
    expect(onCancel).toHaveBeenCalledWith("timeout");

    handle.cleanup();
    // Cleanup is idempotent and removes every registered listener.
    handle.cleanup();
    expect(req.listenerCount("aborted")).toBe(0);
    expect(res.listenerCount("close")).toBe(0);
  });

  it("does not abort when Node response closes normally after writableEnded is true", () => {
    const req = new EventEmitter() as EventEmitter & NodeAbortableRequest;
    const res = Object.assign(new EventEmitter(), {
      writableEnded: true,
    }) as EventEmitter & NodeAbortableResponse;

    const handle = createRequestCancellation({ req, res });
    res.emit("close");

    expect(handle.signal.aborted).toBe(false);
    expect(handle.reason).toBeNull();
    handle.cleanup();
    expect(req.listenerCount("aborted")).toBe(0);
    expect(res.listenerCount("close")).toBe(0);
  });

  it("runWithTimeout detaches external AbortSignal listeners deterministically on completion", async () => {
    const external = new AbortController();
    const removeSpy = vi.spyOn(external.signal, "removeEventListener");

    const value = await runWithTimeout(
      5_000,
      async (signal) => {
        expect(signal?.aborted).toBe(false);
        return "ok";
      },
      external.signal,
    );

    expect(value).toBe("ok");
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });

  it("runWithTimeout preserves external abort error instead of converting to OperationTimeoutError", async () => {
    const external = new AbortController();
    const externalErr = Object.assign(new Error("client_cancelled"), {
      name: "AbortError",
    });

    const promise = runWithTimeout(
      5_000,
      (signal) => hangUntilAborted(signal),
      external.signal,
    );

    external.abort(externalErr);

    await expect(promise).rejects.toBe(externalErr);
    try {
      await promise;
    } catch (caught) {
      expect(isOperationTimeoutError(caught)).toBe(false);
    }
  });
});
