# Server Memory Guidance for Long-Running Subscriptions

High-volume deployments that open many subscriptions without releasing them accumulate
listener state and buffered events, eventually exhausting server memory. This guide
explains how to configure bounded subscriptions, detect leaks, and monitor the right
metrics.

## Runtime assumptions

- Node.js 18+ (or any V8-based runtime with WeakRef and FinalizationRegistry).
- Subscriptions are opened on a persistent server process, not inside a request handler.
- The `SubscriptionRegistry` is a singleton shared across all subscribers in the process.

## The problem

Every call to a streaming API (account stream, transaction stream, balance alert) holds
at least one listener reference and one timer handle. If the consumer that created the
subscription crashes or navigates away without calling the returned cleanup/unsubscribe
function, those references live until the process exits.

Symptoms of a leak:
- Heap grows by several kilobytes per subscription cycle with no corresponding release.
- `snapshot().active` climbs monotonically without plateauing.
- `snapshot().leaked` is non-empty.

## SubscriptionRegistry

`SubscriptionRegistry` is a thin accounting layer that wraps your cleanup functions and
enforces a hard ceiling on simultaneous open subscriptions.

```ts
import { SubscriptionRegistry, SubscriptionLimitError } from "sorokit-core";

// Create one shared registry per process (or per service boundary).
const registry = new SubscriptionRegistry({
  maxSubscriptions: 500,   // throw before memory is exhausted
  maxAgeMs:         3_600_000, // flag entries open longer than 1 hour as leaked
});

// Wrap every subscription open/close pair.
function openPaymentStream(accountId: string): () => void {
  // Open the underlying stream.
  const ac = new AbortController();
  startStream(accountId, ac.signal);

  // Register cleanup; throws SubscriptionLimitError when limit is reached.
  const id = registry.register(`payments:${accountId}`, () => ac.abort());

  // Return a function callers invoke when they are done.
  return () => registry.unregister(id);
}
```

### SubscriptionLimitError

When `maxSubscriptions` is reached, `register()` throws synchronously:

```ts
try {
  const id = registry.register("payments", cleanup);
} catch (err) {
  if (err instanceof SubscriptionLimitError) {
    // Reject the request or shed load — do not silently swallow.
    response.status(503).json({ error: err.message });
  } else {
    throw err;
  }
}
```

Do not silently swallow `SubscriptionLimitError`. Returning a success-shaped fallback
hides the problem. Surface the error to the caller or log it at `warn` level so
operators can act.

## Detecting leaks

`registry.snapshot()` returns a point-in-time view:

```ts
import { createLogger } from "sorokit-core";

const logger = createLogger("subscriptions", "info");

setInterval(() => {
  const snap = registry.snapshot();
  logger.info("subscription snapshot", {
    active:  snap.active,
    peak:    snap.peak,
    total:   snap.total,
    leaked:  snap.leaked.length,
  });

  if (snap.leaked.length > 0) {
    logger.warn("leaked subscriptions detected", {
      count:   snap.leaked.length,
      samples: snap.leaked.slice(0, 5).map((e) => e.label),
    });
  }
}, 60_000);
```

## Graceful shutdown

Call `registry.clear()` during `SIGTERM` or `beforeExit` to invoke every remaining
cleanup function before the process exits:

```ts
process.on("SIGTERM", () => {
  registry.clear();
  server.close(() => process.exit(0));
});
```

## Metrics to monitor

| Metric | What it means | Alert threshold |
|---|---|---|
| `snapshot().active` | Live subscription count | Above your expected maximum |
| `snapshot().peak` | Highest ever observed | Trending upward without bound |
| `snapshot().total` | Cumulative registrations | Used to compute churn rate |
| `snapshot().leaked.length` | Subscriptions open > `maxAgeMs` | Any value above 0 |

Export these values to your metrics backend (Prometheus, Datadog, etc.) alongside
the existing SDK telemetry counters.

## Configuration reference

| Option | Default | Description |
|---|---|---|
| `maxSubscriptions` | `1000` | Hard ceiling. `register()` throws when reached. |
| `maxAgeMs` | `3_600_000` | Age after which an open entry appears in `leaked`. |

## See also

- [Persist event stream cursors](./event-stream-cursors.md) — durable cursor storage for restart recovery
- [Streaming recipe](./recipes/13-balance-alerts-streaming.md) — `AbortController` teardown patterns
