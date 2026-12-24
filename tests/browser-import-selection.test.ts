/**
 * Browser import selection and bundle-measurement coverage (#328).
 *
 * Keeps the entry-point guidance in docs/performance-and-bundle-size.md
 * aligned with the published `exports` map and with the repository's bundle
 * analysis tooling (`scripts/check-bundle-size.mjs`, `analyze:bundle`).
 * Structural assertions only: no build, no network, no credentials.
 *
 * Boundary cases:
 *  - a published subpath missing from the documented entry table fails the
 *    exports/docs parity assertion (consumers would have no documented
 *    browser-safe import);
 *  - a budget edited in the size-check script without a matching documented
 *    figure (or vice versa) fails the budget parity assertion;
 *  - dropping the testing-tier "not for browser bundles" warning fails the
 *    misuse-prevention assertion.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const docs = readFileSync(join(ROOT, "docs", "performance-and-bundle-size.md"), "utf8");
const sizeScript = readFileSync(join(ROOT, "scripts", "check-bundle-size.mjs"), "utf8");

interface Budget {
  name: string;
  file: string;
  kib: number;
}

function parseBudgets(source: string): Budget[] {
  const budgets: Budget[] = [];
  const re = /name:\s*"([^"]+)",\s*file:\s*"([^"]+)",\s*budget:\s*(\d+)\s*\*\s*1024/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    budgets.push({
      name: match[1] as string,
      file: match[2] as string,
      kib: Number(match[3]),
    });
  }
  return budgets;
}

describe("documented entry points match the published export map (#328)", () => {
  it("documents every published subpath as an importable entry", () => {
    for (const subpath of Object.keys(pkg.exports as Record<string, unknown>)) {
      if (subpath === ".") {
        expect(docs).toContain('from "sorokit-core"');
        continue;
      }
      expect(docs, `docs must cover the ${subpath} subpath`).toContain(
        `sorokit-core${subpath.slice(1)}`,
      );
    }
  });

  it("documents gzip budgets that match the CI size-check script exactly", () => {
    const budgets = parseBudgets(sizeScript);
    expect(budgets.length).toBeGreaterThanOrEqual(4);
    for (const budget of budgets) {
      expect(docs, `docs must cite the ${budget.file} measurement target`).toContain(budget.file);
      expect(docs, `docs must cite the ${budget.kib} KiB budget for ${budget.name}`).toContain(
        `${budget.kib} KiB`,
      );
    }
  });

  it("keeps the testing entry clearly marked as not for browser bundles", () => {
    expect(docs).toContain("sorokit-core/testing");
    expect(docs).toMatch(/Not for browser bundles/);
  });

  it("documents the tree-shaking isolation gate alongside the size gate", () => {
    expect(docs).toContain("scripts/check-bundle-size.mjs");
    // The script itself must keep failing when a standalone entry re-imports
    // the root barrel — the documented guarantee needs an enforcing check.
    expect(sizeScript).toContain("references the full SDK bundle");
    expect(sizeScript).toContain("dist/index");
    expect(docs).toMatch(/tree-shak/i);
  });
});

describe("documented measurement workflow matches repository tooling (#328)", () => {
  it("references the scripts the package actually defines", () => {
    for (const script of ["build", "size:check", "analyze:bundle"]) {
      expect(pkg.scripts[script], `package.json must define ${script}`).toBeTruthy();
      expect(docs).toContain(`npm run ${script}`);
    }
  });

  it("documents analyzer flags the script supports", () => {
    const analyzeSource = readFileSync(join(ROOT, "scripts", "analyze-bundle.js"), "utf8");
    for (const flag of ["--json", "--threshold", "--ci"]) {
      expect(analyzeSource).toContain(flag);
      expect(docs).toContain(flag);
    }
  });

  it("documents the lazy entry as the cold-start option for optional modules", () => {
    expect(docs).toContain("sorokit-core/lazy");
    expect(docs).toMatch(/loadModule\(/);
    // Optional peers must be documented as opt-in additions for browser builds.
    for (const peer of [
      "@walletconnect/sign-client",
      "@creit.tech/stellar-wallets-kit",
      "@stellar/stellar-sdk",
    ]) {
      expect(docs).toContain(peer);
    }
  });
});
