/**
 * Durable webhook delivery helpers — signature verification and idempotency.
 *
 * Webhook consumers must solve three problems before applying side effects:
 *
 *  1. Authenticity — the payload was sent by the expected source, not forged
 *     or replayed from a different sender.
 *  2. Idempotency — retried deliveries of the same event must not apply
 *     the same side effect twice.
 *  3. Replay tolerance — a consumer should return an appropriate HTTP status
 *     for each delivery attempt so the sender knows whether to retry.
 *
 * This module provides:
 *  - `verifyWebhookSignature()` — HMAC-SHA256 signature verification using
 *    the Web Crypto API (available in Node 18+, Cloudflare Workers, Deno,
 *    and all modern browsers).
 *  - `WebhookIdempotencyStore` / `MemoryWebhookIdempotencyStore` — a small
 *    contract and an in-memory reference implementation for tracking seen
 *    delivery IDs.
 *  - `processWebhookDelivery()` — ties the two together: verify first,
 *    deduplicate second, process third.
 *
 * ## Runtime assumptions
 *
 * - `globalThis.crypto.subtle` is available (Node 18+, all modern runtimes).
 * - The raw request body bytes must be preserved before any JSON parsing:
 *   signature verification operates on the exact bytes the sender signed.
 * - The idempotency store must be backed by durable storage (Redis, Postgres,
 *   etc.) in production. `MemoryWebhookIdempotencyStore` is suitable only
 *   for tests and single-process development servers.
 *
 * ## Retry response guidance
 *
 * | Scenario                      | Status | Sender retries? |
 * |-------------------------------|--------|-----------------|
 * | Processed successfully        | 200    | No              |
 * | Duplicate delivery            | 200    | No              |
 * | Bad or missing signature      | 400    | No              |
 * | Downstream processing error   | 500    | Yes             |
 * | Temporarily unavailable       | 503    | Yes             |
 *
 * Return 200 for duplicates — returning 4xx would cause many senders to
 * stop retrying and log a permanent delivery failure.
 */

// ─── Types ──────────────────────────────────────────────────────────────────

export interface WebhookVerificationOptions {
  /**
   * Header name carrying the signature.
   * @default "x-webhook-signature"
   */
  signatureHeader?: string;
  /**
   * Optional prefix stripped from the header value before decoding.
   * Common senders prefix with "sha256=" — set this to "sha256=" to strip it.
   */
  signaturePrefix?: string;
  /**
   * Encoding of the signature value after prefix removal.
   * @default "hex"
   */
  signatureEncoding?: "hex" | "base64";
}

export interface WebhookVerificationResult {
  valid: boolean;
  /** Reason the verification failed. Only present when valid === false. */
  reason?: string;
}

/** Durable store that tracks delivery IDs to prevent duplicate processing. */
export interface WebhookIdempotencyStore {
  /** Returns true if this delivery ID has already been processed. */
  has(deliveryId: string): Promise<boolean>;
  /**
   * Records the delivery ID as processed.
   * Called only after the handler completes successfully.
   */
  mark(deliveryId: string): Promise<void>;
}

export interface WebhookDelivery<Payload = unknown> {
  /**
   * Opaque delivery identifier used for deduplication.
   * Typically a UUID carried in a header (e.g. "x-webhook-id").
   */
  deliveryId: string;
  /** The parsed payload. Used only after signature verification passes. */
  payload: Payload;
  /** Raw request body bytes. Signature verification operates on these. */
  rawBody: Uint8Array | string;
  /**
   * All request headers. The verifier reads the signature header from here.
   * Pass a plain object or any map-like structure with a `get()` method or
   * direct property access.
   */
  headers: Record<string, string | string[] | undefined> | { get(name: string): string | null };
}

export type WebhookHandler<Payload> = (payload: Payload, deliveryId: string) => Promise<void> | void;

export type WebhookProcessResult =
  | { status: "processed" }
  | { status: "duplicate" }
  | { status: "invalid_signature"; reason: string }
  | { status: "error"; error: unknown };

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getHeader(
  headers: WebhookDelivery["headers"],
  name: string,
): string | undefined {
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get(n: string): string | null }).get(name) ?? undefined;
  }
  const value = (headers as Record<string, string | string[] | undefined>)[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("Invalid hex string: odd length.");
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bodyToBytes(body: Uint8Array | string): Uint8Array {
  if (body instanceof Uint8Array) return body;
  return new TextEncoder().encode(body);
}

// ─── Signature verification ──────────────────────────────────────────────────

/**
 * Verifies an HMAC-SHA256 webhook signature using the Web Crypto API.
 *
 * @param secret   Shared secret provided when registering the webhook endpoint.
 *                 Must match the secret the sender used to sign the payload.
 * @param delivery The webhook delivery carrying raw body bytes and request headers.
 * @param options  Header name, prefix, and encoding configuration.
 */
export async function verifyWebhookSignature(
  secret: string,
  delivery: Pick<WebhookDelivery, "rawBody" | "headers">,
  options: WebhookVerificationOptions = {},
): Promise<WebhookVerificationResult> {
  const {
    signatureHeader = "x-webhook-signature",
    signaturePrefix,
    signatureEncoding = "hex",
  } = options;

  const headerValue = getHeader(delivery.headers, signatureHeader);
  if (!headerValue) {
    return { valid: false, reason: `Missing required header: ${signatureHeader}` };
  }

  let encodedSignature = headerValue;
  if (signaturePrefix) {
    if (!encodedSignature.startsWith(signaturePrefix)) {
      return {
        valid: false,
        reason: `Signature header does not start with expected prefix "${signaturePrefix}".`,
      };
    }
    encodedSignature = encodedSignature.slice(signaturePrefix.length);
  }

  let receivedBytes: Uint8Array;
  try {
    receivedBytes =
      signatureEncoding === "base64" ? base64ToBytes(encodedSignature) : hexToBytes(encodedSignature);
  } catch {
    return { valid: false, reason: "Signature value is not valid hex or base64." };
  }

  try {
    const keyBytes = new TextEncoder().encode(secret);
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "raw",
      keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const bodyBytes = bodyToBytes(delivery.rawBody);
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      cryptoKey,
      receivedBytes.buffer.slice(receivedBytes.byteOffset, receivedBytes.byteOffset + receivedBytes.byteLength) as ArrayBuffer,
      bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength) as ArrayBuffer,
    );

    return valid
      ? { valid: true }
      : { valid: false, reason: "HMAC-SHA256 signature does not match." };
  } catch (cause) {
    return {
      valid: false,
      reason: `Signature verification failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
}

// ─── Idempotency store ───────────────────────────────────────────────────────

/**
 * In-memory idempotency store.
 *
 * Suitable for tests and single-process development servers only. In
 * production use a Redis SET or a database table with a unique index on
 * delivery_id so the check survives process restarts and horizontal scale-out.
 */
export class MemoryWebhookIdempotencyStore implements WebhookIdempotencyStore {
  private readonly seen = new Set<string>();

  async has(deliveryId: string): Promise<boolean> {
    return this.seen.has(deliveryId);
  }

  async mark(deliveryId: string): Promise<void> {
    this.seen.add(deliveryId);
  }

  /** Test helper: reset all tracked delivery IDs. */
  clear(): void {
    this.seen.clear();
  }
}

// ─── End-to-end processor ────────────────────────────────────────────────────

/**
 * Verifies a webhook delivery, deduplicates it, and delegates to `handler`.
 *
 * Order of operations:
 *  1. Verify HMAC-SHA256 signature — returns `invalid_signature` on failure.
 *     Do not process a delivery whose signature does not match; return 400 to
 *     the sender so it does not retry a tampered request.
 *  2. Check idempotency store — returns `duplicate` without calling `handler`.
 *     Return 200 to the sender so it stops retrying.
 *  3. Call `handler(payload, deliveryId)`.
 *  4. Mark the delivery ID as processed only after `handler` completes
 *     successfully. If `handler` throws, the ID is not marked so the next
 *     retry attempt will process it again (at-least-once semantics).
 *
 * @param secret         Shared HMAC secret.
 * @param delivery       Delivery object carrying raw body, headers, and parsed payload.
 * @param idempotencyStore  Durable store to prevent duplicate processing.
 * @param handler        Business-logic function called with the parsed payload.
 * @param options        Signature header and encoding configuration.
 */
export async function processWebhookDelivery<Payload>(
  secret: string,
  delivery: WebhookDelivery<Payload>,
  idempotencyStore: WebhookIdempotencyStore,
  handler: WebhookHandler<Payload>,
  options?: WebhookVerificationOptions,
): Promise<WebhookProcessResult> {
  // 1. Verify signature first — before any parsing or store reads.
  const verification = await verifyWebhookSignature(secret, delivery, options);
  if (!verification.valid) {
    return { status: "invalid_signature", reason: verification.reason! };
  }

  // 2. Deduplicate.
  if (await idempotencyStore.has(delivery.deliveryId)) {
    return { status: "duplicate" };
  }

  // 3. Process.
  try {
    await handler(delivery.payload, delivery.deliveryId);
  } catch (error) {
    // Do not mark as processed — let the sender retry.
    return { status: "error", error };
  }

  // 4. Mark only after successful processing (at-least-once semantics).
  await idempotencyStore.mark(delivery.deliveryId);
  return { status: "processed" };
}
