# Bounded Ingestion Queue for Stellar Event Consumers

When you stream account or contract events from Horizon or Soroban RPC, the
event source can produce events faster than your downstream consumer (database,
message broker, analytics pipeline) can process them. Without a capacity limit,
the in-process buffer grows without bound until the Node.js process runs out of
memory and crashes, taking the stream cursor with it.

`BoundedIngestionQueue` gives you a fixed-capacity FIFO queue with an explicit
overflow strategy and integrated cursor checkpointing so the stream always
resumes from the last acknowledged position after a restart.

---

## Why unbounded queues cause problems

```
Horizon ──────────────► in-memory array ──────────► slow DB writer
 (fast)                  (no limit)                  (bottleneck)
```

If the DB writer falls behind, the array keeps growing. At peak load you may
accumulate millions of events before the process is killed by the OS OOM killer.
On restart, you have no reliable cursor, so you must replay from scratch or
accept a gap.

A bounded queue trades off some events (via a chosen drop strategy) for a stable
memory footprint and a reliable cursor.

---

## Installation and import

```ts
import {
  createBoundedIngestionQueue,
  BoundedIngestionQueue,
  QueueFullError,
} from "sorokit-core";
import type { BoundedQueueConfig, OverflowStrategy, QueuedEvent } from "sorokit-core";
```

---

## Configuring capacity and overflow strategy

```ts
import { createBoundedIngestionQueue } from "sorokit-core";
import { MemoryCursorStore } from "sorokit-core";

const store = new MemoryCursorStore();

const queue = createBoundedIngestionQueue<MyEvent>({
  capacity: 1_000,         // hold at most 1 000 unprocessed events
  overflow: "drop-oldest", // when full, discard the oldest to make room (default)
  cursorStore: store,
  cursorKey: "contract-events",
});
```

### Overflow strategies

| Strategy | Behaviour when full | Use when |
|---|---|---|
| `"drop-oldest"` (default) | Remove the front item, enqueue the new one | Keeping the stream _current_ matters more than completeness |
| `"drop-newest"` | Discard the incoming event | Preserving earlier state snapshots matters more |
| `"throw"` | Throw `QueueFullError` synchronously | You want explicit backpressure control in the calling code |

---

## Event ingestion loop with ack() and cursor checkpointing

```ts
import { createBoundedIngestionQueue, MemoryCursorStore } from "sorokit-core";
import { subscribeContractEvents } from "sorokit-core";

type ContractEvent = { id: string; topic: string[]; data: unknown };

const store = new MemoryCursorStore();
const queue = createBoundedIngestionQueue<ContractEvent>({
  capacity: 500,
  overflow: "drop-oldest",
  cursorStore: store,
  cursorKey: "my-contract-stream",
});

// Resume from the last checkpointed position
const startCursor = await store.load("my-contract-stream");

// Feed the queue from the event stream
subscribeContractEvents({
  contractId: "CXXX...",
  startCursor,
  onEvent(event) {
    queue.enqueue(event, event.id);
  },
});

// Drain the queue in a separate async loop
async function consume() {
  while (true) {
    const item = queue.dequeue();
    if (!item) {
      await new Promise((r) => setTimeout(r, 50)); // back off when empty
      continue;
    }

    try {
      await saveToDatabase(item.payload);
      // Checkpoint: next restart picks up after this event
      await queue.ack(item.cursor);
    } catch (err) {
      console.error("DB write failed; event will not be re-queued", err);
      // Depending on your requirements you can push the item back or stop.
    }
  }
}

consume();
```

Calling `ack(cursor)` after a successful database write checkpoints the cursor
via the configured `CursorStore`. On the next process start, `store.load(key)`
returns that cursor and the stream subscription skips already-processed events.

---

## Slow-consumer scenario

The queue absorbs bursts automatically. Under sustained overload the `dropped`
counter tells you how many events were lost:

```ts
const queue = createBoundedIngestionQueue<ContractEvent>({
  capacity: 1_000,
  overflow: "drop-oldest",
});

// Simulate 5 000 events arriving before the consumer starts
for (let i = 0; i < 5_000; i++) {
  queue.enqueue({ id: `evt-${i}`, topic: [], data: null }, `cursor-${i}`);
}

const { size, capacity, dropped } = queue.stats();
console.log(`size=${size} capacity=${capacity} dropped=${dropped}`);
// size=1000 capacity=1000 dropped=4000
```

The queue holds the 1 000 most-recent events; the 4 000 oldest were discarded.
No allocation beyond the 1 000-item cap occurred.

---

## Graceful shutdown with drain()

On `SIGTERM`, call `drain()` to retrieve every buffered event before the process
exits, then persist or forward them so nothing is silently lost:

```ts
process.on("SIGTERM", async () => {
  const pending = queue.drain();
  if (pending.length > 0) {
    console.log(`Flushing ${pending.length} buffered events before shutdown`);
    await saveToDatabase(pending.map((e) => e.payload));
    // Checkpoint the last event's cursor
    if (pending.length > 0) {
      await queue.ack(pending[pending.length - 1].cursor);
    }
  }
  process.exit(0);
});
```

---

## Monitoring with stats()

Log the queue stats periodically to catch sustained backpressure before it
causes data loss:

```ts
setInterval(() => {
  const { size, capacity, dropped, overflow } = queue.stats();
  console.log(
    `queue stats: size=${size}/${capacity} dropped=${dropped} overflow=${overflow}`,
  );
  if (dropped > 0) {
    metrics.increment("event_queue.dropped", dropped);
  }
}, 10_000);
```

---

## Cursor store integration for resumable streams

`BoundedIngestionQueue` accepts any object that satisfies the `CursorStore`
interface:

| Implementation | Best for |
|---|---|
| `MemoryCursorStore` | Tests, in-process restarts |
| `FileCursorStore` | Node.js servers that restart frequently |
| `LocalStorageCursorStore` | Browser applications |

```ts
import { FileCursorStore, createBoundedIngestionQueue } from "sorokit-core";

const store = new FileCursorStore("/var/data/cursors.json");
const queue = createBoundedIngestionQueue<MyEvent>({
  capacity: 2_000,
  cursorStore: store,
  cursorKey: "account-payments",
});

// On startup
const resumeFrom = await store.load("account-payments");
// Pass resumeFrom to your Horizon stream subscription
```

After every `ack()` call the cursor is atomically written to disk. If the
process crashes between two `ack()` calls, the stream resumes from the last
_acknowledged_ cursor, replaying at most the events that were in the queue at
the time of the crash — a bounded, predictable replay window rather than an
unbounded one.

---

## API reference

### `createBoundedIngestionQueue<T>(config)`

Factory function. Returns a `BoundedIngestionQueue<T>`.

### `BoundedQueueConfig`

| Field | Type | Default | Description |
|---|---|---|---|
| `capacity` | `number` | — (required) | Maximum number of events in the queue |
| `overflow` | `OverflowStrategy` | `"drop-oldest"` | What to do when the queue is full |
| `cursorStore` | `CursorStore` | `undefined` | Store for cursor checkpointing |
| `cursorKey` | `string` | `undefined` | Key within the cursor store |

### `BoundedIngestionQueue<T>` methods

| Method | Description |
|---|---|
| `enqueue(payload, cursor)` | Add an event; apply overflow strategy when full |
| `dequeue()` | Remove and return the oldest event |
| `ack(cursor)` | Checkpoint the cursor via the cursor store |
| `peek()` | Return the oldest event without removing it |
| `drain()` | Return and remove all events (for shutdown) |
| `clear()` | Remove all events without returning them |
| `stats()` | Snapshot of `size`, `capacity`, `dropped`, `overflow` |

### `QueueFullError`

Thrown by `enqueue()` when `overflow` is `"throw"`. Extends `Error`.
`error.name === "QueueFullError"`.
