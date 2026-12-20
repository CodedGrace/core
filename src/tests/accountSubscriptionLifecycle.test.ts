/**
 * Tests for issue #292 — framework-neutral account subscription lifecycle.
 *
 * Covers:
 *  - Setup: start() transitions status idle → active
 *  - State update: onUpdate fires when subscribeToAccountEvents calls back
 *  - Cleanup: stop() transitions to stopped; unsubscribe is called exactly once
 *  - Calling stop() more than once is a no-op
 *  - Calling start() on an already-active manager is a no-op
 *  - Disconnect (ACCOUNT_NOT_FOUND): subscription stops and onDisconnect fires
 *  - reportError: non-fatal errors increment consecutiveErrors and call onError
 *  - Consecutive errors clear on the next successful event
 *  - restart(): stops the old subscription and starts a new one
 *  - onStateChange fires on every transition
 *  - subscribeToAccountEvents integration: unsubscribe stops the stream
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { AccountSubscriptionManager } from "../../examples/account-subscription-lifecycle/subscriptionManager";
import type { AccountSubscriptionState } from "../../examples/account-subscription-lifecycle/subscriptionManager";
import { subscribeToAccountEvents } from "../account/subscriptions";
import type { EventSubscription } from "../account/subscriptions";
import { SorokitErrorCode } from "../shared/response";
import type { SorokitError } from "../shared/response";
import type { AccountInfo } from "../account/types";

// ---------------------------------------------------------------------------
// Mock subscribeToAccountEvents so tests are deterministic
// ---------------------------------------------------------------------------

vi.mock("../account/subscriptions", () => ({
  subscribeToAccountEvents: vi.fn(),
}));

const mockSubscribe = vi.mocked(subscribeToAccountEvents);

function makeSubscription(overrides?: Partial<EventSubscription>): EventSubscription {
  return { unsubscribe: vi.fn(), ...overrides };
}

function makeAccount(publicKey = "GABC123"): AccountInfo {
  return {
    publicKey,
    displayAddress: publicKey,
    sequence: "1000",
    subentryCount: 0,
    balances: [{ assetCode: "XLM", balance: "100.0000000" }],
  };
}

function makeError(code: SorokitErrorCode, message = "test error"): SorokitError {
  return {
    code,
    message,
    category: "network" as never,
    recovery: { retryable: true, action: "retry" },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeManager(overrides?: Partial<Parameters<typeof AccountSubscriptionManager>[2]>) {
  const states: AccountSubscriptionState[] = [];
  const onUpdate = vi.fn();
  const onError = vi.fn();
  const onDisconnect = vi.fn();
  const onStateChange = vi.fn((s: Readonly<AccountSubscriptionState>) => states.push({ ...s }));

  const manager = new AccountSubscriptionManager(
    "https://horizon-testnet.stellar.org",
    "GABC123",
    { onUpdate, onError, onDisconnect, onStateChange, ...overrides },
  );

  return { manager, onUpdate, onError, onDisconnect, onStateChange, states };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AccountSubscriptionManager — lifecycle (#292)", () => {
  beforeEach(() => {
    mockSubscribe.mockReturnValue(makeSubscription());
  });

  // ── Setup ──────────────────────────────────────────────────────────────────

  it("starts in idle status", () => {
    const { manager } = makeManager();
    expect(manager.getState().status).toBe("idle");
  });

  it("transitions to active on start()", () => {
    const { manager, states } = makeManager();
    manager.start();
    expect(manager.getState().status).toBe("active");
    expect(states.some((s) => s.status === "active")).toBe(true);
  });

  it("calls subscribeToAccountEvents with the correct arguments", () => {
    const { manager } = makeManager();
    manager.start();

    expect(mockSubscribe).toHaveBeenCalledOnce();
    const [horizonUrl, publicKey, events] = mockSubscribe.mock.calls[0]!;
    expect(horizonUrl).toBe("https://horizon-testnet.stellar.org");
    expect(publicKey).toBe("GABC123");
    expect(events).toContain("balance_updated");
  });

  it("start() on an already-active manager is a no-op", () => {
    const { manager } = makeManager();
    manager.start();
    manager.start(); // second call

    expect(mockSubscribe).toHaveBeenCalledOnce();
  });

  // ── State update ───────────────────────────────────────────────────────────

  it("calls onUpdate and updates account state when an event arrives", () => {
    const { manager, onUpdate, states } = makeManager();
    manager.start();

    // Retrieve the callback passed to subscribeToAccountEvents
    const eventCallback = mockSubscribe.mock.calls[0]![3];
    const account = makeAccount();
    eventCallback({ type: "balance_updated", publicKey: "GABC123", account });

    expect(onUpdate).toHaveBeenCalledOnce();
    expect(onUpdate).toHaveBeenCalledWith(account);

    const latest = states[states.length - 1]!;
    expect(latest.account).toEqual(account);
    expect(latest.consecutiveErrors).toBe(0);
    expect(latest.lastError).toBeNull();
    expect(latest.lastUpdatedAt).not.toBeNull();
  });

  // ── Cleanup ────────────────────────────────────────────────────────────────

  it("transitions to stopped and calls unsubscribe on stop()", () => {
    const sub = makeSubscription();
    mockSubscribe.mockReturnValue(sub);

    const { manager } = makeManager();
    manager.start();
    manager.stop();

    expect(manager.getState().status).toBe("stopped");
    expect(sub.unsubscribe).toHaveBeenCalledOnce();
  });

  it("stop() more than once is a no-op — unsubscribe called only once", () => {
    const sub = makeSubscription();
    mockSubscribe.mockReturnValue(sub);

    const { manager } = makeManager();
    manager.start();
    manager.stop();
    manager.stop(); // second call

    expect(sub.unsubscribe).toHaveBeenCalledOnce();
  });

  it("onStateChange fires on every transition", () => {
    const { manager, onStateChange } = makeManager();
    manager.start(); // idle → active (1 call)
    manager.stop();  // active → stopped (1 call)

    expect(onStateChange).toHaveBeenCalledTimes(2);
  });

  // ── Disconnect handling ────────────────────────────────────────────────────

  it("stops and calls onDisconnect when ACCOUNT_NOT_FOUND is reported", () => {
    const { manager, onDisconnect } = makeManager();
    manager.start();

    manager.reportError(makeError(SorokitErrorCode.ACCOUNT_NOT_FOUND));

    expect(manager.getState().status).toBe("stopped");
    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(onDisconnect).toHaveBeenCalledWith("GABC123");
  });

  it("does not call onError for ACCOUNT_NOT_FOUND — it is a disconnect, not an error", () => {
    const { manager, onError } = makeManager();
    manager.start();

    manager.reportError(makeError(SorokitErrorCode.ACCOUNT_NOT_FOUND));

    expect(onError).not.toHaveBeenCalled();
  });

  // ── Error handling ─────────────────────────────────────────────────────────

  it("sets status=error and increments consecutiveErrors on a network error", () => {
    const { manager } = makeManager();
    manager.start();

    manager.reportError(makeError(SorokitErrorCode.NETWORK_ERROR));
    expect(manager.getState().status).toBe("error");
    expect(manager.getState().consecutiveErrors).toBe(1);

    manager.reportError(makeError(SorokitErrorCode.NETWORK_ERROR));
    expect(manager.getState().consecutiveErrors).toBe(2);
  });

  it("calls onError with the SorokitError on a non-fatal error", () => {
    const { manager, onError } = makeManager();
    manager.start();

    const error = makeError(SorokitErrorCode.NETWORK_ERROR);
    manager.reportError(error);

    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(error);
  });

  it("clears consecutiveErrors and lastError on the next successful event", () => {
    const { manager } = makeManager();
    manager.start();

    manager.reportError(makeError(SorokitErrorCode.NETWORK_ERROR));
    expect(manager.getState().consecutiveErrors).toBe(1);

    const eventCallback = mockSubscribe.mock.calls[0]![3];
    eventCallback({ type: "balance_updated", publicKey: "GABC123", account: makeAccount() });

    expect(manager.getState().consecutiveErrors).toBe(0);
    expect(manager.getState().lastError).toBeNull();
    expect(manager.getState().status).toBe("active");
  });

  // ── Restart ────────────────────────────────────────────────────────────────

  it("restart() stops the old subscription and starts a new one", () => {
    const sub1 = makeSubscription();
    const sub2 = makeSubscription();
    mockSubscribe.mockReturnValueOnce(sub1).mockReturnValueOnce(sub2);

    const { manager } = makeManager();
    manager.start();
    manager.restart();

    expect(sub1.unsubscribe).toHaveBeenCalledOnce();
    expect(sub2.unsubscribe).not.toHaveBeenCalled(); // new sub still active
    expect(manager.getState().status).toBe("active");
    expect(mockSubscribe).toHaveBeenCalledTimes(2);
  });

  it("restart() preserves existing account state across the restart", () => {
    const { manager } = makeManager();
    manager.start();

    // Deliver an account event before restarting
    const eventCallback1 = mockSubscribe.mock.calls[0]![3];
    const account = makeAccount();
    eventCallback1({ type: "balance_updated", publicKey: "GABC123", account });

    manager.restart();

    // Account data must still be present after restart (no flash to empty)
    expect(manager.getState().account).toEqual(account);
  });
});

// ---------------------------------------------------------------------------
// subscribeToAccountEvents — integration: unsubscribe stops the stream
// ---------------------------------------------------------------------------

describe("subscribeToAccountEvents — unsubscribe stops the stream (#292)", () => {
  it("AbortController abort stops the stream", async () => {
    // Use the real subscribeToAccountEvents, backed by a mock streamAccount
    vi.unmock("../account/subscriptions");
    const { subscribeToAccountEvents: realSubscribe } = await import("../account/subscriptions");

    const events: string[] = [];
    const ac = new AbortController();

    // Mock the underlying streamAccount used by subscribeToAccountEvents
    vi.mock("../account/streamAccount", () => ({
      streamAccount: vi.fn(async function* (_h: string, _pk: string, _cfg: unknown, signal: AbortSignal) {
        // Yield once then wait for abort
        yield { status: "ok", data: makeAccount(), error: null };
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }),
    }));

    const sub = realSubscribe(
      "https://horizon-testnet.stellar.org",
      "GABC123",
      ["balance_updated"],
      (e) => events.push(e.type),
      { signal: ac.signal },
    );

    // Give the generator a tick to yield the first event
    await new Promise((r) => setTimeout(r, 10));

    ac.abort(); // equivalent to calling sub.unsubscribe()

    // Give it another tick to confirm no further events are queued
    await new Promise((r) => setTimeout(r, 10));

    expect(events).toHaveLength(1);
    expect(events[0]).toBe("balance_updated");

    sub.unsubscribe(); // calling after abort is a no-op
  });
});
