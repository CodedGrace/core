/**
 * Tests for issue #291 — endpoint failover state in a browser application.
 *
 * Covers:
 *  - EndpointPool.onFailover fires on the healthy→unhealthy transition
 *  - Event distinguishes network identity from endpoint identity
 *  - usingPrimary flag is accurate
 *  - staleReadRisk surfaced correctly through FailoverBannerController
 *  - Recovery path: banner clears after notifyRecovery(), no re-connection needed
 *  - Callback does NOT fire on subsequent failures (already-unhealthy endpoint)
 *  - Callback fires for each newly-unhealthy endpoint independently
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  EndpointPool,
  configureEndpointFailover,
  createFailoverFetch,
} from "../network/endpointFailover";
import type { EndpointFailoverEvent } from "../network/endpointFailover";
import { FailoverBannerController } from "../../examples/endpoint-failover-browser/failoverBanner";
import type { FailoverBannerState } from "../../examples/endpoint-failover-browser/failoverBanner";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePool(onFailover?: (e: EndpointFailoverEvent) => void) {
  return new EndpointPool(
    ["https://primary.example", "https://backup.example"],
    { failureThreshold: 2, recoveryIntervalMs: 30_000, onFailover },
  );
}

function latestState(states: FailoverBannerState[]) {
  return states[states.length - 1]!;
}

// ---------------------------------------------------------------------------
// EndpointPool.onFailover — unit
// ---------------------------------------------------------------------------

describe("EndpointPool — onFailover callback (#291)", () => {
  it("does not fire on the first failure when threshold is 2", () => {
    const cb = vi.fn();
    const pool = makePool(cb);

    pool.markFailure("https://primary.example");
    expect(cb).not.toHaveBeenCalled();
    // Still healthy after one failure (threshold = 2)
    expect(pool.getHealth()[0]?.healthy).toBe(true);
  });

  it("fires exactly once when the endpoint crosses the failure threshold", () => {
    const events: EndpointFailoverEvent[] = [];
    const pool = makePool((e) => events.push(e));

    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example"); // threshold reached

    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.failedEndpoint).toBe("https://primary.example");
    expect(event.consecutiveFailures).toBe(2);
    expect(event.recoveryIntervalMs).toBe(30_000);
  });

  it("sets usingPrimary=false when the backup takes over", () => {
    const events: EndpointFailoverEvent[] = [];
    const pool = makePool((e) => events.push(e));

    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example");

    expect(events[0]!.usingPrimary).toBe(false);
    expect(events[0]!.activeEndpoint).toBe("https://backup.example");
  });

  it("does NOT fire again on further failures once already unhealthy", () => {
    const cb = vi.fn();
    const pool = makePool(cb);

    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example"); // threshold → fires once
    pool.markFailure("https://primary.example"); // already unhealthy → no second fire
    pool.markFailure("https://primary.example");

    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("fires independently for each endpoint that becomes unhealthy", () => {
    const events: EndpointFailoverEvent[] = [];
    const pool = new EndpointPool(
      ["https://a.example", "https://b.example", "https://c.example"],
      { failureThreshold: 1, recoveryIntervalMs: 10_000, onFailover: (e) => events.push(e) },
    );

    pool.markFailure("https://a.example");
    pool.markFailure("https://b.example");

    expect(events).toHaveLength(2);
    expect(events.map((e) => e.failedEndpoint)).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
  });

  it("distinguishes network identity from endpoint identity", () => {
    // Network passphrase (network identity) is never part of the event.
    // The event only carries endpoint URLs (endpoint identity).
    const events: EndpointFailoverEvent[] = [];
    const pool = makePool((e) => events.push(e));

    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example");

    const event = events[0]!;
    // The event contains endpoint URLs but no network passphrase — network
    // identity stays in the application layer and is unaffected.
    expect(event).toHaveProperty("failedEndpoint");
    expect(event).toHaveProperty("activeEndpoint");
    expect(event).not.toHaveProperty("networkPassphrase");
  });

  it("recovery: markSuccess restores healthy state without firing onFailover", () => {
    const cb = vi.fn();
    const pool = makePool(cb);

    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example"); // → 1 event
    pool.markSuccess("https://primary.example");

    expect(pool.getHealth()[0]?.healthy).toBe(true);
    // markSuccess must NOT trigger onFailover — it is a recovery, not a failover
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// createFailoverFetch — integration with onFailover
// ---------------------------------------------------------------------------

describe("createFailoverFetch — triggers onFailover on retry (#291)", () => {
  it("fires onFailover when the primary fails and the backup succeeds", async () => {
    const events: EndpointFailoverEvent[] = [];
    const pool = new EndpointPool(
      ["https://primary.example", "https://backup.example"],
      { failureThreshold: 1, onFailover: (e) => events.push(e) },
    );

    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const response = await createFailoverFetch(pool, fetcher)(
      "https://primary.example/accounts/G123",
    );

    expect(response.ok).toBe(true);
    // The primary was marked as failed; that should have triggered onFailover
    expect(events).toHaveLength(1);
    expect(events[0]!.failedEndpoint).toBe("https://primary.example");
    expect(events[0]!.activeEndpoint).toBe("https://backup.example");
    expect(events[0]!.usingPrimary).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// configureEndpointFailover — module-level helper
// ---------------------------------------------------------------------------

describe("configureEndpointFailover — onFailover option", () => {
  it("passes onFailover through to the underlying pool", () => {
    const cb = vi.fn();
    const pool = configureEndpointFailover(
      "https://horizon.example",
      ["https://backup.horizon.example"],
      { failureThreshold: 1, onFailover: cb },
    );

    pool.markFailure("https://horizon.example");

    expect(cb).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// FailoverBannerController
// ---------------------------------------------------------------------------

describe("FailoverBannerController (#291)", () => {
  let states: FailoverBannerState[];
  let banner: FailoverBannerController;

  beforeEach(() => {
    vi.useFakeTimers();
    states = [];
    banner = new FailoverBannerController({
      onStateChange: (s) => states.push({ ...s }),
      recoveryNoticeMs: 500,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts with the banner hidden", () => {
    expect(banner.getState().visible).toBe(false);
  });

  it("shows a warning banner with staleReadRisk when backup takes over", () => {
    banner.handleFailover({
      failedEndpoint: "https://primary.example",
      activeEndpoint: "https://backup.example",
      usingPrimary: false,
      consecutiveFailures: 2,
      recoveryIntervalMs: 30_000,
    });

    const s = latestState(states);
    expect(s.visible).toBe(true);
    expect(s.severity).toBe("warning");
    expect(s.staleReadRisk).toBe(true);
    expect(s.message).toContain("https://primary.example");
    expect(s.message).toContain("https://backup.example");
    expect(s.recoveryRemainingMs).toBe(30_000);
  });

  it("shows an info banner (no staleReadRisk) when primary is still active", () => {
    // This can happen when a secondary endpoint fails but primary is still used
    banner.handleFailover({
      failedEndpoint: "https://backup.example",
      activeEndpoint: "https://primary.example",
      usingPrimary: true,
      consecutiveFailures: 2,
      recoveryIntervalMs: 30_000,
    });

    const s = latestState(states);
    expect(s.severity).toBe("info");
    expect(s.staleReadRisk).toBe(false);
  });

  it("counts down recoveryRemainingMs every second", () => {
    banner.handleFailover({
      failedEndpoint: "https://primary.example",
      activeEndpoint: "https://backup.example",
      usingPrimary: false,
      consecutiveFailures: 2,
      recoveryIntervalMs: 5_000,
    });

    vi.advanceTimersByTime(2_000);
    const s = latestState(states);
    // Should have ticked down by ~2 seconds
    expect(s.recoveryRemainingMs).toBeLessThanOrEqual(3_000);
    expect(s.recoveryRemainingMs).toBeGreaterThanOrEqual(2_000);
  });

  it("shows a recovery notice then auto-hides after recoveryNoticeMs", () => {
    banner.notifyRecovery("https://primary.example");

    const before = latestState(states);
    expect(before.visible).toBe(true);
    expect(before.severity).toBe("info");
    expect(before.staleReadRisk).toBe(false);
    expect(before.message).toContain("recovered");

    vi.advanceTimersByTime(500);
    expect(latestState(states).visible).toBe(false);
  });

  it("dismiss() hides the banner immediately", () => {
    banner.handleFailover({
      failedEndpoint: "https://primary.example",
      activeEndpoint: "https://backup.example",
      usingPrimary: false,
      consecutiveFailures: 2,
      recoveryIntervalMs: 30_000,
    });
    expect(latestState(states).visible).toBe(true);

    banner.dismiss();
    expect(latestState(states).visible).toBe(false);
  });

  it("records lastFailoverAt as a valid ISO timestamp", () => {
    banner.handleFailover({
      failedEndpoint: "https://primary.example",
      activeEndpoint: "https://backup.example",
      usingPrimary: false,
      consecutiveFailures: 2,
      recoveryIntervalMs: 10_000,
    });

    const { lastFailoverAt } = latestState(states);
    expect(lastFailoverAt).not.toBeNull();
    expect(() => new Date(lastFailoverAt!)).not.toThrow();
    expect(isNaN(new Date(lastFailoverAt!).getTime())).toBe(false);
  });
});
