/**
 * Wallet permission summaries for connection and signing operations.
 *
 * Returns concise, accurate descriptions of what a connect or sign action
 * will do so users can understand it before approving in their wallet.
 *
 * Rules:
 * - Summaries distinguish connection (read-only public key) from signing
 *   (authorising on-chain value transfer or contract execution).
 * - The SDK does not override wallet consent — summaries are informational
 *   text, not capability claims.
 * - No secret material is requested or mentioned.
 * - Every public function returns a typed, non-throwing result with
 *   accessible aria-label text.
 */

import { WalletType } from "./types";

// ─── Types ────────────────────────────────────────────────────────────────────

/** The category of wallet interaction being described. */
export type WalletOperationType = "connect" | "sign" | "sign_soroban";

/** A single permission or disclosure item. */
export interface PermissionItem {
  /** Short description of what will be shared or authorised. */
  label: string;
  /** Whether this item is optional (not required for the operation to succeed). */
  optional: boolean;
  /** aria-label for screen readers — same as label by default. */
  ariaLabel: string;
}

/** Full permission summary for a specific wallet + operation combination. */
export interface WalletPermissionSummary {
  walletType: WalletType;
  operationType: WalletOperationType;
  /** Human-readable title shown above the permission list. */
  title: string;
  /**
   * One-sentence explanation of what the user is approving.
   * Does not imply the SDK can bypass or override wallet consent.
   */
  description: string;
  /** Ordered list of permissions or disclosures this operation requests. */
  permissions: PermissionItem[];
  /**
   * What will NOT happen — negative disclosures that reduce user anxiety.
   * e.g. "Your private key is never shared."
   */
  notGranted: string[];
  /** aria-label for the containing summary element. */
  ariaLabel: string;
}

// ─── Static permission definitions ───────────────────────────────────────────

function item(label: string, optional = false): PermissionItem {
  return { label, optional, ariaLabel: label };
}

const CONNECT_NOT_GRANTED = [
  "Your private key is never shared.",
  "The app cannot sign transactions without a separate approval.",
  "You can disconnect at any time from your wallet settings.",
];

const SIGN_NOT_GRANTED = [
  "Your private key is never shared.",
  "The app cannot initiate additional transactions without a new approval.",
];

type PermissionDefs = {
  connect: PermissionItem[];
  sign: PermissionItem[];
  sign_soroban: PermissionItem[];
};

const WALLET_PERMISSIONS: Record<WalletType, PermissionDefs> = {
  [WalletType.FREIGHTER]: {
    connect: [
      item("Read your Stellar public key (address)"),
      item("Identify the active account in Freighter"),
    ],
    sign: [
      item("Read your Stellar public key"),
      item("Sign a Stellar transaction with your Freighter key"),
      item("Authorise the XDR payload shown in the wallet prompt"),
    ],
    sign_soroban: [
      item("Read your Stellar public key"),
      item("Sign a Soroban contract invocation transaction"),
      item("Authorise the contract call and fee shown in the wallet prompt"),
      item("Optionally simulate the contract before signing", true),
    ],
  },
  [WalletType.XBULL]: {
    connect: [
      item("Read your Stellar public key (address)"),
      item("Identify the active account in xBull"),
    ],
    sign: [
      item("Read your Stellar public key"),
      item("Sign a Stellar transaction with your xBull key"),
      item("Authorise the XDR payload shown in the wallet prompt"),
    ],
    sign_soroban: [
      item("Read your Stellar public key"),
      item("Sign a Soroban contract invocation transaction"),
      item("Authorise the contract call and fee shown in the wallet prompt"),
    ],
  },
  [WalletType.LOBSTR]: {
    connect: [
      item("Read your Stellar public key (address)"),
      item("Identify the active account in Lobstr"),
    ],
    sign: [
      item("Read your Stellar public key"),
      item("Sign a Stellar transaction with your Lobstr key"),
      item("Authorise the XDR payload shown in the wallet prompt"),
    ],
    sign_soroban: [
      item("Read your Stellar public key"),
      item("Sign a Soroban contract invocation transaction"),
      item("Authorise the contract call and fee shown in the wallet prompt"),
    ],
  },
  [WalletType.HANA]: {
    connect: [
      item("Read your Stellar public key (address)"),
      item("Identify the active account in Hana"),
    ],
    sign: [
      item("Read your Stellar public key"),
      item("Sign a Stellar transaction with your Hana key"),
      item("Authorise the XDR payload shown in the wallet prompt"),
    ],
    sign_soroban: [
      item("Read your Stellar public key"),
      item("Sign a Soroban contract invocation transaction"),
      item("Authorise the contract call and fee shown in the wallet prompt"),
    ],
  },
  [WalletType.RABET]: {
    connect: [
      item("Read your Stellar public key (address)"),
      item("Identify the active account in Rabet"),
    ],
    sign: [
      item("Read your Stellar public key"),
      item("Sign a Stellar transaction with your Rabet key"),
      item("Authorise the XDR payload shown in the wallet prompt"),
    ],
    sign_soroban: [
      item("Read your Stellar public key"),
      item("Sign a Soroban contract invocation transaction"),
      item("Authorise the contract call and fee shown in the wallet prompt"),
    ],
  },
  [WalletType.WALLETCONNECT]: {
    connect: [
      item("Pair with your mobile wallet via a QR code or deep link"),
      item("Read your Stellar public key from the paired session"),
      item("Establish an end-to-end encrypted session with WalletConnect relay"),
    ],
    sign: [
      item("Read your Stellar public key from the active session"),
      item("Send the transaction XDR to your mobile wallet for signing"),
      item("Authorise the XDR payload shown in your mobile wallet"),
    ],
    sign_soroban: [
      item("Read your Stellar public key from the active session"),
      item("Send the Soroban transaction XDR to your mobile wallet"),
      item("Authorise the contract call and fee shown in your mobile wallet"),
    ],
  },
  [WalletType.ALBEDO]: {
    connect: [
      item("Read your Stellar public key (address)"),
      item("Open the Albedo web consent window"),
    ],
    sign: [
      item("Read your Stellar public key"),
      item("Open the Albedo consent window to sign the transaction"),
      item("Authorise the XDR payload shown in Albedo"),
    ],
    sign_soroban: [
      item("Read your Stellar public key"),
      item("Open the Albedo consent window to sign the Soroban transaction"),
      item("Authorise the contract call and fee shown in Albedo"),
    ],
  },
};

const OPERATION_TITLES: Record<WalletOperationType, string> = {
  connect: "Connect wallet",
  sign: "Sign transaction",
  sign_soroban: "Sign Soroban contract transaction",
};

const OPERATION_DESCRIPTIONS: Record<WalletOperationType, (name: string) => string> = {
  connect: (name) =>
    `${name} will read your Stellar public key so the app can display your account. The app cannot move funds or sign anything without a separate approval.`,
  sign: (name) =>
    `${name} will ask you to sign a Stellar transaction. Review the details in your wallet before approving — your approval authorises the on-chain action.`,
  sign_soroban: (name) =>
    `${name} will ask you to sign a Soroban smart-contract transaction. Review the contract address, function, and fee in your wallet before approving.`,
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Return a permission summary for the given wallet + operation combination.
 *
 * @param walletType     - Which wallet adapter is being used.
 * @param operationType  - `'connect'` for read-only key access, `'sign'` for
 *                         Stellar transactions, `'sign_soroban'` for contract calls.
 *
 * @example
 * const summary = getWalletPermissionSummary(WalletType.FREIGHTER, "connect");
 * console.log(summary.description);
 * for (const p of summary.permissions) console.log("-", p.label);
 */
export function getWalletPermissionSummary(
  walletType: WalletType,
  operationType: WalletOperationType,
): WalletPermissionSummary {
  const defs = WALLET_PERMISSIONS[walletType];
  const permissions = defs[operationType];
  const adapterName = ADAPTER_DISPLAY_NAMES[walletType];
  const title = OPERATION_TITLES[operationType];
  const description = OPERATION_DESCRIPTIONS[operationType](adapterName);
  const notGranted =
    operationType === "connect" ? CONNECT_NOT_GRANTED : SIGN_NOT_GRANTED;
  const ariaLabel = `${adapterName} ${title} permission summary`;

  return {
    walletType,
    operationType,
    title,
    description,
    permissions,
    notGranted,
    ariaLabel,
  };
}

/**
 * Return permission summaries for all three operation types for a given wallet.
 * Useful for rendering a full permissions reference in documentation or devtools.
 */
export function getAllPermissionSummaries(
  walletType: WalletType,
): Record<WalletOperationType, WalletPermissionSummary> {
  return {
    connect: getWalletPermissionSummary(walletType, "connect"),
    sign: getWalletPermissionSummary(walletType, "sign"),
    sign_soroban: getWalletPermissionSummary(walletType, "sign_soroban"),
  };
}

const ADAPTER_DISPLAY_NAMES: Record<WalletType, string> = {
  [WalletType.FREIGHTER]: "Freighter",
  [WalletType.XBULL]: "xBull",
  [WalletType.LOBSTR]: "Lobstr",
  [WalletType.HANA]: "Hana",
  [WalletType.RABET]: "Rabet",
  [WalletType.WALLETCONNECT]: "WalletConnect",
  [WalletType.ALBEDO]: "Albedo",
};
