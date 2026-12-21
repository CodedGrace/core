# Event Archival Operational Runbook

This runbook covers production deployment, retention policy, duplicate handling, restart recovery, and observability for the contract event archival system. It supplements the [contract-event-archival.md](./contract-event-archival.md) API reference.

## Configuration

### Minimum viable production setup

```typescript
import {
  EventArchivalManager,
  type EventArchiveStorage,
  type ArchivedContractEvent,
  type EventArchiveQuery,
  type ArchiveQueryResult,
  type EventAggregation,
  type StorageStats,
} from "sorokit-core";
import type { SorokitResult } from "sorokit-core/shared";
import { ok, err, SorokitErrorCode } from "sorokit-core/shared";

// 1. Implement the storage adapter for your backend.
//    This example sketches a PostgreSQL adapter; substitute your own.
class PostgresEventStorage implements EventArchiveStorage {
  constructor(private readonly db: /* your DB client type */ unknown) {}

  async store(events: ArchivedContractEvent[]): Promise<SorokitResult<void>> {
    try {
      // INSERT ... ON CONFLICT (id) DO NOTHING
      // The storage adapter is responsible for deduplication at the DB level.
      await (this.db as any).batchInsert("contract_events", events, { onConflict: "ignore" });
      return ok(undefined);
    } catch (cause) {
      return err(SorokitErrorCode.INTERNAL, cause instanceof Error ? cause.message : String(cause), cause);
    }
  }

  async query(query: EventArchiveQuery): Promise<SorokitResult<ArchiveQueryResult>> {
    // Implement full query with filters, ordering, and pagination.
    // See types.ts for the full EventArchiveQuery shape.
    return ok({ events: [], pagination: { total: 0, count: 0, offset: 0, limit: query.limit ?? 100, hasMore: false } });
  }

  async aggregate(query: EventArchiveQuery, intervalMs?: number): Promise<SorokitResult<EventAggregation>> {
    return ok({ total: 0, byType: [] });
  }

  async delete(query: EventArchiveQuery): Promise<SorokitResult<number>> {
    return ok(0);
  }

  async exists(eventId: string): Promise<boolean> {
    return false;
  }

  async getStats(): Promise<SorokitResult<StorageStats>> {
    return ok({ totalEvents: 0, uniqueContracts: 0 });
  }
}

// 2. Configure the archival manager with an error handler.
const storage = new PostgresEventStorage(/* db client */);

const manager = new EventArchivalManager(storage, {
  batchSize: 100,       // flush every 100 events
  deduplicate: true,    // SDK-level deduplication before hitting storage

  onStorageError: (error, failedEvents) => {
    // REQUIRED in production: never silently swallow storage failures.
    logger.error("event archival storage failure", {
      error: error.message,
      count: failedEvents.length,
      ids: failedEvents.map((e) => e.id),
    });
    // Optionally push to a dead-letter queue for manual replay.
    deadLetterQueue.push(...failedEvents);
  },
});
```

### Configuration reference

| Option | Type | Default | Notes |
|--------|------|---------|-------|
| `batchSize` | `number` | `50` | Events buffered before a storage flush. Increase for high-throughput contracts; decrease to reduce per-batch latency. |
| `deduplicate` | `boolean` | `true` | Checks the SDK-level seen-event set before passing to storage. Keep enabled in production; the storage adapter should also enforce a unique constraint on `id`. |
| `onStorageError` | `function` | `undefined` | Called when a storage flush fails. **Required in production.** Failure to provide this means storage errors are silently dropped. |

## Starting and stopping archival

```typescript
// Start archiving — requires a live Horizon URL.
// Network requirement: horizonUrl must be reachable from the process.
const result = await manager.archiveContractEvents(
  "CABC123...",   // contract address
  undefined,       // optional ContractEventFilter
  {
    horizonUrl: "https://horizon-testnet.stellar.org",
    intervalMs: 2000, // polling interval in ms
  },
);

if (result.status === "error") {
  // Archival setup failed (bad contract address, unreachable RPC, etc.)
  logger.error("failed to start archival", { code: result.error.code, msg: result.error.message });
  process.exit(1);
}

const subscription = result.data;

// Graceful shutdown: stop archiving before the process exits.
process.on("SIGTERM", () => {
  subscription.unsubscribe();
  logger.info("archival subscription stopped");
  process.exit(0);
});
```

**Shutdown requirement:** always call `subscription.unsubscribe()` before exiting. Without it, the SSE connection is not cleanly closed and the remote server may hold the connection open until its own timeout.

## Retention policy

### Scheduled deletion

Run a deletion job on a schedule (e.g. daily at 00:00 UTC). The `deleteArchivedEvents` method returns the number of deleted rows so you can log the volume:

```typescript
async function runRetentionJob(
  manager: EventArchivalManager,
  retentionDays: number,
): Promise<void> {
  const cutoff = Date.now() - retentionDays * 86_400_000;

  const result = await manager.deleteArchivedEvents({
    toTimestamp: cutoff,
  });

  if (result.status === "error") {
    logger.error("retention job failed", { error: result.error.message });
    return;
  }

  logger.info("retention job complete", { deleted: result.data, cutoffMs: cutoff });
}

// Example: retain 90 days
setInterval(() => runRetentionJob(manager, 90), 86_400_000);
```

### Retention guidance by use case

| Use case | Recommended retention | Rationale |
|----------|-----------------------|-----------|
| Analytics dashboard | 90 days | Covers quarter-over-quarter comparisons |
| Compliance / audit trail | 7 years (legal minimum varies by jurisdiction) | Regulatory requirement |
| Debug replay | 7–14 days | Short-lived operational need |
| Fee analysis | 30 days | Monthly billing cycles |

## Duplicate handling

### Two-layer deduplication

The SDK implements two layers:

1. **In-flight deduplication** (SDK layer): when `deduplicate: true`, the `EventArchivalManager` tracks event IDs seen in the current session. If the same event arrives twice before a flush, it is dropped before reaching storage. This handles common SSE reconnect scenarios.

2. **Storage deduplication** (storage adapter layer): the storage adapter should enforce a unique constraint on the event `id` field. For PostgreSQL: `ON CONFLICT (id) DO NOTHING`. For MongoDB: a unique index on `id`. This handles cross-session duplicates (e.g. process restart).

### Why both layers?

The SDK-level check is fast (in-memory) but is reset on process restart. The storage-level constraint is durable but incurs a database round-trip. Using both minimises unnecessary database writes while guaranteeing no duplicate persists across restarts.

### Idempotency guarantee

An event is considered a duplicate if its `id` field matches an already-stored event. The `id` is set by the Stellar RPC layer and is stable across reconnects — the same event will always have the same `id`. Do not generate your own IDs for events.

## Restart recovery

### Cursor-based recovery

After a process restart, the archival manager begins streaming from the latest events. To avoid gaps, persist the last-seen cursor before shutdown and resume from it on startup:

```typescript
import { MemoryCursorStore } from "sorokit-core";
// For production: use a persistent store backed by your database or Redis.
// MemoryCursorStore is shown for illustration only.
const cursorStore = new MemoryCursorStore();
const CURSOR_KEY = `archival:${contractId}`;

// Before starting the subscription, check for a saved cursor.
const savedCursor = await cursorStore.load(CURSOR_KEY);

const result = await manager.archiveContractEvents(
  contractId,
  undefined,
  {
    horizonUrl: "https://horizon-testnet.stellar.org",
    // Pass the saved cursor if available.
    ...(savedCursor ? { cursor: savedCursor } : {}),
  },
);

// Periodically save the latest cursor so restarts can resume.
// (Implement onCursor in your manager wrapper as appropriate.)
```

### What happens without a cursor

Without a saved cursor, the subscription starts from the current ledger. Events emitted between shutdown and restart are not automatically backfilled. For audit-critical workloads, implement cursor persistence using the `CursorStore` interface exported by the SDK.

### Recovery checklist after an unexpected crash

1. Check `onStorageError` logs for failed batches. Each log entry includes the event IDs — replay them from your dead-letter queue if needed.
2. Query storage for the highest `ledger` value: `manager.queryArchivedEvents({ orderBy: "ledger", order: "desc", limit: 1 })`.
3. Use that ledger as the resume point to request any missed events from Horizon's `/soroban/rpc` `getEvents` endpoint (outside this SDK).
4. Re-ingest the recovered events by calling `storage.store(events)` directly — deduplication will prevent double-writes.

## Observability

### Archival stats

Poll `subscription.getStats()` periodically and emit to your metrics backend:

```typescript
setInterval(() => {
  const stats = subscription.getStats();
  metrics.gauge("sorokit.archival.archived_count", stats.archivedCount);
  metrics.gauge("sorokit.archival.duplicate_count", stats.duplicateCount);
  metrics.gauge("sorokit.archival.error_count", stats.errorCount);
  if (stats.lastArchivedAt) {
    const lagMs = Date.now() - stats.lastArchivedAt;
    metrics.gauge("sorokit.archival.lag_ms", lagMs);
  }
}, 30_000);
```

### Storage health

```typescript
setInterval(async () => {
  const result = await manager.getStorageStats();
  if (result.status === "error") {
    logger.error("storage health check failed", { error: result.error.message });
    return;
  }
  const s = result.data;
  metrics.gauge("sorokit.archival.storage.total_events", s.totalEvents);
  metrics.gauge("sorokit.archival.storage.unique_contracts", s.uniqueContracts);
  if (s.storageSizeBytes !== undefined) {
    metrics.gauge("sorokit.archival.storage.bytes", s.storageSizeBytes);
  }
}, 60_000);
```

### Alerting thresholds (suggested)

| Metric | Warning | Critical | Action |
|--------|---------|----------|--------|
| `error_count` increase | +1 in 5 min | +5 in 5 min | Check `onStorageError` logs |
| `lag_ms` | > 30 s | > 5 min | Check Horizon connectivity |
| `storage.total_events` | > 10 M | > 50 M | Run retention job |
| `duplicate_count` rate | > 10/min | > 100/min | Investigate reconnect loop |

## Failure modes

| Failure | Symptom | Recovery |
|---------|---------|----------|
| Storage adapter throws | `onStorageError` is called; events move to dead-letter queue | Restore storage, replay from DLQ |
| Horizon RPC unreachable | Subscription silently pauses (no events received) | Check Horizon availability; `unsubscribe()` and restart |
| Process crash mid-batch | Batch not flushed; events may be lost | Resume from last cursor; check for gaps using ledger query above |
| Clock skew on timestamp | Events ordered incorrectly by timestamp | Use `orderBy: "ledger"` for deterministic ordering |
| Duplicate events on reconnect | `duplicate_count` spikes | Normal behaviour — SDK deduplication handles this automatically |

## Implementation notes

- All archival operations return `SorokitResult<T>`. Never ignore `status === "error"` in a production operator.
- `InMemoryEventArchiveStorage` is not suitable for production: data is lost on restart and memory grows without bound.
- The `EventArchivalManager` does not persist cursors internally. Cursor persistence is the caller's responsibility.
- The polling interval (`intervalMs`) determines maximum archival latency, not event delivery latency. Soroban contract events are finalized at ledger close (~5 s on mainnet).
