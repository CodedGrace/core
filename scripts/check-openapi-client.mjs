#!/usr/bin/env node
/**
 * scripts/check-openapi-client.mjs
 *
 * Verifies that the generated API client types are in sync with the
 * OpenAPI schema by checking that the schema version comment in the
 * generated file matches the info.version in the schema source.
 *
 * Usage:
 *   node scripts/check-openapi-client.mjs
 *
 * Exit code 0: in sync. Exit code 1: out of sync (regenerate required).
 *
 * Full regeneration:
 *   npx openapi-typescript apps/server/src/routes/openapi.ts \
 *     --output examples/api-clients/generated/api.d.ts
 */

import { readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const schemaPath = resolve(root, "apps/server/src/routes/openapi.ts");
const generatedPath = resolve(root, "examples/api-clients/generated/api.d.ts");

if (!existsSync(schemaPath)) {
  console.error(`Schema file not found: ${schemaPath}`);
  process.exit(1);
}

if (!existsSync(generatedPath)) {
  console.error(
    `Generated client not found: ${generatedPath}\n` +
      `Run: npx openapi-typescript ${schemaPath} --output ${generatedPath}`,
  );
  process.exit(1);
}

const schemaSource = readFileSync(schemaPath, "utf8");
const generatedSource = readFileSync(generatedPath, "utf8");

// Extract schema version from source file.
const versionMatch = schemaSource.match(/version:\s*["']([^"']+)["']/);
if (!versionMatch) {
  console.error("Could not parse version from schema source.");
  process.exit(1);
}
const schemaVersion = versionMatch[1];

// Check the generated file contains the schema version.
if (!generatedSource.includes(`Schema version: ${schemaVersion}`)) {
  console.error(
    `Generated client is out of sync with schema version ${schemaVersion}.\n` +
      `Regenerate with:\n` +
      `  npx openapi-typescript apps/server/src/routes/openapi.ts \\\n` +
      `    --output examples/api-clients/generated/api.d.ts\n` +
      `Then commit the updated generated file.`,
  );
  process.exit(1);
}

console.log(`✓ Generated client is in sync with schema version ${schemaVersion}.`);
process.exit(0);
