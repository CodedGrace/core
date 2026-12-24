/**
 * Signing prompt serialization (#279).
 *
 * Most wallet extensions and hardware devices can show exactly one signing
 * prompt at a time. When several UI actions call `signTransaction()`
 * concurrently, the second provider call used to race the first one and could
 * silently replace the pending prompt. This module gives every adapter a
 * single, predictable concurrency boundary:
 *
 * - `"queue"` (default): concurrent requests are executed strictly one at a
 *   time in FIFO order. Each caller still receives its own `SorokitResult`,
 *   so results can never overwrite one another.
 * - `"busy"`: concurrent requests are rejected immediately with
 *   `WALLET_SIGN_BUSY` instead of waiting behind the active prompt.
 *
 * Ordering:
 * - Requests enter the queue in call order and start in that same order.
 * - A queued request only begins after the previously started prompt settles
 *   (success, rejection, or failure all release the slot).
 *
 * Cancellation:
 * - `SignTransactionInput.signal` (an `AbortSignal`) cancels a request while
 *   it is still queued; it resolves with `WALLET_SIGN_CANCELLED` and the
 *   wallet is never prompted for it.
 * - A signal that fires while the wallet prompt is already open cannot close
 *   that prompt. The underlying request runs to completion and its result is
 *   returned unchanged — sorokit never discards a result the wallet produced.
 *
 * Failure behavior:
 * - `WALLET_SIGN_BUSY` — the queue is full, or the adapter runs in `"busy"`
 *   mode while a prompt is active. Retry after the active prompt settles.
 * - `WALLET_SIGN_CANCELLED` — the caller aborted the request before its
 *   prompt opened.
 * - `OPERATION_TIMEOUT` — a queued request waited longer than
 *   `queueTimeoutMs` for the active prompt to settle.
 *
 * The queue holds no secrets and reads no page globals: it stores only
 * pending thunks. Queues keyed by wallet are shared module-level so two
 * adapter instances wrapping the same extension cannot race each other.
 */

import { err, SorokitErrorCode } from "../../shared/response";
import type { SorokitResult } from "../../shared/response";
import { toMessage } from "../../shared";

export type SigningPromptMode = "queue" | "busy";

export interface SigningPromptQueueConfig {
  /**
   * `"queue"` waits for the active prompt to settle (default).
   * `"busy"` rejects concurrent requests with `WALLET_SIGN_BUSY`.
   */
  mode?: SigningPromptMode;
  /** Maximum number of requests waiting for the active prompt. Default: 8. */
  maxQueueSize?: number;
  /**
   * How long a queued request may wait for the active prompt before failing
   * with `OPERATION_TIMEOUT`. `0` (default) waits indefinitely.
   */
  queueTimeoutMs?: number;
}

/** Observable snapshot of an adapter's signing queue. */
export interface SigningPromptQueueState {
  mode: SigningPromptMode;
  activePrompts: number;
  queuedRequests: number;
  maxQueueSize: number;
}

export const DEFAULT_SIGNING_PROMPT_QUEUE_SIZE = 8;

export interface SigningPromptRunOptions {
  /** Aborts the request while it is still queued for the wallet prompt. */
  signal?: AbortSignal | undefined;
}

interface QueuedPromptEntry {
  id: number;
  start: () => void;
  cancel: (result: SorokitResult<never>) => void;
}

function busyResult<T>(message: string): SorokitResult<T> {
  return err(SorokitErrorCode.WALLET_SIGN_BUSY, message);
}

export class SigningPromptQueue {
  private readonly _mode: SigningPromptMode;
  private readonly _maxQueueSize: number;
  private readonly _queueTimeoutMs: number;
  private _queue: QueuedPromptEntry[] = [];
  private _active = 0;
  private _nextId = 1;

  constructor(config?: SigningPromptQueueConfig) {
    this._mode = config?.mode === "busy" ? "busy" : "queue";
    this._maxQueueSize = Math.max(
      0,
      Math.floor(config?.maxQueueSize ?? DEFAULT_SIGNING_PROMPT_QUEUE_SIZE),
    );
    this._queueTimeoutMs = Math.max(0, Math.floor(config?.queueTimeoutMs ?? 0));
  }

  get mode(): SigningPromptMode {
    return this._mode;
  }

  get queueLength(): number {
    return this._queue.length;
  }

  get activeCount(): number {
    return this._active;
  }

  getState(): SigningPromptQueueState {
    return {
      mode: this._mode,
      activePrompts: this._active,
      queuedRequests: this._queue.length,
      maxQueueSize: this._maxQueueSize,
    };
  }

  /**
   * Run `execute` as the wallet's single active signing prompt, queueing or
   * rejecting concurrent callers per the configured mode.
   *
   * `execute` must return a `SorokitResult`; if it throws anyway, the throw is
   * contained and surfaced as `WALLET_SIGN_FAILED` rather than escaping.
   */
  run<T>(
    walletLabel: string,
    execute: () => Promise<SorokitResult<T>>,
    options?: SigningPromptRunOptions,
  ): Promise<SorokitResult<T>> {
    if (options?.signal?.aborted) {
      return Promise.resolve(
        err(
          SorokitErrorCode.WALLET_SIGN_CANCELLED,
          `${walletLabel} signing request was cancelled before the wallet prompt opened.`,
        ),
      );
    }

    if (this._mode === "busy" && this._active > 0) {
      return Promise.resolve(
        busyResult(
          `${walletLabel} is already showing a signing prompt. Retry once the active request settles.`,
        ),
      );
    }

    if (this._queue.length >= this._maxQueueSize) {
      return Promise.resolve(
        busyResult(
          `${walletLabel} signing queue is full (${this._queue.length} pending requests). Retry once the active prompt settles.`,
        ),
      );
    }

    const signal = options?.signal;
    const queueTimeoutMs = this._queueTimeoutMs;
    const id = this._nextId++;

    return new Promise<SorokitResult<T>>((resolve) => {
      const entry: QueuedPromptEntry = {
        id,
        start: () => {
          detachAbort();
          clearTimer();
          this._active++;
          void (async () => {
            try {
              resolve(await execute());
            } catch (cause) {
              resolve(
                err(
                  SorokitErrorCode.WALLET_SIGN_FAILED,
                  `${walletLabel} signing failed: ${toMessage(cause)}`,
                  cause,
                ),
              );
            } finally {
              this._active--;
              this._drain();
            }
          })();
        },
        cancel: (result) => {
          detachAbort();
          clearTimer();
          resolve(result);
        },
      };

      const detachAbort = () => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
      };
      const clearTimer = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => {
        const index = this._queue.findIndex((candidate) => candidate.id === id);
        if (index === -1) return;
        this._queue.splice(index, 1);
        entry.cancel(
          err(
            SorokitErrorCode.WALLET_SIGN_CANCELLED,
            `${walletLabel} signing request was cancelled while waiting for the active wallet prompt.`,
          ),
        );
      };

      if (signal) {
        if (typeof signal.addEventListener === "function") {
          signal.addEventListener("abort", onAbort);
        }
      }

      if (queueTimeoutMs > 0) {
        timer = setTimeout(() => {
          const index = this._queue.findIndex((candidate) => candidate.id === id);
          if (index === -1) return;
          this._queue.splice(index, 1);
          entry.cancel(
            err(
              SorokitErrorCode.OPERATION_TIMEOUT,
              `${walletLabel} signing request waited longer than ${queueTimeoutMs}ms for the active wallet prompt to settle.`,
            ),
          );
        }, queueTimeoutMs);
      }

      this._queue.push(entry);
      this._drain();
    });
  }

  /**
   * Cancel every request still waiting for the active prompt.
   * Returns the number of cancelled requests.
   */
  cancelQueued(reason?: string): number {
    const pending = this._queue.splice(0, this._queue.length);
    for (const entry of pending) {
      entry.cancel(
        err(
          SorokitErrorCode.WALLET_SIGN_CANCELLED,
          reason ?? "Signing request cancelled before its wallet prompt opened.",
        ),
      );
    }
    return pending.length;
  }

  private _drain(): void {
    if (this._active > 0) return;
    const next = this._queue.shift();
    if (!next) return;
    next.start();
  }
}

const sharedSigningPromptQueues = new Map<string, SigningPromptQueue>();

/**
 * Return the shared signing queue for a wallet key (a `WalletType` value, or
 * `"LEDGER"` / `"TREZOR"` for hardware sessions).
 *
 * All adapters and sessions for the same wallet share one queue, because they
 * ultimately drive the same extension prompt or device. Configuration is
 * applied by the first caller that creates the queue; later callers reuse the
 * existing queue regardless of the config they pass.
 */
export function getSharedSigningPromptQueue(
  walletKey: string,
  config?: SigningPromptQueueConfig,
): SigningPromptQueue {
  let queue = sharedSigningPromptQueues.get(walletKey);
  if (!queue) {
    queue = new SigningPromptQueue(config);
    sharedSigningPromptQueues.set(walletKey, queue);
  }
  return queue;
}

/** Drop every shared signing queue. Intended for tests and hot reloading. */
export function resetSharedSigningPromptQueues(): void {
  sharedSigningPromptQueues.clear();
}
