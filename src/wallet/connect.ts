import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { SorokitCache } from "../shared/cache";
import {
  abortableSleep,
  callerAbortResult,
  isCallerAbortError,
  rejectOnAbort,
} from "../shared/abort";
import type {
  WalletAdapter,
  WalletConnectOptions,
  WalletConnectionProgress,
  WalletState,
} from "./types";
import {
  traceWalletConnect,
  type TelemetrySpan,
} from "../performance/telemetry";
import { isUserRejection } from "../shared/errors";

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BACKOFF_MS = 1000;

function getAdapterDisplayName(walletType: string): string {
  const map: Record<string, string> = {
    FREIGHTER: "Freighter",
    XBULL: "xBull",
    LOBSTR: "Lobstr",
    HANA: "Hana",
    RABET: "Rabet",
    WALLETCONNECT: "WalletConnect",
    ALBEDO: "Albedo",
  };
  return map[walletType] ?? walletType;
}

function isNonRetryableError(
  code: string,
  message: string,
  cause?: unknown,
): boolean {
  if (code === SorokitErrorCode.WALLET_BROWSER_ONLY) return true;
  if (code === SorokitErrorCode.WALLET_SIGN_REJECTED) return true;
  if (
    (cause && isUserRejection(cause)) ||
    (message && isUserRejection(message))
  )
    return true;
  if (
    message &&
    (message.includes("Install") ||
      message.includes("not installed") ||
      message.includes("rejected"))
  ) {
    return true;
  }
  return false;
}

/**
 * Connect a wallet via its adapter and return the resolved `WalletState`.
 *
 * Supports connection progress updates, a default 30-second connection timeout,
 * and retries with exponential backoff for transient failures.
 *
 * Cancellation (#282): pass `options.signal` to abort a pending connection.
 * An aborted call resolves to `SorokitErrorCode.OPERATION_ABORTED` — distinct
 * from `OPERATION_TIMEOUT` — before any adapter interaction when the signal is
 * already fired, and during a connect wait, its timeout window, or a retry
 * backoff otherwise. Retries stop at the point of abort and the signal's
 * `abort` listener is removed once the call settles.
 *
 * @param adapter - The wallet adapter to connect through (e.g. `FreighterAdapter`).
 * @param cacheOrOptions - Optional SorokitCache instance or WalletConnectOptions configuration object.
 * @param optionsArg - WalletConnectOptions when the first argument is a cache.
 */
export async function connectWallet(
  adapter: WalletAdapter,
  cacheOrOptions?: SorokitCache | WalletConnectOptions,
  optionsArg?: WalletConnectOptions,
): Promise<SorokitResult<WalletState>> {
  let cache: SorokitCache | undefined;
  let options: WalletConnectOptions | undefined;

  if (
    cacheOrOptions &&
    typeof (cacheOrOptions as SorokitCache).get === "function"
  ) {
    cache = cacheOrOptions as SorokitCache;
    options = optionsArg;
  } else {
    options = cacheOrOptions as WalletConnectOptions | undefined;
  }

  return traceWalletConnect(
    (span) => connectWalletImpl(adapter, cache, options, span),
    { "wallet.type": adapter.walletType },
  );
}

async function connectWalletImpl(
  adapter: WalletAdapter,
  cache: SorokitCache | undefined,
  options: WalletConnectOptions | undefined,
  span: TelemetrySpan | undefined,
): Promise<SorokitResult<WalletState>> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
  const backoffMs = options?.backoffMs ?? DEFAULT_BACKOFF_MS;
  const onProgress = options?.onProgress;
  const signal = options?.signal;
  const adapterName = getAdapterDisplayName(adapter.walletType);
  const abortMessage = `The ${adapterName} connection was aborted by the caller.`;

  const notifyProgress = (
    state: WalletConnectionProgress["state"],
    attempt: number,
    isRetry: boolean,
    error?: string | null,
    isTimeout?: boolean,
    publicKey?: string | null,
  ) => {
    if (onProgress) {
      onProgress({
        state,
        walletType: adapter.walletType,
        adapterName,
        attempt,
        maxRetries,
        isRetry,
        ...(error !== undefined && { error }),
        ...(isTimeout !== undefined && { isTimeout }),
        ...(publicKey !== undefined && { publicKey }),
      });
    }
  };

  const abortResult = (): SorokitResult<WalletState> =>
    callerAbortResult<WalletState>(`${adapterName} connection`, signal);

  const notifyAborted = (attempt: number, isRetry: boolean): SorokitResult<WalletState> => {
    notifyProgress("failed", attempt, isRetry, abortMessage, false);
    span?.setAttribute("wallet.aborted", true);
    return abortResult();
  };

  /**
   * Wait out the exponential backoff, honouring `signal`.
   * Returns false when the caller aborted during the wait.
   */
  const backoff = async (attempt: number): Promise<boolean> => {
    try {
      await abortableSleep(
        backoffMs * Math.pow(2, attempt - 1),
        signal,
        `${adapterName} connection`,
      );
      return true;
    } catch (cause) {
      if (!isCallerAbortError(cause)) throw cause;
      return false;
    }
  };

  // Abort before any adapter interaction: no wallet prompt is opened and no
  // cache/persistence state is touched (#282).
  if (signal?.aborted) {
    return notifyAborted(1, false);
  }

  if (!adapter.isAvailable()) {
    const errorMsg = `Install the ${adapterName} extension and try again.`;
    notifyProgress("failed", 1, false, errorMsg, false);
    span?.setAttribute("wallet.browser_only", true);
    return err(SorokitErrorCode.WALLET_BROWSER_ONLY, errorMsg);
  }

  let lastError: SorokitResult<WalletState> | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const isRetry = attempt > 1;

    // Abort between retries: stop before re-prompting the wallet (#282).
    if (signal?.aborted) {
      return notifyAborted(attempt, isRetry);
    }

    notifyProgress("connecting", attempt, isRetry);

    let timerId: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    const timeoutPromise = new Promise<SorokitResult<string>>((resolve) => {
      timerId = setTimeout(() => {
        timedOut = true;
        resolve(
          err(
            SorokitErrorCode.WALLET_CONNECT_FAILED,
            `The wallet connection timed out after ${Math.round(timeoutMs / 1000)} seconds. Make sure your wallet is open and try again.`,
          ),
        );
      }, timeoutMs);
    });

    try {
      const connectPromise = adapter.connect();
      connectPromise.catch(() => {});
      const rawResult = await rejectOnAbort(
        Promise.race([connectPromise, timeoutPromise]),
        signal,
        `${adapterName} connection`,
      );

      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }

      if (timedOut) {
        const timeoutErrorMsg = `The wallet connection timed out after ${Math.round(timeoutMs / 1000)} seconds. Make sure your wallet is open and try again.`;
        lastError = err(
          SorokitErrorCode.WALLET_CONNECT_FAILED,
          timeoutErrorMsg,
        );
        notifyProgress("failed", attempt, isRetry, timeoutErrorMsg, true);
        if (attempt >= maxRetries) return lastError;
        if (!(await backoff(attempt))) return notifyAborted(attempt, isRetry);
        continue;
      }

      if (rawResult.status === "error") {
        const errorMsg = rawResult.error.message;
        lastError = rawResult as SorokitResult<WalletState>;

        if (
          isNonRetryableError(
            rawResult.error.code,
            errorMsg,
            rawResult.error.cause,
          )
        ) {
          notifyProgress("failed", attempt, isRetry, errorMsg, false);
          return rawResult as SorokitResult<WalletState>;
        }

        notifyProgress("failed", attempt, isRetry, errorMsg, false);
        if (attempt >= maxRetries)
          return rawResult as SorokitResult<WalletState>;
        if (!(await backoff(attempt))) return notifyAborted(attempt, isRetry);
        continue;
      }

      const publicKey = rawResult.data;
      if (!publicKey || typeof publicKey !== "string" || publicKey === "") {
        const emptyKeyMsg = "Wallet returned an empty public key.";
        lastError = err(SorokitErrorCode.WALLET_CONNECT_FAILED, emptyKeyMsg);
        notifyProgress("failed", attempt, isRetry, emptyKeyMsg, false);
        return lastError;
      }

      const state: WalletState = {
        connected: true,
        publicKey,
        walletType: adapter.walletType,
      };

      if (cache) {
        cache.set("wallet:state", state);
      }

      span?.setStatus("ok");
      notifyProgress("connected", attempt, isRetry, null, false, publicKey);
      return ok(state);
    } catch (cause) {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }

      if (isCallerAbortError(cause)) {
        return notifyAborted(attempt, isRetry);
      }

      if (timedOut) {
        const timeoutErrorMsg = `The wallet connection timed out after ${Math.round(timeoutMs / 1000)} seconds. Make sure your wallet is open and try again.`;
        lastError = err(
          SorokitErrorCode.WALLET_CONNECT_FAILED,
          timeoutErrorMsg,
        );
        notifyProgress("failed", attempt, isRetry, timeoutErrorMsg, true);
        if (attempt >= maxRetries) return lastError;
        if (!(await backoff(attempt))) return notifyAborted(attempt, isRetry);
        continue;
      }

      const errorMsg = `${adapterName} connection failed: ${cause instanceof Error ? cause.message : String(cause)}`;
      lastError = err(SorokitErrorCode.WALLET_CONNECT_FAILED, errorMsg, cause);
      notifyProgress("failed", attempt, isRetry, errorMsg, false);
      if (attempt >= maxRetries) return lastError;
      if (!(await backoff(attempt))) return notifyAborted(attempt, isRetry);
    }
  }

  return (
    lastError ??
    err(
      SorokitErrorCode.WALLET_CONNECT_FAILED,
      `Failed to connect to ${adapterName} after ${maxRetries} attempts.`,
    )
  );
}
