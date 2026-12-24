/**
 * resolveNetwork — actionable error messages (#288)
 *
 * Tests that every failure path:
 *   1. Identifies the invalid field by name in the error message.
 *   2. States the expected shape (HTTPS or localhost HTTP).
 *   3. Does not echo secret-like values such as API keys embedded in
 *      query parameters.
 */

import { describe, it, expect } from "vitest";
import { resolveNetwork, sanitizeUrlForError } from "./resolveNetwork";
import { SorokitErrorCode } from "../shared/response";

// ─── Unknown network identifier ───────────────────────────────────────────────

describe("resolveNetwork — unsupported network identifier", () => {
  it("returns INVALID_NETWORK for an unrecognised network string", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = resolveNetwork("privatenet");
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
  });

  it("error message names the invalid identifier", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = resolveNetwork("stagingnet");
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toContain("stagingnet");
  });

  it("error message lists the valid options", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = resolveNetwork("devnet");
    if (result.status !== "error") throw new Error("expected error");
    const msg = result.error.message;
    expect(msg).toContain("mainnet");
    expect(msg).toContain("testnet");
    expect(msg).toContain("futurenet");
  });

  it("empty-string network returns INVALID_NETWORK", () => {
    // @ts-expect-error — intentionally testing an invalid runtime value
    const result = resolveNetwork("");
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
  });
});

// ─── horizonUrl validation ────────────────────────────────────────────────────

describe("resolveNetwork — malformed horizonUrl", () => {
  const malformed = [
    ["not-a-url", "bare string without protocol"],
    ["ftp://example.com", "unsupported protocol"],
    ["http://example.com", "plain HTTP on a public host"],
    ["", "empty string"],
    ["   ", "whitespace only"],
    ["javascript:alert(1)", "javascript: protocol"],
    ["//example.com/path", "protocol-relative URL"],
  ] as const;

  it.each(malformed)("rejects horizonUrl %j (%s)", (value) => {
    const result = resolveNetwork("testnet", { horizonUrl: value });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
    expect(result.error.message).toContain("horizonUrl");
  });

  it("error message describes the expected URL shape", () => {
    const result = resolveNetwork("testnet", { horizonUrl: "not-a-url" });
    if (result.status !== "error") throw new Error("expected error");
    const msg = result.error.message;
    expect(msg).toMatch(/HTTPS/i);
    expect(msg).toMatch(/localhost/i);
  });

  it("does not echo an API key embedded in the query string", () => {
    const url = "http://example.com/horizon?apiKey=supersecret";
    const result = resolveNetwork("testnet", { horizonUrl: url });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).not.toContain("supersecret");
  });

  it("does not echo a token embedded in the query string", () => {
    const url = "ftp://example.com?token=abc123";
    const result = resolveNetwork("testnet", { horizonUrl: url });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).not.toContain("abc123");
  });
});

// ─── rpcUrl validation ────────────────────────────────────────────────────────

describe("resolveNetwork — malformed rpcUrl", () => {
  const malformed = [
    ["not-a-url", "bare string without protocol"],
    ["ftp://rpc.example.com", "unsupported protocol"],
    ["http://rpc.example.com", "plain HTTP on a public host"],
    ["", "empty string"],
  ] as const;

  it.each(malformed)("rejects rpcUrl %j (%s)", (value) => {
    const result = resolveNetwork("mainnet", { rpcUrl: value });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_NETWORK);
    expect(result.error.message).toContain("rpcUrl");
  });

  it("error message describes the expected URL shape", () => {
    const result = resolveNetwork("mainnet", { rpcUrl: "bad" });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toMatch(/HTTPS/i);
  });

  it("does not echo an API key embedded in the query string", () => {
    const url = "http://rpc.example.com/soroban?apiKey=mysecretkey";
    const result = resolveNetwork("mainnet", { rpcUrl: url });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).not.toContain("mysecretkey");
  });
});

// ─── Valid overrides accepted ─────────────────────────────────────────────────

describe("resolveNetwork — valid URL overrides", () => {
  it.each([
    "https://custom-horizon.example.com",
    "https://my-horizon.example.com/v1",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
  ])("accepts valid horizonUrl: %j", (value) => {
    const result = resolveNetwork("testnet", { horizonUrl: value });
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.data.horizonUrl).toBe(value);
  });

  it.each([
    "https://my-rpc.example.com",
    "https://rpc.example.com/soroban/rpc",
    "http://localhost:8001/soroban/rpc",
    "http://127.0.0.1:8001/soroban/rpc",
  ])("accepts valid rpcUrl: %j", (value) => {
    const result = resolveNetwork("testnet", { rpcUrl: value });
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.data.rpcUrl).toBe(value);
  });

  it("accepts a URL with an API key in the query string as a valid URL", () => {
    // The URL is structurally valid; the validator is not responsible for
    // checking authentication schemes — it only rejects malformed values.
    const url = "https://horizon.example.com?apiKey=ok";
    const result = resolveNetwork("testnet", { horizonUrl: url });
    expect(result.status).toBe("ok");
  });
});

// ─── sanitizeUrlForError unit tests ──────────────────────────────────────────

describe("sanitizeUrlForError", () => {
  it("strips query parameters from a valid URL", () => {
    expect(sanitizeUrlForError("https://example.com/path?apiKey=secret")).toBe(
      "https://example.com/path",
    );
  });

  it("strips the fragment from a valid URL", () => {
    expect(sanitizeUrlForError("https://example.com/path#section")).toBe(
      "https://example.com/path",
    );
  });

  it("strips both query and fragment", () => {
    expect(
      sanitizeUrlForError("https://example.com?token=abc#top"),
    ).toBe("https://example.com");
  });

  it("preserves scheme, host, port, and path", () => {
    expect(sanitizeUrlForError("https://my-host.example.com:8443/v1/rpc")).toBe(
      "https://my-host.example.com:8443/v1/rpc",
    );
  });

  it("wraps a non-URL string in quotes and truncates at 60 characters", () => {
    const long = "a".repeat(80);
    const result = sanitizeUrlForError(long);
    expect(result.startsWith('"')).toBe(true);
    expect(result.endsWith("…\"") || result.endsWith('…"')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(65);
  });

  it("wraps a short non-URL string in quotes", () => {
    expect(sanitizeUrlForError("not-a-url")).toBe('"not-a-url"');
  });

  it("handles an empty string", () => {
    const result = sanitizeUrlForError("");
    expect(typeof result).toBe("string");
    expect(result.length).toBeGreaterThan(0);
  });
});
