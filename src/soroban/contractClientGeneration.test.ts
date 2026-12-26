import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  contractSpecTypeToTypeScript,
  generateTypedSorobanClient,
} from "./contractClientGeneration";
import type { ContractSpec } from "./contractSpecCompatibility";

function fixture(): ContractSpec {
  const path = join(__dirname, "fixtures", "typed-client-contract-spec.json");
  return JSON.parse(readFileSync(path, "utf8")) as ContractSpec;
}

describe("generateTypedSorobanClient", () => {
  it("generates input and output interfaces from a contract spec fixture", () => {
    const result = generateTypedSorobanClient(fixture());
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;

    expect(result.data.contractId).toBe("CABC...");
    expect(result.data.methods[0]?.argsInterfaceName).toBe("TransferArgs");
    expect(result.data.methods[0]?.resultInterfaceName).toBe("TransferResult");
    expect(result.data.methods[0]?.parameters).toEqual([
      { name: "to", specType: "address", typescriptType: "string" },
      { name: "amount", specType: "u128", typescriptType: "bigint" },
    ]);
    expect(result.data.methods[0]?.typescriptReturnType).toBe("boolean");
    expect(result.data.methods[1]?.typescriptReturnType).toBe("bigint");
    expect(result.data.source).toContain("export interface TransferArgs");
    expect(result.data.source).toContain("to: string;");
    expect(result.data.source).toContain("amount: bigint;");
    expect(result.data.source).toContain("export type TransferResult = boolean;");
  });

  it("fails explicitly for unsupported spec types", () => {
    const result = generateTypedSorobanClient({
      functions: [{
        name: "custom",
        params: ["custom_struct"],
        returns: "void",
      }],
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toContain("Unsupported contract spec type");
      expect(result.error.message).toContain("custom_struct");
      expect(result.error.message).toContain("custom");
    }
  });

  it("maps supported container types without synthesizing XDR conversion", () => {
    expect(contractSpecTypeToTypeScript("vec<u32>").status).toBe("ok");
    expect(contractSpecTypeToTypeScript("option<address>").status).toBe("ok");
    expect(contractSpecTypeToTypeScript("map<string,u64>").status).toBe("ok");
    expect(contractSpecTypeToTypeScript("(u32,string)").status).toBe("ok");
  });
});
