/**
 * Unit tests for flaky test detection logic (#303).
 *
 * Tests the categorization and formatting helpers exported from
 * scripts/detect-flaky.mjs without performing any file I/O or spawning
 * vitest processes.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import { resolve } from "path";
import { pathToFileURL } from "url";

// ---------------------------------------------------------------------------
// Helpers to build mock vitest JSON result objects
// ---------------------------------------------------------------------------

/**
 * Builds a minimal vitest JSON output object containing a single test file
 * with the given test results.
 */
function makeVitestResult(
  tests: Array<{ name: string; file: string; passed: boolean }>
): object {
  // Group tests by file so they land under the right assertionResults array.
  const fileMap = new Map<string, typeof tests>();
  for (const t of tests) {
    if (!fileMap.has(t.file)) fileMap.set(t.file, []);
    fileMap.get(t.file)!.push(t);
  }

  const testResults = Array.from(fileMap.entries()).map(([file, ts]) => ({
    name: file,
    assertionResults: ts.map((t) => ({
      fullName: t.name,
      status: t.passed ? "passed" : "failed",
    })),
  }));

  return { testResults };
}

// ---------------------------------------------------------------------------
// Dynamically import the ESM script so we can call its exported functions.
// ---------------------------------------------------------------------------

let categorizeResults: (runResults: object[]) => {
  flaky: Array<{ name: string; file: string; failedRuns: number[]; passedRuns: number[] }>;
  failing: Array<{ name: string; file: string; failedRuns: number[]; passedRuns: number[] }>;
  clean: Array<{ name: string; file: string; failedRuns: number[]; passedRuns: number[] }>;
};

let formatReport: (
  categorized: ReturnType<typeof categorizeResults>,
  totalRuns: number
) => string;

// Use a dynamic import — vitest supports top-level await in test files.
const scriptUrl = pathToFileURL(
  resolve(__dirname, "../scripts/detect-flaky.mjs")
).href;

const mod = await import(scriptUrl);
categorizeResults = mod.categorizeResults;
formatReport = mod.formatReport;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("categorizeResults", () => {
  it("classifies a test that failed in run 2 but passed in runs 1 and 3 as FLAKY", () => {
    const run1 = makeVitestResult([{ name: "my test", file: "src/foo.test.ts", passed: true }]);
    const run2 = makeVitestResult([{ name: "my test", file: "src/foo.test.ts", passed: false }]);
    const run3 = makeVitestResult([{ name: "my test", file: "src/foo.test.ts", passed: true }]);

    const { flaky, failing, clean } = categorizeResults([run1, run2, run3]);

    expect(flaky).toHaveLength(1);
    expect(flaky[0].name).toBe("my test");
    expect(flaky[0].failedRuns).toEqual([2]);
    expect(flaky[0].passedRuns).toEqual([1, 3]);
    expect(failing).toHaveLength(0);
    expect(clean).toHaveLength(0);
  });

  it("classifies a test that failed in ALL runs as CONSISTENTLY FAILING", () => {
    const run1 = makeVitestResult([{ name: "broken test", file: "src/bar.test.ts", passed: false }]);
    const run2 = makeVitestResult([{ name: "broken test", file: "src/bar.test.ts", passed: false }]);
    const run3 = makeVitestResult([{ name: "broken test", file: "src/bar.test.ts", passed: false }]);

    const { flaky, failing, clean } = categorizeResults([run1, run2, run3]);

    expect(failing).toHaveLength(1);
    expect(failing[0].name).toBe("broken test");
    expect(failing[0].failedRuns).toEqual([1, 2, 3]);
    expect(flaky).toHaveLength(0);
    expect(clean).toHaveLength(0);
  });

  it("classifies a test that passed in ALL runs as CLEAN", () => {
    const run1 = makeVitestResult([{ name: "stable test", file: "src/baz.test.ts", passed: true }]);
    const run2 = makeVitestResult([{ name: "stable test", file: "src/baz.test.ts", passed: true }]);
    const run3 = makeVitestResult([{ name: "stable test", file: "src/baz.test.ts", passed: true }]);

    const { flaky, failing, clean } = categorizeResults([run1, run2, run3]);

    expect(clean).toHaveLength(1);
    expect(clean[0].name).toBe("stable test");
    expect(flaky).toHaveLength(0);
    expect(failing).toHaveLength(0);
  });

  it("handles a mix of flaky, failing, and clean tests in a single set of runs", () => {
    const makeRun = (
      flakyPassed: boolean,
      failingPassed: boolean,
      cleanPassed: boolean
    ) =>
      makeVitestResult([
        { name: "flaky test", file: "src/mixed.test.ts", passed: flakyPassed },
        { name: "broken test", file: "src/mixed.test.ts", passed: failingPassed },
        { name: "stable test", file: "src/mixed.test.ts", passed: cleanPassed },
      ]);

    const runs = [
      makeRun(true, false, true),
      makeRun(false, false, true),
      makeRun(true, false, true),
    ];

    const { flaky, failing, clean } = categorizeResults(runs);

    expect(flaky.map((t) => t.name)).toContain("flaky test");
    expect(failing.map((t) => t.name)).toContain("broken test");
    expect(clean.map((t) => t.name)).toContain("stable test");
    expect(flaky).toHaveLength(1);
    expect(failing).toHaveLength(1);
    expect(clean).toHaveLength(1);
  });

  it("returns all empty arrays when given zero run results", () => {
    const { flaky, failing, clean } = categorizeResults([]);
    expect(flaky).toHaveLength(0);
    expect(failing).toHaveLength(0);
    expect(clean).toHaveLength(0);
  });

  it("handles a single run where all tests pass", () => {
    const run = makeVitestResult([
      { name: "test A", file: "src/a.test.ts", passed: true },
      { name: "test B", file: "src/a.test.ts", passed: true },
    ]);

    const { flaky, failing, clean } = categorizeResults([run]);

    expect(clean).toHaveLength(2);
    expect(flaky).toHaveLength(0);
    expect(failing).toHaveLength(0);
  });

  it("records which specific runs failed for a flaky test", () => {
    const makeRun = (passed: boolean) =>
      makeVitestResult([{ name: "timing sensitive", file: "src/timing.test.ts", passed }]);

    // Fails in runs 1 and 3, passes in run 2.
    const { flaky } = categorizeResults([makeRun(false), makeRun(true), makeRun(false)]);

    expect(flaky).toHaveLength(1);
    expect(flaky[0].failedRuns).toEqual([1, 3]);
    expect(flaky[0].passedRuns).toEqual([2]);
  });
});

describe("formatReport", () => {
  it("includes FLAKY TESTS section when flaky tests exist", () => {
    const categorized = {
      flaky: [{ name: "my test", file: "src/foo.test.ts", failedRuns: [2], passedRuns: [1, 3] }],
      failing: [],
      clean: [],
    };
    const report = formatReport(categorized, 3);
    expect(report).toContain("FLAKY TESTS");
    expect(report).toContain("my test");
    expect(report).toContain("src/foo.test.ts");
    expect(report).toContain("failed runs: 2");
  });

  it("reports no flaky tests when there are none", () => {
    const categorized = { flaky: [], failing: [], clean: [] };
    const report = formatReport(categorized, 3);
    expect(report).toContain("FLAKY TESTS: none");
  });

  it("includes CONSISTENTLY FAILING section when failing tests exist", () => {
    const categorized = {
      flaky: [],
      failing: [{ name: "broken", file: "src/broken.test.ts", failedRuns: [1, 2, 3], passedRuns: [] }],
      clean: [],
    };
    const report = formatReport(categorized, 3);
    expect(report).toContain("CONSISTENTLY FAILING");
    expect(report).toContain("broken");
  });

  it("reports clean count correctly", () => {
    const categorized = {
      flaky: [],
      failing: [],
      clean: [
        { name: "t1", file: "src/a.ts", failedRuns: [], passedRuns: [1, 2, 3] },
        { name: "t2", file: "src/b.ts", failedRuns: [], passedRuns: [1, 2, 3] },
      ],
    };
    const report = formatReport(categorized, 3);
    expect(report).toContain("CLEAN: 2 tests passed in all 3 runs");
  });
});
