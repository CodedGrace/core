/**
 * Stellar SDK peer-upgrade checklist coverage (#327).
 *
 * Keeps docs/stellar-sdk-migration-notes.md aligned with the package's
 * declared peer dependency and with the files and workflows the checklist
 * tells consumers to consult. Structural assertions only: no network access,
 * no credentials, no build.
 *
 * Boundary cases:
 *  - the pinned peer version drifting away from the version the repository
 *    itself develops against (devDependency) fails the pin-parity assertion;
 *  - the docs table no longer naming the currently pinned version fails the
 *    documentation-parity assertion;
 *  - a checklist step referencing a command, file, or workflow that does not
 *    exist in the repository fails the referenced-artifact assertions.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const docs = readFileSync(join(ROOT, "docs", "stellar-sdk-migration-notes.md"), "utf8");

const PEER_NAME = "@stellar/stellar-sdk";
const peerVersion = pkg.peerDependencies?.[PEER_NAME] as string | undefined;
const devVersion = pkg.devDependencies?.[PEER_NAME] as string | undefined;

describe("peer dependency pin parity (#327)", () => {
  it("declares @stellar/stellar-sdk as a peer dependency", () => {
    expect(peerVersion).toBeTruthy();
  });

  it("develops against exactly the version consumers are told to install", () => {
    // Boundary: a lockfile/devDependency drift from the peer pin means the
    // compatibility table documents a version the repository never validated.
    expect(devVersion).toBe(peerVersion);
  });

  it("does not mark the peer optional", () => {
    expect(pkg.peerDependenciesMeta?.[PEER_NAME]?.optional).not.toBe(true);
  });
});

describe("upgrade checklist documentation (#327)", () => {
  it("names the currently pinned peer version in the supported-version table", () => {
    expect(peerVersion).toBeTruthy();
    expect(docs).toContain(peerVersion as string);
  });

  it("explains lockfile updates for the package managers consumers use", () => {
    expect(docs).toMatch(/npm install @stellar\/stellar-sdk@/);
    expect(docs).toMatch(/yarn up @stellar\/stellar-sdk@/);
    expect(docs).toMatch(/pnpm update @stellar\/stellar-sdk@.*--lockfile-only/);
  });

  it("includes typecheck and compatibility-test steps", () => {
    expect(docs).toContain("npm run typecheck");
    expect(docs).toContain("stellarSdkMigration.test.ts");
  });

  it("distinguishes Sorokit breaking changes from upstream breaking changes", () => {
    expect(docs).toMatch(/Sorokit breaking change/);
    expect(docs).toMatch(/Upstream breaking change/);
    expect(docs).toContain("SorokitErrorCode");
    expect(docs).toContain("migration-guide.md");
  });

  it("labels network and credential requirements of the optional smoke test", () => {
    expect(docs).toMatch(/network access/);
    expect(docs).toMatch(/testnet-only keypair|Never use a mainnet secret key/);
    expect(docs).toContain("tests/e2e/testnet.test.ts");
  });
});

describe("checklist references real repository artifacts (#327)", () => {
  it("points only at files that exist", () => {
    for (const rel of [
      "CHANGELOG.md",
      "docs/migration-guide.md",
      "docs/exports-stability.md",
      "src/tests/stellarSdkMigration.test.ts",
      "tests/e2e/testnet.test.ts",
      ".github/workflows/compatibility.yml",
      ".github/workflows/node-matrix.yml",
    ]) {
      expect(existsSync(join(ROOT, rel)), `${rel} must exist`).toBe(true);
      expect(docs).toContain(rel.split("/").pop() as string);
    }
  });
});
