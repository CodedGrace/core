import { describe, it, expect } from "vitest";
import { projectTtlExpiry, projectTtlFromMissing, TTL_PROJECTION_ASSUMPTIONS } from "./ttlProjection";

describe("projectTtlExpiry", () => {
  it("returns projectedExpiryMs > nowMs for a live entry", () => {
    const nowMs = 1_700_000_000_000;
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 51_000, latestLedger: 50_000 },
      { nowMs, staleAfterLedgers: 2000 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    // 1000 remaining ledgers × 5 s/ledger × 1000 ms/s = 5_000_000 ms
    expect(result.data.projectedExpiryMs).toBe(5_000_000);
    expect(new Date(nowMs + result.data.projectedExpiryMs).toISOString()).toBe(
      result.data.projectedExpiryDate,
    );
  });

  it("returns state expired when liveUntilLedgerSeq <= latestLedger", () => {
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_000, latestLedger: 50_500 },
      { nowMs: 1_700_000_000_000, staleAfterLedgers: 50 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.state).toBe("expired");
    expect(result.data.remainingLedgers).toBe(0);
    expect(result.data.projectedExpiryMs).toBe(0);
  });

  it("boundary: liveUntilLedgerSeq === latestLedger is expired", () => {
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_000, latestLedger: 50_000 },
      { nowMs: 1_700_000_000_000, staleAfterLedgers: 50 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.state).toBe("expired");
    expect(result.data.remainingLedgers).toBe(0);
  });

  it("adds warning when latestLedger may be stale (staleness check)", () => {
    // 200 remaining ledgers > default staleAfterLedgers of 50 → warning
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_200, latestLedger: 50_000 },
      { nowMs: 1_700_000_000_000 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.warning).toBeDefined();
    expect(result.data.warning).toMatch(/stale|chain head/i);
  });

  it("does not add warning when remainingLedgers is within the stale threshold", () => {
    // 10 remaining ledgers <= staleAfterLedgers of 50 → no warning
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_010, latestLedger: 50_000 },
      { nowMs: 1_700_000_000_000, staleAfterLedgers: 50 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.warning).toBeUndefined();
  });

  it("returns an error for invalid stale ledger thresholds", () => {
    const negative = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_100, latestLedger: 50_000 },
      { nowMs: 1_700_000_000_000, staleAfterLedgers: -1 },
    );
    expect(negative.status).toBe("error");

    const nonFinite = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_100, latestLedger: 50_000 },
      { nowMs: Number.NaN },
    );
    expect(nonFinite.status).toBe("error");
  });

  it("returns error for missing TTL (undefined liveUntilLedgerSeq)", () => {
    const result = projectTtlExpiry(
      // Cast to bypass TS type check — simulates runtime data with missing field
      { liveUntilLedgerSeq: undefined as unknown as number, latestLedger: 50_000 },
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("CONTRACT_READ_FAILED");
  });

  it("respects custom ledgerCloseTimeSeconds", () => {
    const nowMs = 1_700_000_000_000;
    // 1000 remaining ledgers × 10 s/ledger = 10_000_000 ms
    const result = projectTtlExpiry(
      {
        liveUntilLedgerSeq: 51_000,
        latestLedger: 50_000,
        ledgerCloseTimeSeconds: 10,
      },
      { nowMs, staleAfterLedgers: 2000 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.projectedExpiryMs).toBe(10_000_000);
    expect(result.data.ledgerCloseTimeSeconds).toBe(10);
  });

  it("includes assumptions in result", () => {
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 51_000, latestLedger: 50_000 },
      { nowMs: 1_700_000_000_000, staleAfterLedgers: 2000 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const { assumptions } = result.data;
    expect(assumptions.latestLedger).toBe(50_000);
    expect(assumptions.liveUntilLedgerSeq).toBe(51_000);
    expect(assumptions.ledgerCloseTimeSeconds).toBe(
      TTL_PROJECTION_ASSUMPTIONS.DEFAULT_LEDGER_CLOSE_TIME_SECONDS,
    );
    expect(typeof assumptions.note).toBe("string");
    expect(assumptions.note.length).toBeGreaterThan(0);
  });

  it("uses nowMs option for deterministic projection", () => {
    const nowMs = 2_000_000_000_000;
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_100, latestLedger: 50_000 },
      { nowMs, staleAfterLedgers: 2000 },
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    // 100 remaining ledgers × 5 s × 1000 ms = 500_000 ms
    const expectedDate = new Date(nowMs + 500_000).toISOString();
    expect(result.data.projectedExpiryDate).toBe(expectedDate);
  });

  it("returns error for negative latestLedger", () => {
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_000, latestLedger: -1 },
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("INVALID_CONFIG");
  });

  it("returns error for non-positive ledgerCloseTimeSeconds", () => {
    const result = projectTtlExpiry(
      { liveUntilLedgerSeq: 50_000, latestLedger: 49_000, ledgerCloseTimeSeconds: 0 },
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("INVALID_CONFIG");
  });
});

describe("projectTtlFromMissing", () => {
  it("returns a CONTRACT_READ_FAILED error for missing entries", () => {
    const result = projectTtlFromMissing();
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("CONTRACT_READ_FAILED");
    expect(result.error.message).toMatch(/missing/i);
  });
});
