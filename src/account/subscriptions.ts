import type { SorokitResult } from "../shared/response";
import type { SorokitLogger } from "../shared/logger";
import {
  createVisibilityAwareStream,
  resolveVisibilityTarget,
} from "../streaming/visibilityLifecycle";
import type { VisibilityListenerTarget } from "../streaming/visibilityLifecycle";
import type { AccountInfo } from "./types";
import type { AccountStreamConfig } from "./streamAccount";
import { streamAccount } from "./streamAccount";

export type AccountEventType = "balance_updated";

export interface AccountEvent {
  type: AccountEventType;
  publicKey: string;
  account: AccountInfo;
}

export interface EventSubscription {
  unsubscribe(): void;
}

export interface AccountEventTransport {
  subscribe(
    publicKey: string,
    events: AccountEventType[],
    callback: (event: AccountEvent) => void,
  ): EventSubscription;
}

export interface AccountSubscriptionOptions {
  transport?: AccountEventTransport;
  fallbackToPolling?: boolean;
  polling?: AccountStreamConfig;
  signal?: AbortSignal;
  logger?: SorokitLogger;
  /**
   * Opt-in (#280): pause the polling stream while the page is hidden and
   * resume it when the page becomes visible again. Default: false.
   *
   * Outside a browser (SSR, Node) the lifecycle target is unavailable; the
   * subscription then keeps polling and reports that degradation through
   * `logger.warn` (or a one-time console warning) instead of failing silently.
   */
  pauseWhenHidden?: boolean;
  /** Overrides the visibility target — useful in tests and non-DOM hosts. */
  visibilityTarget?: VisibilityListenerTarget;
}

export function subscribeToAccountEvents(
  horizonUrl: string,
  publicKey: string,
  events: AccountEventType[],
  callback: (event: AccountEvent) => void,
  options?: AccountSubscriptionOptions,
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
  // Deduplication snapshot lives outside the loop so a resume after a pause
  // (#280) never replays the same account state as a new event.
  let lastSnapshot = "";

  const runLoop = async (signal: AbortSignal): Promise<void> => {
    for await (const result of streamAccount(
      horizonUrl,
      publicKey,
      options?.polling,
      signal,
      logger,
    )) {
      if (result.status !== "ok") continue;
      const snapshot = JSON.stringify(result.data.balances);
      if (snapshot === lastSnapshot) continue;
      lastSnapshot = snapshot;
      if (events.includes("balance_updated")) {
        callback({ type: "balance_updated", publicKey, account: result.data });
      }
    }
  };

  const reportLoopFailure = (cause: unknown): void => {
    const message = cause instanceof Error ? cause.message : String(cause);
    logger?.error("account.subscription", {
      operation: "account.subscription",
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
      if (logger) logger.warn(message, { operation: "account.subscription" });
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

export type AccountSubscriptionResult = SorokitResult<AccountEvent>;
