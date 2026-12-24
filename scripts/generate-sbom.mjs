#!/usr/bin/env node
/**
 * generate-sbom.mjs
 *
 * Generates a CycloneDX JSON SBOM from package-lock.json and writes it to
 * sbom.cdx.json at the repository root.  Mirrors exactly what the CI
 * workflow does so the SBOM can be regenerated locally at any time:
 *
 *   node scripts/generate-sbom.mjs
 *
 * Requirements: Node >=16, npm >=7 (lockfileVersion 2/3), internet access
 * for the first npx run (cached after that).
 *
 * Exit codes
 * ----------
 *   0  SBOM written successfully
 *   1  generation failed or output is empty / invalid
 */

import { execSync } from "node:child_process";
import { existsSync, statSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "sbom.cdx.json");
const LOCKFILE = resolve(ROOT, "package-lock.json");

// ── Pre-flight checks ─────────────────────────────────────────────────────────

if (!existsSync(LOCKFILE)) {
  process.stderr.write(
    "ERROR: package-lock.json not found.  Run `npm install` first.\n"
  );
  process.exit(1);
}

// ── Generate ──────────────────────────────────────────────────────────────────

console.log("Generating SBOM from package-lock.json …");

try {
  execSync(
    [
      "npx --yes @cyclonedx/cyclonedx-npm@latest",
      "--output-format JSON",
      `--output-file ${OUT}`,
      "--output-reproducible",
      "--package-lock-only",
    ].join(" "),
    { stdio: "inherit", cwd: ROOT, env: { ...process.env, CI: "true" } }
  );
} catch (err) {
  process.stderr.write(`ERROR: SBOM generation command failed.\n${err}\n`);
  process.exit(1);
}

// ── Validate output ───────────────────────────────────────────────────────────

if (!existsSync(OUT) || statSync(OUT).size === 0) {
  process.stderr.write("ERROR: sbom.cdx.json is missing or empty.\n");
  process.exit(1);
}

let sbom;
try {
  sbom = JSON.parse(readFileSync(OUT, "utf8"));
} catch (err) {
  process.stderr.write(`ERROR: sbom.cdx.json is not valid JSON.\n${err}\n`);
  process.exit(1);
}

const count = (sbom.components ?? []).length;
if (count === 0) {
  process.stderr.write("ERROR: SBOM lists zero components.\n");
  process.exit(1);
}

console.log(`\nSBOM written to ${OUT}`);
console.log(`Components: ${count}`);
console.log("Format: CycloneDX JSON");
