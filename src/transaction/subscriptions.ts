import type { SorokitLogger } from "../shared/logger";
import {
  createVisibilityAwareStream,
  resolveVisibilityTarget,
} from "../streaming/visibilityLifecycle";
import type { VisibilityListenerTarget } from "../streaming/visibilityLifecycle";
import type { TransactionResult } from "./types";
import type { TransactionStreamConfig } from "./streamTransactions";
import { streamTransactions } from "./streamTransactions";

export type TransactionEventType = "transaction_submitted" | "transaction_confirmed";

export interface TransactionEvent {
  type: TransactionEventType;
  publicKey: string;
  transaction: TransactionResult;
}

export interface EventSubscription {
  unsubscribe(): void;
}

export interface TransactionEventTransport {
  subscribe(
    publicKey: string,
    events: TransactionEventType[],
    callback: (event: TransactionEvent) => void,
  ): EventSubscription;
}

export interface TransactionSubscriptionOptions {
  transport?: TransactionEventTransport;
  fallbackToPolling?: boolean;
  polling?: TransactionStreamConfig;
  signal?: AbortSignal;
  logger?: SorokitLogger;
  /**
   * Opt-in (#280): pause the polling/SSE stream while the page is hidden and
   * resume it when the page becomes visible again. Default: false.
   *
   * Outside a browser (SSR, Node) the lifecycle target is unavailable; the
   * subscription then keeps streaming and reports that degradation through
   * `logger.warn` (or a one-time console warning) instead of failing silently.
   */
  pauseWhenHidden?: boolean;
  /** Overrides the visibility target — useful in tests and non-DOM hosts. */
  visibilityTarget?: VisibilityListenerTarget;
}

function eventTypeForStatus(status: TransactionResult["status"]): TransactionEventType {
  return status === "pending" ? "transaction_submitted" : "transaction_confirmed";
}

export function subscribeToTransactionEvents(
  horizonUrl: string,
  publicKey: string,
  events: TransactionEventType[],
  callback: (event: TransactionEvent) => void,
  options?: TransactionSubscriptionOptions,
): EventSubscription {
  if (options?.transport) {
    return options.transport.subscribe(publicKey, events, callback);
  }

  if (options?.fallbackToPolling === false) {
    return { unsubscribe: () => undefined };
  }

  const logger = options?.logger;
  const controller = new AbortController();
  options?.signal?.addEventListener("abort", () => controller.abort(), { once: true });
  // Seen hashes and the stream cursor live outside the loop so a resume after
  // a pause (#280) continues the stream instead of replaying old events.
  const seen = new Set<string>();
  let cursor: string | undefined = options?.polling?.cursor;

  const runLoop = async (signal: AbortSignal): Promise<void> => {
    const polling: TransactionStreamConfig | undefined =
      cursor === undefined
        ? options?.polling
        : { ...options?.polling, cursor };
    for await (const result of streamTransactions(
      horizonUrl,
      publicKey,
      polling,
      signal,
      logger,
    )) {
      if (result.status !== "ok") continue;
      if (result.data.nextCursor !== null) cursor = result.data.nextCursor;
      for (const transaction of result.data.transactions) {
        const key = transaction.hash ?? JSON.stringify(transaction);
        if (seen.has(key)) continue;
        seen.add(key);
        const type = eventTypeForStatus(transaction.status);
        if (events.includes(type)) {
          callback({ type, publicKey, transaction });
        }
      }
    }
  };

  const reportLoopFailure = (cause: unknown): void => {
    const message = cause instanceof Error ? cause.message : String(cause);
    logger?.error("transaction.subscription", {
      operation: "transaction.subscription",
      status: "error",
      errorMessage: message,
    });
  };

  if (options?.pauseWhenHidden) {
    const visibilityTarget: VisibilityListenerTarget | undefined =
      options.visibilityTarget ?? resolveVisibilityTarget();
    const stream = createVisibilityAwareStream({
      start: (signal) => runLoop(signal),
      autoStart: true,
      logger,
      target: visibilityTarget,
    });
    if (stream.status === "error") {
      // Explicit degradation notice (#280): the stream keeps running, but the
      // pause/resume behavior the caller opted into is not active.
      const message = `pauseWhenHidden requested but unavailable: ${stream.error.message}`;
      if (logger) logger.warn(message, { operation: "transaction.subscription" });
      else console.warn(`[sorokit] ${message}`);
      void runLoop(controller.signal).catch(reportLoopFailure);
      return { unsubscribe: () => controller.abort() };
    }
    controller.signal.addEventListener("abort", () => stream.data.dispose(), { once: true });
    return {
      unsubscribe: () => {
        controller.abort();
        stream.data.dispose();
      },
    };
  }

  void runLoop(controller.signal).catch(reportLoopFailure);
  return { unsubscribe: () => controller.abort() };
}
