/**
 * validateClientConfig — actionable browser network configuration errors (#288)
 *
 * Tests that every URL and network-identifier failure:
 *   1. Identifies the invalid field by name in the error message.
 *   2. States the expected shape.
 *   3. Does not echo secret-like values such as API keys or tokens embedded
 *      in query parameters.
 */

import { describe, it, expect } from "vitest";
import { validateClientConfig } from "./createSorokitClient";
import { SorokitErrorCode } from "../shared/response";

// ─── Unsupported network identifier ──────────────────────────────────────────

describe("validateClientConfig — unsupported network identifier", () => {
  it("returns INVALID_NETWORK when network is missing", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = validateClientConfig({ network: undefined });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
  });

  it("returns INVALID_NETWORK for an unrecognised network string", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = validateClientConfig({ network: "privatenet" });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
  });

  it("error message names the unrecognised network value", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = validateClientConfig({ network: "customnet" });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toContain("customnet");
  });

  it("error message lists valid network options", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = validateClientConfig({ network: "unknown" });
    if (result.status !== "error") throw new Error("expected error");
    const msg = result.error.message;
    expect(msg).toContain("mainnet");
    expect(msg).toContain("testnet");
    expect(msg).toContain("futurenet");
  });
});

// ─── horizonUrl validation ────────────────────────────────────────────────────

describe("validateClientConfig — malformed horizonUrl", () => {
  const malformed = [
    ["not-a-url", "bare string without protocol"],
    ["ftp://example.com", "unsupported FTP protocol"],
    ["", "empty string"],
    ["javascript:void(0)", "javascript: injection attempt"],
  ] as const;

  it.each(malformed)("rejects horizonUrl %j (%s)", (value) => {
    const result = validateClientConfig({ network: "testnet", horizonUrl: value });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
    expect(result.error.message).toContain("horizonUrl");
  });

  it("error message describes the expected URL shape", () => {
    const result = validateClientConfig({
      network: "testnet",
      horizonUrl: "not-a-url",
    });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toMatch(/HTTPS/i);
    expect(result.error.message).toMatch(/localhost/i);
  });

  it("does not echo an API key embedded in the query string", () => {
    const result = validateClientConfig({
      network: "testnet",
      horizonUrl: "ftp://example.com?apiKey=topsecret",
    });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).not.toContain("topsecret");
  });

  it("does not echo a bearer token embedded in the query string", () => {
    const result = validateClientConfig({
      network: "testnet",
      horizonUrl: "ftp://example.com?token=bearer_xyz",
    });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).not.toContain("bearer_xyz");
  });
});

// ─── rpcUrl validation ────────────────────────────────────────────────────────

describe("validateClientConfig — malformed rpcUrl", () => {
  const malformed = [
    ["not-a-url", "bare string without protocol"],
    ["ftp://rpc.example.com", "unsupported FTP protocol"],
    ["", "empty string"],
  ] as const;

  it.each(malformed)("rejects rpcUrl %j (%s)", (value) => {
    const result = validateClientConfig({ network: "mainnet", rpcUrl: value });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
    expect(result.error.message).toContain("rpcUrl");
  });

  it("error message describes the expected URL shape", () => {
    const result = validateClientConfig({
      network: "mainnet",
      rpcUrl: "bad-rpc",
    });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toMatch(/HTTPS/i);
  });

  it("does not echo an API key embedded in the query string", () => {
    const result = validateClientConfig({
      network: "mainnet",
      rpcUrl: "ftp://rpc.example.com/soroban?apiKey=anothersecret",
    });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).not.toContain("anothersecret");
  });
});

// ─── Valid configurations are accepted ───────────────────────────────────────

describe("validateClientConfig — valid network URLs", () => {
  it.each(["mainnet", "testnet", "futurenet"] as const)(
    "accepts network=%j with no URL overrides",
    (network) => {
      const result = validateClientConfig({ network });
      expect(result.status).toBe("ok");
    },
  );

  it.each([
    "https://custom-horizon.example.com",
    "https://my-horizon.example.com/v1",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
  ])("accepts valid horizonUrl: %j", (horizonUrl) => {
    const result = validateClientConfig({ network: "testnet", horizonUrl });
    expect(result.status).toBe("ok");
  });

  it.each([
    "https://my-rpc.example.com",
    "https://rpc.example.com/soroban/rpc",
    "http://localhost:8001/soroban/rpc",
    "http://127.0.0.1:8001/soroban/rpc",
  ])("accepts valid rpcUrl: %j", (rpcUrl) => {
    const result = validateClientConfig({ network: "testnet", rpcUrl });
    expect(result.status).toBe("ok");
  });

  it("accepts a valid URL that contains a query string with an API key", () => {
    // Structural validity is all validateClientConfig checks.
    const result = validateClientConfig({
      network: "testnet",
      horizonUrl: "https://horizon.example.com?apiKey=ok",
    });
    expect(result.status).toBe("ok");
  });
});
