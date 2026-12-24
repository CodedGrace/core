/**
 * Contract storage TTL decision guide coverage (#320).
 *
 * Pins the decision boundaries documented in
 * docs/contract-storage-ttl-decisions.md:
 *
 * - TTL classification treats an entry expiring exactly at the current ledger
 *   as expired (inclusive boundary), reports missing entries separately, and
 *   never collapses the two into one state;
 * - read policy options surface expired/missing entries as CONTRACT_READ_FAILED
 *   errors instead of success-shaped results;
 * - renewal urgency is advisory and inclusive at the threshold;
 * - the TTL classification helpers are exported from the public barrel so the
 *   guide's snippets are runnable by consumers;
 * - the guide separates read-only inspection from the restoration transaction
 *   and documents the ledger-based uncertainty and failure codes.
 */
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import * as sorokitCore from "../index";
import {
  classifyContractDataTtl,
  buildContractDataTtlResult,
  readContractDataWithTtl,
  shouldRenewContractData,
} from "../index";
import { SorokitErrorCode } from "../shared/response";

const GUIDE_PATH = path.resolve(
  __dirname,
  "../../docs/contract-storage-ttl-decisions.md",
);
const GUIDE = fs.readFileSync(GUIDE_PATH, "utf8");

const LATEST_LEDGER = 50_000;

describe("TTL classification boundaries (#320)", () => {
  it("classifies a live entry as present with remaining ledgers", () => {
    const state = classifyContractDataTtl(LATEST_LEDGER, 51_000);

    expect(state).toBe("present");

    const annotated = buildContractDataTtlResult(LATEST_LEDGER, 51_000);
    expect(annotated.ttlState).toBe("present");
    expect(annotated.remainingLedgers).toBe(1_000);
    expect(annotated.liveUntilLedgerSeq).toBe(51_000);
    expect(annotated.latestLedger).toBe(LATEST_LEDGER);
  });

  it("treats an entry expiring at the current ledger as expired", () => {
    expect(classifyContractDataTtl(LATEST_LEDGER, LATEST_LEDGER)).toBe("expired");
  });

  it("keeps missing entries distinct from expired ones", () => {
    const state = classifyContractDataTtl(LATEST_LEDGER, undefined);

    expect(state).toBe("missing");

    const annotated = buildContractDataTtlResult(LATEST_LEDGER, undefined);
    expect(annotated.ttlState).toBe("missing");
    expect(annotated.remainingLedgers).toBeUndefined();
    expect(annotated.liveUntilLedgerSeq).toBeUndefined();
  });
});

describe("TTL-aware read policy (#320)", () => {
  it("reports an expired entry as data unless errorOnExpired is set", () => {
    const permissive = readContractDataWithTtl(LATEST_LEDGER, 49_999);

    expect(permissive.status).toBe("ok");
    if (permissive.status !== "ok") throw new Error("expected ok result");
    expect(permissive.data.ttlState).toBe("expired");
    expect(permissive.data.remainingLedgers).toBe(0);
  });

  it("returns CONTRACT_READ_FAILED for an expired entry when errorOnExpired is set", () => {
    const strict = readContractDataWithTtl(LATEST_LEDGER, 49_999, {
      errorOnExpired: true,
    });

    expect(strict.status).toBe("error");
    if (strict.status !== "error") throw new Error("expected error result");
    expect(strict.error.code).toBe(SorokitErrorCode.CONTRACT_READ_FAILED);
    expect(strict.error.message).toContain("expired at ledger 49999");
  });

  it("returns CONTRACT_READ_FAILED for a missing entry only when errorOnMissing is set", () => {
    const permissive = readContractDataWithTtl(LATEST_LEDGER, undefined);
    expect(permissive.status).toBe("ok");
    if (permissive.status !== "ok") throw new Error("expected ok result");
    expect(permissive.data.ttlState).toBe("missing");

    const strict = readContractDataWithTtl(LATEST_LEDGER, undefined, {
      errorOnMissing: true,
    });
    expect(strict.status).toBe("error");
    if (strict.status !== "error") throw new Error("expected error result");
    expect(strict.error.code).toBe(SorokitErrorCode.CONTRACT_READ_FAILED);
    expect(strict.error.message).toContain("missing");
  });
});

describe("renewal urgency threshold (#320)", () => {
  it("recommends renewal at or below the threshold, inclusive", () => {
    expect(shouldRenewContractData(10_000, 10_000)).toBe(true);
    expect(shouldRenewContractData(10_001, 10_000)).toBe(false);
  });

  it("always recommends renewal for an expired entry", () => {
    expect(shouldRenewContractData(0)).toBe(true);
  });
});

describe("TTL guide exports and documentation (#320)", () => {
  it("exposes the TTL helpers from the public barrel", () => {
    const namespace = sorokitCore as Record<string, unknown>;
    expect(typeof namespace.classifyContractDataTtl).toBe("function");
    expect(typeof namespace.buildContractDataTtlResult).toBe("function");
    expect(typeof namespace.readContractDataWithTtl).toBe("function");
    expect(typeof namespace.shouldRenewContractData).toBe("function");
  });

  it("exposes the read-only inspection and restoration APIs used by the guide", () => {
    const namespace = sorokitCore as Record<string, unknown>;
    expect(typeof namespace.calculateStorageRent).toBe("function");
    expect(typeof namespace.renewContractStorage).toBe("function");
  });

  it("documents ledger-based limits and their uncertainty", () => {
    expect(GUIDE).toContain("Ledger-based limits and uncertainty");
    expect(GUIDE).toContain("cadence is not guaranteed");
    expect(GUIDE).toContain("estimatedRenewalCostStroops");
    expect(GUIDE).toContain("estimate");
  });

  it("separates read-only inspection from the restoration transaction", () => {
    expect(GUIDE).toContain("no credentials");
    expect(GUIDE).toContain("does not sign or submit");
    expect(GUIDE).toContain("ExtendFootprintTTL");
    expect(GUIDE).toContain("operationXdr");
    expect(GUIDE).toContain("suggestedSequence");
  });

  it("documents restoration failure handling and protocol limits", () => {
    expect(GUIDE).toContain("NETWORK_ERROR");
    expect(GUIDE).toContain("ACCOUNT_NOT_FOUND");
    expect(GUIDE).toContain("TX_BUILD_FAILED");
    expect(GUIDE).toContain("does not resurrect");
    expect(GUIDE).toContain("never surface stale entry data");
  });

  it("documents the expired/missing distinction and inclusive boundary", () => {
    expect(GUIDE).toContain('"expired"');
    expect(GUIDE).toContain('"missing"');
    expect(GUIDE).toContain("boundary is inclusive");
  });
});
