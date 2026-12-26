import { describe, it, expect } from "vitest";
import {
  buildInvocationTreeDiagnostic,
  formatInvocationTreeDiagnostic,
} from "./invocationTreeDiagnostics";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeAuthEntry(
  contractIdHex: string,
  functionName: string,
  credentialType = "scCredentialsSoroban",
  subInvocations: unknown[] = [],
) {
  return {
    credentials: {
      type: () => ({ name: credentialType }),
      sorobanCredentials: () => ({
        nonce: () => "42",
        signatureExpirationLedger: () => 1000,
      }),
    },
    rootInvocation: {
      contractAddress: {
        contractId: () => Buffer.from(contractIdHex.padEnd(32, "0").slice(0, 32), "utf8"),
      },
      functionName: () => functionName,
      args: () => [],
      subInvocations: () => subInvocations,
    },
  };
}

function makeSubInvocation(contractIdHex: string, functionName: string) {
  return {
    contractAddress: {
      contractId: () => Buffer.from(contractIdHex.padEnd(32, "0").slice(0, 32), "utf8"),
    },
    functionName: () => functionName,
    args: () => [],
    subInvocations: () => [],
  };
}

function makeSourceAccountEntry(contractIdHex: string, functionName: string) {
  return {
    credentials: {
      type: () => ({ name: "scCredentialsSourceAccount" }),
    },
    rootInvocation: {
      contractAddress: {
        contractId: () => Buffer.from(contractIdHex.padEnd(32, "0").slice(0, 32), "utf8"),
      },
      functionName: () => functionName,
      args: () => [],
      subInvocations: () => [],
    },
  };
}

// An entry with no rootInvocation to trigger missingCredentials
function makeBrokenEntry() {
  return {
    credentials: {
      type: () => ({ name: "scCredentialsSoroban" }),
      sorobanCredentials: () => ({
        nonce: () => "7",
        signatureExpirationLedger: () => 500,
      }),
    },
    // rootInvocation is absent
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("buildInvocationTreeDiagnostic", () => {
  it("returns error for non-array input", () => {
    // @ts-expect-error intentional wrong type for test
    const result = buildInvocationTreeDiagnostic("not-an-array");
    expect(result.status).toBe("error");
    expect(result.error?.message).toMatch(/authEntries must be an array/);
  });

  it("returns error for null input", () => {
    // @ts-expect-error intentional wrong type for test
    const result = buildInvocationTreeDiagnostic(null);
    expect(result.status).toBe("error");
  });

  it("returns empty diagnostic for empty array", () => {
    const result = buildInvocationTreeDiagnostic([]);
    expect(result.status).toBe("ok");
    const diag = result.data!;
    expect(diag.nodes).toHaveLength(0);
    expect(diag.missingAuth).toHaveLength(0);
    expect(diag.mismatchedAuth).toHaveLength(0);
    expect(diag.totalInvocations).toBe(0);
    expect(diag.fullyAuthorized).toBe(true);
  });

  it("marks root nodes at depth 0", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const roots = result.data!.nodes.filter(n => n.relationship === "root");
    expect(roots).toHaveLength(1);
    expect(roots[0]!.depth).toBe(0);
    expect(roots[0]!.relationship).toBe("root");
  });

  it("marks nested nodes at depth >= 1", () => {
    const sub = makeSubInvocation("bbbbcccc", "inner");
    const entry = makeAuthEntry("aabbccdd", "outer", "scCredentialsSoroban", [sub]);
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const nested = result.data!.nodes.filter(n => n.relationship === "nested");
    expect(nested).toHaveLength(1);
    expect(nested[0]!.depth).toBeGreaterThanOrEqual(1);
    expect(nested[0]!.functionName).toBe("inner");
  });

  it("preserves parent ids and public arguments on invocation nodes", () => {
    const sub = makeSubInvocation("bbbbcccc", "inner");
    const entry = makeAuthEntry("aabbccdd", "outer", "scCredentialsSoroban", [sub]);
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const root = result.data!.nodes.find((node) => node.relationship === "root");
    const nested = result.data!.nodes.find((node) => node.relationship === "nested");
    expect(root?.path).toBe("root");
    expect(root?.parentId).toBeNull();
    expect(nested?.parentId).toBe(root?.id);
    expect(nested?.path).toBe("root.0");
  });

  it("flags missing credentials in missingAuth", () => {
    const broken = makeBrokenEntry();
    const result = buildInvocationTreeDiagnostic([broken]);
    expect(result.status).toBe("ok");
    // A broken entry has no credentials and no rootInvocation, so it should
    // surface at least one missing node
    expect(result.data!.missingAuth.length).toBeGreaterThanOrEqual(1);
  });

  it("fullyAuthorized is true when all nodes are signed or source_account", () => {
    const signed = makeAuthEntry("aabbccdd", "transfer");
    const sourceAccount = makeSourceAccountEntry("eeff0011", "approve");
    const result = buildInvocationTreeDiagnostic([signed, sourceAccount]);
    expect(result.status).toBe("ok");
    expect(result.data!.fullyAuthorized).toBe(true);
    expect(result.data!.missingAuth).toHaveLength(0);
    expect(result.data!.mismatchedAuth).toHaveLength(0);
  });

  it("fullyAuthorized is false when any node is missing", () => {
    const broken = makeBrokenEntry();
    const result = buildInvocationTreeDiagnostic([broken]);
    expect(result.status).toBe("ok");
    expect(result.data!.fullyAuthorized).toBe(false);
  });

  it("summary reflects node counts when fully authorized", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const { summary, totalInvocations } = result.data!;
    expect(summary).toContain(String(totalInvocations));
    expect(summary).toMatch(/authorized/i);
  });

  it("summary reflects node counts when authorization is incomplete", () => {
    const broken = makeBrokenEntry();
    const result = buildInvocationTreeDiagnostic([broken]);
    expect(result.status).toBe("ok");
    const { summary } = result.data!;
    expect(summary).toMatch(/incomplete/i);
    expect(summary).toMatch(/missing/i);
  });

  it("preserves invocation relationships across multiple auth entries", () => {
    const sub = makeSubInvocation("bbbbcccc", "inner");
    const entry1 = makeAuthEntry("aabbccdd", "outer", "scCredentialsSoroban", [sub]);
    const entry2 = makeAuthEntry("eeff0011", "transfer");
    const result = buildInvocationTreeDiagnostic([entry1, entry2]);
    expect(result.status).toBe("ok");
    const { nodes } = result.data!;
    const roots = nodes.filter(n => n.relationship === "root");
    const nested = nodes.filter(n => n.relationship === "nested");
    expect(roots).toHaveLength(2);
    expect(nested).toHaveLength(1);
    expect(roots.map(r => r.functionName)).toContain("outer");
    expect(roots.map(r => r.functionName)).toContain("transfer");
    expect(nested[0]!.functionName).toBe("inner");
  });

  it("sets authStatus to source_account for source account credential type", () => {
    const entry = makeSourceAccountEntry("aabbccdd", "approve");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    expect(result.data!.nodes[0]!.authStatus).toBe("source_account");
  });

  it("sets authStatus to signed for Soroban credentials with nonce", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    expect(result.data!.nodes[0]!.authStatus).toBe("signed");
    expect(result.data!.nodes[0]!.nonce).toBe(42n);
  });

  it("exposes expirationLedger from root credentials", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    expect(result.data!.nodes[0]!.expirationLedger).toBe(1000);
  });

  it("does not throw for malformed entries in the array", () => {
    expect(() =>
      buildInvocationTreeDiagnostic([null, undefined, "bad", 42, {}, makeAuthEntry("aabbccdd", "ok")]),
    ).not.toThrow();
  });
});

describe("formatInvocationTreeDiagnostic", () => {
  it("returns a non-empty string", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const text = formatInvocationTreeDiagnostic(result.data!);
    expect(typeof text).toBe("string");
    expect(text.length).toBeGreaterThan(0);
  });

  it("contains the summary line", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const diag = result.data!;
    const text = formatInvocationTreeDiagnostic(diag);
    expect(text).toContain(diag.summary);
  });

  it("includes the function name and auth status for each node", () => {
    const entry = makeAuthEntry("aabbccdd", "transfer");
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const text = formatInvocationTreeDiagnostic(result.data!);
    expect(text).toContain("transfer");
    expect(text).toContain("signed");
  });

  it("indents nested nodes relative to root nodes", () => {
    const sub = makeSubInvocation("bbbbcccc", "inner");
    const entry = makeAuthEntry("aabbccdd", "outer", "scCredentialsSoroban", [sub]);
    const result = buildInvocationTreeDiagnostic([entry]);
    expect(result.status).toBe("ok");
    const lines = formatInvocationTreeDiagnostic(result.data!).split("\n");
    const rootLine = lines.find(l => l.includes("outer"));
    const nestedLine = lines.find(l => l.includes("inner"));
    expect(rootLine).toBeDefined();
    expect(nestedLine).toBeDefined();
    // Nested line should start with more whitespace than root line
    const rootIndent = rootLine!.match(/^(\s*)/)?.[1]?.length ?? 0;
    const nestedIndent = nestedLine!.match(/^(\s*)/)?.[1]?.length ?? 0;
    expect(nestedIndent).toBeGreaterThan(rootIndent);
  });

  it("returns at least the summary for an empty diagnostic", () => {
    const result = buildInvocationTreeDiagnostic([]);
    expect(result.status).toBe("ok");
    const text = formatInvocationTreeDiagnostic(result.data!);
    expect(text).toContain(result.data!.summary);
  });
});
