/**
 * Deployment pipeline recipe coverage (#322).
 *
 * The recipe in docs/recipes/25-contract-deployment-pipeline.md separates
 * artifact/config validation (CI, no credentials, no submission) from the
 * approval-gated deployment stage. These tests pin the boundaries that make
 * that separation safe:
 *
 * - artifact validation accepts a minimal well-formed WASM fixture and rejects
 *   corrupt fixtures with actionable, non-fallback errors;
 * - configuration validation accepts a testnet configuration resolved through
 *   `resolveNetwork` and reports exactly the missing field when one is absent;
 * - the recipe documents the stage separation, network requirements, and the
 *   mainnet guard, and every symbol it imports from `sorokit-core` exists in
 *   the public barrel.
 */
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { Keypair } from "@stellar/stellar-sdk";
import * as sorokitCore from "../index";
import {
  resolveNetwork,
  validateContractWasm,
  validateDeployConfig,
  collectDeployConfigIssues,
} from "../index";
import { SorokitErrorCode } from "../shared/response";

const RECIPE_PATH = path.resolve(
  __dirname,
  "../../docs/recipes/25-contract-deployment-pipeline.md",
);
const RECIPE = fs.readFileSync(RECIPE_PATH, "utf8");

// ─── Artifact fixtures ────────────────────────────────────────────────────────

/** Header (magic + version 1) followed by one one-byte custom section. */
function validWasmFixture(): Buffer {
  const bytes = Buffer.alloc(11);
  bytes.set([0x00, 0x61, 0x73, 0x6d], 0); // magic
  bytes.set([0x01, 0x00, 0x00, 0x00], 4); // version 1
  bytes.set([0x00, 0x01, 0xaa], 8); // custom section, length 1, payload 0xaa
  return bytes;
}

function corruptSectionIdFixture(): Buffer {
  const bytes = validWasmFixture();
  bytes[8] = 0x2a; // section id 42 is outside the valid 0-12 range
  return bytes;
}

// ─── Configuration fixtures ───────────────────────────────────────────────────

const network = resolveNetwork("testnet");
if (network.status !== "ok") {
  throw new Error("testnet network resolution failed in fixture setup");
}

const VALID_DEPLOYER = Keypair.random().publicKey();

const validConfig = {
  rpcUrl: network.data.rpcUrl,
  horizonUrl: network.data.horizonUrl,
  networkConfig: network.data,
  deployer: VALID_DEPLOYER,
};

describe("deployment artifact validation boundary (#322)", () => {
  it("accepts a minimal well-formed WASM fixture", () => {
    const result = validateContractWasm(validWasmFixture());

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected ok result");
    expect(result.data.byteLength).toBe(11);
    expect(result.data.sectionCount).toBe(1);
  });

  it("rejects a corrupt section table without a success-shaped fallback", () => {
    const result = validateContractWasm(corruptSectionIdFixture());

    expect(result.status).toBe("error");
    if (result.status !== "error") throw new Error("expected error result");
    expect(result.error.code).toBe(SorokitErrorCode.TX_BUILD_FAILED);
    expect(result.error.message).toContain("unknown section id 42");
  });

  it("rejects an empty artifact buffer", () => {
    const result = validateContractWasm(Buffer.alloc(0));

    expect(result.status).toBe("error");
    if (result.status !== "error") throw new Error("expected error result");
    expect(result.error.code).toBe(SorokitErrorCode.TX_BUILD_FAILED);
    expect(result.error.message).toContain("missing or empty");
  });
});

describe("deployment configuration validation boundary (#322)", () => {
  it("accepts a complete testnet configuration resolved through resolveNetwork", () => {
    const result = validateDeployConfig(validConfig);

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected ok result");
    expect(result.data.rpcUrl).toBe(network.data.rpcUrl);
    expect(result.data.horizonUrl).toBe(network.data.horizonUrl);
    expect(result.data.deployer).toBe(VALID_DEPLOYER);
    expect(result.data.networkConfig.networkPassphrase).toBe(
      network.data.networkPassphrase,
    );
  });

  it("reports only the absent field when a single endpoint is missing", () => {
    const result = validateDeployConfig({ ...validConfig, rpcUrl: undefined });

    expect(result.status).toBe("error");
    if (result.status !== "error") throw new Error("expected error result");
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);

    const cause = result.error.cause as { issues: Array<{ field: string }> };
    expect(cause.issues.map((issue) => issue.field)).toEqual(["rpcUrl"]);
  });

  it("exposes structured issues for CI step summaries", () => {
    const issues = collectDeployConfigIssues({ deployer: VALID_DEPLOYER });

    expect(issues.length).toBe(3);
    expect(issues.map((issue) => issue.field)).toEqual([
      "rpcUrl",
      "horizonUrl",
      "networkConfig",
    ]);
  });

  it("flags an invalid deployer public key as an input error", () => {
    const result = validateDeployConfig({
      ...validConfig,
      deployer: "not-a-public-key",
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") throw new Error("expected error result");
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
    expect(result.error.message).toContain("deployer");
  });
});

describe("deployment pipeline recipe documentation (#322)", () => {
  it("documents the two stages and their separation", () => {
    expect(RECIPE).toContain("Stage 1 — CI validation job");
    expect(RECIPE).toContain("Stage 2 — deployment job");
    expect(RECIPE).toContain("approval");
    expect(RECIPE).toContain("no credentials");
  });

  it("identifies the network and credential requirements per stage", () => {
    expect(RECIPE).toContain("Non-production endpoints only");
    expect(RECIPE).toContain("Wallet adapter signature");
    expect(RECIPE).toContain("DEPLOY_TARGET_NETWORK");
  });

  it("keeps signing and approval out of the validation stage", () => {
    const validationStage = RECIPE.split("### Stage 2")[0];
    expect(validationStage).toContain("validateContractWasm");
    expect(validationStage).toContain("validateDeployConfig");
    expect(validationStage).toContain("never signs an envelope");
    expect(validationStage).not.toContain("client.wallet.signTransaction");
    expect(validationStage).not.toContain("DEPLOY_APPROVAL");
  });

  it("documents failure behaviour for artifacts and configuration", () => {
    expect(RECIPE).toContain("TX_BUILD_FAILED");
    expect(RECIPE).toContain("INVALID_CONFIG");
    expect(RECIPE).toContain("no success-shaped fallback");
  });

  it("documents the mainnet safety guard on the deployment stage", () => {
    expect(RECIPE).toContain("checkMainnetSafety");
    expect(RECIPE).toContain("MAINNET_SAFETY_LIMIT");
  });

  it("references only symbols exported from the public barrel", () => {
    const namespace = sorokitCore as Record<string, unknown>;
    const importedFromPackage = /import\s*\{([\s\S]*?)\}\s*from\s*"sorokit-core"/g;

    const names = new Set<string>();
    for (const match of RECIPE.matchAll(importedFromPackage)) {
      for (const name of match[1]!.split(",")) {
        const cleaned = name.trim().replace(/\s+as\s+\w+$/, "").trim();
        if (cleaned.length > 0) names.add(cleaned);
      }
    }

    expect(names.size).toBeGreaterThan(5);
    for (const name of names) {
      expect(
        namespace[name],
        `Recipe imports "${name}" but it is not exported from src/index.ts`,
      ).toBeDefined();
    }
  });

  it("is linked from the recipe index", () => {
    const indexPath = path.resolve(
      __dirname,
      "../../docs/recipes/README.md",
    );
    const index = fs.readFileSync(indexPath, "utf8");
    expect(index).toContain("25-contract-deployment-pipeline.md");
  });
});
