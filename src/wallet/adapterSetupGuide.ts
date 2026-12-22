/**
 * Adapter setup guidance for first-run wallet integration.
 *
 * Returns adapter-specific prerequisites, install steps, and next actions
 * so developers can identify missing dependencies before attempting a connect call.
 *
 * None of the functions here request secret material or trigger wallet prompts.
 */

import { WalletType } from "./types";

/** Availability state from the developer's perspective. */
export type AdapterReadiness = "ready" | "unavailable";

/** A single step the developer must complete before connecting. */
export interface SetupStep {
  /** Short label, e.g. "Install peer dependency". */
  label: string;
  /** Concrete action — a shell command, URL, or code snippet. */
  action: string;
}

/** Guidance record for one wallet adapter. */
export interface AdapterSetupGuide {
  /** Wallet this guide applies to. */
  walletType: WalletType;
  /** Human-readable display name. */
  adapterName: string;
  /** Current readiness of the adapter in this environment. */
  readiness: AdapterReadiness;
  /** Steps to complete before the adapter will be `ready`. Empty when already ready. */
  setupSteps: SetupStep[];
  /**
   * Suggested next action for the developer.
   * - When `ready`: call description and an example import path.
   * - When `unavailable`: the first setup step to take.
   */
  nextAction: string;
  /** URL to the wallet's official installation page or documentation. */
  installUrl?: string | undefined;
}

// ─── Per-adapter static metadata ─────────────────────────────────────────────

interface AdapterMeta {
  name: string;
  peerPackage?: string;
  installUrl?: string;
  extensionStoreUrl?: string;
  extraSteps?: SetupStep[];
}

const ADAPTER_META: Record<WalletType, AdapterMeta> = {
  [WalletType.FREIGHTER]: {
    name: "Freighter",
    peerPackage: "@creit.tech/stellar-wallets-kit",
    installUrl: "https://www.freighter.app/",
    extensionStoreUrl:
      "https://chrome.google.com/webstore/detail/freighter/bcacfldlkkdogcmkkibnjlakofdplcbk",
    extraSteps: [
      {
        label: "Initialise StellarWalletsKit with FreighterModule",
        action: `import { StellarWalletsKit, WalletNetwork, FREIGHTER_ID, FreighterModule } from "@creit.tech/stellar-wallets-kit";
const kit = new StellarWalletsKit({ network: WalletNetwork.TESTNET, selectedWalletId: FREIGHTER_ID, modules: [new FreighterModule()] });`,
      },
      {
        label: "Pass the kit instance to FreighterAdapter",
        action: `import { FreighterAdapter } from "sorokit-core/wallet";
const adapter = new FreighterAdapter(kit);`,
      },
    ],
  },
  [WalletType.XBULL]: {
    name: "xBull",
    peerPackage: "@creit.tech/stellar-wallets-kit",
    installUrl: "https://xbull.app/",
    extensionStoreUrl:
      "https://chrome.google.com/webstore/detail/xbull-wallet/omajpeaffjgmlpmhbfdjepdejoemiFi",
    extraSteps: [
      {
        label: "Initialise StellarWalletsKit with xBullModule",
        action: `import { StellarWalletsKit, WalletNetwork, XBULL_ID, xBullModule } from "@creit.tech/stellar-wallets-kit";
const kit = new StellarWalletsKit({ network: WalletNetwork.TESTNET, selectedWalletId: XBULL_ID, modules: [new xBullModule()] });`,
      },
      {
        label: "Pass the kit instance to XBullAdapter",
        action: `import { XBullAdapter } from "sorokit-core/wallet";
const adapter = new XBullAdapter(kit);`,
      },
    ],
  },
  [WalletType.LOBSTR]: {
    name: "Lobstr",
    peerPackage: "@creit.tech/stellar-wallets-kit",
    installUrl: "https://lobstr.co/",
    extraSteps: [
      {
        label: "Initialise StellarWalletsKit with LobstrModule",
        action: `import { StellarWalletsKit, WalletNetwork, LOBSTR_ID, LobstrModule } from "@creit.tech/stellar-wallets-kit";
const kit = new StellarWalletsKit({ network: WalletNetwork.TESTNET, selectedWalletId: LOBSTR_ID, modules: [new LobstrModule()] });`,
      },
      {
        label: "Pass the kit instance to LobstrAdapter",
        action: `import { LobstrAdapter } from "sorokit-core/wallet";
const adapter = new LobstrAdapter(kit);`,
      },
    ],
  },
  [WalletType.HANA]: {
    name: "Hana",
    peerPackage: "@creit.tech/stellar-wallets-kit",
    installUrl: "https://www.hana.finance/",
    extraSteps: [
      {
        label: "Initialise StellarWalletsKit with HanaModule",
        action: `import { StellarWalletsKit, WalletNetwork, HANA_ID, HanaModule } from "@creit.tech/stellar-wallets-kit";
const kit = new StellarWalletsKit({ network: WalletNetwork.TESTNET, selectedWalletId: HANA_ID, modules: [new HanaModule()] });`,
      },
      {
        label: "Pass the kit instance to HanaAdapter",
        action: `import { HanaAdapter } from "sorokit-core/wallet";
const adapter = new HanaAdapter(kit);`,
      },
    ],
  },
  [WalletType.RABET]: {
    name: "Rabet",
    installUrl: "https://rabet.io/",
    extensionStoreUrl:
      "https://chrome.google.com/webstore/detail/rabet/nkbihfbeogaeaoehlefnkodbefgpgknn",
    extraSteps: [
      {
        label: "RabetAdapter uses the window.rabet provider injected by the extension",
        action: `import { RabetAdapter } from "sorokit-core/wallet";
// No kit required — the adapter reads window.rabet automatically.
const adapter = new RabetAdapter();`,
      },
    ],
  },
  [WalletType.WALLETCONNECT]: {
    name: "WalletConnect",
    peerPackage: "@walletconnect/sign-client",
    installUrl: "https://cloud.walletconnect.com/",
    extraSteps: [
      {
        label: "Obtain a WalletConnect project ID",
        action: "Register at https://cloud.walletconnect.com and copy your project ID.",
      },
      {
        label: "Instantiate WalletConnectAdapter with the project ID",
        action: `import { WalletConnectAdapter } from "sorokit-core/wallet";
const adapter = new WalletConnectAdapter({ projectId: "YOUR_PROJECT_ID" });`,
      },
    ],
  },
  [WalletType.ALBEDO]: {
    name: "Albedo",
    peerPackage: "@creit.tech/stellar-wallets-kit",
    installUrl: "https://albedo.link/",
    extraSteps: [
      {
        label: "Initialise StellarWalletsKit with AlbedoModule",
        action: `import { StellarWalletsKit, WalletNetwork, ALBEDO_ID, AlbedoModule } from "@creit.tech/stellar-wallets-kit";
const kit = new StellarWalletsKit({ network: WalletNetwork.TESTNET, selectedWalletId: ALBEDO_ID, modules: [new AlbedoModule()] });`,
      },
      {
        label: "Pass the kit instance to AlbedoAdapter",
        action: `import { AlbedoAdapter } from "sorokit-core/wallet";
const adapter = new AlbedoAdapter(kit);`,
      },
    ],
  },
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Return setup guidance for a specific wallet adapter.
 *
 * The `isAvailableFn` parameter lets callers inject the result of
 * `adapter.isAvailable()` without this module depending on a live adapter
 * instance. That keeps the guide usable before the adapter is instantiated
 * (e.g. during adapter selection in a UI).
 *
 * @param walletType     - Wallet to generate guidance for.
 * @param isAvailableFn  - Function that returns whether the adapter is currently available.
 *
 * @example
 * const guide = getAdapterSetupGuide(WalletType.FREIGHTER, () => adapter.isAvailable());
 * if (guide.readiness === "unavailable") {
 *   console.log("Next step:", guide.nextAction);
 *   for (const step of guide.setupSteps) console.log("-", step.label, "\n ", step.action);
 * }
 */
export function getAdapterSetupGuide(
  walletType: WalletType,
  isAvailableFn: () => boolean,
): AdapterSetupGuide {
  const meta = ADAPTER_META[walletType];
  const available = isAvailableFn();

  if (available) {
    return {
      walletType,
      adapterName: meta.name,
      readiness: "ready",
      setupSteps: [],
      nextAction: `${meta.name} is ready. Call adapter.connect() to request the user's public key.`,
      installUrl: meta.installUrl,
    };
  }

  const steps: SetupStep[] = [];

  // Step 1: install peer dependency (when applicable).
  if (meta.peerPackage) {
    steps.push({
      label: `Install the ${meta.peerPackage} peer dependency`,
      action: `npm install ${meta.peerPackage}`,
    });
  }

  // Step 2: install the browser extension (when applicable).
  if (meta.extensionStoreUrl ?? meta.installUrl) {
    steps.push({
      label: `Install the ${meta.name} browser extension`,
      action: meta.extensionStoreUrl ?? meta.installUrl ?? "",
    });
  }

  // Adapter-specific wiring steps.
  if (meta.extraSteps) {
    steps.push(...meta.extraSteps);
  }

  const nextAction =
    steps.length > 0
      ? steps[0]!.action
      : `Install ${meta.name} and retry.`;

  return {
    walletType,
    adapterName: meta.name,
    readiness: "unavailable",
    setupSteps: steps,
    nextAction,
    installUrl: meta.installUrl,
  };
}

/**
 * Return setup guidance for every wallet type in `walletTypes`.
 *
 * When `walletTypes` is omitted, guidance is returned for all supported wallets.
 *
 * @param isAvailableMap - Map from WalletType to a function returning adapter availability.
 * @param walletTypes    - Subset of wallet types to include. Defaults to all.
 */
export function getAllAdapterSetupGuides(
  isAvailableMap: Partial<Record<WalletType, () => boolean>>,
  walletTypes?: WalletType[],
): AdapterSetupGuide[] {
  const types = walletTypes ?? (Object.values(WalletType) as WalletType[]);
  return types.map((walletType) => {
    const fn = isAvailableMap[walletType] ?? (() => false);
    return getAdapterSetupGuide(walletType, fn);
  });
}
