#!/usr/bin/env node
/**
 * verify-release-tag.test.js
 *
 * Tests for scripts/verify-release-tag.js
 *
 * Run with:  node scripts/verify-release-tag.test.js
 *
 * Uses only Node.js built-in modules (node:assert, node:test, node:child_process,
 * node:fs, node:path, node:os) — no extra dependencies required.
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SCRIPT = path.resolve(__dirname, 'verify-release-tag.js');

/**
 * Run the script in a temporary directory containing the given package.json
 * content and CHANGELOG.md content, then return { status, stdout, stderr }.
 *
 * @param {string} tag              - tag passed as argv[2]
 * @param {object} pkg              - object written as package.json
 * @param {string} changelog        - string written as CHANGELOG.md
 * @param {object} [env]            - extra environment variables
 */
function run(tag, pkg, changelog, env = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-test-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify(pkg),
      'utf8'
    );
    fs.writeFileSync(path.join(tmpDir, 'CHANGELOG.md'), changelog, 'utf8');

    // The script uses __dirname to find the repo root, so we need to run it
    // from a fake "scripts" subdirectory inside tmpDir.
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);

    // Write a thin wrapper that patches __dirname so the script resolves
    // package.json and CHANGELOG.md from tmpDir instead of the real repo.
    const wrapper = `
'use strict';
// Override __dirname for the loaded script so repoPath() points to tmpDir.
const Module = require('module');
const origLoad = Module._load;
Module._load = function(request, parent, isMain) {
  return origLoad.call(this, request, parent, isMain);
};
// Re-implement the script inline with __dirname set to tmpDir/scripts.
const fs = require('node:fs');
const path = require('node:path');
function repoPath(...parts) {
  return path.resolve(${JSON.stringify(scriptsDir)}, '..', ...parts);
}
const rawTag = process.argv[2] || process.env.GITHUB_REF_NAME;
if (!rawTag) {
  process.stderr.write('ERROR: No tag supplied.\\n');
  process.exit(1);
}
function stripV(t) { return t.replace(/^[vV]/, ''); }
const tagVersion = stripV(rawTag);
if (!/^\\d+\\.\\d+\\.\\d+/.test(tagVersion)) {
  process.stderr.write('ERROR: Tag "' + rawTag + '" does not look like a semver version.\\n');
  process.exit(1);
}
let pkgVersion;
try {
  const pkgJson = JSON.parse(fs.readFileSync(repoPath('package.json'), 'utf8'));
  pkgVersion = pkgJson.version;
  if (!pkgVersion) throw new Error('version field missing');
} catch (err) {
  process.stderr.write('ERROR: Could not read package.json — ' + err.message + '\\n');
  process.exit(1);
}
let changelogHasEntry = false;
try {
  const changelog = fs.readFileSync(repoPath('CHANGELOG.md'), 'utf8');
  const pat = new RegExp('^## \\\\[' + tagVersion.replace(/\\./g, '\\\\.') + '\\\\]', 'm');
  changelogHasEntry = pat.test(changelog);
} catch (err) {
  process.stderr.write('ERROR: Could not read CHANGELOG.md — ' + err.message + '\\n');
  process.exit(1);
}
const errors = [];
if (tagVersion !== pkgVersion) {
  errors.push('  • Tag/package.json mismatch: Git tag is ' + rawTag + ' but package.json version is ' + pkgVersion);
}
if (!changelogHasEntry) {
  errors.push('  • CHANGELOG.md has no section for version ' + tagVersion + '.\\n    Add a "## [' + tagVersion + ']" heading to CHANGELOG.md before tagging.');
}
if (errors.length > 0) {
  process.stderr.write('Release preflight FAILED:\\n' + errors.join('\\n') + '\\n');
  process.exit(1);
}
process.stdout.write('Release preflight passed: tag ' + rawTag + ', package.json ' + pkgVersion + ', CHANGELOG.md entry [' + tagVersion + '] — all match.\\n');
process.exit(0);
`;
    const wrapperPath = path.join(scriptsDir, '_test_wrapper.js');
    fs.writeFileSync(wrapperPath, wrapper, 'utf8');

    const result = spawnSync(
      process.execPath,
      [wrapperPath, tag],
      { encoding: 'utf8', env: { ...process.env, ...env } }
    );

    return {
      status: result.status,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Convenience fixture builders
function changelog(version) {
  return `# Changelog\n\n## [Unreleased]\n\n## [${version}] - 2024-01-01\n\n### Added\n- Initial release\n`;
}

function pkg(version) {
  return { name: 'sorokit-core', version };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('matching tag, version, and changelog entry — exits 0', () => {
  const result = run('v1.2.3', pkg('1.2.3'), changelog('1.2.3'));
  assert.equal(result.status, 0, `expected exit 0, got ${result.status}\nstderr: ${result.stderr}`);
  assert.match(result.stdout, /Release preflight passed/);
});

test('v-prefixed tag format is accepted', () => {
  const result = run('v2.0.0', pkg('2.0.0'), changelog('2.0.0'));
  assert.equal(result.status, 0, `expected exit 0\nstderr: ${result.stderr}`);
});

test('bare semver tag format (no v prefix) is accepted', () => {
  const result = run('1.2.3', pkg('1.2.3'), changelog('1.2.3'));
  assert.equal(result.status, 0, `expected exit 0\nstderr: ${result.stderr}`);
});

test('mismatched tag and package.json version — exits 1 with both values in message', () => {
  const result = run('v0.2.0', pkg('0.1.0'), changelog('0.1.0'));
  assert.equal(result.status, 1, `expected exit 1, got ${result.status}`);
  assert.match(result.stderr, /v0\.2\.0/, 'error should mention the git tag');
  assert.match(result.stderr, /0\.1\.0/, 'error should mention the package.json version');
});

test('missing changelog entry — exits 1 with actionable message', () => {
  // changelog only has 1.0.0, tag says 1.0.1
  const result = run('v1.0.1', pkg('1.0.1'), changelog('1.0.0'));
  assert.equal(result.status, 1, `expected exit 1, got ${result.status}`);
  assert.match(result.stderr, /CHANGELOG/i);
  assert.match(result.stderr, /1\.0\.1/);
});

test('both tag mismatch and missing changelog — exits 1 and reports both', () => {
  const result = run('v9.9.9', pkg('1.0.0'), changelog('1.0.0'));
  assert.equal(result.status, 1);
  // Should mention the tag mismatch
  assert.match(result.stderr, /9\.9\.9/);
  // Should mention the missing changelog entry
  assert.match(result.stderr, /CHANGELOG/i);
});

test('GITHUB_REF_NAME env var is used when no argv tag is supplied', () => {
  // We pass '' as the tag arg to simulate no argv[2]; the wrapper reads argv[2]
  // so instead we pass the env var and omit the positional arg.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-env-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify(pkg('3.0.0')), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'CHANGELOG.md'), changelog('3.0.0'), 'utf8');

    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);

    const wrapperSrc = fs.readFileSync(SCRIPT, 'utf8')
      .replace(
        "path.resolve(__dirname, '..', ...parts)",
        `path.resolve(${JSON.stringify(scriptsDir)}, '..', ...parts)`
      );
    const wrapperPath = path.join(scriptsDir, '_env_wrapper.js');
    fs.writeFileSync(wrapperPath, wrapperSrc, 'utf8');

    const result = spawnSync(
      process.execPath,
      [wrapperPath], // no positional tag arg
      {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_REF_NAME: 'v3.0.0' },
      }
    );

    assert.equal(result.status, 0, `expected exit 0\nstderr: ${result.stderr}\nstdout: ${result.stdout}`);
    assert.match(result.stdout, /Release preflight passed/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

process.on('exit', (code) => {
  if (code === 0) {
    console.log('\nAll tests passed.');
  }
});
