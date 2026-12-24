#!/usr/bin/env node
/**
 * detect-flaky.mjs
 *
 * Runs vitest N times and identifies tests that are flaky (pass sometimes, fail
 * sometimes), consistently failing, or clean.
 *
 * Usage:
 *   node scripts/detect-flaky.mjs [--runs <N>] [--test-pattern <glob>]
 *
 * Exits:
 *   0 — all tests passed in every run
 *   1 — at least one flaky test found
 *   2 — at least one consistently-failing test found (no flaky tests)
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { runs: 3, testPattern: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--runs" && argv[i + 1]) {
      const n = parseInt(argv[i + 1], 10);
      if (isNaN(n) || n < 1 || n > 10) {
        throw new Error(`--runs must be a number between 1 and 10, got: ${argv[i + 1]}`);
      }
      args.runs = n;
      i++;
    } else if (argv[i] === "--test-pattern" && argv[i + 1]) {
      args.testPattern = argv[i + 1];
      i++;
    }
  }
  return args;
}

// ---------------------------------------------------------------------------
// Core categorization logic (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Categorizes test results across multiple vitest JSON runs.
 *
 * @param {Array<object>} runResults - Array of parsed vitest JSON result objects,
 *   one per run. Each object is the top-level vitest JSON output.
 * @returns {{ flaky: Array, failing: Array, clean: Array }}
 *   Each item in flaky/failing/clean has shape:
 *     { name: string, file: string, failedRuns: number[], passedRuns: number[] }
 */
export function categorizeResults(runResults) {
  // Map: "file||test name" => { name, file, failedRuns, passedRuns }
  const testMap = new Map();

  const totalRuns = runResults.length;

  runResults.forEach((result, runIndex) => {
    const runNumber = runIndex + 1;
    const testFiles = result?.testResults ?? result?.results ?? [];

    for (const fileResult of testFiles) {
      const filePath = fileResult.name ?? fileResult.filepath ?? "";

      // vitest JSON nests tests under assertionResults or tests
      const tests = fileResult.assertionResults ?? fileResult.tests ?? [];

      for (const test of tests) {
        const testName = test.fullName ?? test.name ?? "";
        const key = `${filePath}||${testName}`;

        if (!testMap.has(key)) {
          testMap.set(key, {
            name: testName,
            file: filePath,
            failedRuns: [],
            passedRuns: [],
          });
        }

        const entry = testMap.get(key);
        const passed =
          test.status === "passed" ||
          test.result === "passed" ||
          test.state === "pass";

        if (passed) {
          entry.passedRuns.push(runNumber);
        } else {
          entry.failedRuns.push(runNumber);
        }
      }
    }
  });

  const flaky = [];
  const failing = [];
  const clean = [];

  for (const entry of testMap.values()) {
    const sawPass = entry.passedRuns.length > 0;
    const sawFail = entry.failedRuns.length > 0;

    if (sawPass && sawFail) {
      flaky.push(entry);
    } else if (sawFail && !sawPass) {
      failing.push(entry);
    } else {
      clean.push(entry);
    }
  }

  return { flaky, failing, clean };
}

// ---------------------------------------------------------------------------
// Report formatting
// ---------------------------------------------------------------------------

/**
 * Builds the human-readable report string.
 *
 * @param {{ flaky: Array, failing: Array, clean: Array }} categorized
 * @param {number} totalRuns
 * @returns {string}
 */
export function formatReport(categorized, totalRuns) {
  const { flaky, failing, clean } = categorized;
  const lines = [];

  if (flaky.length > 0) {
    lines.push(`FLAKY TESTS (failed in some but not all ${totalRuns} runs):`);
    for (const t of flaky) {
      lines.push(
        `  - ${t.name} [${t.file}] — failed runs: ${t.failedRuns.join(",")}`
      );
    }
  } else {
    lines.push("FLAKY TESTS: none");
  }

  lines.push("");

  if (failing.length > 0) {
    lines.push("CONSISTENTLY FAILING:");
    for (const t of failing) {
      lines.push(`  - ${t.name} [${t.file}]`);
    }
  } else {
    lines.push("CONSISTENTLY FAILING: none");
  }

  lines.push("");
  lines.push(`CLEAN: ${clean.length} tests passed in all ${totalRuns} runs`);

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Runner (only executed when this file is the entry point)
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { runs, testPattern } = args;

  console.log(`Running vitest ${runs} time(s) to detect flaky tests…\n`);

  const outputFiles = [];

  for (let n = 1; n <= runs; n++) {
    const outputFile = `vitest-run-${n}.json`;
    outputFiles.push(outputFile);

    const vitestArgs = [
      "vitest",
      "--run",
      "--reporter=json",
      `--outputFile=${outputFile}`,
    ];

    if (testPattern) {
      vitestArgs.push(testPattern);
    }

    console.log(`[Run ${n}/${runs}] yarn ${vitestArgs.join(" ")}`);

    const result = spawnSync("yarn", vitestArgs, {
      stdio: "inherit",
      shell: false,
    });

    // A non-zero exit from vitest means tests failed — that is expected and
    // intentional. We only propagate hard errors (signal kills, spawn failure).
    if (result.error) {
      throw result.error;
    }

    console.log(`[Run ${n}/${runs}] completed (exit ${result.status ?? "null"})\n`);
  }

  // Read all JSON outputs — file read errors propagate intentionally.
  const runResults = outputFiles.map((f) => {
    const raw = readFileSync(resolve(process.cwd(), f), "utf8");
    return JSON.parse(raw);
  });

  const categorized = categorizeResults(runResults);
  const report = formatReport(categorized, runs);

  console.log("\n" + "=".repeat(60));
  console.log(report);
  console.log("=".repeat(60) + "\n");

  // Write summary for GitHub Actions step summary if the env var is set.
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const md = [
      "## Flaky Test Detection Report",
      "",
      "```",
      report,
      "```",
    ].join("\n");
    writeFileSync(summaryPath, md, { flag: "a" });
  }

  const { flaky, failing } = categorized;

  if (flaky.length > 0) {
    process.exit(1);
  }
  if (failing.length > 0) {
    process.exit(2);
  }
  process.exit(0);
}

// Run only when invoked directly (not when imported in tests).
// Using import.meta.url vs process.argv[1] works in both CJS-compat and ESM.
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith("detect-flaky.mjs") ||
    process.argv[1] === new URL(import.meta.url).pathname);

if (isMain) {
  main().catch((err) => {
    console.error("detect-flaky: fatal error:", err);
    process.exit(3);
  });
}
