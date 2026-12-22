/**
 * Tests for the wallet network mismatch detection pattern (#352).
 *
 * Covers:
 * - detectNetworkMismatch: mainnet vs testnet → isMismatch true, message names both networks
 * - detectNetworkMismatch: testnet vs testnet → isMismatch false
 * - detectNetworkMismatch: null wallet → isMismatch false
 * - detectNetworkMismatch: futurenet vs mainnet → isMismatch true, message names both networks
 * - getMismatchRecoverySteps: returns a non-empty array of strings
 * - getMismatchRecoverySteps: no step contains the word "automatically"
 * - getMismatchRecoverySteps: each step is a non-empty string
 * - getMismatchRecoverySteps: returns at least 2 steps
 */
import { describe, it, expect } from "vitest";
import {
  detectNetworkMismatch,
  getMismatchRecoverySteps,
} from "../examples/react-wallet-connect/src/WalletNetworkMismatch";

// ---------------------------------------------------------------------------
// detectNetworkMismatch
// ---------------------------------------------------------------------------

describe("detectNetworkMismatch", () => {
  it("returns isMismatch: true when mainnet wallet meets testnet client", () => {
    const result = detectNetworkMismatch("mainnet", "testnet");
    expect(result.isMismatch).toBe(true);
  });

  it("includes both network names in the mismatch message (mainnet / testnet)", () => {
    const result = detectNetworkMismatch("mainnet", "testnet");
    expect(result.message).toContain("mainnet");
    expect(result.message).toContain("testnet");
  });

  it("returns isMismatch: false when both networks are testnet", () => {
    const result = detectNetworkMismatch("testnet", "testnet");
    expect(result.isMismatch).toBe(false);
  });

  it("returns an empty message when both networks match", () => {
    const result = detectNetworkMismatch("testnet", "testnet");
    expect(result.message).toBe("");
  });

  it("returns isMismatch: false when walletNetwork is null", () => {
    const result = detectNetworkMismatch(null, "testnet");
    expect(result.isMismatch).toBe(false);
  });

  it("returns isMismatch: true when futurenet wallet meets mainnet client", () => {
    const result = detectNetworkMismatch("futurenet", "mainnet");
    expect(result.isMismatch).toBe(true);
  });

  it("includes both network names in the mismatch message (futurenet / mainnet)", () => {
    const result = detectNetworkMismatch("futurenet", "mainnet");
    expect(result.message).toContain("futurenet");
    expect(result.message).toContain("mainnet");
  });

  it("reflects walletNetwork and clientNetwork in the returned object", () => {
    const result = detectNetworkMismatch("mainnet", "testnet");
    expect(result.walletNetwork).toBe("mainnet");
    expect(result.clientNetwork).toBe("testnet");
  });
});

// ---------------------------------------------------------------------------
// getMismatchRecoverySteps
// ---------------------------------------------------------------------------

describe("getMismatchRecoverySteps", () => {
  it("returns a non-empty array for mainnet → testnet mismatch", () => {
    const steps = getMismatchRecoverySteps("mainnet", "testnet");
    expect(steps.length).toBeGreaterThan(0);
  });

  it("returns at least 2 steps", () => {
    const steps = getMismatchRecoverySteps("mainnet", "testnet");
    expect(steps.length).toBeGreaterThanOrEqual(2);
  });

  it("every step is a non-empty string", () => {
    const steps = getMismatchRecoverySteps("mainnet", "testnet");
    for (const step of steps) {
      expect(typeof step).toBe("string");
      expect(step.trim().length).toBeGreaterThan(0);
    }
  });

  it("no step contains the word 'automatically' (steps must require user action)", () => {
    const steps = getMismatchRecoverySteps("mainnet", "testnet");
    for (const step of steps) {
      expect(step.toLowerCase()).not.toContain("automatically");
    }
  });

  it("no step contains 'automatically' for futurenet → mainnet either", () => {
    const steps = getMismatchRecoverySteps("futurenet", "mainnet");
    for (const step of steps) {
      expect(step.toLowerCase()).not.toContain("automatically");
    }
  });
});
