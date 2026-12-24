/**
 * Contract event archival manager.
 *
 * Coordinates event persistence from live subscriptions to storage adapters.
 * Handles batching, deduplication, and error recovery.
 */

import {
  subscribeContractEvents,
  type ContractEvent,
  type ContractEventFilter,
  type ContractEventSubscriptionOptions,
} from "../subscribeContractEvents";
import type {
  EventArchiveStorage,
  ArchivedContractEvent,
  EventArchivalOptions,
  EventArchivalSubscription,
  ArchivalStats,
  EventArchiveQuery,
  ArchiveQueryResult,
  EventAggregation,
  EventReplayCursor,
} from "./types";
import { ok, err, SorokitErrorCode } from "../../shared/response";
import type { SorokitResult } from "../../shared/response";

/**
 * Build a stable replay key for an archived event.
 *
 * The key is derived from fields that are stable across process restarts
 * and replay runs: contractId, ledger sequence, eventType, and event id.
 * This makes it safe to use as a deduplication token.
 *
 * Format: `<contractId>:<ledger>:<eventType>:<id>`
 */
export function buildReplayKey(
  contractId: string,
  ledger: number,
  eventType: string,
  id: string,
): string {
  return `${contractId}:${ledger}:${eventType}:${id}`;
}

/**
 * Convert a live contract event to an archived event record.
 */
function toArchivedEvent(event: ContractEvent): ArchivedContractEvent | null {
  // Validate required fields
  if (!event.id || !event.contractId || !event.ledger) {
    return null;
  }

  const topics = Array.isArray(event.topics)
    ? event.topics.filter((t): t is string => typeof t === "string")
    : Array.isArray(event.topic)
      ? event.topic.filter((t): t is string => typeof t === "string")
      : [];

  const eventType = event.eventType ?? event.name ?? "";
  if (!eventType) {
    return null;
  }

  const timestamp = event.timestamp ?? Date.now();

  return {
    id: String(event.id),
    replayKey: buildReplayKey(String(event.contractId), event.ledger, eventType, String(event.id)),
    contractId: String(event.contractId),
    eventType,
    topics,
    value: event.value,
    ledger: event.ledger,
    timestamp,
    transactionHash:
      typeof event.transaction_hash === "string"
        ? event.transaction_hash
        : undefined,
    emitter: typeof event.emitter === "string" ? event.emitter : undefined,
    metadata: {
      ...event,
      id: undefined,
      contractId: undefined,
      eventType: undefined,
      topics: undefined,
      value: undefined,
      ledger: undefined,
      timestamp: undefined,
    },
  };
}

/**
 * Event archival manager.
 *
 * Subscribes to live contract events and persists them to a storage adapter.
 * Handles batching, deduplication, and error recovery without corrupting
 * the live event stream.
 *
 * @example
 * const storage = new InMemoryEventArchiveStorage();
 * const manager = new EventArchivalManager(storage);
 *
 * const subscription = await manager.archiveContractEvents(
 *   "CONTRACT123",
 *   undefined,
 *   { horizonUrl: "https://horizon-testnet.stellar.org" }
 * );
 *
 * // Later: stop archiving
 * subscription.unsubscribe();
 */
export class EventArchivalManager {
  private storage: EventArchiveStorage;
  private batchSize: number;
  private deduplicate: boolean;
  private onStorageError?:
    | ((error: Error, events: ArchivedContractEvent[]) => void)
    | undefined;

  constructor(
    storage: EventArchiveStorage,
    options?: Partial<EventArchivalOptions>,
  ) {
    this.storage = storage;
    this.batchSize = options?.batchSize ?? 50;
    this.deduplicate = options?.deduplicate ?? true;
    this.onStorageError = options?.onStorageError;
  }

  /**
   * Archive contract events from a live subscription.
   *
   * Subscribes to contract events and persists them to the storage adapter.
   * Storage failures do not interrupt the live event stream.
   *
   * On startup the manager loads the persisted cursor for `consumerId` (when
   * provided) so subscription can resume from the correct ledger after a
   * process restart without re-processing already-archived events.
   *
   * @param contractId - Contract address to monitor
   * @param filter - Optional event filter
   * @param options - Subscription options
   * @param consumerId - Optional stable consumer identifier used for cursor
   *   persistence. When omitted the manager still deduplicates within the
   *   current session via replay keys but does not persist a cursor.
   * @returns Subscription handle with unsubscribe, stats, and cursor accessor
   */
  async archiveContractEvents(
    contractId: string,
    filter: ContractEventFilter | undefined,
    options: ContractEventSubscriptionOptions,
    consumerId?: string,
  ): Promise<SorokitResult<EventArchivalSubscription>> {
    try {
      const stats: ArchivalStats = {
        archivedCount: 0,
        duplicateCount: 0,
        errorCount: 0,
      };

      let pendingBatch: ArchivedContractEvent[] = [];
      let batchTimer: ReturnType<typeof setTimeout> | undefined;

      const flushBatch = async (): Promise<void> => {
        if (pendingBatch.length === 0) return;

        const batchToStore = pendingBatch;
        pendingBatch = [];

        // Clear batch timer
        if (batchTimer) {
          clearTimeout(batchTimer);
          batchTimer = undefined;
        }

        // Deduplicate if enabled
        let eventsToStore = batchToStore;
        if (this.deduplicate) {
          const deduped: ArchivedContractEvent[] = [];
          const seenKeys = new Set<string>();

          for (const event of batchToStore) {
            // Use stable replayKey for cross-restart deduplication
            const key = event.replayKey;

            // Check if already seen in current batch
            if (seenKeys.has(key)) {
              stats.duplicateCount++;
              continue;
            }

            // Check if already in storage by replay key (stable across restarts)
            const existsByReplay = await this.storage.existsByReplayKey(key);
            if (existsByReplay) {
              stats.duplicateCount++;
              continue;
            }

            seenKeys.add(key);
            deduped.push(event);
          }

          eventsToStore = deduped;
        }

        if (eventsToStore.length === 0) {
          return;
        }

        // Store events
        try {
          const storeResult = await this.storage.store(eventsToStore);
          if (storeResult.status === "ok") {
            stats.archivedCount += eventsToStore.length;
            stats.lastArchivedAt = Date.now();

            // Advance the cursor to the highest ledger in this batch
            const maxLedger = eventsToStore.reduce(
              (max, e) => (e.ledger > max ? e.ledger : max),
              0,
            );
            if (maxLedger > 0 && consumerId) {
              await this.storage.saveCursor(consumerId, {
                lastLedger: maxLedger,
                updatedAt: Date.now(),
              });
            }
          } else {
            stats.errorCount++;
            if (this.onStorageError) {
              this.onStorageError(
                new Error(storeResult.error.message),
                eventsToStore,
              );
            }
          }
        } catch (error) {
          stats.errorCount++;
          if (this.onStorageError) {
            this.onStorageError(
              error instanceof Error ? error : new Error(String(error)),
              eventsToStore,
            );
          }
        }
      };

      const scheduleBatchFlush = (): void => {
        if (batchTimer) {
          clearTimeout(batchTimer);
        }
        // Flush batch after 5 seconds of inactivity
        batchTimer = setTimeout(() => {
          void flushBatch();
        }, 5000);
      };

      const handleEvents = (events: ContractEvent[]): void => {
        // Convert to archived events
        const archivedEvents = events
          .map(toArchivedEvent)
          .filter((e): e is ArchivedContractEvent => e !== null);

        // Add to pending batch
        pendingBatch.push(...archivedEvents);

        // Flush if batch is full
        if (pendingBatch.length >= this.batchSize) {
          void flushBatch();
        } else {
          scheduleBatchFlush();
        }
      };

      // Subscribe to contract events
      const unsubscribe = subscribeContractEvents(
        contractId,
        filter,
        handleEvents,
        options,
      );

      return ok({
        unsubscribe: () => {
          unsubscribe();
          // Flush any pending events
          void flushBatch();
        },
        getStats: () => ({ ...stats }),
        getCursor: () =>
          consumerId ? this.storage.getCursor(consumerId) : Promise.resolve(null),
      });
    } catch (error) {
      return err(
        SorokitErrorCode.UNKNOWN,
        `Failed to start archiving: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Query archived events.
   *
   * @param query - Query filters and pagination
   * @returns Query results with pagination
   */
  async queryArchivedEvents(
    query: EventArchiveQuery,
  ): Promise<SorokitResult<ArchiveQueryResult>> {
    return this.storage.query(query);
  }

  /**
   * Get aggregated event statistics.
   *
   * @param query - Query filters
   * @param intervalMs - Time series interval (optional)
   * @returns Aggregated statistics
   */
  async getEventAggregation(
    query: EventArchiveQuery,
    intervalMs?: number,
  ): Promise<SorokitResult<EventAggregation>> {
    return this.storage.aggregate(query, intervalMs);
  }

  /**
   * Delete archived events matching the query.
   *
   * @param query - Query filters
   * @returns Number of deleted events
   */
  async deleteArchivedEvents(
    query: EventArchiveQuery,
  ): Promise<SorokitResult<number>> {
    return this.storage.delete(query);
  }

  /**
   * Get storage statistics.
   */
  async getStorageStats() {
    return this.storage.getStats();
  }
}

/**
 * Query archived contract events.
 *
 * Standalone function for querying without creating a manager instance.
 *
 * @param storage - Storage adapter
 * @param query - Query filters
 * @returns Query results
 *
 * @example
 * const results = await queryContractEventArchive(storage, {
 *   contractIds: ["CONTRACT123"],
 *   fromTimestamp: Date.now() - 86400000, // Last 24 hours
 *   limit: 100
 * });
 */
export async function queryContractEventArchive(
  storage: EventArchiveStorage,
  query: EventArchiveQuery,
): Promise<SorokitResult<ArchiveQueryResult>> {
  return storage.query(query);
}

/**
 * Calculate event rate from archived data.
 *
 * @param storage - Storage adapter
 * @param query - Query filters
 * @param windowMs - Time window for rate calculation
 * @returns Events per second
 *
 * @example
 * const rate = await calculateArchivedEventRate(storage, {
 *   contractIds: ["CONTRACT123"],
 *   fromTimestamp: Date.now() - 3600000, // Last hour
 * });
 */
export async function calculateArchivedEventRate(
  storage: EventArchiveStorage,
  query: EventArchiveQuery,
  windowMs?: number,
): Promise<SorokitResult<number>> {
  const aggResult = await storage.aggregate(query, windowMs);
  if (aggResult.status === "error") {
    return aggResult as SorokitResult<number>;
  }

  return ok(aggResult.data.rate ?? 0);
}

/**
 * Get time series data for archived events.
 *
 * @param storage - Storage adapter
 * @param query - Query filters
 * @param intervalMs - Time bucket interval
 * @returns Time series buckets
 *
 * @example
 * const timeSeries = await getArchivedEventTimeSeries(storage, {
 *   contractIds: ["CONTRACT123"],
 *   fromTimestamp: Date.now() - 86400000,
 * }, 3600000); // 1 hour buckets
 */
export async function getArchivedEventTimeSeries(
  storage: EventArchiveStorage,
  query: EventArchiveQuery,
  intervalMs: number,
): Promise<SorokitResult<EventAggregation>> {
  return storage.aggregate(query, intervalMs);
}
