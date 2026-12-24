#!/usr/bin/env node
/**
 * check-stellar-sdk-compat.mjs
 *
 * Reports the pinned @stellar/stellar-sdk version from package.json versus the
 * version being tested, then optionally runs typecheck and build.
 *
 * Usage:
 *   node scripts/check-stellar-sdk-compat.mjs [version]
 *   node scripts/check-stellar-sdk-compat.mjs --resolve-only [version]
 *   node scripts/check-stellar-sdk-compat.mjs --report --pinned <v> --tested <v>
 *
 * Exit codes:
 *   0  all checks passed
 *   1  one or more checks failed
 */

import { execSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readPinnedVersion() {
  const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
  const pinned =
    pkg.devDependencies?.["@stellar/stellar-sdk"] ||
    pkg.peerDependencies?.["@stellar/stellar-sdk"];
  if (!pinned) {
    throw new Error(
      "@stellar/stellar-sdk not found in devDependencies or peerDependencies"
    );
  }
  // Strip semver range operators so we get a bare version string.
  return pinned.replace(/^[^0-9]*/, "");
}

/**
 * Resolve "latest" (or any dist-tag) to an actual version number via the npm
 * registry.  Returns the string unchanged if it already looks like a version.
 */
function resolveVersion(versionOrTag) {
  if (/^\d/.test(versionOrTag)) return versionOrTag;

  try {
    const result = execSync(
      `npm view @stellar/stellar-sdk@${versionOrTag} version --json`,
      { encoding: "utf8" }
    ).trim();
    // npm --json wraps the value in quotes
    return result.replace(/^"|"$/g, "");
  } catch (err) {
    console.error(
      `Failed to resolve version tag "${versionOrTag}": ${err.message}`
    );
    process.exit(1);
  }
}

/** Emit a GitHub Actions output variable when running inside Actions. */
function setOutput(name, value) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    // Append in the format Actions expects
    const { appendFileSync } = await import("node:fs").catch(() => {
      // synchronous fallback
      return { appendFileSync: null };
    });
    try {
      require("fs").appendFileSync(outputFile, `${name}=${value}\n`);
    } catch {
      // ESM – use sync write via execSync echo
      execSync(`echo "${name}=${value}" >> "${outputFile}"`);
    }
  }
  console.log(`::set-output name=${name}::${value}`);
}

/** Synchronously set a GitHub Actions output variable (works in ESM). */
function setOutputSync(name, value) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    execSync(`printf '%s=%s\\n' "${name}" "${value}" >> "${outputFile}"`);
  }
  // Also emit the legacy annotation for visibility in older runners.
  console.log(`::set-output name=${name}::${value}`);
}

/** Run a yarn script and return { success, output }. */
function runYarnScript(script) {
  console.log(`\n▶ yarn ${script}`);
  const result = spawnSync("yarn", [script], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: "inherit",
  });
  const success = result.status === 0;
  if (!success) {
    console.error(`✗ yarn ${script} exited with code ${result.status}`);
  } else {
    console.log(`✓ yarn ${script} passed`);
  }
  return { success, exitCode: result.status ?? 1 };
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const isResolveOnly = args.includes("--resolve-only");
const isReport = args.includes("--report");

function getFlag(flag) {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

(async () => {
  const pinnedVersion = readPinnedVersion();

  if (isResolveOnly) {
    // Called by the workflow's "Resolve SDK version" step.
    const rawVersion =
      args.filter((a) => !a.startsWith("--"))[0] || "latest";
    const targetVersion = resolveVersion(rawVersion);

    console.log(`Pinned version  : ${pinnedVersion}`);
    console.log(`Target version  : ${targetVersion}`);

    setOutputSync("pinned_version", pinnedVersion);
    setOutputSync("target_version", targetVersion);
    process.exit(0);
  }

  if (isReport) {
    // Called by the workflow's "Write compatibility report" step – we just
    // emit structured JSON to stdout; the shell heredoc in the workflow
    // captures it.  Nothing to do here beyond exit 0.
    process.exit(0);
  }

  // Default mode: resolve version, then run typecheck + build.
  const rawVersion = args.filter((a) => !a.startsWith("--"))[0] || "latest";
  const targetVersion = resolveVersion(rawVersion);

  console.log("=".repeat(60));
  console.log("Stellar SDK Compatibility Check");
  console.log("=".repeat(60));
  console.log(`Pinned version  : ${pinnedVersion}`);
  console.log(`Testing version : ${targetVersion}`);
  console.log(`Same version    : ${pinnedVersion === targetVersion}`);
  console.log("=".repeat(60));

  const typecheckResult = runYarnScript("typecheck");
  const buildResult = runYarnScript("build");

  console.log("\n" + "=".repeat(60));
  console.log("Results");
  console.log("=".repeat(60));
  console.log(
    `typecheck : ${typecheckResult.success ? "✓ PASS" : "✗ FAIL"}`
  );
  console.log(`build     : ${buildResult.success ? "✓ PASS" : "✗ FAIL"}`);
  console.log("=".repeat(60));

  const report = {
    runAt: new Date().toISOString(),
    pinnedVersion,
    testedVersion: targetVersion,
    checks: {
      typecheck: typecheckResult.success ? "pass" : "fail",
      build: buildResult.success ? "pass" : "fail",
    },
    result:
      typecheckResult.success && buildResult.success ? "pass" : "fail",
  };

  // Write report to disk so callers can capture it.
  writeFileSync(
    resolve(ROOT, "compat-report.json"),
    JSON.stringify(report, null, 2)
  );
  console.log("\nReport written to compat-report.json");

  if (!typecheckResult.success || !buildResult.success) {
    console.error(
      "\n❌ Compatibility check FAILED. " +
        `@stellar/stellar-sdk@${targetVersion} is not compatible with the current source.`
    );
    process.exit(1);
  }

  console.log(
    `\n✅ @stellar/stellar-sdk@${targetVersion} is compatible.`
  );
  process.exit(0);
})();
