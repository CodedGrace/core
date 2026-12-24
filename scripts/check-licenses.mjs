#!/usr/bin/env node
/**
 * check-licenses.mjs
 *
 * Reads package-lock.json and validates every dependency's declared SPDX
 * license against the allowlist in license-policy.json.
 *
 * Usage
 * -----
 *   node scripts/check-licenses.mjs
 *   # or:
 *   npm run licenses:check
 *
 * Exit codes
 *   0  all licenses are allowed
 *   1  one or more violations found, or the lockfile / policy file is missing
 *
 * Failure behaviour
 * -----------------
 * Every violation is printed before the script exits so the full picture is
 * visible in one CI run.  There are no success-shaped fallbacks.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOCKFILE = resolve(ROOT, "package-lock.json");
const POLICY_FILE = resolve(ROOT, "license-policy.json");

// ── Load files ────────────────────────────────────────────────────────────────

for (const [label, path] of [
  ["package-lock.json", LOCKFILE],
  ["license-policy.json", POLICY_FILE],
]) {
  if (!existsSync(path)) {
    process.stderr.write(`ERROR: ${label} not found at ${path}\n`);
    process.exit(1);
  }
}

let lock, policy;
try {
  lock = JSON.parse(readFileSync(LOCKFILE, "utf8"));
} catch (e) {
  process.stderr.write(`ERROR: Failed to parse package-lock.json: ${e.message}\n`);
  process.exit(1);
}
try {
  policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
} catch (e) {
  process.stderr.write(`ERROR: Failed to parse license-policy.json: ${e.message}\n`);
  process.exit(1);
}

const allowedSet = new Set(policy.allowedLicenses ?? []);
const exceptionSet = new Set(
  (policy.exceptions ?? [])
    .filter((e) => e.package && e.package !== "__placeholder__")
    .map((e) => `${e.package}::${e.license}`)
);
const unknownPolicy = policy.unknownLicensePolicy ?? "fail";

// ── Scan packages ─────────────────────────────────────────────────────────────

const packages = lock.packages ?? {};
const violations = [];
const warnings = [];
let checked = 0;

for (const [pkgPath, meta] of Object.entries(packages)) {
  // Skip the root package entry (empty key).
  if (!pkgPath) continue;
  // Skip packages that are only dev-only if you want — but we check all
  // entries so the SBOM and license check are consistent.

  checked++;
  const license = meta.license;

  if (!license) {
    const msg = `UNKNOWN LICENSE: ${pkgPath} has no license field`;
    if (unknownPolicy === "fail") {
      violations.push(msg);
    } else {
      warnings.push(`WARN  ${msg}`);
    }
    continue;
  }

  // Check exception list first.
  if (exceptionSet.has(`${pkgPath}::${license}`)) {
    continue;
  }

  if (!allowedSet.has(license)) {
    violations.push(
      `DISALLOWED: ${pkgPath}  license="${license}"  — not in allowedLicenses and no exception recorded`
    );
  }
}

// ── Report ────────────────────────────────────────────────────────────────────

console.log(`\nLicense policy check — ${checked} packages scanned\n`);

if (warnings.length > 0) {
  warnings.forEach((w) => console.warn(w));
  console.log();
}

if (violations.length === 0) {
  console.log(`✓ All licenses are allowed.\n`);
  process.exit(0);
}

process.stderr.write(`\n✗ ${violations.length} violation(s) found:\n\n`);
violations.forEach((v) => process.stderr.write(`  ${v}\n`));
process.stderr.write(
  `\nTo approve an exception, add an entry to the 'exceptions' array in\n` +
  `license-policy.json with the package path, SPDX identifier, reason,\n` +
  `approver GitHub username, and approval date, then open a PR.\n\n`
);
process.exit(1);
