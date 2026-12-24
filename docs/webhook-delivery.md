# Durable Webhook Delivery and Signature Verification

Webhook consumers must solve three problems before applying side effects:

1. **Authenticity** — the payload was sent by the expected source, not forged or replayed.
2. **Idempotency** — retried deliveries of the same event must not apply the same side effect twice.
3. **Retry compatibility** — the response status tells the sender whether to stop or retry.

This guide shows an end-to-end integration pattern using `verifyWebhookSignature`,
`processWebhookDelivery`, and `MemoryWebhookIdempotencyStore`.

## Runtime assumptions

- **Node 18+** (or any runtime with `globalThis.crypto.subtle`). The verifier uses
  the Web Crypto API; it does not depend on `node:crypto`.
- The raw request body bytes must be preserved before any JSON parsing. Signature
  verification runs on the exact bytes the sender signed. Parsing first and then
  re-serialising changes whitespace and key order, breaking the signature.
- The idempotency store must be backed by **durable storage** (Redis, Postgres, etc.)
  in production. `MemoryWebhookIdempotencyStore` is suitable only for tests and
  single-process development servers.

## End-to-end example (Express)

```ts
import express from "express";
import {
  MemoryWebhookIdempotencyStore,
  processWebhookDelivery,
} from "sorokit-core";

const app = express();
const store = new MemoryWebhookIdempotencyStore(); // replace with Redis in production
const WEBHOOK_SECRET = process.env["WEBHOOK_SECRET"]!;

// Preserve raw bytes before any body parser runs.
app.use("/webhooks/stellar", express.raw({ type: "application/json" }));

app.post("/webhooks/stellar", async (req, res) => {
  const rawBody = req.body as Buffer;
  const deliveryId = req.headers["x-webhook-id"] as string | undefined;

  if (!deliveryId) {
    res.status(400).json({ error: "Missing x-webhook-id header." });
    return;
  }

  const result = await processWebhookDelivery(
    WEBHOOK_SECRET,
    {
      deliveryId,
      payload: JSON.parse(rawBody.toString()) as unknown,
      rawBody: new Uint8Array(rawBody),
      headers: req.headers as Record<string, string>,
    },
    store,
    async (payload, id) => {
      // Apply your side effects here — called only after signature verification
      // and deduplication pass.
      await applyEvent(payload, id);
    },
    { signaturePrefix: "sha256=" }, // strip "sha256=" prefix if present
  );

  switch (result.status) {
    case "processed":
      res.status(200).json({ received: true });
      break;
    case "duplicate":
      // Return 200: the sender should stop retrying.
      res.status(200).json({ received: true, duplicate: true });
      break;
    case "invalid_signature":
      // Return 400: the sender should NOT retry a tampered request.
      res.status(400).json({ error: result.reason });
      break;
    case "error":
      // Return 500: the sender should retry after a backoff.
      console.error("Webhook handler error:", result.error);
      res.status(500).json({ error: "Internal processing error." });
      break;
  }
});
```

## Verifying signatures directly

If you need to verify a signature outside the full processor:

```ts
import { verifyWebhookSignature } from "sorokit-core";

const result = await verifyWebhookSignature(
  process.env["WEBHOOK_SECRET"]!,
  { rawBody: req.body, headers: req.headers as Record<string, string> },
  { signaturePrefix: "sha256=" },
);

if (!result.valid) {
  // Log reason for diagnostics, return 400 to sender.
  console.warn("Invalid webhook signature:", result.reason);
  return res.status(400).end();
}
```

## Production idempotency store (Redis example)

Replace `MemoryWebhookIdempotencyStore` with a durable implementation:

```ts
import type { WebhookIdempotencyStore } from "sorokit-core";
import { createClient } from "redis";

export class RedisWebhookIdempotencyStore implements WebhookIdempotencyStore {
  constructor(
    private readonly client: ReturnType<typeof createClient>,
    private readonly ttlSeconds = 7 * 24 * 60 * 60, // 7 days
  ) {}

  async has(deliveryId: string): Promise<boolean> {
    const value = await this.client.get(`webhook:${deliveryId}`);
    return value !== null;
  }

  async mark(deliveryId: string): Promise<void> {
    await this.client.set(`webhook:${deliveryId}`, "1", { EX: this.ttlSeconds });
  }
}
```

Using a database unique index works equally well:

```sql
CREATE TABLE webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

## Retry response table

| Scenario                       | Status | Sender retries? |
|--------------------------------|--------|-----------------|
| Processed successfully         | 200    | No              |
| Duplicate delivery             | 200    | No              |
| Bad or missing signature       | 400    | No              |
| Downstream processing error    | 500    | Yes             |
| Temporarily unavailable        | 503    | Yes             |

Return **200 for duplicates** — returning 4xx would cause many senders to stop
retrying and log a permanent delivery failure.

## Failure behavior

- `verifyWebhookSignature` never throws. All error conditions produce
  `{ valid: false, reason: "..." }`.
- `processWebhookDelivery` never throws. Handler exceptions are caught and
  returned as `{ status: "error", error }`.
- A delivery ID is marked as processed only **after** the handler completes
  successfully. If the handler throws, the ID is not marked so the next retry
  attempt processes it again (at-least-once semantics).

## Configuration reference

| Option | Default | Description |
|---|---|---|
| `signatureHeader` | `"x-webhook-signature"` | Header carrying the signature. |
| `signaturePrefix` | — | Prefix to strip before decoding (e.g. `"sha256="`). |
| `signatureEncoding` | `"hex"` | Signature encoding: `"hex"` or `"base64"`. |

## See also

- [Persist event stream cursors](./event-stream-cursors.md) — durable cursor storage
- [Streaming recipe](./recipes/13-balance-alerts-streaming.md) — `AbortController` teardown
