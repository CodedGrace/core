/**
 * Persisted submission state tests (#378).
 *
 * All provider responses are mocked, so the suite is deterministic and makes
 * no network calls. It covers prepared/submitted/included/failed/unknown
 * transitions, idempotent resume, and preserved provider errors.
 */

import { describe, expect, it } from "vitest";
import {
  createInMemorySubmissionStateStore,
  createSubmissionStateTracker,
  parseSubmissionState,
  serializeSubmissionState,
  type SubmissionStatusProvider,
} from "./submissionState";
import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { TransactionResult } from "./types";

function txResult(overrides: Partial<TransactionResult>): TransactionResult {
  return { hash: "txhash", status: "success", ...overrides };
}

function scriptedProvider(
  responses: SorokitResult<TransactionResult>[],
): SubmissionStatusProvider & { calls: string[] } {
  const calls: string[] = [];
  let index = 0;
  return {
    calls,
    async getTransactionStatus(hash) {
      calls.push(hash);
      const response = responses[Math.min(index, responses.length - 1)];
      index += 1;
      return response;
    },
  };
}

function notFoundProvider(): SubmissionStatusProvider {
  return {
    async getTransactionStatus() {
      return err(SorokitErrorCode.TX_NOT_FOUND, "Transaction not found");
    },
  };
}

const FIXED_NOW = 1_700_000_000_000;

function tracker(options: {
  statusProvider?: SubmissionStatusProvider;
  store?: ReturnType<typeof createInMemorySubmissionStateStore>;
}) {
  return createSubmissionStateTracker({
    store: options.store ?? createInMemorySubmissionStateStore(),
    ...(options.statusProvider ? { statusProvider: options.statusProvider } : {}),
    now: () => FIXED_NOW,
  });
}

describe("submission state model", () => {
  it("records prepared state keyed by hash with zero attempts", () => {
    const store = createInMemorySubmissionStateStore();
    const trackerInstance = tracker({ store });
    const record = trackerInstance.recordPrepared({
      hash: "abc",
      envelopeXdr: "AAAA",
    });
    expect(record.state).toBe("prepared");
    expect(record.attempts).toBe(0);
    expect(record.envelopeXdr).toBe("AAAA");
    expect(trackerInstance.get("abc")).toEqual(record);
  });

  it("counts exactly one attempt for repeated submitted transitions", () => {
    const trackerInstance = tracker({});
    const first = trackerInstance.recordSubmitted("abc");
    const second = trackerInstance.recordSubmitted("abc");
    expect(first.state).toBe("submitted");
    expect(second.attempts).toBe(1);
    expect(second.updatedAt).toBe(first.updatedAt);
  });

  it("does not regress included or failed records on later submissions", () => {
    const trackerInstance = tracker({});
    trackerInstance.recordIncluded("abc", 4242);
    const after = trackerInstance.recordSubmitted("abc");
    expect(after.state).toBe("included");
    expect(after.includedLedger).toBe(4242);
    expect(after.attempts).toBe(1);
  });

  it("preserves the original error code and message on failure", () => {
    const trackerInstance = tracker({});
    const failure = err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "insufficient fee",
    );
    const record = trackerInstance.recordFailed("abc", failure.error);
    expect(record.state).toBe("failed");
    expect(record.error).toEqual({
      code: SorokitErrorCode.TX_SUBMIT_FAILED,
      message: "insufficient fee",
    });
    const again = trackerInstance.recordFailed("abc", failure.error);
    expect(again.updatedAt).toBe(record.updatedAt);
  });
});

describe("resume with mocked providers", () => {
  it("promotes unknown to included on a successful provider response", async () => {
    const provider = scriptedProvider([
      ok(txResult({ status: "success", ledger: 99 })),
    ]);
    const trackerInstance = tracker({ statusProvider: provider });
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("ok");
    expect(result.data?.record.state).toBe("included");
    expect(result.data?.record.includedLedger).toBe(99);
    expect(result.data?.consultedProvider).toBe(true);
  });

  it("keeps acceptance undetermined when the provider reports not found", async () => {
    const trackerInstance = tracker({ statusProvider: notFoundProvider() });
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("ok");
    expect(result.data?.record.state).toBe("unknown");
    expect(result.data?.record.note).toContain("undetermined");
  });

  it("maps a provider failed status to the failed state with a preserved error", async () => {
    const provider = scriptedProvider([
      ok(txResult({ status: "failed", resultXdr: "AAAA" })),
    ]);
    const trackerInstance = tracker({ statusProvider: provider });
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("ok");
    expect(result.data?.record.state).toBe("failed");
    expect(result.data?.record.error?.code).toBe(
      SorokitErrorCode.TX_SUBMIT_FAILED,
    );
  });

  it("keeps submitted state when the provider reports pending", async () => {
    const trackerInstance = tracker({
      statusProvider: scriptedProvider([ok(txResult({ status: "pending" }))]),
    });
    trackerInstance.recordSubmitted("abc");
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("ok");
    expect(result.data?.record.state).toBe("submitted");
    expect(result.data?.record.attempts).toBe(1);
  });

  it("is idempotent: settled records never re-consult the provider", async () => {
    const provider = scriptedProvider([
      ok(txResult({ status: "success", ledger: 7 })),
    ]);
    const trackerInstance = tracker({ statusProvider: provider });
    const first = await trackerInstance.resume("abc");
    const second = await trackerInstance.resume("abc");
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    expect(provider.calls).toEqual(["abc"]);
    expect(second.data?.record.updatedAt).toBe(first.data?.record.updatedAt);
  });

  it("surfaces provider errors without mutating the stored state", async () => {
    const store = createInMemorySubmissionStateStore();
    const trackerInstance = tracker({
      store,
      statusProvider: {
        async getTransactionStatus() {
          return err(SorokitErrorCode.NETWORK_ERROR, "horizon unreachable");
        },
      },
    });
    trackerInstance.recordSubmitted("abc");
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("error");
    expect(result.error.code).toBe(SorokitErrorCode.NETWORK_ERROR);
    expect(result.error.message).toContain("abc");
    expect(store.load("abc")?.state).toBe("submitted");
  });

  it("reports a missing provider as configuration error instead of guessing", async () => {
    const trackerInstance = tracker({});
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("error");
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
  });

  it("treats a provider not_found status as an undetermined acceptance", async () => {
    const trackerInstance = tracker({
      statusProvider: scriptedProvider([
        ok(txResult({ status: "not_found" })),
      ]),
    });
    const result = await trackerInstance.resume("abc");
    expect(result.status).toBe("ok");
    expect(result.data?.record.state).toBe("unknown");
  });
});

describe("submission state persistence helpers", () => {
  it("round-trips a record through serialize and parse", () => {
    const trackerInstance = tracker({});
    const record = trackerInstance.recordIncluded("abc", 31);
    const parsed = parseSubmissionState(serializeSubmissionState(record));
    expect(parsed.status).toBe("ok");
    expect(parsed.data).toEqual(record);
  });

  it("rejects malformed persisted records with field-level messages", () => {
    const badHash = parseSubmissionState(JSON.stringify({ state: "prepared" }));
    expect(badHash.status).toBe("error");
    expect(badHash.error.message).toContain("hash");

    const badState = parseSubmissionState(
      JSON.stringify({
        hash: "abc",
        state: "queued",
        attempts: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    expect(badState.status).toBe("error");
    expect(badState.error.message).toContain("unsupported state");

    const badJson = parseSubmissionState("{not json");
    expect(badJson.status).toBe("error");
    expect(badJson.error.message).toContain("JSON");
  });
});
