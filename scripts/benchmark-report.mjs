#!/usr/bin/env node
/**
 * benchmark-report.mjs
 *
 * Reads a vitest benchmark JSON output file and prints a formatted report.
 * Optionally compares against a baseline file and flags regressions.
 *
 * Usage:
 *   node scripts/benchmark-report.mjs [results.json] [baseline.json]
 *
 * Exit code is always 0 — benchmark results are advisory, not a hard block.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ─── Argument handling ────────────────────────────────────────────────────────

const resultsPath = resolve(process.argv[2] ?? "benchmark-results.json");
const baselinePath = process.argv[3] ? resolve(process.argv[3]) : null;

// ─── File loading (errors propagate — do not swallow) ────────────────────────

const resultsRaw = readFileSync(resultsPath, "utf8");
const results = JSON.parse(resultsRaw);

let baseline = null;
if (baselinePath) {
  const baselineRaw = readFileSync(baselinePath, "utf8");
  baseline = JSON.parse(baselineRaw);
}

// ─── Parse vitest benchmark JSON output ──────────────────────────────────────

/**
 * vitest --reporter=json benchmark output shape (vitest 1.x):
 * {
 *   testResults: [
 *     {
 *       testFilePath: string,
 *       testResults: [
 *         {
 *           ancestorTitles: string[],
 *           title: string,
 *           benchmarkResult?: {
 *             hz: number,         // ops/sec
 *             rme: number,        // relative margin of error (%)
 *             samples: number[],
 *             mean: number,
 *             ...
 *           }
 *         }
 *       ]
 *     }
 *   ]
 * }
 *
 * We flatten every benchmark result into a single list keyed by
 * "Suite > name" for easy lookup and display.
 */

/** @typedef {{ suite: string, name: string, hz: number, rme: number }} BenchEntry */

/**
 * @param {unknown} data
 * @returns {BenchEntry[]}
 */
function extractBenchmarks(data) {
  const entries = [];

  const fileResults = data?.testResults ?? [];
  for (const fileResult of fileResults) {
    const tests = fileResult?.testResults ?? [];
    for (const test of tests) {
      const br = test?.benchmarkResult;
      if (!br) continue;

      const suite = (test.ancestorTitles ?? []).join(" > ") || "(root)";
      const name = test.title ?? "(unnamed)";
      const hz = typeof br.hz === "number" ? br.hz : 0;
      const rme = typeof br.rme === "number" ? br.rme : 0;

      entries.push({ suite, name, hz, rme });
    }
  }

  return entries;
}

// ─── Build lookup from baseline ───────────────────────────────────────────────

/** @param {BenchEntry[]} entries @returns {Map<string, BenchEntry>} */
function buildLookup(entries) {
  const map = new Map();
  for (const e of entries) {
    map.set(`${e.suite}::${e.name}`, e);
  }
  return map;
}

// ─── Formatting helpers ───────────────────────────────────────────────────────

/** Format a number with thousands separators and no fractional digits. */
function fmtOps(hz) {
  return Math.round(hz).toLocaleString("en-US");
}

/** Right-pad a string to a given width. */
function pad(str, width) {
  return str.length >= width ? str : str + " ".repeat(width - str.length);
}

/** Left-pad a string to a given width. */
function lpad(str, width) {
  return str.length >= width ? str : " ".repeat(width - str.length) + str;
}

// ─── Regression threshold ─────────────────────────────────────────────────────

const REGRESSION_THRESHOLD = 0.20; // 20% slower = WARN

// ─── Main report ─────────────────────────────────────────────────────────────

const benchmarks = extractBenchmarks(results);
const baselineLookup = baseline ? buildLookup(extractBenchmarks(baseline)) : null;

if (benchmarks.length === 0) {
  console.log("No benchmark results found in the provided file.");
  process.exit(0);
}

// Group by suite for readability.
const bySuite = new Map();
for (const entry of benchmarks) {
  if (!bySuite.has(entry.suite)) bySuite.set(entry.suite, []);
  bySuite.get(entry.suite).push(entry);
}

const COL_NAME = 42;
const COL_OPS = 16;
const COL_RME = 10;
const COL_DELTA = 12;
const COL_STATUS = 8;

const header = [
  pad("Benchmark", COL_NAME),
  lpad("ops/sec", COL_OPS),
  lpad("±%", COL_RME),
  ...(baselineLookup ? [lpad("Δ vs base", COL_DELTA), pad("Status", COL_STATUS)] : []),
].join("  ");

const separator = "─".repeat(header.length);

console.log();
console.log("Benchmark Regression Report");
console.log("Generated:", new Date().toISOString());
console.log(separator);

let warnCount = 0;

for (const [suite, entries] of bySuite) {
  console.log();
  console.log(`Suite: ${suite}`);
  console.log(header);
  console.log(separator);

  for (const entry of entries) {
    const key = `${entry.suite}::${entry.name}`;
    const base = baselineLookup?.get(key);

    let delta = "";
    let status = "";

    if (base && base.hz > 0) {
      const pct = (entry.hz - base.hz) / base.hz;
      const sign = pct >= 0 ? "+" : "";
      delta = `${sign}${(pct * 100).toFixed(1)}%`;

      if (pct < -REGRESSION_THRESHOLD) {
        status = "WARN";
        warnCount++;
      } else if (pct > 0) {
        status = "OK ↑";
      } else {
        status = "OK";
      }
    }

    const cols = [
      pad(entry.name.slice(0, COL_NAME), COL_NAME),
      lpad(fmtOps(entry.hz), COL_OPS),
      lpad(`±${entry.rme.toFixed(2)}%`, COL_RME),
      ...(baselineLookup ? [lpad(delta || "n/a", COL_DELTA), pad(status, COL_STATUS)] : []),
    ];

    console.log(cols.join("  "));
  }
}

console.log();
console.log(separator);

if (baselineLookup) {
  if (warnCount > 0) {
    console.log(
      `WARN: ${warnCount} benchmark(s) regressed more than ${REGRESSION_THRESHOLD * 100}% vs baseline.`
    );
    console.log("Results are advisory — this does not block CI.");
  } else {
    console.log("All benchmarks within acceptable range of baseline.");
  }
} else {
  console.log(
    "No baseline provided. Re-run with a baseline file to detect regressions."
  );
}

console.log(separator);
console.log();

// Always exit 0 — benchmark results are advisory.
process.exit(0);
