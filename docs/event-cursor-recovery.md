# Event Cursor Recovery Guide

Consumers of Soroban contract event streams must survive process restarts and
network disconnects without skipping events or processing them twice. This guide
explains how `CursorStore` and `PersistentEventDeduplicationStore` from
`sorokit-core` work together to make that guarantee explicit.

## Cursor semantics

A cursor is an opaque string returned by Horizon or the Soroban RPC that
identifies a position in an event stream. The two properties that matter:

- **Ordering is guaranteed by the server.** Do not parse or compare cursors
  numerically — treat them as black-box tokens.
- **Advance only after successful processing.** Save the cursor to your store
  only after your application has durably handled the event. Saving the cursor
  first and then crashing causes a silent skip; saving it after a failure causes
  a replay, which is recoverable.

## `CursorStore` implementations

| Class | Persistence | Use case |
|---|---|---|
| `MemoryCursorStore` | None — resets on restart | Tests, SSR, ephemeral workers |
| `LocalStorageCursorStore` | Browser `localStorage` | Client-side apps |
| `createCursorStore()` | `localStorage` in browsers, memory elsewhere | General-purpose default |

```ts
import { createCursorStore, MemoryCursorStore } from "sorokit-core";

// Browser: persists across page reloads
const store = createCursorStore();

// Node / SSR: in-memory, explicitly ephemeral
const store = new MemoryCursorStore();
```

Assign one cursor key per logical stream so separate consumers do not interfere:

```ts
await store.save("contract:transfer:GCABC", latestCursor);
const resumeFrom = await store.load("contract:transfer:GCABC");
```

## Recovery scenario

```
 First run                    Disconnect      Reconnect
 ─────────────────────────────────────────────────────
 E1 → process → save cursor
 E2 → process → save cursor
 E3 → process → crash (cursor NOT saved)
                              ✗ disconnect
                                              load cursor → "cursor:E2"
                                              replay from E2 → E2, E3, E4 …
```

After a crash mid-event, the consumer replays from the last saved cursor. E2 is
replayed. Without deduplication the application processes E2 twice; with
`PersistentEventDeduplicationStore` it is filtered out and only E3 and beyond
are processed.

### Code

> **Network requirement:** the snippet below calls `client.contract.streamEvents`
> which requires a live Soroban RPC endpoint. Use testnet credentials or mock
> `streamEvents` in tests.

```ts
import {
  createCursorStore,
  PersistentEventDeduplicationStore,
} from "sorokit-core";

const STREAM_KEY = "contract:transfer:GCABC…";

const cursorStore = createCursorStore();
const dedup = new PersistentEventDeduplicationStore();

const resumeCursor = await cursorStore.load(STREAM_KEY);

// client.contract.streamEvents is a hypothetical streaming helper;
// replace with the streaming API your integration uses.
client.contract.streamEvents(
  { contractId: "CCABC…", cursor: resumeCursor },
  async (event) => {
    const eventId = `${event.ledger}:${event.id}`;

    // Idempotency check — skip events already processed in a prior run.
    if (await dedup.has(eventId)) return;

    // --- process the event ---
    await yourHandler(event);

    // Record AFTER processing so a crash here causes a replay, not a skip.
    await dedup.add(eventId);
    await cursorStore.save(STREAM_KEY, event.pagingToken);
  },
);
```

## Idempotent consumer pattern

The ordering rule `dedup.add` → `cursorStore.save` is intentional:

1. If the process crashes after `yourHandler` but before `dedup.add`, the event
   is replayed on reconnect. `yourHandler` runs twice — ensure it is idempotent.
2. If it crashes after `dedup.add` but before `cursorStore.save`, the cursor
   stays behind and the same event is delivered again. `dedup.has` filters it
   out with no visible effect.

Never advance the cursor before confirming the event is durably handled.

## TTL and eviction

`PersistentEventDeduplicationStore` accepts two constructor parameters:

```ts
new PersistentEventDeduplicationStore(
  10_000,          // maxSize: evict oldest entries once this many IDs are tracked
  60 * 60 * 1000,  // ttlMs:   evict entries older than this many milliseconds
);
```

Tune `ttlMs` to cover the furthest-behind cursor position you might replay from.
If a consumer can lag up to two hours, set `ttlMs` to at least `2 * 60 * 60 * 1000`.

## Recovery test scenario with duplicate events

The key assertion: an event ID seen before the disconnect must not be processed
again after reconnect.

```ts
// Mocked — no network required.
const dedup = new PersistentEventDeduplicationStore();
const processed: string[] = [];

async function handle(id: string) {
  if (await dedup.has(id)) return;
  processed.push(id);
  await dedup.add(id);
}

// First run: E1, E2, E3 — crash after E2 is dedup'd.
await handle("E1");
await handle("E2");
// E3 processing crashes before dedup.add — not recorded.

// Reconnect: replay delivers E2, E3, E4.
await handle("E2"); // already in dedup → skipped
await handle("E3"); // new → processed
await handle("E4"); // new → processed

// E1 and E2 appear exactly once despite the overlap.
console.assert(processed.join(",") === "E1,E2,E3,E4");
```

## See also

- [Recipe 13 — Real-Time Balance Alerts and Streaming](recipes/13-balance-alerts-streaming.md)
- [`src/streaming/cursorStore.ts`](../src/streaming/cursorStore.ts) — full source for `CursorStore`, `MemoryCursorStore`, `LocalStorageCursorStore`, and `PersistentEventDeduplicationStore`
