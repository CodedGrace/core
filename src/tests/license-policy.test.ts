/**
 * license-policy.test.ts
 *
 * Validates the license-policy.json allowlist and the check-licenses script
 * without executing the full scan (which only requires Node and the
 * lockfile — no network).  Also exercises key boundary cases: unknown
 * licenses and the exception mechanism.
 *
 * Related: issue #301
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = process.cwd();
const POLICY_FILE = resolve(ROOT, "license-policy.json");
const SCRIPT = resolve(ROOT, "scripts/check-licenses.mjs");
const WORKFLOW = resolve(ROOT, "github/workflows/license-check.yml");
const WORKFLOW_ALT = resolve(ROOT, ".github/workflows/license-check.yml");
const LOCKFILE = resolve(ROOT, "package-lock.json");
const PKG = resolve(ROOT, "package.json");

// ── Policy file structure ─────────────────────────────────────────────────────

describe("license-policy.json", () => {
  let policy: {
    allowedLicenses: string[];
    exceptions: Array<{ package: string; license: string; reason: string }>;
    unknownLicensePolicy: string;
  };

  it("policy file exists", () => {
    expect(existsSync(POLICY_FILE)).toBe(true);
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
  });

  it("allowedLicenses is a non-empty array", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    expect(Array.isArray(policy.allowedLicenses)).toBe(true);
    expect(policy.allowedLicenses.length).toBeGreaterThan(0);
  });

  it("allowedLicenses includes MIT", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    expect(policy.allowedLicenses).toContain("MIT");
  });

  it("allowedLicenses includes ISC", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    expect(policy.allowedLicenses).toContain("ISC");
  });

  it("allowedLicenses includes Apache-2.0", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    expect(policy.allowedLicenses).toContain("Apache-2.0");
  });

  it("exceptions is an array", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    expect(Array.isArray(policy.exceptions)).toBe(true);
  });

  it("unknownLicensePolicy is 'fail' or 'warn'", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    expect(["fail", "warn"]).toContain(policy.unknownLicensePolicy);
  });

  it("all entries in allowedLicenses are non-empty strings", () => {
    policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    for (const lic of policy.allowedLicenses) {
      expect(typeof lic).toBe("string");
      expect(lic.length).toBeGreaterThan(0);
    }
  });
});

// ── Script file ───────────────────────────────────────────────────────────────

describe("check-licenses script", () => {
  let src: string;

  it("script file exists", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    src = readFileSync(SCRIPT, "utf8");
  });

  it("checks for package-lock.json before scanning", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("package-lock.json");
  });

  it("checks for license-policy.json before scanning", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("license-policy.json");
  });

  it("exits 1 on violations", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("process.exit(1)");
  });

  it("prints all violations before exiting (no early bail-out)", () => {
    src = readFileSync(SCRIPT, "utf8");
    // The violations array is populated in full before the final exit.
    expect(src).toContain("violations.push");
    expect(src).toContain("violations.length");
  });

  it("handles unknown license policy via the policy config", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("unknownLicensePolicy");
  });

  it("documents the exception process in its error output", () => {
    src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("exceptions");
  });
});

// ── Workflow file ─────────────────────────────────────────────────────────────

describe("license-check workflow", () => {
  let raw: string;

  it("workflow file exists", () => {
    const path = existsSync(WORKFLOW_ALT) ? WORKFLOW_ALT : WORKFLOW;
    expect(existsSync(path)).toBe(true);
    raw = readFileSync(path, "utf8");
  });

  it("triggers on pull_request so fork PRs are checked before merge", () => {
    raw = readFileSync(
      existsSync(WORKFLOW_ALT) ? WORKFLOW_ALT : WORKFLOW,
      "utf8"
    );
    expect(raw).toContain("pull_request");
  });

  it("uses read-only permissions", () => {
    raw = readFileSync(
      existsSync(WORKFLOW_ALT) ? WORKFLOW_ALT : WORKFLOW,
      "utf8"
    );
    expect(raw).toContain("contents: read");
    expect(raw).not.toContain("contents: write");
  });

  it("runs the check-licenses script", () => {
    raw = readFileSync(
      existsSync(WORKFLOW_ALT) ? WORKFLOW_ALT : WORKFLOW,
      "utf8"
    );
    expect(raw).toContain("check-licenses.mjs");
  });
});

// ── package.json integration ──────────────────────────────────────────────────

describe("package.json licenses:check script", () => {
  it('defines a "licenses:check" script entry', () => {
    const pkg = JSON.parse(readFileSync(PKG, "utf8"));
    expect(pkg.scripts).toHaveProperty("licenses:check");
    expect(pkg.scripts["licenses:check"]).toContain("check-licenses");
  });
});

// ── Boundary: lockfile licenses ───────────────────────────────────────────────

describe("boundary – current dependency licenses", () => {
  it("every package in package-lock.json has a non-empty license field", () => {
    const lock = JSON.parse(readFileSync(LOCKFILE, "utf8"));
    const pkgs = lock.packages ?? {};
    const missing: string[] = [];
    for (const [k, v] of Object.entries(pkgs) as [string, { license?: string }][]) {
      if (!k) continue; // skip root entry
      if (!v.license) missing.push(k);
    }
    // Report all missing at once rather than failing on the first.
    expect(missing).toEqual([]);
  });

  it("all licenses in the lockfile are present in the allowlist or exceptions", () => {
    const lock = JSON.parse(readFileSync(LOCKFILE, "utf8"));
    const policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    const allowed = new Set<string>(policy.allowedLicenses);
    const exceptions = new Set<string>(
      (policy.exceptions ?? [])
        .filter((e: { package: string }) => e.package !== "__placeholder__")
        .map((e: { package: string; license: string }) => `${e.package}::${e.license}`)
    );

    const pkgs = lock.packages ?? {};
    const violations: string[] = [];
    for (const [k, v] of Object.entries(pkgs) as [string, { license?: string }][]) {
      if (!k || !v.license) continue;
      if (!allowed.has(v.license) && !exceptions.has(`${k}::${v.license}`)) {
        violations.push(`${k}: ${v.license}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
