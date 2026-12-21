/**
 * Contract migration advisory tests (#371).
 *
 * Covers direct and multi-step version changes, unknown versus unsupported
 * transitions, snapshot-based advisory derivation, and the guarantee that
 * recommendations never execute anything.
 */

import { describe, expect, it } from "vitest";
import {
  compareDeclaredContractVersions,
  contractMigrationAdvisoryFromSnapshots,
  formatContractMigrationAdvisory,
  parseDeclaredContractVersion,
  recommendContractMigrationAdvisory,
} from "./contractMigrationAdvisory";
import type { DeclaredContractMigrationStep } from "./contractMigrationAdvisory";

function step(
  fromVersion: string,
  toVersion: string,
  overrides: Partial<DeclaredContractMigrationStep> = {},
): DeclaredContractMigrationStep {
  return {
    fromVersion,
    toVersion,
    summary: `Hop ${fromVersion} to ${toVersion}`,
    stateActions: [`Migrate stored state for ${toVersion}`],
    apiActions: [`Update call sites for ${toVersion}`],
    breaking: false,
    ...overrides,
  };
}

const RECIPES: DeclaredContractMigrationStep[] = [
  step("1.0.0", "1.1.0"),
  step("1.1.0", "2.0.0", {
    summary: "Router interface renamed",
    stateActions: ["Re-key cached pair addresses to the new router address"],
    apiActions: ["Replace buildSwapTransaction with buildPathPayment"],
    breaking: true,
  }),
  step("2.0.0", "2.1.0"),
];

describe("parseDeclaredContractVersion", () => {
  it("parses bare, two-part, three-part, and v-prefixed declarations", () => {
    expect(parseDeclaredContractVersion("2")).toMatchObject({
      major: 2,
      minor: 0,
      patch: 0,
    });
    expect(parseDeclaredContractVersion("1.2")).toMatchObject({
      major: 1,
      minor: 2,
      patch: 0,
    });
    expect(parseDeclaredContractVersion("v1.2.3")).toMatchObject({
      major: 1,
      minor: 2,
      patch: 3,
    });
    expect(parseDeclaredContractVersion("v1.2.3")?.raw).toBe("v1.2.3");
  });

  it("returns null for missing or unparseable metadata", () => {
    for (const value of [null, undefined, "", "latest", "1.x", "1.2.3.4", 7]) {
      expect(parseDeclaredContractVersion(value)).toBeNull();
    }
  });
});

describe("compareDeclaredContractVersions", () => {
  it("orders versions and reports equality", () => {
    const older = parseDeclaredContractVersion("1.9.0");
    const newer = parseDeclaredContractVersion("2.0.0");
    const same = parseDeclaredContractVersion("2.0.0");
    expect(older && newer ? compareDeclaredContractVersions(older, newer) < 0 : false).toBe(true);
    expect(newer && same ? compareDeclaredContractVersions(newer, same) === 0 : false).toBe(true);
  });
});

describe("recommendContractMigrationAdvisory", () => {
  it("reports current when declared versions match", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "1.1.0",
      targetVersion: "1.1.0",
      steps: RECIPES,
    });
    expect(advisory.status).toBe("current");
    expect(advisory.requiresManualMigration).toBe(true);
    expect(advisory.breaking).toBe(false);
    expect(advisory.steps).toHaveLength(0);
  });

  it("resolves a direct single-hop transition", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "1.1.0",
      steps: RECIPES,
    });
    expect(advisory.status).toBe("advised");
    expect(advisory.path).toEqual(["1.0.0", "1.1.0"]);
    expect(advisory.steps).toHaveLength(1);
    expect(advisory.steps[0]?.toVersion).toBe("1.1.0");
    expect(advisory.steps[0]?.stateActions[0]).toContain("Migrate stored state");
    expect(advisory.steps[0]?.apiActions[0]).toContain("Update call sites");
    expect(advisory.breaking).toBe(false);
  });

  it("resolves a multi-step transition through the declared chain", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "2.1.0",
      steps: RECIPES,
    });
    expect(advisory.status).toBe("advised");
    expect(advisory.path).toEqual(["1.0.0", "1.1.0", "2.0.0", "2.1.0"]);
    expect(advisory.steps.map((entry) => entry.toVersion)).toEqual([
      "1.1.0",
      "2.0.0",
      "2.1.0",
    ]);
    expect(advisory.breaking).toBe(true);
    expect(
      advisory.steps[1]?.apiActions.join(" "),
    ).toContain("buildPathPayment");
    expect(advisory.steps[1]?.stateActions.join(" ")).toContain(
      "Re-key cached pair addresses",
    );
  });

  it("prefers the shorter declared chain when two exist", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "2.0.0",
      steps: [
        ...RECIPES,
        step("1.0.0", "2.0.0", { summary: "Direct shortcut" }),
      ],
    });
    expect(advisory.status).toBe("advised");
    expect(advisory.steps).toHaveLength(1);
    expect(advisory.steps[0]?.summary).toBe("Direct shortcut");
  });

  it("classifies unparseable or missing version metadata as unknown-version", () => {
    const missingBoth = recommendContractMigrationAdvisory({
      currentVersion: null,
      targetVersion: undefined,
      steps: RECIPES,
    });
    expect(missingBoth.status).toBe("unknown-version");
    expect(missingBoth.reason).toContain("currentVersion");

    const badTarget = recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "soon",
      steps: RECIPES,
    });
    expect(badTarget.status).toBe("unknown-version");
    expect(badTarget.reason).toContain("targetVersion");
    expect(badTarget.targetVersion).toBe("soon");
  });

  it("classifies a forward jump without a complete chain as unknown-transition", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "3.0.0",
      steps: RECIPES,
    });
    expect(advisory.status).toBe("unknown-transition");
    expect(advisory.steps).toHaveLength(0);
    expect(advisory.reason).toContain("1.0.0");
    expect(advisory.reason).toContain("3.0.0");
  });

  it("classifies a downgrade as an unsupported transition", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "2.1.0",
      targetVersion: "1.0.0",
      steps: RECIPES,
    });
    expect(advisory.status).toBe("unsupported-transition");
    expect(advisory.reason).toContain("Downgrading");
    expect(advisory.requiresManualMigration).toBe(true);
  });

  it("never mutates the declared step list while recommending", () => {
    const snapshot = RECIPES.map((entry) => ({ ...entry }));
    recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "2.1.0",
      steps: snapshot,
    });
    expect(snapshot).toEqual(RECIPES);
    expect(snapshot).toHaveLength(RECIPES.length);
  });
});

describe("contractMigrationAdvisoryFromSnapshots", () => {
  it("derives an advisory from declared snapshot version metadata", () => {
    const advisory = contractMigrationAdvisoryFromSnapshots({
      baseline: { version: "1.0.0" },
      candidate: { version: "2.0.0" },
      steps: RECIPES,
    });
    expect(advisory.status).toBe("advised");
    expect(advisory.currentVersion).toBe("1.0.0");
    expect(advisory.targetVersion).toBe("2.0.0");
    expect(advisory.steps).toHaveLength(2);
  });

  it("reports unknown-version when snapshots declare no version metadata", () => {
    const advisory = contractMigrationAdvisoryFromSnapshots({
      baseline: {},
      candidate: { version: "2.0.0" },
      steps: RECIPES,
    });
    expect(advisory.status).toBe("unknown-version");
    expect(advisory.reason).toContain("currentVersion");
  });

  it("reports unknown-version when the candidate snapshot carries no version", () => {
    const advisory = contractMigrationAdvisoryFromSnapshots({
      baseline: { version: "1.0.0" },
      steps: RECIPES,
    });
    expect(advisory.status).toBe("unknown-version");
    expect(advisory.reason).toContain("targetVersion");
  });
});

describe("formatContractMigrationAdvisory", () => {
  it("renders the ordered recipe with state and API actions", () => {
    const advisory = recommendContractMigrationAdvisory({
      currentVersion: "1.0.0",
      targetVersion: "2.0.0",
      steps: RECIPES,
    });
    const text = formatContractMigrationAdvisory(advisory);
    expect(text).toContain("advised");
    expect(text).toContain("1.0.0 → 2.0.0");
    expect(text).toContain("Re-key cached pair addresses");
    expect(text).toContain("buildPathPayment");
    expect(text).not.toContain("secret");
  });

  it("renders classifications without a recipe as a single explanatory line", () => {
    const unknown = formatContractMigrationAdvisory(
      recommendContractMigrationAdvisory({
        currentVersion: "1.0.0",
        targetVersion: "9.9.9",
        steps: RECIPES,
      }),
    );
    expect(unknown).toContain("unknown-transition");

    const downgrade = formatContractMigrationAdvisory(
      recommendContractMigrationAdvisory({
        currentVersion: "2.0.0",
        targetVersion: "1.0.0",
        steps: RECIPES,
      }),
    );
    expect(downgrade).toContain("unsupported-transition");
  });
});
