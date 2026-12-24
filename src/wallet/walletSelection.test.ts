/**
 * Tests for wallet selection flow (#354).
 *
 * Covers:
 * - Available adapter: selectable, no reason, no install hint.
 * - Unavailable (not_installed): reason and install hint present, no connect attempt.
 * - Non-browser environment: reason reflects env, no install hint.
 * - selectWallet returns correct result type for available/unavailable.
 * - Keyboard/screen-reader: ARIA props reflect selectable state.
 * - Selection list ordering: available before unavailable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildWalletSelectionList,
  selectWallet,
  getWalletButtonAriaProps,
  getWalletStatusAriaProps,
} from "./walletSelection";
import { WalletType } from "./types";
import type { WalletAdapter } from "./types";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeAdapter(walletType: WalletType, available: boolean): WalletAdapter {
  return {
    walletType,
    isAvailable: vi.fn().mockReturnValue(available),
    connect: vi.fn().mockRejectedValue(new Error("Should not be called")),
    disconnect: vi.fn(),
    signTransaction: vi.fn(),
    getPublicKey: vi.fn(),
  } as unknown as WalletAdapter;
}

// ─── Tests: buildWalletSelectionList ─────────────────────────────────────────

describe("buildWalletSelectionList — browser environment", () => {
  beforeEach(() => {
    // Simulate browser environment
    if (typeof global.window === "undefined") {
      Object.defineProperty(global, "window", { value: {}, writable: true, configurable: true });
    }
    if (typeof global.navigator === "undefined") {
      Object.defineProperty(global, "navigator", { value: {}, writable: true, configurable: true });
    }
  });

  it("marks available adapters as selectable with no unavailableReason", () => {
    const adapter = makeAdapter(WalletType.FREIGHTER, true);
    const list = buildWalletSelectionList([adapter]);

    expect(list).toHaveLength(1);
    expect(list[0].selectable).toBe(true);
    expect(list[0].availability).toBe("available");
    expect(list[0].unavailableReason).toBeNull();
    expect(list[0].installHint).toBeNull();
  });

  it("marks unavailable adapters with a reason and install hint", () => {
    const adapter = makeAdapter(WalletType.FREIGHTER, false);
    const list = buildWalletSelectionList([adapter]);

    expect(list[0].selectable).toBe(false);
    expect(list[0].availability).toBe("not_installed");
    expect(list[0].unavailableReason).toContain("not installed");
    expect(list[0].installHint).not.toBeNull();
    expect(list[0].installHint?.url).toContain("freighter.app");
  });

  it("orders available adapters before unavailable ones", () => {
    const adapters = [
      makeAdapter(WalletType.RABET, false),
      makeAdapter(WalletType.FREIGHTER, true),
      makeAdapter(WalletType.XBULL, false),
    ];
    const list = buildWalletSelectionList(adapters);

    expect(list[0].walletType).toBe(WalletType.FREIGHTER);
    expect(list[0].selectable).toBe(true);
    expect(list[1].selectable).toBe(false);
    expect(list[2].selectable).toBe(false);
  });

  it("includes display names", () => {
    const adapter = makeAdapter(WalletType.XBULL, true);
    const list = buildWalletSelectionList([adapter]);
    expect(list[0].name).toBe("xBull");
  });
});

// ─── Tests: selectWallet ─────────────────────────────────────────────────────

describe("selectWallet — browser environment", () => {
  beforeEach(() => {
    if (typeof global.window === "undefined") {
      Object.defineProperty(global, "window", { value: {}, writable: true, configurable: true });
    }
    if (typeof global.navigator === "undefined") {
      Object.defineProperty(global, "navigator", { value: {}, writable: true, configurable: true });
    }
  });

  it("returns selected:true with the adapter when available", () => {
    const adapter = makeAdapter(WalletType.FREIGHTER, true);
    const result = selectWallet([adapter], WalletType.FREIGHTER);

    expect(result.selected).toBe(true);
    if (!result.selected) return;
    expect(result.adapter).toBe(adapter);
    // connect should NOT have been called
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it("returns selected:false when adapter is not installed — no connect attempt", () => {
    const adapter = makeAdapter(WalletType.FREIGHTER, false);
    const result = selectWallet([adapter], WalletType.FREIGHTER);

    expect(result.selected).toBe(false);
    if (result.selected) return;
    expect(result.availability).toBe("not_installed");
    expect(result.unavailableReason).toBeTruthy();
    expect(result.installHint).not.toBeNull();
    // connect must never be called for unavailable adapters
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it("returns selected:false with install hint when adapter is not registered", () => {
    const result = selectWallet([], WalletType.LOBSTR);

    expect(result.selected).toBe(false);
    if (result.selected) return;
    expect(result.unavailableReason).toContain("No adapter registered");
    expect(result.installHint).not.toBeNull();
  });

  it("returns selected:false with no installHint for WalletConnect (no store URL)", () => {
    const adapter = makeAdapter(WalletType.WALLETCONNECT, false);
    const result = selectWallet([adapter], WalletType.WALLETCONNECT);

    expect(result.selected).toBe(false);
    if (result.selected) return;
    // WalletConnect has no install hint in INSTALL_HINTS
    expect(result.installHint).toBeNull();
  });
});

// ─── Tests: non-browser environment ──────────────────────────────────────────

describe("selectWallet — non-browser environment", () => {
  let savedWindow: unknown;
  let savedNavigator: unknown;

  beforeEach(() => {
    savedWindow = global.window;
    savedNavigator = global.navigator;
    Object.defineProperty(global, "window", {
      value: undefined,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(global, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(global, "window", {
      value: savedWindow,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(global, "navigator", {
      value: savedNavigator,
      writable: true,
      configurable: true,
    });
  });

  it("reports non_browser availability in Node/SSR", () => {
    const adapter = makeAdapter(WalletType.FREIGHTER, false);
    const result = selectWallet([adapter], WalletType.FREIGHTER);

    expect(result.selected).toBe(false);
    if (result.selected) return;
    expect(result.availability).toBe("non_browser");
    expect(result.unavailableReason).toContain("browser environment");
    expect(result.installHint).toBeNull();
  });
});

// ─── Tests: ARIA props ────────────────────────────────────────────────────────

describe("getWalletButtonAriaProps", () => {
  it("returns aria-disabled:false and 'Connect X' label for selectable entry", () => {
    const entry = {
      walletType: WalletType.FREIGHTER,
      name: "Freighter",
      availability: "available" as const,
      selectable: true,
      unavailableReason: null,
      installHint: null,
    };
    const props = getWalletButtonAriaProps(entry);

    expect(props["aria-disabled"]).toBe(false);
    expect(props["aria-label"]).toBe("Connect Freighter");
    expect(props.role).toBe("button");
  });

  it("returns aria-disabled:true and reason in label for unavailable entry", () => {
    const entry = {
      walletType: WalletType.XBULL,
      name: "xBull",
      availability: "not_installed" as const,
      selectable: false,
      unavailableReason: "xBull is not installed.",
      installHint: null,
    };
    const props = getWalletButtonAriaProps(entry);

    expect(props["aria-disabled"]).toBe(true);
    expect(props["aria-label"]).toContain("xBull");
    expect(props["aria-label"]).toContain("not installed");
    expect(props.role).toBe("button");
  });
});

describe("getWalletStatusAriaProps", () => {
  it("returns polite live region attributes", () => {
    const props = getWalletStatusAriaProps();
    expect(props["aria-live"]).toBe("polite");
    expect(props.role).toBe("status");
  });
});
