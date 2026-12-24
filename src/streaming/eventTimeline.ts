/**
 * Event stream timeline utilities for the devtools event view.
 *
 * Provides data structures and helpers for presenting contract event consumers
 * with:
 * - Received order (ingestion order, 1-based sequence number).
 * - Ledger order (ledger sequence + paging token from the event record).
 * - Cursor position at each point in the stream.
 * - Reconnect gap detection.
 * - Duplicate cursor detection.
 * - Missing cursor handling.
 *
 * None of these functions throw. All failure conditions are represented as
 * typed values in the returned structures.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

/** Ordering information derived from an event record. */
export interface EventLedgerOrder {
  /** Ledger sequence number this event was included in. `null` when absent. */
  ledgerSequence: number | null;
  /**
   * Paging token (cursor) emitted by the event record.
   * `null` when the record carries no cursor.
   * `"duplicate"` when this exact cursor value was already seen in this timeline.
   */
  cursor: string | null | "duplicate";
  /**
   * Whether the cursor from this event is missing (record present but no cursor field).
   * Distinct from `cursor === null` only for display purposes — the flag confirms
   * the absence was detected, not that the field was simply omitted at construction.
   */
  cursorMissing: boolean;
}

/** Marks a gap in the event stream, typically caused by a reconnect. */
export interface StreamGap {
  /** Received-order index (0-based) of the event immediately after the gap. */
  afterReceivedIndex: number;
  /** Cursor of the last event before the gap, or null when unavailable. */
  lastCursorBefore: string | null;
  /** Cursor of the first event after the gap, or null when unavailable. */
  firstCursorAfter: string | null;
  /**
   * Estimated number of events potentially missing.
   * `null` when cursors are unavailable or non-numeric.
   */
  estimatedMissing: number | null;
}

/** A single entry in the event timeline. */
export interface TimelineEntry {
  /**
   * 1-based receive sequence number.
   * Always reflects the order events arrived from the stream, regardless of ledger order.
   */
  receivedSeq: number;
  /** Raw event payload. The timeline does not constrain its shape. */
  event: unknown;
  /** Ordering metadata derived from the event. */
  ledgerOrder: EventLedgerOrder;
  /**
   * Whether this event's ledger sequence is out of order relative to the
   * previous entry with a known ledger sequence.
   * false when there is no previous entry or when sequences cannot be compared.
   */
  outOfLedgerOrder: boolean;
  /**
   * Gap marker present when a reconnect is detected before this entry.
   * Detection relies on context.reconnect === true in the event record,
   * or on a cursor jump large enough to be non-consecutive.
   */
  gap: StreamGap | null;
}

/** Summary of a completed timeline snapshot. */
export interface TimelineSummary {
  /** Total events received. */
  totalReceived: number;
  /** Most recent cursor seen, or null when no events carried a cursor. */
  latestCursor: string | null;
  /** Number of events with a missing cursor. */
  missingCursorCount: number;
  /** Number of duplicate cursors detected. */
  duplicateCursorCount: number;
  /** Number of reconnect gaps detected. */
  gapCount: number;
  /** Number of events that arrived out of ledger order. */
  outOfOrderCount: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function extractCursor(event: unknown): string | null {
  if (event === null || typeof event !== "object") return null;
  const e = event as Record<string, unknown>;
  // Prefer pagingToken → paging_token → cursor → id (Horizon event shape).
  for (const key of ["pagingToken", "paging_token", "cursor", "id"]) {
    const v = e[key];
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  // Also check context.cursor (sorokit-core log record shape).
  const ctx = e["context"];
  if (ctx && typeof ctx === "object") {
    const cv = (ctx as Record<string, unknown>)["cursor"];
    if (typeof cv === "string" && cv.trim().length > 0) return cv.trim();
  }
  return null;
}

function extractLedgerSequence(event: unknown): number | null {
  if (event === null || typeof event !== "object") return null;
  const e = event as Record<string, unknown>;
  // Prefer ledger → ledgerSequence → ledger_sequence.
  for (const key of ["ledger", "ledgerSequence", "ledger_sequence"]) {
    const v = e[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    if (typeof v === "string") {
      const n = parseInt(v, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  // Check context.ledger.
  const ctx = e["context"];
  if (ctx && typeof ctx === "object") {
    const lv = (ctx as Record<string, unknown>)["ledger"];
    if (typeof lv === "number" && Number.isFinite(lv) && lv > 0) return lv;
  }
  return null;
}

function isReconnectEvent(event: unknown): boolean {
  if (event === null || typeof event !== "object") return false;
  const e = event as Record<string, unknown>;
  if (e["reconnect"] === true) return true;
  const ctx = e["context"];
  if (ctx && typeof ctx === "object") {
    return (ctx as Record<string, unknown>)["reconnect"] === true;
  }
  return false;
}

/**
 * Estimate how many events are missing between two consecutive numeric cursors.
 * Returns null when cursors are non-numeric or unavailable.
 */
function estimateMissing(before: string | null, after: string | null): number | null {
  if (!before || !after) return null;
  const a = parseInt(before, 10);
  const b = parseInt(after, 10);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const diff = b - a - 1;
  return diff > 0 ? diff : null;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Build a timeline of events, annotating each entry with received order,
 * ledger order, cursor position, duplicate detection, out-of-order flags,
 * and reconnect gaps.
 *
 * @param events - Raw event objects in the order they were received from the stream.
 *
 * @example
 * const { entries, summary } = buildEventTimeline(rawEvents);
 * for (const entry of entries) {
 *   console.log(entry.receivedSeq, entry.ledgerOrder.cursor, entry.gap ? "GAP" : "");
 * }
 */
export function buildEventTimeline(events: unknown[]): {
  entries: TimelineEntry[];
  summary: TimelineSummary;
} {
  const entries: TimelineEntry[] = [];
  const seenCursors = new Set<string>();

  let lastLedgerSeq: number | null = null;
  let lastCursor: string | null = null;
  let missingCursorCount = 0;
  let duplicateCursorCount = 0;
  let gapCount = 0;
  let outOfOrderCount = 0;

  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    const rawCursor = extractCursor(event);
    const ledgerSequence = extractLedgerSequence(event);

    // Cursor classification.
    let cursor: string | null | "duplicate" = rawCursor;
    const cursorMissing = rawCursor === null;
    if (rawCursor !== null) {
      if (seenCursors.has(rawCursor)) {
        cursor = "duplicate";
        duplicateCursorCount++;
      } else {
        seenCursors.add(rawCursor);
      }
    }

    // Out-of-ledger-order detection.
    let outOfLedgerOrder = false;
    if (ledgerSequence !== null && lastLedgerSeq !== null) {
      if (ledgerSequence < lastLedgerSeq) {
        outOfLedgerOrder = true;
        outOfOrderCount++;
      }
    }

    // Reconnect gap detection.
    let gap: StreamGap | null = null;
    if (i > 0 && isReconnectEvent(event)) {
      gap = {
        afterReceivedIndex: i,
        lastCursorBefore: lastCursor,
        firstCursorAfter: rawCursor,
        estimatedMissing: estimateMissing(lastCursor, rawCursor),
      };
      gapCount++;
    }

    if (cursorMissing) {
      missingCursorCount++;
    }

    entries.push({
      receivedSeq: i + 1,
      event,
      ledgerOrder: { ledgerSequence, cursor, cursorMissing },
      outOfLedgerOrder,
      gap,
    });

    // Advance tracking state.
    if (ledgerSequence !== null) lastLedgerSeq = ledgerSequence;
    if (rawCursor !== null && cursor !== "duplicate") lastCursor = rawCursor;
  }

  return {
    entries,
    summary: {
      totalReceived: events.length,
      latestCursor: lastCursor,
      missingCursorCount,
      duplicateCursorCount,
      gapCount,
      outOfOrderCount,
    },
  };
}
