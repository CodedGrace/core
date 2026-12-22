import { describe, expect, it } from "vitest";
import {
  getAdapterSetupGuide,
  getAllAdapterSetupGuides,
} from "./adapterSetupGuide";
import { WalletType } from "./types";

// ─── getAdapterSetupGuide ─────────────────────────────────────────────────────

describe("getAdapterSetupGuide — available adapter", () => {
  it("returns readiness=ready and empty setupSteps", () => {
    const guide = getAdapterSetupGuide(WalletType.FREIGHTER, () => true);
    expect(guide.readiness).toBe("ready");
    expect(guide.setupSteps).toHaveLength(0);
    expect(guide.walletType).toBe(WalletType.FREIGHTER);
    expect(guide.adapterName).toBe("Freighter");
  });

  it("includes a connect call hint in nextAction when ready", () => {
    const guide = getAdapterSetupGuide(WalletType.FREIGHTER, () => true);
    expect(guide.nextAction).toMatch(/connect/i);
  });
});

describe("getAdapterSetupGuide — unavailable adapter", () => {
  it("returns readiness=unavailable", () => {
    const guide = getAdapterSetupGuide(WalletType.FREIGHTER, () => false);
    expect(guide.readiness).toBe("unavailable");
  });

  it("includes a peer-dependency install step for SWK-based adapters", () => {
    for (const walletType of [
      WalletType.FREIGHTER,
      WalletType.XBULL,
      WalletType.LOBSTR,
      WalletType.HANA,
      WalletType.ALBEDO,
    ]) {
      const guide = getAdapterSetupGuide(walletType, () => false);
      const peerStep = guide.setupSteps.find((s) =>
        s.action.includes("@creit.tech/stellar-wallets-kit"),
      );
      expect(peerStep, `${walletType} should include SWK peer step`).toBeDefined();
    }
  });

  it("includes WalletConnect peer-dependency install step for WalletConnect", () => {
    const guide = getAdapterSetupGuide(WalletType.WALLETCONNECT, () => false);
    const peerStep = guide.setupSteps.find((s) =>
      s.action.includes("@walletconnect/sign-client"),
    );
    expect(peerStep).toBeDefined();
  });

  it("Rabet does not include an npm peer step (uses injected provider)", () => {
    const guide = getAdapterSetupGuide(WalletType.RABET, () => false);
    const npmStep = guide.setupSteps.find((s) => s.action.startsWith("npm install"));
    expect(npmStep).toBeUndefined();
  });

  it("includes at least one wiring step specific to the adapter", () => {
    const guide = getAdapterSetupGuide(WalletType.FREIGHTER, () => false);
    const wiringStep = guide.setupSteps.find((s) =>
      s.action.includes("FreighterAdapter"),
    );
    expect(wiringStep).toBeDefined();
  });

  it("nextAction matches the first setup step action", () => {
    const guide = getAdapterSetupGuide(WalletType.FREIGHTER, () => false);
    expect(guide.nextAction).toBe(guide.setupSteps[0].action);
  });

  it("includes installUrl for all unavailable adapters", () => {
    for (const walletType of Object.values(WalletType) as WalletType[]) {
      const guide = getAdapterSetupGuide(walletType, () => false);
      expect(guide.installUrl, `${walletType} should have an installUrl`).toBeTruthy();
    }
  });

  it("WalletConnect guide mentions project ID requirement", () => {
    const guide = getAdapterSetupGuide(WalletType.WALLETCONNECT, () => false);
    const hasProjectStep = guide.setupSteps.some((s) =>
      s.label.toLowerCase().includes("project") ||
      s.action.toLowerCase().includes("project"),
    );
    expect(hasProjectStep).toBe(true);
  });
});

// ─── getAllAdapterSetupGuides ──────────────────────────────────────────────────

describe("getAllAdapterSetupGuides", () => {
  it("returns one guide per wallet type when no subset is given", () => {
    const availableMap = {} as Record<WalletType, () => boolean>;
    const guides = getAllAdapterSetupGuides(availableMap);
    const walletCount = Object.values(WalletType).length;
    expect(guides).toHaveLength(walletCount);
  });

  it("returns only the requested subset", () => {
    const guides = getAllAdapterSetupGuides(
      { [WalletType.FREIGHTER]: () => false, [WalletType.XBULL]: () => true },
      [WalletType.FREIGHTER, WalletType.XBULL],
    );
    expect(guides).toHaveLength(2);
  });

  it("marks adapter as ready when isAvailableMap returns true", () => {
    const guides = getAllAdapterSetupGuides(
      { [WalletType.LOBSTR]: () => true },
      [WalletType.LOBSTR],
    );
    expect(guides[0].readiness).toBe("ready");
  });

  it("falls back to unavailable when walletType is absent from the map", () => {
    const guides = getAllAdapterSetupGuides({}, [WalletType.RABET]);
    expect(guides[0].readiness).toBe("unavailable");
  });
});
