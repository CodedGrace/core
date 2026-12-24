# Checkpoint-Safe Horizon Pagination for Batch Jobs

Backend indexers, accounting pipelines, and reconciliation jobs frequently page through Stellar account or transaction history via Horizon endpoints (`/accounts/{id}/transactions`, `/accounts/{id}/payments`, `/accounts/{id}/operations`, `/accounts/{id}/effects`).

Because Stellar closes a new ledger roughly every 5 seconds, records can arrive while a batch job is mid-run. This guide documents a safe checkpointing pattern with explicit ordering assumptions, restart semantics, duplicate-safe processing, and failure handling.

---

## 1. No Snapshot Guarantee from Paginated Endpoints

Horizon's REST pagination APIs do **not** provide a point-in-time snapshot across multiple page requests.

- Each HTTP call evaluates against the Horizon database state at the moment that page is served.
- New ledgers can close between page `N` and page `N + 1`, appending records with higher `paging_token` values at the tip of the stream.
- A batch run should **never** assume the total record count is fixed for the lifetime of the run, nor treat a paginated sweep as an atomic snapshot of ledger state.

### Ordering Assumptions (`asc` vs `desc`)

| Order | How `paging_token` advances | Behavior when new records arrive during a run | Recommended use |
|---|---|---|---|
| `"asc"` | Strictly ascending toward newer ledgers | New records append *ahead* of the current cursor. Previously visited pages do not shift, and the job can continue forward until it catches up or hits `maxPages`. | **Default for incremental batch jobs and durable checkpoints.** |
| `"desc"` | Strictly descending toward older ledgers | Once a cursor is established, walking backward stays stable relative to that `paging_token`, **but** starting a fresh `desc` run without a cursor begins at a newer tip than the previous run. | One-off bounded historical backfills (pair with an explicit upper ledger/time cutoff or `maxPages` cap). |

> **Never switch `order` on an existing checkpoint.** Resuming an `"asc"` cursor with `order: "desc"` (or vice versa) walks in the opposite direction and silently skips or replays unrelated history. Always store `order` alongside `cursor` and reject mismatches explicitly.

---

## 2. Cursor Persistence and Restart Behavior

Horizon records expose an opaque, monotonically ordered `paging_token` (surfaced as `pagingToken` on `PaymentInfo`, `OperationInfo`, and `EffectInfo`, and as `nextCursor` on `PaymentPage`, `OperationsPage`, `EffectsPage`, and `TransactionPage`).

Follow **commit-then-checkpoint** ordering on every page:

```text
Load checkpoint (cursor, order)
  └── loop (bounded by maxPages):
        1. Fetch page using { cursor, limit, order }
        2. If fetch returns error -> STOP, preserve error, do NOT advance checkpoint
        3. If page is empty -> STOP (caught up)
        4. Filter out records already recorded in your idempotency store
        5. Process and durably commit the new records downstream
        6. Mark processed record keys in the idempotency store
        7. Persist updated checkpoint { cursor: pageLastToken, order, ... }
        8. Stop if page was partial (< limit), cursor missing, or cursor did not advance
```

### What Happens on a Crash or Restart?

- **Crash during page fetch (step 1–2):** The checkpoint still points to the previous committed page. On restart, the job re-fetches the failed page from the last saved cursor.
- **Crash during downstream write (step 5):** The checkpoint has **not** advanced. On restart, the job replays the page; any records already written before the crash are skipped by the idempotency store.
- **Crash after downstream write (step 5–6) but before checkpoint save (step 7):** On restart, the job re-fetches the same page, sees every record key already marked processed, skips duplicates without double-applying side effects, and persists the advanced checkpoint.

This delivers **at-least-once** page fetching combined with **duplicate-safe (idempotent)** downstream processing.

---

## 3. Duplicate-Safe Processing

Because checkpointing happens *after* downstream processing, restarts can re-deliver records from the last uncommitted page. Your downstream sink **must** deduplicate using immutable Stellar/Horizon record identifiers:

- **Operations / Payments / Effects:** use `pagingToken` (or Horizon `id`) as the unique idempotency key.
- **Transactions:** use `pagingToken` or `hash`.
- **Relational databases:** enforce a `UNIQUE` constraint on `(job_id, record_key)` and write records + checkpoint inside the same database transaction whenever possible.
- **External sinks (queues, webhooks, object stores):** maintain a durable `IdempotencyStore` keyed by `record_key` and skip any record already marked processed.

---

## 4. Reference Implementation

A runnable, framework-agnostic implementation is provided in [`examples/horizon-checkpoint-pagination/src/checkpointPaginator.ts`](../examples/horizon-checkpoint-pagination/src/checkpointPaginator.ts):

```ts
import { getPaymentHistory } from "sorokit-core";
import {
  InMemoryCheckpointStore,
  InMemoryIdempotencyStore,
  runCheckpointedPagination,
} from "../examples/horizon-checkpoint-pagination/src/checkpointPaginator";

const checkpointStore = new InMemoryCheckpointStore(); // replace with DB/KV store
const idempotencyStore = new InMemoryIdempotencyStore(); // replace with UNIQUE key / DB table

const result = await runCheckpointedPagination({
  jobId: "account-payments-GABC...",
  order: "asc",
  limit: 100,
  maxPages: 50,
  checkpointStore,
  idempotencyStore,
  getRecordKey: (payment) => payment.pagingToken,
  fetchPage: async ({ cursor, limit, order }) => {
    const page = await getPaymentHistory(horizonUrl, accountId, {
      ...(cursor !== null ? { cursor } : {}),
      limit,
      order,
    });
    if (page.status === "error") return page;
    return {
      status: "ok",
      data: {
        records: page.data.payments,
        nextCursor: page.data.nextCursor,
      },
      error: null,
    };
  },
  processPage: async (records) => {
    // Write records durably to your database or sink.
    // Only deduplicated (not-yet-seen) records reach this callback.
  },
});

if (result.status === "error") {
  // Original SDK / Horizon error is preserved — retry from the saved checkpoint.
  console.error(result.error.code, result.error.message);
} else {
  console.log({
    pagesFetched: result.data.pagesFetched,
    processedCount: result.data.processedCount,
    skippedDuplicates: result.data.skippedDuplicates,
    stopReason: result.data.stopReason,
    checkpoint: result.data.checkpoint,
  });
}
```

### Configuration & Safety Guards

| Option | Constraints & Behavior |
|---|---|
| `jobId` | Non-empty identifier scoping persisted checkpoint state. |
| `order` | `"asc"` or `"desc"`. Must match any existing persisted checkpoint for `jobId`; mismatches return `SorokitErrorCode.VALIDATION`. |
| `limit` | Integer in `1..200` (Horizon's hard page size limit). Out-of-range values return `SorokitErrorCode.VALIDATION`. |
| `maxPages` | Positive integer bounding work per batch invocation so a continuously growing `"asc"` stream never runs unbounded. |
| Non-advancing cursor guard | If a Horizon response returns a full page whose cursor equals the previous cursor (or has no usable `paging_token`), traversal stops explicitly (`stopReason: "non_advancing_cursor"` / `"missing_cursor"`) instead of looping forever. |

---

## 5. Failure Behavior and Safe Logging

- **Preserve original errors:** If `fetchPage` returns an error `SorokitResult` (e.g., `RATE_LIMITED`, `ACCOUNT_NOT_FOUND`, `NETWORK_ERROR`, `OPERATION_TIMEOUT`), `runCheckpointedPagination` stops immediately and returns that error unchanged — it never swallows errors or returns a success-shaped empty summary.
- **No checkpoint advance on failure:** If `fetchPage` or `processPage` fails on page `k`, the checkpoint remains at page `k - 1`.
- **Avoid logging secrets or sensitive payloads:** Log only `jobId`, `order`, `pagesFetched`, `processedCount`, `skippedDuplicates`, and opaque `paging_token` cursors. Do **not** log raw memos, customer PII, secret seeds (`S...`), or HTTP `Authorization` headers.

---

## 6. Runtime and Network Assumptions

- **Horizon page cap:** Horizon enforces a maximum `limit` of `200` records per page.
- **Ledger close cadence:** Stellar ledgers close approximately every 5 seconds. Long-running `"asc"` batch jobs will observe new records arriving during execution and should cap each run with `maxPages`.
- **History retention:** Public and self-hosted Horizon instances may prune older ledgers (for example, keeping only 1 year or 30 days of history). If a persisted cursor falls behind the node's oldest retained ledger, Horizon may return a `410 Gone` / `404` or empty history depending on configuration — treat that as an operational boundary requiring an archive/full-history Horizon node rather than assuming zero activity.
- **Rate limits (`429`) and transient `5xx`:** Pair checkpointed pagination with exponential backoff at the job scheduler level and respect `Retry-After` headers.
- **Eventual consistency:** Horizon ingests ledgers asynchronously behind Stellar Core; a newly closed transaction may appear a few seconds after submission.
