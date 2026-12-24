#!/usr/bin/env node
/**
 * verify-release-tag.js
 *
 * Preflight script that verifies a Git release tag is consistent with:
 *   1. The `version` field in package.json
 *   2. The matching section header in CHANGELOG.md  (## [X.Y.Z])
 *
 * Supported tag formats
 * ---------------------
 *   v1.2.3   – leading "v" prefix is stripped before comparison
 *   1.2.3    – bare semver, used as-is
 *
 * Usage
 * -----
 *   node scripts/verify-release-tag.js [tag]
 *
 * The tag is read from, in order of preference:
 *   1. The first CLI argument  (process.argv[2])
 *   2. The environment variable GITHUB_REF_NAME  (set by GitHub Actions on tag pushes)
 *
 * Exit codes
 * ----------
 *   0  – all three values match
 *   1  – one or more mismatches, with a per-field error message printed to stderr
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Resolve a path relative to the repository root (the directory that contains
 *  this script's parent directory). */
function repoPath(...parts) {
  return path.resolve(__dirname, '..', ...parts);
}

/** Strip a leading "v" or "V" prefix from a tag string. */
function stripV(tag) {
  return tag.replace(/^[vV]/, '');
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const rawTag = process.argv[2] || process.env.GITHUB_REF_NAME;

if (!rawTag) {
  process.stderr.write(
    'ERROR: No tag supplied.\n' +
    '  Pass the tag as the first argument:  node scripts/verify-release-tag.js v1.2.3\n' +
    '  Or set the GITHUB_REF_NAME environment variable.\n'
  );
  process.exit(1);
}

const tagVersion = stripV(rawTag);

// Basic semver shape check so we give a nicer error than a silent mismatch.
if (!/^\d+\.\d+\.\d+/.test(tagVersion)) {
  process.stderr.write(
    `ERROR: Tag "${rawTag}" does not look like a semver version (expected vX.Y.Z or X.Y.Z).\n`
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Read package.json version
// ---------------------------------------------------------------------------

let pkgVersion;
try {
  const pkgJson = JSON.parse(fs.readFileSync(repoPath('package.json'), 'utf8'));
  pkgVersion = pkgJson.version;
  if (!pkgVersion) {
    throw new Error('`version` field is missing or empty in package.json');
  }
} catch (err) {
  process.stderr.write(`ERROR: Could not read package.json — ${err.message}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Read CHANGELOG.md and look for ## [X.Y.Z]
// ---------------------------------------------------------------------------

let changelogHasEntry = false;
try {
  const changelog = fs.readFileSync(repoPath('CHANGELOG.md'), 'utf8');
  // Matches lines like:  ## [1.2.3]  or  ## [1.2.3] - 2024-01-01
  const changelogPattern = new RegExp(
    `^## \\[${tagVersion.replace(/\./g, '\\.')}\\]`,
    'm'
  );
  changelogHasEntry = changelogPattern.test(changelog);
} catch (err) {
  process.stderr.write(`ERROR: Could not read CHANGELOG.md — ${err.message}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Compare and report
// ---------------------------------------------------------------------------

const errors = [];

if (tagVersion !== pkgVersion) {
  errors.push(
    `  • Tag/package.json mismatch: Git tag is ${rawTag} but package.json version is ${pkgVersion}`
  );
}

if (!changelogHasEntry) {
  errors.push(
    `  • CHANGELOG.md has no section for version ${tagVersion}.\n` +
    `    Add a "## [${tagVersion}]" heading to CHANGELOG.md before tagging.`
  );
}

if (errors.length > 0) {
  process.stderr.write('Release preflight FAILED:\n' + errors.join('\n') + '\n');
  process.exit(1);
}

process.stdout.write(
  `Release preflight passed: tag ${rawTag}, package.json ${pkgVersion}, ` +
  `CHANGELOG.md entry [${tagVersion}] — all match.\n`
);
process.exit(0);
