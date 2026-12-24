/**
 * Persisted transaction submission state for server workers (#378).
 *
 * A worker can crash (or be redeployed) between submitting a transaction and
 * observing its inclusion in a ledger. When it restarts, the application must
 * answer one question per transaction hash: was it accepted? Treating a
 * missing confirmation as success, or a missing transaction as failure, both
 * risk double submission or lost tracking.
 *
 * This module exposes a persistence-friendly state model keyed by transaction
 * hash with five explicit states — `prepared`, `submitted`, `included`,
 * `failed`, and `unknown` — plus an idempotent `resume` that reconciles stored
 * state against a status provider (Horizon/RPC by default, or any mocked
 * provider in tests).
 *
 * Design rules:
 *  - Transitions only move forward except `resume`, which may promote
 *    `unknown`/`submitted` to `included`/`failed` once evidence exists.
 *  - Re-running any transition or `resume` for an already-settled hash is a
 *    no-op: state, attempt counters, and timestamps stay stable.
 *  - Original errors are preserved as `{ code, message }`; no payloads,
 *    envelopes beyond the caller-supplied hash/envelope reference, or secrets
 *    are logged or stored implicitly.
 *  - A `TX_NOT_FOUND` status response keeps the record in `unknown` — it is
 *    never converted into a success-shaped result.
 */

import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitError, SorokitResult } from "../shared/response";
import type { TransactionResult } from "./types";
import { getTransactionStatus } from "./status";

/** Explicit lifecycle states for a submitted transaction. */
export type TransactionSubmissionState =
  | "prepared"
  | "submitted"
  | "included"
  | "failed"
  | "unknown";

/** Error data retained verbatim from the original failure. */
export interface TransactionSubmissionError {
  /** Stable SDK error code of the preserved failure. */
  code: string;
  /** Original error message. */
  message: string;
}

/** Persisted record, keyed by transaction hash. */
export interface TransactionSubmissionRecord {
  /** Transaction hash this state belongs to. */
  hash: string;
  /** Current lifecycle state. */
  state: TransactionSubmissionState;
  /** Number of submission attempts recorded for this hash. */
  attempts: number;
  /** Epoch ms when the record was first created. */
  createdAt: number;
  /** Epoch ms of the most recent state transition. */
  updatedAt: number;
  /** Optional envelope XDR reference for later re-signing or inspection. */
  envelopeXdr?: string | undefined;
  /** Ledger the transaction was included in, when known. */
  includedLedger?: number | undefined;
  /** Preserved failure details when `state` is `failed`. */
  error?: TransactionSubmissionError | undefined;
  /** Free-form note explaining an `unknown` state, never a success claim. */
  note?: string | undefined;
}

/** Durable storage contract applications implement. */
export interface SubmissionStateStore {
  /** Load the persisted record for a hash, or `null` when absent. */
  load(hash: string): TransactionSubmissionRecord | null;
  /** Persist a record. Implementations must make this durable. */
  save(record: TransactionSubmissionRecord): void;
}

/**
 * Status provider consulted during `resume`. Defaults to a Horizon-backed
 * implementation; tests inject a mocked provider for deterministic responses.
 */
export interface SubmissionStatusProvider {
  /** Resolve the current status of a transaction hash. */
  getTransactionStatus(
    hash: string,
  ): Promise<SorokitResult<TransactionResult>>;
}

/** Creates an in-process store; persistence across restarts requires a real store. */
export function createInMemorySubmissionStateStore(): SubmissionStateStore {
  const records = new Map<string, TransactionSubmissionRecord>();
  return {
    load(hash) {
      return records.get(hash) ?? null;
    },
    save(record) {
      records.set(record.hash, record);
    },
  };
}

/** Serialize a record for durable storage (JSON string). */
export function serializeSubmissionState(
  record: TransactionSubmissionRecord,
): string {
  return JSON.stringify(record);
}

/** Parse a serialized record, rejecting shapes that are not valid records. */
export function parseSubmissionState(
  serialized: string,
): SorokitResult<TransactionSubmissionRecord> {
  try {
    const value = JSON.parse(serialized) as unknown;
    return validateSubmissionRecord(value);
  } catch (cause) {
    return err<TransactionSubmissionRecord>(
      SorokitErrorCode.VALIDATION,
      "Persisted submission state is not valid JSON.",
      cause,
    );
  }
}

function validateSubmissionRecord(
  value: unknown,
): SorokitResult<TransactionSubmissionRecord> {
  if (value === null || typeof value !== "object") {
    return err<TransactionSubmissionRecord>(
      SorokitErrorCode.VALIDATION,
      "Persisted submission state must be an object.",
    );
  }
  const record = value as Partial<TransactionSubmissionRecord>;
  if (typeof record.hash !== "string" || record.hash.length === 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "Persisted submission state is missing a transaction hash.",
    );
  }
  const validStates: TransactionSubmissionState[] = [
    "prepared",
    "submitted",
    "included",
    "failed",
    "unknown",
  ];
  if (
    record.state === undefined ||
    validStates.indexOf(record.state) === -1
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      `Persisted submission state has an unsupported state '${String(record.state)}'.`,
    );
  }
  if (
    typeof record.attempts !== "number" ||
    typeof record.createdAt !== "number" ||
    typeof record.updatedAt !== "number"
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      "Persisted submission state is missing numeric bookkeeping fields.",
    );
  }
  return ok(record as TransactionSubmissionRecord);
}

/** Result of a resume reconciliation. */
export interface SubmissionResumeOutcome {
  /** Stored record after reconciliation. */
  record: TransactionSubmissionRecord;
  /** Whether the status provider was consulted during this call. */
  consultedProvider: boolean;
  /**
   * Set when the provider failed. The record keeps its previous state and the
   * failure is surfaced rather than swallowed or coerced into `included`.
   */
  providerError?: SorokitError | undefined;
}

export interface SubmissionStateTrackerOptions {
  /** Durable store keyed by transaction hash. */
  store: SubmissionStateStore;
  /** Status provider used by `resume`; defaults to Horizon. */
  statusProvider?: SubmissionStatusProvider | undefined;
  /** Clock injection for deterministic tests. Defaults to `Date.now`. */
  now?: (() => number) | undefined;
}

/** Horizon-backed status provider.
 *
 * Network assumption: reads the Horizon REST API at `horizonUrl`. Horizon only
 * reports inclusion after it has indexed the ledger, so a recent submission
 * can legitimately remain `unknown` or `submitted` until indexing catches up.
 */
export function createHorizonSubmissionStatusProvider(
  horizonUrl: string,
): SubmissionStatusProvider {
  return {
    async getTransactionStatus(hash) {
      return getTransactionStatus(horizonUrl, hash);
    },
  };
}

function isErrorResult(
  value: SorokitResult<TransactionResult>,
): value is Extract<SorokitResult<TransactionResult>, { status: "error" }> {
  return value.status === "error";
}

function preserveError(error: SorokitError): TransactionSubmissionError {
  return { code: error.code, message: error.message };
}

/** Persistence-friendly submission state machine keyed by transaction hash. */
export interface SubmissionStateTracker {
  /** Record that a transaction envelope exists but has not been submitted. */
  recordPrepared(input: {
    hash: string;
    envelopeXdr?: string;
  }): TransactionSubmissionRecord;
  /** Record a submission attempt. Idempotent per already-submitted hash. */
  recordSubmitted(hash: string): TransactionSubmissionRecord;
  /** Record ledger inclusion. Idempotent; ignores earlier states' notes. */
  recordIncluded(hash: string, ledger: number): TransactionSubmissionRecord;
  /** Record a definitive failure, preserving the original error. Idempotent. */
  recordFailed(hash: string, error: SorokitError): TransactionSubmissionRecord;
  /** Load the stored record for a hash, or `null`. */
  get(hash: string): TransactionSubmissionRecord | null;
  /**
   * Reconcile stored state against the status provider.
   *
   * Idempotent: settled records (`included`/`failed`) are returned without
   * consulting the provider again, and repeated calls over the same provider
   * response do not advance attempt counters.
   */
  resume(hash: string): Promise<SorokitResult<SubmissionResumeOutcome>>;
}

/** Build a tracker over a caller-owned store. */
export function createSubmissionStateTracker(
  options: SubmissionStateTrackerOptions,
): SubmissionStateTracker {
  const store = options.store;
  const now = options.now ?? Date.now;
  const statusProvider = options.statusProvider;

  function baseRecord(hash: string): TransactionSubmissionRecord {
    return {
      hash,
      state: "prepared",
      attempts: 0,
      createdAt: now(),
      updatedAt: now(),
    };
  }

  function loadOrCreate(hash: string): TransactionSubmissionRecord {
    const existing = store.load(hash);
    if (existing) return existing;
    const record = baseRecord(hash);
    store.save(record);
    return record;
  }

  function save(record: TransactionSubmissionRecord): TransactionSubmissionRecord {
    store.save(record);
    return record;
  }

  return {
    recordPrepared(input) {
      const existing = store.load(input.hash);
      if (existing) return existing;
      return save({
        ...baseRecord(input.hash),
        ...(input.envelopeXdr !== undefined
          ? { envelopeXdr: input.envelopeXdr }
          : {}),
      });
    },

    recordSubmitted(hash) {
      const record = loadOrCreate(hash);
      if (record.state === "submitted") return record;
      if (record.state === "included" || record.state === "failed") {
        return record;
      }
      return save({
        ...record,
        state: "submitted",
        attempts: record.attempts + 1,
        updatedAt: now(),
        note: undefined,
      });
    },

    recordIncluded(hash, ledger) {
      const record = loadOrCreate(hash);
      if (record.state === "included") return record;
      return save({
        ...record,
        state: "included",
        includedLedger: ledger,
        attempts: record.attempts > 0 ? record.attempts : 1,
        updatedAt: now(),
      });
    },

    recordFailed(hash, error) {
      const record = loadOrCreate(hash);
      if (record.state === "failed") return record;
      return save({
        ...record,
        state: "failed",
        error: preserveError(error),
        attempts: record.attempts > 0 ? record.attempts : 1,
        updatedAt: now(),
      });
    },

    get(hash) {
      return store.load(hash);
    },

    async resume(hash) {
      const existing = store.load(hash);
      if (existing && (existing.state === "included" || existing.state === "failed")) {
        return ok({ record: existing, consultedProvider: false });
      }

      const record = existing ?? save({ ...baseRecord(hash), state: "unknown" });
      if (record.state === "unknown" && record.attempts === 0) {
        // A hash with no prior submission attempt stays unknown until the
        // provider confirms acceptance; the note states that explicitly.
        save({
          ...record,
          note: "Acceptance undetermined: no submission attempt was recorded before the restart.",
        });
      }

      if (!statusProvider) {
        return err<SubmissionResumeOutcome>(
          SorokitErrorCode.INVALID_CONFIG,
          "A statusProvider is required to reconcile submission state; configure one explicitly.",
        );
      }

      let status: SorokitResult<TransactionResult>;
      try {
        status = await statusProvider.getTransactionStatus(hash);
      } catch (cause) {
        return err<SubmissionResumeOutcome>(
          SorokitErrorCode.TX_FETCH_FAILED,
          `Submission status provider threw while reconciling transaction ${hash}.`,
          cause,
        );
      }

      if (isErrorResult(status)) {
        if (status.error.code === SorokitErrorCode.TX_NOT_FOUND) {
          const unknownRecord = save({
            ...record,
            state: "unknown",
            note: "Status provider reported the transaction hash as not found; acceptance is undetermined.",
            updatedAt: now(),
          });
          return ok({ record: unknownRecord, consultedProvider: true });
        }
        return err<SubmissionResumeOutcome>(
          status.error.code,
          `Failed to reconcile submission state for transaction ${hash}: ${status.error.message}`,
          status.error.cause,
          undefined,
          status.error.recovery !== undefined
            ? { recovery: status.error.recovery }
            : {},
        );
      }

      const result = status.data;
      if (result.status === "success") {
        const included: TransactionSubmissionRecord = {
          ...record,
          state: "included",
          attempts: record.attempts > 0 ? record.attempts : 1,
          updatedAt: now(),
          ...(result.ledger !== undefined
            ? { includedLedger: result.ledger }
            : {}),
          note: undefined,
        };
        return ok({ record: save(included), consultedProvider: true });
      }

      if (result.status === "failed") {
        const failed: TransactionSubmissionRecord = {
          ...record,
          state: "failed",
          attempts: record.attempts > 0 ? record.attempts : 1,
          updatedAt: now(),
          error: {
            code: SorokitErrorCode.TX_SUBMIT_FAILED,
            message:
              "Transaction was included in a ledger and reported as failed by the status provider.",
          },
          note: undefined,
        };
        return ok({ record: save(failed), consultedProvider: true });
      }

      // Pending or explicitly not found: acceptance is still undetermined.
      const pendingState: TransactionSubmissionState =
        record.state === "submitted" || record.attempts > 0
          ? result.status === "not_found"
            ? "unknown"
            : "submitted"
          : "unknown";
      const pending: TransactionSubmissionRecord = {
        ...record,
        state: pendingState,
        updatedAt: now(),
        note:
          result.status === "not_found"
            ? "Status provider reports the transaction hash as not found; acceptance is undetermined."
            : pendingState === "unknown"
              ? "Status provider reports the transaction as pending; acceptance is not yet confirmed."
              : undefined,
      };
      return ok({ record: save(pending), consultedProvider: true });
    },
  };
}
