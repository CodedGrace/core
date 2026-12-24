# Recipe: Visibility-Aware Streams (Pause When Hidden)

## Problem

Long-lived browser tabs keep SDK streams running while they are backgrounded:

- Polling loops keep hitting Horizon for a tab nobody is looking at.
- SSE connections stay open and burn connections, battery and rate-limit budget.
- When the tab becomes visible again, naive restarts replay old pages and fire
  duplicate callbacks, leaving UI state stale or double-counted.

You want an opt-in lifecycle: pause streams when the page is hidden, resume
them when it becomes visible, and guarantee exactly one active stream and one
visibility listener no matter how often the user switches tabs.

## Solution

Use the `pauseWhenHidden` option on the event subscriptions, or wrap any
stream you own with `createVisibilityAwareStream`. Both build on
`createVisibilityLifecycle`, which registers exactly one
`visibilitychange` listener on the page `document`.

The helpers are framework-agnostic (no React/Vue dependency), browser-safe
(`document` is only read inside a function call, never at module init), and
keep the no-throw `SorokitResult<T>` contract: missing browser APIs produce an
error result, never a success-shaped fallback.

Nothing is persisted by these helpers — cursors and deduplication state stay in
your closure, and no signing secret ever passes through them.

## Code

### Opt in on an account or transaction subscription

```ts
import {
  subscribeToAccountEvents,
  subscribeToTransactionEvents,
} from "sorokit-core";

const unsubscribe = subscribeToAccountEvents(
  horizonUrl,
  publicKey,
  ["balance_updated"],
  (event) => renderBalances(event.account),
  {
    polling: { intervalMs: 5_000 },
    pauseWhenHidden: true, // opt-in lifecycle (#280)
    logger,                // optional structured logger
    signal,                // optional external AbortSignal
  },
);

const unsubscribeTxs = subscribeToTransactionEvents(
  horizonUrl,
  publicKey,
  ["transaction_confirmed"],
  (event) => appendToLedger(event.transaction),
  { polling: { transport: "auto" }, pauseWhenHidden: true },
);

// Component teardown: aborts the active stream run and removes the
// visibilitychange listener. Calling it more than once is safe.
onUnmount(() => {
  unsubscribe();
  unsubscribeTxs();
});
```

Behavior:

- **Hidden** → the active polling/SSE run is aborted immediately.
- **Visible** → the stream restarts exactly once with a fresh `AbortSignal`.
- **Continuity** → the subscription keeps its deduplication set (seen
  transaction hashes / last balance snapshot) and its cursor outside the loop,
  so a resume continues the stream instead of replaying already-delivered
  events. Repeated visibility changes never stack a second listener or a
  second stream.

### Wrap any stream with the generic helper

Use `createVisibilityAwareStream` for streams the subscriptions do not cover
(for example `streamContractEvents`) or for app-owned generators:

```ts
import {
  createVisibilityAwareStream,
  streamTransactions,
} from "sorokit-core";
import type { SorokitResult } from "sorokit-core";

let cursor: string | undefined;

const stream = createVisibilityAwareStream({
  start: async (signal: AbortSignal) => {
    // Rebuilt on every (re)start with the last known cursor, so the resumed
    // stream continues where the paused one stopped.
    const config = { cursor };
    for await (const result of streamTransactions(
      horizonUrl,
      publicKey,
      config,
      signal,
    ) as AsyncGenerator<SorokitResult<{ nextCursor: string | null }>>) {
      if (result.status !== "ok") continue;
      if (result.data.nextCursor !== null) cursor = result.data.nextCursor;
      // ... deliver to your UI
    }
  },
});

if (stream.status === "error") {
  // Node / SSR / disabled DOM: the lifecycle cannot observe visibility.
  console.warn(stream.error.code, stream.error.message);
} else {
  window.addEventListener("pagehide", () => stream.data.dispose());
}

// Manual control is also available:
// stream.data.pause(); stream.data.resume(); stream.data.startCount;
```

Rules for the `start` callback:

1. Honor the `AbortSignal` you receive — abort any polling loop, SSE reader or
   timer when it fires. This is what makes a pause leak-free.
2. Keep cursor/deduplication state outside `start` so restarts continue rather
   than replay.
3. Returned promises are observed: a synchronous throw or an async rejection
   is captured on the handle (`lastStartError()`) and logged through the
   optional `logger`, never silently swallowed.

### Low-level lifecycle (custom pause/resume hooks)

```ts
import { createVisibilityLifecycle } from "sorokit-core";

const lifecycle = createVisibilityLifecycle({
  onHidden: () => dashboard.pause(),
  onVisible: () => dashboard.resume(),
});

if (lifecycle.status === "error") {
  // e.g. INVALID_CONFIG when there is no Document-like target available.
  console.warn(lifecycle.error.message);
} else {
  const handle = lifecycle.data;
  // handle.pause() / handle.resume() / handle.stop()
  // handle.lastError() surfaces failures thrown inside your own callbacks.
}
```

## Configuration

| Option | Where | Default | Meaning |
|--------|-------|---------|---------|
| `pauseWhenHidden` | `AccountSubscriptionOptions`, `TransactionSubscriptionOptions` | `false` | Pause the subscription while the page is hidden and resume on visible. |
| `visibilityTarget` | subscription options | resolved page `document` | Inject a Document-like target for tests or non-DOM hosts. |
| `target` | `createVisibilityLifecycle` / `createVisibilityAwareStream` | resolved page `document` | Same injection point at the helper level. |
| `autoStart` | `createVisibilityAwareStream` | `true` | Run `start` immediately; set `false` to start on the first `start()`/`resume()`. |
| `logger` | all of the above | none | Structured logger used for pause/resume and failure records. |

## Failure behavior

- **No browser document** (Node, SSR, tests without a DOM): the helpers return
  `{ status: "error", error: { code: "INVALID_CONFIG", ... } }` describing the
  missing target and the recovery path. Subscriptions that requested
  `pauseWhenHidden` report the same reason via `logger.warn` (or a one-time
  `console.warn`) and keep streaming without pause/resume — the degradation is
  announced, never silent.
- **Invalid options** (a missing `start`, or a non-function `onHidden` /
  `onVisible`) return an `INVALID_CONFIG` error result instead of throwing.
- **Callback failures** thrown inside `onHidden`/`onVisible` are captured and
  exposed through `lastError()` on the lifecycle handle; the same applies to
  `start` failures via `lastStartError()` on the stream handle.
- **Repeated teardown** (`stop()`, `dispose()`, `unsubscribe()`) is idempotent:
  the listener is removed exactly once and later visibility events are ignored.

## Testing tips

Fake the page document with a minimal target — no jsdom required:

```ts
import { createVisibilityAwareStream } from "sorokit-core";

class FakeVisibilityTarget {
  visibilityState = "visible";
  listeners = new Set<() => void>();
  addEventListenerCalls = 0;
  addEventListener(_type: "visibilitychange", listener: () => void) {
    this.addEventListenerCalls += 1;
    this.listeners.add(listener);
  }
  removeEventListener(_type: "visibilitychange", listener: () => void) {
    this.listeners.delete(listener);
  }
  dispatch() { for (const listener of [...this.listeners]) listener(); }
}

const target = new FakeVisibilityTarget();
const signals: AbortSignal[] = [];
const stream = createVisibilityAwareStream({
  target,
  start: (signal) => { signals.push(signal); },
});

if (stream.status !== "ok") throw new Error(stream.error.message);

// Hidden: the previous signal is aborted and nothing restarts.
target.visibilityState = "hidden";
target.dispatch();
expect(signals[0].aborted).toBe(true);
expect(stream.data.startCount).toBe(1);

// Visible: exactly one new start call with a fresh signal.
target.visibilityState = "visible";
target.dispatch();
expect(stream.data.startCount).toBe(2);
expect(signals[1].aborted).toBe(false);

// No duplicate listeners after many visibility changes.
expect(target.addEventListenerCalls).toBe(1);

// Cleanup releases the listener.
stream.data.dispose();
expect(target.listeners.size).toBe(0);
```

The same assertions are covered by
`src/streaming/visibilityLifecycle.test.ts` and the visibility cases in
`src/tests/subscriptions.test.ts`, including the boundary case where no
document target exists.

## See also

- [Real-time balance alerts and streaming](./13-balance-alerts-streaming.md)
- [ADR-003: Streaming Architecture](../adr/003-streaming-architecture.md)
