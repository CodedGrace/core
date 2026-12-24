/**
 * node-matrix.test.ts
 *
 * Validates that the Node.js matrix workflow file is structurally correct and
 * targets the versions declared as supported.  This runs in CI under every
 * matrix entry, so a misconfigured version list is caught immediately.
 *
 * Related: issue #294
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const WORKFLOW_PATH = resolve(
  process.cwd(),
  ".github/workflows/node-matrix.yml"
);

const SUPPORTED_VERSIONS = ["18", "20", "22"];

describe("node-matrix workflow", () => {
  let raw: string;

  it("workflow file exists", () => {
    expect(() => {
      raw = readFileSync(WORKFLOW_PATH, "utf8");
    }).not.toThrow();
  });

  it("declares all supported Node.js versions", () => {
    raw = readFileSync(WORKFLOW_PATH, "utf8");
    for (const v of SUPPORTED_VERSIONS) {
      expect(raw).toContain(`"${v}"`);
    }
  });

  it("includes both typecheck and test jobs in the matrix", () => {
    raw = readFileSync(WORKFLOW_PATH, "utf8");
    expect(raw).toContain("typecheck");
    expect(raw).toContain("test");
  });

  it("sets fail-fast to false so all matrix entries are reported", () => {
    raw = readFileSync(WORKFLOW_PATH, "utf8");
    expect(raw).toContain("fail-fast: false");
  });

  it("does not include build or release-only steps", () => {
    raw = readFileSync(WORKFLOW_PATH, "utf8");
    // The matrix must not duplicate the release/build job from ci.yml.
    expect(raw).not.toContain("npm run build");
  });

  it("current process is running on a declared supported version", () => {
    const major = process.versions.node.split(".")[0];
    expect(SUPPORTED_VERSIONS).toContain(major);
  });
});
