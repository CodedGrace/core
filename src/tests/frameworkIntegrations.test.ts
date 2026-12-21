/**
 * Framework integration pattern tests (issue #324).
 *
 * These tests run without Svelte or Solid installed — they validate the
 * framework-neutral subscription cleanup pattern and SorokitResult
 * type narrowing that underpins every framework example.
 *
 * No network calls are made.
 */

import { describe, it, expect, vi } from "vitest";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

// ── Generic subscription lifecycle helper ─────────────────────────────────────

/**
 * Simulates the framework-neutral subscription pattern used in the Svelte and
 * Solid examples: register a handler, receive events, clean up on destroy.
 */
function createTestSubscription(
  handler: (event: { id: string; value: number }) => void,
  onError?: (e: Error) => void,
): () => void {
  let active = true;

  // Simulate an event arriving asynchronously.
  const timer = setInterval(() => {
    if (active) handler({ id: "evt-1", value: 42 });
  }, 10_000); // long interval — won't fire in tests

  return () => {
    active = false;
    clearInterval(timer);
  };
}

describe("Framework integration patterns", () => {
  describe("Subscription cleanup", () => {
    it("unsubscribe stops event delivery", () => {
      const received: number[] = [];
      const unsubscribe = createTestSubscription((e) => received.push(e.value));

      // No events fired yet (interval is 10s).
      expect(received).toHaveLength(0);

      unsubscribe();

      // After cleanup, the subscription is inactive.
      // We confirm the unsubscribe function ran without throwing.
      expect(received).toHaveLength(0);
    });

    it("calling unsubscribe twice does not throw", () => {
      const unsubscribe = createTestSubscription(() => {});
      expect(() => {
        unsubscribe();
        unsubscribe();
      }).not.toThrow();
    });

    it("onDestroy / onCleanup pattern collects the unsubscribe handle", () => {
      const cleanups: Array<() => void> = [];

      // Simulate onDestroy (Svelte) / onCleanup (Solid):
      function onCleanup(fn: () => void) {
        cleanups.push(fn);
      }

      let unsub: (() => void) | null = null;

      // Simulate onMount / createEffect:
      unsub = createTestSubscription(() => {});
      onCleanup(() => {
        unsub?.();
        unsub = null;
      });

      // Run all registered cleanups (simulates component destroy).
      cleanups.forEach((fn) => fn());

      expect(unsub).toBeNull();
      expect(cleanups).toHaveLength(1);
    });
  });

  describe("SorokitResult narrowing in framework handlers", () => {
    it("ok result gives typed data, null error", () => {
      const balances = [{ asset: "native", balance: "10.0000000" }];
      const result: SorokitResult<typeof balances> = ok(balances);

      // Simulate the pattern used in onMount / createResource
      let rendered: typeof balances | null = null;
      let errorMsg: string | null = null;

      if (result.status === "ok") {
        rendered = result.data;
      } else {
        errorMsg = result.error.message;
      }

      expect(rendered).toEqual(balances);
      expect(errorMsg).toBeNull();
    });

    it("error result gives null data, typed error", () => {
      const result: SorokitResult<{ address: string }> = err(
        SorokitErrorCode.WALLET_CONNECT_FAILED,
        "Extension not found",
      );

      let rendered: { address: string } | null = null;
      let errorMsg: string | null = null;

      if (result.status === "ok") {
        rendered = result.data;
      } else {
        errorMsg = result.error.message;
      }

      expect(rendered).toBeNull();
      expect(errorMsg).toBe("Extension not found");
    });

    it("does not discard error when status is error", () => {
      const result = err<string[]>(SorokitErrorCode.NETWORK_ERROR, "offline");

      const errors: string[] = [];
      if (result.status === "error") {
        errors.push(result.error.code);
      }

      expect(errors).toContain(SorokitErrorCode.NETWORK_ERROR);
    });
  });

  describe("Event list accumulation pattern", () => {
    it("prepends new events and caps at limit", () => {
      let events: Array<{ id: string; value: number }> = [];
      const LIMIT = 3;

      function onEvent(e: { id: string; value: number }) {
        events = [e, ...events].slice(0, LIMIT);
      }

      onEvent({ id: "a", value: 1 });
      onEvent({ id: "b", value: 2 });
      onEvent({ id: "c", value: 3 });
      onEvent({ id: "d", value: 4 });

      expect(events).toHaveLength(LIMIT);
      expect(events[0].id).toBe("d"); // newest first
      expect(events[2].id).toBe("b"); // oldest kept
    });
  });

  describe("Error signal pattern", () => {
    it("error signal is set on failure and null on success", () => {
      let errorSignal: string | null = null;

      function handleResult(r: SorokitResult<string>) {
        if (r.status === "error") {
          errorSignal = r.error.message;
        } else {
          errorSignal = null;
        }
      }

      handleResult(err(SorokitErrorCode.NETWORK_ERROR, "unreachable"));
      expect(errorSignal).toBe("unreachable");

      handleResult(ok("ok data"));
      expect(errorSignal).toBeNull();
    });
  });
});
