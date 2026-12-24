import { describe, expect, it } from "vitest";
import {
  getWalletPermissionSummary,
  getAllPermissionSummaries,
  type WalletOperationType,
} from "./permissionSummary";
import { WalletType } from "./types";

const ALL_WALLET_TYPES = Object.values(WalletType) as WalletType[];
const ALL_OPERATIONS: WalletOperationType[] = ["connect", "sign", "sign_soroban"];

// ─── Core structure ───────────────────────────────────────────────────────────

describe("getWalletPermissionSummary — structure", () => {
  it("returns the correct walletType and operationType", () => {
    const s = getWalletPermissionSummary(WalletType.FREIGHTER, "connect");
    expect(s.walletType).toBe(WalletType.FREIGHTER);
    expect(s.operationType).toBe("connect");
  });

  it("returns a non-empty title for every operation type", () => {
    for (const op of ALL_OPERATIONS) {
      const s = getWalletPermissionSummary(WalletType.FREIGHTER, op);
      expect(s.title.length).toBeGreaterThan(0);
    }
  });

  it("returns a non-empty description for every operation type", () => {
    for (const op of ALL_OPERATIONS) {
      const s = getWalletPermissionSummary(WalletType.FREIGHTER, op);
      expect(s.description.length).toBeGreaterThan(0);
    }
  });

  it("returns at least one permission item for each wallet + operation", () => {
    for (const wt of ALL_WALLET_TYPES) {
      for (const op of ALL_OPERATIONS) {
        const s = getWalletPermissionSummary(wt, op);
        expect(
          s.permissions.length,
          `${wt}/${op} should have permissions`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it("includes ariaLabel on the summary", () => {
    const s = getWalletPermissionSummary(WalletType.FREIGHTER, "connect");
    expect(s.ariaLabel).toMatch(/Freighter/);
    expect(s.ariaLabel).toMatch(/connect/i);
  });

  it("includes ariaLabel on every permission item", () => {
    for (const op of ALL_OPERATIONS) {
      const s = getWalletPermissionSummary(WalletType.FREIGHTER, op);
      for (const p of s.permissions) {
        expect(p.ariaLabel.length, `ariaLabel missing on item in ${op}`).toBeGreaterThan(0);
      }
    }
  });
});

// ─── connect vs sign distinction ─────────────────────────────────────────────

describe("connect vs sign distinction", () => {
  it("connect description does not imply funds can be moved", () => {
    for (const wt of ALL_WALLET_TYPES) {
      const s = getWalletPermissionSummary(wt, "connect");
      // The description must clarify that connect is read-only.
      expect(s.description).toMatch(/cannot|read|public key/i);
    }
  });

  it("sign description mentions authorisation or approval", () => {
    for (const wt of ALL_WALLET_TYPES) {
      const s = getWalletPermissionSummary(wt, "sign");
      expect(s.description).toMatch(/sign|approv|authoris/i);
    }
  });

  it("sign_soroban description references contract or Soroban", () => {
    for (const wt of ALL_WALLET_TYPES) {
      const s = getWalletPermissionSummary(wt, "sign_soroban");
      expect(s.description).toMatch(/soroban|contract/i);
    }
  });

  it("connect permissions mention public key but not signing", () => {
    const s = getWalletPermissionSummary(WalletType.FREIGHTER, "connect");
    const labels = s.permissions.map((p) => p.label.toLowerCase());
    expect(labels.some((l) => l.includes("public key"))).toBe(true);
    expect(labels.some((l) => l.includes("sign"))).toBe(false);
  });

  it("sign permissions include a signing permission", () => {
    const s = getWalletPermissionSummary(WalletType.FREIGHTER, "sign");
    const hasSign = s.permissions.some((p) => p.label.toLowerCase().includes("sign"));
    expect(hasSign).toBe(true);
  });
});

// ─── SDK cannot override wallet consent ──────────────────────────────────────

describe("SDK cannot override wallet consent", () => {
  it("connect notGranted includes private key disclosure assurance", () => {
    for (const wt of ALL_WALLET_TYPES) {
      const s = getWalletPermissionSummary(wt, "connect");
      const hasPrivateKey = s.notGranted.some((n) => n.toLowerCase().includes("private key"));
      expect(hasPrivateKey, `${wt} connect should disclose private key safety`).toBe(true);
    }
  });

  it("sign notGranted includes private key disclosure assurance", () => {
    for (const wt of ALL_WALLET_TYPES) {
      const s = getWalletPermissionSummary(wt, "sign");
      const hasPrivateKey = s.notGranted.some((n) => n.toLowerCase().includes("private key"));
      expect(hasPrivateKey, `${wt} sign should disclose private key safety`).toBe(true);
    }
  });

  it("connect description does not claim SDK can bypass wallet consent", () => {
    for (const wt of ALL_WALLET_TYPES) {
      const s = getWalletPermissionSummary(wt, "connect");
      // Must not contain phrases implying SDK-level signing override.
      expect(s.description).not.toMatch(/bypass|override|skip.*wallet|without.*wallet/i);
    }
  });
});

// ─── getAllPermissionSummaries ────────────────────────────────────────────────

describe("getAllPermissionSummaries", () => {
  it("returns summaries for all three operation types", () => {
    const all = getAllPermissionSummaries(WalletType.FREIGHTER);
    expect(Object.keys(all)).toEqual(
      expect.arrayContaining(["connect", "sign", "sign_soroban"]),
    );
  });

  it("each summary has the correct operationType", () => {
    const all = getAllPermissionSummaries(WalletType.LOBSTR);
    expect(all.connect.operationType).toBe("connect");
    expect(all.sign.operationType).toBe("sign");
    expect(all.sign_soroban.operationType).toBe("sign_soroban");
  });
});

// ─── WalletConnect-specific ───────────────────────────────────────────────────

describe("WalletConnect specifics", () => {
  it("connect summary mentions QR or pairing", () => {
    const s = getWalletPermissionSummary(WalletType.WALLETCONNECT, "connect");
    const hasQr = s.permissions.some((p) =>
      p.label.toLowerCase().includes("qr") || p.label.toLowerCase().includes("pair"),
    );
    expect(hasQr).toBe(true);
  });

  it("sign summary mentions mobile wallet", () => {
    const s = getWalletPermissionSummary(WalletType.WALLETCONNECT, "sign");
    const hasMobile = s.permissions.some((p) =>
      p.label.toLowerCase().includes("mobile"),
    );
    expect(hasMobile).toBe(true);
  });
});
