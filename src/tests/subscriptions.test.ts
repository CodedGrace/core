import { describe, expect, it, vi } from "vitest";
import { subscribeToAccountEvents } from "../account/subscriptions";
import { subscribeToTransactionEvents } from "../transaction/subscriptions";
import type { VisibilityListenerTarget } from "../streaming/visibilityLifecycle";

/** Document-like target that records listener registration and dispatches events (#280). */
class FakeVisibilityTarget implements VisibilityListenerTarget {
  visibilityState: string = "visible";
  readonly listeners = new Set<() => void>();
  addEventListenerCalls = 0;
  removeEventListenerCalls = 0;

  addEventListener(type: "visibilitychange", listener: () => void): void {
    if (type !== "visibilitychange") return;
    this.addEventListenerCalls += 1;
    this.listeners.add(listener);
  }

  removeEventListener(type: "visibilitychange", listener: () => void): void {
    if (type !== "visibilitychange") return;
    this.removeEventListenerCalls += 1;
    this.listeners.delete(listener);
  }

  dispatch(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** Unroutable Horizon URL so polling streams fail fast instead of hanging. */
const UNROUTABLE_HORIZON = "http://127.0.0.1:9";

describe("event subscriptions", () => {

  it("delegates account subscriptions to a custom transport", () => {
    const callback = vi.fn();
    const unsubscribe = vi.fn();
    const transport = {
      subscribe: vi.fn().mockReturnValue({ unsubscribe }),
    };

    const subscription = subscribeToAccountEvents(
      "http://horizon",
      "GACCOUNT",
      ["balance_updated"],
      callback,
      { transport },
    );
    subscription.unsubscribe();

    expect(transport.subscribe).toHaveBeenCalledWith(
      "GACCOUNT",
      ["balance_updated"],
      callback,
    );
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("delegates transaction subscriptions to a custom transport", () => {
    const callback = vi.fn();
    const transport = {
      subscribe: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
    };

    subscribeToTransactionEvents(
      "http://horizon",
      "GACCOUNT",
      ["transaction_submitted", "transaction_confirmed"],
      callback,
      { transport },
    );

    expect(transport.subscribe).toHaveBeenCalledWith(
      "GACCOUNT",
      ["transaction_submitted", "transaction_confirmed"],
      callback,
    );
  });

  it("returns a no-op subscription when fallback is disabled", () => {
    expect(() =>
      subscribeToAccountEvents(
        "http://horizon",
        "GACCOUNT",
        ["balance_updated"],
        vi.fn(),
        { fallbackToPolling: false },
      ).unsubscribe(),
    ).not.toThrow();
  });

  it("keeps a single visibility listener across repeated visibility changes (account)", () => {
    const target = new FakeVisibilityTarget();
    const callback = vi.fn();

    const subscription = subscribeToAccountEvents(
      UNROUTABLE_HORIZON,
      "GACCOUNT",
      ["balance_updated"],
      callback,
      {
        polling: { intervalMs: 60_000 },
        pauseWhenHidden: true,
        visibilityTarget: target,
      },
    );

    // Opting in registers exactly one visibilitychange listener.
    expect(target.addEventListenerCalls).toBe(1);
    expect(target.listeners.size).toBe(1);

    for (let toggle = 0; toggle < 8; toggle += 1) {
      target.visibilityState = toggle % 2 === 0 ? "hidden" : "visible";
      target.dispatch();
    }

    // Repeated visibility changes must not stack listeners or subscriptions.
    expect(target.addEventListenerCalls).toBe(1);
    expect(target.listeners.size).toBe(1);

    subscription.unsubscribe();

    // Cleanup releases the listener and survives repeated calls.
    expect(target.listeners.size).toBe(0);
    expect(target.removeEventListenerCalls).toBe(1);
    expect(() => subscription.unsubscribe()).not.toThrow();

    target.visibilityState = "hidden";
    target.dispatch();
    expect(callback).not.toHaveBeenCalled();
  });

  it("keeps a single visibility listener across repeated visibility changes (transactions)", () => {
    const target = new FakeVisibilityTarget();
    const callback = vi.fn();

    const subscription = subscribeToTransactionEvents(
      UNROUTABLE_HORIZON,
      "GACCOUNT",
      ["transaction_submitted", "transaction_confirmed"],
      callback,
      {
        polling: { intervalMs: 60_000 },
        pauseWhenHidden: true,
        visibilityTarget: target,
      },
    );

    expect(target.addEventListenerCalls).toBe(1);

    for (let toggle = 0; toggle < 8; toggle += 1) {
      target.visibilityState = toggle % 2 === 0 ? "hidden" : "visible";
      target.dispatch();
    }

    expect(target.addEventListenerCalls).toBe(1);
    expect(target.listeners.size).toBe(1);

    subscription.unsubscribe();

    expect(target.listeners.size).toBe(0);
    expect(target.removeEventListenerCalls).toBe(1);
    expect(callback).not.toHaveBeenCalled();
  });

  it("reports the degradation when pauseWhenHidden has no document target", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      // No visibilityTarget and no page document in the Node test environment.
      const accountSubscription = subscribeToAccountEvents(
        UNROUTABLE_HORIZON,
        "GACCOUNT",
        ["balance_updated"],
        vi.fn(),
        { polling: { intervalMs: 60_000 }, pauseWhenHidden: true },
      );
      expect(() => accountSubscription.unsubscribe()).not.toThrow();

      const transactionSubscription = subscribeToTransactionEvents(
        UNROUTABLE_HORIZON,
        "GACCOUNT",
        ["transaction_confirmed"],
        vi.fn(),
        { polling: { intervalMs: 60_000 }, pauseWhenHidden: true },
      );
      expect(() => transactionSubscription.unsubscribe()).not.toThrow();

      expect(warn).toHaveBeenCalledTimes(2);
      for (const call of warn.mock.calls) {
        expect(String(call[0])).toContain("pauseWhenHidden requested but unavailable");
      }
    } finally {
      warn.mockRestore();
    }
  });
});
