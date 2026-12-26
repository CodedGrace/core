import { describe, it, expect } from "vitest";
import { generateClientInterface, mapSpecTypeTsType } from "./contractClientGenerator";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const FIXTURE_FUNCTIONS = [
  { name: "transfer", params: ["address", "address", "u128"], returns: "bool" },
  { name: "balance", params: ["address"], returns: "u128" },
  { name: "initialize", params: ["address", "u32"], returns: "void" },
];

// ─── mapSpecTypeTsType ────────────────────────────────────────────────────────

describe("mapSpecTypeTsType", () => {
  it("maps address to string type", () => {
    const result = mapSpecTypeTsType("address");
    expect(result).toEqual({ tsType: "string", supported: true });
  });

  it("maps u128 to bigint type", () => {
    const result = mapSpecTypeTsType("u128");
    expect(result).toEqual({ tsType: "bigint", supported: true });
  });

  it("maps bool to boolean type", () => {
    const result = mapSpecTypeTsType("bool");
    expect(result).toEqual({ tsType: "boolean", supported: true });
  });

  it("maps void return type", () => {
    const result = mapSpecTypeTsType("void");
    expect(result).toEqual({ tsType: "void", supported: true });
  });

  it("returns supported:false for unknown type", () => {
    const result = mapSpecTypeTsType("tuple");
    expect(result.supported).toBe(false);
    expect(result.tsType).toBe("unknown");
  });

  it("is case-insensitive", () => {
    expect(mapSpecTypeTsType("U128")).toEqual({ tsType: "bigint", supported: true });
    expect(mapSpecTypeTsType("BOOL")).toEqual({ tsType: "boolean", supported: true });
    expect(mapSpecTypeTsType("Address")).toEqual({ tsType: "string", supported: true });
  });

  it("maps all numeric types to bigint", () => {
    for (const t of ["u32", "u64", "u128", "u256", "i32", "i64", "i128", "i256"]) {
      expect(mapSpecTypeTsType(t)).toEqual({ tsType: "bigint", supported: true });
    }
  });

  it("maps bytes and bytes_n to Uint8Array", () => {
    expect(mapSpecTypeTsType("bytes")).toEqual({ tsType: "Uint8Array", supported: true });
    expect(mapSpecTypeTsType("bytes_n")).toEqual({ tsType: "Uint8Array", supported: true });
  });

  it("maps string and symbol to string", () => {
    expect(mapSpecTypeTsType("string")).toEqual({ tsType: "string", supported: true });
    expect(mapSpecTypeTsType("symbol")).toEqual({ tsType: "string", supported: true });
  });

  it("maps map and vec to their container types", () => {
    expect(mapSpecTypeTsType("map")).toEqual({ tsType: "Map<unknown, unknown>", supported: true });
    expect(mapSpecTypeTsType("vec")).toEqual({ tsType: "unknown[]", supported: true });
  });

  it("maps parameterized vec, option, map, and tuple types", () => {
    expect(mapSpecTypeTsType("vec<u32>")).toEqual({ tsType: "bigint[]", supported: true });
    expect(mapSpecTypeTsType("option<address>")).toEqual({
      tsType: "string | undefined",
      supported: true,
    });
    expect(mapSpecTypeTsType("map<string,u128>")).toEqual({
      tsType: "Map<string, bigint>",
      supported: true,
    });
    expect(mapSpecTypeTsType("(u32,string)")).toEqual({
      tsType: "[bigint, string]",
      supported: true,
    });
  });
});

// ─── generateClientInterface ──────────────────────────────────────────────────

describe("generateClientInterface", () => {
  it("generates interface from fixture functions", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.functions).toHaveLength(3);
    expect(result.data.interfaceName).toBe("ContractClient");
  });

  it("generated source contains interface keyword", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.source).toContain("interface ContractClient");
  });

  it("generated source contains export keyword", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.source).toContain("export interface");
  });

  it("generates correct parameter types from fixture", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const transferFn = result.data.functions.find((f) => f.name === "transfer")!;
    expect(transferFn.params[0]).toEqual({ name: "param0", tsType: "string" });
    expect(transferFn.params[1]).toEqual({ name: "param1", tsType: "string" });
    expect(transferFn.params[2]).toEqual({ name: "param2", tsType: "bigint" });
    expect(transferFn.returnType).toBe("boolean");
  });

  it("maps void return type correctly", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const initFn = result.data.functions.find((f) => f.name === "initialize")!;
    expect(initFn.returnType).toBe("void");
  });

  it("fullyTyped is true when all types are supported", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.fullyTyped).toBe(true);
  });

  it("unsupportedFunctions is empty when all types are known", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.unsupportedFunctions).toHaveLength(0);
  });

  it("unsupported spec types map to unknown and are reported (not silently skipped)", () => {
    const fns = [
      { name: "doSomething", params: ["address", "tuple"], returns: "custom_struct" },
    ];
    const result = generateClientInterface(fns);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const fn = result.data.functions[0];
    expect(fn.fullyTyped).toBe(false);
    expect(fn.unsupportedTypes).toContain("tuple");
    expect(fn.unsupportedTypes).toContain("custom_struct");
    // param with unsupported type maps to "unknown"
    expect(fn.params[1].tsType).toBe("unknown");
    expect(fn.returnType).toBe("unknown");
  });

  it("fullyTyped is false when any function has unsupported types", () => {
    const fns = [
      { name: "good", params: ["address"], returns: "u128" },
      { name: "bad", params: ["tuple"], returns: "void" },
    ];
    const result = generateClientInterface(fns);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.fullyTyped).toBe(false);
  });

  it("unsupportedFunctions contains functions with unknown types", () => {
    const fns = [
      { name: "good", params: ["address"], returns: "u128" },
      { name: "bad", params: ["tuple"], returns: "void" },
    ];
    const result = generateClientInterface(fns);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.unsupportedFunctions).toHaveLength(1);
    expect(result.data.unsupportedFunctions[0].name).toBe("bad");
  });

  it("generated source includes WARNING comment for unsupported types", () => {
    const fns = [{ name: "doSomething", params: ["tuple"], returns: "void" }];
    const result = generateClientInterface(fns);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.source).toContain("WARNING: unsupported types:");
    expect(result.data.source).toContain("tuple");
  });

  it("strict mode returns error when unsupported types present", () => {
    const fns = [
      { name: "doSomething", params: ["address", "tuple"], returns: "void" },
    ];
    const result = generateClientInterface(fns, { strict: true });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("INVALID_CONFIG");
    expect(result.error.message).toContain("Unsupported spec types in strict mode");
    expect(result.error.message).toContain("tuple");
  });

  it("strict mode succeeds when all types are supported", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS, { strict: true });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.fullyTyped).toBe(true);
  });

  it("returns error for empty functions array", () => {
    const result = generateClientInterface([]);
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("INVALID_CONFIG");
    expect(result.error.message).toContain("non-empty array");
  });

  it("returns error when functions is not an array", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = generateClientInterface(null as any);
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("INVALID_CONFIG");
  });

  it("respects custom interfaceName option", () => {
    const result = generateClientInterface(FIXTURE_FUNCTIONS, {
      interfaceName: "TokenClient",
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.interfaceName).toBe("TokenClient");
    expect(result.data.source).toContain("interface TokenClient");
  });

  it("generates param0, param1 names in order", () => {
    const fns = [{ name: "fn", params: ["address", "u64", "bool"], returns: "void" }];
    const result = generateClientInterface(fns);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const fn = result.data.functions[0];
    expect(fn.params[0].name).toBe("param0");
    expect(fn.params[1].name).toBe("param1");
    expect(fn.params[2].name).toBe("param2");
  });

  it("handles functions with no parameters", () => {
    const fns = [{ name: "getVersion", params: [], returns: "u32" }];
    const result = generateClientInterface(fns);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const fn = result.data.functions[0];
    expect(fn.params).toHaveLength(0);
    expect(result.data.source).toContain("getVersion(): bigint");
  });
});
