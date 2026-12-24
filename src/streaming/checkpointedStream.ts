/**
 * Checkpointed stream runner for safe cursor persistence across process restarts.
 *
 * Problem
 * -------
 * A process restart loses the in-memory stream position. If the cursor is
 * committed before processing completes, a crash between commit and processing
 * causes missed events (data loss). If the cursor is never persisted, every
 * restart replays all events from the beginning (unbounded replay).
 *
 * Solution
 * --------
 * `runCheckpointedStream` enforces commit-after-process ordering:
 *
 *   1. Load the last saved cursor from the store (or use `startCursor`).
 *   2. For each event the source produces:
 *      a. Call `processEvent(event)`.
 *      b. Only if processing succeeds, commit the new cursor with `store.save()`.
 *   3. On error, re-throw so the caller can retry from the last committed cursor.
 *
 * This gives at-least-once delivery: a crash between step 2a and 2b causes the
 * event to be delivered again on restart. `processEvent` must be idempotent, or
 * the caller must deduplicate events (e.g. via `PersistentEventDeduplicationStore`).
 *
 * Usage
 * -----
 *   const store = new MemoryCursorStore(); // or LocalStorageCursorStore
 *   await runCheckpointedStream({
 *     storeKey:    "payments",
 *     store,
 *     startCursor: "now",
 *     source:      (cursor, signal) => openHorizonStream(cursor, signal),
 *     processEvent: async (event) => { await persist(event); },
 *   });
 */

import type { CursorStore } from "./cursorStore";

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * A stream source is a function that accepts the current cursor and an
 * AbortSignal, and returns an async iterable of `[event, nextCursor]` pairs.
 *
 * The cursor passed to the source is the last successfully committed position.
 * On first run (no stored cursor) `startCursor` is supplied instead.
 */
export type StreamSource<Event> = (
  cursor: string,
  signal: AbortSignal,
) => AsyncIterable<[event: Event, nextCursor: string]>;

export interface CheckpointedStreamOptions<Event> {
  /**
   * Key under which the cursor is persisted in `store`.
   * Use a stable, process-unique key (e.g. "payments:mainnet").
   */
  storeKey: string;
  /** Cursor store that persists positions across restarts. */
  store: CursorStore;
  /**
   * Cursor to use when no stored position is found.
   * Pass "now" to start from the latest event, or a specific paging token
   * to replay from a known position.
   */
  startCursor: string;
  /**
   * Returns an async iterable that yields [event, nextCursor] pairs
   * starting from the supplied cursor.
   */
  source: StreamSource<Event>;
  /**
   * Called with each event before the cursor is committed.
   * Must complete successfully before the cursor advances.
   * If it throws, the cursor is not committed and the error propagates.
   */
  processEvent: (event: Event) => Promise<void> | void;
  /** AbortSignal that stops iteration cleanly. */
  signal?: AbortSignal;
}

export interface CheckpointedStreamResult {
  /** Number of events successfully processed and checkpointed. */
  processed: number;
  /** Final committed cursor, or the start cursor if nothing was processed. */
  cursor: string;
}

// ─── Runner ──────────────────────────────────────────────────────────────────

/**
 * Runs an event stream with safe cursor checkpointing.
 *
 * The cursor is committed **after** `processEvent` completes successfully.
 * If `processEvent` throws, the cursor is not advanced and the error is
 * re-thrown so the caller can retry from the last safe position.
 *
 * At-least-once delivery: a crash between processing and committing causes
 * the event to be delivered again on restart. Make `processEvent` idempotent
 * or pair it with `PersistentEventDeduplicationStore`.
 */
export async function runCheckpointedStream<Event>(
  options: CheckpointedStreamOptions<Event>,
): Promise<CheckpointedStreamResult> {
  const { storeKey, store, startCursor, source, processEvent, signal } = options;

  // Load last committed cursor, or fall back to startCursor.
  const savedCursor = await store.load(storeKey);
  let cursor = savedCursor ?? startCursor;
  let processed = 0;

  for await (const [event, nextCursor] of source(cursor, signal ?? new AbortController().signal)) {
    if (signal?.aborted) break;

    // Process first — do not commit on failure.
    await processEvent(event);

    // Commit only after successful processing.
    await store.save(storeKey, nextCursor);
    cursor = nextCursor;
    processed += 1;
  }

  return { processed, cursor };
}
