import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { SorokitCache } from "../shared/cache";
import { submitTransaction } from "./submitTransaction";
import type { TransactionResult } from "./types";
import { createHash } from "crypto";

// ─── Types ────────────────────────────────────────────────────────────────────

export type BatchTransactionStatusCode = "pending" | "success" | "failed" | "duplicate";
export type TransactionBatchStatus = BatchTransactionStatusCode;

export interface BatchTransactionStatus {
  /** The original signed XDR submitted */
  xdr: string;
  status: BatchTransactionStatusCode;
  /** Populated from TransactionResult.hash on success */
  hash?: string;
  /** Populated from SorokitError.message on failure */
  error?: string;
  ledger?: number;
  envelopeXdr?: string;
  resultXdr?: string;
  /** Unix ms timestamp when this transaction's submission attempt(s) began (#839) */
  submittedAtMs?: number;
  /** Unix ms timestamp when the transaction reached a final status (#839) */
  confirmedAtMs?: number;
  /** Number of submission attempts made for this transaction (#839) */
  attemptCount?: number;
  /** Caller-supplied nonce used to derive the idempotency key (#154) */
  idempotencyNonce?: string;
  /** SHA-256 derived idempotency key (hex). Present when idempotencyNonce was provided. */
  idempotencyKey?: string;
}

export interface BatchSubmissionResult {
  /** true iff all transactions succeeded */
  ok: boolean;
  summary: "all_success" | "all_failed" | "partial_success";
  /** Count of entries with status === "success" */
  succeeded: number;
  /** Count of entries with status === "failed" */
  failed: number;
  /** Count of entries skipped as duplicates (#154) */
  duplicates?: number;
  transactions: BatchTransactionStatus[];
  /** Compatibility metadata for callers that compose a batch before submission. */
  status?: "all_success" | "all_failed" | "partial_success";
  submitted?: number;
  atomic?: boolean;
  rollbackOnFailure?: boolean;
}

export interface BatchConfig {
  horizonUrl: string;
  networkPassphrase: string;
  /**
   * "sequential" (default) processes XDRs one at a time in order.
   * "parallel" fires all requests concurrently with Promise.allSettled.
   */
  mode?: "sequential" | "parallel";
  /** Optional cache passed through to submitTransaction */
  cache?: SorokitCache;
  atomic?: boolean;
  rollbackOnFailure?: boolean;
}

export interface BatchSubmissionOptions extends Partial<BatchConfig> {
  atomic?: boolean;
  rollbackOnFailure?: boolean;
  continueOnError?: boolean;
  timeout?: number;
  /** Maximum submissions in flight when mode is "parallel". Default: all. */
  concurrency?: number;
  /** Maximum submission attempts per transaction. Default: 1. */
  maxAttempts?: number;
  /** Initial retry delay in milliseconds; doubles after each retry. */
  retryDelayMs?: number;
}

/**
 * Per-item input for submitBatchWithIdempotency.
 * Providing idempotencyNonce causes the submitter to derive a stable key
 * and skip re-submission when the item was already confirmed in this process.
 */
export interface BatchItem {
  /** Signed transaction XDR. */
  xdr: string;
  /**
   * Caller-provided nonce. Combined with the XDR to derive a stable
   * idempotency key so the same (xdr, nonce) pair is never submitted twice.
   */
  idempotencyNonce?: string;
}

// ─── Idempotency store ────────────────────────────────────────────────────────
//
// In-process store of confirmed idempotency keys. Keys are derived from
// sha256(xdr + ":" + nonce) so the same transaction XDR with the same caller
// nonce is never submitted more than once per process lifetime.
//
// Cross-process or cross-session deduplication is enforced by Horizon's
// sequence-number ledger rules.

interface IdempotencyRecord {
  hash: string;
  confirmedAtMs: number;
}

const _idempotencyStore = new Map<string, IdempotencyRecord>();

/**
 * Derive a stable idempotency key from a transaction XDR and a caller nonce.
 * Uses SHA-256 so the key is a fixed-length hex string regardless of XDR size.
 */
export function deriveIdempotencyKey(xdr: string, nonce: string): string {
  return createHash("sha256").update(`${xdr}:${nonce}`).digest("hex");
}

/**
 * Expose the idempotency store for testing. Returns a snapshot of current keys.
 * @internal
 */
export function _getIdempotencyStore(): Map<string, IdempotencyRecord> {
  return _idempotencyStore;
}

/** Clear the idempotency store. Useful for test isolation.
 * @internal
 */
export function _clearIdempotencyStore(): void {
  _idempotencyStore.clear();
}

export type RetryStrategy = "none" | "retry_failed" | "retry_all";

export interface RollbackInstruction {
  xdr: string;
  hash?: string;
  reason: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function applyResult(
  entry: BatchTransactionStatus,
  result: SorokitResult<TransactionResult>,
): void {
  if (result.status === "ok") {
    entry.status = "success";
    entry.hash = result.data.hash;
    if (result.data.ledger !== undefined) entry.ledger = result.data.ledger;
    if (result.data.envelopeXdr !== undefined) entry.envelopeXdr = result.data.envelopeXdr;
    if (result.data.resultXdr !== undefined) entry.resultXdr = result.data.resultXdr;
  } else {
    entry.status = "failed";
    entry.error = result.error.message;
  }
  entry.confirmedAtMs = Date.now();
}

/** Submit one entry, recording timing metadata (#839). */
async function submitEntry(
  entry: BatchTransactionStatus,
  horizonUrl: string,
  networkPassphrase: string,
  cache: SorokitCache | undefined,
): Promise<SorokitResult<TransactionResult>> {
  entry.submittedAtMs = Date.now();
  entry.attemptCount = (entry.attemptCount ?? 0) + 1;
  return submitTransaction(horizonUrl, networkPassphrase, entry.xdr, cache);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function submitEntryWithRetry(
  entry: BatchTransactionStatus,
  horizonUrl: string,
  networkPassphrase: string,
  cache: SorokitCache | undefined,
  maxAttempts: number,
  retryDelayMs: number,
): Promise<SorokitResult<TransactionResult>> {
  let result: SorokitResult<TransactionResult>;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    result = await submitEntry(
      entry,
      horizonUrl,
      networkPassphrase,
      cache,
    );
    if (
      result.status === "ok" ||
      result.error.recovery?.retryable !== true ||
      attempt === maxAttempts
    ) {
      return result;
    }
    await wait(retryDelayMs * 2 ** (attempt - 1));
  }
  return result!;
}

async function runWithConcurrency<T>(
  entries: BatchTransactionStatus[],
  concurrency: number,
  worker: (
    entry: BatchTransactionStatus,
  ) => Promise<SorokitResult<T>>,
): Promise<Array<PromiseSettledResult<SorokitResult<T>>>> {
  const results = new Array<PromiseSettledResult<SorokitResult<T>>>(
    entries.length,
  );
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < entries.length) {
      const index = nextIndex++;
      const entry = entries[index]!;
      try {
        results[index] = {
          status: "fulfilled",
          value: await worker(entry),
        };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }

  const workerCount = Math.min(concurrency, entries.length);
  await Promise.all(
    Array.from({ length: workerCount }, () => runWorker()),
  );
  return results;
}

function buildSummary(entries: BatchTransactionStatus[]): BatchSubmissionResult {
  const succeeded = entries.filter((e) => e.status === "success").length;
  const failed = entries.filter((e) => e.status === "failed").length;
  let summary: BatchSubmissionResult["summary"];
  if (failed === 0) {
    summary = "all_success";
  } else if (succeeded === 0) {
    summary = "all_failed";
  } else {
    summary = "partial_success";
  }
  return {
    ok: summary === "all_success",
    summary,
    succeeded,
    failed,
    transactions: entries,
  };
}

// ─── Public functions ─────────────────────────────────────────────────────────

/**
 * Submit a batch of signed transaction XDRs to the Stellar network.
 *
 * By default (mode: "sequential") XDRs are submitted one at a time in order —
 * the safe default for transactions sharing a source account, where sequence
 * numbers must be incremented in order.
 *
 * With mode: "parallel", all XDRs are submitted concurrently via
 * Promise.allSettled — suitable for independent transactions from different
 * source accounts.
 *
 * Failed individual submissions set status: "failed" on the corresponding
 * entry and do not abort the rest of the batch.
 *
 * @param transactions     - Array of signed transaction XDRs to submit.
 * @param config           - Horizon URL, network passphrase, mode, and optional cache.
 * @returns `ok(BatchSubmissionResult)` on completion (even with partial failures),
 *          or `err(TX_SUBMIT_FAILED)` when the input is invalid.
 */
export async function submitBatch(
  transactions: string[],
  config: BatchSubmissionOptions = {},
): Promise<SorokitResult<BatchSubmissionResult>> {
  // Input validation
  if (!Array.isArray(transactions) || transactions.length === 0) {
    return err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "transactions must be a non-empty array",
    );
  }
  const hasHorizonUrl = typeof config.horizonUrl === "string" && config.horizonUrl.trim().length > 0;
  const hasNetworkPassphrase = typeof config.networkPassphrase === "string" && config.networkPassphrase.trim().length > 0;
  if (hasHorizonUrl !== hasNetworkPassphrase) {
    return err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "config.horizonUrl and config.networkPassphrase must both be non-empty strings when provided",
    );
  }
  if (config.horizonUrl !== undefined && !hasHorizonUrl || config.networkPassphrase !== undefined && !hasNetworkPassphrase) {
    return err(SorokitErrorCode.TX_SUBMIT_FAILED, "Horizon URL and network passphrase must be non-empty strings.");
  }

  if (
    config.concurrency !== undefined &&
    (!Number.isInteger(config.concurrency) || config.concurrency <= 0)
  ) {
    return err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "config.concurrency must be a positive integer",
    );
  }
  if (
    config.maxAttempts !== undefined &&
    (!Number.isInteger(config.maxAttempts) || config.maxAttempts <= 0)
  ) {
    return err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "config.maxAttempts must be a positive integer",
    );
  }
  if (
    config.retryDelayMs !== undefined &&
    (!Number.isFinite(config.retryDelayMs) || config.retryDelayMs < 0)
  ) {
    return err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "config.retryDelayMs must be a non-negative number",
    );
  }

  for (let i = 0; i < transactions.length; i++) {
    if (typeof transactions[i] !== "string" || transactions[i]!.length === 0) {
      return err(SorokitErrorCode.INVALID_TRANSACTION, `Transaction at index ${i} must be a non-empty XDR string`);
    }
  }

  const entries: BatchTransactionStatus[] = transactions.map((xdr) => ({
    xdr,
    status: hasHorizonUrl ? "pending" : "success",
  }));

  const horizonUrl = config.horizonUrl ?? "";
  const networkPassphrase = config.networkPassphrase ?? "";

  if (hasHorizonUrl && config.mode === "parallel") {
    const concurrency = config.concurrency ?? entries.length;
    const maxAttempts = config.maxAttempts ?? 1;
    const retryDelayMs = config.retryDelayMs ?? 0;
    const results = await runWithConcurrency(
      entries,
      concurrency,
      (entry) =>
        submitEntryWithRetry(
          entry,
          horizonUrl,
          networkPassphrase,
          config.cache,
          maxAttempts,
          retryDelayMs,
        ),
    );
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i] as BatchTransactionStatus;
      const settled = results[i] as PromiseSettledResult<SorokitResult<TransactionResult>>;
      if (settled.status === "fulfilled") {
        applyResult(entry, settled.value);
      } else {
        entry.status = "failed";
        entry.error =
          settled.reason instanceof Error
            ? (settled.reason as Error).message
            : String(settled.reason);
        entry.confirmedAtMs = Date.now();
      }
    }
  } else if (hasHorizonUrl) {
    // Sequential (default): submit one at a time in order
    for (const entry of entries) {
      const result = await submitEntryWithRetry(
        entry,
        horizonUrl,
        networkPassphrase,
        config.cache,
        config.maxAttempts ?? 1,
        config.retryDelayMs ?? 0,
      );
      applyResult(entry, result);
    }
  }

  const summary = buildSummary(entries);
  return ok({ ...summary, status: summary.summary, submitted: transactions.length, atomic: config.atomic ?? false, rollbackOnFailure: config.rollbackOnFailure ?? false });
}

/**
 * Returns true only when every transaction in the batch succeeded.
 * Stellar does not natively support atomic multi-transaction batches,
 * so "atomic" here means "all or nothing from the caller's perspective".
 */
export function wasAtomicExecuted(result: BatchSubmissionResult): SorokitResult<boolean> {
  return ok((result.status ?? result.summary) === "all_success");
}

/**
 * Recommends a retry strategy based on the submission outcome.
 * - "none"         — all succeeded; nothing to retry.
 * - "retry_failed" — partial success; only failed entries should be retried.
 * - "retry_all"    — all failed; re-submit the entire batch.
 */
export function suggestRetryStrategy(result: BatchSubmissionResult): SorokitResult<{ strategy: RetryStrategy; failedIndices: number[] }> {
  const summary = result.status ?? result.summary;
  const strategy: RetryStrategy = summary === "all_success"
    ? "none"
    : summary === "all_failed" ? "retry_all" : "retry_failed";
  const failedIndices = result.transactions.flatMap((tx, index) => tx.status === "failed" ? [index] : []);
  return ok({ strategy, failedIndices });
}

/**
 * Returns one RollbackInstruction per *successful* transaction in the batch
 * when at least one transaction failed (partial failure scenario).
 * If all transactions succeeded or all failed, returns an empty array
 * (nothing to roll back in either clean case).
 */
export function generateRollbackInstructions(
  result: BatchSubmissionResult,
): SorokitResult<RollbackInstruction[]> {
  if ((result.status ?? result.summary) !== "partial_success") return ok([]);
  return ok(result.transactions
    .filter((tx) => tx.status === "success")
    .map((tx) => {
      const instruction: RollbackInstruction = {
        xdr: tx.xdr,
        reason:
          "Transaction succeeded but batch partially failed — manual reversal may be required.",
      };
      if (tx.hash !== undefined) instruction.hash = tx.hash;
      return instruction;
    }));
}

/** Read the status for a transaction in a completed batch. */
export function getTransactionStatus(
  result: BatchSubmissionResult,
  transactionIndex: number,
): SorokitResult<BatchTransactionStatus> {
  const transaction = result?.transactions?.[transactionIndex];
  if (!transaction) {
    return err(SorokitErrorCode.VALIDATION, `Transaction index ${transactionIndex} out of range`);
  }
  return ok(transaction);
}

// ─── Idempotent batch submission (#154) ───────────────────────────────────────

/**
 * Submit a batch of transactions with per-item idempotency keys.
 *
 * Each item may carry an `idempotencyNonce`. When present, the submitter
 * derives a stable key from sha256(xdr + ":" + nonce) and checks whether
 * that key was already confirmed in this process. If it was, the item is
 * marked `status: "duplicate"` and skipped — it is reported in the result
 * but not re-submitted to the network.
 *
 * Items without a nonce behave identically to `submitBatch`.
 *
 * This protects against double-submission after a partial network failure
 * where the caller retries the whole batch but some items already landed.
 *
 * @param items  - Array of `{ xdr, idempotencyNonce? }` objects.
 * @param config - Same configuration as `submitBatch`.
 *
 * @example
 * const result = await submitBatchWithIdempotency(
 *   [
 *     { xdr: signedXdr1, idempotencyNonce: "payment-abc-001" },
 *     { xdr: signedXdr2, idempotencyNonce: "payment-abc-002" },
 *   ],
 *   { horizonUrl, networkPassphrase },
 * );
 * // On retry, items already confirmed are skipped (status: "duplicate").
 */
export async function submitBatchWithIdempotency(
  items: BatchItem[],
  config: BatchSubmissionOptions = {},
): Promise<SorokitResult<BatchSubmissionResult>> {
  if (!Array.isArray(items) || items.length === 0) {
    return err(SorokitErrorCode.TX_SUBMIT_FAILED, "items must be a non-empty array");
  }

  const hasHorizonUrl =
    typeof config.horizonUrl === "string" && config.horizonUrl.trim().length > 0;
  const hasNetworkPassphrase =
    typeof config.networkPassphrase === "string" && config.networkPassphrase.trim().length > 0;

  if (hasHorizonUrl !== hasNetworkPassphrase) {
    return err(
      SorokitErrorCode.TX_SUBMIT_FAILED,
      "config.horizonUrl and config.networkPassphrase must both be provided",
    );
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (typeof item.xdr !== "string" || item.xdr.length === 0) {
      return err(
        SorokitErrorCode.INVALID_TRANSACTION,
        `Item at index ${i} must have a non-empty xdr string`,
      );
    }
  }

  const horizonUrl = config.horizonUrl ?? "";
  const networkPassphrase = config.networkPassphrase ?? "";

  // Build entries, deriving idempotency keys and checking the store.
  const entries: BatchTransactionStatus[] = items.map((item) => {
    const entry: BatchTransactionStatus = {
      xdr: item.xdr,
      status: "pending",
    };

    if (item.idempotencyNonce) {
      const key = deriveIdempotencyKey(item.xdr, item.idempotencyNonce);
      entry.idempotencyNonce = item.idempotencyNonce;
      entry.idempotencyKey = key;

      // Check if already confirmed in this process.
      const existing = _idempotencyStore.get(key);
      if (existing) {
        entry.status = "duplicate";
        entry.hash = existing.hash;
        entry.confirmedAtMs = existing.confirmedAtMs;
        entry.error = `Duplicate: already submitted (hash: ${existing.hash})`;
      }
    }

    return entry;
  });

  // Only submit entries that are not duplicates and when horizonUrl is provided.
  if (hasHorizonUrl) {
    const toSubmit = entries.filter((e) => e.status === "pending");

    if (config.mode === "parallel") {
      const results = await Promise.allSettled(
        toSubmit.map((entry) =>
          submitEntry(entry, horizonUrl, networkPassphrase, config.cache),
        ),
      );
      for (let i = 0; i < toSubmit.length; i++) {
        const entry = toSubmit[i] as BatchTransactionStatus;
        const settled = results[i] as PromiseSettledResult<SorokitResult<TransactionResult>>;
        if (settled.status === "fulfilled") {
          applyResult(entry, settled.value);
        } else {
          entry.status = "failed";
          entry.error =
            settled.reason instanceof Error
              ? (settled.reason as Error).message
              : String(settled.reason);
          entry.confirmedAtMs = Date.now();
        }
        // Record confirmed items in the idempotency store.
        if (entry.status === "success" && entry.idempotencyKey && entry.hash) {
          _idempotencyStore.set(entry.idempotencyKey, {
            hash: entry.hash,
            confirmedAtMs: entry.confirmedAtMs ?? Date.now(),
          });
        }
      }
    } else {
      // Sequential (default)
      for (const entry of toSubmit) {
        const result = await submitEntry(entry, horizonUrl, networkPassphrase, config.cache);
        applyResult(entry, result);
        // Record confirmed items in the idempotency store.
        if (entry.status === "success" && entry.idempotencyKey && entry.hash) {
          _idempotencyStore.set(entry.idempotencyKey, {
            hash: entry.hash,
            confirmedAtMs: entry.confirmedAtMs ?? Date.now(),
          });
        }
      }
    }
  } else {
    // No horizonUrl — mark non-duplicate entries as success (dry-run / test mode).
    for (const entry of entries) {
      if (entry.status === "pending") {
        entry.status = "success";
      }
    }
  }

  // Build summary — duplicates are not counted as failures.
  const succeeded = entries.filter((e) => e.status === "success").length;
  const failed = entries.filter((e) => e.status === "failed").length;
  const duplicates = entries.filter((e) => e.status === "duplicate").length;

  let summary: BatchSubmissionResult["summary"];
  if (failed === 0) {
    summary = "all_success";
  } else if (succeeded === 0 && duplicates === 0) {
    summary = "all_failed";
  } else {
    summary = "partial_success";
  }

  return ok({
    ok: summary === "all_success",
    summary,
    succeeded,
    failed,
    duplicates,
    transactions: entries,
    status: summary,
    submitted: items.length,
    atomic: config.atomic ?? false,
    rollbackOnFailure: config.rollbackOnFailure ?? false,
  });
}
