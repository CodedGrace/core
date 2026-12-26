/**
 * Contract client interface generator (#358).
 *
 * Generates TypeScript interface strings from contract spec function definitions.
 * Unsupported spec types fail explicitly (or map to `unknown` with a warning)
 * rather than being silently skipped or coerced to `any`.
 *
 * Design notes
 * ------------
 * - XDR serialization is not performed here. The generated interface is a
 *   TypeScript source string only. Use `encodeContractArgs` / `decodeContractValue`
 *   for XDR at invocation time.
 * - Type mapping is case-insensitive so spec variants like "U128" or "Bool" match.
 * - `generateClientInterface` never throws; all error paths return a `SorokitResult`.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * A single parameter in a generated function signature.
 */
export interface GeneratedParam {
  name: string;
  /** TypeScript type string, e.g. "string", "bigint", "boolean", "unknown" */
  tsType: string;
}

/**
 * A generated function signature derived from a contract spec function.
 */
export interface GeneratedFunction {
  /** Function name from the contract spec. */
  name: string;
  /** Parameter list in declaration order. */
  params: GeneratedParam[];
  /** TypeScript return type string. */
  returnType: string;
  /** Whether all parameter and return types could be resolved. */
  fullyTyped: boolean;
  /** Type names that could not be mapped (empty when fullyTyped is true). */
  unsupportedTypes: string[];
}

/**
 * Result of generating a typed client interface from a contract spec.
 */
export interface GeneratedClientInterface {
  /** Name of the generated TypeScript interface. */
  interfaceName: string;
  /** All generated function signatures. */
  functions: GeneratedFunction[];
  /** Functions with at least one unsupported type (explicitly flagged, not silently skipped). */
  unsupportedFunctions: GeneratedFunction[];
  /** Whether all functions are fully typed. */
  fullyTyped: boolean;
  /** TypeScript source code for the generated interface. */
  source: string;
}

/**
 * Input spec function shape accepted by the generator.
 * Compatible with ContractSpecFunction from contractSpecCompatibility.ts.
 */
export interface SpecFunctionInput {
  name: string;
  /** Parameter types in order, e.g. ["address", "u128", "bool"] */
  params: string[];
  /** Return type string, e.g. "u64" or "void" */
  returns: string;
}

/** Options for client interface generation. */
export interface GenerateClientInterfaceOptions {
  /** Name of the generated TypeScript interface. Default: "ContractClient" */
  interfaceName?: string;
  /**
   * When true, the generation fails if any function has an unsupported type.
   * When false (default), unsupported types map to `unknown` and are reported.
   */
  strict?: boolean;
}

// ─── Type mapping ─────────────────────────────────────────────────────────────

/**
 * Mapping from Soroban/XDR spec type names (lowercase) to TypeScript types.
 */
const SPEC_TYPE_MAP: Record<string, string> = {
  u32: "bigint",
  u64: "bigint",
  u128: "bigint",
  u256: "bigint",
  i32: "bigint",
  i64: "bigint",
  i128: "bigint",
  i256: "bigint",
  bool: "boolean",
  string: "string",
  symbol: "string",
  bytes: "Uint8Array",
  bytes_n: "Uint8Array",
  address: "string",
  void: "void",
  map: "Map<unknown, unknown>",
  vec: "unknown[]",
};

/**
 * Maps a spec type string to a TypeScript type.
 *
 * Returns `{ tsType: "unknown", supported: false }` for unrecognized types.
 * Matching is case-insensitive.
 */
export function mapSpecTypeTsType(specType: string): { tsType: string; supported: boolean } {
  const normalized = specType.trim().toLowerCase();
  const tsType = SPEC_TYPE_MAP[normalized];
  if (tsType !== undefined) {
    return { tsType, supported: true };
  }

  const vecMatch = /^vec<(.+)>$/.exec(normalized);
  if (vecMatch) {
    const element = mapSpecTypeTsType(vecMatch[1]!);
    return element.supported
      ? { tsType: `${element.tsType}[]`, supported: true }
      : { tsType: "unknown[]", supported: false };
  }

  const optionMatch = /^option<(.+)>$/.exec(normalized);
  if (optionMatch) {
    const value = mapSpecTypeTsType(optionMatch[1]!);
    return value.supported
      ? { tsType: `${value.tsType} | undefined`, supported: true }
      : { tsType: "unknown | undefined", supported: false };
  }

  const mapMatch = /^map<([^,]+),(.+)>$/.exec(normalized);
  if (mapMatch) {
    const key = mapSpecTypeTsType(mapMatch[1]!.trim());
    const value = mapSpecTypeTsType(mapMatch[2]!.trim());
    if (key.supported && value.supported) {
      return { tsType: `Map<${key.tsType}, ${value.tsType}>`, supported: true };
    }
  }

  const tupleMatch = /^\((.*)\)$/.exec(normalized);
  if (tupleMatch) {
    const parts = tupleMatch[1]!.split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.length > 0) {
      const mapped = parts.map((part) => mapSpecTypeTsType(part));
      if (mapped.every((part) => part.supported)) {
        return { tsType: `[${mapped.map((part) => part.tsType).join(", ")}]`, supported: true };
      }
    }
  }

  return { tsType: "unknown", supported: false };
}

// ─── Source generation helpers ────────────────────────────────────────────────

function buildFunctionLine(fn: GeneratedFunction): string {
  const paramList = fn.params.map((p) => `${p.name}: ${p.tsType}`).join(", ");
  const signature = `  ${fn.name}(${paramList}): ${fn.returnType};`;
  if (!fn.fullyTyped) {
    const warningComment = `  // WARNING: unsupported types: ${fn.unsupportedTypes.join(", ")}`;
    return `${warningComment}\n${signature}`;
  }
  return signature;
}

function buildInterfaceSource(interfaceName: string, functions: GeneratedFunction[]): string {
  const lines = functions.map(buildFunctionLine).join("\n");
  return `export interface ${interfaceName} {\n${lines}\n}`;
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Generates a typed TypeScript client interface from a list of contract spec functions.
 *
 * @param functions - Array of spec function descriptors.
 * @param options   - Optional configuration (interface name, strict mode).
 * @returns A `SorokitResult` containing the generated interface metadata and source,
 *          or an error if the input is invalid or strict mode rejects unsupported types.
 */
export function generateClientInterface(
  functions: SpecFunctionInput[],
  options?: GenerateClientInterfaceOptions,
): SorokitResult<GeneratedClientInterface> {
  if (!Array.isArray(functions) || functions.length === 0) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "functions must be a non-empty array",
    );
  }

  const interfaceName = options?.interfaceName ?? "ContractClient";
  const strict = options?.strict ?? false;

  const generatedFunctions: GeneratedFunction[] = functions.map((fn) => {
    const unsupportedTypes: string[] = [];

    const params: GeneratedParam[] = fn.params.map((specType, index) => {
      const { tsType, supported } = mapSpecTypeTsType(specType);
      if (!supported) {
        unsupportedTypes.push(specType);
      }
      return { name: `param${index}`, tsType };
    });

    const returnMapping = mapSpecTypeTsType(fn.returns);
    if (!returnMapping.supported) {
      unsupportedTypes.push(fn.returns);
    }

    const fullyTyped = unsupportedTypes.length === 0;

    return {
      name: fn.name,
      params,
      returnType: returnMapping.tsType,
      fullyTyped,
      unsupportedTypes,
    };
  });

  const unsupportedFunctions = generatedFunctions.filter((fn) => !fn.fullyTyped);

  if (strict && unsupportedFunctions.length > 0) {
    const allUnsupportedTypeNames = unsupportedFunctions.flatMap(
      (fn) => fn.unsupportedTypes,
    );
    // Deduplicate for a clean error message.
    const uniqueNames = [...new Set(allUnsupportedTypeNames)];
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Unsupported spec types in strict mode: ${uniqueNames.join(", ")}`,
    );
  }

  const source = buildInterfaceSource(interfaceName, generatedFunctions);
  const fullyTyped = unsupportedFunctions.length === 0;

  return ok<GeneratedClientInterface>({
    interfaceName,
    functions: generatedFunctions,
    unsupportedFunctions,
    fullyTyped,
    source,
  });
}
