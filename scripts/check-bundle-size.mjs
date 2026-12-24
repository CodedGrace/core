/**
 * Bundle-size budget check for public browser entry points (#302).
 *
 * Usage:
 *   node scripts/check-bundle-size.mjs
 *   node scripts/check-bundle-size.mjs --baseline previous-sizes.json
 *
 * Flags:
 *   --baseline <path>   Path to a previous bundle-size-report.json. When
 *                       supplied, prints per-entry size deltas (informational,
 *                       never exits non-zero on its own).
 *
 * Always writes bundle-size-report.json to the current working directory.
 * Exits 1 when any entry exceeds its budget.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSize, checkBudget, calcDelta, buildReport } from "./bundle-size-utils.mjs";

// ── Entry point registry ──────────────────────────────────────────────────────
//
// Only ESM (.mjs) files are measured because CJS bundles are not consumed by
// browsers directly.  Node-only entry points that have no .mjs equivalent are
// skipped with a log note rather than treated as failures.
//
// Budget rationale:
//   full SDK  150 KiB  – upper bound for applications importing everything
//   wallet     50 KiB  – wallet-connection helpers only
//   account    40 KiB  – account read/write helpers
//   lazy        5 KiB  – registry + import() stubs, intentionally tiny (#682)
//   soroban    60 KiB  – contract encoding, XDR codec, Soroban client
//   transaction 40 KiB – transaction builder + signing helpers
//   network    20 KiB  – endpoint registry + failover pool

const budgets = [
  { name: "full SDK",     file: "dist/index.mjs",             budget: 150 * 1024 },
  { name: "wallet",       file: "dist/wallet/index.mjs",      budget:  50 * 1024 },
  { name: "account",      file: "dist/account/index.mjs",     budget:  40 * 1024 },
  // #682: the lazy loader entry only holds the registry + import() stubs.
  { name: "lazy loader",  file: "dist/lazy/index.mjs",        budget:   5 * 1024 },
  { name: "soroban",      file: "dist/soroban/index.mjs",     budget:  60 * 1024 },
  { name: "transaction",  file: "dist/transaction/index.mjs", budget:  40 * 1024 },
  { name: "network",      file: "dist/network/index.mjs",     budget:  20 * 1024 },
];

// ── CLI argument parsing ──────────────────────────────────────────────────────
const args = process.argv.slice(2);
const baselineIndex = args.indexOf("--baseline");
const baselinePath = baselineIndex !== -1 ? args[baselineIndex + 1] : null;

let baselineEntries = null;
if (baselinePath) {
  if (!existsSync(baselinePath)) {
    console.warn(`[bundle-size] --baseline file not found: ${baselinePath} (delta reporting skipped)`);
  } else {
    try {
      const raw = JSON.parse(readFileSync(baselinePath, "utf8"));
      // Index by entry name for fast lookup.
      baselineEntries = Object.fromEntries((raw.entries ?? []).map((e) => [e.name, e]));
    } catch (err) {
      console.warn(`[bundle-size] Could not parse baseline file: ${err.message} (delta reporting skipped)`);
    }
  }
}

// ── Measurement loop ──────────────────────────────────────────────────────────
let failed = false;
const reportEntries = [];

for (const item of budgets) {
  if (!existsSync(item.file)) {
    // No .mjs file: skip with an informational note rather than a hard failure.
    // A missing CJS-only entry point is not a browser-budget violation.
    console.log(`[bundle-size] SKIP ${item.name}: ${item.file} not found (no browser ESM build)`);
    continue;
  }

  const gzipBytes = gzipSize(readFileSync(item.file));
  const { pass, message } = checkBudget(gzipBytes, item.budget);

  let deltaLabel = "";
  if (baselineEntries && baselineEntries[item.name] != null) {
    const { label } = calcDelta(baselineEntries[item.name].gzipBytes, gzipBytes);
    deltaLabel = `  delta ${label}`;
  }

  console.log(`[bundle-size] ${message}  ${item.name}${deltaLabel}`);

  reportEntries.push({
    name: item.name,
    file: item.file,
    gzipBytes,
    budget: item.budget,
    pass,
  });

  if (!pass) failed = true;
}

// ── Tree-shaking guard (unchanged from original) ──────────────────────────────
for (const file of [
  "dist/wallet/index.mjs",
  "dist/account/index.mjs",
  "dist/lazy/index.mjs",
  "dist/soroban/index.mjs",
  "dist/transaction/index.mjs",
  "dist/network/index.mjs",
]) {
  if (existsSync(file) && readFileSync(file, "utf8").includes("dist/index")) {
    console.error(`[bundle-size] FAIL tree-shaking: ${file} references the full SDK bundle`);
    failed = true;
  }
}

// ── JSON report ───────────────────────────────────────────────────────────────
const report = buildReport(reportEntries);
const reportPath = "bundle-size-report.json";
writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(`[bundle-size] Report written to ${reportPath}`);

if (failed) process.exit(1);
