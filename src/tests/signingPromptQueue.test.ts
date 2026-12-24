/**
 * Signing prompt serialization (#279).
 *
 * Wallet extensions and hardware devices show one signing prompt at a time.
 * These tests pin the adapter-boundary queue: concurrent requests are
 * serialized in FIFO order, each caller keeps its own result, queued requests
 * succeed or fail on their own terms, and `"busy"` mode refuses concurrency
 * explicitly instead of letting prompts overwrite one another.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  SigningPromptQueue,
  getSharedSigningPromptQueue,
  resetSharedSigningPromptQueues,
} from "../wallet/adapters/signingPromptQueue";
import { RabetAdapter } from "../wallet/adapters/rabet";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

const PASSPHRASE = "Test SDF Network ; September 2015";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function rabetProvider() {
  return {
    connect: vi.fn().mockResolvedValue({ publicKey: "GACCOUNT" }),
    sign: vi.fn(),
    disconnect: vi.fn().mockResolvedValue(undefined),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("SigningPromptQueue (#279)", () => {
  beforeEach(() => {
    resetSharedSigningPromptQueues();
  });

  it("serializes concurrent prompts in FIFO order without overwriting results", async () => {
    const queue = new SigningPromptQueue();
    const started: string[] = [];
    const gates = [deferred<void>(), deferred<void>(), deferred<void>()];

    const calls = ["first", "second", "third"].map((label, index) =>
      queue.run(label, async () => {
        started.push(label);
        await gates[index].promise;
        return ok(`signed-${label}`);
      }),
    );

    await sleep(0);
    expect(started).toEqual(["first"]);
    expect(queue.getState()).toMatchObject({ activePrompts: 1, queuedRequests: 2 });

    gates[0].resolve(undefined);
    await sleep(0);
    expect(started).toEqual(["first", "second"]);

    gates[1].resolve(undefined);
    await sleep(0);
    expect(started).toEqual(["first", "second", "third"]);

    gates[2].resolve(undefined);
    const results = await Promise.all(calls);

    expect(started).toEqual(["first", "second", "third"]);
    expect(results.map((result) => result.status)).toEqual(["ok", "ok", "ok"]);
    expect(results.map((result) => (result.status === "ok" ? result.data : null)))
      .toEqual(["signed-first", "signed-second", "signed-third"]);
    expect(queue.getState()).toMatchObject({ activePrompts: 0, queuedRequests: 0 });
  });

  it("runs a queued request after the active prompt is rejected", async () => {
    const queue = new SigningPromptQueue();
    const gate = deferred<void>();
    let queuedExecuted = false;

    const active = queue.run("Freighter", async () => {
      await gate.promise;
      return err(SorokitErrorCode.WALLET_SIGN_REJECTED, "User rejected the signature request.");
    });
    const queued = queue.run("Freighter", async () => {
      queuedExecuted = true;
      return ok("queued-signed");
    });

    await sleep(0);
    expect(queuedExecuted).toBe(false);

    gate.resolve(undefined);
    const [activeResult, queuedResult] = await Promise.all([active, queued]);

    expect(activeResult.status).toBe("error");
    expect(queuedExecuted).toBe(true);
    expect(queuedResult).toMatchObject({ status: "ok", data: "queued-signed" });
  });

  it("fails a queued request with OPERATION_TIMEOUT when queueTimeoutMs elapses", async () => {
    const queue = new SigningPromptQueue({ queueTimeoutMs: 5 });
    const gate = deferred<void>();
    let queuedExecuted = false;

    const active = queue.run("Freighter", async () => {
      await gate.promise;
      return ok("active-signed");
    });
    const queued = queue.run("Freighter", async () => {
      queuedExecuted = true;
      return ok("queued-signed");
    });

    const queuedResult = await queued;
    expect(queuedResult.status).toBe("error");
    if (queuedResult.status === "error") {
      expect(queuedResult.error.code).toBe(SorokitErrorCode.OPERATION_TIMEOUT);
    }
    expect(queuedExecuted).toBe(false);

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "active-signed" });
    expect(queue.getState()).toMatchObject({ activePrompts: 0, queuedRequests: 0 });
  });

  it("rejects concurrency with WALLET_SIGN_BUSY in busy mode without prompting the wallet", async () => {
    const queue = new SigningPromptQueue({ mode: "busy" });
    const gate = deferred<void>();
    const execute = vi.fn(async () => {
      await gate.promise;
      return ok("active-signed");
    });

    const active = queue.run("Hana", execute);
    const concurrent = queue.run("Hana", execute);

    const concurrentResult = await concurrent;
    expect(concurrentResult.status).toBe("error");
    if (concurrentResult.status === "error") {
      expect(concurrentResult.error.code).toBe(SorokitErrorCode.WALLET_SIGN_BUSY);
    }
    expect(execute).toHaveBeenCalledTimes(1);

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "active-signed" });

    const after = await queue.run("Hana", () => Promise.resolve(ok("next-signed")));
    expect(after).toMatchObject({ status: "ok", data: "next-signed" });
  });

  it("rejects overflow requests with WALLET_SIGN_BUSY while queued requests still succeed", async () => {
    const queue = new SigningPromptQueue({ maxQueueSize: 1 });
    const gate = deferred<void>();

    const active = queue.run("Lobstr", async () => {
      await gate.promise;
      return ok("active-signed");
    });
    const queued = queue.run("Lobstr", () => Promise.resolve(ok("queued-signed")));
    const overflow = queue.run("Lobstr", () => Promise.resolve(ok("overflow-signed")));

    const overflowResult = await overflow;
    expect(overflowResult.status).toBe("error");
    if (overflowResult.status === "error") {
      expect(overflowResult.error.code).toBe(SorokitErrorCode.WALLET_SIGN_BUSY);
    }

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "active-signed" });
    expect(await queued).toMatchObject({ status: "ok", data: "queued-signed" });
  });

  it("cancels queued requests through AbortSignal without prompting the wallet", async () => {
    const queue = new SigningPromptQueue();
    const gate = deferred<void>();
    const controller = new AbortController();
    let queuedExecuted = false;

    const active = queue.run("xBull", async () => {
      await gate.promise;
      return ok("active-signed");
    });
    const queued = queue.run("xBull", async () => {
      queuedExecuted = true;
      return ok("queued-signed");
    }, { signal: controller.signal });
    const followUp = queue.run("xBull", () => Promise.resolve(ok("follow-up-signed")));

    controller.abort();
    const queuedResult = await queued;
    expect(queuedResult.status).toBe("error");
    if (queuedResult.status === "error") {
      expect(queuedResult.error.code).toBe(SorokitErrorCode.WALLET_SIGN_CANCELLED);
    }
    expect(queuedExecuted).toBe(false);

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "active-signed" });
    expect(await followUp).toMatchObject({ status: "ok", data: "follow-up-signed" });
  });

  it("returns WALLET_SIGN_CANCELLED without executing when the signal is already aborted", async () => {
    const queue = new SigningPromptQueue();
    const controller = new AbortController();
    controller.abort();
    const execute = vi.fn(() => Promise.resolve(ok("signed")));

    const result = await queue.run("Rabet", execute, { signal: controller.signal });

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.WALLET_SIGN_CANCELLED);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("keeps returning the wallet's own result when the signal aborts after the prompt opens", async () => {
    const queue = new SigningPromptQueue();
    const controller = new AbortController();

    const result: SorokitResult<string> = await queue.run("Albedo", async () => {
      controller.abort();
      return ok("wallet-signed");
    }, { signal: controller.signal });

    expect(result).toMatchObject({ status: "ok", data: "wallet-signed" });
  });

  it("cancels every waiting request via cancelQueued", async () => {
    const queue = new SigningPromptQueue();
    const gate = deferred<void>();

    const active = queue.run("Freighter", async () => {
      await gate.promise;
      return ok("active-signed");
    });
    const waiting = [
      queue.run("Freighter", () => Promise.resolve(ok("first-waiter"))),
      queue.run("Freighter", () => Promise.resolve(ok("second-waiter"))),
    ];

    expect(queue.cancelQueued("Signing superseded by a newer transaction.")).toBe(2);
    const cancelled = await Promise.all(waiting);
    for (const result of cancelled) {
      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.error.code).toBe(SorokitErrorCode.WALLET_SIGN_CANCELLED);
      }
    }

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "active-signed" });
  });

  it("contains a throwing execute call as WALLET_SIGN_FAILED and keeps draining", async () => {
    const queue = new SigningPromptQueue();

    const throwing = await queue.run("Rabet", async () => {
      throw new Error("extension IPC crashed");
    });
    expect(throwing.status).toBe("error");
    if (throwing.status === "error") {
      expect(throwing.error.code).toBe(SorokitErrorCode.WALLET_SIGN_FAILED);
    }

    const next = await queue.run("Rabet", () => Promise.resolve(ok("next-signed")));
    expect(next).toMatchObject({ status: "ok", data: "next-signed" });
  });

  it("shares one queue per wallet key across adapter instances and resets on demand", () => {
    const first = getSharedSigningPromptQueue("FREIGHTER", { mode: "busy" });
    const second = getSharedSigningPromptQueue("FREIGHTER", { mode: "queue" });
    const otherWallet = getSharedSigningPromptQueue("RABET");

    expect(second).toBe(first);
    expect(first.mode).toBe("busy");
    expect(otherWallet).not.toBe(first);

    resetSharedSigningPromptQueues();
    expect(getSharedSigningPromptQueue("FREIGHTER")).not.toBe(first);
  });
});

describe("RabetAdapter concurrent signing prompts (#279)", () => {
  beforeEach(() => {
    resetSharedSigningPromptQueues();
  });

  it("serializes concurrent adapter calls so the extension sees one prompt at a time", async () => {
    const native = rabetProvider();
    const gates = [deferred<void>(), deferred<void>()];
    let inFlight = 0;
    let maxInFlight = 0;

    native.sign.mockImplementation(async (xdr: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gates[xdr === "tx-a" ? 0 : 1].promise;
      inFlight--;
      return { xdr: `signed-${xdr}` };
    });

    const adapterA = new RabetAdapter(native);
    const adapterB = new RabetAdapter(native);

    const first = adapterA.signTransaction({ transactionXdr: "tx-a", networkPassphrase: PASSPHRASE });
    const second = adapterB.signTransaction({ transactionXdr: "tx-b", networkPassphrase: PASSPHRASE });

    await sleep(0);
    expect(native.sign).toHaveBeenCalledTimes(1);
    expect(adapterA.getSigningQueueState()).toMatchObject({ activePrompts: 1, queuedRequests: 1 });

    gates[0].resolve(undefined);
    await sleep(0);
    expect(native.sign).toHaveBeenCalledTimes(2);

    gates[1].resolve(undefined);
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(maxInFlight).toBe(1);
    expect(firstResult).toMatchObject({ status: "ok", data: "signed-tx-a" });
    expect(secondResult).toMatchObject({ status: "ok", data: "signed-tx-b" });
    expect(adapterA.getSigningQueueState()).toMatchObject({ activePrompts: 0, queuedRequests: 0 });
  });

  it("answers concurrent calls with WALLET_SIGN_BUSY in busy mode", async () => {
    const native = rabetProvider();
    const gate = deferred<void>();
    native.sign.mockImplementation(async () => {
      await gate.promise;
      return { xdr: "signed-tx-a" };
    });

    const adapter = new RabetAdapter(native, { mode: "busy" });
    const active = adapter.signTransaction({ transactionXdr: "tx-a", networkPassphrase: PASSPHRASE });
    const concurrent = await adapter.signTransaction({ transactionXdr: "tx-b", networkPassphrase: PASSPHRASE });

    expect(concurrent.status).toBe("error");
    if (concurrent.status === "error") {
      expect(concurrent.error.code).toBe(SorokitErrorCode.WALLET_SIGN_BUSY);
    }
    expect(native.sign).toHaveBeenCalledTimes(1);

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "signed-tx-a" });
  });

  it("cancels a queued adapter signing request via input.signal", async () => {
    const native = rabetProvider();
    const gate = deferred<void>();
    native.sign.mockImplementation(async (xdr: string) => {
      if (xdr === "tx-a") {
        await gate.promise;
      }
      return { xdr: `signed-${xdr}` };
    });

    const controller = new AbortController();
    const adapter = new RabetAdapter(native);

    const active = adapter.signTransaction({ transactionXdr: "tx-a", networkPassphrase: PASSPHRASE });
    const queued = adapter.signTransaction({
      transactionXdr: "tx-b",
      networkPassphrase: PASSPHRASE,
      signal: controller.signal,
    });

    controller.abort();
    const queuedResult = await queued;
    expect(queuedResult.status).toBe("error");
    if (queuedResult.status === "error") {
      expect(queuedResult.error.code).toBe(SorokitErrorCode.WALLET_SIGN_CANCELLED);
    }

    gate.resolve(undefined);
    expect(await active).toMatchObject({ status: "ok", data: "signed-tx-a" });
    expect(native.sign).toHaveBeenCalledTimes(1);
  });
});
