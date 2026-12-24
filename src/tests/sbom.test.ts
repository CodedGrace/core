/**
 * sbom.test.ts
 *
 * Validates the SBOM workflow configuration and the generate-sbom script
 * without running the full generation (which requires network access on the
 * first npx invocation).
 *
 * Related: issue #300
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = process.cwd();
const WORKFLOW = resolve(ROOT, ".github/workflows/sbom.yml");
const SCRIPT = resolve(ROOT, "scripts/generate-sbom.mjs");
const PKG = resolve(ROOT, "package.json");

// ── Workflow file ─────────────────────────────────────────────────────────────

describe("sbom workflow", () => {
  let raw: string;

  it("workflow file exists", () => {
    expect(existsSync(WORKFLOW)).toBe(true);
    raw = readFileSync(WORKFLOW, "utf8");
  });

  it("triggers only on published releases, not pull_request", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("release:");
    expect(raw).toContain("published");
    expect(raw).not.toContain("pull_request");
  });

  it("requests contents:write and nothing more privileged", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("contents: write");
    // id-token should not be granted (not needed for SBOM upload)
    expect(raw).not.toContain("id-token: write");
  });

  it("uses CycloneDX npm generator", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("@cyclonedx/cyclonedx-npm");
  });

  it("produces JSON output format", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("--output-format JSON");
  });

  it("uses --output-reproducible for deterministic output", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("--output-reproducible");
  });

  it("uses --package-lock-only so output depends only on the lockfile", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("--package-lock-only");
  });

  it("validates the generated file is non-empty before upload", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    // The workflow must check for empty output — no silent failures.
    expect(raw).toContain("is empty");
  });

  it("uploads asset to the release", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("gh release upload");
  });

  it("also uploads as a workflow artifact with 90-day retention", () => {
    raw = readFileSync(WORKFLOW, "utf8");
    expect(raw).toContain("upload-artifact");
    expect(raw).toContain("retention-days: 90");
  });
});

// ── Generation script ─────────────────────────────────────────────────────────

describe("generate-sbom script", () => {
  let src: string;

  it("script file exists", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    src = readFileSync(SCRIPT, "utf8");
  });

  it("checks for package-lock.json before running", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("package-lock.json");
  });

  it("exits with code 1 on empty output", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("process.exit(1)");
  });

  it("validates the JSON is parseable and has components", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("components");
  });
});

// ── package.json integration ──────────────────────────────────────────────────

describe("package.json sbom script", () => {
  it('defines a "sbom" script entry', () => {
    const pkg = JSON.parse(readFileSync(PKG, "utf8"));
    expect(pkg.scripts).toHaveProperty("sbom");
    expect(pkg.scripts.sbom).toContain("generate-sbom");
  });
});

// ── Boundary: lockfile presence ───────────────────────────────────────────────

describe("boundary – lockfile", () => {
  it("package-lock.json exists at repo root (required for SBOM generation)", () => {
    expect(existsSync(resolve(ROOT, "package-lock.json"))).toBe(true);
  });

  it("lockfile is non-empty", () => {
    const content = readFileSync(resolve(ROOT, "package-lock.json"), "utf8");
    expect(content.length).toBeGreaterThan(100);
  });
});
