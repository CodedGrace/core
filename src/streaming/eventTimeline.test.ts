import { describe, expect, it } from "vitest";
import { buildEventTimeline } from "./eventTimeline";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeEvent(opts: {
  pagingToken?: string;
  ledger?: number;
  reconnect?: boolean;
} = {}) {
  return {
    ...(opts.pagingToken !== undefined ? { pagingToken: opts.pagingToken } : {}),
    ...(opts.ledger !== undefined ? { ledger: opts.ledger } : {}),
    ...(opts.reconnect !== undefined ? { reconnect: opts.reconnect } : {}),
  };
}

// ─── Empty input ─────────────────────────────────────────────────────────────

describe("buildEventTimeline — empty input", () => {
  it("returns empty entries and zeroed summary", () => {
    const { entries, summary } = buildEventTimeline([]);
    expect(entries).toHaveLength(0);
    expect(summary.totalReceived).toBe(0);
    expect(summary.latestCursor).toBeNull();
    expect(summary.missingCursorCount).toBe(0);
    expect(summary.duplicateCursorCount).toBe(0);
    expect(summary.gapCount).toBe(0);
    expect(summary.outOfOrderCount).toBe(0);
  });
});

// ─── Received order ───────────────────────────────────────────────────────────

describe("received order", () => {
  it("assigns 1-based receivedSeq in input order", () => {
    const events = [makeEvent({ pagingToken: "1" }), makeEvent({ pagingToken: "2" })];
    const { entries } = buildEventTimeline(events);
    expect(entries[0]!.receivedSeq).toBe(1);
    expect(entries[1]!.receivedSeq).toBe(2);
  });

  it("preserves event reference in entry.event", () => {
    const e = makeEvent({ pagingToken: "a" });
    const { entries } = buildEventTimeline([e]);
    expect(entries[0]!.event).toBe(e);
  });
});

// ─── Cursor handling ─────────────────────────────────────────────────────────

describe("cursor handling", () => {
  it("extracts cursor from pagingToken", () => {
    const { entries } = buildEventTimeline([makeEvent({ pagingToken: "tok1" })]);
    expect(entries[0]!.ledgerOrder.cursor).toBe("tok1");
    expect(entries[0]!.ledgerOrder.cursorMissing).toBe(false);
  });

  it("sets cursorMissing=true when no cursor field present", () => {
    const { entries } = buildEventTimeline([makeEvent()]);
    expect(entries[0]!.ledgerOrder.cursor).toBeNull();
    expect(entries[0]!.ledgerOrder.cursorMissing).toBe(true);
  });

  it("marks duplicate cursors as 'duplicate'", () => {
    const events = [
      makeEvent({ pagingToken: "dup" }),
      makeEvent({ pagingToken: "dup" }),
    ];
    const { entries, summary } = buildEventTimeline(events);
    expect(entries[0]!.ledgerOrder.cursor).toBe("dup");
    expect(entries[1]!.ledgerOrder.cursor).toBe("duplicate");
    expect(summary.duplicateCursorCount).toBe(1);
  });

  it("tracks latestCursor as the last distinct cursor seen", () => {
    const events = [
      makeEvent({ pagingToken: "10" }),
      makeEvent({ pagingToken: "20" }),
    ];
    const { summary } = buildEventTimeline(events);
    expect(summary.latestCursor).toBe("20");
  });

  it("counts missing cursors correctly", () => {
    const events = [makeEvent(), makeEvent({ pagingToken: "5" }), makeEvent()];
    const { summary } = buildEventTimeline(events);
    expect(summary.missingCursorCount).toBe(2);
  });
});

// ─── Ledger order ─────────────────────────────────────────────────────────────

describe("ledger order", () => {
  it("extracts ledgerSequence from ledger field", () => {
    const { entries } = buildEventTimeline([makeEvent({ ledger: 42 })]);
    expect(entries[0]!.ledgerOrder.ledgerSequence).toBe(42);
  });

  it("sets ledgerSequence=null when absent", () => {
    const { entries } = buildEventTimeline([makeEvent()]);
    expect(entries[0]!.ledgerOrder.ledgerSequence).toBeNull();
  });

  it("flags out-of-order events when ledger sequence goes backward", () => {
    const events = [
      makeEvent({ ledger: 100, pagingToken: "a" }),
      makeEvent({ ledger: 50, pagingToken: "b" }),
    ];
    const { entries, summary } = buildEventTimeline(events);
    expect(entries[0]!.outOfLedgerOrder).toBe(false);
    expect(entries[1]!.outOfLedgerOrder).toBe(true);
    expect(summary.outOfOrderCount).toBe(1);
  });

  it("does not flag out-of-order when sequences are ascending", () => {
    const events = [
      makeEvent({ ledger: 10 }),
      makeEvent({ ledger: 11 }),
      makeEvent({ ledger: 12 }),
    ];
    const { summary } = buildEventTimeline(events);
    expect(summary.outOfOrderCount).toBe(0);
  });

  it("does not flag out-of-order when only one event has a ledger sequence", () => {
    const events = [makeEvent(), makeEvent({ ledger: 50 })];
    const { entries } = buildEventTimeline(events);
    expect(entries[1]!.outOfLedgerOrder).toBe(false);
  });
});

// ─── Reconnect gap detection ───────────────────────────────────────────────────

describe("reconnect gap detection", () => {
  it("inserts a gap entry when reconnect=true on a non-first event", () => {
    const events = [
      makeEvent({ pagingToken: "10" }),
      makeEvent({ pagingToken: "20", reconnect: true }),
    ];
    const { entries, summary } = buildEventTimeline(events);
    expect(entries[1]!.gap).not.toBeNull();
    expect(entries[1]!.gap!.afterReceivedIndex).toBe(1);
    expect(entries[1]!.gap!.lastCursorBefore).toBe("10");
    expect(entries[1]!.gap!.firstCursorAfter).toBe("20");
    expect(summary.gapCount).toBe(1);
  });

  it("estimates missing events when cursors are numeric", () => {
    const events = [
      makeEvent({ pagingToken: "10" }),
      makeEvent({ pagingToken: "15", reconnect: true }),
    ];
    const { entries } = buildEventTimeline(events);
    expect(entries[1]!.gap!.estimatedMissing).toBe(4); // 11,12,13,14
  });

  it("sets estimatedMissing=null when cursors are non-numeric", () => {
    const events = [
      makeEvent({ pagingToken: "abc" }),
      makeEvent({ pagingToken: "def", reconnect: true }),
    ];
    const { entries } = buildEventTimeline(events);
    expect(entries[1]!.gap!.estimatedMissing).toBeNull();
  });

  it("does not add a gap on the very first event even with reconnect=true", () => {
    const events = [makeEvent({ reconnect: true })];
    const { entries, summary } = buildEventTimeline(events);
    expect(entries[0]!.gap).toBeNull();
    expect(summary.gapCount).toBe(0);
  });

  it("counts multiple gaps", () => {
    const events = [
      makeEvent({ pagingToken: "1" }),
      makeEvent({ pagingToken: "5", reconnect: true }),
      makeEvent({ pagingToken: "9" }),
      makeEvent({ pagingToken: "20", reconnect: true }),
    ];
    const { summary } = buildEventTimeline(events);
    expect(summary.gapCount).toBe(2);
  });
});

// ─── Edge cases ───────────────────────────────────────────────────────────────

describe("edge cases", () => {
  it("handles non-object events without throwing", () => {
    expect(() => buildEventTimeline([null, undefined, 42, "str", true])).not.toThrow();
  });

  it("handles events missing all known cursor keys", () => {
    const { entries } = buildEventTimeline([{ foo: "bar" }]);
    expect(entries[0]!.ledgerOrder.cursor).toBeNull();
    expect(entries[0]!.ledgerOrder.cursorMissing).toBe(true);
  });

  it("extracts cursor from context.cursor (sorokit log record shape)", () => {
    const event = { context: { cursor: "ctx-tok" } };
    const { entries } = buildEventTimeline([event]);
    expect(entries[0]!.ledgerOrder.cursor).toBe("ctx-tok");
  });

  it("extracts ledger from context.ledger", () => {
    const event = { context: { ledger: 77 } };
    const { entries } = buildEventTimeline([event]);
    expect(entries[0]!.ledgerOrder.ledgerSequence).toBe(77);
  });
});
