/**
 * Unit tests for the Stellar SDK compatibility check script logic (#305).
 *
 * These tests cover version parsing and comparison utilities without any
 * network calls or file-system side effects beyond reading package.json.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

const root = join(__dirname, "..");

// ---------------------------------------------------------------------------
// Helpers duplicated here so the tests are self-contained and don't import
// the ESM-only script directly.
// ---------------------------------------------------------------------------

/** Strip leading semver range operators (^, ~, >=, =) from a version string. */
function stripRange(version: string): string {
  return version.replace(/^[^0-9]*/, "");
}

/** Return true when `version` is a bare semver (no dist-tag, no range). */
function isBareVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+/.test(version);
}

/**
 * Compare two semver strings.
 * Returns -1, 0, or 1 (like Array.prototype.sort comparator).
 */
function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const parse = (v: string) => v.split(".").map(Number);
  const [aMajor, aMinor, aPatch] = parse(a);
  const [bMajor, bMinor, bPatch] = parse(b);

  if (aMajor !== bMajor) return aMajor > bMajor ? 1 : -1;
  if (aMinor !== bMinor) return aMinor > bMinor ? 1 : -1;
  if (aPatch !== bPatch) return aPatch > bPatch ? 1 : -1;
  return 0;
}

/** Describe the relationship between the pinned and tested version. */
function describeVersionDelta(
  pinned: string,
  tested: string
): "same" | "patch" | "minor" | "major" | "downgrade" {
  const cmp = compareSemver(tested, pinned);
  if (cmp === 0) return "same";
  if (cmp < 0) return "downgrade";

  const [pMajor, pMinor] = pinned.split(".").map(Number);
  const [tMajor, tMinor] = tested.split(".").map(Number);

  if (tMajor !== pMajor) return "major";
  if (tMinor !== pMinor) return "minor";
  return "patch";
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("stripRange", () => {
  it("removes ^ prefix", () => {
    expect(stripRange("^13.3.0")).toBe("13.3.0");
  });

  it("removes ~ prefix", () => {
    expect(stripRange("~13.3.0")).toBe("13.3.0");
  });

  it("removes >= prefix", () => {
    expect(stripRange(">=13.3.0")).toBe("13.3.0");
  });

  it("removes = prefix", () => {
    expect(stripRange("=13.3.0")).toBe("13.3.0");
  });

  it("leaves bare versions unchanged", () => {
    expect(stripRange("13.3.0")).toBe("13.3.0");
  });

  it("handles pre-release identifiers", () => {
    expect(stripRange("^13.3.0-beta.1")).toBe("13.3.0-beta.1");
  });
});

describe("isBareVersion", () => {
  it("recognises a bare semver", () => {
    expect(isBareVersion("13.3.0")).toBe(true);
  });

  it("rejects a dist-tag", () => {
    expect(isBareVersion("latest")).toBe(false);
  });

  it("rejects a range", () => {
    expect(isBareVersion("^13.3.0")).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(isBareVersion("")).toBe(false);
  });
});

describe("compareSemver", () => {
  it("returns 0 for equal versions", () => {
    expect(compareSemver("13.3.0", "13.3.0")).toBe(0);
  });

  it("returns 1 when first is greater (patch)", () => {
    expect(compareSemver("13.3.1", "13.3.0")).toBe(1);
  });

  it("returns -1 when first is smaller (patch)", () => {
    expect(compareSemver("13.3.0", "13.3.1")).toBe(-1);
  });

  it("compares minor versions correctly", () => {
    expect(compareSemver("13.4.0", "13.3.0")).toBe(1);
    expect(compareSemver("13.3.0", "13.4.0")).toBe(-1);
  });

  it("compares major versions correctly", () => {
    expect(compareSemver("14.0.0", "13.9.9")).toBe(1);
    expect(compareSemver("12.0.0", "13.0.0")).toBe(-1);
  });
});

describe("describeVersionDelta", () => {
  const PINNED = "13.3.0";

  it("returns 'same' for identical versions", () => {
    expect(describeVersionDelta(PINNED, "13.3.0")).toBe("same");
  });

  it("returns 'patch' for a patch bump", () => {
    expect(describeVersionDelta(PINNED, "13.3.1")).toBe("patch");
  });

  it("returns 'minor' for a minor bump", () => {
    expect(describeVersionDelta(PINNED, "13.4.0")).toBe("minor");
  });

  it("returns 'major' for a major bump", () => {
    expect(describeVersionDelta(PINNED, "14.0.0")).toBe("major");
  });

  it("returns 'downgrade' when tested is older than pinned", () => {
    expect(describeVersionDelta(PINNED, "13.2.0")).toBe("downgrade");
  });
});

describe("package.json Stellar SDK pin", () => {
  const pkg = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8")
  );

  it("devDependencies pins @stellar/stellar-sdk", () => {
    expect(pkg.devDependencies?.["@stellar/stellar-sdk"]).toBeDefined();
  });

  it("peerDependencies declares @stellar/stellar-sdk", () => {
    expect(pkg.peerDependencies?.["@stellar/stellar-sdk"]).toBeDefined();
  });

  it("devDependencies pin is a bare version (no range operator)", () => {
    const raw = pkg.devDependencies?.["@stellar/stellar-sdk"] ?? "";
    expect(isBareVersion(raw)).toBe(true);
  });

  it("devDependencies and peerDependencies agree on the pinned version", () => {
    const dev = stripRange(pkg.devDependencies?.["@stellar/stellar-sdk"] ?? "");
    const peer = stripRange(
      pkg.peerDependencies?.["@stellar/stellar-sdk"] ?? ""
    );
    expect(dev).toBe(peer);
  });
});

describe("workflow file exists and is well-formed", () => {
  const workflowPath = join(
    root,
    ".github/workflows/stellar-sdk-compat.yml"
  );

  it("stellar-sdk-compat.yml exists", () => {
    expect(existsSync(workflowPath)).toBe(true);
  });

  it("contains a weekly cron schedule", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("cron:");
    // Monday at 09:00 UTC
    expect(content).toContain("0 9 * * 1");
  });

  it("supports workflow_dispatch", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("workflow_dispatch");
  });

  it("declares sdk_version input", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("sdk_version");
  });

  it("uses contents: read permissions only", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("contents: read");
    expect(content).not.toContain("contents: write");
  });

  it("uses --no-immutable for install", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("--no-immutable");
  });

  it("uploads a compatibility report artifact", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("upload-artifact");
    expect(content).toContain("compat-report");
  });

  it("uses actions/checkout@v4", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("actions/checkout@v4");
  });

  it("uses actions/setup-node@v4", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("actions/setup-node@v4");
  });

  it("uses actions/cache@v4", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("actions/cache@v4");
  });

  it("uses actions/upload-artifact@v4", () => {
    const content = readFileSync(workflowPath, "utf8");
    expect(content).toContain("actions/upload-artifact@v4");
  });
});

describe("check-stellar-sdk-compat.mjs script exists", () => {
  it("script file is present", () => {
    expect(
      existsSync(join(root, "scripts/check-stellar-sdk-compat.mjs"))
    ).toBe(true);
  });

  it("script contains --resolve-only flag handling", () => {
    const content = readFileSync(
      join(root, "scripts/check-stellar-sdk-compat.mjs"),
      "utf8"
    );
    expect(content).toContain("resolve-only");
  });

  it("script reads pinned version from package.json", () => {
    const content = readFileSync(
      join(root, "scripts/check-stellar-sdk-compat.mjs"),
      "utf8"
    );
    expect(content).toContain("package.json");
    expect(content).toContain("pinnedVersion");
  });

  it("script outputs pinned_version and target_version", () => {
    const content = readFileSync(
      join(root, "scripts/check-stellar-sdk-compat.mjs"),
      "utf8"
    );
    expect(content).toContain("pinned_version");
    expect(content).toContain("target_version");
  });
});
