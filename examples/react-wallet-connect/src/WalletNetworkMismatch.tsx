/**
 * WalletNetworkMismatch — detects and surfaces a network mismatch between
 * the connected wallet and the SDK client configuration.
 *
 * When a user connects a wallet configured for mainnet while the SDK client
 * is pointed at testnet (or any other combination), every transaction
 * simulation and submission will fail with confusing errors. This module
 * exposes a pure detection function and a React warning component so
 * applications can catch the problem before the user tries to transact.
 *
 * Requirements addressed (issue #352):
 *   - Detects wallet/client network divergence without side-effects
 *   - Renders an accessible, dismissible warning that names both networks
 *   - Provides recovery steps that require explicit user action
 *   - Never automatically switches the wallet or client network
 */

import React from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WalletNetworkMismatchProps {
  /** Network reported by the connected wallet (null when no wallet is connected). */
  walletNetwork: string | null;
  /** Network the SDK client was initialised with. */
  clientNetwork: string;
  /** Optional callback fired when the user dismisses the warning. */
  onDismiss?: () => void;
}

export interface NetworkMismatchInfo {
  walletNetwork: string;
  clientNetwork: string;
  isMismatch: boolean;
  /** Human-readable explanation, empty when there is no mismatch. */
  message: string;
}

// ---------------------------------------------------------------------------
// Pure detection logic
// ---------------------------------------------------------------------------

/**
 * Compares `walletNetwork` and `clientNetwork` and returns a plain object
 * describing whether a mismatch exists.
 *
 * Returns `isMismatch: false` with an empty message when:
 * - `walletNetwork` is null (no wallet connected yet), or
 * - both values are equal (case-insensitive).
 *
 * @example
 * const info = detectNetworkMismatch("mainnet", "testnet");
 * // { isMismatch: true, message: "Wallet is on mainnet …" }
 */
export function detectNetworkMismatch(
  walletNetwork: string | null,
  clientNetwork: string
): NetworkMismatchInfo {
  if (walletNetwork === null) {
    return {
      walletNetwork: "",
      clientNetwork,
      isMismatch: false,
      message: "",
    };
  }

  const normalizedWallet = walletNetwork.toLowerCase().trim();
  const normalizedClient = clientNetwork.toLowerCase().trim();

  if (normalizedWallet === normalizedClient) {
    return {
      walletNetwork,
      clientNetwork,
      isMismatch: false,
      message: "",
    };
  }

  return {
    walletNetwork,
    clientNetwork,
    isMismatch: true,
    message:
      `Wallet is on ${walletNetwork} but the SDK client is configured for ` +
      `${clientNetwork}. Transactions will fail until the networks match.`,
  };
}

/**
 * Returns an ordered list of recovery steps the user can take to resolve
 * a wallet/client network mismatch.
 *
 * All steps require explicit user action — none of them switch the network
 * automatically.
 */
export function getMismatchRecoverySteps(
  walletNetwork: string,
  clientNetwork: string
): string[] {
  return [
    `Switch your wallet's active network from ${walletNetwork} to ${clientNetwork} in your wallet's settings, then reconnect.`,
    `Alternatively, reinitialize the SDK client with network: "${walletNetwork}" to match your wallet's current network.`,
    `Disconnect your wallet, verify both the wallet and the application are set to the same network, then reconnect.`,
  ];
}

// ---------------------------------------------------------------------------
// WalletNetworkMismatchWarning component
// ---------------------------------------------------------------------------

/**
 * Renders an accessible warning box when the wallet's network differs from
 * the SDK client's configured network. Renders nothing when the networks
 * match or when no wallet is connected.
 *
 * The container uses `aria-live="assertive"` and `role="alert"` so screen
 * readers announce the warning immediately when it appears. If `onDismiss`
 * is provided, a dismiss button is rendered — but no control is provided to
 * switch the network automatically.
 *
 * @see NetworkBadge for displaying the current active network.
 *
 * @example
 * <WalletNetworkMismatchWarning
 *   walletNetwork={connectedWallet?.network ?? null}
 *   clientNetwork="testnet"
 *   onDismiss={() => setDismissed(true)}
 * />
 */
export function WalletNetworkMismatchWarning({
  walletNetwork,
  clientNetwork,
  onDismiss,
}: WalletNetworkMismatchProps) {
  const info = detectNetworkMismatch(walletNetwork, clientNetwork);

  if (!info.isMismatch) {
    return null;
  }

  const steps = getMismatchRecoverySteps(info.walletNetwork, clientNetwork);

  return (
    <div
      role="alert"
      aria-live="assertive"
      style={{
        padding: "1rem",
        border: "2px solid #dc3545",
        borderRadius: 6,
        background: "#fff5f5",
        color: "#6b1a1a",
        marginBottom: "1rem",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <strong style={{ fontSize: "1em" }}>Network mismatch</strong>
        {onDismiss && (
          <button
            type="button"
            aria-label="Dismiss network mismatch warning"
            onClick={onDismiss}
            style={{
              background: "transparent",
              border: "1px solid currentColor",
              borderRadius: 4,
              cursor: "pointer",
              padding: "0.1rem 0.5rem",
              color: "inherit",
              fontSize: "0.85em",
              flexShrink: 0,
            }}
          >
            Dismiss
          </button>
        )}
      </div>

      <p style={{ margin: "0.5rem 0 0.75rem" }}>{info.message}</p>

      <p style={{ margin: "0 0 0.4rem", fontWeight: 600 }}>
        Steps to resolve:
      </p>
      <ol style={{ margin: 0, paddingLeft: "1.4rem" }}>
        {steps.map((step, i) => (
          <li key={i} style={{ marginBottom: "0.3rem" }}>
            {step}
          </li>
        ))}
      </ol>
    </div>
  );
}
