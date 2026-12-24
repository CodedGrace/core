/**
 * Bounded ingestion queue for Stellar event consumers (#380).
 *
 * A slow downstream consumer (database, message broker) can cause unbounded
 * memory growth when events arrive faster than they are processed. This module
 * provides a fixed-capacity queue with explicit overflow handling and
 * resumable cursor checkpointing.
 *
 * Overflow strategies:
 * - "drop-oldest"  — drop the oldest unprocessed event to make room (default)
 * - "drop-newest"  — drop the incoming event (do not enqueue)
 * - "throw"        — throw a QueueFullError synchronously
 *
 * Cursor checkpointing: after a consumer acknowledges an event (by calling
 * ack()), the queue checkpoints the event's cursor via the provided
 * CursorStore so that a restart resumes from the last acknowledged position.
 */

import type { CursorStore } from "./cursorStore";

/** What to do when the queue is at capacity and a new event arrives. */
export type OverflowStrategy = "drop-oldest" | "drop-newest" | "throw";

/** An event held inside the queue, decorated with metadata for checkpointing. */
export interface QueuedEvent<T> {
  /** The event payload. */
  payload: T;
  /** Cursor string for this event (used to checkpoint position). */
  cursor: string;
  /** Epoch ms when this event was enqueued. */
  enqueuedAt: number;
}

/** Configuration for a {@link BoundedIngestionQueue}. */
export interface BoundedQueueConfig {
  /** Maximum number of events held in the queue. Required. */
  capacity: number;
  /** What to do when the queue is full. Default: "drop-oldest". */
  overflow?: OverflowStrategy;
  /** Optional cursor store for durable checkpoint after ack(). */
  cursorStore?: CursorStore;
  /** Key to use in the cursor store. Required when cursorStore is provided. */
  cursorKey?: string;
}

/**
 * Thrown by {@link BoundedIngestionQueue.enqueue} when the overflow strategy
 * is "throw" and the queue is at capacity.
 */
export class QueueFullError extends Error {
  constructor(capacity: number) {
    super(
      `Queue is full (capacity: ${capacity}). Use overflow "drop-oldest" or "drop-newest" to handle this case.`,
    );
    this.name = "QueueFullError";
  }
}

/**
 * Fixed-capacity FIFO queue for Stellar event consumers.
 *
 * Prevents unbounded memory growth when a downstream database or message
 * broker processes events slower than they arrive. The caller chooses an
 * overflow strategy and optionally wires in a {@link CursorStore} so the
 * stream can resume from the last acknowledged event after a restart.
 *
 * @example
 * ```ts
 * const store = new MemoryCursorStore();
 * const queue = createBoundedIngestionQueue<ContractEvent>({
 *   capacity: 1000,
 *   overflow: "drop-oldest",
 *   cursorStore: store,
 *   cursorKey: "contract-events",
 * });
 *
 * // Producer side
 * queue.enqueue(event, event.id);
 *
 * // Consumer side
 * const item = queue.dequeue();
 * if (item) {
 *   await saveToDatabase(item.payload);
 *   await queue.ack(item.cursor);
 * }
 * ```
 */
export class BoundedIngestionQueue<T> {
  private readonly queue: QueuedEvent<T>[] = [];
  private readonly config: Required<Pick<BoundedQueueConfig, "capacity" | "overflow">> &
    Pick<BoundedQueueConfig, "cursorStore" | "cursorKey">;
  private droppedCount = 0;

  constructor(config: BoundedQueueConfig) {
    if (config.capacity < 1) {
      throw new RangeError(`BoundedIngestionQueue capacity must be at least 1, got ${config.capacity}.`);
    }
    this.config = {
      capacity: config.capacity,
      overflow: config.overflow ?? "drop-oldest",
      cursorStore: config.cursorStore,
      cursorKey: config.cursorKey,
    };
  }

  /** Current number of events in the queue. */
  get size(): number {
    return this.queue.length;
  }

  /** Total number of events dropped due to overflow since the queue was created. */
  get dropped(): number {
    return this.droppedCount;
  }

  /**
   * Add an event to the queue. If the queue is full, the configured overflow
   * strategy determines what happens:
   * - `"drop-oldest"` removes the front item to make room.
   * - `"drop-newest"` silently discards the incoming event.
   * - `"throw"` throws a {@link QueueFullError}.
   */
  enqueue(payload: T, cursor: string): void {
    const item: QueuedEvent<T> = { payload, cursor, enqueuedAt: Date.now() };

    if (this.queue.length < this.config.capacity) {
      this.queue.push(item);
      return;
    }

    switch (this.config.overflow) {
      case "drop-oldest":
        this.queue.shift();
        this.queue.push(item);
        this.droppedCount++;
        break;
      case "drop-newest":
        this.droppedCount++;
        break;
      case "throw":
        throw new QueueFullError(this.config.capacity);
    }
  }

  /**
   * Remove and return the oldest event in the queue.
   * Returns `undefined` when the queue is empty.
   */
  dequeue(): QueuedEvent<T> | undefined {
    return this.queue.shift();
  }

  /**
   * Checkpoint the given cursor via the configured {@link CursorStore}.
   *
   * Call this after successfully processing a dequeued event so the stream
   * can resume from the right position after a restart.
   *
   * No-op when no cursor store was provided at construction.
   */
  async ack(cursor: string): Promise<void> {
    const { cursorStore, cursorKey } = this.config;
    if (!cursorStore || !cursorKey) return;
    if (cursorStore.checkpoint) {
      await cursorStore.checkpoint(cursorKey, cursor);
    } else {
      await cursorStore.save(cursorKey, cursor);
    }
  }

  /**
   * Return the oldest event without removing it.
   * Returns `undefined` when the queue is empty.
   */
  peek(): QueuedEvent<T> | undefined {
    return this.queue[0];
  }

  /**
   * Return every queued event and clear the queue.
   *
   * Useful for graceful shutdown: drain outstanding events, persist them, then
   * exit without data loss.
   */
  drain(): QueuedEvent<T>[] {
    return this.queue.splice(0, this.queue.length);
  }

  /** Clear the queue without returning the events. */
  clear(): void {
    this.queue.length = 0;
  }

  /**
   * Snapshot of queue metrics.
   *
   * Useful for health checks and dashboards — log this periodically to detect
   * sustained backpressure before it becomes a problem.
   */
  stats(): { size: number; capacity: number; dropped: number; overflow: OverflowStrategy } {
    return {
      size: this.queue.length,
      capacity: this.config.capacity,
      dropped: this.droppedCount,
      overflow: this.config.overflow,
    };
  }
}

/**
 * Convenience factory for {@link BoundedIngestionQueue}.
 *
 * @example
 * ```ts
 * const queue = createBoundedIngestionQueue<MyEvent>({ capacity: 500 });
 * ```
 */
export function createBoundedIngestionQueue<T>(config: BoundedQueueConfig): BoundedIngestionQueue<T> {
  return new BoundedIngestionQueue<T>(config);
}
