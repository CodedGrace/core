import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MemoryWebhookIdempotencyStore,
  WebhookDelivery,
  processWebhookDelivery,
  verifyWebhookSignature,
} from "./webhookVerifier";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SECRET = "test-webhook-secret-key";
const BODY = JSON.stringify({ event: "payment.received", amount: "10.00" });
const DELIVERY_ID = "evt_01HWKZ4N2FBT3V8QYJ7PXCM6R";

/** Compute an HMAC-SHA256 hex signature using the Web Crypto API. */
async function sign(secret: string, body: string): Promise<string> {
  const keyBytes = new TextEncoder().encode(secret);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bodyBytes = new TextEncoder().encode(body);
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength) as ArrayBuffer,
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeHeaders(sig: string): Record<string, string> {
  return { "x-webhook-signature": sig };
}

// ─── verifyWebhookSignature ───────────────────────────────────────────────────

describe("verifyWebhookSignature", () => {
  it("returns valid:true for a correct HMAC-SHA256 hex signature", async () => {
    const sig = await sign(SECRET, BODY);
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: BODY,
      headers: makeHeaders(sig),
    });
    expect(result.valid).toBe(true);
  });

  it("returns valid:false when the signature does not match (tampered payload)", async () => {
    const sig = await sign(SECRET, BODY);
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: BODY + "tampered",
      headers: makeHeaders(sig),
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/does not match/);
  });

  it("returns valid:false for a wrong secret", async () => {
    const sig = await sign("wrong-secret", BODY);
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: BODY,
      headers: makeHeaders(sig),
    });
    expect(result.valid).toBe(false);
  });

  it("returns valid:false and names the header when signature header is absent", async () => {
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: BODY,
      headers: {},
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/x-webhook-signature/);
  });

  it("strips a configured prefix before decoding", async () => {
    const sig = await sign(SECRET, BODY);
    const result = await verifyWebhookSignature(
      SECRET,
      { rawBody: BODY, headers: { "x-webhook-signature": `sha256=${sig}` } },
      { signaturePrefix: "sha256=" },
    );
    expect(result.valid).toBe(true);
  });

  it("returns valid:false when prefix is expected but absent", async () => {
    const sig = await sign(SECRET, BODY);
    const result = await verifyWebhookSignature(
      SECRET,
      { rawBody: BODY, headers: makeHeaders(sig) },
      { signaturePrefix: "sha256=" },
    );
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/prefix/);
  });

  it("supports a Headers-like object with a get() method", async () => {
    const sig = await sign(SECRET, BODY);
    const headersLike = { get: (name: string) => (name === "x-webhook-signature" ? sig : null) };
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: BODY,
      headers: headersLike,
    });
    expect(result.valid).toBe(true);
  });

  it("accepts rawBody as Uint8Array", async () => {
    const bodyBytes = new TextEncoder().encode(BODY);
    const sig = await sign(SECRET, BODY);
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: bodyBytes,
      headers: makeHeaders(sig),
    });
    expect(result.valid).toBe(true);
  });

  it("returns valid:false for an invalid hex string", async () => {
    const result = await verifyWebhookSignature(SECRET, {
      rawBody: BODY,
      headers: { "x-webhook-signature": "not-valid-hex!" },
    });
    expect(result.valid).toBe(false);
  });
});

// ─── MemoryWebhookIdempotencyStore ────────────────────────────────────────────

describe("MemoryWebhookIdempotencyStore", () => {
  it("returns false for an unseen delivery ID", async () => {
    const store = new MemoryWebhookIdempotencyStore();
    expect(await store.has("new-id")).toBe(false);
  });

  it("returns true after mark()", async () => {
    const store = new MemoryWebhookIdempotencyStore();
    await store.mark("evt-1");
    expect(await store.has("evt-1")).toBe(true);
  });

  it("clear() resets all tracked IDs", async () => {
    const store = new MemoryWebhookIdempotencyStore();
    await store.mark("evt-1");
    store.clear();
    expect(await store.has("evt-1")).toBe(false);
  });
});

// ─── processWebhookDelivery ───────────────────────────────────────────────────

describe("processWebhookDelivery", () => {
  let store: MemoryWebhookIdempotencyStore;

  beforeEach(() => {
    store = new MemoryWebhookIdempotencyStore();
  });

  afterEach(() => {
    store.clear();
  });

  async function makeDelivery(body = BODY, id = DELIVERY_ID): Promise<WebhookDelivery<unknown>> {
    const sig = await sign(SECRET, body);
    return {
      deliveryId: id,
      payload: JSON.parse(body) as unknown,
      rawBody: body,
      headers: makeHeaders(sig),
    };
  }

  it("returns 'processed' and calls handler on a valid, new delivery", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const delivery = await makeDelivery();
    const result = await processWebhookDelivery(SECRET, delivery, store, handler);
    expect(result.status).toBe("processed");
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith(delivery.payload, DELIVERY_ID);
  });

  it("returns 'duplicate' and does not call handler on a repeated delivery", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const delivery = await makeDelivery();
    await processWebhookDelivery(SECRET, delivery, store, handler);
    const second = await processWebhookDelivery(SECRET, delivery, store, handler);
    expect(second.status).toBe("duplicate");
    expect(handler).toHaveBeenCalledOnce(); // not twice
  });

  it("returns 'invalid_signature' for a tampered payload and does not call handler", async () => {
    const delivery = await makeDelivery();
    const tampered = { ...delivery, rawBody: BODY + "X" };
    const handler = vi.fn();
    const result = await processWebhookDelivery(SECRET, tampered, store, handler);
    expect(result.status).toBe("invalid_signature");
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns 'invalid_signature' for a missing signature header", async () => {
    const handler = vi.fn();
    const delivery: WebhookDelivery<unknown> = {
      deliveryId: DELIVERY_ID,
      payload: {},
      rawBody: BODY,
      headers: {},
    };
    const result = await processWebhookDelivery(SECRET, delivery, store, handler);
    expect(result.status).toBe("invalid_signature");
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns 'error' and does not mark the ID when handler throws", async () => {
    const handler = vi.fn().mockRejectedValue(new Error("DB timeout"));
    const delivery = await makeDelivery();
    const result = await processWebhookDelivery(SECRET, delivery, store, handler);
    expect(result.status).toBe("error");
    expect((result as { error: unknown }).error).toBeInstanceOf(Error);
    // Delivery ID must NOT be marked — the next retry should process it.
    expect(await store.has(DELIVERY_ID)).toBe(false);
  });

  it("marks delivery ID only after handler succeeds (at-least-once semantics)", async () => {
    const delivery = await makeDelivery();
    const failThenSucceed = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(undefined);

    // First attempt: handler throws, ID not marked.
    await processWebhookDelivery(SECRET, delivery, store, failThenSucceed);
    expect(await store.has(DELIVERY_ID)).toBe(false);

    // Second attempt (retry): handler succeeds, ID now marked.
    const second = await processWebhookDelivery(SECRET, delivery, store, failThenSucceed);
    expect(second.status).toBe("processed");
    expect(await store.has(DELIVERY_ID)).toBe(true);
  });
});
