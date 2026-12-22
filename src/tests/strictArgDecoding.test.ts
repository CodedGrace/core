import { describe, expect, it } from "vitest";
import {
  validateArgsStrict,
  encodeContractArgsStrict,
} from "../soroban/strictArgDecoding";
import type { ContractMethod } from "../soroban/types";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeMethod(
  inputs: Array<{ name: string; type: string }>,
  name = "testMethod",
): ContractMethod {
  return {
    name,
    inputs,
    returnType: null,
  };
}

// ─── validateArgsStrict ───────────────────────────────────────────────────────

describe("validateArgsStrict", () => {
  it("returns valid=false when argument count does not match", () => {
    const method = makeMethod([{ name: "amount", type: "u32" }]);
    const result = validateArgsStrict(method, []);
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toContain("expects 1 argument(s), got 0");
  });

  it("returns valid=false and reports argIndex=-1 on count mismatch", () => {
    const method = makeMethod([
      { name: "a", type: "u32" },
      { name: "b", type: "bool" },
    ]);
    const result = validateArgsStrict(method, [1]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].argIndex).toBe(-1);
  });

  it("returns valid=false when bool arg receives a non-boolean", () => {
    const method = makeMethod([{ name: "flag", type: "bool" }]);
    const result = validateArgsStrict(method, [1]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("bool");
    expect(result.issues[0].argName).toBe("flag");
    expect(result.issues[0].argIndex).toBe(0);
  });

  it("returns valid=true when bool arg receives a boolean", () => {
    const method = makeMethod([{ name: "flag", type: "bool" }]);
    expect(validateArgsStrict(method, [true]).valid).toBe(true);
    expect(validateArgsStrict(method, [false]).valid).toBe(true);
  });

  it("returns valid=false for u32 when value is negative", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    const result = validateArgsStrict(method, [-1]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("u32");
  });

  it("returns valid=false for u32 when value exceeds 4294967295", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    const result = validateArgsStrict(method, [4294967296]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("u32");
  });

  it("returns valid=true for a valid u32 value", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    expect(validateArgsStrict(method, [0]).valid).toBe(true);
    expect(validateArgsStrict(method, [4294967295]).valid).toBe(true);
    expect(validateArgsStrict(method, [100]).valid).toBe(true);
  });

  it("returns valid=false for i32 out of range (too large)", () => {
    const method = makeMethod([{ name: "n", type: "i32" }]);
    const result = validateArgsStrict(method, [2147483648]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("i32");
  });

  it("returns valid=false for i32 out of range (too small)", () => {
    const method = makeMethod([{ name: "n", type: "i32" }]);
    const result = validateArgsStrict(method, [-2147483649]);
    expect(result.valid).toBe(false);
  });

  it("returns valid=true for a valid i32 value at boundary", () => {
    const method = makeMethod([{ name: "n", type: "i32" }]);
    expect(validateArgsStrict(method, [-2147483648]).valid).toBe(true);
    expect(validateArgsStrict(method, [2147483647]).valid).toBe(true);
  });

  it("returns valid=false when a non-void type receives null", () => {
    const method = makeMethod([{ name: "amount", type: "u64" }]);
    const result = validateArgsStrict(method, [null]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("Null or undefined");
  });

  it("returns valid=false when a non-void type receives undefined", () => {
    const method = makeMethod([{ name: "amount", type: "string" }]);
    const result = validateArgsStrict(method, [undefined]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("Null or undefined");
  });

  it("returns valid=true when void type receives undefined", () => {
    const method = makeMethod([{ name: "nothing", type: "void" }]);
    expect(validateArgsStrict(method, [undefined]).valid).toBe(true);
  });

  it("returns valid=true when void type receives null", () => {
    const method = makeMethod([{ name: "nothing", type: "void" }]);
    expect(validateArgsStrict(method, [null]).valid).toBe(true);
  });

  it("returns valid=false when void type receives a non-null value", () => {
    const method = makeMethod([{ name: "nothing", type: "void" }]);
    const result = validateArgsStrict(method, [42]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("declared void");
  });

  it("returns valid=false for an unknown/unrecognized type", () => {
    const method = makeMethod([{ name: "x", type: "weirdtype" }]);
    const result = validateArgsStrict(method, ["anything"]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("unrecognized type");
    expect(result.issues[0].message).toContain("weirdtype");
  });

  it("returns valid=true for a valid string value", () => {
    const method = makeMethod([{ name: "label", type: "string" }]);
    expect(validateArgsStrict(method, ["hello world"]).valid).toBe(true);
    expect(validateArgsStrict(method, [""]).valid).toBe(true);
  });

  it("returns valid=false when string type receives a non-string", () => {
    const method = makeMethod([{ name: "label", type: "string" }]);
    const result = validateArgsStrict(method, [123]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("expects string");
  });

  it("returns valid=false when symbol is too long (>32 chars)", () => {
    const method = makeMethod([{ name: "sym", type: "symbol" }]);
    const longSymbol = "a".repeat(33);
    const result = validateArgsStrict(method, [longSymbol]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("symbol must be 1–32 characters");
  });

  it("returns valid=true for a symbol of exactly 32 characters", () => {
    const method = makeMethod([{ name: "sym", type: "symbol" }]);
    expect(validateArgsStrict(method, ["a".repeat(32)]).valid).toBe(true);
  });

  it("returns valid=false when symbol is empty", () => {
    const method = makeMethod([{ name: "sym", type: "symbol" }]);
    const result = validateArgsStrict(method, [""]);
    expect(result.valid).toBe(false);
  });

  it("returns valid=false when bytes type receives a string", () => {
    const method = makeMethod([{ name: "data", type: "bytes" }]);
    const result = validateArgsStrict(method, ["notbytes"]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("Uint8Array or Buffer");
  });

  it("returns valid=true when bytes type receives a Uint8Array", () => {
    const method = makeMethod([{ name: "data", type: "bytes" }]);
    expect(validateArgsStrict(method, [new Uint8Array([1, 2, 3])]).valid).toBe(true);
  });

  it("returns valid=false when vec/array type receives a non-array", () => {
    const method = makeMethod([{ name: "items", type: "vec" }]);
    const result = validateArgsStrict(method, [{ key: "val" }]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("expects array");
  });

  it("returns valid=true for vec with an array value", () => {
    const method = makeMethod([{ name: "items", type: "vec" }]);
    expect(validateArgsStrict(method, [[1, 2, 3]]).valid).toBe(true);
  });

  it("returns valid=false when map type receives an array", () => {
    const method = makeMethod([{ name: "data", type: "map" }]);
    const result = validateArgsStrict(method, [[1, 2]]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("expects object (map)");
  });

  it("returns valid=true for valid address string (56 uppercase alphanumeric)", () => {
    const method = makeMethod([{ name: "addr", type: "address" }]);
    // 56-char uppercase alphanumeric Stellar-style address
    const validAddr = "G" + "A".repeat(55);
    expect(validateArgsStrict(method, [validAddr]).valid).toBe(true);
  });

  it("returns valid=false for address with wrong length", () => {
    const method = makeMethod([{ name: "addr", type: "address" }]);
    const result = validateArgsStrict(method, ["GABC"]);
    expect(result.valid).toBe(false);
    expect(result.issues[0].message).toContain("valid Stellar address");
  });

  it("returns valid=false for address with lowercase letters", () => {
    const method = makeMethod([{ name: "addr", type: "address" }]);
    const result = validateArgsStrict(method, ["g" + "a".repeat(55)]);
    expect(result.valid).toBe(false);
  });

  it("collects multiple issues across different arguments", () => {
    const method = makeMethod([
      { name: "flag", type: "bool" },
      { name: "amount", type: "u32" },
    ]);
    const result = validateArgsStrict(method, ["notbool", -1]);
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(2);
  });

  it("validates bigint values for u64", () => {
    const method = makeMethod([{ name: "n", type: "u64" }]);
    expect(validateArgsStrict(method, [100n]).valid).toBe(true);
    expect(validateArgsStrict(method, [-1n]).valid).toBe(false);
  });

  it("validates bigint at u128 upper boundary", () => {
    const method = makeMethod([{ name: "n", type: "u128" }]);
    const max128 = (1n << 128n) - 1n;
    expect(validateArgsStrict(method, [max128]).valid).toBe(true);
    expect(validateArgsStrict(method, [max128 + 1n]).valid).toBe(false);
  });

  it("validates bigint at i128 negative boundary", () => {
    const method = makeMethod([{ name: "n", type: "i128" }]);
    const min128 = -(1n << 127n);
    expect(validateArgsStrict(method, [min128]).valid).toBe(true);
    expect(validateArgsStrict(method, [min128 - 1n]).valid).toBe(false);
  });
});

// ─── encodeContractArgsStrict ─────────────────────────────────────────────────

describe("encodeContractArgsStrict", () => {
  it("delegates to permissive encoding when strict=false", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    const result = encodeContractArgsStrict(method, [42], { strict: false });
    expect(result.status).toBe("ok");
  });

  it("delegates to permissive encoding when strict option is omitted", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    const result = encodeContractArgsStrict(method, [42]);
    expect(result.status).toBe("ok");
  });

  it("encodes correctly with strict=true and valid args", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    const result = encodeContractArgsStrict(method, [100], { strict: true });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(1);
    }
  });

  it("returns error result with strict=true and invalid arg type", () => {
    const method = makeMethod([{ name: "flag", type: "bool" }]);
    const result = encodeContractArgsStrict(method, ["notbool"], { strict: true });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe("VALIDATION");
      expect(result.error.message).toContain("Strict argument validation failed");
      expect(result.error.message).toContain("flag");
    }
  });

  it("returns error result with strict=true and u32 out of range", () => {
    const method = makeMethod([{ name: "amount", type: "u32" }]);
    const result = encodeContractArgsStrict(method, [-5], { strict: true });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe("VALIDATION");
    }
  });

  it("returns error result with strict=true and argument count mismatch", () => {
    const method = makeMethod([
      { name: "a", type: "u32" },
      { name: "b", type: "bool" },
    ]);
    const result = encodeContractArgsStrict(method, [1], { strict: true });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toContain("expects 2 argument(s), got 1");
    }
  });

  it("encodes multiple valid arguments with strict=true", () => {
    const method = makeMethod([
      { name: "flag", type: "bool" },
      { name: "label", type: "string" },
      { name: "amount", type: "u32" },
    ]);
    const result = encodeContractArgsStrict(
      method,
      [true, "transfer", 500],
      { strict: true },
    );
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(3);
    }
  });

  it("surfaces all validation issues in the error message when multiple args fail (strict=true)", () => {
    const method = makeMethod([
      { name: "flag", type: "bool" },
      { name: "amount", type: "u32" },
    ]);
    const result = encodeContractArgsStrict(method, ["notbool", -99], { strict: true });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      // Both failures should appear in the message
      expect(result.error.message).toContain("flag");
      expect(result.error.message).toContain("amount");
    }
  });

  it("sets data=null and error.category=validation on strict failure", () => {
    const method = makeMethod([{ name: "n", type: "u32" }]);
    const result = encodeContractArgsStrict(method, ["wrong"], { strict: true });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.data).toBeNull();
      expect(result.error.category).toBe("validation");
    }
  });
});
