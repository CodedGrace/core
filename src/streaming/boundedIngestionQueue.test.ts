import { describe, it, expect, beforeEach } from "vitest";
import {
  BoundedIngestionQueue,
  createBoundedIngestionQueue,
  QueueFullError,
} from "./boundedIngestionQueue";
import { MemoryCursorStore } from "./cursorStore";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type TestEvent = { id: string; value: number };

function makeEvent(id: string, value = 0): TestEvent {
  return { id, value };
}

// ---------------------------------------------------------------------------
// Enqueue up to capacity
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – basic enqueue", () => {
  it("accepts events up to capacity and stores them all", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 3 });
    queue.enqueue(makeEvent("a"), "cursor-a");
    queue.enqueue(makeEvent("b"), "cursor-b");
    queue.enqueue(makeEvent("c"), "cursor-c");

    expect(queue.size).toBe(3);
    expect(queue.dropped).toBe(0);
  });

  it("size reflects the number of enqueued events", () => {
    const queue = new BoundedIngestionQueue<TestEvent>({ capacity: 10 });
    expect(queue.size).toBe(0);
    queue.enqueue(makeEvent("x"), "cx");
    expect(queue.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Overflow strategies
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – overflow: drop-oldest (default)", () => {
  it("removes the oldest event when full and enqueues the newest", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 3 });
    queue.enqueue(makeEvent("a", 1), "cursor-a");
    queue.enqueue(makeEvent("b", 2), "cursor-b");
    queue.enqueue(makeEvent("c", 3), "cursor-c");
    // This should drop "a"
    queue.enqueue(makeEvent("d", 4), "cursor-d");

    expect(queue.size).toBe(3);
    expect(queue.dropped).toBe(1);
    // "a" is gone; "b", "c", "d" remain in FIFO order
    expect(queue.dequeue()?.payload.id).toBe("b");
    expect(queue.dequeue()?.payload.id).toBe("c");
    expect(queue.dequeue()?.payload.id).toBe("d");
  });

  it("is the default strategy when overflow is omitted", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 2 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.enqueue(makeEvent("c"), "cc"); // drops "a"

    expect(queue.dropped).toBe(1);
    expect(queue.peek()?.payload.id).toBe("b");
  });
});

describe("BoundedIngestionQueue – overflow: drop-newest", () => {
  it("discards the incoming event when the queue is full", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 3,
      overflow: "drop-newest",
    });
    queue.enqueue(makeEvent("a", 1), "cursor-a");
    queue.enqueue(makeEvent("b", 2), "cursor-b");
    queue.enqueue(makeEvent("c", 3), "cursor-c");
    // This should be dropped
    queue.enqueue(makeEvent("d", 4), "cursor-d");

    expect(queue.size).toBe(3);
    expect(queue.dropped).toBe(1);
    // The original three events are still present
    expect(queue.dequeue()?.payload.id).toBe("a");
    expect(queue.dequeue()?.payload.id).toBe("b");
    expect(queue.dequeue()?.payload.id).toBe("c");
  });
});

describe("BoundedIngestionQueue – overflow: throw", () => {
  it("throws QueueFullError when the queue is at capacity", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 2,
      overflow: "throw",
    });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");

    expect(() => queue.enqueue(makeEvent("c"), "cc")).toThrow(QueueFullError);
  });

  it("QueueFullError message contains the capacity", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 5,
      overflow: "throw",
    });
    for (let i = 0; i < 5; i++) queue.enqueue(makeEvent(`e${i}`), `c${i}`);

    let caught: unknown;
    try {
      queue.enqueue(makeEvent("over"), "cover");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(QueueFullError);
    expect((caught as QueueFullError).message).toContain("5");
    expect((caught as QueueFullError).name).toBe("QueueFullError");
  });

  it("does not increment dropped when throwing", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 1,
      overflow: "throw",
    });
    queue.enqueue(makeEvent("a"), "ca");

    try {
      queue.enqueue(makeEvent("b"), "cb");
    } catch {
      // expected
    }

    expect(queue.dropped).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// dropped counter
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – dropped counter", () => {
  it("increments for each dropped-oldest event", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 2 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.enqueue(makeEvent("c"), "cc"); // +1
    queue.enqueue(makeEvent("d"), "cd"); // +1

    expect(queue.dropped).toBe(2);
  });

  it("increments for each dropped-newest event", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 2,
      overflow: "drop-newest",
    });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.enqueue(makeEvent("c"), "cc"); // +1
    queue.enqueue(makeEvent("d"), "cd"); // +1

    expect(queue.dropped).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// dequeue – FIFO order
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – dequeue", () => {
  it("returns events in FIFO order", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    const ids = ["first", "second", "third"];
    ids.forEach((id, i) => queue.enqueue(makeEvent(id, i), `c${i}`));

    expect(queue.dequeue()?.payload.id).toBe("first");
    expect(queue.dequeue()?.payload.id).toBe("second");
    expect(queue.dequeue()?.payload.id).toBe("third");
  });

  it("returns undefined when empty", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    expect(queue.dequeue()).toBeUndefined();
  });

  it("decrements size after each dequeue", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 3 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.dequeue();
    expect(queue.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// ack() – cursor checkpointing
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – ack()", () => {
  it("checkpoints the cursor via MemoryCursorStore", async () => {
    const store = new MemoryCursorStore();
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 10,
      cursorStore: store,
      cursorKey: "test-stream",
    });

    queue.enqueue(makeEvent("e1"), "cursor-100");
    const item = queue.dequeue()!;
    await queue.ack(item.cursor);

    const saved = await store.load("test-stream");
    expect(saved).toBe("cursor-100");
  });

  it("checkpoints the latest ack'd cursor", async () => {
    const store = new MemoryCursorStore();
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 10,
      cursorStore: store,
      cursorKey: "my-key",
    });

    queue.enqueue(makeEvent("e1"), "pos-1");
    queue.enqueue(makeEvent("e2"), "pos-2");

    const first = queue.dequeue()!;
    await queue.ack(first.cursor);

    const second = queue.dequeue()!;
    await queue.ack(second.cursor);

    expect(await store.load("my-key")).toBe("pos-2");
  });

  it("is a no-op when no cursor store is configured", async () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("e"), "cursor-x");
    const item = queue.dequeue()!;
    // Should not throw
    await expect(queue.ack(item.cursor)).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// drain()
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – drain()", () => {
  it("returns all queued events", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.enqueue(makeEvent("c"), "cc");

    const drained = queue.drain();
    expect(drained).toHaveLength(3);
    expect(drained[0].payload.id).toBe("a");
    expect(drained[1].payload.id).toBe("b");
    expect(drained[2].payload.id).toBe("c");
  });

  it("empties the queue after draining", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.drain();
    expect(queue.size).toBe(0);
  });

  it("returns an empty array when the queue is already empty", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    expect(queue.drain()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Slow consumer scenario
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – slow consumer scenario", () => {
  it("keeps size at capacity when events arrive faster than they are consumed (drop-oldest)", () => {
    const capacity = 50;
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity, overflow: "drop-oldest" });

    // Simulate a burst of 200 events with no consumer running
    for (let i = 0; i < 200; i++) {
      queue.enqueue(makeEvent(`e${i}`, i), `cursor-${i}`);
    }

    // Size must never exceed capacity
    expect(queue.size).toBe(capacity);
    expect(queue.dropped).toBe(200 - capacity);
  });

  it("retains the most recent events under sustained overload (drop-oldest)", () => {
    const capacity = 3;
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity });

    for (let i = 0; i < 10; i++) {
      queue.enqueue(makeEvent(`e${i}`, i), `cursor-${i}`);
    }

    // The last `capacity` events should be in the queue
    const drained = queue.drain();
    expect(drained.map((d) => d.payload.id)).toEqual(["e7", "e8", "e9"]);
  });

  it("size never exceeds capacity under drop-newest overload", () => {
    const capacity = 10;
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity,
      overflow: "drop-newest",
    });

    for (let i = 0; i < 100; i++) {
      queue.enqueue(makeEvent(`e${i}`, i), `cursor-${i}`);
    }

    expect(queue.size).toBe(capacity);
  });
});

// ---------------------------------------------------------------------------
// stats()
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – stats()", () => {
  it("returns correct initial stats", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({
      capacity: 100,
      overflow: "drop-newest",
    });

    expect(queue.stats()).toEqual({
      size: 0,
      capacity: 100,
      dropped: 0,
      overflow: "drop-newest",
    });
  });

  it("reflects size and dropped after operations", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 3 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.enqueue(makeEvent("c"), "cc");
    queue.enqueue(makeEvent("d"), "cd"); // drops "a"

    expect(queue.stats()).toEqual({
      size: 3,
      capacity: 3,
      dropped: 1,
      overflow: "drop-oldest",
    });
  });

  it("size decreases after dequeue", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("x"), "cx");
    queue.dequeue();
    expect(queue.stats().size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// peek() and clear()
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – peek() and clear()", () => {
  it("peek returns the oldest event without removing it", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("first"), "cf");
    queue.enqueue(makeEvent("second"), "cs");

    expect(queue.peek()?.payload.id).toBe("first");
    expect(queue.size).toBe(2);
  });

  it("peek returns undefined on an empty queue", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    expect(queue.peek()).toBeUndefined();
  });

  it("clear empties the queue without returning events", () => {
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("a"), "ca");
    queue.enqueue(makeEvent("b"), "cb");
    queue.clear();
    expect(queue.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// enqueuedAt timestamp
// ---------------------------------------------------------------------------

describe("BoundedIngestionQueue – enqueuedAt", () => {
  it("records the enqueue timestamp", () => {
    const before = Date.now();
    const queue = createBoundedIngestionQueue<TestEvent>({ capacity: 5 });
    queue.enqueue(makeEvent("ts"), "cts");
    const after = Date.now();

    const item = queue.dequeue()!;
    expect(item.enqueuedAt).toBeGreaterThanOrEqual(before);
    expect(item.enqueuedAt).toBeLessThanOrEqual(after);
  });
});
