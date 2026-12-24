/**
 * Endpoint Failover — Browser Integration Example (#291)
 *
 * Shows how a frontend application should communicate to the user when an
 * endpoint degrades and the client moves to a backup, without prompting for
 * another wallet connection.
 *
 * Key design decisions:
 *
 *  1. Network identity (passphrase) and endpoint identity (URL) are kept
 *     separate. A failover changes the active endpoint, not the network.
 *
 *  2. The `onFailover` callback fires once on the healthy→degraded
 *     transition, so the banner appears exactly when the event occurs and
 *     does not require polling `getHealth()`.
 *
 *  3. The wallet connection (publicKey) is never touched during failover.
 *     Recovery is automatic once the primary endpoint's recovery window
 *     elapses — no re-connection prompt is issued.
 *
 *  4. Stale-read risk is surfaced explicitly: when a backup that may lag
 *     behind the primary is active, `banner.staleReadRisk` is true and the
 *     UI should warn the user that account data may be one ledger behind.
 */

import {
  configureEndpointFailover,
  createFailoverFetch,
} from "../../src/network/endpointFailover";
import type { EndpointPool } from "../../src/network/endpointFailover";
import { resolveNetwork } from "../../src/network/resolveNetwork";
import { FailoverBannerController } from "./failoverBanner";
import type { FailoverBannerState } from "./failoverBanner";

// ---------------------------------------------------------------------------
// 1. Resolve network config (network identity stays constant across failovers)
// ---------------------------------------------------------------------------

const networkResult = resolveNetwork("testnet");
if (networkResult.status === "error") {
  throw new Error(`Failed to resolve network: ${networkResult.error.message}`);
}
const { horizonUrl, networkPassphrase } = networkResult.data;

// ---------------------------------------------------------------------------
// 2. Configure endpoint pool with primary + backups and an onFailover hook
// ---------------------------------------------------------------------------

// The banner controller owns all state for the UI notification.
// `onStateChange` receives a plain object — wire it to whatever renders your UI.
const banner = new FailoverBannerController({
  onStateChange: (state: Readonly<FailoverBannerState>) => {
    // Replace this body with your actual UI update logic.
    // Example for vanilla JS:
    //   const el = document.getElementById("endpoint-status");
    //   if (el) {
    //     el.hidden = !state.visible;
    //     el.dataset.severity = state.severity;
    //     el.textContent = state.message;
    //   }
    if (state.visible) {
      console.info(`[${state.severity.toUpperCase()}] ${state.message}`);
      if (state.staleReadRisk) {
        console.warn(
          "Stale-read risk: backup endpoint may lag the primary by one or more ledgers.",
        );
      }
      if (state.recoveryRemainingMs > 0) {
        console.info(
          `Primary re-admitted in ~${Math.round(state.recoveryRemainingMs / 1_000)} s`,
        );
      }
    }
  },
});

// Configure the pool.  Adjust the backup URLs to real Horizon providers.
export const horizonPool: EndpointPool = configureEndpointFailover(
  horizonUrl,
  [
    "https://horizon-testnet-2.stellar.org",  // first backup
    "https://horizon-testnet-3.stellar.org",  // second backup
  ],
  {
    failureThreshold: 2,        // mark unhealthy after 2 consecutive failures
    recoveryIntervalMs: 30_000, // re-admit primary after 30 s
    onFailover: banner.handleFailover,
  },
);

// ---------------------------------------------------------------------------
// 3. Create a failover-aware fetch for use with the Stellar SDK
// ---------------------------------------------------------------------------

/**
 * Drop-in replacement for the global `fetch` used when constructing a Horizon
 * `Server` instance.  Pass it to `new Horizon.Server(horizonUrl, { fetch: failoverFetch })`.
 *
 * The network passphrase (and therefore wallet connection) is unchanged — only
 * the outbound HTTP target is rewritten when the primary is unhealthy.
 */
export const failoverFetch = createFailoverFetch(horizonPool);

// ---------------------------------------------------------------------------
// 4. Recovery detection helper
//
//    EndpointPool.markSuccess doesn't emit an event, so after any successful
//    primary fetch we check whether the primary just recovered and notify the
//    banner controller so it can show a brief "restored" message.
// ---------------------------------------------------------------------------

let primaryWasHealthy = true;

/**
 * Wrap individual Horizon calls with this helper so the banner can clear
 * automatically when the primary comes back.  It is a thin pass-through — it
 * does not change the fetch behaviour.
 *
 * Usage:
 *   const response = await withRecoveryDetection(
 *     () => failoverFetch(`${horizonUrl}/accounts/${publicKey}`)
 *   );
 */
export async function withRecoveryDetection(
  fn: () => Promise<Response>,
): Promise<Response> {
  const response = await fn();

  const primaryHealth = horizonPool.getHealth()[0];
  const primaryIsNowHealthy = primaryHealth?.healthy ?? false;

  if (!primaryWasHealthy && primaryIsNowHealthy) {
    banner.notifyRecovery(horizonPool.primary);
  }
  primaryWasHealthy = primaryIsNowHealthy;

  return response;
}

// ---------------------------------------------------------------------------
// 5. Example wallet-connected request (networkPassphrase is preserved)
// ---------------------------------------------------------------------------

/**
 * Fetch the current account state.  The wallet public key and network
 * passphrase are unaffected by endpoint failover — only the HTTP host changes.
 *
 * @example
 * const account = await fetchAccountSafe("GABC…XYZ");
 * if (account.status === "error") {
 *   // banner already updated; show error inline
 * }
 */
export async function fetchAccountSafe(
  publicKey: string,
): Promise<{ status: "ok"; data: unknown } | { status: "error"; message: string }> {
  try {
    const response = await withRecoveryDetection(() =>
      failoverFetch(`${horizonPool.primary}/accounts/${encodeURIComponent(publicKey)}`),
    );

    if (!response.ok) {
      return { status: "error", message: `Horizon returned HTTP ${response.status}` };
    }

    const data: unknown = await response.json();
    return { status: "ok", data };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { status: "error", message: `All endpoints failed: ${message}` };
  }
}

// Re-export types consumed by callers or tests
export type { FailoverBannerState };
export { networkPassphrase };
