import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { toMessage } from "../shared";
import { getAccount } from "./getAccount";
import type { SorokitCache } from "../shared/cache";
import type { AccountInfo, AccountMetadata } from "./types";

export interface GetAccountsBatchOptions {
  signal?: AbortSignal | undefined;
  cache?: SorokitCache;
  ttlMs?: number;
  includeMetadata?: false;
  /**
   * Maximum number of concurrent account fetches.
   * Defaults to 0 (unlimited). Set to a positive integer to limit parallelism
   * and avoid exhausting connections or triggering upstream throttling.
   */
  concurrency?: number;
}

export interface GetAccountsBatchWithMetadataOptions
  extends Omit<GetAccountsBatchOptions, "includeMetadata"> {
  includeMetadata: true;
}

export interface AccountBatchEntry {
  account: SorokitResult<AccountInfo>;
  metadata?: SorokitResult<AccountMetadata>;
}

export type AccountBatchResult = SorokitResult<AccountInfo>[] | AccountBatchEntry[];

const inFlightAccounts = new Map<string, Promise<SorokitResult<AccountInfo>>>();

function createAccountCacheKey(horizonUrl: string, publicKey: string): string {
  return `account:get:${horizonUrl}:${publicKey}`;
}

function createAccountMetadataCacheKey(horizonUrl: string, publicKey: string): string {
  return `account:metadata:${horizonUrl}:${publicKey}`;
}

function accountInfoToMetadata(account: AccountInfo): AccountMetadata {
  return {
    publicKey: account.publicKey,
    sequence: account.sequence,
    subentryCount: account.subentryCount,
  };
}

function getCachedAccount(
  cache: SorokitCache | undefined,
  horizonUrl: string,
  publicKey: string,
): SorokitResult<AccountInfo> | undefined {
  const cached = cache?.get(createAccountCacheKey(horizonUrl, publicKey));
  return cached ? ok(cached as AccountInfo) : undefined;
}

async function fetchDedupedAccount(
  horizonUrl: string,
  publicKey: string,
  options?: GetAccountsBatchOptions | GetAccountsBatchWithMetadataOptions,
): Promise<SorokitResult<AccountInfo>> {
  const cached = getCachedAccount(options?.cache, horizonUrl, publicKey);
  if (cached) return cached;

  const key = createAccountCacheKey(horizonUrl, publicKey);
  const existing = inFlightAccounts.get(key);
  if (existing) return existing;

  const pending = getAccount(horizonUrl, publicKey, { signal: options?.signal })
    .then((result) => {
      if (result.status === "ok") {
        options?.cache?.set(key, result.data, options?.ttlMs);
        options?.cache?.set(
          createAccountMetadataCacheKey(horizonUrl, publicKey),
          accountInfoToMetadata(result.data),
          options?.ttlMs,
        );
      }
      return result;
    })
    .finally(() => {
      inFlightAccounts.delete(key);
    });

  inFlightAccounts.set(key, pending);
  return pending;
}

function getMetadataResult(
  cache: SorokitCache | undefined,
  horizonUrl: string,
  publicKey: string,
  account: SorokitResult<AccountInfo>,
): SorokitResult<AccountMetadata> {
  const cached = cache?.get(createAccountMetadataCacheKey(horizonUrl, publicKey));
  if (cached) return ok(cached as AccountMetadata);
  if (account.status === "ok") return ok(accountInfoToMetadata(account.data));
  return account;
}

/**
 * Process an array of async tasks with an optional concurrency cap.
 *
 * When `concurrency <= 0` all tasks are started simultaneously via
 * `Promise.allSettled`. Otherwise tasks are grouped into sequential chunks of
 * `concurrency` size, with each chunk running in parallel internally.
 * Result order matches input order regardless of chunk boundaries.
 */
async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
  signal?: AbortSignal,
): Promise<T[]> {
  if (concurrency <= 0) {
    return Promise.all(tasks.map((task) => task()));
  }

  const results: T[] = [];
  for (let i = 0; i < tasks.length; i += concurrency) {
    if (signal?.aborted) {
      const reason = (signal as { reason?: unknown }).reason;
      throw reason !== undefined
        ? reason
        : Object.assign(new Error("The operation was aborted"), {
            name: "AbortError",
          });
    }
    const chunk = tasks.slice(i, i + concurrency);
    const chunkResults = await Promise.all(chunk.map((task) => task()));
    results.push(...chunkResults);
  }
  return results;
}

/**
 * Fetch full account details for multiple accounts in parallel from Horizon.
 * Uses Promise.allSettled so a single account failure never blocks the rest.
 * Returns an array of individual results, each carrying its own ok/error status.
 *
 * Pass `concurrency` in options to cap the number of simultaneous fetches and
 * avoid exhausting upstream rate limits.
 */
export function getAccountsBatch(
  horizonUrl: string,
  publicKeys: string[],
  options?: GetAccountsBatchOptions,
): Promise<SorokitResult<SorokitResult<AccountInfo>[]>>;
export function getAccountsBatch(
  horizonUrl: string,
  publicKeys: string[],
  options: GetAccountsBatchWithMetadataOptions,
): Promise<SorokitResult<AccountBatchEntry[]>>;
export async function getAccountsBatch(
  horizonUrl: string,
  publicKeys: string[],
  options?: GetAccountsBatchOptions | GetAccountsBatchWithMetadataOptions,
): Promise<SorokitResult<AccountBatchResult>> {
  try {
    if (options?.signal?.aborted) {
      const reason = (options.signal as { reason?: unknown }).reason;
      const abortCause =
        reason !== undefined
          ? reason
          : Object.assign(new Error("The operation was aborted"), {
              name: "AbortError",
            });
      return err(
        SorokitErrorCode.ACCOUNT_FETCH_FAILED,
        `Batch account fetch was cancelled: ${toMessage(abortCause)}`,
        abortCause,
      );
    }

    if (!Array.isArray(publicKeys) || publicKeys.length === 0) {
      return ok([]);
    }

    const uniqueKeys = Array.from(new Set(publicKeys));
    const concurrency = options?.concurrency ?? 0;

    const tasks = uniqueKeys.map(
      (publicKey) => () => fetchDedupedAccount(horizonUrl, publicKey, options),
    );

    const settled = await Promise.allSettled(
      await runWithConcurrency(tasks, concurrency, options?.signal),
    );

    if (options?.signal?.aborted) {
      const reason = (options.signal as { reason?: unknown }).reason;
      const abortCause =
        reason !== undefined
          ? reason
          : Object.assign(new Error("The operation was aborted"), {
              name: "AbortError",
            });
      return err(
        SorokitErrorCode.ACCOUNT_FETCH_FAILED,
        `Batch account fetch was cancelled: ${toMessage(abortCause)}`,
        abortCause,
      );
    }

    const resultMap = new Map<string, SorokitResult<AccountInfo>>();
    uniqueKeys.forEach((key, index) => {
      const r = settled[index]!;
      resultMap.set(
        key,
        r.status === "fulfilled"
          ? r.value
          : err(
              SorokitErrorCode.ACCOUNT_FETCH_FAILED,
              `Failed to fetch account: ${toMessage(r.reason)}`,
              r.reason,
            ),
      );
    });

    if (options?.includeMetadata) {
      const results: AccountBatchEntry[] = publicKeys.map((key) => {
        const account = resultMap.get(key)!;
        return {
          account,
          metadata: getMetadataResult(options.cache, horizonUrl, key, account),
        };
      });
      return ok(results);
    }

    const results: SorokitResult<AccountInfo>[] = publicKeys.map((key) => resultMap.get(key)!);
    return ok(results);
  } catch (cause) {
    if (options?.signal?.aborted) {
      return err(
        SorokitErrorCode.ACCOUNT_FETCH_FAILED,
        `Batch account fetch was cancelled: ${toMessage(cause)}`,
        cause,
      );
    }
    return err(
      SorokitErrorCode.UNKNOWN,
      `Failed to execute batch accounts fetch: ${toMessage(cause)}`,
      cause,
    );
  }
}
