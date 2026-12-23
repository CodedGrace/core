/**
 * Caller-requested cancellation (#282).
 *
 * Existing abortable reads (#392) only cover in-flight Horizon/RPC fetches
 * where an `AbortSignal` can be forwarded to `fetch`. Higher-level operations —
 * wallet connection (browser extension initialization and its readiness waits)
 * and lazy module loading — spend most of their time waiting on promises the
 * SDK owns, so they need their own cancellation race.
 *
 * Rules shared by every caller:
 * - aborts surface as `SorokitErrorCode.OPERATION_ABORTED`, never as a thrown
 *   exception and never as a success-shaped result;
 * - timeout (`OPERATION_TIMEOUT`) stays distinguishable from explicit caller
 *   cancellation — {@link CallerAbortError} is a distinct internal marker;
 * - every `abort` listener attached to a caller-supplied signal is removed once
 *   the operation settles, so short-lived signals never leak.
 */

import { err, SorokitErrorCode } from "./response";
import type { SorokitResult } from "./response";

/** Thrown internally when a caller-supplied signal fires. */
export class CallerAbortError extends Error {
  readonly code = "OPERATION_ABORTED";

  constructor(operation: string) {
    super(`${operation} was aborted by the caller.`);
    this.name = "CallerAbortError";
  }
}

export function isCallerAbortError(cause: unknown): cause is CallerAbortError {
  return (
    cause instanceof CallerAbortError ||
    (cause instanceof Error && cause.name === "CallerAbortError")
  );
}

/** Recovery guidance for caller-initiated aborts — retrying is a fresh call. */
const ABORT_RECOVERY = {
  retryable: false,
  action: "Start the operation again if it is still needed.",
} as const;

/**
 * Build the typed abort result for `operation`.
 *
 * `signal.reason` is kept as `cause` when present so callers can inspect their
 * own abort reason.
 */
export function callerAbortResult<T>(
  operation: string,
  signal?: AbortSignal,
): SorokitResult<T> {
  return err(
    SorokitErrorCode.OPERATION_ABORTED,
    `${operation} was aborted by the caller.`,
    signal?.reason,
    undefined,
    { recovery: ABORT_RECOVERY },
  );
}

/**
 * Race `promise` against `signal`. Rejects with {@link CallerAbortError} when
 * the signal fires first; otherwise settles with the promise's own outcome.
 * The `abort` listener is removed in both cases.
 */
export function rejectOnAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  operation: string,
): Promise<T> {
  if (!signal) return promise;

  if (signal.aborted) {
    // Never let the underlying work win a race it has already lost.
    promise.catch(() => undefined);
    return Promise.reject(new CallerAbortError(operation));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new CallerAbortError(operation));
    signal.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (cause) => {
        signal.removeEventListener("abort", onAbort);
        reject(cause);
      },
    );
  });
}

/**
 * Sleep for `ms`, resolvable early by `signal` rejecting with
 * {@link CallerAbortError}. The timer and the listener are always cleaned up.
 */
export function abortableSleep(
  ms: number,
  signal: AbortSignal | undefined,
  operation: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      if (timerId !== null) clearTimeout(timerId);
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(new CallerAbortError(operation));
    };

    const timerId = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}
