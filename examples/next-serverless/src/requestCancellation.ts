/**
 * Server request cancellation propagation example (#382).
 *
 * Bridges HTTP client disconnects (Node `req`/`res` events or Web Fetch
 * `Request.signal`) and optional per-request deadlines into a single
 * `AbortSignal` forwarded to supported Sorokit Core RPC/Horizon operations.
 *
 * Guarantees:
 * - Cancellation reaches supported network calls (`soroban.read`,
 *   `soroban.simulate`, `soroban.prepare`, `account.get`,
 *   `account.getAccountsBatch`, `account.getBalances`, `account.getAssetBalances`).
 * - Listeners and timers are cleaned up deterministically via `cleanup()` in a
 *   `finally` block.
 * - Cancelled operations preserve original errors and never return a
 *   success-shaped fallback.
 * - Sensitive headers, secrets, or raw request payloads are never logged.
 *
 * In your own application, replace `"../../../src"` with `"sorokit-core"`.
 */

import type {
  ContractCallResult,
  ContractReadParams,
  SimulateTransactionResult,
  SorokitClient,
  SorokitResult,
} from "../../../src";

/** Minimal structural type for Node.js HTTP request emitters (Next.js Pages API, Express, http). */
export interface NodeAbortableRequest {
  on(event: "aborted" | "close", listener: () => void): unknown;
  off?(event: "aborted" | "close", listener: () => void): unknown;
  removeListener?(event: "aborted" | "close", listener: () => void): unknown;
}

/** Minimal structural type for Node.js HTTP responses. */
export interface NodeAbortableResponse {
  readonly writableEnded?: boolean;
  on(event: "close", listener: () => void): unknown;
  off?(event: "close", listener: () => void): unknown;
  removeListener?(event: "close", listener: () => void): unknown;
}

/** Minimal structural type for Web Fetch Request / Next.js App Router NextRequest. */
export interface WebAbortableRequest {
  readonly signal?: AbortSignal | undefined;
}

export interface RequestCancellationSource {
  /** Node.js IncomingMessage-compatible request emitter. */
  req?: NodeAbortableRequest | undefined;
  /** Node.js ServerResponse-compatible response emitter (used to distinguish early close from normal completion). */
  res?: NodeAbortableResponse | undefined;
  /** Web Fetch / NextRequest `AbortSignal` (e.g. `request.signal`). */
  signal?: AbortSignal | undefined;
}

export type RequestCancellationReason =
  | "client_disconnect"
  | "timeout"
  | "manual";

export interface RequestCancellationConfig {
  /**
   * Optional explicit server-side deadline in milliseconds.
   * When omitted or <= 0, only client disconnect or manual cancellation aborts work.
   */
  timeoutMs?: number | undefined;
  /** Optional observer invoked once when cancellation fires (never receives secrets or request bodies). */
  onCancel?: ((reason: RequestCancellationReason) => void) | undefined;
}

export interface RequestCancellationHandle {
  /** Combined AbortSignal to pass into Sorokit client calls. */
  readonly signal: AbortSignal;
  /** Cancellation cause once aborted, or `null` while active. */
  readonly reason: RequestCancellationReason | null;
  /** Manually abort the request scope. Idempotent. */
  cancel: (cause?: unknown) => void;
  /**
   * Deterministically detach all event listeners and clear any deadline timer.
   * Always call in a `finally` block; safe to invoke multiple times.
   */
  cleanup: () => void;
}

function detachListener(
  emitter: {
    off?: (event: "aborted" | "close", listener: () => void) => unknown;
    removeListener?: (
      event: "aborted" | "close",
      listener: () => void,
    ) => unknown;
  },
  event: "aborted" | "close",
  listener: () => void,
): void {
  if (typeof emitter.off === "function") {
    emitter.off(event, listener);
  } else if (typeof emitter.removeListener === "function") {
    emitter.removeListener(event, listener);
  }
}

function makeAbortError(message: string): Error {
  return Object.assign(new Error(message), { name: "AbortError" });
}

/**
 * Bind an HTTP request lifecycle (Node `req`/`res` and/or Web `Request.signal`)
 * and an optional server timeout budget to a single `AbortSignal` with
 * deterministic cleanup.
 */
export function createRequestCancellation(
  source: RequestCancellationSource,
  config: RequestCancellationConfig = {},
): RequestCancellationHandle {
  const controller = new AbortController();
  let reason: RequestCancellationReason | null = null;
  let cleanedUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const triggerAbort = (
    abortReason: RequestCancellationReason,
    cause: unknown,
  ): void => {
    if (controller.signal.aborted) return;
    reason = abortReason;
    controller.abort(cause);
    config.onCancel?.(abortReason);
  };

  const onWebSignalAbort = (): void => {
    const incomingReason = (source.signal as { reason?: unknown } | undefined)
      ?.reason;
    triggerAbort(
      "client_disconnect",
      incomingReason ?? makeAbortError("HTTP client disconnected"),
    );
  };

  const onReqAborted = (): void => {
    triggerAbort(
      "client_disconnect",
      makeAbortError("HTTP client aborted request"),
    );
  };

  const onResClose = (): void => {
    // Only treat `close` as a client disconnect when the response has not finished.
    if (source.res && !source.res.writableEnded) {
      triggerAbort(
        "client_disconnect",
        makeAbortError("HTTP client closed connection before response ended"),
      );
    }
  };

  if (source.signal) {
    if (source.signal.aborted) {
      onWebSignalAbort();
    } else {
      source.signal.addEventListener("abort", onWebSignalAbort, { once: true });
    }
  }

  if (source.req && !controller.signal.aborted) {
    source.req.on("aborted", onReqAborted);
  }

  if (source.res && !controller.signal.aborted) {
    source.res.on("close", onResClose);
  }

  const timeoutMs = config.timeoutMs;
  if (
    !controller.signal.aborted &&
    typeof timeoutMs === "number" &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
  ) {
    timer = setTimeout(() => {
      triggerAbort(
        "timeout",
        makeAbortError(`Server request deadline exceeded (${timeoutMs}ms)`),
      );
    }, timeoutMs);
  }

  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;

    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (source.signal) {
      source.signal.removeEventListener("abort", onWebSignalAbort);
    }
    if (source.req) {
      detachListener(source.req, "aborted", onReqAborted);
    }
    if (source.res) {
      detachListener(source.res, "close", onResClose);
    }
  };

  return {
    get signal(): AbortSignal {
      return controller.signal;
    },
    get reason(): RequestCancellationReason | null {
      return reason;
    },
    cancel: (cause?: unknown) => {
      triggerAbort(
        "manual",
        cause ?? makeAbortError("Server request cancelled"),
      );
    },
    cleanup,
  };
}

export interface ServerOperationResponse<T> {
  statusCode: number;
  cancelled: boolean;
  result: SorokitResult<T>;
}

/**
 * Execute a Soroban contract read bound to an HTTP request's cancellation scope.
 * Preserves original SDK errors and maps cancellation to HTTP 499 (client closed)
 * or 504 (deadline exceeded) without returning a success-shaped fallback.
 */
export async function runCancellableContractRead(
  client: SorokitClient,
  params: ContractReadParams,
  source: RequestCancellationSource,
  config?: RequestCancellationConfig,
): Promise<ServerOperationResponse<ContractCallResult>> {
  const cancellation = createRequestCancellation(source, config);
  try {
    const result = await client.soroban.read(params, {
      signal: cancellation.signal,
    });
    if (result.status === "ok") {
      return { statusCode: 200, cancelled: false, result };
    }
    const cancelled = cancellation.signal.aborted;
    const statusCode = cancelled
      ? cancellation.reason === "timeout"
        ? 504
        : 499
      : result.error.code === "OPERATION_TIMEOUT"
        ? 504
        : 502;
    return { statusCode, cancelled, result };
  } finally {
    cancellation.cleanup();
  }
}

/**
 * Execute a Soroban transaction simulation bound to an HTTP request's
 * cancellation scope. Preserves original errors and never falls back to a
 * success-shaped simulation payload when cancelled.
 */
export async function runCancellableSimulation(
  client: SorokitClient,
  transactionXdr: string,
  source: RequestCancellationSource,
  config?: RequestCancellationConfig,
): Promise<ServerOperationResponse<SimulateTransactionResult>> {
  const cancellation = createRequestCancellation(source, config);
  try {
    const result = await client.soroban.simulate(transactionXdr, {
      signal: cancellation.signal,
    });
    if (result.status === "ok") {
      return { statusCode: 200, cancelled: false, result };
    }
    const cancelled = cancellation.signal.aborted;
    const statusCode = cancelled
      ? cancellation.reason === "timeout"
        ? 504
        : 499
      : result.error.code === "OPERATION_TIMEOUT"
        ? 504
        : 502;
    return { statusCode, cancelled, result };
  } finally {
    cancellation.cleanup();
  }
}
