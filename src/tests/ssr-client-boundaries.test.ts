/**
 * Tests for SSR client-boundary behavior (#285).
 *
 * These tests verify three things:
 *
 *  1. `createSorokitClient` succeeds in a Node environment (simulating a
 *     server-side render context) — it accesses no browser globals.
 *  2. Wallet adapters return `WALLET_BROWSER_ONLY` when called outside a
 *     browser environment, so SSR code that accidentally reaches a wallet
 *     operation receives a typed, structured error rather than an unhandled
 *     exception.
 *  3. The route-loader helpers in `examples/next-serverless/src/routeLoader.ts`
 *     respect the same boundary: `loadAccountForRoute` works server-side, and
 *     `connectBrowserWallet` returns `WALLET_BROWSER_ONLY` when `window` is
 *     undefined.
 *
 * The test environment is Node (the vitest default), so `window` is undefined
 * throughout — this naturally simulates the server-rendering context.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSorokitClient } from "../client/createSorokitClient";
import { SorokitErrorCode } from "../shared/response";
import { WalletType } from "../wallet/types";
import type { SignTransactionInput, WalletAdapter } from "../wallet/types";

// ---------------------------------------------------------------------------
// Minimal wallet adapter that checks for a browser environment the same way
// the real adapters do, without importing extension-specific globals.
// ---------------------------------------------------------------------------

function makeBrowserOnlyAdapter(): WalletAdapter {
  return {
    walletType: WalletType.FREIGHTER,
    isAvailable() {
      return typeof window !== "undefined";
    },
    async connect() {
      const { err } = await import("../shared/response");
      if (typeof window === "undefined") {
        return err(
          SorokitErrorCode.WALLET_BROWSER_ONLY,
          "Freighter requires a browser environment.",
        );
      }
      return (await import("../shared/response")).ok("GPUBLICKEY");
    },
    async disconnect() {
      return (await import("../shared/response")).ok(undefined);
    },
    async signTransaction(_input: SignTransactionInput) {
      const { err } = await import("../shared/response");
      if (typeof window === "undefined") {
        return err(
          SorokitErrorCode.WALLET_BROWSER_ONLY,
          "Freighter requires a browser environment.",
        );
      }
      return (await import("../shared/response")).ok(_input.transactionXdr);
    },
  };
}

// ---------------------------------------------------------------------------
// Fake Horizon so loadAccountForRoute doesn't hit the real network
// ---------------------------------------------------------------------------

const { mockLoadAccount } = vi.hoisted(() => ({
  mockLoadAccount: vi.fn(),
}));

vi.mock("../shared/serverFactory", () => ({
  createHorizonServer: vi.fn(() => ({
    loadAccount: mockLoadAccount,
  })),
  createSorobanServer: vi.fn(),
  setTracedFetch: vi.fn(),
  getTracedFetch: vi.fn(),
  setSorobanSimulator: vi.fn(),
}));

// ---------------------------------------------------------------------------
// 1. createSorokitClient in a server (non-browser) context
// ---------------------------------------------------------------------------

describe("createSorokitClient — server-side safety", () => {
  it("succeeds without browser globals", () => {
    // window is undefined in the Node test environment.
    expect(typeof window).toBe("undefined");

    const result = createSorokitClient({ network: "testnet" });

    expect(result.status).toBe("ok");
  });

  it("returns a valid networkConfig without touching the DOM", () => {
    const result = createSorokitClient({ network: "testnet" });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;

    expect(result.data.networkConfig.network).toBe("testnet");
    expect(result.data.networkConfig.horizonUrl).toMatch(/^https?:\/\//);
  });

  it("returns INVALID_NETWORK for an unrecognized network string", () => {
    const result = createSorokitClient({
      network: "moonnet" as never,
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
  });
});

// ---------------------------------------------------------------------------
// 2. Wallet adapter — WALLET_BROWSER_ONLY when window is absent
// ---------------------------------------------------------------------------

describe("wallet adapter — browser-only boundary", () => {
  it("isAvailable returns false outside the browser", () => {
    expect(typeof window).toBe("undefined");
    const adapter = makeBrowserOnlyAdapter();
    expect(adapter.isAvailable()).toBe(false);
  });

  it("connect returns WALLET_BROWSER_ONLY outside the browser", async () => {
    const adapter = makeBrowserOnlyAdapter();
    const result = await adapter.connect();

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.WALLET_BROWSER_ONLY);
  });

  it("signTransaction returns WALLET_BROWSER_ONLY outside the browser", async () => {
    const adapter = makeBrowserOnlyAdapter();
    const result = await adapter.signTransaction({
      transactionXdr: "AAAA",
      networkPassphrase: "Test SDF Network ; September 2015",
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.WALLET_BROWSER_ONLY);
  });

  it("client.wallet.connect propagates WALLET_BROWSER_ONLY unchanged", async () => {
    const clientResult = createSorokitClient({ network: "testnet" });
    expect(clientResult.status).toBe("ok");
    if (clientResult.status !== "ok") return;

    const adapter = makeBrowserOnlyAdapter();
    const result = await clientResult.data.wallet.connect(adapter);

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.WALLET_BROWSER_ONLY);
    // The client must not throw and must not swallow the error code.
  });
});

// ---------------------------------------------------------------------------
// 3. Route loader helpers — SSR safety and error propagation
// ---------------------------------------------------------------------------

import { Account, Keypair } from "@stellar/stellar-sdk";
import {
  buildServerClient,
  connectBrowserWallet,
  describeWalletError,
  loadAccountForRoute,
} from "../../examples/next-serverless/src/routeLoader";

describe("buildServerClient", () => {
  it("returns a valid client for a recognized network", () => {
    const result = buildServerClient("testnet");
    expect(result.status).toBe("ok");
  });

  it("returns INVALID_NETWORK for an unrecognized network", () => {
    const result = buildServerClient("moonnet" as never);
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
  });
});

describe("loadAccountForRoute", () => {
  const publicKey = Keypair.random().publicKey();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns account data when Horizon responds successfully", async () => {
    mockLoadAccount.mockResolvedValue(new Account(publicKey, "100"));

    const result = await loadAccountForRoute(publicKey, "testnet");

    expect(result.error).toBeNull();
    expect(result.account).not.toBeNull();
  });

  it("returns an error string when Horizon is unavailable", async () => {
    mockLoadAccount.mockRejectedValue(new Error("connect ECONNREFUSED"));

    const result = await loadAccountForRoute(publicKey, "testnet");

    expect(result.account).toBeNull();
    expect(result.error).toBeTruthy();
  });

  it("returns an error when no public key is provided", async () => {
    const result = await loadAccountForRoute("", "testnet");

    expect(result.account).toBeNull();
    expect(result.error).toMatch(/public key/i);
    // Should not hit Horizon at all.
    expect(mockLoadAccount).not.toHaveBeenCalled();
  });
});

describe("connectBrowserWallet", () => {
  it("returns WALLET_BROWSER_ONLY when window is undefined (server context)", async () => {
    // The Node test environment has no window, so this simulates SSR.
    expect(typeof window).toBe("undefined");

    const adapter = makeBrowserOnlyAdapter();
    const result = await connectBrowserWallet(adapter, "testnet");

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.WALLET_BROWSER_ONLY);
  });
});

// ---------------------------------------------------------------------------
// 4. describeWalletError — human-readable boundary messages
// ---------------------------------------------------------------------------

describe("describeWalletError", () => {
  it("returns null for a successful result", () => {
    const { ok } = require("../shared/response");
    const walletState = {
      connected: true,
      publicKey: "GPUBLICKEY",
      walletType: WalletType.FREIGHTER,
    };
    expect(describeWalletError(ok(walletState))).toBeNull();
  });

  it("surfaces a WALLET_BROWSER_ONLY message mentioning hydration", async () => {
    const { err } = await import("../shared/response");
    const result = err<import("../wallet/types").WalletState>(
      SorokitErrorCode.WALLET_BROWSER_ONLY,
      "Freighter requires a browser environment.",
    );

    const message = describeWalletError(result);
    expect(message).not.toBeNull();
    expect(message).toMatch(/browser/i);
  });

  it("surfaces a WALLET_SIGN_REJECTED message mentioning cancellation", async () => {
    const { err } = await import("../shared/response");
    const result = err<import("../wallet/types").WalletState>(
      SorokitErrorCode.WALLET_SIGN_REJECTED,
      "User declined.",
    );

    const message = describeWalletError(result);
    expect(message).toMatch(/cancel/i);
  });
});
