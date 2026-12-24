# Event Archival: Retention and Replay Runbook

**Audience:** Server operators running sorokit-core backend services that persist Soroban contract events.  
**Last updated:** 2024  
**Related source:** `src/soroban/eventArchival/`

---

## Overview

Long-running event archives grow continuously. Without a plan, storage fills up, queries slow down, and recovery after an outage becomes guesswork. This runbook covers the four operational questions every operator needs to answer before going to production:

1. How fast will storage grow, and how much headroom do I need?
2. How long should I keep events, and where?
3. How do I back up and restore the archive?
4. How do I replay events or resume after a gap?

---

## 1. Storage Growth Estimation

### Event size

A typical archived contract event serialized to JSON is **400–800 bytes**. Complex events with large value payloads can reach 2 KB. For planning, use **600 bytes/event** as a baseline.

### Event rate

Stellar closes a ledger roughly every **5–6 seconds** (~14,400 ledgers/day). A busy contract on mainnet emits 2–10 events per ledger. A quiet contract emits 0–1.

| Scenario           | Events/ledger | Events/day  | Storage/day  | Storage/month |
|--------------------|:-------------:|:-----------:|:------------:|:-------------:|
| Quiet contract     | 1             | 14,400      | ~8.6 MB      | ~258 MB       |
| Moderate contract  | 5             | 72,000      | ~43 MB       | ~1.3 GB       |
| Busy contract      | 10            | 144,000     | ~86 MB       | ~2.6 GB       |
| High-volume DEX    | 50            | 720,000     | ~432 MB      | ~13 GB        |

### Monitoring the actual rate

```typescript
import { calculateArchivedEventRate } from "sorokit-core";

const rateResult = await calculateArchivedEventRate(storage, {
  contractIds: ["CONTRACT_ID"],
  fromTimestamp: Date.now() - 3_600_000, // last hour
});

if (rateResult.status === "ok") {
  console.log(`Current rate: ${rateResult.data.toFixed(2)} events/sec`);
}
```

Alert when the rate deviates more than 3× from your baseline — it usually signals a contract exploit, bot activity, or an ingestion bug causing duplicate writes.

---

## 2. Retention Policy Decisions

### Principle

Retain the minimum history that serves your query patterns. Every extra month of hot storage costs money and slows down range scans.

### Tiered retention

| Tier  | Age range    | Storage type         | Latency | Cost  |
|-------|-------------|----------------------|---------|-------|
| Hot   | 0–30 days   | In-memory / fast DB  | <10 ms  | High  |
| Warm  | 30–180 days | Compressed blob / S3 | <500 ms | Low   |
| Cold  | 180+ days   | Glacier / tape       | minutes | Minimal |

Move events between tiers with a nightly cron job. The `delete` method on `EventArchiveStorage` accepts a timestamp filter to remove events older than your hot-tier cutoff after export.

### Deleting old events

```typescript
const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000; // 30 days ago

const deleteResult = await manager.deleteArchivedEvents({
  contractIds: ["CONTRACT_ID"],
  toTimestamp: cutoff,
});

if (deleteResult.status === "ok") {
  console.log(`Deleted ${deleteResult.data} events older than 30 days`);
}
```

Run this inside a transaction on your persistent store (Postgres, SQLite). Log the deleted count so the value is auditable.

### Retention by contract class

Different contracts justify different retention windows:

- **Stablecoin / payment contracts:** Keep 2 years for compliance.
- **DEX / AMM contracts:** Keep 90 days hot; cold-archive indefinitely.
- **NFT contracts:** Sparse events; no practical cost to keep forever.
- **Test/dev contracts:** Delete after 7 days.

---

## 3. Backup and Restore Procedures

### Export to file

Export a time-bounded slice of events before trimming the hot tier. This creates a portable NDJSON file (one JSON object per line).

```typescript
import fs from "node:fs";
import { queryContractEventArchive } from "sorokit-core";

async function exportToFile(
  storage: EventArchiveStorage,
  contractId: string,
  fromTimestamp: number,
  toTimestamp: number,
  outputPath: string
): Promise<void> {
  const stream = fs.createWriteStream(outputPath, { flags: "a" });
  let offset = 0;
  const limit = 1000;

  while (true) {
    const result = await queryContractEventArchive(storage, {
      contractIds: [contractId],
      fromTimestamp,
      toTimestamp,
      limit,
      offset,
      order: "asc",
      orderBy: "ledger",
    });

    if (result.status === "error") throw new Error(result.error.message);

    for (const event of result.data.events) {
      stream.write(JSON.stringify(event) + "\n");
    }

    if (!result.data.pagination.hasMore) break;
    offset += limit;
  }

  stream.end();
  console.log(`Exported ${offset} events to ${outputPath}`);
}
```

### Export to S3

Pipe the NDJSON file above to S3 with the AWS CLI:

```bash
# Export today's events
node export-events.js > /tmp/events-$(date +%Y-%m-%d).ndjson

# Upload to S3 (enable server-side encryption)
aws s3 cp /tmp/events-$(date +%Y-%m-%d).ndjson \
  s3://my-bucket/events/CONTRACT_ID/$(date +%Y/%m/%d)/events.ndjson.gz \
  --sse AES256 \
  --content-encoding gzip

# Verify upload
aws s3 ls s3://my-bucket/events/CONTRACT_ID/$(date +%Y/%m/%d)/
```

Name files by `CONTRACT_ID/YYYY/MM/DD` so you can restore a specific day without scanning the entire bucket.

### Restore from backup

```typescript
import readline from "node:readline";
import fs from "node:fs";

async function importFromFile(
  storage: EventArchiveStorage,
  inputPath: string,
  batchSize = 500
): Promise<number> {
  const rl = readline.createInterface({ input: fs.createReadStream(inputPath) });
  let batch: ArchivedContractEvent[] = [];
  let totalRestored = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    batch.push(JSON.parse(line) as ArchivedContractEvent);

    if (batch.length >= batchSize) {
      const result = await storage.store(batch);
      if (result.status === "error") throw new Error(result.error.message);
      totalRestored += batch.length;
      batch = [];
    }
  }

  if (batch.length > 0) {
    const result = await storage.store(batch);
    if (result.status === "error") throw new Error(result.error.message);
    totalRestored += batch.length;
  }

  return totalRestored;
}
```

Always enable deduplication (`deduplicate: true`) when restoring — backup files may overlap with events already in hot storage if you restore a partial day.

---

## 4. Event Replay Procedure

Replay means re-emitting archived events to a downstream consumer (analytics pipeline, audit log, webhook fan-out) as if they had just arrived.

### Replay by ledger range

```typescript
import { queryContractEventArchive } from "sorokit-core";

async function* replayLedgerRange(
  storage: EventArchiveStorage,
  contractId: string,
  fromLedger: number,
  toLedger: number,
  batchSize = 200
): AsyncGenerator<ArchivedContractEvent[]> {
  let offset = 0;

  while (true) {
    const result = await queryContractEventArchive(storage, {
      contractIds: [contractId],
      fromLedger,
      toLedger,
      limit: batchSize,
      offset,
      order: "asc",
      orderBy: "ledger",
    });

    if (result.status === "error") throw new Error(result.error.message);

    if (result.data.events.length > 0) {
      yield result.data.events;
    }

    if (!result.data.pagination.hasMore) break;
    offset += batchSize;
  }
}

// Usage
for await (const batch of replayLedgerRange(storage, "CONTRACT_ID", 50_000, 55_000)) {
  for (const event of batch) {
    await myDownstreamConsumer.process(event);
  }
  console.log(`Replayed ${batch.length} events, last ledger: ${batch.at(-1)?.ledger}`);
}
```

Replay is idempotent as long as your downstream consumer deduplicates on `event.id`. If it does not, add an idempotency layer before calling `myDownstreamConsumer.process`.

### Checkpoint your replay cursor

Write the last-replayed ledger to a durable checkpoint so you can resume after an interruption:

```typescript
let lastLedger = await readCheckpoint("replay-cursor");

for await (const batch of replayLedgerRange(storage, "CONTRACT_ID", lastLedger + 1, targetLedger)) {
  for (const event of batch) {
    await myDownstreamConsumer.process(event);
  }
  lastLedger = batch.at(-1)!.ledger;
  await writeCheckpoint("replay-cursor", lastLedger);
}
```

---

## 5. Cursor Recovery

The archival subscription tracks the newest ledger it has seen. If the process restarts or the network drops, the cursor may be stale — the archive has a gap from the last-seen ledger to the current ledger.

### Detecting a gap

```typescript
const statsResult = await manager.getStorageStats();
if (statsResult.status === "ok") {
  const { newestTimestamp } = statsResult.data;
  const lagMs = Date.now() - (newestTimestamp ?? 0);

  if (lagMs > 60_000) { // more than 60 seconds behind
    console.warn(`Archive lag: ${(lagMs / 1000).toFixed(0)}s — possible cursor gap`);
  }
}
```

### Recovering after a gap

1. **Identify the gap boundaries.** Query the archive for the newest event ledger. The gap runs from that ledger to the current ledger on the network.

2. **Backfill via historical query.** Use the Horizon `GET /contracts/{id}/events?cursor=...` endpoint to fetch the missed ledger range, convert each event to `ArchivedContractEvent`, and store them directly.

3. **Resume the live subscription.** Restart the archival manager. It will resume from the network's current ledger. The backfill handled the gap.

4. **Verify no events were lost.** Query the archive for a contiguous ledger range spanning the gap window. Confirm the event count matches expectations from the network's ledger count in that window.

```typescript
// Step 1 — find newest archived ledger
const newestResult = await queryContractEventArchive(storage, {
  contractIds: ["CONTRACT_ID"],
  limit: 1,
  order: "desc",
  orderBy: "ledger",
});

const newestLedger =
  newestResult.status === "ok" && newestResult.data.events.length > 0
    ? newestResult.data.events[0]!.ledger
    : 0;

console.log(`Archive ends at ledger ${newestLedger}. Current network ledger: ${currentNetworkLedger}`);
console.log(`Gap: ${currentNetworkLedger - newestLedger} ledgers`);
```

### Cursor gap recovery flowchart

```
Archive stops / process restarts
         │
         ▼
  Read newestTimestamp from getStats()
         │
         ▼
  lag > threshold?
   ┌─────┴─────┐
  YES          NO
   │            └──► Resume live subscription (no gap)
   ▼
  Query newest ledger from archive
         │
         ▼
  Backfill missed ledgers via Horizon historical query
         │
         ▼
  Store backfilled events (deduplication ON)
         │
         ▼
  Restart live subscription
         │
         ▼
  Verify ledger continuity
```

---

## 6. Monitoring Signals

Track these metrics in your observability stack (Prometheus, Datadog, CloudWatch):

| Signal               | How to derive                                | Alert threshold             |
|----------------------|----------------------------------------------|-----------------------------|
| Event ingestion rate | `calculateArchivedEventRate()` per minute    | >3× or <0.1× baseline       |
| Archive lag          | `now - newestTimestamp` from `getStats()`    | >60 s                       |
| Total events         | `totalEvents` from `getStats()`              | Plateau (ingestion stopped) |
| Storage size         | `storageSizeBytes` from `getStats()`         | >80% of capacity            |
| Deduplication rate   | `duplicateCount / archivedCount` from `getStats()` on subscription | >10% |
| Storage error count  | `errorCount` from subscription `getStats()`  | Any non-zero count          |
| Unique contracts     | `uniqueContracts` from `getStats()`          | Unexpected drop (data loss) |

### Polling example

```typescript
setInterval(async () => {
  const stats = await manager.getStorageStats();
  if (stats.status !== "ok") return;

  const sub = subscription.getStats();
  const lagMs = Date.now() - (stats.data.newestTimestamp ?? 0);

  metrics.gauge("archive.total_events", stats.data.totalEvents);
  metrics.gauge("archive.lag_seconds", lagMs / 1000);
  metrics.gauge("archive.error_count", sub.errorCount);
  metrics.gauge("archive.duplicate_count", sub.duplicateCount);
}, 30_000);
```

---

## 7. Failure Modes and Recovery Steps

### Storage full

**Symptoms:** `onStorageError` fires continuously; `errorCount` climbs; `totalEvents` stops growing.

**Recovery:**
1. Scale up storage (add disk / increase DB quota).
2. Run the retention deletion step from §2 to free space immediately.
3. Confirm `onStorageError` stops firing.
4. Check `errorCount` resets to 0 on the next subscription restart.

**Prevention:** Alert at 80% capacity so you have lead time.

### Network outage / ingestion gap

**Symptoms:** `newestTimestamp` stops advancing; archive lag alert fires.

**Recovery:** Follow the cursor gap recovery procedure in §5.

### Duplicate events

**Symptoms:** `deduplication rate` alert fires (>10%); `totalEvents` grows slower than the network event count.

**Root causes:**
- Subscription restart without checkpoint: the subscription re-streams events the archive already holds.
- Multiple archival manager instances writing to the same storage.

**Recovery:**
1. Ensure `deduplicate: true` is set on the `EventArchivalManager`.
2. Confirm only one manager instance writes to a given storage.
3. Inspect `duplicateCount` from the subscription stats — a high count is expected after a restart; it should converge to near-zero within one batch window.

### Corrupted or missing events

**Symptoms:** Ledger range query returns fewer events than expected; downstream consumer reports gaps.

**Recovery:**
1. Identify the affected ledger range.
2. Download the backup export for that date range from S3.
3. Run the restore procedure from §3 with `deduplicate: true`.
4. Re-verify with a range query.

---

## 8. Configuration Reference

The `EventArchivalManager` constructor accepts an `options` object alongside the storage adapter.

| Option            | Type                                              | Default | Description |
|-------------------|---------------------------------------------------|---------|-------------|
| `batchSize`       | `number`                                          | `50`    | Events accumulated before a storage write. Higher values reduce write amplification but increase data loss on crash. |
| `deduplicate`     | `boolean`                                         | `true`  | Checks `storage.exists()` before storing. Prevents duplicates on restart at the cost of one read per event. |
| `onStorageError`  | `(error: Error, events: ArchivedContractEvent[]) => void` | `undefined` | Called when a storage write fails. Use this to alert, log, or write to a dead-letter queue. The subscription continues regardless. |

### Example with all options

```typescript
import {
  EventArchivalManager,
  InMemoryEventArchiveStorage,
} from "sorokit-core";

const storage = new InMemoryEventArchiveStorage();

const manager = new EventArchivalManager(storage, {
  batchSize: 100,
  deduplicate: true,
  onStorageError: (error, events) => {
    console.error(`Storage write failed for ${events.length} events:`, error.message);
    deadLetterQueue.push(...events);
  },
});

const result = await manager.archiveContractEvents(
  "CONTRACT_ID",
  undefined,
  { horizonUrl: "https://horizon-testnet.stellar.org" }
);

if (result.status === "error") {
  throw new Error(`Failed to start archiving: ${result.error.message}`);
}

const subscription = result.data;

// On shutdown
subscription.unsubscribe();
const finalStats = subscription.getStats();
console.log(`Archived ${finalStats.archivedCount} events, ${finalStats.duplicateCount} deduped, ${finalStats.errorCount} errors`);
```

---

## Related Documentation

- [`docs/contract-event-archival.md`](../contract-event-archival.md) — API overview for event archival
- [`docs/adr/003-streaming-architecture.md`](../adr/003-streaming-architecture.md) — Streaming and subscription design decisions
- [`docs/adr/005-cache-strategy.md`](../adr/005-cache-strategy.md) — Cache invalidation strategy
- [`src/soroban/eventArchival/`](../../src/soroban/eventArchival/) — Source implementation
- [`src/tests/event-archival-runbook.test.ts`](../../src/tests/event-archival-runbook.test.ts) — Tests that validate the runbook's recovery procedures
