#!/usr/bin/env bash
set -euo pipefail

consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
corepack yarn pack --out "$consumer/sdk.tgz"
node - "$consumer" <<'NODE'
const fs = require('node:fs')
const pkg = require('./package.json')
fs.writeFileSync(process.argv[2] + '/package.json', JSON.stringify({
  private: true,
  packageManager: pkg.packageManager,
  dependencies: {
    [pkg.name]: 'file:./sdk.tgz',
    '@stellar/stellar-sdk': pkg.peerDependencies['@stellar/stellar-sdk']
  }
}))
fs.writeFileSync(process.argv[2] + '/expected.json', JSON.stringify(pkg.exports))
NODE

cd "$consumer"
# Only this disposable consumer starts without a lockfile.
YARN_NODE_LINKER=node-modules YARN_ENABLE_IMMUTABLE_INSTALLS=false \
  corepack yarn install --mode=skip-build
node --input-type=module <<'NODE'
import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const expected = require('./expected.json')
const root = './node_modules/sorokit-core/'
const installed = JSON.parse(readFileSync(root + 'package.json', 'utf8'))
assert.deepEqual(installed.exports, expected, 'Packed exports differ from source')
assert.ok(expected['.'], 'Missing root export')
for (const [key, targets] of Object.entries(expected)) {
  const specifier = key.replace(/^\./, 'sorokit-core')
  for (const condition of ['types', 'import', 'require']) {
    const file = targets[condition]
    assert.ok(file && statSync(root + file, { throwIfNoEntry: false })?.isFile(),
      `${specifier} missing ${condition} target: ${file}`)
  }
  console.log('Loading', specifier)
  await import(specifier)
  require(specifier)
}
NODE
