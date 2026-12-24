# Transaction Submission Lifecycle Callbacks

**Issue:** #278

Browser UIs need to render meaningful states between transaction preparation,
wallet signing, submission, and confirmation. The lifecycle callback API
provides synchronous, in-process event delivery without requiring consumers
to poll internal state or set up HTTP webhooks.

## Overview

```
building → signing → submitting → confirmed
                                → failed
                                → timeout
           → rejected            (user dismissed the wallet prompt)
           → failed              (signing error other than rejection)
```

Each stage is a discriminated `TransactionLifecycleEvent` delivered to all
registered listeners. The `submissionId` field ties together all events that
belong to the same payment flow.

## API

### `onTransactionLifecycle(listener)`

Subscribe to lifecycle events. Returns an unsubscribe function.

```ts
import { onTransactionLifecycle } from "sorokit-core";

const unsub = onTransactionLifecycle((event) => {
  switch (event.event) {
    case "building":   updateUI("Building transaction…"); break;
    case "signing":    updateUI("Waiting for wallet approval…"); break;
    case "submitting": updateUI("Submitting to network…"); break;
    case "confirmed":  updateUI(`Confirmed in ledger ${event.ledger}`); break;
    case "failed":     updateUI(`Failed: ${event.error.message}`); break;
    case "rejected":   updateUI("Rejected by wallet"); break;
    case "timeout":    updateUI("Timed out — may still confirm"); break;
  }
});

// Remove the listener when it is no longer needed (e.g. component unmount)
unsub();
```

### `generateSubmissionId()`

Generate a unique id to correlate lifecycle events across a single payment
flow. Pass it to `emitLifecycleEvent` for the `building` and `signing`
stages, and to `submitTransaction` via `options.submissionId`.

### `emitLifecycleEvent(event)`

Emit a lifecycle event to all registered listeners. Use this to publish
`building` and `signing` events before calling `submitTransaction`.

### `submitTransaction(horizonUrl, passphrase, signedXdr, cache, options)`

The existing `submitTransaction` function now accepts an optional
`submissionId` in its `options` parameter and emits `submitting`, then one
of `confirmed` / `failed` / `timeout` automatically.

## Event ordering and terminal event rules

- Events are emitted synchronously on the calling thread.
- `building`, `signing`, and `submitting` are non-terminal and can appear
  multiple times for the same `submissionId` if you emit them manually.
- `confirmed`, `failed`, `rejected`, and `timeout` are **terminal**. The
  system emits each of these at most once per `submissionId`. Any attempt to
  emit a second terminal event for the same id is silently dropped. This
  means no duplicate end-states reach subscribers regardless of how many
  code paths converge on the same submission.

## React example

The `examples/react-wallet-connect` example uses `txLifecycle` state derived
from lifecycle callbacks to render a step indicator:

```tsx
// In useSorokit.ts (simplified)
const submissionId = generateSubmissionId();

const unsub = onTransactionLifecycle((e) => {
  if (e.submissionId !== submissionId) return;
  setTxLifecycle(e.event === "timeout" ? "timeout" : e.event);
});

try {
  emitLifecycleEvent({ event: "building", submissionId, timestamp: new Date().toISOString() });
  const built = await client.transaction.buildPayment(publicKey, params);
  // …

  emitLifecycleEvent({ event: "signing", submissionId, timestamp: new Date().toISOString() });
  const signed = await client.wallet.signTransaction(adapter, { ... });
  // …

  // submitTransaction emits "submitting" then "confirmed"/"failed"/"timeout"
  await client.transaction.submit(signedXdr, { submissionId });
} finally {
  unsub();
}
```

## Failure behavior

- Listener exceptions are caught by the dispatcher. A misbehaving listener
  receives a `console.error` and does not interrupt other listeners or
  the transaction flow.
- Lifecycle callback delivery is entirely synchronous and in-process — it
  never makes network calls and cannot fail the transaction submission.

## Configuration

No configuration is needed. The module has no top-level side effects and does
not access page globals at import time, making it safe for SSR environments.

## Relationship to webhooks

Lifecycle callbacks are for **in-page UI** state: synchronous, zero-latency,
no network calls, torn down when the page unloads. Webhooks
(`registerWebhook`) are for **server-to-server** delivery of transaction
events to durable external services. Both can be used together.
