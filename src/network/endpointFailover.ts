import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { EndpointRegistry, EndpointType } from "./endpointRegistry";

export type FailoverEventType = "failover" | "recovery" | "degraded";

export interface FailoverEvent {
  type: FailoverEventType;
  /** The endpoint that failed or recovered */
  endpoint: string;
  /** The endpoint being transitioned to (for failover events) */
  nextEndpoint?: string;
  /** Number of consecutive failures on this endpoint */
  consecutiveFailures: number;
  /** Timestamp of the event */
  timestamp: number;
  /** HTTP status code if available, never includes credentials */
  statusCode?: number;
}

export type FailoverHook = (event: FailoverEvent) => void | Promise<void>;

export interface EndpointHealth {
  endpoint: string;
  healthy: boolean;
  consecutiveFailures: number;
  lastCheckedAt?: number;
  lastFailureAt?: number;
  latencyMs?: number;
}

export interface EndpointFailoverOptions {
  /** Number of failed requests before an endpoint is temporarily deprioritised. */
  failureThreshold?: number;
  /** How long an unhealthy endpoint remains deprioritised. */
  recoveryIntervalMs?: number;
  /** Health probe interval used by startHealthMonitoring. */
  healthCheckIntervalMs?: number;
  /**
   * Optional EndpointRegistry reference (#147). When provided, `current`
   * uses score-based weighted selection instead of cursor rotation.
   */
  registryRef?: EndpointRegistry | undefined;
  /**
   * Endpoint type used when querying the registryRef (#147).
   * @default "horizon"
   */
  registryType?: EndpointType | undefined;
  /**
   * Optional hook called (non-blocking) whenever a failover or recovery
   * transition occurs. Hook errors are swallowed so they cannot affect the
   * operation result or the pool state machine (#388).
   */
  onFailoverEvent?: FailoverHook;
}

export interface EndpointHealthCheckResult {
  endpoint: string;
  healthy: boolean;
  latencyMs: number;
  error?: unknown;
}

const DEFAULT_FAILURE_THRESHOLD = 2;
const DEFAULT_RECOVERY_INTERVAL_MS = 30_000;
const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 60_000;

function normalizeEndpoint(endpoint: string): string {
  return endpoint.replace(/\/+$/, "");
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Ordered endpoint pool. The first configured endpoint is the primary; healthy
 * backups are selected in order and unhealthy endpoints are periodically
 * retried so recovery is automatic.
 *
 * When constructed with `options.registryRef` (#147) the `current` getter
 * delegates to score-based weighted selection via the registry instead of
 * cursor rotation.
 */
export class EndpointPool {
  readonly endpoints: readonly string[];
  private readonly states = new Map<string, EndpointHealth>();
  private readonly failureThreshold: number;
  private readonly recoveryIntervalMs: number;
  private readonly registryRef: EndpointRegistry | undefined;
  private readonly registryType: EndpointType;
  readonly onFailoverEvent: FailoverHook | undefined;
  private monitor: ReturnType<typeof setInterval> | undefined;
  private cursor = 0;

  constructor(endpoints: string[], options: EndpointFailoverOptions = {}) {
    const unique = [...new Set(endpoints.map(normalizeEndpoint).filter(Boolean))];
    if (unique.length === 0) throw new Error("At least one endpoint is required");
    this.endpoints = Object.freeze(unique);
    this.failureThreshold = Math.max(1, options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD);
    this.recoveryIntervalMs = Math.max(0, options.recoveryIntervalMs ?? DEFAULT_RECOVERY_INTERVAL_MS);
    this.registryRef = options.registryRef;
    this.registryType = options.registryType ?? "horizon";
    this.onFailoverEvent = options.onFailoverEvent;
    for (const endpoint of this.endpoints) {
      this.states.set(endpoint, { endpoint, healthy: true, consecutiveFailures: 0 });
    }
  }

  get primary(): string { return this.endpoints[0]!; }

  get current(): string {
    // If a registry is wired in, prefer score-based weighted selection (#147).
    if (this.registryRef) {
      const result = selectByScore(this.registryRef, this.registryType);
      if (result !== null) return result;
    }

    const now = Date.now();
    for (let offset = 0; offset < this.endpoints.length; offset += 1) {
      const endpoint = this.endpoints[(this.cursor + offset) % this.endpoints.length]!;
      const state = this.states.get(endpoint)!;
      if (state.healthy || !state.lastFailureAt || now - state.lastFailureAt >= this.recoveryIntervalMs) {
        this.cursor = (this.endpoints.indexOf(endpoint) + 1) % this.endpoints.length;
        return endpoint;
      }
    }
    return this.endpoints[this.cursor % this.endpoints.length]!;
  }

  markSuccess(endpoint: string, latencyMs?: number): void {
    const normalized = normalizeEndpoint(endpoint);
    const current = this.states.get(normalized);
    if (!current) return;
    const wasUnhealthy = !current.healthy;
    this.states.set(normalized, {
      ...current,
      healthy: true,
      consecutiveFailures: 0,
      lastCheckedAt: Date.now(),
      ...(latencyMs === undefined ? {} : { latencyMs }),
    });
    if (wasUnhealthy && this.onFailoverEvent) {
      const hook = this.onFailoverEvent;
      const event: FailoverEvent = {
        type: "recovery",
        endpoint: normalized,
        consecutiveFailures: 0,
        timestamp: Date.now(),
      };
      try { void Promise.resolve(hook(event)).catch(() => undefined); } catch { /* swallow */ }
    }
  }

  markFailure(endpoint: string): void {
    const normalized = normalizeEndpoint(endpoint);
    const current = this.states.get(normalized);
    if (!current) return;
    const failures = current.consecutiveFailures + 1;
    const nowUnhealthy = failures >= this.failureThreshold;
    this.states.set(normalized, {
      ...current,
      healthy: failures < this.failureThreshold,
      consecutiveFailures: failures,
      lastFailureAt: Date.now(),
      lastCheckedAt: Date.now(),
    });
    if (nowUnhealthy && this.onFailoverEvent) {
      const hook = this.onFailoverEvent;
      const event: FailoverEvent = {
        type: "failover",
        endpoint: normalized,
        consecutiveFailures: failures,
        timestamp: Date.now(),
      };
      try { void Promise.resolve(hook(event)).catch(() => undefined); } catch { /* swallow */ }
    }
  }

  getHealth(): EndpointHealth[] {
    return this.endpoints.map((endpoint) => ({ ...this.states.get(endpoint)! }));
  }

  async check(fetcher: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)): Promise<EndpointHealthCheckResult[]> {
    const results: EndpointHealthCheckResult[] = [];
    for (const endpoint of this.endpoints) {
      const started = Date.now();
      try {
        const response = await fetcher(endpoint, { method: "GET" });
        const latencyMs = Date.now() - started;
        if (response.ok) this.markSuccess(endpoint, latencyMs);
        else this.markFailure(endpoint);
        results.push({ endpoint, healthy: response.ok, latencyMs, ...(response.ok ? {} : { error: response.status }) });
      } catch (error) {
        const latencyMs = Date.now() - started;
        this.markFailure(endpoint);
        results.push({ endpoint, healthy: false, latencyMs, error });
      }
    }
    return results;
  }

  startHealthMonitoring(fetcher: typeof globalThis.fetch = globalThis.fetch.bind(globalThis), intervalMs = DEFAULT_HEALTH_CHECK_INTERVAL_MS): () => void {
    this.stopHealthMonitoring();
    void this.check(fetcher);
    this.monitor = setInterval(() => void this.check(fetcher), Math.max(1, intervalMs));
    return () => this.stopHealthMonitoring();
  }

  stopHealthMonitoring(): void {
    if (this.monitor) clearInterval(this.monitor);
    this.monitor = undefined;
  }
}

const pools = new Map<string, EndpointPool>();

/**
 * Weighted random selection from a registry by health score (#147).
 *
 * Endpoints with higher composite scores are proportionally more likely to be
 * chosen. A tiny randomisation jitter prevents thundering-herd selection of the
 * same endpoint when multiple callers run concurrently.
 *
 * Returns `null` when the registry has no registered endpoints of the given type.
 */
export function selectByScore(
  registry: EndpointRegistry,
  type: EndpointType,
): string | null {
  const scores = registry.getHealthScores(type);
  if (scores.length === 0) return null;

  const totalWeight = scores.reduce((sum, s) => sum + s.healthScore.score, 0);

  // Fall back to uniform selection when all scores are zero (e.g. all OPEN).
  if (totalWeight <= 0) {
    return scores[Math.floor(Math.random() * scores.length)]!.url;
  }

  let pick = Math.random() * totalWeight;
  for (const s of scores) {
    pick -= s.healthScore.score;
    if (pick <= 0) return s.url;
  }
  // Numerical guard: return last entry
  return scores[scores.length - 1]!.url;
}

export function configureEndpointFailover(primary: string, backups: string[] = [], options?: EndpointFailoverOptions): EndpointPool {
  const pool = new EndpointPool([primary, ...backups], options);
  pools.set(normalizeEndpoint(primary), pool);
  return pool;
}

export function getEndpointPool(primary: string): EndpointPool | undefined {
  return pools.get(normalizeEndpoint(primary));
}

/**
 * Clear all configured endpoint failover pools and stop any background monitors.
 * Useful for test isolation, network reconfiguration, or client teardown.
 */
export function resetEndpointPools(): void {
  for (const pool of pools.values()) {
    pool.stopHealthMonitoring();
  }
  pools.clear();
}

function rewriteEndpoint(input: RequestInfo | URL, endpoint: string, original: string): RequestInfo | URL {
  const source = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const sourceUrl = new URL(source);
  const originalUrl = new URL(original);
  const replacement = new URL(endpoint);
  replacement.pathname = sourceUrl.pathname;
  replacement.search = sourceUrl.search;
  replacement.hash = sourceUrl.hash;
  if (sourceUrl.origin === originalUrl.origin) return replacement.toString();
  return input;
}

/** Fetch wrapper used by Stellar SDK servers. It retries transient endpoint failures on a healthy backup. */
export function createFailoverFetch(pool: EndpointPool, fetcher: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)): typeof globalThis.fetch {
  return async (input, init) => {
    let lastError: unknown;
    let previousEndpoint: string | undefined;
    for (let attempt = 0; attempt < pool.endpoints.length; attempt += 1) {
      const endpoint = pool.current;
      // On subsequent attempts we have switched to a different endpoint — fire the hook.
      if (attempt > 0 && previousEndpoint !== undefined && pool.onFailoverEvent) {
        const hook = pool.onFailoverEvent;
        const event: FailoverEvent = {
          type: "failover",
          endpoint: previousEndpoint,
          nextEndpoint: endpoint,
          consecutiveFailures: pool.getHealth().find((h) => h.endpoint === previousEndpoint)?.consecutiveFailures ?? 0,
          timestamp: Date.now(),
        };
        try { void Promise.resolve(hook(event)).catch(() => undefined); } catch { /* swallow */ }
      }
      previousEndpoint = endpoint;
      const started = Date.now();
      try {
        const response = await fetcher(rewriteEndpoint(input, endpoint, pool.primary), init);
        if (response.ok || !isRetryableStatus(response.status) || attempt === pool.endpoints.length - 1) {
          if (response.ok) pool.markSuccess(endpoint, Date.now() - started);
          else pool.markFailure(endpoint);
          return response;
        }
        pool.markFailure(endpoint);
        lastError = new Error(`Endpoint returned HTTP ${response.status}`);
      } catch (error) {
        pool.markFailure(endpoint);
        lastError = error;
        if (attempt === pool.endpoints.length - 1) throw error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("All endpoints failed");
  };
}

export function validateEndpointList(endpoints: string[] | undefined): SorokitResult<void> {
  if (endpoints === undefined) return ok(undefined);
  if (!Array.isArray(endpoints) || endpoints.length === 0 || endpoints.some((endpoint) => {
    try { const url = new URL(endpoint); return url.protocol !== "http:" && url.protocol !== "https:"; } catch { return true; }
  })) return err(SorokitErrorCode.INVALID_CONFIG, "Endpoint lists must contain at least one valid HTTP(S) URL.");
  return ok(undefined);
}
