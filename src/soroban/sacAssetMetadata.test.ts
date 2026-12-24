/**
 * SAC asset metadata validation tests (#373).
 *
 * Covers native and issued assets, field-level failures, network-dependent
 * constraints (passphrase/label consistency and passphrase-derived contract
 * ids), and early short-circuiting of the SAC helper wrappers. All cases are
 * offline and deterministic; no on-chain state is consulted.
 */

import { describe, expect, it } from "vitest";
import {
  NATIVE_SAC_ASSET_CODE,
  SAC_NETWORK_PASSPHRASES,
  collectSacAssetMetadataIssues,
  describeSacAssetMetadata,
  resolveSacAssetMetadata,
  sacAssetContractId,
  validateSacAssetMetadata,
} from "./sacAssetMetadata";
import {
  buildSacAssetApprove,
  buildSacAssetTransfer,
  getSacAssetBalance,
} from "./sacHelpers";
import type { ResolvedNetworkConfig } from "../shared/types";
import { SorokitErrorCode } from "../shared/response";

const ISSUER = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWNA";
const BAD_ISSUER = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWNB";

const TESTNET: ResolvedNetworkConfig = {
  network: "testnet",
  horizonUrl: "https://horizon-testnet.stellar.org",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: SAC_NETWORK_PASSPHRASES.testnet,
};

function issueFields(input: unknown): string[] {
  return collectSacAssetMetadataIssues(input).map((issue) => issue.field);
}

describe("validateSacAssetMetadata", () => {
  describe("native assets", () => {
    it("accepts a minimal native asset and normalizes the code", () => {
      const result = validateSacAssetMetadata({ assetType: "native" });
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.metadata.code).toBe(NATIVE_SAC_ASSET_CODE);
        expect(result.metadata.issuer).toBeNull();
      }
    });

    it("accepts an explicit native code", () => {
      const result = validateSacAssetMetadata({
        assetType: "native",
        code: "XLM",
      });
      expect(result.valid).toBe(true);
    });

    it("rejects a native asset that carries an issuer", () => {
      const issues = collectSacAssetMetadataIssues({
        assetType: "native",
        issuer: ISSUER,
      });
      expect(issueFields({ assetType: "native", issuer: ISSUER })).toContain(
        "issuer",
      );
      expect(issues[0]?.message).toContain("omitted for native assets");
    });

    it("rejects a native asset with a non-XLM code", () => {
      const fields = issueFields({ assetType: "native", code: "USDC" });
      expect(fields).toContain("code");
      const issues = collectSacAssetMetadataIssues({
        assetType: "native",
        code: "USDC",
      });
      expect(issues[0]?.message).toContain("native");
    });
  });

  describe("issued assets", () => {
    it("accepts a complete issued asset", () => {
      const result = validateSacAssetMetadata({
        assetType: "issued",
        code: "USDC",
        issuer: ISSUER,
      });
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.metadata.code).toBe("USDC");
        expect(result.metadata.issuer).toBe(ISSUER);
      }
    });

    it("normalizes a lowercase issued code to uppercase", () => {
      const result = validateSacAssetMetadata({
        assetType: "issued",
        code: "usdc",
        issuer: ISSUER,
      });
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.metadata.code).toBe("USDC");
      }
    });

    it("reports the missing issuer and code as separate fields", () => {
      const fields = issueFields({ assetType: "issued" });
      expect(fields).toContain("code");
      expect(fields).toContain("issuer");
    });

    it("reports an invalid issuer with a field-level message", () => {
      const issues = collectSacAssetMetadataIssues({
        assetType: "issued",
        code: "USDC",
        issuer: BAD_ISSUER,
      });
      expect(issues.some((issue) => issue.field === "issuer")).toBe(true);
      expect(
        issues.find((issue) => issue.field === "issuer")?.message,
      ).toContain("issuer");
    });

    it("rejects an issued code that is too long or non-alphanumeric", () => {
      const longFields = issueFields({
        assetType: "issued",
        code: "TOOLONGASSETCODE",
        issuer: ISSUER,
      });
      expect(longFields).toContain("code");

      const symbolFields = issueFields({
        assetType: "issued",
        code: "USD-C",
        issuer: ISSUER,
      });
      expect(symbolFields).toContain("code");
    });
  });

  describe("structural and network constraints", () => {
    it("rejects a non-object payload with an assetType issue", () => {
      const issues = collectSacAssetMetadataIssues("USDC");
      expect(issues).toHaveLength(1);
      expect(issues[0]?.field).toBe("assetType");
    });

    it("rejects an unsupported asset type", () => {
      const issues = collectSacAssetMetadataIssues({
        assetType: "wrapped",
        code: "USDC",
        issuer: ISSUER,
      });
      expect(issues[0]?.field).toBe("assetType");
    });

    it("rejects non-string field values", () => {
      const issues = collectSacAssetMetadataIssues({
        assetType: "issued",
        code: 12,
        issuer: ISSUER,
      });
      expect(issues.some((issue) => issue.message.includes("strings"))).toBe(
        true,
      );
    });

    it("rejects an unknown network label", () => {
      const fields = issueFields({
        assetType: "issued",
        code: "USDC",
        issuer: ISSUER,
        network: "regtest",
      });
      expect(fields).toContain("network");
    });

    it("flags a passphrase that contradicts the declared network", () => {
      const issues = collectSacAssetMetadataIssues({
        assetType: "issued",
        code: "USDC",
        issuer: ISSUER,
        network: "testnet",
        networkPassphrase: SAC_NETWORK_PASSPHRASES.mainnet,
      });
      const mismatch = issues.find(
        (issue) => issue.field === "networkPassphrase",
      );
      expect(mismatch?.message).toContain("testnet");
      expect(mismatch?.message).toContain(SAC_NETWORK_PASSPHRASES.testnet);
    });

    it("accepts a passphrase that matches the declared network", () => {
      const result = validateSacAssetMetadata({
        assetType: "native",
        network: "mainnet",
        networkPassphrase: SAC_NETWORK_PASSPHRASES.mainnet,
      });
      expect(result.valid).toBe(true);
    });
  });

  describe("resolveSacAssetMetadata", () => {
    it("returns validated metadata for a consistent issued asset", () => {
      const result = resolveSacAssetMetadata({
        assetType: "issued",
        code: "ARST",
        issuer: ISSUER,
        network: "testnet",
      });
      expect(result.status).toBe("ok");
      expect(result.data?.assetType).toBe("issued");
    });

    it("enumerates every field-level problem in the error message", () => {
      const result = resolveSacAssetMetadata({
        assetType: "issued",
        code: "USD-C",
        issuer: BAD_ISSUER,
        network: "devnet",
      });
      expect(result.status).toBe("error");
      expect(result.error.code).toBe(SorokitErrorCode.VALIDATION);
      expect(result.error.message).toContain("Invalid SAC asset metadata");
      for (const field of ["code", "issuer", "network"]) {
        expect(result.error.message).toContain(`${field} —`);
      }
    });
  });
});

describe("sacAssetContractId", () => {
  it("derives a contract-shaped id for the native asset per network", () => {
    for (const label of ["mainnet", "testnet"] as const) {
      const result = sacAssetContractId({
        assetType: "native",
        code: NATIVE_SAC_ASSET_CODE,
        issuer: null,
        network: label,
        networkPassphrase: SAC_NETWORK_PASSPHRASES[label],
      });
      expect(result.status).toBe("ok");
      expect(result.data).toMatch(/^C[A-Z2-7]{55}$/);
    }
  });

  it("derives different ids for the same asset on different networks", () => {
    const base = {
      assetType: "issued",
      code: "USDC",
      issuer: ISSUER,
      network: null,
    } as const;
    const mainnet = sacAssetContractId({
      ...base,
      networkPassphrase: SAC_NETWORK_PASSPHRASES.mainnet,
    });
    const testnet = sacAssetContractId({
      ...base,
      networkPassphrase: SAC_NETWORK_PASSPHRASES.testnet,
    });
    expect(mainnet.status).toBe("ok");
    expect(testnet.status).toBe("ok");
    expect(mainnet.data).not.toBe(testnet.data);
  });

  it("requires a passphrase and reports the missing field", () => {
    const result = sacAssetContractId({
      assetType: "issued",
      code: "USDC",
      issuer: ISSUER,
      network: null,
      networkPassphrase: null,
    });
    expect(result.status).toBe("error");
    expect(result.error.message).toContain("networkPassphrase");
  });
});

describe("SAC helper wrappers validate asset metadata early (#373)", () => {
  const context = {
    rpcUrl: TESTNET.rpcUrl,
    horizonUrl: TESTNET.horizonUrl,
    networkConfig: TESTNET,
  };

  it("short-circuits a transfer when the metadata is incomplete", async () => {
    const result = await buildSacAssetTransfer({
      ...context,
      asset: { assetType: "issued", code: "USDC" },
      from: ISSUER,
      to: ISSUER,
      amount: "1",
    });
    expect(result.status).toBe("error");
    expect(result.error.code).toBe(SorokitErrorCode.VALIDATION);
    expect(result.error.message).toContain("issuer");
  });

  it("short-circuits an approve when the metadata contradicts the network config", async () => {
    const result = await buildSacAssetApprove({
      ...context,
      asset: {
        assetType: "native",
        networkPassphrase: SAC_NETWORK_PASSPHRASES.mainnet,
      },
      owner: ISSUER,
      spender: ISSUER,
      amount: "1",
    });
    expect(result.status).toBe("error");
    expect(result.error.message).toContain("networkPassphrase");
    expect(result.error.message).toContain("networkConfig");
  });

  it("short-circuits a balance read when the asset type is unsupported", async () => {
    const result = await getSacAssetBalance({
      ...context,
      asset: { assetType: "pool", code: "USDC", issuer: ISSUER },
      account: ISSUER,
    });
    expect(result.status).toBe("error");
    expect(result.error.message).toContain("assetType");
  });

  it("rejects an issued asset whose issuer field is not a valid address", async () => {
    const result = await buildSacAssetTransfer({
      ...context,
      asset: { assetType: "issued", code: "USDC", issuer: BAD_ISSUER },
      from: ISSUER,
      to: ISSUER,
      amount: "1",
    });
    expect(result.status).toBe("error");
    expect(result.error.code).toBe(SorokitErrorCode.VALIDATION);
  });
});

describe("describeSacAssetMetadata", () => {
  it("renders a log-safe identity summary", () => {
    const line = describeSacAssetMetadata({
      assetType: "issued",
      code: "USDC",
      issuer: ISSUER,
      network: "testnet",
      networkPassphrase: SAC_NETWORK_PASSPHRASES.testnet,
    });
    expect(line).toContain("issued");
    expect(line).toContain("USDC");
    expect(line).toContain("testnet");
    expect(line).not.toContain("secret");
  });
});
