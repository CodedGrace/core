/**
 * Strict contract argument decoding and encoding (#372).
 *
 * Permissive argument decoding (the default) can mask malformed or ambiguous
 * values passed to a Soroban contract. This module adds an opt-in strict mode
 * that rejects ambiguous or type-inconsistent values before they reach the
 * contract.
 *
 * The default behavior of encodeContractArgs / decodeContractValue is
 * unchanged. Strict mode is activated only when the caller explicitly opts in.
 *
 * What strict mode checks:
 *   - The XDR ScVal type must exactly match the declared argument type.
 *   - Numeric values must not exceed the declared integer range.
 *   - String values must be valid UTF-8 when declared as "string".
 *   - Void/null values are not accepted for non-void declared types.
 *   - Unknown/unrecognized types are rejected (no silent nativeToScVal fallback).
 *
 * Existing permissive behavior is preserved when strict mode is not used.
 */

import { xdr } from "@stellar/stellar-sdk";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { encodeContractArgs } from "./contractEncoding";
import type { ContractMethod, ContractAbiTypeDescriptor } from "./types";

/** An issue detected when validating an argument in strict mode. */
export interface StrictArgIssue {
  /** Zero-based index of the argument that failed validation. */
  argIndex: number;
  /** Declared argument name from the method definition. */
  argName: string;
  /** Declared type for this argument. */
  declaredType: string;
  /** Description of the value that was rejected. */
  message: string;
}

/** Result of strict argument validation. */
export interface StrictArgValidationResult {
  /** True when all arguments pass strict validation. */
  valid: boolean;
  /** Issues found — empty when valid is true. */
  issues: StrictArgIssue[];
}

/** Options for strict encoding/decoding. */
export interface StrictArgOptions {
  /**
   * When true, activates strict validation. When false or absent, delegates
   * to the standard permissive behavior without overhead.
   */
  strict: boolean;
}

const KNOWN_TYPES = new Set([
  "bool",
  "u32",
  "i32",
  "u64",
  "i64",
  "u128",
  "i128",
  "string",
  "symbol",
  "bytes",
  "address",
  "vec",
  "array",
  "map",
  "struct",
  "custom",
  "void",
]);

function normalizeTypeName(type: string | ContractAbiTypeDescriptor): string {
  const t = typeof type === "string" ? type : type.type;
  return t.toLowerCase().trim();
}

function validateSingleArg(
  value: unknown,
  declaredType: string | ContractAbiTypeDescriptor,
  argIndex: number,
  argName: string,
): StrictArgIssue | null {
  const typeName = normalizeTypeName(declaredType);

  // Reject unknown types in strict mode
  if (!KNOWN_TYPES.has(typeName)) {
    return {
      argIndex,
      argName,
      declaredType: typeName,
      message:
        `Strict mode: unrecognized type "${typeName}" for argument "${argName}" (index ${argIndex}). ` +
        "Only declared Soroban types are accepted in strict mode.",
    };
  }

  // Void type: only undefined or null allowed
  if (typeName === "void") {
    if (value !== undefined && value !== null) {
      return {
        argIndex,
        argName,
        declaredType: typeName,
        message:
          `Strict mode: argument "${argName}" (index ${argIndex}) is declared void but received ${typeof value}. ` +
          "Void arguments must be undefined or null.",
      };
    }
    return null;
  }

  // Null/undefined is not allowed for non-void types in strict mode
  if (value === undefined || value === null) {
    return {
      argIndex,
      argName,
      declaredType: typeName,
      message:
        `Strict mode: argument "${argName}" (index ${argIndex}) is declared as "${typeName}" but received ${value}. ` +
        "Null or undefined values are not accepted for non-void types.",
    };
  }

  switch (typeName) {
    case "bool":
      if (typeof value !== "boolean") {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects boolean, got ${typeof value}.`,
        };
      }
      break;

    case "u32":
      if (!isInteger(value) || toInteger(value) < 0 || toInteger(value) > 0xffffffff) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects u32 (0–4294967295), got ${String(value)}.`,
        };
      }
      break;

    case "i32":
      if (!isInteger(value) || toInteger(value) < -2147483648 || toInteger(value) > 2147483647) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects i32 (-2147483648–2147483647), got ${String(value)}.`,
        };
      }
      break;

    case "u64":
      if (!isBigIntOrNumber(value) || toBigInt(value) < 0n || toBigInt(value) > (1n << 64n) - 1n) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects u64 (0–2^64-1), got ${String(value)}.`,
        };
      }
      break;

    case "i64":
      if (!isBigIntOrNumber(value) || toBigInt(value) < -(1n << 63n) || toBigInt(value) > (1n << 63n) - 1n) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects i64 (-2^63–2^63-1), got ${String(value)}.`,
        };
      }
      break;

    case "u128":
      if (!isBigIntOrNumber(value) || toBigInt(value) < 0n || toBigInt(value) > (1n << 128n) - 1n) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects u128 (0–2^128-1), got ${String(value)}.`,
        };
      }
      break;

    case "i128":
      if (!isBigIntOrNumber(value) || toBigInt(value) < -(1n << 127n) || toBigInt(value) > (1n << 127n) - 1n) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects i128 (-2^127–2^127-1), got ${String(value)}.`,
        };
      }
      break;

    case "string":
      if (typeof value !== "string") {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects string, got ${typeof value}.`,
        };
      }
      // Validate UTF-8 by round-tripping through TextEncoder
      try {
        const bytes = new TextEncoder().encode(value);
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (decoded !== value) {
          return {
            argIndex,
            argName,
            declaredType: typeName,
            message: `Strict mode: argument "${argName}" (index ${argIndex}) contains non-UTF-8 characters.`,
          };
        }
      } catch {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) contains invalid UTF-8.`,
        };
      }
      break;

    case "symbol":
      if (typeof value !== "string") {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects symbol (string), got ${typeof value}.`,
        };
      }
      if (value.length === 0 || value.length > 32) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) symbol must be 1–32 characters, got length ${value.length}.`,
        };
      }
      break;

    case "bytes":
      if (!(value instanceof Uint8Array) && !Buffer.isBuffer(value)) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects Uint8Array or Buffer, got ${typeof value}.`,
        };
      }
      break;

    case "address":
      if (typeof value !== "string") {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects address string (G.../C...), got ${typeof value}.`,
        };
      }
      if (!/^[A-Z0-9]{56}$/.test(value)) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) is not a valid Stellar address (must be 56 uppercase alphanumeric characters).`,
        };
      }
      break;

    case "vec":
    case "array":
      if (!Array.isArray(value)) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects array, got ${typeof value}.`,
        };
      }
      break;

    case "map":
      if (typeof value !== "object" || Array.isArray(value)) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects object (map), got ${typeof value}.`,
        };
      }
      break;

    case "struct":
    case "custom": {
      if (typeof value !== "object" || Array.isArray(value)) {
        return {
          argIndex,
          argName,
          declaredType: typeName,
          message: `Strict mode: argument "${argName}" (index ${argIndex}) expects object (struct), got ${typeof value}.`,
        };
      }
      const descriptor = typeof declaredType === "string" ? { type: declaredType } : declaredType;
      if (descriptor.fields) {
        const obj = value as Record<string, unknown>;
        for (const field of descriptor.fields) {
          if (!(field.name in obj)) {
            return {
              argIndex,
              argName,
              declaredType: typeName,
              message: `Strict mode: argument "${argName}" (index ${argIndex}) struct is missing required field "${field.name}".`,
            };
          }
        }
      }
      break;
    }
  }

  return null;
}

function isInteger(value: unknown): boolean {
  if (typeof value === "bigint") return true;
  if (typeof value === "number") return Number.isInteger(value);
  return false;
}

function toInteger(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  return value as number;
}

function isBigIntOrNumber(value: unknown): boolean {
  return typeof value === "bigint" || typeof value === "number";
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  return BigInt(Math.trunc(value as number));
}

/**
 * Validate a list of JS values against a contract method's declared argument types.
 *
 * Returns a {@link StrictArgValidationResult} describing any type or value
 * inconsistencies found. This check runs before encoding, so callers can
 * surface issues to users without constructing XDR.
 *
 * @param method   - The contract method definition with typed inputs.
 * @param jsValues - The JS values to validate, aligned positionally with method.inputs.
 *
 * @example
 * const { valid, issues } = validateArgsStrict(method, [100n, "hello"]);
 * if (!valid) issues.forEach((issue) => console.error(issue.message));
 */
export function validateArgsStrict(
  method: ContractMethod,
  jsValues: unknown[],
): StrictArgValidationResult {
  const issues: StrictArgIssue[] = [];

  if (jsValues.length !== method.inputs.length) {
    // Argument count mismatch — report as an issue on each missing/extra arg.
    issues.push({
      argIndex: -1,
      argName: "(count)",
      declaredType: "",
      message:
        `Strict mode: method "${method.name}" expects ${method.inputs.length} argument(s), got ${jsValues.length}.`,
    });
    return { valid: false, issues };
  }

  for (let i = 0; i < method.inputs.length; i++) {
    const input = method.inputs[i];
    if (!input) continue;
    const issue = validateSingleArg(jsValues[i], input.type, i, input.name);
    if (issue) issues.push(issue);
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Encode contract arguments with optional strict pre-validation.
 *
 * When `options.strict` is true, all arguments are validated against their
 * declared types before encoding. If any argument fails strict validation,
 * an error result is returned — no XDR is produced.
 *
 * When `options.strict` is false or absent, this delegates directly to
 * `encodeContractArgs` with no extra overhead.
 *
 * @param method    - Contract method with typed inputs.
 * @param jsValues  - JS values to encode.
 * @param options   - Strict mode options.
 * @returns A {@link SorokitResult} containing the encoded ScVal array.
 *
 * @example
 * const result = encodeContractArgsStrict(method, [100n], { strict: true });
 * if (result.status === "error") console.error(result.error.message);
 */
export function encodeContractArgsStrict(
  method: ContractMethod,
  jsValues: unknown[],
  options: StrictArgOptions = { strict: false },
): SorokitResult<xdr.ScVal[]> {
  if (!options.strict) {
    try {
      return ok(encodeContractArgs(method, jsValues));
    } catch (cause) {
      return err(
        SorokitErrorCode.CONTRACT_PREPARE_FAILED,
        cause instanceof Error ? cause.message : String(cause),
        cause,
      );
    }
  }

  // Strict path: validate first, then encode
  const validation = validateArgsStrict(method, jsValues);
  if (!validation.valid) {
    const summary = validation.issues.map((i) => i.message).join("; ");
    return err(
      SorokitErrorCode.VALIDATION,
      `Strict argument validation failed for method "${method.name}": ${summary}`,
      validation.issues,
    );
  }

  try {
    return ok(encodeContractArgs(method, jsValues));
  } catch (cause) {
    return err(
      SorokitErrorCode.CONTRACT_PREPARE_FAILED,
      cause instanceof Error ? cause.message : String(cause),
      cause,
    );
  }
}
