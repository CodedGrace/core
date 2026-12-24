import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryCursorStore } from "./cursorStore";
import { runCheckpointedStream } from "./checkpointedStream";
import type { StreamSource } from "./checkpointedStream";

// ─── Helpers ─────────────────────────────────────────────────────────────────

type TestEvent = { id: number; data: string };

/** Builds a source that yields a fixed sequence of [event, cursor] pairs. */
function makeSource(events: Array<[TestEvent, string]>): StreamSource<TestEvent> {
  return async function* (_cursor, signal) {
    for (const pair of events) {
      if (signal.aborted) break;
      yield pair;
    }
  };
}

/** Source that always yields events starting from the provided cursor onward. */
function makeCursorAwareSource(
  allEvents: Array<[TestEvent, string]>,
): StreamSource<TestEvent> {
  return async function* (cursor, signal) {
    // Skip events whose nextCursor is ≤ the given cursor (simulate resume).
    const idx = allEvents.findIndex(([, nc]) => nc > cursor);
    const slice = idx === -1 ? [] : allEvents.slice(idx);
    for (const pair of slice) {
      if (signal.aborted) break;
      yield pair;
    }
  };
}

// ─── runCheckpointedStream ────────────────────────────────────────────────────

describe("runCheckpointedStream", () => {
  let store: MemoryCursorStore;

  beforeEach(() => {
    store = new MemoryCursorStore();
  });

  afterEach(async () => {
    await store.clear();
  });

  // ── Basic operation ───────────────────────────────────────────────────────

  it("processes all events and returns total count", async () => {
    const events: Array<[TestEvent, string]> = [
      [{ id: 1, data: "a" }, "cursor-1"],
      [{ id: 2, data: "b" }, "cursor-2"],
      [{ id: 3, data: "c" }, "cursor-3"],
    ];
    const processed: TestEvent[] = [];
    const result = await runCheckpointedStream({
      storeKey: "test",
      store,
      startCursor: "cursor-0",
      source: makeSource(events),
      processEvent: (e) => { processed.push(e); },
    });

    expect(result.processed).toBe(3);
    expect(result.cursor).toBe("cursor-3");
    expect(processed.map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it("commits the cursor only after each processEvent call", async () => {
    const commitOrder: string[] = [];
    const events: Array<[TestEvent, string]> = [
      [{ id: 1, data: "a" }, "c1"],
      [{ id: 2, data: "b" }, "c2"],
    ];

    const spyStore = {
      load: (key: string) => store.load(key),
      clear: (key?: string) => store.clear(key),
      save: vi.fn(async (key: string, cursor: string) => {
        commitOrder.push(`save:${cursor}`);
        return store.save(key, cursor);
      }),
    };

    const processOrder: string[] = [];
    await runCheckpointedStream({
      storeKey: "test",
      store: spyStore,
      startCursor: "c0",
      source: makeSource(events),
      processEvent: async (e) => { processOrder.push(`process:${e.id}`); },
    });

    // For each event, process must appear before its save.
    expect(processOrder[0]).toBe("process:1");
    expect(commitOrder[0]).toBe("save:c1");
    expect(processOrder[1]).toBe("process:2");
    expect(commitOrder[1]).toBe("save:c2");
  });

  it("stores the latest cursor after all events", async () => {
    const events: Array<[TestEvent, string]> = [
      [{ id: 1, data: "a" }, "c1"],
      [{ id: 2, data: "b" }, "c2"],
    ];
    await runCheckpointedStream({
      storeKey: "stream",
      store,
      startCursor: "c0",
      source: makeSource(events),
      processEvent: () => {},
    });
    expect(await store.load("stream")).toBe("c2");
  });

  it("returns processed:0 and startCursor when the source yields nothing", async () => {
    const result = await runCheckpointedStream({
      storeKey: "empty",
      store,
      startCursor: "cursor-start",
      source: makeSource([]),
      processEvent: () => {},
    });
    expect(result.processed).toBe(0);
    expect(result.cursor).toBe("cursor-start");
    expect(await store.load("empty")).toBeUndefined();
  });

  // ── Restart recovery ──────────────────────────────────────────────────────

  it("resumes from the stored cursor after a restart (not from startCursor)", async () => {
    // First run: process 2 events, stored cursor is "c2".
    const allEvents: Array<[TestEvent, string]> = [
      [{ id: 1, data: "a" }, "c1"],
      [{ id: 2, data: "b" }, "c2"],
      [{ id: 3, data: "c" }, "c3"],
      [{ id: 4, data: "d" }, "c4"],
    ];
    await runCheckpointedStream({
      storeKey: "resume",
      store,
      startCursor: "c0",
      source: makeSource(allEvents.slice(0, 2)),
      processEvent: () => {},
    });
    expect(await store.load("resume")).toBe("c2");

    // Simulate restart: same store, source that skips already-processed events.
    const processed: number[] = [];
    const result = await runCheckpointedStream({
      storeKey: "resume",
      store,
      startCursor: "c0", // ignored — stored "c2" takes precedence
      source: makeCursorAwareSource(allEvents),
      processEvent: (e) => { processed.push(e.id); },
    });

    // Events 1 and 2 were already committed; only 3 and 4 should run.
    expect(processed).toEqual([3, 4]);
    expect(result.cursor).toBe("c4");
  });

  // ── Error handling: cursor not committed when processEvent throws ──────────

  it("does not advance the cursor when processEvent throws", async () => {
    const events: Array<[TestEvent, string]> = [
      [{ id: 1, data: "a" }, "c1"],
      [{ id: 2, data: "b" }, "c2"],
    ];
    const error = new Error("downstream failure");
    await expect(
      runCheckpointedStream({
        storeKey: "fail",
        store,
        startCursor: "c0",
        source: makeSource(events),
        processEvent: () => { throw error; },
      }),
    ).rejects.toThrow("downstream failure");

    // Cursor must not have advanced; the first event was never committed.
    expect(await store.load("fail")).toBeUndefined();
  });

  it("commits events processed before the failure and re-throws for the failing one", async () => {
    const events: Array<[TestEvent, string]> = [
      [{ id: 1, data: "a" }, "c1"],
      [{ id: 2, data: "fail" }, "c2"],
      [{ id: 3, data: "c" }, "c3"],
    ];
    let callCount = 0;
    await expect(
      runCheckpointedStream({
        storeKey: "partial",
        store,
        startCursor: "c0",
        source: makeSource(events),
        processEvent: (e) => {
          callCount += 1;
          if (e.data === "fail") throw new Error("process failed");
        },
      }),
    ).rejects.toThrow("process failed");

    // Event 1 was committed before the failure.
    expect(await store.load("partial")).toBe("c1");
    // Event 3 was never reached.
    expect(callCount).toBe(2);
  });

  // ── AbortSignal support ───────────────────────────────────────────────────

  it("stops iterating when the signal is aborted before iteration", async () => {
    const ac = new AbortController();
    ac.abort();
    const processed: number[] = [];
    const result = await runCheckpointedStream({
      storeKey: "aborted",
      store,
      startCursor: "c0",
      source: makeSource([[{ id: 1, data: "a" }, "c1"]]),
      processEvent: (e) => { processed.push(e.id); },
      signal: ac.signal,
    });
    // Source respects signal; no events should have been yielded.
    expect(processed).toHaveLength(0);
    expect(result.processed).toBe(0);
  });
});
