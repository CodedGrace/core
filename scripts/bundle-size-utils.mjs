/**
 * Pure utility functions for bundle-size budget checks.
 *
 * Extracted so they can be unit-tested independently of the CLI script
 * (see tests/bundle-budget.test.ts). No side-effects, no process.exit.
 */

import { gzipSync } from "node:zlib";

/**
 * Return the gzip-level-9 byte length of `contents`.
 * @param {Buffer | string} contents
 * @returns {number}
 */
export function gzipSize(contents) {
  return gzipSync(
    typeof contents === "string" ? Buffer.from(contents, "utf8") : contents,
    { level: 9 }
  ).length;
}

/**
 * Compare a measured size against a budget.
 * @param {number} gzipBytes  Measured gzip size in bytes.
 * @param {number} budget     Budget in bytes.
 * @returns {{ pass: boolean, message: string }}
 */
export function checkBudget(gzipBytes, budget) {
  const pass = gzipBytes <= budget;
  const kib = (n) => (n / 1024).toFixed(1);
  const message = `${pass ? "PASS" : "FAIL"} ${kib(gzipBytes)} KiB gzip (budget ${kib(budget)} KiB)`;
  return { pass, message };
}

/**
 * Calculate the size delta between a previous and current measurement.
 * @param {number} previousBytes
 * @param {number} currentBytes
 * @returns {{ deltaBytes: number, deltaPercent: number, label: string }}
 */
export function calcDelta(previousBytes, currentBytes) {
  const deltaBytes = currentBytes - previousBytes;
  const deltaPercent =
    previousBytes === 0 ? 0 : (deltaBytes / previousBytes) * 100;
  const sign = deltaBytes >= 0 ? "+" : "";
  const label = `${sign}${deltaBytes} B (${sign}${deltaPercent.toFixed(1)}%)`;
  return { deltaBytes, deltaPercent, label };
}

/**
 * Build the JSON report structure.
 * @param {Array<{ name: string, file: string, gzipBytes: number, budget: number, pass: boolean }>} entries
 * @returns {object}
 */
export function buildReport(entries) {
  return {
    timestamp: new Date().toISOString(),
    entries,
  };
}
