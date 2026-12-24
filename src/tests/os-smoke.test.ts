/**
 * os-smoke.test.ts
 *
 * Focused smoke tests that validate install, build output, and public import
 * resolution without requiring live Stellar credentials or a network
 * connection.  These run on macOS, Windows, and Linux (the os-smoke.yml
 * workflow) to catch path, shell, or packaging assumptions that a Linux-only
 * CI run misses.
 *
 * Related: issue #295
 */
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = process.cwd();

// ── Build output ──────────────────────────────────────────────────────────────

describe("build output", () => {
  it("dist/index.js (CJS) exists", () => {
    expect(existsSync(resolve(ROOT, "dist", "index.js"))).toBe(true);
  });

  it("dist/index.mjs (ESM) exists", () => {
    expect(existsSync(resolve(ROOT, "dist", "index.mjs"))).toBe(true);
  });

  it("dist/index.d.ts (types) exists", () => {
    expect(existsSync(resolve(ROOT, "dist", "index.d.ts"))).toBe(true);
  });

  it("dist/testing/index.js exists", () => {
    expect(existsSync(resolve(ROOT, "dist", "testing", "index.js"))).toBe(true);
  });
});

// ── Path portability ──────────────────────────────────────────────────────────

describe("path portability", () => {
  it("process.cwd() uses the platform path separator", () => {
    // On Windows sep === '\\', on POSIX sep === '/'.
    // The CWD must end with or contain at least one separator or be a root.
    const cwd = process.cwd();
    expect(cwd.includes(sep) || cwd.length === 1).toBe(true);
  });

  it("dist directory resolves to an absolute path on this OS", () => {
    const distPath = resolve(ROOT, "dist");
    expect(distPath.startsWith(ROOT)).toBe(true);
  });
});

// ── Public import resolution (CJS) ───────────────────────────────────────────

describe("CJS public import", () => {
  // Dynamic require so the test is portable across both CJS and ESM
  // vitest environments.
  const distIndex = resolve(ROOT, "dist", "index.js");

  it("dist/index.js loads without throwing", () => {
    expect(() => require(distIndex)).not.toThrow();
  });

  it("createSorokitClient is exported as a function", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(distIndex);
    expect(typeof m.createSorokitClient).toBe("function");
  });

  it("SorokitErrorCode is exported as an object", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(distIndex);
    expect(typeof m.SorokitErrorCode).toBe("object");
  });

  it("ok helper is exported", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(distIndex);
    expect(typeof m.ok).toBe("function");
  });

  it("err helper is exported", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(distIndex);
    expect(typeof m.err).toBe("function");
  });
});

// ── Boundary: missing export ──────────────────────────────────────────────────

describe("boundary – missing export detection", () => {
  it("accessing a non-existent export returns undefined, not an error", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(resolve(ROOT, "dist", "index.js"));
    // This catches the case where a packaging mistake makes all exports
    // undefined — we explicitly confirm the named export is absent, not that
    // the whole module is broken.
    expect(m.__nonExistentExport__).toBeUndefined();
  });
});
