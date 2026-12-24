/**
 * Operation timeout enforcement (#392).
 *
 * A single mechanism shared by every client operation: an AbortController is
 * armed for the effective timeout window, the timer is always cleaned up, and
 * timeouts are reported as a typed error distinguishable from explicit
 * external cancellation.
 */

/** Thrown (internally) when an operation exceeds its execution window. */
export class OperationTimeoutError extends Error {
  readonly code = "OPERATION_TIMEOUT";
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(
      `Operation timed out after ${timeoutMs}ms. Pass a higher timeoutMs to extend the execution window.`,
    );
    this.name = "OperationTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export function isOperationTimeoutError(cause: unknown): cause is OperationTimeoutError {
  return (
    cause instanceof OperationTimeoutError ||
    (cause instanceof Error &&
      (cause as { name?: string }).name === "OperationTimeoutError")
  );
}

function createExternalAbortReason(signal: AbortSignal): unknown {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason !== undefined) return reason;
  return Object.assign(new Error("The operation was aborted"), {
    name: "AbortError",
  });
}

/**
 * Run an operation under a timeout window with optional external cancellation (#392, #382).
 *
 * - `timeoutMs <= 0` disables timeout enforcement while still forwarding `externalSignal`.
 * - The provided AbortSignal fires when the window elapses or when `externalSignal`
 *   aborts so underlying network requests can abort where supported.
 * - The timer and any external abort listeners are always cleaned up deterministically
 *   as soon as the operation settles.
 * - Timeout produces {@link OperationTimeoutError}; externally-triggered
 *   aborts surface unchanged so callers can tell them apart.
 */
export async function runWithTimeout<T>(
  timeoutMs: number | null | undefined,
  operation: (signal?: AbortSignal) => Promise<T>,
  externalSignal?: AbortSignal,
): Promise<T> {
  const effective =
    typeof timeoutMs === "number" && !isNaN(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : undefined;

  if (effective === undefined) {
    return operation(externalSignal);
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    if (!controller.signal.aborted && externalSignal) {
      controller.abort(createExternalAbortReason(externalSignal));
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort(new OperationTimeoutError(effective));
  }, effective);

  let onControllerAbort: (() => void) | undefined;

  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        onControllerAbort = () => {
          if (!timedOut) return; // External cancellation — let the op's own rejection flow.
          reject(new OperationTimeoutError(effective));
        };
        controller.signal.addEventListener("abort", onControllerAbort, {
          once: true,
        });
      }),
    ]);
  } catch (cause) {
    if (timedOut && isAbortLike(cause)) {
      throw new OperationTimeoutError(effective);
    }
    throw cause;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
    if (onControllerAbort) {
      controller.signal.removeEventListener("abort", onControllerAbort);
    }
  }
}

/**
 * Distinguish abort-originated failures (timeout) from other errors such as
 * explicit external cancellation or plain network failures.
 */
function isAbortLike(cause: unknown): boolean {
  if (isOperationTimeoutError(cause)) return true;
  if (!(cause instanceof Error)) return false;
  const name = cause.name;
  return name === "AbortError" || name === "TimeoutError";
}
