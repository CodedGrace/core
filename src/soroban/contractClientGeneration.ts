/**
 * Generate small, typed Soroban client interfaces from a normalized contract spec.
 * XDR conversion remains the caller's responsibility; this module only derives
 * TypeScript declarations and never performs network or signing operations.
 */
import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { ContractSpec } from "./contractSpecCompatibility";

export interface GeneratedSorobanParameter {
  name: string;
  specType: string;
  typescriptType: string;
}

export interface GeneratedSorobanMethod {
  name: string;
  parameters: GeneratedSorobanParameter[];
  specReturnType: string;
  typescriptReturnType: string;
  argsInterfaceName: string;
  resultInterfaceName: string;
}

export interface GeneratedSorobanClient {
  contractId?: string;
  methods: GeneratedSorobanMethod[];
  source: string;
}

function pascalCase(value: string): string {
  return value.replace(/[^a-Za-z0-9]+(.)?/g, (_, char: string | undefined) =>
    (char ?? "").toUpperCase(),
  ).replace(/^./, (char) => char.toUpperCase());
}

export function contractSpecTypeToTypeScript(specType: string): SorokitResult<string> {
  const normalized = specType.trim();
  if (!normalized) {
    return err(SorokitErrorCode.INVALID_CONFIG, "Contract spec type cannot be empty.");
  }

  const primitives: Record<string, string> = {
    bool: "boolean",
    u32: "number",
    i32: "number",
    u64: "bigint",
    i64: "bigint",
    u128: "bigint",
    i128: "bigint",
    u256: "bigint",
    i256: "bigint",
    address: "string",
    string: "string",
    symbol: "string",
    bytes: "Uint8Array",
    void: "void",
  };
  if (primitives[normalized]) return ok(primitives[normalized]);

  const vec = /^vec<(.+)>$/i.exec(normalized);
  if (vec) {
    const element = contractSpecTypeToTypeScript(vec[1]!);
    return element.status === "error"
      ? element
      : ok(`Array<${element.data}>`);
  }

  const option = /^option<(.+)>$/i.exec(normalized);
  if (option) {
    const value = contractSpecTypeToTypeScript(option[1]!);
    return value.status === "error"
      ? value
      : ok(`${value.data} | undefined`);
  }

  const map = /^map<([^,]+),(.+)>$/i.exec(normalized);
  if (map) {
    const key = contractSpecTypeToTypeScript(map[1]!.trim());
    const value = contractSpecTypeToTypeScript(map[2]!.trim());
    if (key.status === "error") return key;
    if (value.status === "error") return value;
    return ok(`Map<${key.data}, ${value.data}>`);
  }

  const tuple = /^\((.*)\)$/.exec(normalized);
  if (tuple) {
    const parts = tuple[1]!.split(",").map((part) => part.trim()).filter(Boolean);
    const values: string[] = [];
    for (const part of parts) {
      const value = contractSpecTypeToTypeScript(part);
      if (value.status === "error") return value;
      values.push(value.data);
    }
    return ok(`[${values.join(", ")}]`);
  }

  return err(
    SorokitErrorCode.INVALID_CONFIG,
    `Unsupported contract spec type "${normalized}". XDR conversion is not synthesized for this type.`,
  );
}

/** Generate typed interfaces and plain-JS-compatible call declarations for a spec. */
export function generateTypedSorobanClient(
  spec: ContractSpec,
): SorokitResult<GeneratedSorobanClient> {
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.functions)) {
    return err(SorokitErrorCode.INVALID_CONFIG, "Contract spec must contain a functions array.");
  }

  const methods: GeneratedSorobanMethod[] = [];
  const declarations: string[] = [];
  if (spec.contractId) {
    declarations.push(`export const contractId = ${JSON.stringify(spec.contractId)} as const;`);
  }

  for (const fn of spec.functions) {
    if (!fn || typeof fn.name !== "string" || fn.name.length === 0) {
      return err(SorokitErrorCode.INVALID_CONFIG, "Every generated method must have a non-empty name.");
    }
    if (!Array.isArray(fn.params) || typeof fn.returns !== "string") {
      return err(SorokitErrorCode.INVALID_CONFIG, `Method "${fn.name}" must expose params and returns.`);
    }

    const parameters: GeneratedSorobanParameter[] = [];
    for (let index = 0; index < fn.params.length; index += 1) {
      const specType = fn.params[index]!;
      const mapped = contractSpecTypeToTypeScript(specType);
      if (mapped.status === "error") {
        return err(
          mapped.error.code,
          `Cannot generate method "${fn.name}" parameter ${index + 1}: ${mapped.error.message}`,
        );
      }
      parameters.push({
        name: fn.paramNames?.[index] ?? `arg${index}`,
        specType,
        typescriptType: mapped.data,
      });
    }

    const returnType = contractSpecTypeToTypeScript(fn.returns);
    if (returnType.status === "error") {
      return err(
        returnType.error.code,
        `Cannot generate method "${fn.name}" result: ${returnType.error.message}`,
      );
    }

    const baseName = pascalCase(fn.name);
    const argsInterfaceName = `${baseName}Args`;
    const resultInterfaceName = `${baseName}Result`;
    methods.push({
      name: fn.name,
      parameters,
      specReturnType: fn.returns,
      typescriptReturnType: returnType.data,
      argsInterfaceName,
      resultInterfaceName,
    });

    declarations.push(`export interface ${argsInterfaceName} {`);
    for (const parameter of parameters) {
      declarations.push(`  ${parameter.name}: ${parameter.typescriptType};`);
    }
    declarations.push("}");
    declarations.push(`export type ${resultInterfaceName} = ${returnType.data};`);
  }

  return ok({
    ...(spec.contractId ? { contractId: spec.contractId } : {}),
    methods,
    source: declarations.join("\n"),
  });
}
