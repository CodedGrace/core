/**
 * Deterministic tests for checkpoint-safe Horizon pagination (#381).
 *
 * Uses mocked Horizon page providers — no network calls are made.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import { err, ok, SorokitErrorCode } from "../shared/response";
import {
  InMemoryCheckpointStore,
  InMemoryIdempotencyStore,
  runCheckpointedPagination,
} from "../../examples/horizon-checkpoint-pagination/src/checkpointPaginator";
import type {
  HorizonPageRequest,
  HorizonPageResponse,
} from "../../examples/horizon-checkpoint-pagination/src/checkpointPaginator";

interface MockHistoryRecord {
  id: string;
  pagingToken: string;
  ledger: number;
}

function makePage(
  start: number,
  count: number,
  prefix = "pt-",
): HorizonPageResponse<MockHistoryRecord> {
  const records: MockHistoryRecord[] = Array.from({ length: count }, (_, i) => {
    const seq = start + i;
    return {
      id: `op-${seq}`,
      pagingToken: `${prefix}${seq}`,
      ledger: 1000 + seq,
    };
  });
  const last = records[records.length - 1];
  return {
    records,
    nextCursor: last ? last.pagingToken : null,
  };
}

describe("Checkpoint-safe Horizon pagination (#381)", () => {
  it("persists cursor after each page and completes on a partial final page", async () => {
    const checkpointStore = new InMemoryCheckpointStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const processed: string[] = [];
    const seenCursors: (string | null)[] = [];

    const pages = [makePage(1, 2), makePage(3, 2), makePage(5, 1)];
    let pageIdx = 0;

    const result = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "payments-job-1",
      order: "asc",
      limit: 2,
      maxPages: 10,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async (req: HorizonPageRequest) => {
        seenCursors.push(req.cursor);
        const page = pages[pageIdx++];
        return ok(page ?? { records: [], nextCursor: null });
      },
      processPage: (records) => {
        processed.push(...records.map((r) => r.id));
      },
      now: () => new Date("2026-06-01T00:00:00.000Z"),
    });

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.pagesFetched).toBe(3);
      expect(result.data.processedCount).toBe(5);
      expect(result.data.skippedDuplicates).toBe(0);
      expect(result.data.stopReason).toBe("partial_page");
      expect(result.data.checkpoint?.cursor).toBe("pt-5");
      expect(result.data.checkpoint?.pagesCommitted).toBe(3);
    }

    expect(seenCursors).toEqual([null, "pt-2", "pt-4"]);
    expect(processed).toEqual(["op-1", "op-2", "op-3", "op-4", "op-5"]);
    expect(checkpointStore.load("payments-job-1")?.cursor).toBe("pt-5");
  });

  it("preserves original Horizon error on mid-run failure without advancing checkpoint and resumes cleanly on restart", async () => {
    const checkpointStore = new InMemoryCheckpointStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const processed: string[] = [];

    const originalCause = new Error("Horizon 503 service unavailable");
    let callCount = 0;

    // Run 1: page 1 succeeds, page 2 fails with SERVICE_UNAVAILABLE.
    const firstRun = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "restart-job",
      order: "asc",
      limit: 2,
      maxPages: 5,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async () => {
        callCount += 1;
        if (callCount === 1) return ok(makePage(1, 2));
        return err(
          SorokitErrorCode.SERVICE_UNAVAILABLE,
          "Horizon temporarily unavailable",
          originalCause,
        );
      },
      processPage: (records) => {
        processed.push(...records.map((r) => r.id));
      },
    });

    // Must preserve original error — never a success-shaped fallback.
    expect(firstRun.status).toBe("error");
    expect(firstRun.data).toBeNull();
    if (firstRun.status === "error") {
      expect(firstRun.error.code).toBe(SorokitErrorCode.SERVICE_UNAVAILABLE);
      expect(firstRun.error.cause).toBe(originalCause);
    }

    // Checkpoint remains safely at page 1's last token.
    expect(checkpointStore.load("restart-job")?.cursor).toBe("pt-2");

    // Run 2 (restart): resumes from "pt-2" and processes page 2 cleanly.
    const restartCursors: (string | null)[] = [];
    const secondRun = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "restart-job",
      order: "asc",
      limit: 2,
      maxPages: 5,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async (req) => {
        restartCursors.push(req.cursor);
        return ok(makePage(3, 1));
      },
      processPage: (records) => {
        processed.push(...records.map((r) => r.id));
      },
    });

    expect(secondRun.status).toBe("ok");
    expect(restartCursors).toEqual(["pt-2"]);
    expect(processed).toEqual(["op-1", "op-2", "op-3"]);
    expect(checkpointStore.load("restart-job")?.cursor).toBe("pt-3");
  });

  it("skips duplicate records when a crash occurs before checkpoint save and replays the page on restart", async () => {
    const idempotencyStore = new InMemoryIdempotencyStore();
    const processed: string[] = [];

    // Checkpoint store fails to save on the first run after records were processed.
    const innerStore = new InMemoryCheckpointStore();
    let failFirstSave = true;
    const flakyCheckpointStore = {
      load: (jobId: string) => innerStore.load(jobId),
      save: (jobId: string, cp: Parameters<typeof innerStore.save>[1]) => {
        if (failFirstSave) {
          failFirstSave = false;
          throw new Error("disk flush failed");
        }
        innerStore.save(jobId, cp);
      },
    };

    const page1 = makePage(1, 2);

    const run1 = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "dedup-job",
      order: "asc",
      limit: 2,
      maxPages: 5,
      checkpointStore: flakyCheckpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async () => ok(page1),
      processPage: (records) => {
        processed.push(...records.map((r) => r.id));
      },
    });

    expect(run1.status).toBe("error");
    expect(innerStore.load("dedup-job")).toBeNull();
    expect(processed).toEqual(["op-1", "op-2"]);

    // Restart replays page 1 (plus a new page 2). Page 1 records must NOT be processed twice.
    let restartCall = 0;
    const run2 = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "dedup-job",
      order: "asc",
      limit: 2,
      maxPages: 5,
      checkpointStore: flakyCheckpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async () => {
        restartCall += 1;
        if (restartCall === 1) return ok(page1);
        return ok(makePage(3, 1));
      },
      processPage: (records) => {
        processed.push(...records.map((r) => r.id));
      },
    });

    expect(run2.status).toBe("ok");
    if (run2.status === "ok") {
      expect(run2.data.skippedDuplicates).toBe(2);
      expect(run2.data.processedCount).toBe(1);
    }
    expect(processed).toEqual(["op-1", "op-2", "op-3"]);
    expect(innerStore.load("dedup-job")?.cursor).toBe("pt-3");
  });

  it("handles new records arriving during an asc run and bounds work via maxPages (no snapshot guarantee)", async () => {
    const checkpointStore = new InMemoryCheckpointStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const processed: string[] = [];

    // Simulate a live Horizon stream where new ledgers keep producing full pages.
    let nextSeq = 1;
    const fetchPage = vi.fn(async () => {
      const page = makePage(nextSeq, 2);
      nextSeq += 2;
      return ok(page);
    });

    const run1 = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "growing-stream-job",
      order: "asc",
      limit: 2,
      maxPages: 2,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage,
      processPage: (records) => {
        processed.push(...records.map((r) => r.id));
      },
    });

    expect(run1.status).toBe("ok");
    if (run1.status === "ok") {
      expect(run1.data.stopReason).toBe("max_pages_reached");
      expect(run1.data.pagesFetched).toBe(2);
      expect(run1.data.processedCount).toBe(4);
      expect(run1.data.checkpoint?.cursor).toBe("pt-4");
    }
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("stops safely on a repeated non-advancing cursor instead of looping forever", async () => {
    const checkpointStore = new InMemoryCheckpointStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const stuckPage = makePage(1, 2);

    const fetchPage = vi.fn(async () => ok(stuckPage));

    const result = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "stuck-cursor-job",
      order: "asc",
      limit: 2,
      maxPages: 10,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage,
      processPage: () => {},
    });

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.stopReason).toBe("non_advancing_cursor");
      expect(result.data.pagesFetched).toBe(2);
    }
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("rejects mismatched pagination order on restart and invalid limit/maxPages", async () => {
    const checkpointStore = new InMemoryCheckpointStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    checkpointStore.save("order-job", {
      cursor: "pt-10",
      order: "asc",
      pagesCommitted: 1,
      recordsProcessed: 10,
      updatedAt: "2026-06-01T00:00:00.000Z",
    });

    const mismatch = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "order-job",
      order: "desc",
      limit: 10,
      maxPages: 5,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async () => ok({ records: [], nextCursor: null }),
      processPage: () => {},
    });

    expect(mismatch.status).toBe("error");
    if (mismatch.status === "error") {
      expect(mismatch.error.code).toBe(SorokitErrorCode.VALIDATION);
      expect(mismatch.error.message).toMatch(/order mismatch/i);
    }

    const badLimit = await runCheckpointedPagination<MockHistoryRecord>({
      jobId: "bad-limit-job",
      order: "asc",
      limit: 201,
      maxPages: 5,
      checkpointStore,
      idempotencyStore,
      getRecordKey: (r) => r.pagingToken,
      fetchPage: async () => ok({ records: [], nextCursor: null }),
      processPage: () => {},
    });
    expect(badLimit.status).toBe("error");
    if (badLimit.status === "error") {
      expect(badLimit.error.code).toBe(SorokitErrorCode.VALIDATION);
    }
  });

  it("documentation covers cursor persistence, restarts, idempotency, and explicitly disclaims snapshot guarantees", () => {
    const docPath = path.resolve(
      __dirname,
      "../../docs/horizon-checkpoint-pagination.md",
    );
    const content = fs.readFileSync(docPath, "utf8");

    expect(content).toMatch(/do \*\*not\*\* provide a point-in-time snapshot/i);
    expect(content).toMatch(/Cursor Persistence and Restart Behavior/i);
    expect(content).toMatch(/Duplicate-Safe Processing/i);
    expect(content).toMatch(/asc.*desc/is);
  });
});
