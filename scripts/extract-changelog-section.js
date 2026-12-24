#!/usr/bin/env node
/**
 * extract-changelog-section.js
 *
 * Extracts a version-specific section from CHANGELOG.md.
 *
 * Usage:
 *   node scripts/extract-changelog-section.js <version>
 *
 * <version> may be provided with or without a leading "v" (e.g. "0.1.0" or "v0.1.0").
 *
 * Exits 0 and prints the section text on success.
 * Exits 1 with a clear error message if the section is not found.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const version = process.argv[2];

if (!version) {
  console.error('Error: version argument is required.');
  console.error('Usage: node scripts/extract-changelog-section.js <version>');
  process.exit(1);
}

// Normalize: strip a leading "v" so we can match both "0.1.0" and "v0.1.0".
const bare = version.replace(/^v/, '');

const changelogPath = path.resolve(__dirname, '..', 'CHANGELOG.md');

if (!fs.existsSync(changelogPath)) {
  console.error(`Error: CHANGELOG.md not found at ${changelogPath}`);
  process.exit(1);
}

const content = fs.readFileSync(changelogPath, 'utf8');
const lines = content.split('\n');

// Match a heading like:  ## [0.1.0]  or  ## [v0.1.0]  (optionally followed by a date)
// The regex is anchored to the start of the line and is case-sensitive for the bracket form.
const headingRe = /^## \[v?([^\]]+)\]/;

let insideSection = false;
const sectionLines = [];

for (const line of lines) {
  const match = line.match(headingRe);

  if (match) {
    if (insideSection) {
      // We hit the next section — stop collecting.
      break;
    }
    if (match[1] === bare) {
      insideSection = true;
      sectionLines.push(line);
    }
    // Any other heading while not yet inside: skip.
  } else if (insideSection) {
    sectionLines.push(line);
  }
}

if (!insideSection) {
  console.error(
    `Error: no changelog section found for version "${version}" (looked for "## [${bare}]" or "## [v${bare}]").`
  );
  process.exit(1);
}

// Trim trailing blank lines for a clean release-notes body.
let end = sectionLines.length;
while (end > 0 && sectionLines[end - 1].trim() === '') {
  end--;
}

console.log(sectionLines.slice(0, end).join('\n'));
process.exit(0);
