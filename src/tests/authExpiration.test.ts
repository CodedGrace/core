import { describe, expect, it } from "vitest";
import { SorokitErrorCode } from "../shared/response";
import {
  checkAuthExpiration,
  checkAuthExpirationBatch,
} from "../soroban/authExpiration";
import type { xdr } from "@stellar/stellar-sdk";

// ---------------------------------------------------------------------------
// Helpers for constructing mock auth entry objects.
//
// Real xdr.SorobanAuthorizationEntry objects require a full XDR round-trip;
// for unit tests we construct plain objects with the same duck-type shape that
// the module's extractExpiryLedger() helper observes.
// ---------------------------------------------------------------------------

function makeAddressAuthEntry(
  signatureExpirationLedger: number,
): xdr.SorobanAuthorizationEntry {
  return {
    credentials: () => ({
      switch: () => ({ name: "sorobanCredentialsAddress" }),
      address: () => ({
        signatureExpirationLedger: () => signatureExpirationLedger,
      }),
    }),
  } as unknown as xdr.SorobanAuthorizationEntry;
}

function makeSourceAccountAuthEntry(): xdr.SorobanAuthorizationEntry {
  return {
    credentials: () => ({
      switch: () => ({ name: "sorobanCredentialsSourceAccount" }),
    }),
  } as unknown as xdr.SorobanAuthorizationEntry;
}

// ---------------------------------------------------------------------------
// checkAuthExpiration — single-entry validation
// ---------------------------------------------------------------------------

describe("checkAuthExpiration", () => {
  describe("input validation", () => {
    it("returns a VALIDATION error when currentLedger is negative", () => {
      const entry = makeAddressAuthEntry(1000);
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: -1 });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.error.code).toBe(SorokitErrorCode.VALIDATION);
        expect(result.error.message).toContain("currentLedger must be a non-negative integer");
      }
    });

    it("returns a VALIDATION error when currentLedger is a float", () => {
      const entry = makeAddressAuthEntry(1000);
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: 1.5 });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.error.code).toBe(SorokitErrorCode.VALIDATION);
      }
    });
  });

  describe("XDR decoding", () => {
    it("returns XDR_INVALID when given a malformed base64 XDR string", () => {
      const result = checkAuthExpiration({
        authEntry: "this-is-not-valid-xdr!!",
        currentLedger: 1000,
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.error.code).toBe(SorokitErrorCode.XDR_INVALID);
        expect(result.error.message).toContain("failed to decode authorization entry XDR");
      }
    });
  });

  describe("non-address credentials (expiry unknown)", () => {
    it("returns ok with valid=false and uncertainty message when credentials are source-account type", () => {
      const entry = makeSourceAccountAuthEntry();
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: 1000 });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(false);
        expect(result.data.expiry.expiryKnown).toBe(false);
        expect(result.data.message).toContain("Re-simulate");
      }
    });
  });

  describe("expired authorization", () => {
    it("returns valid=false when expiresAtLedger is less than currentLedger", () => {
      const entry = makeAddressAuthEntry(100);
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: 200 });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(false);
        expect(result.data.expiry.expired).toBe(true);
        expect(result.data.expiry.expiryKnown).toBe(true);
        expect(result.data.expiry.expiresAtLedger).toBe(100);
        expect(result.data.expiry.ledgersRemaining).toBe(0);
        expect(result.data.message).toContain("expired at ledger 100");
        expect(result.data.message).toContain("Re-simulate");
      }
    });

    it("returns valid=false when expiresAtLedger equals currentLedger (at-boundary expiry)", () => {
      const entry = makeAddressAuthEntry(500);
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: 500 });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(false);
        expect(result.data.expiry.expired).toBe(true);
      }
    });
  });

  describe("valid authorization", () => {
    it("returns valid=true when expiresAtLedger is greater than currentLedger", () => {
      const entry = makeAddressAuthEntry(1000);
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: 50 });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(true);
        expect(result.data.expiry.expired).toBe(false);
        expect(result.data.expiry.expiryKnown).toBe(true);
        expect(result.data.expiry.expiresAtLedger).toBe(1000);
        expect(result.data.expiry.ledgersRemaining).toBe(950);
        expect(result.data.message).toContain("valid");
      }
    });
  });

  describe("grace period", () => {
    it("treats an entry within the grace period as expired", () => {
      // expiresAtLedger=105, currentLedger=100, gracePeriodLedgers=10
      // effectiveExpiry = 105 - 10 = 95, currentLedger(100) >= 95 → expired
      const entry = makeAddressAuthEntry(105);
      const result = checkAuthExpiration({
        authEntry: entry,
        currentLedger: 100,
        gracePeriodLedgers: 10,
      });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(false);
        expect(result.data.expiry.expired).toBe(true);
        expect(result.data.expiry.expiresAtLedger).toBe(105);
      }
    });

    it("treats an entry outside the grace period as valid", () => {
      // expiresAtLedger=200, currentLedger=100, gracePeriodLedgers=10
      // effectiveExpiry = 200 - 10 = 190, currentLedger(100) < 190 → valid
      const entry = makeAddressAuthEntry(200);
      const result = checkAuthExpiration({
        authEntry: entry,
        currentLedger: 100,
        gracePeriodLedgers: 10,
      });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(true);
        expect(result.data.expiry.expired).toBe(false);
      }
    });

    it("defaults gracePeriodLedgers to 0 when omitted", () => {
      // expiresAtLedger=101, currentLedger=100, no grace → valid
      const entry = makeAddressAuthEntry(101);
      const result = checkAuthExpiration({ authEntry: entry, currentLedger: 100 });

      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data.valid).toBe(true);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// checkAuthExpirationBatch — multi-entry validation
// ---------------------------------------------------------------------------

describe("checkAuthExpirationBatch", () => {
  it("returns allValid=true and empty expiredIndices when all entries are valid", () => {
    const entries = [
      makeAddressAuthEntry(2000),
      makeAddressAuthEntry(3000),
    ];
    const batch = checkAuthExpirationBatch({ authEntries: entries, currentLedger: 1000 });

    expect(batch.allValid).toBe(true);
    expect(batch.expiredIndices).toEqual([]);
    expect(batch.results).toHaveLength(2);
    expect(batch.results[0].valid).toBe(true);
    expect(batch.results[1].valid).toBe(true);
  });

  it("returns allValid=false and correct expiredIndices when one entry has expired", () => {
    const entries = [
      makeAddressAuthEntry(2000), // valid — expires after current
      makeAddressAuthEntry(100),  // expired — expires before current
      makeAddressAuthEntry(3000), // valid
    ];
    const batch = checkAuthExpirationBatch({ authEntries: entries, currentLedger: 1000 });

    expect(batch.allValid).toBe(false);
    expect(batch.expiredIndices).toEqual([1]);
    expect(batch.results[0].valid).toBe(true);
    expect(batch.results[1].valid).toBe(false);
    expect(batch.results[2].valid).toBe(true);
  });

  it("reports all failing indices when multiple entries have expired", () => {
    const entries = [
      makeAddressAuthEntry(100),  // expired
      makeAddressAuthEntry(2000), // valid
      makeAddressAuthEntry(50),   // expired
    ];
    const batch = checkAuthExpirationBatch({ authEntries: entries, currentLedger: 1000 });

    expect(batch.allValid).toBe(false);
    expect(batch.expiredIndices).toEqual([0, 2]);
  });

  it("propagates gracePeriodLedgers to each entry check", () => {
    // Both entries nominally expire after currentLedger=100, but within grace period=20
    const entries = [
      makeAddressAuthEntry(115), // effectiveExpiry=95, expired
      makeAddressAuthEntry(118), // effectiveExpiry=98, expired
    ];
    const batch = checkAuthExpirationBatch({
      authEntries: entries,
      currentLedger: 100,
      gracePeriodLedgers: 20,
    });

    expect(batch.allValid).toBe(false);
    expect(batch.expiredIndices).toEqual([0, 1]);
  });

  it("handles an empty entries array", () => {
    const batch = checkAuthExpirationBatch({ authEntries: [], currentLedger: 1000 });

    expect(batch.allValid).toBe(true);
    expect(batch.expiredIndices).toEqual([]);
    expect(batch.results).toHaveLength(0);
  });

  it("treats a malformed XDR string entry as invalid and records its index", () => {
    const entries = [
      makeAddressAuthEntry(2000),
      "not-valid-xdr-at-all",
    ] as Parameters<typeof checkAuthExpirationBatch>[0]["authEntries"];
    const batch = checkAuthExpirationBatch({
      authEntries: entries,
      currentLedger: 1000,
    });

    expect(batch.allValid).toBe(false);
    expect(batch.expiredIndices).toEqual([1]);
    expect(batch.results[1].valid).toBe(false);
  });

  it("includes source-account entries (unknown expiry) in expiredIndices", () => {
    const entries = [
      makeAddressAuthEntry(2000),     // valid
      makeSourceAccountAuthEntry(),   // unknown expiry → valid=false
    ];
    const batch = checkAuthExpirationBatch({ authEntries: entries, currentLedger: 1000 });

    expect(batch.allValid).toBe(false);
    expect(batch.expiredIndices).toEqual([1]);
    expect(batch.results[1].expiry.expiryKnown).toBe(false);
  });
});
