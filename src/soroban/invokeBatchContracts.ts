import { SorokitErrorCode, err, ok } from "../shared/response";
import type { SorokitError, SorokitResult } from "../shared/response";
import type { SorokitLogger } from "../shared/logger";
import type { ResolvedNetworkConfig } from "../shared/types";
import type {
  SorobanPollConfig,
  BatchContractInvocation,
  BatchContractResult,
  BatchContractCallError,
  BatchContractFailureStage,
  BatchContractSummary,
} from "./types";
import { BATCH_INVOCATION_LIMIT } from "./types";
import { invokeContract } from "./invokeContract";

function toInvokeParams(
  inv: BatchContractInvocation,
): Parameters<typeof invokeContract>[3] {
  return {
    contractId: inv.contractId,
    method: inv.method,
    publicKey: inv.publicKey,
    ...(inv.args !== undefined && { args: inv.args }),
    ...(inv.cachedMetadata !== undefined && { cachedMetadata: inv.cachedMetadata }),
    ...(inv.contractAbi !== undefined && { contractAbi: inv.contractAbi }),
    ...(inv.stateTracker !== undefined && { stateTracker: inv.stateTracker }),
  };
}

/**
 * Map a per-call error code to the invocation pipeline stage it failed in.
 *
 * Batch-level failures (rejected before any invocation ran) never pass through
 * here; this mapping classifies call-level errors only, which is what lets a
 * caller retry one failed call instead of resubmitting the whole batch.
 */
function stageForCode(code: string): BatchContractFailureStage {
  switch (code) {
    case SorokitErrorCode.TX_BUILD_FAILED:
    case SorokitErrorCode.CONTRACT_PREPARE_FAILED:
    case SorokitErrorCode.XDR_INVALID:
    case SorokitErrorCode.INVALID_TRANSACTION:
    case SorokitErrorCode.INVALID_ADDRESS:
      return "prepare";
    case SorokitErrorCode.CONTRACT_SIMULATE_FAILED:
    case SorokitErrorCode.SOROBAN_SIMULATION_FAILED:
    case SorokitErrorCode.TX_SIMULATE_FAILED:
    case SorokitErrorCode.INSUFFICIENT_FEE:
    case SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED:
    case SorokitErrorCode.INVALID_AUTH:
      return "simulate";
    case SorokitErrorCode.WALLET_SIGN_FAILED:
    case SorokitErrorCode.WALLET_SIGN_REJECTED:
    case SorokitErrorCode.WALLET_NOT_CONNECTED:
      return "sign";
    case SorokitErrorCode.TX_SUBMIT_FAILED:
    case SorokitErrorCode.NETWORK_ERROR:
    case SorokitErrorCode.RATE_LIMITED:
    case SorokitErrorCode.SERVICE_UNAVAILABLE:
    case SorokitErrorCode.TX_DUPLICATE_SUBMISSION:
      return "submit";
    case SorokitErrorCode.OPERATION_TIMEOUT:
    case SorokitErrorCode.TX_NOT_FOUND:
    case SorokitErrorCode.TX_FETCH_FAILED:
    case SorokitErrorCode.CONTRACT_INVOKE_FAILED:
      return "poll";
    default:
      return "unexpected";
  }
}

/**
 * Build the call-level error payload for one invocation result (#364).
 *
 * The stage, category, retryability, recovery action, and sanitized context of
 * the underlying error are preserved so successful diagnostic data survives a
 * partial batch failure.
 */
function toCallError(
  code: string,
  message: string,
  error?: SorokitError,
): BatchContractCallError {
  const stage = error === undefined ? "unexpected" : stageForCode(code);
  return {
    code,
    message,
    stage,
    ...(error?.category !== undefined ? { category: error.category } : {}),
    ...(error?.recovery !== undefined
      ? {
          retryable: error.recovery.retryable,
          recoveryAction: error.recovery.action,
        }
      : {}),
    ...(error?.context !== undefined ? { context: error.context } : {}),
  };
}

function toBatchResult(
  inv: BatchContractInvocation,
  outcome: PromiseSettledResult<SorokitResult<string>>,
): BatchContractResult {
  if (outcome.status === "fulfilled") {
    const result = outcome.value;
    if (result.status === "ok") {
      return {
        status: "ok",
        data: result.data,
        contractId: inv.contractId,
        method: inv.method,
      };
    }
    return {
      status: "error",
      error: toCallError(result.error.code, result.error.message, result.error),
      contractId: inv.contractId,
      method: inv.method,
    };
  }
  // An invocation rejected outright (a thrown error outside the SDK result
  // contract) is still reported per call — it never fails the whole batch.
  return {
    status: "error",
    error: toCallError(
      SorokitErrorCode.UNKNOWN,
      String(outcome.reason),
    ),
    contractId: inv.contractId,
    method: inv.method,
  };
}

/**
 * Roll per-call results up into a batch-level summary (#364).
 *
 * The summary distinguishes batch-level state (how many calls ran, and how the
 * batch behaved overall) from call-level failures (counted per result, with the
 * distinct failure stages observed). It never implies atomicity: a
 * "partial-failure" batch has already-committed successful calls alongside
 * failed ones, and only the failed calls can be retried individually.
 */
export function summarizeBatchContractResults(
  results: readonly BatchContractResult[],
): BatchContractSummary {
  const failed = results.filter((result) => result.status === "error");
  const failureStages = [
    ...new Set(
      failed.map(
        (result): BatchContractFailureStage =>
          result.status === "error" ? result.error.stage : "unexpected",
      ),
    ),
  ].sort();
  const outcome: BatchContractSummary["outcome"] =
    results.length === 0
      ? "empty"
      : failed.length === 0
        ? "all-succeeded"
        : failed.length === results.length
          ? "all-failed"
          : "partial-failure";
  return {
    total: results.length,
    succeeded: results.length - failed.length,
    failed: failed.length,
    outcome,
    fullySucceeded: results.length > 0 && failed.length === 0,
    failureStages,
  };
}

/**
 * Execute multiple Soroban contract calls using the same prepare → sign → execute
 * pipeline as invokeContract().
 *
 * By default runs invocations in parallel via Promise.allSettled(). Each call
 * runs independently — partial failures are captured per-result. Returns results
 * in the same order as invocations[].
 *
 * **Batch-level vs call-level failures (#364):** the outer `SorokitResult`
 * reports only batch-level problems — an oversized batch rejected before any
 * network I/O (`BATCH_INVOCATION_FAILED`). Every per-call failure, including
 * thrown errors from a single invocation, is reported inside `data` as a
 * `BatchContractResult` with `status: "error"` and a `stage` naming where the
 * call failed (prepare / simulate / sign / submit / poll / unexpected). A
 * partially failed batch therefore still returns `ok` with the successful
 * results preserved; use {@link summarizeBatchContractResults} for the roll-up.
 *
 * **Atomicity:** Each invocation is a separate transaction. There is no
 * cross-invocation atomicity — a subset may succeed while others fail, and
 * successes cannot be rolled back when a sibling call fails. Callers must
 * handle partial success explicitly via per-result `status`; retrying the
 * failed calls individually is the only recovery path.
 *
 * **Size limit:** Batches are capped at {@link BATCH_INVOCATION_LIMIT} invocations.
 * Exceeding this limit returns an error immediately without network I/O.
 * Split large batches into chunks of at most `BATCH_INVOCATION_LIMIT`.
 */
export async function invokeBatchContracts(
  rpcUrl: string,
  networkConfig: ResolvedNetworkConfig,
  horizonUrl: string,
  invocations: BatchContractInvocation[],
  signFn: (xdr: string) => Promise<string>,
  options?: {
    parallel?: boolean;
    pollConfig?: SorobanPollConfig;
    logger?: SorokitLogger;
  },
): Promise<SorokitResult<BatchContractResult[]>> {
  if (invocations.length > BATCH_INVOCATION_LIMIT) {
    return err(
      SorokitErrorCode.BATCH_INVOCATION_FAILED,
      `Batch size ${invocations.length} exceeds the maximum of ${BATCH_INVOCATION_LIMIT} invocations per batch. ` +
        `Split the batch into chunks of at most ${BATCH_INVOCATION_LIMIT}.`,
      undefined,
      undefined,
      {
        context: {
          operation: "soroban.invokeBatchContracts",
          parameters: {
            batchSize: invocations.length,
            batchInvocationLimit: BATCH_INVOCATION_LIMIT,
          },
        },
      },
    );
  }

  if (invocations.length === 0) {
    return ok([]);
  }

  const runInvocation = (inv: BatchContractInvocation) =>
    invokeContract(
      rpcUrl,
      networkConfig,
      horizonUrl,
      toInvokeParams(inv),
      signFn,
      options?.pollConfig,
      options?.logger,
    );

  let results: BatchContractResult[];
  if (options?.parallel === false) {
    results = [];
    for (const inv of invocations) {
      try {
        results.push(toBatchResult(inv, { status: "fulfilled", value: await runInvocation(inv) }));
      } catch (reason) {
        results.push(toBatchResult(inv, { status: "rejected", reason }));
      }
    }
  } else {
    const settled = await Promise.allSettled(invocations.map(runInvocation));
    results = invocations.map((inv, i) => toBatchResult(inv, settled[i]!));
  }

  // The outer result stays ok for partial failures on purpose: batch-level and
  // call-level failures are distinct, and swallowing the successful calls'
  // data behind a batch-level error would hide committed transactions.
  return ok(results);
}
