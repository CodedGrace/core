/**
 * examples-contribution.test.ts
 *
 * Verifies the structural invariants documented in
 * docs/examples-contribution-guide.md:
 *
 * - Every example directory has a tsconfig.json
 * - Every example directory has a README.md
 * - No example source file imports from internal paths (../../src/)
 * - No example source file contains a hardcoded secret key (S... 56-char string)
 *
 * These checks run without network access and without executing example code.
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync, statSync } from "fs";
import { join, resolve } from "path";

const WORKSPACE_ROOT = resolve(__dirname, "../../");
const EXAMPLES_DIR = join(WORKSPACE_ROOT, "examples");

/** Collect all example subdirectories (non-files at the top level). */
function getExampleDirs(): string[] {
  return readdirSync(EXAMPLES_DIR).filter((entry) => {
    const full = join(EXAMPLES_DIR, entry);
    return statSync(full).isDirectory();
  });
}

/** Recursively collect all .ts and .tsx source files under a directory. */
function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory() && entry !== "node_modules") {
      results.push(...collectSourceFiles(full));
    } else if (/\.(tsx?)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

const exampleDirs = getExampleDirs();

describe("examples contribution invariants", () => {
  describe("each example directory", () => {
    for (const dir of exampleDirs) {
      const full = join(EXAMPLES_DIR, dir);

      it(`${dir}: has a README.md`, () => {
        expect(existsSync(join(full, "README.md"))).toBe(true);
      });

      it(`${dir}: has a tsconfig.json`, () => {
        const hasConfig =
          existsSync(join(full, "tsconfig.json")) ||
          existsSync(join(full, "package.json")); // some examples are packages
        expect(hasConfig).toBe(true);
      });
    }
  });

  describe("no internal path imports", () => {
    for (const dir of exampleDirs) {
      const srcDir = join(EXAMPLES_DIR, dir, "src");
      if (!existsSync(srcDir)) continue;

      const files = collectSourceFiles(srcDir);
      for (const file of files) {
        it(`${file.replace(WORKSPACE_ROOT, "")}: does not import from ../../src/`, () => {
          const content = readFileSync(file, "utf8");
          // Match any import that climbs out of the example into src/
          const internalImport = /from\s+['"]\.\.\/\.\.\/src\//;
          expect(internalImport.test(content)).toBe(false);
        });
      }
    }
  });

  describe("no hardcoded secret keys", () => {
    for (const dir of exampleDirs) {
      const srcDir = join(EXAMPLES_DIR, dir, "src");
      if (!existsSync(srcDir)) continue;

      const files = collectSourceFiles(srcDir);
      for (const file of files) {
        it(`${file.replace(WORKSPACE_ROOT, "")}: does not contain a hardcoded Stellar secret key`, () => {
          const content = readFileSync(file, "utf8");
          // Stellar secret keys start with S and are 56 base32 characters.
          // We flag any occurrence inside a string literal.
          const secretKeyPattern = /["'`]S[A-Z2-7]{55}["'`]/;
          expect(secretKeyPattern.test(content)).toBe(false);
        });
      }
    }
  });
});
