/**
 * failoverBanner.ts
 *
 * Framework-agnostic controller for a non-blocking endpoint-failover banner.
 *
 * Usage — framework-neutral (vanilla JS / any UI library):
 *
 *   const banner = new FailoverBannerController({
 *     onStateChange: (state) => renderBanner(state),
 *   });
 *
 *   // Pass banner.handleFailover to EndpointPool's onFailover option.
 *
 * The controller does not access any page globals at module initialisation
 * time, making it safe to import in SSR / server-side build contexts.
 */

import type { EndpointFailoverEvent } from "../../src/network/endpointFailover";

export type BannerSeverity = "info" | "warning" | "error";

export interface FailoverBannerState {
  visible: boolean;
  severity: BannerSeverity;
  /** Human-readable message suitable for display in a status banner. */
  message: string;
  /**
   * True when a backup endpoint is active and stale reads are possible.
   * Show an additional note in the UI when this is true.
   */
  staleReadRisk: boolean;
  /** ISO timestamp of the most recent failover event. */
  lastFailoverAt: string | null;
  /**
   * Milliseconds remaining until the failed endpoint re-enters the pool.
   * The UI can display this as a countdown.
   */
  recoveryRemainingMs: number;
}

export interface FailoverBannerOptions {
  /** Invoked synchronously whenever the banner state changes. */
  onStateChange: (state: Readonly<FailoverBannerState>) => void;
  /**
   * How long (ms) the banner stays visible after the primary recovers.
   * Defaults to 5 000 ms.
   */
  recoveryNoticeMs?: number;
}

const DEFAULT_RECOVERY_NOTICE_MS = 5_000;

export class FailoverBannerController {
  private state: FailoverBannerState = {
    visible: false,
    severity: "info",
    message: "",
    staleReadRisk: false,
    lastFailoverAt: null,
    recoveryRemainingMs: 0,
  };

  private readonly onStateChange: (state: Readonly<FailoverBannerState>) => void;
  private readonly recoveryNoticeMs: number;
  private recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  private countdownTimer: ReturnType<typeof setInterval> | undefined;

  constructor(options: FailoverBannerOptions) {
    this.onStateChange = options.onStateChange;
    this.recoveryNoticeMs = options.recoveryNoticeMs ?? DEFAULT_RECOVERY_NOTICE_MS;
  }

  /**
   * Pass this method as the `onFailover` callback to `EndpointPool` or
   * `configureEndpointFailover`. It fires once per healthy→degraded
   * transition and updates the banner state without blocking the caller.
   */
  readonly handleFailover = (event: EndpointFailoverEvent): void => {
    this._clearTimers();

    const severity: BannerSeverity = event.usingPrimary ? "info" : "warning";
    const message = event.usingPrimary
      ? `Endpoint issue detected on ${event.failedEndpoint}. Requests are continuing normally.`
      : `Primary endpoint ${event.failedEndpoint} is degraded (${event.consecutiveFailures} consecutive failure${event.consecutiveFailures !== 1 ? "s" : ""}). ` +
        `Traffic has moved to ${event.activeEndpoint}. ` +
        `The primary will be retried in ~${Math.round(event.recoveryIntervalMs / 1_000)} s.`;

    this._setState({
      visible: true,
      severity,
      message,
      // Stale reads are only possible when a backup (non-primary) is active.
      staleReadRisk: !event.usingPrimary,
      lastFailoverAt: new Date().toISOString(),
      recoveryRemainingMs: event.recoveryIntervalMs,
    });

    // Count down the recovery window so the UI can show a progress indicator.
    if (event.recoveryIntervalMs > 0) {
      const startedAt = Date.now();
      const total = event.recoveryIntervalMs;
      this.countdownTimer = setInterval(() => {
        const remaining = Math.max(0, total - (Date.now() - startedAt));
        this._setState({ ...this.state, recoveryRemainingMs: remaining });
        if (remaining === 0) {
          clearInterval(this.countdownTimer);
          this.countdownTimer = undefined;
        }
      }, 1_000);
    }
  };

  /**
   * Call this when a request to the primary succeeds again so the banner can
   * show a brief "recovered" notice before hiding.
   *
   * `EndpointPool.markSuccess` does not emit an event, so the application
   * must call this after detecting a healthy response from the primary.
   * A simple way is to check `pool.getHealth()[0]?.healthy` after each
   * successful fetch and call `notifyRecovery()` on the transition.
   */
  notifyRecovery(recoveredEndpoint: string): void {
    this._clearTimers();
    this._setState({
      ...this.state,
      visible: true,
      severity: "info",
      message: `Primary endpoint ${recoveredEndpoint} has recovered. All traffic restored.`,
      staleReadRisk: false,
      recoveryRemainingMs: 0,
    });

    this.recoveryTimer = setTimeout(() => {
      this._setState({ ...this.state, visible: false });
    }, this.recoveryNoticeMs);
  }

  /** Force-hide the banner (e.g. user dismissed it). */
  dismiss(): void {
    this._clearTimers();
    this._setState({ ...this.state, visible: false });
  }

  /** Current snapshot — useful for server-side rendering initial state. */
  getState(): Readonly<FailoverBannerState> {
    return { ...this.state };
  }

  private _setState(next: FailoverBannerState): void {
    this.state = next;
    this.onStateChange(this.state);
  }

  private _clearTimers(): void {
    if (this.recoveryTimer !== undefined) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = undefined;
    }
    if (this.countdownTimer !== undefined) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = undefined;
    }
  }
}
