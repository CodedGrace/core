/**
 * Authorization entry inspection guide coverage (#319).
 *
 * Pins the diagnostics documented in
 * docs/soroban-authorization-entry-inspection.md:
 *
 * - inspectAuthEntry resolves the root credential (function, nonce,
 *   expiration ledger, credential type) and surfaces nested sub-invocations
 *   with null nonce/expiration, without throwing;
 * - malformed entries are reported through missingCredentials instead of
 *   raising or producing a success-shaped fallback;
 * - diagnoseAuthorizationFailure names the functions that still need a
 *   credential when entries are supplied, points at inspectAuthEntry when
 *   they are not, and passes non-authorization messages through unchanged;
 * - the inspection APIs are exported from the public barrel so the guide's
 *   snippets are runnable by consumers.
 */
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import * as sorokitCore from "../index";
import { inspectAuthEntry, diagnoseAuthorizationFailure } from "../index";

const GUIDE_PATH = path.resolve(
  __dirname,
  "../../docs/soroban-authorization-entry-inspection.md",
);
const GUIDE = fs.readFileSync(GUIDE_PATH, "utf8");

const CONTRACT_ID_BYTES = Buffer.from("aaaabbbbccccdddd", "hex");

/** Duck-typed SorobanAuthorizationEntry with one nested sub-invocation. */
function sorobanCredentialFixture(): unknown {
  return {
    credentials: {
      type: () => ({ name: "scCredentialsSoroban" }),
      sorobanCredentials: () => ({
        nonce: () => "42",
        signatureExpirationLedger: () => 1000,
      }),
    },
    rootInvocation: {
      contractAddress: { contractId: () => CONTRACT_ID_BYTES },
      functionName: "transfer",
      args: () => ["GABC", 100],
      subInvocations: () => [
        {
          contractAddress: { contractId: () => CONTRACT_ID_BYTES },
          functionName: "mint",
          args: () => [],
          subInvocations: () => [],
        },
      ],
    },
  };
}

/** Source-account credential fixture with no sub-invocations. */
function sourceAccountCredentialFixture(): unknown {
  return {
    credentials: {
      type: () => ({ name: "scCredentialsSourceAccount" }),
    },
    rootInvocation: {
      contractAddress: { contractId: () => CONTRACT_ID_BYTES },
      functionName: "balance",
      args: () => [],
      subInvocations: () => [],
    },
  };
}

describe("inspectAuthEntry fixture coverage (#319)", () => {
  it("resolves the root credential metadata", () => {
    const inspection = inspectAuthEntry(sorobanCredentialFixture());

    expect(inspection.credentials).toHaveLength(1);
    const credential = inspection.credentials[0];
    if (credential === undefined) throw new Error("expected root credential");
    expect(credential.functionName).toBe("transfer");
    expect(credential.contractId).toBe(CONTRACT_ID_BYTES.toString("hex"));
    expect(credential.args).toEqual(["GABC", 100]);
    expect(credential.nonce).toBe(42n);
    expect(credential.expirationLedger).toBe(1000);
    expect(credential.credentialType).toBe("scCredentialsSoroban");
  });

  it("surfaces nested sub-invocations with null nonce and expiration", () => {
    const inspection = inspectAuthEntry(sorobanCredentialFixture());

    expect(inspection.nestedInvocations).toHaveLength(1);
    const nested = inspection.nestedInvocations[0];
    if (nested === undefined) throw new Error("expected nested credential");
    expect(nested.functionName).toBe("mint");
    expect(nested.nonce).toBeNull();
    expect(nested.expirationLedger).toBeNull();
    expect(nested.credentialType).toBe("scCredentialsSoroban");
  });

  it("reports a source-account credential with null nonce", () => {
    const inspection = inspectAuthEntry(sourceAccountCredentialFixture());

    const credential = inspection.credentials[0];
    if (credential === undefined) throw new Error("expected root credential");
    expect(credential.credentialType).toBe("scCredentialsSourceAccount");
    expect(credential.nonce).toBeNull();
    expect(inspection.nestedInvocations).toHaveLength(0);
  });

  it("preserves the raw entry for downstream inspection", () => {
    const fixture = sorobanCredentialFixture();
    const inspection = inspectAuthEntry(fixture);

    expect(inspection.raw).toBe(fixture);
  });

  it("returns empty collections for non-object input", () => {
    const inspection = inspectAuthEntry("not-an-entry");

    expect(inspection.credentials).toEqual([]);
    expect(inspection.nestedInvocations).toEqual([]);
    expect(inspection.missingCredentials).toEqual([]);
    expect(inspection.raw).toBe("not-an-entry");
  });

  it("reports a malformed entry through missingCredentials instead of throwing", () => {
    const malformed = {
      credentials: {
        type: () => ({ name: "scCredentialsSoroban" }),
      },
    };

    const inspection = inspectAuthEntry(malformed);

    expect(inspection.credentials).toEqual([]);
    expect(inspection.nestedInvocations).toEqual([]);
    expect(inspection.missingCredentials).toContain("rootInvocation");
  });
});

describe("diagnoseAuthorizationFailure fixture coverage (#319)", () => {
  it("names every function that still requires a credential", () => {
    const diagnostic = diagnoseAuthorizationFailure(
      new Error("Unauthorized invocation"),
      [sorobanCredentialFixture()],
    );

    expect(diagnostic.message).toContain("transfer");
    expect(diagnostic.message).toContain("mint");
    expect(diagnostic.missingCredentials).toContain("transfer");
    expect(diagnostic.missingCredentials).toContain("mint");
    expect(diagnostic.hint).toContain("Sign each listed authorization entry");
  });

  it("points at inspectAuthEntry when no auth entries were supplied", () => {
    const diagnostic = diagnoseAuthorizationFailure(
      new Error("Unauthorized invocation"),
    );

    expect(diagnostic.message).toContain("Authorization failure");
    expect(diagnostic.missingCredentials).toEqual([]);
    expect(diagnostic.hint).toContain("inspectAuthEntry");
  });

  it("passes non-authorization failures through without relabelling them", () => {
    const diagnostic = diagnoseAuthorizationFailure(
      new Error("insufficient balance"),
      [sorobanCredentialFixture()],
    );

    expect(diagnostic.message).toBe("insufficient balance");
    expect(diagnostic.missingCredentials).toEqual([]);
    expect(diagnostic.hint).toContain("invocation parameters");
  });
});

describe("authorization entry guide exports and documentation (#319)", () => {
  it("exports the inspection APIs from the public barrel", () => {
    const namespace = sorokitCore as Record<string, unknown>;
    expect(typeof namespace.inspectAuthEntry).toBe("function");
    expect(typeof namespace.diagnoseAuthorizationFailure).toBe("function");
  });

  it("documents that inspection is diagnostics, not authorization policy", () => {
    expect(GUIDE).toContain("Diagnostics, not authorization policy");
    expect(GUIDE).toContain("enforced by the contract and the network");
    expect(GUIDE).toContain("never fabricates or bypasses credentials");
  });

  it("labels the network requirement and the absence of credentials", () => {
    expect(GUIDE).toContain("requires network access to an RPC endpoint");
    expect(GUIDE).toContain("no secret key material");
  });

  it("explains the expiration data and its null semantics", () => {
    expect(GUIDE).toContain("expirationLedger");
    expect(GUIDE).toContain('"unknown"');
    expect(GUIDE).toContain("ledger sequence");
    expect(GUIDE).toContain("cadence varies");
  });

  it("explains credential types, nonces, and nested invocations", () => {
    expect(GUIDE).toContain("scCredentialsSourceAccount");
    expect(GUIDE).toContain("scCredentialsSoroban");
    expect(GUIDE).toContain("nonce");
    expect(GUIDE).toContain("nestedInvocations");
    expect(GUIDE).toContain("missingCredentials");
  });

  it("documents the deterministic fixture example and failure boundary", () => {
    expect(GUIDE).toContain("inspectAuthEntry");
    expect(GUIDE).toContain("diagnoseAuthorizationFailure");
    expect(GUIDE).toContain("never a success-shaped fallback");
    expect(GUIDE).toContain("rather than thrown");
  });
});
