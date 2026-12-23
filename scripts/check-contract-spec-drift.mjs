#!/usr/bin/env node
/**
 * check-contract-spec-drift.mjs
 *
 * CI-friendly contract spec drift detector (#367).
 *
 * Compares a baseline contract spec JSON file against a candidate spec JSON
 * file and reports added, removed, and changed functions. Exits 1 on breaking
 * changes so CI pipelines fail fast when a deployed contract spec drifts from
 * the client's expectations.
 *
 * Usage:
 *   node scripts/check-contract-spec-drift.mjs <baseline> <candidate> [--json]
 *
 * Arguments:
 *   baseline   Path to the JSON file containing the reference ContractSpec.
 *   candidate  Path to the JSON file containing the newly fetched ContractSpec.
 *   --json     Emit a machine-readable JSON report to stdout instead of
 *              human-readable text.
 *
 * Exit codes:
 *   0  identical or compatible (no breaking changes)
 *   1  incompatible (breaking changes detected) or missing/malformed input
 *
 * Network and ledger assumptions
 * --------------------------------
 * This script is offline-only. It compares two on-disk JSON files; it does
 * not contact any RPC endpoint. Fetching the candidate spec from the network
 * is the caller's responsibility. Example using the Stellar CLI:
 *
 *   stellar contract info --id <CONTRACT_ID> \
 *     --rpc-url https://soroban-testnet.stellar.org \
 *     --network-passphrase "Test SDF Network ; September 2015" \
 *     --output json > candidate-spec.json
 *
 * The baseline file is typically committed to the repository alongside
 * the generated contract client so drift is detectable without a live node.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

// ─── Argument parsing ─────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const jsonOutput = args.includes("--json");
const positional = args.filter((a) => !a.startsWith("--"));

if (positional.length < 2) {
  process.stderr.write(
    "Usage: node scripts/check-contract-spec-drift.mjs <baseline> <candidate> [--json]\n",
  );
  process.exit(1);
}

const [baselinePath, candidatePath] = positional;

// ─── File loading ─────────────────────────────────────────────────────────────

function loadSpec(filePath) {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    process.stderr.write(`Error: file not found: ${abs}\n`);
    process.exit(1);
  }
  let raw;
  try {
    raw = readFileSync(abs, "utf8");
  } catch (err) {
    process.stderr.write(`Error: could not read file ${abs}: ${err.message}\n`);
    process.exit(1);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`Error: invalid JSON in ${abs}: ${err.message}\n`);
    process.exit(1);
  }
}

const baseline = loadSpec(baselinePath);
const candidate = loadSpec(candidatePath);

// ─── Validation helpers ───────────────────────────────────────────────────────

function isValidSpec(spec) {
  return (
    spec !== null &&
    typeof spec === "object" &&
    Array.isArray(spec.functions) &&
    spec.functions.every(
      (f) =>
        typeof f === "object" &&
        f !== null &&
        typeof f.name === "string" &&
        f.name.length > 0 &&
        Array.isArray(f.params) &&
        typeof f.returns === "string",
    )
  );
}

if (!isValidSpec(baseline)) {
  process.stderr.write(
    `Error: baseline spec at ${baselinePath} is malformed or missing a valid functions array.\n` +
      `Expected: { functions: [{ name: string, params: string[], returns: string }] }\n`,
  );
  process.exit(1);
}

if (!isValidSpec(candidate)) {
  process.stderr.write(
    `Error: candidate spec at ${candidatePath} is malformed or missing a valid functions array.\n` +
      `Expected: { functions: [{ name: string, params: string[], returns: string }] }\n`,
  );
  process.exit(1);
}

// ─── Comparison ───────────────────────────────────────────────────────────────

const baselineMap = new Map(baseline.functions.map((f) => [f.name, f]));
const candidateMap = new Map(candidate.functions.map((f) => [f.name, f]));

const changes = [];

// Removed or changed functions
for (const fn of baseline.functions) {
  const next = candidateMap.get(fn.name);
  if (!next) {
    changes.push({
      kind: "REMOVED_FUNCTION",
      functionName: fn.name,
      message: `Function '${fn.name}' was removed from the contract spec.`,
      breaking: true,
    });
    continue;
  }
  if (JSON.stringify(fn.params) !== JSON.stringify(next.params)) {
    changes.push({
      kind: "CHANGED_PARAMS",
      functionName: fn.name,
      message:
        `Function '${fn.name}' parameter types changed ` +
        `from [${fn.params.join(", ")}] to [${next.params.join(", ")}].`,
      breaking: true,
    });
  }
  if (fn.returns !== next.returns) {
    changes.push({
      kind: "CHANGED_RETURN",
      functionName: fn.name,
      message:
        `Function '${fn.name}' return type changed ` +
        `from '${fn.returns}' to '${next.returns}'.`,
      breaking: true,
    });
  }
}

// Added functions (non-breaking)
for (const fn of candidate.functions) {
  if (!baselineMap.has(fn.name)) {
    changes.push({
      kind: "ADDED_FUNCTION",
      functionName: fn.name,
      message: `Function '${fn.name}' was added to the contract spec (non-breaking).`,
      breaking: false,
    });
  }
}

const breaking = changes.filter((c) => c.breaking);
const nonBreaking = changes.filter((c) => !c.breaking);

let status;
if (breaking.length > 0) {
  status = "incompatible";
} else if (nonBreaking.length > 0) {
  status = "compatible";
} else {
  status = "identical";
}

// ─── Output ───────────────────────────────────────────────────────────────────

const report = {
  status,
  compatible: status !== "incompatible",
  baselineFile: baselinePath,
  candidateFile: candidatePath,
  changes,
  breaking: breaking.map((c) => c.message),
  warnings: nonBreaking.map((c) => c.message),
};

if (jsonOutput) {
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} else {
  const label = {
    identical: "✓ IDENTICAL",
    compatible: "⚠ COMPATIBLE (non-breaking additions)",
    incompatible: "✗ INCOMPATIBLE (breaking changes detected)",
  }[status];

  process.stdout.write(`\nContract spec drift check\n`);
  process.stdout.write(`  Baseline : ${baselinePath}\n`);
  process.stdout.write(`  Candidate: ${candidatePath}\n`);
  process.stdout.write(`  Result   : ${label}\n\n`);

  if (breaking.length > 0) {
    process.stdout.write("Breaking changes:\n");
    for (const msg of report.breaking) {
      process.stdout.write(`  ✗ ${msg}\n`);
    }
    process.stdout.write("\n");
  }

  if (nonBreaking.length > 0) {
    process.stdout.write("Non-breaking additions:\n");
    for (const msg of report.warnings) {
      process.stdout.write(`  + ${msg}\n`);
    }
    process.stdout.write("\n");
  }

  if (changes.length === 0) {
    process.stdout.write("  No changes detected.\n\n");
  }
}

// ─── Exit code ────────────────────────────────────────────────────────────────

if (status === "incompatible") {
  if (!jsonOutput) {
    process.stderr.write(
      "Spec drift detected: regenerate the contract client and update call sites before merging.\n",
    );
  }
  process.exit(1);
}

process.exit(0);
