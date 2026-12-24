import { describe, it, expect } from "vitest";
import { classifyProviderError, isRetryableProviderError } from "./retryClassifier";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeNetworkError(code: string): unknown {
  return { message: `${code}: connection failed`, code };
}

function makeTimeoutError(): unknown {
  return { message: "timeout: request timed out", code: "ETIMEDOUT" };
}

function makeHttpError(status: number, retryAfter?: string): unknown {
  return {
    message: `Request failed with status ${status}`,
    response: {
      status,
      headers: {
        get: (header: string) =>
          header === "Retry-After" ? (retryAfter ?? null) : null,
      },
    },
  };
}

// ─── classifyProviderError ────────────────────────────────────────────────────

describe("classifyProviderError", () => {
  it("classifies ECONNREFUSED as transport and retryable", () => {
    const result = classifyProviderError(makeNetworkError("ECONNREFUSED"));
    expect(result.category).toBe("transport");
    expect(result.retryable).toBe(true);
  });

  it("classifies a timeout error as transport and retryable", () => {
    const result = classifyProviderError(makeTimeoutError());
    expect(result.category).toBe("transport");
    expect(result.retryable).toBe(true);
  });

  it("classifies 429 with Retry-After header as throttled and retryable", () => {
    const result = classifyProviderError(makeHttpError(429, "30"));
    expect(result.category).toBe("throttled");
    expect(result.retryable).toBe(true);
    expect(result.retryAfterMs).toBe(30_000);
    expect(result.statusCode).toBe(429);
  });

  it("classifies 429 without Retry-After header as throttled and retryable", () => {
    const result = classifyProviderError(makeHttpError(429));
    expect(result.category).toBe("throttled");
    expect(result.retryable).toBe(true);
    expect(result.retryAfterMs).toBeUndefined();
    expect(result.statusCode).toBe(429);
  });

  it("classifies 404 as permanent and non-retryable", () => {
    const result = classifyProviderError(makeHttpError(404));
    expect(result.category).toBe("permanent");
    expect(result.retryable).toBe(false);
    expect(result.statusCode).toBe(404);
  });

  it("classifies 400 as permanent and non-retryable", () => {
    const result = classifyProviderError(makeHttpError(400));
    expect(result.category).toBe("permanent");
    expect(result.retryable).toBe(false);
    expect(result.statusCode).toBe(400);
  });

  it("classifies 401 as permanent and non-retryable", () => {
    const result = classifyProviderError(makeHttpError(401));
    expect(result.category).toBe("permanent");
    expect(result.retryable).toBe(false);
  });

  it("classifies 403 as permanent and non-retryable", () => {
    const result = classifyProviderError(makeHttpError(403));
    expect(result.category).toBe("permanent");
    expect(result.retryable).toBe(false);
  });

  it("classifies 410 as permanent and non-retryable", () => {
    const result = classifyProviderError(makeHttpError(410));
    expect(result.category).toBe("permanent");
    expect(result.retryable).toBe(false);
  });

  it("classifies 422 as permanent and non-retryable", () => {
    const result = classifyProviderError(makeHttpError(422));
    expect(result.category).toBe("permanent");
    expect(result.retryable).toBe(false);
  });

  it("classifies an arbitrary unknown error as unknown and non-retryable", () => {
    const result = classifyProviderError(new Error("something went wrong"));
    expect(result.category).toBe("unknown");
    expect(result.retryable).toBe(false);
  });

  it("classifies a plain string error as unknown and non-retryable", () => {
    const result = classifyProviderError("some string error");
    expect(result.category).toBe("unknown");
    expect(result.retryable).toBe(false);
  });

  it("always preserves the original cause on the returned object", () => {
    const original = makeHttpError(503);
    expect(classifyProviderError(original).cause).toBe(original);

    const networkErr = makeNetworkError("ECONNRESET");
    expect(classifyProviderError(networkErr).cause).toBe(networkErr);

    const plain = new Error("oops");
    expect(classifyProviderError(plain).cause).toBe(plain);
  });

  it("extracts statusCode from cause.status when cause.response is absent", () => {
    const err = { message: "gone", status: 410 };
    const result = classifyProviderError(err);
    expect(result.statusCode).toBe(410);
    expect(result.category).toBe("permanent");
  });
});

// ─── isRetryableProviderError ──────────────────────────────────────────────────

describe("isRetryableProviderError", () => {
  it("returns true for a transport error", () => {
    expect(isRetryableProviderError(makeNetworkError("ECONNREFUSED"))).toBe(true);
  });

  it("returns true for a throttled 429 error", () => {
    expect(isRetryableProviderError(makeHttpError(429))).toBe(true);
  });

  it("returns false for a permanent 404 error", () => {
    expect(isRetryableProviderError(makeHttpError(404))).toBe(false);
  });

  it("returns false for an unknown error", () => {
    expect(isRetryableProviderError(new Error("mystery"))).toBe(false);
  });
});
