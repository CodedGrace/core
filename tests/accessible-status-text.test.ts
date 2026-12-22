/**
 * Tests for the AccessibleStatusText module (issue #351).
 *
 * These tests verify the STATUS_ICONS constant that drives color-free status
 * communication across SDK examples and the devtools extension.
 */

import { describe, it, expect } from "vitest";
import { STATUS_ICONS } from "../examples/react-wallet-connect/src/AccessibleStatusText";

const EXPECTED_STATUSES = [
  "connected",
  "connecting",
  "disconnected",
  "failed",
  "error",
  "pending",
  "confirmed",
] as const;

describe("STATUS_ICONS", () => {
  it("has entries for all 7 required statuses", () => {
    for (const status of EXPECTED_STATUSES) {
      expect(STATUS_ICONS).toHaveProperty(status);
    }
  });

  it("every entry has both icon and label properties", () => {
    for (const status of EXPECTED_STATUSES) {
      const entry = STATUS_ICONS[status];
      expect(entry).toHaveProperty("icon");
      expect(entry).toHaveProperty("label");
    }
  });

  it('STATUS_ICONS["connected"].label equals "Connected"', () => {
    expect(STATUS_ICONS["connected"].label).toBe("Connected");
  });

  it('STATUS_ICONS["failed"].icon equals "✗"', () => {
    expect(STATUS_ICONS["failed"].icon).toBe("✗");
  });

  it('STATUS_ICONS["confirmed"].icon equals "✓"', () => {
    expect(STATUS_ICONS["confirmed"].icon).toBe("✓");
  });

  it("none of the labels are empty strings", () => {
    for (const status of EXPECTED_STATUSES) {
      expect(STATUS_ICONS[status].label.length).toBeGreaterThan(0);
    }
  });
});
