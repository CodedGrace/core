# Persist Event Stream Cursors Safely Across Process Restarts

An in-memory stream position is lost on every process restart. Without persistence,
the two failure modes are:

- **Missed events** — if the cursor is committed before processing, a crash between
  commit and processing causes events to disappear silently.
- **Unbounded replay** — if the cursor is never persisted, every restart replays all
  events from the beginning, applying side effects multiple times.

The safe ordering is: **process first, then commit**.

## Runtime assumptions

- Node.js 18+ (or any async-iterable-capable runtime).
- The `CursorStore` backing the checkpoint must survive process restarts. The built-in
  `MemoryCursorStore` is suitable only for tests. `LocalStorageCursorStore` works in
  browser-side applications. For server deployments use a Redis or database-backed
  implementation (see below).
- `processEvent` must be **idempotent** (or use `PersistentEventDeduplicationStore`)
  because at-least-once delivery means a crash between processing and commit causes
  the event to replay on the next start.

## The CursorStore contract

```ts
export interface CursorStore {
  save(key: string, cursor: string): Promise<void>;
  load(key: string): Promise<string | undefined>;
  clear(key?: string): Promise<void>;
}
```

`save` and `load` are the only two operations `runCheckpointedStream` calls.
Any object satisfying this interface can back the checkpoint.

## runCheckpointedStream

```ts
import {
  runCheckpointedStream,
  MemoryCursorStore,
  createCursorStore,
} from "sorokit-core";

// Production: use a durable store (see below).
// Development/tests: in-memory store is fine.
const store = createCursorStore();

const result = await runCheckpointedStream({
  storeKey:    "payments:mainnet",   // unique, stable key per stream
  store,
  startCursor: "now",                // used only when no stored cursor exists
  signal:      abortController.signal,
  source: async function* (cursor, signal) {
    // Open the Horizon payments stream from the given cursor.
    for await (const payment of streamPayments(cursor, signal)) {
      yield [payment, payment.paging_token];
    }
  },
  processEvent: async (payment) => {
    // Apply your side effect here.
    // The cursor is NOT committed until this returns successfully.
    await savePaymentToDatabase(payment);
  },
});

console.log(`processed ${result.processed} events, cursor now at ${result.cursor}`);
```

### What happens on restart

1. `runCheckpointedStream` calls `store.load("payments:mainnet")`.
2. If a cursor is found, it passes that cursor to `source` — skipping already-processed events.
3. If no cursor is found (first run), `startCursor` ("now" in the example) is used.

### What happens when processEvent throws

The cursor is not committed. The error propagates to the caller. On the next run,
`store.load` returns the last successfully committed cursor, so the failing event
is retried.

```
run 1:  event A → process ✓ → commit c1
        event B → process ✗ → cursor stays at c1, error thrown

run 2:  load → c1
        event B → process ✓ → commit c2
        event C → process ✓ → commit c3
```

## At-least-once delivery

A crash between `processEvent` returning and `store.save` completing causes the
event to be delivered again on restart. Your handler must either be idempotent
or use `PersistentEventDeduplicationStore`:

```ts
import { PersistentEventDeduplicationStore } from "sorokit-core";

const dedup = new PersistentEventDeduplicationStore();

await runCheckpointedStream({
  // …
  processEvent: async (payment) => {
    if (await dedup.has(payment.id)) return; // already processed
    await savePaymentToDatabase(payment);
    await dedup.add(payment.id);
  },
});
```

## Durable store implementations

### Redis

```ts
import type { CursorStore } from "sorokit-core";
import { createClient } from "redis";

export class RedisCursorStore implements CursorStore {
  constructor(private readonly client: ReturnType<typeof createClient>) {}

  async save(key: string, cursor: string): Promise<void> {
    await this.client.set(`sorokit:cursor:${key}`, cursor);
  }

  async load(key: string): Promise<string | undefined> {
    return (await this.client.get(`sorokit:cursor:${key}`)) ?? undefined;
  }

  async clear(key?: string): Promise<void> {
    if (key !== undefined) {
      await this.client.del(`sorokit:cursor:${key}`);
    } else {
      const keys = await this.client.keys("sorokit:cursor:*");
      if (keys.length > 0) await this.client.del(keys);
    }
  }
}
```

### Postgres

```ts
import type { CursorStore } from "sorokit-core";

export class PostgresCursorStore implements CursorStore {
  constructor(private readonly db: { query(sql: string, params: unknown[]): Promise<{ rows: Array<{ cursor: string }> }> }) {}

  async save(key: string, cursor: string): Promise<void> {
    await this.db.query(
      `INSERT INTO stream_cursors (key, cursor)
       VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET cursor = EXCLUDED.cursor`,
      [key, cursor],
    );
  }

  async load(key: string): Promise<string | undefined> {
    const { rows } = await this.db.query(
      "SELECT cursor FROM stream_cursors WHERE key = $1",
      [key],
    );
    return rows[0]?.cursor;
  }

  async clear(key?: string): Promise<void> {
    if (key !== undefined) {
      await this.db.query("DELETE FROM stream_cursors WHERE key = $1", [key]);
    } else {
      await this.db.query("DELETE FROM stream_cursors", []);
    }
  }
}
```

## Failure behavior

- If `store.load` throws, the error propagates before any event is consumed.
- If `store.save` throws after `processEvent`, the error propagates. The event
  was processed but not committed — the next run will replay and re-process it
  (at-least-once).
- If `source` throws or the async iterable closes unexpectedly, the last
  successfully committed cursor is preserved.

## Configuration reference

| Option | Required | Description |
|---|---|---|
| `storeKey` | Yes | Stable unique key per stream (e.g. `"payments:mainnet"`). |
| `store` | Yes | `CursorStore` implementation. |
| `startCursor` | Yes | Cursor to use on first run when no stored position exists. |
| `source` | Yes | Async generator returning `[event, nextCursor]` pairs. |
| `processEvent` | Yes | Called per event; cursor commits only after this succeeds. |
| `signal` | No | `AbortSignal` to stop iteration cleanly. |

## See also

- [Server memory guidance](./server-subscription-memory.md) — keeping subscription state bounded
- [Streaming recipe](./recipes/13-balance-alerts-streaming.md) — `AbortController` teardown patterns
- [Webhook delivery](./webhook-delivery.md) — idempotency patterns for event consumers
