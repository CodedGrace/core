/**
 * Wallet selection flow for unavailable adapters (#354).
 *
 * Extends the existing adapter detection with per-adapter availability
 * explanations and next-step guidance. The selection model distinguishes:
 *
 *   - available      — adapter is installed and ready to connect.
 *   - not_installed  — extension/app not detected in this browser.
 *   - non_browser    — running outside a browser (e.g. Node.js, SSR).
 *   - restricted     — detected but temporarily unavailable (locked, busy).
 *
 * Selecting an unavailable adapter never triggers a connect attempt and
 * never surfaces a failing prompt. `selectWallet` returns a typed result
 * explaining why the adapter is unavailable.
 *
 * Accessibility: `getWalletSelectionAriaProps` returns ARIA attribute objects
 * for button and status elements so screen-reader users receive the same
 * information as sighted users.
 */

import type { WalletAdapter } from "./types";
import { WalletType } from "./types";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Availability category for a wallet adapter in the current environment.
 *
 * - `available`      — installed and ready to connect.
 * - `not_installed`  — extension or mobile app is not present.
 * - `non_browser`    — not in a browser environment (Node, SSR).
 * - `restricted`     — detected but cannot connect (locked, signing in progress, etc.).
 */
export type WalletAvailabilityStatus =
  | "available"
  | "not_installed"
  | "non_browser"
  | "restricted";

/** Install URL hint for wallets with a known browser extension source. */
export interface WalletInstallHint {
  /** Human-readable label for the install action (e.g. "Install Freighter"). */
  label: string;
  /** URL to the extension store or install page. */
  url: string;
}

/** Per-adapter entry in a wallet selection list. */
export interface WalletSelectionEntry {
  walletType: WalletType;
  /** Display name for the adapter. */
  name: string;
  /** Current availability in this environment. */
  availability: WalletAvailabilityStatus;
  /** True when the adapter can be selected immediately. */
  selectable: boolean;
  /**
   * Human-readable explanation of why the adapter is unavailable.
   * `null` when `availability === "available"`.
   */
  unavailableReason: string | null;
  /**
   * Suggested next step for the user, e.g. a link to install the extension.
   * `null` when `availability === "available"` or no hint is known.
   */
  installHint: WalletInstallHint | null;
}

/** Result of `selectWallet` when an unavailable adapter is chosen. */
export interface WalletSelectionUnavailableResult {
  selected: false;
  walletType: WalletType;
  availability: WalletAvailabilityStatus;
  unavailableReason: string;
  installHint: WalletInstallHint | null;
}

/** Result of `selectWallet` when an available adapter is chosen. */
export interface WalletSelectionAvailableResult {
  selected: true;
  walletType: WalletType;
  adapter: WalletAdapter;
}

export type WalletSelectionResult =
  | WalletSelectionAvailableResult
  | WalletSelectionUnavailableResult;

/** ARIA attributes for a wallet selection button element. */
export interface WalletButtonAriaProps {
  "aria-label": string;
  "aria-disabled": boolean;
  role: "button";
}

/** ARIA attributes for a wallet status/reason element. */
export interface WalletStatusAriaProps {
  "aria-live": "polite";
  role: "status";
}

// ─── Install hints ────────────────────────────────────────────────────────────

const INSTALL_HINTS: Partial<Record<WalletType, WalletInstallHint>> = {
  [WalletType.FREIGHTER]: {
    label: "Install Freighter",
    url: "https://www.freighter.app/",
  },
  [WalletType.XBULL]: {
    label: "Install xBull Wallet",
    url: "https://xbull.app/",
  },
  [WalletType.LOBSTR]: {
    label: "Install Lobstr",
    url: "https://lobstr.co/",
  },
  [WalletType.HANA]: {
    label: "Install Hana Wallet",
    url: "https://hanawallet.io/",
  },
  [WalletType.RABET]: {
    label: "Install Rabet",
    url: "https://rabet.io/",
  },
  [WalletType.ALBEDO]: {
    label: "Open Albedo",
    url: "https://albedo.link/",
  },
};

const ADAPTER_DISPLAY_NAMES: Partial<Record<WalletType, string>> = {
  [WalletType.FREIGHTER]: "Freighter",
  [WalletType.XBULL]: "xBull",
  [WalletType.LOBSTR]: "Lobstr",
  [WalletType.HANA]: "Hana",
  [WalletType.RABET]: "Rabet",
  [WalletType.WALLETCONNECT]: "WalletConnect",
  [WalletType.ALBEDO]: "Albedo",
};

function getDisplayName(walletType: WalletType): string {
  return ADAPTER_DISPLAY_NAMES[walletType] ?? walletType;
}

function isBrowserEnvironment(): boolean {
  return typeof window !== "undefined" && typeof navigator !== "undefined";
}

// ─── Availability classification ──────────────────────────────────────────────

function classifyAvailability(adapter: WalletAdapter): {
  status: WalletAvailabilityStatus;
  reason: string | null;
} {
  if (!isBrowserEnvironment()) {
    return {
      status: "non_browser",
      reason: `${getDisplayName(adapter.walletType)} requires a browser environment and is not available here.`,
    };
  }
  if (adapter.isAvailable()) {
    return { status: "available", reason: null };
  }
  return {
    status: "not_installed",
    reason: `${getDisplayName(adapter.walletType)} is not installed. Install the extension to connect.`,
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Build a wallet selection list from a set of adapters.
 *
 * Each entry carries:
 * - `availability` — a machine-readable status (available, not_installed, non_browser, restricted).
 * - `unavailableReason` — a human-readable explanation when unavailable.
 * - `installHint` — a URL and label for the install page when known.
 * - `selectable` — `true` only when the adapter is available to connect.
 *
 * The list is ordered: available adapters first, then unavailable ones.
 *
 * @example
 * const entries = buildWalletSelectionList([
 *   new FreighterAdapter(),
 *   new XBullAdapter(),
 * ]);
 * for (const entry of entries) {
 *   if (!entry.selectable) {
 *     console.log(entry.name, entry.unavailableReason, entry.installHint?.url);
 *   }
 * }
 */
export function buildWalletSelectionList(
  adapters: WalletAdapter[],
): WalletSelectionEntry[] {
  const available: WalletSelectionEntry[] = [];
  const unavailable: WalletSelectionEntry[] = [];

  for (const adapter of adapters) {
    const { status, reason } = classifyAvailability(adapter);
    const entry: WalletSelectionEntry = {
      walletType: adapter.walletType,
      name: getDisplayName(adapter.walletType),
      availability: status,
      selectable: status === "available",
      unavailableReason: reason,
      installHint: status === "not_installed"
        ? (INSTALL_HINTS[adapter.walletType] ?? null)
        : null,
    };
    if (status === "available") {
      available.push(entry);
    } else {
      unavailable.push(entry);
    }
  }

  return [...available, ...unavailable];
}

/**
 * Attempt to select a wallet from an adapter list.
 *
 * When the adapter is available, returns `{ selected: true, adapter }`.
 * When unavailable, returns `{ selected: false, unavailableReason, installHint }`
 * WITHOUT triggering a connect attempt.
 *
 * @param adapters   - All adapters in the selection list.
 * @param walletType - The wallet the user chose.
 *
 * @example
 * const result = selectWallet(adapters, WalletType.FREIGHTER);
 * if (result.selected) {
 *   await tracker.connect(result.adapter);
 * } else {
 *   showUnavailableMessage(result.unavailableReason, result.installHint);
 * }
 */
export function selectWallet(
  adapters: WalletAdapter[],
  walletType: WalletType,
): WalletSelectionResult {
  const adapter = adapters.find((a) => a.walletType === walletType);

  if (!adapter) {
    return {
      selected: false,
      walletType,
      availability: "not_installed",
      unavailableReason: `No adapter registered for ${walletType}.`,
      installHint: INSTALL_HINTS[walletType] ?? null,
    };
  }

  const { status, reason } = classifyAvailability(adapter);

  if (status === "available") {
    return { selected: true, walletType, adapter };
  }

  return {
    selected: false,
    walletType,
    availability: status,
    unavailableReason: reason ?? `${getDisplayName(walletType)} is not available.`,
    installHint:
      status === "not_installed" ? (INSTALL_HINTS[walletType] ?? null) : null,
  };
}

/**
 * Return ARIA attribute objects for a wallet selection button.
 *
 * Screen-reader users receive the same information as sighted users:
 * the button is announced as disabled with the unavailable reason when the
 * adapter cannot be selected.
 *
 * @example
 * const props = getWalletButtonAriaProps(entry);
 * // <button aria-label="Freighter — not installed" aria-disabled={true} role="button" />
 */
export function getWalletButtonAriaProps(
  entry: WalletSelectionEntry,
): WalletButtonAriaProps {
  const label = entry.selectable
    ? `Connect ${entry.name}`
    : `${entry.name} — ${entry.unavailableReason ?? "unavailable"}`;

  return {
    "aria-label": label,
    "aria-disabled": !entry.selectable,
    role: "button",
  };
}

/**
 * Return ARIA attributes for a live-region status element that announces
 * wallet availability changes to screen readers.
 *
 * @example
 * const statusProps = getWalletStatusAriaProps();
 * // <div aria-live="polite" role="status">{entry.unavailableReason}</div>
 */
export function getWalletStatusAriaProps(): WalletStatusAriaProps {
  return { "aria-live": "polite", role: "status" };
}
