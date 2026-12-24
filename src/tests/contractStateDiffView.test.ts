/**
 * Deterministic tests for the readable contract state diff view (#345).
 */

import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, it, expect } from "vitest";
import { diffContractState } from "../soroban/stateSnapshots";
import type {
  ContractStateDiff,
  ContractStateSnapshot,
} from "../soroban/stateSnapshots";
import {
  buildContractStateDiffView,
  decodeXdrStateValue,
  formatContractStateDiffText,
} from "../soroban/stateDiffView";
import { SorokitErrorCode } from "../shared/response";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

function encodeScVal(value: unknown, type?: string): string {
  const scVal = type
    ? nativeToScVal(value, { type })
    : nativeToScVal(value);
  return scVal.toXDR("base64");
}

function makeSnapshot(
  entries: Array<{ key: string; value: string; lastModifiedLedger?: number }>,
  digest: string,
): ContractStateSnapshot {
  return {
    contractId: CONTRACT_ID,
    capturedAt: 1_700_000_000_000,
    entries,
    digest,
  };
}

describe("Readable contract state diff view (#345)", () => {
  it("renders added, removed, and changed entries with decoded values and retained raw XDR", () => {
    const keyCounter = encodeScVal("counter", "symbol");
    const keyRemoved = encodeScVal("legacy_flag", "symbol");
    const keyAdded = encodeScVal("balance", "symbol");

    const valCounterBefore = encodeScVal(1, "u32");
    const valCounterAfter = encodeScVal(2, "u32");
    const valFlag = encodeScVal(true, "bool");
    const valBigBalance = xdr.ScVal.scvI128(
      new xdr.Int128Parts({
        hi: xdr.Int64.fromString("0"),
        lo: xdr.Uint64.fromString("5000000000"),
      }),
    ).toXDR("base64");

    const before = makeSnapshot(
      [
        { key: keyCounter, value: valCounterBefore, lastModifiedLedger: 100 },
        { key: keyRemoved, value: valFlag, lastModifiedLedger: 90 },
      ],
      "digest-before",
    );
    const after = makeSnapshot(
      [
        { key: keyCounter, value: valCounterAfter, lastModifiedLedger: 105 },
        { key: keyAdded, value: valBigBalance, lastModifiedLedger: 105 },
      ],
      "digest-after",
    );

    const diff = diffContractState(before, after);
    const result = buildContractStateDiffView(diff);

    expect(result.status).toBe("ok");
    if (result.status === "error") return;

    const view = result.data;
    expect(view.summary.totalChanges).toBe(3);
    expect(view.summary.displayedChanges).toBe(3);
    expect(view.summary.added).toBe(1);
    expect(view.summary.removed).toBe(1);
    expect(view.summary.changed).toBe(1);
    expect(view.summary.undecodableEntries).toBe(0);
    expect(view.entries).toHaveLength(3);

    const added = view.entries.find((e) => e.kind === "added");
    const removed = view.entries.find((e) => e.kind === "removed");
    const changed = view.entries.find((e) => e.kind === "changed");

    expect(added?.changeSymbol).toBe("+");
    expect(added?.key.rawXdr).toBe(keyAdded);
    expect(added?.key.decoded).toBe("balance");
    expect(added?.after?.rawXdr).toBe(valBigBalance);
    expect(added?.after?.display).toBe("5000000000n");

    expect(removed?.changeSymbol).toBe("-");
    expect(removed?.key.rawXdr).toBe(keyRemoved);
    expect(removed?.before?.rawXdr).toBe(valFlag);
    expect(removed?.before?.decoded).toBe(true);

    expect(changed?.changeSymbol).toBe("~");
    expect(changed?.key.rawXdr).toBe(keyCounter);
    expect(changed?.before?.decoded).toBe(1);
    expect(changed?.before?.rawXdr).toBe(valCounterBefore);
    expect(changed?.after?.decoded).toBe(2);
    expect(changed?.after?.rawXdr).toBe(valCounterAfter);
    expect(changed?.ledgerChange).toEqual({ from: 100, to: 105 });
    expect(changed?.ariaLabel).toContain("Changed");

    // Plain-text report retains raw XDR and readable symbols.
    expect(view.textReport).toContain("+ [ADDED]");
    expect(view.textReport).toContain("- [REMOVED]");
    expect(view.textReport).toContain("~ [CHANGED]");
    expect(view.textReport).toContain(valCounterBefore);
    expect(view.textReport).toContain(valCounterAfter);
  });

  it("handles undecodable XDR keys and values safely without omitting any entry", () => {
    const validKey = encodeScVal("good_key", "symbol");
    const malformedXdr = "%%%not-valid-base64%%%";
    const truncatedXdr = "AAAA"; // valid base64, invalid ScVal XDR

    const diff: ContractStateDiff = {
      contractId: CONTRACT_ID,
      beforeDigest: "a",
      afterDigest: "b",
      added: 1,
      removed: 0,
      changed: 1,
      changes: [
        {
          kind: "added",
          key: malformedXdr,
          after: { key: malformedXdr, value: truncatedXdr },
        },
        {
          kind: "changed",
          key: validKey,
          before: { key: validKey, value: encodeScVal("ok", "string") },
          after: { key: validKey, value: malformedXdr },
        },
      ],
    };

    const result = buildContractStateDiffView(diff);
    expect(result.status).toBe("ok");
    if (result.status === "error") return;

    const view = result.data;
    // Zero entries omitted.
    expect(view.entries).toHaveLength(2);
    expect(view.summary.totalChanges).toBe(2);
    expect(view.summary.undecodableEntries).toBe(2);
    expect(view.summary.headline).toContain("undecodable XDR");

    const first = view.entries[0]!;
    expect(first.hasUndecodableData).toBe(true);
    expect(first.key.status).toBe("undecodable");
    expect(first.key.rawXdr).toBe(malformedXdr);
    expect(first.key.decodeError).toBeDefined();
    expect(first.after?.status).toBe("undecodable");
    expect(first.after?.rawXdr).toBe(truncatedXdr);

    const second = view.entries[1]!;
    expect(second.before?.status).toBe("decoded");
    expect(second.after?.status).toBe("undecodable");
    expect(second.after?.rawXdr).toBe(malformedXdr);
    expect(view.textReport).toContain("[undecodable XDR]");
  });

  it("identifies ledger-only metadata changes when encoded value is unchanged", () => {
    const keyXdr = encodeScVal("ttl_key", "symbol");
    const valXdr = encodeScVal("same", "string");

    const diff = diffContractState(
      makeSnapshot([{ key: keyXdr, value: valXdr, lastModifiedLedger: 10 }], "d1"),
      makeSnapshot([{ key: keyXdr, value: valXdr, lastModifiedLedger: 20 }], "d2"),
    );

    const result = buildContractStateDiffView(diff);
    expect(result.status).toBe("ok");
    if (result.status === "error") return;

    expect(result.data.entries).toHaveLength(1);
    expect(result.data.entries[0]?.metadataOnlyChange).toBe(true);
    expect(result.data.entries[0]?.ariaLabel).toContain("Changed metadata");
  });

  it("keeps unfiltered totalChanges explicit when filterKinds is supplied", () => {
    const k1 = encodeScVal("k1", "symbol");
    const k2 = encodeScVal("k2", "symbol");
    const v1 = encodeScVal(1, "u32");

    const diff = diffContractState(
      makeSnapshot([{ key: k1, value: v1 }], "d1"),
      makeSnapshot([{ key: k2, value: v1 }], "d2"),
    );

    const filtered = buildContractStateDiffView(diff, {
      filterKinds: ["added"],
      includeRawXdrInText: false,
    });
    expect(filtered.status).toBe("ok");
    if (filtered.status === "error") return;

    expect(filtered.data.summary.totalChanges).toBe(2);
    expect(filtered.data.summary.displayedChanges).toBe(1);
    expect(filtered.data.entries).toHaveLength(1);
    expect(filtered.data.entries[0]?.kind).toBe("added");
    expect(filtered.data.appliedKindFilter).toEqual(["added"]);
    expect(filtered.data.textReport).not.toContain("rawXdr:");
  });

  it("handles empty diffs cleanly", () => {
    const snap = makeSnapshot([], "same");
    const diff = diffContractState(snap, snap);
    const result = buildContractStateDiffView(diff);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.entries).toHaveLength(0);
      expect(result.data.summary.headline).toContain("No contract state changes");
      expect(result.data.textReport).toContain("No state entries to display.");
    }
  });

  it("returns explicit validation error for malformed diff inputs (no success-shaped fallback)", () => {
    const nullRes = buildContractStateDiffView(null as unknown as ContractStateDiff);
    expect(nullRes.status).toBe("error");
    expect(nullRes.data).toBeNull();
    if (nullRes.status === "error") {
      expect(nullRes.error.code).toBe(SorokitErrorCode.VALIDATION);
    }

    const badFilter = buildContractStateDiffView(
      {
        contractId: CONTRACT_ID,
        beforeDigest: "a",
        afterDigest: "b",
        changes: [],
        added: 0,
        removed: 0,
        changed: 0,
      },
      { filterKinds: ["unknown" as "added"] },
    );
    expect(badFilter.status).toBe("error");
  });

  it("decodeXdrStateValue and formatContractStateDiffText preserve raw XDR on empty input", () => {
    const emptyDecoded = decodeXdrStateValue("");
    expect(emptyDecoded.status).toBe("undecodable");
    expect(emptyDecoded.rawXdr).toBe("");
    expect(emptyDecoded.decodeError).toMatch(/empty/i);

    const rendered = formatContractStateDiffText({
      contractId: CONTRACT_ID,
      beforeDigest: "a",
      afterDigest: "b",
      summary: {
        totalChanges: 0,
        displayedChanges: 0,
        added: 0,
        removed: 0,
        changed: 0,
        undecodableEntries: 0,
        headline: "No contract state changes detected.",
      },
      entries: [],
    });
    expect(rendered).toContain(CONTRACT_ID);
  });
});
