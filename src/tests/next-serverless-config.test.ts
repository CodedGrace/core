import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { validateServerConfig } from "../../examples/next-serverless/src/sorokitServer";

function validEnvironment() {
  const keypair = Keypair.random();
  return {
    SIGNING_SECRET_KEY: keypair.secret(),
    SOURCE_PUBLIC_KEY: keypair.publicKey(),
  };
}

describe("next-serverless startup configuration", () => {
  it("reports a missing field without exposing credentials", () => {
    const result = validateServerConfig({});

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.message).toContain("SIGNING_SECRET_KEY");
    expect(result.error.message).not.toContain("credential-value");
  });

  it("does not expose malformed credential values", () => {
    const result = validateServerConfig({
      SIGNING_SECRET_KEY: "credential-value",
      SOURCE_PUBLIC_KEY: Keypair.random().publicKey(),
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.message).toContain("SIGNING_SECRET_KEY");
    expect(result.error.message).not.toContain("credential-value");
  });

  it("reports malformed network settings by field", () => {
    const result = validateServerConfig({
      ...validEnvironment(),
      STELLAR_NETWORK: "invalid",
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.message).toContain("STELLAR_NETWORK");
  });

  it("reports malformed endpoint and timeout settings by field", () => {
    const endpointResult = validateServerConfig({
      ...validEnvironment(),
      HORIZON_URL: "horizon.stellar.org",
    });
    const timeoutResult = validateServerConfig({
      ...validEnvironment(),
      DEFAULT_TIMEOUT_MS: "soon",
    });

    expect(endpointResult.status).toBe("error");
    expect(timeoutResult.status).toBe("error");
    if (endpointResult.status === "error") {
      expect(endpointResult.error.message).toContain("HORIZON_URL");
    }
    if (timeoutResult.status === "error") {
      expect(timeoutResult.error.message).toContain("DEFAULT_TIMEOUT_MS");
    }
  });
});
