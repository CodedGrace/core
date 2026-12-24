/**
 * Checkpoint-safe Horizon pagination for batch jobs (#381).
 *
 * Demonstrates durable cursor persistence, restart recovery, duplicate-safe
 * (idempotent) processing, bounded iteration, and explicit error propagation
 * when paging through Horizon account or transaction history.
 *
 * Important: Horizon's paginated REST endpoints do NOT offer a point-in-time
 * snapshot guarantee. New records can arrive as ledgers close during a run.
 * Use `order: "asc"` for durable forward checkpoints and bound each batch run
 * with `maxPages`.
 *
 * In your own application, replace `"../../../src"` with `"sorokit-core"`.
 */

import { err, ok, SorokitErrorCode } from "../../../src";
import type { SorokitResult } from "../../../src";

export type PaginationOrder = "asc" | "desc";

export interface PaginationCheckpoint {
  /** Opaque Horizon paging_token of the last durably committed record, or null before first commit. */
  cursor: string | null;
  /** Traversal order fixed for this job. Must remain consistent across restarts. */
  order: PaginationOrder;
  /** Cumulative number of pages durably committed across runs. */
  pagesCommitted: number;
  /** Cumulative number of unique records processed across runs. */
  recordsProcessed: number;
  /** ISO-8601 timestamp of the last checkpoint save. */
  updatedAt: string;
}

/**
 * Durable persistence adapter for batch job pagination checkpoints.
 * Replace `InMemoryCheckpointStore` with a database, file, or KV store in production.
 */
export interface CheckpointStore {
  load(jobId: string): Promise<PaginationCheckpoint | null> | PaginationCheckpoint | null;
  save(jobId: string, checkpoint: PaginationCheckpoint): Promise<void> | void;
}

/**
 * Durable idempotency tracker keyed by immutable Horizon record identifiers
 * (e.g. `paging_token` or `transactionHash`).
 */
export interface IdempotencyStore {
  has(recordKey: string): Promise<boolean> | boolean;
  markProcessed(recordKey: string): Promise<void> | void;
}

/** Reference in-memory CheckpointStore for examples and deterministic tests. */
export class InMemoryCheckpointStore implements CheckpointStore {
  private readonly checkpoints = new Map<string, PaginationCheckpoint>();

  load(jobId: string): PaginationCheckpoint | null {
    const existing = this.checkpoints.get(jobId);
    return existing ? { ...existing } : null;
  }

  save(jobId: string, checkpoint: PaginationCheckpoint): void {
    this.checkpoints.set(jobId, { ...checkpoint });
  }
}

/** Reference in-memory IdempotencyStore for examples and deterministic tests. */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly processed = new Set<string>();

  has(recordKey: string): boolean {
    return this.processed.has(recordKey);
  }

  markProcessed(recordKey: string): void {
    this.processed.add(recordKey);
  }

  size(): number {
    return this.processed.size;
  }
}

export interface HorizonPageRequest {
  cursor: string | null;
  limit: number;
  order: PaginationOrder;
}

export interface HorizonPageResponse<TRecord> {
  records: TRecord[];
  /** Opaque Horizon paging_token for the last record on this page, or null if unavailable. */
  nextCursor: string | null;
}

export type HorizonPageFetcher<TRecord> = (
  request: HorizonPageRequest,
) => Promise<SorokitResult<HorizonPageResponse<TRecord>>>;

export type PaginationStopReason =
  | "empty_page"
  | "partial_page"
  | "max_pages_reached"
  | "non_advancing_cursor"
  | "missing_cursor";

export interface CheckpointedPaginationOptions<TRecord> {
  /** Stable identifier scoping persisted checkpoint progress. */
  jobId: string;
  /**
   * Pagination order. Use `"asc"` for incremental forward batch jobs.
   * Must match the persisted checkpoint's order on restart.
   */
  order: PaginationOrder;
  /** Horizon page size (`1..200`). */
  limit: number;
  /** Maximum number of Horizon pages to fetch in this invocation. */
  maxPages: number;
  /** Durable checkpoint store. */
  checkpointStore: CheckpointStore;
  /** Durable duplicate-detection store. */
  idempotencyStore: IdempotencyStore;
  /** Extracts a stable, unique key from each record (typically `pagingToken`). */
  getRecordKey: (record: TRecord) => string;
  /** Injectable Horizon page provider (wraps `getPaymentHistory`, `getOperations`, etc.). */
  fetchPage: HorizonPageFetcher<TRecord>;
  /**
   * Downstream processor receiving only records not yet present in `idempotencyStore`.
   * The checkpoint is persisted ONLY after this callback resolves.
   */
  processPage: (records: TRecord[]) => Promise<void> | void;
  /** Optional clock override for deterministic timestamps in tests. */
  now?: () => Date;
}

export interface CheckpointedPaginationSummary {
  jobId: string;
  order: PaginationOrder;
  pagesFetched: number;
  processedCount: number;
  skippedDuplicates: number;
  stopReason: PaginationStopReason;
  checkpoint: PaginationCheckpoint | null;
}

const HORIZON_MIN_LIMIT = 1;
const HORIZON_MAX_LIMIT = 200;

function validateOptions<TRecord>(
  options: CheckpointedPaginationOptions<TRecord>,
): SorokitResult<void> {
  if (!options.jobId || options.jobId.trim().length === 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "jobId must be a non-empty string.",
    );
  }
  if (options.order !== "asc" && options.order !== "desc") {
    return err(
      SorokitErrorCode.VALIDATION,
      `Invalid pagination order "${String(options.order)}". Expected "asc" or "desc".`,
    );
  }
  if (
    !Number.isInteger(options.limit) ||
    options.limit < HORIZON_MIN_LIMIT ||
    options.limit > HORIZON_MAX_LIMIT
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      `limit must be an integer between ${HORIZON_MIN_LIMIT} and ${HORIZON_MAX_LIMIT}.`,
    );
  }
  if (!Number.isInteger(options.maxPages) || options.maxPages < 1) {
    return err(
      SorokitErrorCode.VALIDATION,
      "maxPages must be a positive integer.",
    );
  }
  return ok(undefined);
}

/**
 * Walk Horizon pages from the last persisted checkpoint using commit-then-checkpoint
 * semantics and duplicate-safe record filtering.
 *
 * Preserves original provider errors without returning success-shaped fallbacks,
 * and never advances the checkpoint past a failed page.
 */
export async function runCheckpointedPagination<TRecord>(
  options: CheckpointedPaginationOptions<TRecord>,
): Promise<SorokitResult<CheckpointedPaginationSummary>> {
  const validation = validateOptions(options);
  if (validation.status === "error") {
    return validation;
  }

  const now = options.now ?? (() => new Date());

  let existingCheckpoint: PaginationCheckpoint | null;
  try {
    existingCheckpoint = await options.checkpointStore.load(options.jobId);
  } catch (cause) {
    return err(
      SorokitErrorCode.INTERNAL,
      `Failed to load pagination checkpoint for job "${options.jobId}": ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      cause,
    );
  }

  if (existingCheckpoint && existingCheckpoint.order !== options.order) {
    return err(
      SorokitErrorCode.VALIDATION,
      `Checkpoint order mismatch for job "${options.jobId}": persisted order is "${existingCheckpoint.order}" but caller requested "${options.order}".`,
    );
  }

  let currentCheckpoint: PaginationCheckpoint | null = existingCheckpoint;
  let cursor: string | null = existingCheckpoint?.cursor ?? null;
  let pagesFetched = 0;
  let processedCount = 0;
  let skippedDuplicates = 0;
  let stopReason: PaginationStopReason = "max_pages_reached";

  while (pagesFetched < options.maxPages) {
    const pageResult = await options.fetchPage({
      cursor,
      limit: options.limit,
      order: options.order,
    });

    // Preserve the original SDK/provider error without advancing the checkpoint.
    if (pageResult.status === "error") {
      return pageResult;
    }

    pagesFetched += 1;
    const { records, nextCursor } = pageResult.data;

    if (records.length === 0) {
      stopReason = "empty_page";
      break;
    }

    const freshRecords: TRecord[] = [];
    const freshKeys: string[] = [];
    const seenInPage = new Set<string>();

    for (const record of records) {
      const key = options.getRecordKey(record);
      if (!key) {
        return err(
          SorokitErrorCode.VALIDATION,
          "Encountered Horizon record with an empty idempotency key.",
        );
      }
      if (seenInPage.has(key) || (await options.idempotencyStore.has(key))) {
        skippedDuplicates += 1;
        continue;
      }
      seenInPage.add(key);
      freshRecords.push(record);
      freshKeys.push(key);
    }

    // Commit downstream work BEFORE marking processed or advancing the checkpoint.
    if (freshRecords.length > 0) {
      try {
        await options.processPage(freshRecords);
      } catch (cause) {
        return err(
          SorokitErrorCode.INTERNAL,
          `Downstream page processor failed on page ${pagesFetched}: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          cause,
        );
      }

      for (const key of freshKeys) {
        await options.idempotencyStore.markProcessed(key);
      }
      processedCount += freshRecords.length;
    }

    const resolvedCursor =
      typeof nextCursor === "string" && nextCursor.trim().length > 0
        ? nextCursor
        : null;

    if (resolvedCursor === null) {
      stopReason = "missing_cursor";
      break;
    }

    const cursorAdvanced = resolvedCursor !== cursor;
    const nextCheckpoint: PaginationCheckpoint = {
      cursor: resolvedCursor,
      order: options.order,
      pagesCommitted: (currentCheckpoint?.pagesCommitted ?? 0) + 1,
      recordsProcessed:
        (currentCheckpoint?.recordsProcessed ?? 0) + freshRecords.length,
      updatedAt: now().toISOString(),
    };

    try {
      await options.checkpointStore.save(options.jobId, nextCheckpoint);
    } catch (cause) {
      return err(
        SorokitErrorCode.INTERNAL,
        `Failed to persist pagination checkpoint for job "${options.jobId}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
        cause,
      );
    }

    currentCheckpoint = nextCheckpoint;

    if (!cursorAdvanced) {
      stopReason = "non_advancing_cursor";
      break;
    }

    cursor = resolvedCursor;

    if (records.length < options.limit) {
      stopReason = "partial_page";
      break;
    }
  }

  return ok({
    jobId: options.jobId,
    order: options.order,
    pagesFetched,
    processedCount,
    skippedDuplicates,
    stopReason,
    checkpoint: currentCheckpoint,
  });
}
