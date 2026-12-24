import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { SorokitLogger } from "../shared/logger";

/**
 * Visibility-aware stream lifecycle (#280).
 *
 * Long-lived browser tabs keep polling loops, SSE connections and event
 * subscriptions running while the tab is backgrounded. This module provides an
 * opt-in pattern to pause that work when the page becomes hidden and resume it
 * when the page becomes visible again.
 *
 * The helpers are framework-agnostic and browser-safe:
 * - No page global is touched during module initialization. `document` is read
 *   lazily, inside a function call, so importing this module in Node, SSR
 *   workers or bundlers never throws.
 * - Nothing is persisted here. The module only coordinates lifecycle callbacks;
 *   cursors and deduplication state stay in the caller's stream closures.
 * - Failures are reported with the typed `SorokitResult` model. A missing or
 *   unusable document target yields an error result instead of an ok result
 *   that silently degrades to "always running".
 */

/** Minimal subset of `Document` needed to observe visibility changes. */
export interface VisibilityListenerTarget {
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
  readonly visibilityState?: string;
  readonly hidden?: boolean;
}

export type VisibilityState = "visible" | "hidden" | "unknown";

/**
 * Resolve the current page's document as a visibility target, if one exists.
 *
 * Returns `undefined` outside a browser or when the global `document` does not
 * expose event-listener methods. Never called at module scope.
 */
export function resolveVisibilityTarget(): VisibilityListenerTarget | undefined {
  let candidate: unknown;
  try {
    candidate = (globalThis as { document?: unknown }).document;
  } catch {
    return undefined;
  }
  if (candidate === null || typeof candidate !== "object") return undefined;
  const record = candidate as Record<string, unknown>;
  if (typeof record.addEventListener !== "function") return undefined;
  if (typeof record.removeEventListener !== "function") return undefined;
  return candidate as VisibilityListenerTarget;
}

/**
 * Read a target's visibility, tolerating partial implementations.
 * Falls back to `document.hidden` when `visibilityState` is absent.
 */
export function readVisibilityState(target: VisibilityListenerTarget): VisibilityState {
  if (target.visibilityState === "visible" || target.visibilityState === "hidden") {
    return target.visibilityState;
  }
  if (typeof target.hidden === "boolean") return target.hidden ? "hidden" : "visible";
  return "unknown";
}

export interface VisibilityLifecycleOptions {
  /** Visibility target. Defaults to the lazily resolved page `document`. */
  target?: VisibilityListenerTarget | undefined;
  /** Invoked at most once per hidden transition (also callable via `pause()`). */
  onHidden?: (() => void) | undefined;
  /** Invoked at most once per visible transition (also callable via `resume()`). */
  onVisible?: (() => void) | undefined;
  logger?: SorokitLogger | undefined;
}

export interface VisibilityLifecycleHandle {
  /** True while the page is hidden and the lifecycle has paused work. */
  readonly paused: boolean;
  /** True until `stop()` removes the visibility listener. */
  readonly listening: boolean;
  /** Last error thrown by an `onHidden` / `onVisible` callback, if any. */
  lastError(): unknown;
  /** Pause work. Idempotent: repeated calls while paused are no-ops. */
  pause(): void;
  /** Resume work. Idempotent: repeated calls while visible are no-ops. */
  resume(): void;
  /** Remove the visibility listener. Safe to call more than once. */
  stop(): void;
}

/**
 * Create a visibility-aware lifecycle around caller-supplied pause/resume
 * callbacks.
 *
 * Registers exactly one `visibilitychange` listener on the target. Repeated
 * visibility changes never register additional listeners and never invoke the
 * callbacks twice for the same transition. Callback errors are captured and
 * exposed through `lastError()` (and logged) instead of escaping inside a DOM
 * event dispatch.
 *
 * @example
 * const lifecycle = createVisibilityLifecycle({
 *   onHidden: () => controller.abort(),
 *   onVisible: () => restartStream(lastCursor),
 * });
 * if (lifecycle.status === "error") {
 *   console.warn(lifecycle.error.code, lifecycle.error.message);
 * }
 */
export function createVisibilityLifecycle(
  options: VisibilityLifecycleOptions = {},
): SorokitResult<VisibilityLifecycleHandle> {
  const { logger } = options;
  if (options.onHidden !== undefined && typeof options.onHidden !== "function") {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "createVisibilityLifecycle requires onHidden to be a function when provided.",
    );
  }
  if (options.onVisible !== undefined && typeof options.onVisible !== "function") {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "createVisibilityLifecycle requires onVisible to be a function when provided.",
    );
  }
  const target = options.target ?? resolveVisibilityTarget();
  if (!target) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Visibility lifecycle requires a Document-like target with addEventListener/removeEventListener. " +
        "Pass an explicit target, or use this helper only in a browser context.",
      undefined,
      undefined,
      {
        context: { operation: "streaming.visibilityLifecycle" },
        recovery: {
          retryable: false,
          action:
            "Run inside a browser page or inject a VisibilityListenerTarget; polling streams continue without pause/resume otherwise.",
        },
      },
    );
  }

  let paused = false;
  let listening = true;
  let lastError: unknown;

  const run = (phase: "hidden" | "visible"): void => {
    const callback = phase === "hidden" ? options.onHidden : options.onVisible;
    if (!callback) return;
    try {
      callback();
    } catch (cause) {
      lastError = cause;
      logger?.error(`streaming.visibilityLifecycle.${phase}`, {
        operation: `streaming.visibilityLifecycle.${phase}`,
        status: "error",
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };

  const onVisibilityChange = (): void => {
    const state = readVisibilityState(target);
    if (state === "hidden") {
      if (paused) return;
      paused = true;
      logger?.debug("streaming.visibilityLifecycle", {
        operation: "streaming.visibilityLifecycle",
        status: "paused",
      });
      run("hidden");
      return;
    }
    if (state === "visible") {
      if (!paused) return;
      paused = false;
      logger?.debug("streaming.visibilityLifecycle", {
        operation: "streaming.visibilityLifecycle",
        status: "resumed",
      });
      run("visible");
      return;
    }
    logger?.debug("streaming.visibilityLifecycle", {
      operation: "streaming.visibilityLifecycle",
      status: "ignored",
      reason: "unknown visibility state",
    });
  };

  target.addEventListener("visibilitychange", onVisibilityChange);

  return ok({
    get paused(): boolean {
      return paused;
    },
    get listening(): boolean {
      return listening;
    },
    lastError(): unknown {
      return lastError;
    },
    pause(): void {
      if (!listening || paused) return;
      paused = true;
      run("hidden");
    },
    resume(): void {
      if (!listening || !paused) return;
      paused = false;
      run("visible");
    },
    stop(): void {
      if (!listening) return;
      listening = false;
      paused = false;
      target.removeEventListener("visibilitychange", onVisibilityChange);
    },
  });
}

export interface VisibilityAwareStreamOptions {
  /**
   * Starts (or restarts) the stream work. Each call receives the signal of a
   * fresh `AbortController`; the implementation must abort or stop its work
   * when that signal fires so a pause never leaves two loops running.
   */
  start(signal: AbortSignal): void | Promise<void>;
  /** Visibility target. Defaults to the lazily resolved page `document`. */
  target?: VisibilityListenerTarget | undefined;
  /** Start the stream immediately. Default: true. */
  autoStart?: boolean | undefined;
  logger?: SorokitLogger | undefined;
}

export interface VisibilityAwareStreamHandle {
  /** True while a started stream is running (false while paused or disposed). */
  readonly running: boolean;
  /** True once the page was hidden and the stream has been paused. */
  readonly paused: boolean;
  /** True after `dispose()`; further start/pause/resume calls are no-ops. */
  readonly disposed: boolean;
  /**
   * Number of times `start` was invoked. Repeated hidden/visible changes
   * increment this exactly once per resume, so a stable value across
   * visibility changes proves no duplicate subscriptions were spawned.
   */
  readonly startCount: number;
  /** Last synchronous or asynchronous error thrown by `start`, if any. */
  lastStartError(): unknown;
  /** Start (or restart) the stream, aborting any previous run. */
  start(): void;
  /** Abort the running stream. Idempotent. */
  pause(): void;
  /** Restart the stream after a pause. No-op while already running. */
  resume(): void;
  /** Abort the stream and remove the visibility listener. Idempotent. */
  dispose(): void;
}

/**
 * Wrap a stream factory in a visibility-aware lifecycle (#280).
 *
 * `start` is called with a fresh `AbortSignal` for every (re)start. When the
 * page becomes hidden the current signal is aborted — stopping polling loops
 * and SSE fetches — and when the page becomes visible again `start` runs once
 * with a new signal. Callers keep cursor and deduplication state in their own
 * closure so a resume continues the stream instead of replaying it.
 *
 * Returns an error result when no usable document target exists (for example
 * in Node or during SSR), so callers can branch on `result.status` rather than
 * receiving a handle that never pauses.
 *
 * @example
 * const stream = createVisibilityAwareStream({
 *   start: (signal) => consumeStream(lastCursor, signal),
 * });
 * if (stream.status === "error") {
 *   console.warn(stream.error.message);
 * } else {
 *   window.addEventListener("pagehide", () => stream.data.dispose());
 * }
 */
export function createVisibilityAwareStream(
  options: VisibilityAwareStreamOptions,
): SorokitResult<VisibilityAwareStreamHandle> {
  if (!options || typeof options.start !== "function") {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "createVisibilityAwareStream requires a start(signal) function.",
      undefined,
      undefined,
      { context: { operation: "streaming.visibilityAwareStream" } },
    );
  }

  const logger = options.logger;
  let running = false;
  let disposed = false;
  let startCount = 0;
  let startError: unknown;
  let controller: AbortController | undefined;

  const begin = (): void => {
    if (disposed) return;
    controller?.abort();
    controller = new AbortController();
    running = true;
    startCount += 1;
    const signal = controller.signal;
    try {
      const returned = options.start(signal);
      if (returned && typeof (returned as Promise<void>).then === "function") {
        void (returned as Promise<void>).catch((cause: unknown) => {
          startError = cause;
          logger?.error("streaming.visibilityAwareStream", {
            operation: "streaming.visibilityAwareStream",
            status: "error",
            phase: "start",
            errorMessage: cause instanceof Error ? cause.message : String(cause),
          });
        });
      }
    } catch (cause) {
      startError = cause;
      running = false;
      logger?.error("streaming.visibilityAwareStream", {
        operation: "streaming.visibilityAwareStream",
        status: "error",
        phase: "start",
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };

  const lifecycleResult = createVisibilityLifecycle({
    target: options.target,
    logger: options.logger,
    onHidden: () => {
      controller?.abort();
      controller = undefined;
      running = false;
    },
    onVisible: () => {
      begin();
    },
  });
  if (lifecycleResult.status === "error") return lifecycleResult;
  const lifecycle = lifecycleResult.data;

  const handle: VisibilityAwareStreamHandle = {
    get running(): boolean {
      return running;
    },
    get paused(): boolean {
      return lifecycle.paused;
    },
    get disposed(): boolean {
      return disposed;
    },
    get startCount(): number {
      return startCount;
    },
    lastStartError(): unknown {
      return startError;
    },
    start(): void {
      begin();
    },
    pause(): void {
      if (!running) return;
      controller?.abort();
      controller = undefined;
      running = false;
    },
    resume(): void {
      if (running || disposed) return;
      begin();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      controller?.abort();
      controller = undefined;
      running = false;
      lifecycle.stop();
    },
  };

  if (options.autoStart ?? true) begin();

  return ok(handle);
}
