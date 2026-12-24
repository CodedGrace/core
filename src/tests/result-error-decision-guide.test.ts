/**
 * SorokitResult error decision guide coverage (#315).
 *
 * Pins the decision workflow documented in
 * docs/sorokit-result-decision-guide.md:
 *
 * - success/error narrowing works through the type guards and helpers, with
 *   assertOk/assertNever failing loudly instead of producing fallbacks;
 * - classifyErrorDomain maps representative codes to each failure domain,
 *   and error.recovery.retryable agrees with the retry policy for each
 *   domain, including terminal boundary codes;
 * - trace ids can be attached for support correlation and are not overwritten;
 * - throwing boundaries convert to error results through toSorokitResult;
 * - the guide covers fallback-flagging (fromFallback) and the reference doc
 *   links to the quick decision guide.
 */
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import * as sorokitCore from "../index";
import {
  ok,
  err,
  isOk,
  isErr,
  isErrorCode,
  assertOk,
  assertNever,
  attachTraceId,
  toSorokitResult,
  SorokitErrorCode,
  SorokitErrorCategory,
  classifyErrorDomain,
} from "../index";
import type { SorokitError } from "../index";

const GUIDE_PATH = path.resolve(
  __dirname,
  "../../docs/sorokit-result-decision-guide.md",
);
const GUIDE = fs.readFileSync(GUIDE_PATH, "utf8");

const REFERENCE_PATH = path.resolve(__dirname, "../../docs/error-reference.md");
const REFERENCE = fs.readFileSync(REFERENCE_PATH, "utf8");

describe("result narrowing (#315)", () => {
  it("narrows success results with data and a null error", () => {
    const result = ok({ balances: [] });

    expect(isOk(result)).toBe(true);
    expect(isErr(result)).toBe(false);
    if (isOk(result)) {
      expect(result.data).toEqual({ balances: [] });
      expect(result.error).toBeNull();
    } else {
      throw new Error("expected ok result");
    }
  });

  it("narrows error results with a structured error and null data", () => {
    const result = err(SorokitErrorCode.INVALID_CONFIG, "rpcUrl is missing");

    expect(isErr(result)).toBe(true);
    expect(isOk(result)).toBe(false);
    if (isErr(result)) {
      expect(result.data).toBeNull();
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toBe("rpcUrl is missing");
      expect(result.error.category).toBe(SorokitErrorCategory.VALIDATION);
    } else {
      throw new Error("expected error result");
    }
  });

  it("narrows to a specific error code", () => {
    const result = err(SorokitErrorCode.TX_NOT_FOUND, "hash unknown");

    expect(isErrorCode(result, SorokitErrorCode.TX_NOT_FOUND)).toBe(true);
    expect(isErrorCode(result, SorokitErrorCode.NETWORK_ERROR)).toBe(false);
  });

  it("fails loudly in assertOk and assertNever instead of falling back", () => {
    const failure = err(SorokitErrorCode.VALIDATION, "amount must be positive");

    expect(() => assertOk(failure)).toThrow(/VALIDATION/);
    expect(() => assertOk(failure)).toThrow(/amount must be positive/);
    expect(() =>
      assertNever("unexpected" as never, "status switch"),
    ).toThrow(/status switch/);
  });

  it("attaches a trace id once and never overwrites an existing one", () => {
    const failure = err(SorokitErrorCode.NETWORK_ERROR, "rpc unreachable");
    const first = attachTraceId(failure, "trace-1");
    const second = attachTraceId(first, "trace-2");

    if (isErr(first) && isErr(second)) {
      expect(first.error.traceId).toBe("trace-1");
      expect(second.error.traceId).toBe("trace-1");
    } else {
      throw new Error("expected error results");
    }

    const untouched = attachTraceId(ok(1), "trace-3");
    expect(isOk(untouched)).toBe(true);
  });
});

describe("retryable versus terminal policy (#315)", () => {
  const cases: Array<{
    code: SorokitErrorCode;
    domain: string;
    retryable: boolean;
  }> = [
    { code: SorokitErrorCode.INVALID_CONFIG, domain: "invalid_input", retryable: false },
    { code: SorokitErrorCode.WALLET_SIGN_REJECTED, domain: "wallet_rejection", retryable: false },
    { code: SorokitErrorCode.NETWORK_ERROR, domain: "network_failure", retryable: true },
    { code: SorokitErrorCode.OPERATION_TIMEOUT, domain: "network_failure", retryable: true },
    { code: SorokitErrorCode.CONTRACT_SIMULATE_FAILED, domain: "simulation_failure", retryable: false },
    { code: SorokitErrorCode.TX_SEQUENCE_CONFLICT, domain: "ledger_execution_failure", retryable: false },
  ];

  it("classifies each representative code into its failure domain", () => {
    for (const testCase of cases) {
      const result = err(testCase.code, "fixture message");
      if (isErr(result)) {
        expect(classifyErrorDomain(result.error)).toBe(testCase.domain);
      } else {
        throw new Error("expected error result");
      }
    }
  });

  it("agrees with recovery.retryable for each domain", () => {
    for (const testCase of cases) {
      const result = err(testCase.code, "fixture message");
      if (isErr(result)) {
        expect(result.error.recovery?.retryable).toBe(testCase.retryable);
        expect(typeof result.error.recovery?.action).toBe("string");
      } else {
        throw new Error("expected error result");
      }
    }
  });

  it("reports unmatched codes as the unknown terminal domain", () => {
    const result = err(SorokitErrorCode.INTERNAL, "fixture message");

    if (isErr(result)) {
      expect(classifyErrorDomain(result.error)).toBe("unknown");
      expect(result.error.recovery?.retryable).toBe(false);
    } else {
      throw new Error("expected error result");
    }
  });

  it("uses domain predicates for single-branch decisions", () => {
    const retryable = err(SorokitErrorCode.RATE_LIMITED, "429");
    const terminal = err(SorokitErrorCode.MAINNET_SAFETY_LIMIT, "over threshold");

    if (isErr(retryable) && isErr(terminal)) {
      expect(classifyErrorDomain(retryable.error)).toBe("network_failure");
      expect(classifyErrorDomain(terminal.error)).toBe("invalid_input");
    } else {
      throw new Error("expected error results");
    }
  });
});

describe("throwing boundary conversion (#315)", () => {
  it("converts a thrown error into an INTERNAL error result", async () => {
    const result = await toSorokitResult(() => {
      throw new Error("legacy wallet callback exploded");
    });

    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe(SorokitErrorCode.INTERNAL);
      expect(result.error.message).toBe("legacy wallet callback exploded");
      expect(result.error.cause).toBeInstanceOf(Error);
    } else {
      throw new Error("expected error result");
    }
  });

  it("passes successful boundary calls through as ok results", async () => {
    const result = await toSorokitResult(() => "payload");

    expect(isOk(result)).toBe(true);
    if (isOk(result)) {
      expect(result.data).toBe("payload");
    } else {
      throw new Error("expected ok result");
    }
  });
});

describe("decision guide exports and documentation (#315)", () => {
  it("exports every helper the guide's snippets rely on", () => {
    const namespace = sorokitCore as Record<string, unknown>;
    for (const name of [
      "ok",
      "err",
      "isOk",
      "isErr",
      "isErrorCode",
      "assertOk",
      "assertNever",
      "attachTraceId",
      "toSorokitResult",
      "classifyErrorDomain",
      "SorokitErrorCode",
      "SorokitErrorCategory",
      "simulateContractSafe",
    ]) {
      expect(namespace[name], `missing public export: ${name}`).toBeDefined();
    }
  });

  it("documents success/error narrowing without try/catch", () => {
    expect(GUIDE).toContain("Never wrap SDK calls in");
    expect(GUIDE).toContain("isOk(result)");
    expect(GUIDE).toContain("isErr(result)");
    expect(GUIDE).toContain("isErrorCode(result");
    expect(GUIDE).toContain("assertOk(result)");
    expect(GUIDE).toContain("assertNever(result.status)");
  });

  it("documents retryable versus terminal decisions", () => {
    expect(GUIDE).toContain("classifyErrorDomain");
    expect(GUIDE).toContain("recovery.retryable");
    expect(GUIDE).toContain("network_failure");
    expect(GUIDE).toContain("invalid_input");
    expect(GUIDE).toContain("ledger_execution_failure");
    expect(GUIDE).toContain("retryAfterMs");
  });

  it("documents safe user messaging boundaries", () => {
    expect(GUIDE).toContain("Do not display");
    expect(GUIDE).toContain("error.cause");
    expect(GUIDE).toContain("error.code");
    expect(GUIDE).toContain("attachTraceId(result, id)");
    expect(GUIDE).toContain("sanitized");
  });

  it("documents success-shaped fallback avoidance", () => {
    expect(GUIDE).toContain("fromFallback");
    expect(GUIDE).toContain("simulateContractSafe");
    expect(GUIDE).toContain("flagFeeAsUnverified");
    expect(GUIDE).toContain("toSorokitResult");
  });

  it("links the quick decision guide from the error reference", () => {
    expect(REFERENCE).toContain("Quick decision guide");
    expect(REFERENCE).toContain("sorokit-result-decision-guide.md");
  });

  it("keeps the guide's type references aligned with public types", () => {
    const namespace = sorokitCore as Record<string, unknown>;
    expect(namespace.SorokitResult).toBeUndefined(); // type-only export
    const errorSample: SorokitError = {
      code: SorokitErrorCode.UNKNOWN,
      message: "fixture",
      category: SorokitErrorCategory.UNKNOWN,
    };
    expect(errorSample.code).toBe("UNKNOWN");
  });
});
