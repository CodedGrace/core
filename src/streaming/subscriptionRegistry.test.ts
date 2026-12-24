import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SubscriptionLimitError,
  SubscriptionRegistry,
} from "./subscriptionRegistry";

describe("SubscriptionRegistry", () => {
  let now: ReturnType<typeof vi.fn>;
  let registry: SubscriptionRegistry;

  beforeEach(() => {
    now = vi.fn(() => 1_000_000);
    registry = new SubscriptionRegistry({ maxSubscriptions: 5, maxAgeMs: 60_000, now });
  });

  afterEach(() => {
    registry.clear();
  });

  // ── Basic lifecycle ──────────────────────────────────────────────────────

  it("registers a subscription and returns a unique id", () => {
    const id = registry.register("payments", () => {});
    expect(typeof id).toBe("string");
    expect(id.length).toBeGreaterThan(0);
  });

  it("tracks active count correctly across register/unregister", () => {
    expect(registry.active).toBe(0);
    const id1 = registry.register("a", () => {});
    const id2 = registry.register("b", () => {});
    expect(registry.active).toBe(2);
    registry.unregister(id1);
    expect(registry.active).toBe(1);
    registry.unregister(id2);
    expect(registry.active).toBe(0);
  });

  it("calls the cleanup function exactly once when unregistering", () => {
    const cleanup = vi.fn();
    const id = registry.register("payments", cleanup);
    registry.unregister(id);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("returns false when unregistering an unknown id", () => {
    expect(registry.unregister("does-not-exist")).toBe(false);
  });

  it("returns true when unregistering a known id and false for a second attempt", () => {
    const id = registry.register("payments", () => {});
    expect(registry.unregister(id)).toBe(true);
    expect(registry.unregister(id)).toBe(false);
  });

  it("clear() calls every cleanup and resets active to 0", () => {
    const cleanups = [vi.fn(), vi.fn(), vi.fn()];
    cleanups.forEach((fn, i) => registry.register(`sub-${i}`, fn));
    expect(registry.active).toBe(3);
    registry.clear();
    expect(registry.active).toBe(0);
    cleanups.forEach((fn) => expect(fn).toHaveBeenCalledOnce());
  });

  // ── Bounded state ────────────────────────────────────────────────────────

  it("throws SubscriptionLimitError when the ceiling is reached", () => {
    for (let i = 0; i < 5; i++) registry.register(`sub-${i}`, () => {});
    expect(() => registry.register("overflow", () => {})).toThrow(SubscriptionLimitError);
    expect(() => registry.register("overflow", () => {})).toThrow(/limit reached \(5\)/);
  });

  it("allows a new registration after one is unregistered", () => {
    const ids = Array.from({ length: 5 }, (_, i) => registry.register(`sub-${i}`, () => {}));
    registry.unregister(ids[0]);
    expect(() => registry.register("replacement", () => {})).not.toThrow();
  });

  // ── Soak: repeated start/stop cycles leave bounded retained state ────────

  it("bounded state across 50 start-stop cycles (soak)", () => {
    // maxSubscriptions is 5; each cycle opens 1 and closes 1 — active must stay ≤ 5
    for (let cycle = 0; cycle < 50; cycle++) {
      const id = registry.register(`cycle-${cycle}`, () => {});
      registry.unregister(id);
    }
    const snap = registry.snapshot();
    expect(snap.active).toBe(0);
    expect(snap.total).toBe(50);
    expect(snap.peak).toBeLessThanOrEqual(5);
    expect(snap.leaked).toHaveLength(0);
  });

  // ── Snapshot / leak detection ────────────────────────────────────────────

  it("snapshot reflects active, peak, and total", () => {
    registry.register("a", () => {});
    registry.register("b", () => {});
    const snap = registry.snapshot();
    expect(snap.active).toBe(2);
    expect(snap.peak).toBe(2);
    expect(snap.total).toBe(2);
  });

  it("snapshot.leaked is empty when no subscriptions exceed maxAgeMs", () => {
    registry.register("young", () => {});
    expect(registry.snapshot().leaked).toHaveLength(0);
  });

  it("snapshot.leaked contains entries that exceed maxAgeMs", () => {
    // Register at t=0, then advance clock beyond maxAgeMs (60_000)
    now.mockReturnValue(0);
    registry.register("old-subscription", () => {});
    now.mockReturnValue(120_000); // 2 minutes later
    const snap = registry.snapshot();
    expect(snap.leaked).toHaveLength(1);
    expect(snap.leaked[0].label).toBe("old-subscription");
  });

  it("snapshot.peak does not decrease after unregistrations", () => {
    const ids = Array.from({ length: 3 }, (_, i) => registry.register(`sub-${i}`, () => {}));
    ids.forEach((id) => registry.unregister(id));
    expect(registry.snapshot().peak).toBe(3);
  });

  // ── Cleanup errors do not break bookkeeping ──────────────────────────────

  it("does not throw when a cleanup function throws, and still removes the entry", () => {
    const id = registry.register("bad-cleanup", () => {
      throw new Error("cleanup failed");
    });
    expect(() => registry.unregister(id)).not.toThrow();
    expect(registry.active).toBe(0);
  });
});
