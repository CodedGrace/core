/**
 * Subscription registry with bounded listener accounting.
 *
 * Long-running servers accumulate listener state when subscriptions are
 * started but never explicitly stopped. This registry tracks each active
 * subscription and provides a snapshot of retained state so operators can
 * detect leaks before they exhaust memory.
 *
 * Usage:
 *   const registry = new SubscriptionRegistry({ maxSubscriptions: 500 });
 *   const id = registry.register("payments", cleanup);
 *   // …later…
 *   registry.unregister(id);
 *
 * Configuration:
 *   maxSubscriptions — hard ceiling on simultaneous entries. register()
 *     throws SubscriptionLimitError when the ceiling is reached rather than
 *     silently accumulating unbounded state.
 *
 * Metrics to monitor (see SubscriptionSnapshot):
 *   active      — subscriptions currently open
 *   peak        — highest active count since the registry was created
 *   total       — cumulative registrations (useful for detecting churn)
 *   leaked      — entries that exceed maxAgeMs without being unregistered
 */

export class SubscriptionLimitError extends Error {
  constructor(limit: number) {
    super(
      `SubscriptionRegistry limit reached (${limit}). ` +
        `Unregister idle subscriptions before opening new ones.`,
    );
    this.name = "SubscriptionLimitError";
  }
}

export interface SubscriptionEntry {
  /** Opaque identifier returned by register(). */
  readonly id: string;
  /** User-supplied label for diagnostics (e.g. stream type or account key). */
  readonly label: string;
  /** Epoch ms at which the subscription was registered. */
  readonly registeredAt: number;
}

export interface SubscriptionSnapshot {
  /** Number of subscriptions currently open. */
  active: number;
  /** Highest active count observed since the registry was created. */
  peak: number;
  /** Cumulative total registrations. */
  total: number;
  /**
   * Entries open longer than the configured maxAgeMs, indicating that
   * callers are not calling their cleanup functions.
   */
  leaked: SubscriptionEntry[];
}

export interface SubscriptionRegistryOptions {
  /**
   * Maximum simultaneous subscriptions. register() throws
   * SubscriptionLimitError once this ceiling is reached.
   * @default 1000
   */
  maxSubscriptions?: number;
  /**
   * Age in milliseconds beyond which an open subscription is considered
   * leaked in the snapshot. Adjust to match your longest legitimate
   * subscription lifetime.
   * @default 3_600_000 (1 hour)
   */
  maxAgeMs?: number;
  /** Injected clock for deterministic tests. @default Date.now */
  now?: () => number;
}

let _idCounter = 0;
function nextId(): string {
  _idCounter = (_idCounter + 1) % Number.MAX_SAFE_INTEGER;
  return `sub_${_idCounter}_${Math.random().toString(36).slice(2, 8)}`;
}

export class SubscriptionRegistry {
  private readonly entries = new Map<string, SubscriptionEntry & { cleanup: () => void }>();
  private readonly maxSubscriptions: number;
  private readonly maxAgeMs: number;
  private readonly now: () => number;
  private peak = 0;
  private total = 0;

  constructor(options: SubscriptionRegistryOptions = {}) {
    this.maxSubscriptions = options.maxSubscriptions ?? 1000;
    this.maxAgeMs = options.maxAgeMs ?? 3_600_000;
    this.now = options.now ?? Date.now;
  }

  /**
   * Register a new subscription.
   *
   * @param label   Diagnostic label (stream type, account id, etc.).
   * @param cleanup Called by unregister() to release listener state.
   * @returns       Opaque id to pass to unregister() when done.
   * @throws        SubscriptionLimitError when the ceiling is reached.
   */
  register(label: string, cleanup: () => void): string {
    if (this.entries.size >= this.maxSubscriptions) {
      throw new SubscriptionLimitError(this.maxSubscriptions);
    }
    const id = nextId();
    this.entries.set(id, { id, label, registeredAt: this.now(), cleanup });
    this.total += 1;
    if (this.entries.size > this.peak) {
      this.peak = this.entries.size;
    }
    return id;
  }

  /**
   * Unregister a subscription and invoke its cleanup function.
   * Returns true when the entry existed, false when it was already removed.
   */
  unregister(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    try {
      entry.cleanup();
    } catch {
      // Cleanup errors must not prevent bookkeeping from completing.
    }
    return true;
  }

  /**
   * Unregister all active subscriptions, invoking each cleanup function.
   * Useful during graceful shutdown.
   */
  clear(): void {
    for (const id of [...this.entries.keys()]) {
      this.unregister(id);
    }
  }

  /** Current number of open subscriptions. */
  get active(): number {
    return this.entries.size;
  }

  /**
   * Returns a snapshot of current state for monitoring dashboards and alerts.
   * Leaked entries signal that callers are not releasing resources.
   */
  snapshot(): SubscriptionSnapshot {
    const cutoff = this.now() - this.maxAgeMs;
    const leaked: SubscriptionEntry[] = [];
    for (const { id, label, registeredAt } of this.entries.values()) {
      if (registeredAt < cutoff) leaked.push({ id, label, registeredAt });
    }
    return {
      active: this.entries.size,
      peak: this.peak,
      total: this.total,
      leaked,
    };
  }
}
