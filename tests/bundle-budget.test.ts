/**
 * Unit tests for bundle-size budget utilities (#302).
 *
 * These tests cover the pure logic in scripts/bundle-size-utils.mjs:
 * gzip size calculation, budget comparison, delta calculation, and report
 * building.  They do NOT invoke the CLI script or require a built dist/.
 */

import { describe, it, expect } from "vitest";
import { gzipSync } from "node:zlib";

// Import the shared utility functions.
// Vitest resolves .mjs imports from TypeScript via the Node ESM loader.
import {
  gzipSize,
  checkBudget,
  calcDelta,
  buildReport,
} from "../scripts/bundle-size-utils.mjs";

// ── gzipSize ─────────────────────────────────────────────────────────────────

describe("gzipSize", () => {
  it("returns the correct gzip-level-9 byte count for a known string", () => {
    const input = "hello world";
    const expected = gzipSync(Buffer.from(input, "utf8"), { level: 9 }).length;
    expect(gzipSize(input)).toBe(expected);
  });

  it("accepts a Buffer as input", () => {
    const buf = Buffer.from("hello world", "utf8");
    const expected = gzipSync(buf, { level: 9 }).length;
    expect(gzipSize(buf)).toBe(expected);
  });

  it("returns a larger value for larger content", () => {
    const small = gzipSize("a".repeat(100));
    const large = gzipSize("a".repeat(100_000));
    expect(large).toBeGreaterThan(small);
  });

  it("returns a positive integer", () => {
    const size = gzipSize("some content");
    expect(size).toBeGreaterThan(0);
    expect(Number.isInteger(size)).toBe(true);
  });
});

// ── checkBudget ───────────────────────────────────────────────────────────────

describe("checkBudget", () => {
  it("passes when gzipBytes equals the budget exactly", () => {
    const { pass } = checkBudget(1024, 1024);
    expect(pass).toBe(true);
  });

  it("passes when gzipBytes is below the budget", () => {
    const { pass } = checkBudget(500, 1024);
    expect(pass).toBe(true);
  });

  it("fails when gzipBytes exceeds the budget by one byte", () => {
    const { pass } = checkBudget(1025, 1024);
    expect(pass).toBe(false);
  });

  it("includes PASS in the message when passing", () => {
    const { message } = checkBudget(500, 1024);
    expect(message).toContain("PASS");
  });

  it("includes FAIL in the message when failing", () => {
    const { message } = checkBudget(2048, 1024);
    expect(message).toContain("FAIL");
  });

  it("includes KiB values in the message", () => {
    const { message } = checkBudget(1024, 2048);
    // 1024 B = 1.0 KiB; 2048 B = 2.0 KiB
    expect(message).toContain("1.0");
    expect(message).toContain("2.0");
  });
});

// ── calcDelta ─────────────────────────────────────────────────────────────────

describe("calcDelta", () => {
  it("reports a positive delta when size increases", () => {
    const { deltaBytes, deltaPercent } = calcDelta(100, 110);
    expect(deltaBytes).toBe(10);
    expect(deltaPercent).toBeCloseTo(10, 5);
  });

  it("reports a negative delta when size decreases", () => {
    const { deltaBytes, deltaPercent } = calcDelta(200, 180);
    expect(deltaBytes).toBe(-20);
    expect(deltaPercent).toBeCloseTo(-10, 5);
  });

  it("reports zero delta when sizes are equal", () => {
    const { deltaBytes, deltaPercent } = calcDelta(100, 100);
    expect(deltaBytes).toBe(0);
    expect(deltaPercent).toBe(0);
  });

  it("handles a zero previous size without dividing by zero", () => {
    const { deltaPercent } = calcDelta(0, 50);
    expect(deltaPercent).toBe(0);
  });

  it("includes a + sign in the label for positive deltas", () => {
    const { label } = calcDelta(100, 110);
    expect(label).toContain("+");
    expect(label).toContain("10");
  });

  it("includes a - sign in the label for negative deltas", () => {
    const { label } = calcDelta(100, 90);
    expect(label).toMatch(/-10/);
  });

  it("matches the documented example: 100 to 110 bytes = +10 B, +10%", () => {
    const { deltaBytes, deltaPercent, label } = calcDelta(100, 110);
    expect(deltaBytes).toBe(10);
    expect(deltaPercent).toBeCloseTo(10, 5);
    expect(label).toContain("+10");
    expect(label).toContain("+10.0%");
  });
});

// ── buildReport ───────────────────────────────────────────────────────────────

describe("buildReport", () => {
  const sampleEntries = [
    { name: "full SDK", file: "dist/index.mjs", gzipBytes: 102400, budget: 153600, pass: true },
    { name: "wallet",   file: "dist/wallet/index.mjs", gzipBytes: 61440, budget: 51200, pass: false },
  ];

  it("includes a timestamp string", () => {
    const report = buildReport(sampleEntries);
    expect(typeof report.timestamp).toBe("string");
    expect(report.timestamp.length).toBeGreaterThan(0);
  });

  it("includes all entries verbatim", () => {
    const report = buildReport(sampleEntries);
    expect(report.entries).toHaveLength(2);
    expect(report.entries[0].name).toBe("full SDK");
    expect(report.entries[1].name).toBe("wallet");
  });

  it("preserves the pass/fail flag on each entry", () => {
    const report = buildReport(sampleEntries);
    expect(report.entries[0].pass).toBe(true);
    expect(report.entries[1].pass).toBe(false);
  });

  it("produces a valid ISO 8601 timestamp", () => {
    const report = buildReport(sampleEntries);
    expect(() => new Date(report.timestamp).toISOString()).not.toThrow();
    expect(new Date(report.timestamp).toISOString()).toBe(report.timestamp);
  });

  it("handles an empty entries array", () => {
    const report = buildReport([]);
    expect(report.entries).toEqual([]);
    expect(report.timestamp).toBeTruthy();
  });
});
