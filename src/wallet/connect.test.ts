import { describe, expect, it, vi } from "vitest";
import { connectWallet } from "./connect";
import { err, ok, SorokitErrorCode } from "../shared/response";
import { SorokitErrorCategory } from "../shared/response";
import type { SorokitCache } from "../shared/cache";
import { WalletType, type WalletAdapter } from "./types";

/**
 * Caller-initiated cancellation of wallet connection waits (#282).
 *
 * Covers the three behaviours the abort contract promises:
 * - abort-before-start: no adapter interaction at all;
 * - abort-during-wait: a pending adapter connect or a retry backoff resolves
 *   as OPERATION_ABORTED (never as a thrown rejection or an ok result);
 * - normal completion: an unused signal changes nothing, and every `abort`
 *   listener attached to the caller's signal is removed afterwards.
 */

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function adapter(overrides: Partial<WalletAdapter> = {}): WalletAdapter {
  return {
    walletType: WalletType.FREIGHTER,
    isAvailable: () => true,
    connect: vi.fn(async () => ok("GABC")),
    disconnect: vi.fn(async () => ok(undefined)),
    signTransaction: vi.fn(async () => ok("signed-xdr")),
    ...overrides,
  };
}

function cacheSpy(): SorokitCache {
  return {
    get: vi.fn(() => undefined),
    set: vi.fn(),
    invalidate: vi.fn(),
  } as unknown as SorokitCache;
}

describe("connectWallet abort support (#282)", () => {
  it("returns OPERATION_ABORTED without touching the adapter when the signal is already fired", async () => {
    const connect = vi.fn();
    const cache = cacheSpy();
    const controller = new AbortController();
    controller.abort();

    const result = await connectWallet(adapter({ connect }), cache, {
      signal: controller.signal,
    });

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.OPERATION_ABORTED);
      expect(result.error.category).toBe(SorokitErrorCategory.TIMEOUT);
      expect(result.error.message).toContain("aborted by the caller");
      expect(result.error.recovery?.retryable).toBe(false);
    }
    expect(connect).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it("aborts a pending adapter connect wait and removes the signal listener", async () => {
    const pending = deferred<ReturnType<typeof ok<string>>>();
    const wallet = adapter({ connect: () => pending.promise });
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");

    const connecting = connectWallet(wallet, { signal: controller.signal });
    controller.abort();
    const result = await connecting;

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.OPERATION_ABORTED);
      expect(result.error.code).not.toBe(SorokitErrorCode.OPERATION_TIMEOUT);
    }

    // The listener registered while the connection was pending is removed
    // once the call settles, so the caller's signal holds no SDK reference.
    expect(addListener).toHaveBeenCalledWith(
      "abort",
      expect.any(Function),
      expect.objectContaining({ once: true }),
    );
    const registered = addListener.mock.calls[0]?.[1] as (
      event: Event
    ) => void;
    expect(removeListener).toHaveBeenCalledWith("abort", registered);

    // The abandoned adapter promise must not surface as an unhandled
    // rejection later.
    pending.resolve(ok("GABC"));
    await pending.promise;
  });

  it("aborts during a retry backoff and stops retrying", async () => {
    const connect = vi.fn(async () =>
      err(SorokitErrorCode.WALLET_CONNECT_FAILED, "horizon is briefly down"),
    );
    const wallet = adapter({ connect });
    const controller = new AbortController();

    const connecting = connectWallet(wallet, {
      maxRetries: 3,
      backoffMs: 60_000,
      signal: controller.signal,
    });

    // Let the first attempt fail so the call is inside the backoff sleep.
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    const result = await connecting;
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.OPERATION_ABORTED);
    }
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("completes normally when the signal never fires and still cleans up the listener", async () => {
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const cache = cacheSpy();

    const result = await connectWallet(adapter(), cache, {
      signal: controller.signal,
    });

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toEqual({
        connected: true,
        publicKey: "GABC",
        walletType: WalletType.FREIGHTER,
      });
    }
    expect(cache.set).toHaveBeenCalledWith("wallet:state", {
      connected: true,
      publicKey: "GABC",
      walletType: WalletType.FREIGHTER,
    });

    const registered = addListener.mock.calls[0]?.[1] as (
      event: Event
    ) => void;
    expect(removeListener).toHaveBeenCalledWith("abort", registered);
    expect(controller.signal.aborted).toBe(false);
  });
});
