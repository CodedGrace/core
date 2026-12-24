# Server Retry Policy — Classifying Provider Errors

When your backend calls Horizon or the Soroban RPC, errors arrive as raw HTTP
responses or low-level network exceptions. Without a typed classification layer
you end up parsing message strings — a brittle approach that breaks silently
when provider error formats change.

`classifyProviderError` maps any caught value to one of three categories so
retry logic is data-driven, not string-driven.

## Categories

| Category | Meaning | Retry? |
|---|---|---|
| `transport` | Network-layer failure: host unreachable, connection refused/reset, or timeout. | Yes — with exponential back-off. |
| `throttled` | Provider returned HTTP 429. May include a `Retry-After` hint. | Yes — wait at least `retryAfterMs` before retrying. |
| `permanent` | Provider returned a 4xx status (400, 401, 403, 404, 410, 422). The request is semantically invalid; retrying won't help. | No. |
| `unknown` | Anything else. | No — log and surface to the caller. |

## Usage

```ts
import { classifyProviderError } from "@sorokit/core/network";

const MAX_ATTEMPTS = 4;

async function callWithRetry<T>(fn: () => Promise<T>): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const { category, retryable, retryAfterMs, statusCode, cause } =
        classifyProviderError(err);

      // Always log the original cause — no information is lost.
      console.error("[provider-error]", { category, statusCode, cause });

      if (!retryable || attempt >= MAX_ATTEMPTS - 1) {
        throw err;
      }

      if (category === "throttled") {
        // Respect the server's back-off hint when present.
        const wait = retryAfterMs ?? 1_000;
        await sleep(wait);
      } else {
        // transport error — exponential back-off
        await sleep(200 * 2 ** attempt);
      }

      attempt++;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
```

## Per-category notes

**`transport`** errors (ECONNREFUSED, ECONNRESET, ETIMEDOUT, etc.) indicate
a temporary infrastructure problem. Retry with exponential back-off and a jitter
term to avoid thundering-herd effects across multiple server instances.

**`throttled`** errors mean the provider is accepting requests but asking you
to slow down. If `retryAfterMs` is set, honour it exactly — providers that set
`Retry-After` treat repeated early retries as abuse. If `retryAfterMs` is
absent, fall back to your own progressive delay.

**`permanent`** errors (4xx) indicate a problem with the request itself:
invalid parameters (400/422), missing authentication (401), forbidden access
(403), resource not found (404), or a gone resource (410). None of these are
helped by retrying. Surface the error to the caller or dead-letter the request.

**`unknown`** errors should be treated like `permanent` by default. Log the
`cause` field so you can triage and add a more specific classification later
if the error turns out to be retryable.

## The `cause` field

The original error is always available as `result.cause`. Never discard it —
it carries provider-specific details (request IDs, error codes, response
bodies) that are essential for debugging. Pass it to your structured logger
rather than interpolating `cause.message` into a string.

```ts
const classified = classifyProviderError(err);
logger.error("provider call failed", {
  category: classified.category,
  statusCode: classified.statusCode,
  cause: classified.cause, // full original error
});
```

## Boolean helper

If you only need to know whether to retry, use the convenience wrapper:

```ts
import { isRetryableProviderError } from "@sorokit/core/network";

if (!isRetryableProviderError(err)) {
  throw err; // give up immediately
}
```
