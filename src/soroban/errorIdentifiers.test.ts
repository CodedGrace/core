/**
 * Normalized Soroban error identifier tests (#374).
 *
 * The fixtures intentionally describe the *same* underlying failure with
 * different provider message text so the suite proves identifier stability
 * across providers, plus unknown/malformed boundary cases.
 */

import { describe, expect, it } from "vitest";
import {
  CONTRACT_ERROR_IDENTIFIER,
  SOROBAN_ERROR_IDENTIFIERS,
  UNKNOWN_SOROBAN_ERROR_IDENTIFIER,
  describeSorobanErrorIdentifier,
  normalizeDecodedContractError,
  normalizeSorobanError,
  normalizeSorokitError,
} from "./errorIdentifiers";
import {
  MockHostError,
  SANITIZED_KNOWN_ERROR_FIXTURES,
  SANITIZED_MALFORMED_ERROR_FIXTURES,
  SANITIZED_UNKNOWN_ERROR_FIXTURES,
} from "./contractErrorFixtures";
import { decodeContractError } from "./contractErrors";
import { SorokitErrorCode, err } from "../shared/response";

describe("normalizeSorobanError", () => {
  describe("provider fixtures map to stable identifiers", () => {
    it("classifies a rate-limited HTTP transport failure by status", () => {
      const normalized = normalizeSorobanError({
        status: 429,
        message: "temporarily blocked by upstream policy",
      });
      expect(normalized.identifier).toBe("SOROBAN_RATE_LIMITED");
      expect(normalized.matched).toBe(true);
      expect(normalized.messageTextOnly).toBe(false);
      expect(normalized.provider.status).toBe(429);
    });

    it("maps the same rate-limit failure described with divergent message text to one identifier", () => {
      const providerA = normalizeSorobanError({
        status: 429,
        message: "temporarily blocked by upstream policy",
      });
      const providerB = normalizeSorobanError({
        error: { code: "TOO_MANY_REQUESTS", message: "quota window exhausted" },
      });
      const providerC = normalizeSorobanError(
        new Error("rpc returned rate limit exceeded for this key"),
      );
      expect(providerB.identifier).toBe("SOROBAN_RATE_LIMITED");
      expect(providerB.messageTextOnly).toBe(false);
      expect(providerC.identifier).toBe("SOROBAN_RATE_LIMITED");
      expect(providerC.messageTextOnly).toBe(true);
      expect(providerA.identifier).toBe(providerB.identifier);
      expect(providerB.identifier).toBe(providerC.identifier);
    });

    it("classifies malformed request payloads by provider JSON-RPC code", () => {
      const normalized = normalizeSorobanError({
        jsonrpc: "2.0",
        id: "req_1",
        error: { code: -32600, message: "request could not be accepted" },
      });
      expect(normalized.identifier).toBe("SOROBAN_XDR_INVALID");
      expect(normalized.messageTextOnly).toBe(false);
      expect(normalized.provider.code).toBe("-32600");
      expect(normalized.evidence[0]?.kind).toBe("provider-code");
    });

    it("classifies known HostError contract codes without message text", () => {
      const normalized = normalizeSorobanError(
        SANITIZED_KNOWN_ERROR_FIXTURES.hostErrorFactoryPairExists.input,
      );
      expect(normalized.identifier).toBe(CONTRACT_ERROR_IDENTIFIER);
      expect(normalized.messageTextOnly).toBe(false);
      expect(normalized.evidence).toContainEqual({
        kind: "host-error-code",
        value: "1",
      });
    });

    it("maps symbolic router errors to the contract error identifier", () => {
      const normalized = normalizeSorobanError(
        SANITIZED_KNOWN_ERROR_FIXTURES.symbolicRouterError.input,
      );
      expect(normalized.identifier).toBe(CONTRACT_ERROR_IDENTIFIER);
      expect(normalized.provider.code).toBe("ROUTER_INVALID_PATH");
    });

    it("keeps namespaced factory codes as contract errors", () => {
      const normalized = normalizeSorobanError(
        SANITIZED_KNOWN_ERROR_FIXTURES.namespacedFactoryUnauthorized.input,
      );
      expect(normalized.identifier).toBe(CONTRACT_ERROR_IDENTIFIER);
      expect(normalized.provider.code).toBe("FACTORY_5");
    });

    it("classifies resource-limit provider codes structurally", () => {
      const normalized = normalizeSorobanError({
        error: { code: "RESOURCE_EXHAUSTED", message: "host aborted execution" },
      });
      expect(normalized.identifier).toBe("SOROBAN_RESOURCE_LIMIT_EXCEEDED");
      expect(normalized.messageTextOnly).toBe(false);
    });

    it("classifies simulation failures reported only as message text as advisory", () => {
      const normalized = normalizeSorobanError(
        new Error("simulation failed: contract invocation trapped"),
      );
      expect(normalized.identifier).toBe("SOROBAN_SIMULATION_FAILED");
      expect(normalized.messageTextOnly).toBe(true);
      expect(
        normalized.evidence.some((item) => item.kind === "message-text"),
      ).toBe(true);
    });
  });

  describe("unknown failures stay intact", () => {
    it("leaves unmapped JSON-RPC internal errors as unknown", () => {
      const fixture = SANITIZED_UNKNOWN_ERROR_FIXTURES.jsonRpcInternalServerError;
      const normalized = normalizeSorobanError(fixture.input);
      expect(normalized.identifier).toBe(UNKNOWN_SOROBAN_ERROR_IDENTIFIER);
      expect(normalized.matched).toBe(false);
      expect(normalized.raw).toBe(fixture.input);
      expect(normalized.provider.code).toBe("-32001");
    });

    it("leaves unmapped symbolic errors as unknown with the code preserved", () => {
      const fixture = SANITIZED_UNKNOWN_ERROR_FIXTURES.unmappedSymbolicError;
      const normalized = normalizeSorobanError(fixture.input);
      expect(normalized.identifier).toBe(UNKNOWN_SOROBAN_ERROR_IDENTIFIER);
      expect(normalized.matched).toBe(false);
      expect(normalized.provider.code).toBe("VAULT_LOCK_ACTIVE");
    });

    it("returns unknown for bare unmapped numeric codes", () => {
      const normalized = normalizeSorobanError(
        SANITIZED_UNKNOWN_ERROR_FIXTURES.unmappedBareNumber.input,
      );
      expect(normalized.identifier).toBe(UNKNOWN_SOROBAN_ERROR_IDENTIFIER);
      expect(normalized.provider.code).toBe("8888");
    });

    it("never throws on malformed fixture inputs", () => {
      for (const input of Object.values(
        SANITIZED_MALFORMED_ERROR_FIXTURES as Record<string, unknown>,
      )) {
        expect(() => normalizeSorobanError(input)).not.toThrow();
      }
    });

    it("reports unknown for null and undefined inputs without evidence", () => {
      for (const input of [null, undefined]) {
        const normalized = normalizeSorobanError(input);
        expect(normalized.identifier).toBe(UNKNOWN_SOROBAN_ERROR_IDENTIFIER);
        expect(normalized.evidence).toHaveLength(0);
        expect(normalized.raw).toBe(input);
      }
    });
  });

  describe("identifier catalog invariants", () => {
    it("exposes a closed, deduplicated identifier catalog", () => {
      expect(SOROBAN_ERROR_IDENTIFIERS).toContain(
        UNKNOWN_SOROBAN_ERROR_IDENTIFIER,
      );
      expect(new Set(SOROBAN_ERROR_IDENTIFIERS).size).toBe(
        SOROBAN_ERROR_IDENTIFIERS.length,
      );
    });

    it("derives a log-safe description without the raw payload", () => {
      const normalized = normalizeSorobanError({
        status: 429,
        message: "secret-adjacent provider payload",
      });
      const description = describeSorobanErrorIdentifier(normalized);
      expect(description).toContain("SOROBAN_RATE_LIMITED");
      expect(description).not.toContain("secret-adjacent");
      expect(
        describeSorobanErrorIdentifier(
          normalizeSorobanError({ code: -32001, message: "opaque node state" }),
        ),
      ).toContain("no known identifier matched");
    });
  });
});

describe("normalizeDecodedContractError", () => {
  it("identifies decoded known contract codes", () => {
    const decoded = decodeContractError("FACTORY_1");
    const normalized = normalizeDecodedContractError(decoded);
    expect(normalized.identifier).toBe(CONTRACT_ERROR_IDENTIFIER);
    expect(normalized.matched).toBe(true);
    expect(normalized.provider.code).toBe("FACTORY_1");
  });

  it("classifies provider JSON-RPC simulation failures as transport-invalid requests", () => {
    const normalized = normalizeSorobanError(
      SANITIZED_KNOWN_ERROR_FIXTURES.jsonRpcSimulationFailure.input,
    );
    expect(normalized.identifier).toBe("SOROBAN_XDR_INVALID");
    expect(normalized.messageTextOnly).toBe(false);
  });

  it("keeps unmapped decoded codes unknown", () => {
    const decoded = decodeContractError(
      SANITIZED_UNKNOWN_ERROR_FIXTURES.unmappedNumericHostError.input,
    );
    const normalized = normalizeDecodedContractError(decoded);
    expect(normalized.identifier).toBe(UNKNOWN_SOROBAN_ERROR_IDENTIFIER);
    expect(normalized.matched).toBe(false);
  });
});

describe("normalizeSorokitError", () => {
  it("maps stable SDK codes onto the identifier catalog", () => {
    const failure = err(
      SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
      "simulation rejected",
    );
    const normalized = normalizeSorokitError(failure.error);
    expect(normalized.identifier).toBe("SOROBAN_SIMULATION_FAILED");
    expect(normalized.sorokitCode).toBe(
      SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
    );
  });

  it("reports unknown for codes outside the Soroban domain", () => {
    const failure = err(SorokitErrorCode.WALLET_SIGN_FAILED, "wallet said no");
    const normalized = normalizeSorokitError(failure.error);
    expect(normalized.identifier).toBe(UNKNOWN_SOROBAN_ERROR_IDENTIFIER);
  });

  it("classifies a MockHostError-shaped provider failure consistently", () => {
    const direct = normalizeSorobanError(
      new MockHostError(["Contract", 3]),
    );
    const nested = normalizeSorobanError({
      error: { code: "ROUTER_3", message: "slippage guard tripped" },
    });
    expect(direct.identifier).toBe(CONTRACT_ERROR_IDENTIFIER);
    expect(nested.identifier).toBe(CONTRACT_ERROR_IDENTIFIER);
    expect(direct.identifier).toBe(nested.identifier);
  });
});
