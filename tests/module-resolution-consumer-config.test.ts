/**
 * Module-resolution / consumer configuration coverage (#329).
 *
 * Keeps the compatibility table in docs/runtime-compatibility.md aligned
 * with the published `exports` map and with the consumer fixtures that
 * validate each module format. These are structural assertions (no build,
 * no network, no credentials), so they run in the normal vitest job.
 *
 * Boundary cases:
 *  - a subpath that loses one of its `types`/`import`/`require` conditions
 *    fails the exports-map assertions (dual-format regression);
 *  - a documented resolution mode whose fixture config or validation step
 *    disappears fails the tooling-parity assertions;
 *  - docs that stop explaining the CJS/ESM/bundler selection rules or the
 *    failure symptoms fail the documentation assertions.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

function readRepo(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("published exports map serves every module format (#329)", () => {
  it("declares types, import, and require conditions for every subpath", () => {
    const entries = Object.entries(pkg.exports as Record<string, Record<string, string>>);
    expect(entries.length).toBeGreaterThan(0);
    for (const [subpath, conditions] of entries) {
      for (const condition of ["types", "import", "require"] as const) {
        const target = conditions?.[condition];
        expect(target, `${subpath} must declare a "${condition}" condition`).toBeTruthy();
        expect(target, `${subpath} "${condition}" target must live under dist/`).toMatch(/^\.\/dist\//);
        // ESM and CJS targets must be distinct files; declarations resolve separately.
        expect(conditions.import, `${subpath} import/require targets must differ`).not.toBe(conditions.require);
      }
    }
  });

  it("keeps root-level main/module/types fields aligned with the root export", () => {
    expect(pkg.main).toBe(pkg.exports["."].require);
    expect(pkg.module).toBe(pkg.exports["."].import);
    expect(pkg.types).toBe(pkg.exports["."].types);
  });

  it("does not advertise deep dist paths as importable subpaths", () => {
    for (const subpath of Object.keys(pkg.exports as Record<string, unknown>)) {
      expect(subpath.startsWith("./dist/")).toBe(false);
    }
  });
});

describe("consumer fixtures cover each supported module format (#329)", () => {
  const fixtureDir = "tests/consumer-exports";

  it("ships fixture configs for Node ESM, Node CommonJS, and bundler modes", () => {
    expect(existsSync(join(ROOT, fixtureDir, "tsconfig.json"))).toBe(true);
    expect(existsSync(join(ROOT, fixtureDir, "tsconfig.cjs.json"))).toBe(true);
    expect(existsSync(join(ROOT, fixtureDir, "tsconfig.bundler.json"))).toBe(true);
    expect(existsSync(join(ROOT, fixtureDir, "consumer-fixture-cjs.ts"))).toBe(true);
    expect(existsSync(join(ROOT, fixtureDir, "consumer-fixture-bundler.ts"))).toBe(true);
  });

  it("configures the CJS fixture for commonjs module resolution", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, fixtureDir, "tsconfig.cjs.json"), "utf8"));
    expect(cfg.compilerOptions.module).toBe("commonjs");
    expect(cfg.compilerOptions.moduleResolution).toBe("node16");
    expect(cfg.include).toContain("consumer-fixture-cjs.ts");
  });

  it("configures the bundler fixture for bundler module resolution", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, fixtureDir, "tsconfig.bundler.json"), "utf8"));
    expect(cfg.compilerOptions.module).toBe("esnext");
    expect(cfg.compilerOptions.moduleResolution).toBe("bundler");
    expect(cfg.include).toContain("consumer-fixture-bundler.ts");
  });

  it("validates every positive fixture and still rejects the broken one", () => {
    const script = readRepo("scripts/validate-consumer-types.js");
    for (const config of ["tsconfig.json", "tsconfig.cjs.json", "tsconfig.bundler.json"]) {
      expect(script).toContain(config);
    }
    expect(script).toContain("tsconfig.broken.json");
    // The negative fixture must still be asserted to FAIL, not pass.
    expect(script).toMatch(/NEGATIVE_CONFIG,\s*false/);
  });
});

describe("module resolution documentation (#329)", () => {
  const doc = readRepo("docs/runtime-compatibility.md");

  it("documents the compatibility table for Node and bundler modes", () => {
    for (const mode of ["node16", "nodenext", "commonjs", "bundler", "node10"]) {
      expect(doc).toContain(mode);
    }
    for (const condition of ["`import`", "`require`", "`types`"]) {
      expect(doc).toContain(condition);
    }
  });

  it("documents the resolution failure symptoms and fixes", () => {
    for (const symptom of [
      "ERR_PACKAGE_PATH_NOT_EXPORTED",
      "TS2307",
      "TS1479",
    ]) {
      expect(doc).toContain(symptom);
    }
    expect(doc).toMatch(/moduleResolution.*bundler|bundler.*moduleResolution/s);
  });

  it("points consumers at the automated per-format validation", () => {
    expect(doc).toContain("consumer-fixture-cjs.ts");
    expect(doc).toContain("consumer-fixture-bundler.ts");
    expect(doc).toContain("consumer-fixture-broken.ts");
    expect(doc).toContain("validate-consumer-types.js");
  });
});
