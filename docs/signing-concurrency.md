# Concurrent Signing Prompts (#279)

Most Stellar wallet extensions, intent wallets (Albedo), WalletConnect peers,
and hardware devices display **one signing prompt at a time**. When a UI fires
several signing actions concurrently — a double-clicked "Confirm swap" button,
a retry racing the original request, or two components signing at once — the
second provider call can replace the pending prompt and leave some callers with
no result at all.

sorokit-core removes that race at the adapter boundary. Every adapter and
hardware session serializes its signing prompts through a
`SigningPromptQueue`, so concurrent requests are either executed one at a time
in a predictable order or refused with an explicit busy error. No result is ever
silently dropped or overwritten.

## Behavior

- **Default mode — `"queue"`**: concurrent `signTransaction()` calls run
  strictly one at a time, in first-in-first-out (FIFO) call order. Every caller
  receives its own `SorokitResult<string>`, matching the transaction it
  submitted.
- **`"busy"` mode**: concurrent calls do not wait. While a prompt is active,
  additional calls return `WALLET_SIGN_BUSY` immediately.

A prompt releases its slot when it settles — success, user rejection, timeout,
or failure all unblock the next request. A rejected first request never blocks
the queued one behind it.

The queue is shared per wallet: every `FreighterAdapter` instance serializes
against the same queue because they all drive the same extension. The same
applies to `RabetAdapter`, `AlbedoAdapter`, `WalletConnectAdapter`,
`LedgerSession` (`"LEDGER"` key), and `TrezorSession` (`"TREZOR"` key).
Adapters for different wallets run independently of each other.

## Configuration

```ts
import {
  FreighterAdapter,
  RabetAdapter,
  WalletConnectAdapter,
  type SigningPromptQueueConfig,
} from "sorokit-core";

// Queue (default): concurrent requests wait in FIFO order.
const freighter = new FreighterAdapter(kit);

const queueConfig: SigningPromptQueueConfig = {
  mode: "queue",        // "queue" (default) or "busy"
  maxQueueSize: 8,      // requests allowed to wait behind the active prompt
  queueTimeoutMs: 0,    // how long a queued request may wait before failing
};

const rabet = new RabetAdapter(window.rabet, queueConfig);

// Busy policy for WalletConnect (config object field):
const walletConnect = new WalletConnectAdapter({
  projectId: "...",
  signingQueue: { mode: "busy" },
});
```

Configuration is applied by the first adapter that creates the queue for a
wallet; later adapters reuse that queue as-is, whatever config they pass. This
keeps behavior deterministic when several components construct adapters for the
same wallet with different options.

The queue holds only pending thunks — never transaction secrets or keys — and
touches no page globals, so it is safe to import in Node, browsers, workers,
and during server rendering.

## Ordering and cancellation

- Requests start in call order. `signTransaction()` resolves in whatever order
  the wallet settles each prompt; results are always paired with their own
  request.
- Pass an `AbortSignal` through the signing input to cancel a request while it
  is still queued:

  ```ts
  const controller = new AbortController();
  const result = await adapter.signTransaction({
    transactionXdr,
    networkPassphrase,
    signal: controller.signal,
  });
  ```

  A request aborted while queued resolves with `WALLET_SIGN_CANCELLED` and the
  wallet is never prompted for it. Aborting **after** the prompt has opened
  cannot close it: the wallet's own result is still returned unchanged rather
  than being discarded.
- `SigningPromptQueue.cancelQueued(reason)` cancels every request still waiting
  behind an active prompt (for example, when the user navigates away from a
  confirmation screen).

## Failure behavior

| Code | Meaning | Recovery |
| --- | --- | --- |
| `WALLET_SIGN_BUSY` | The adapter runs in `"busy"` mode while a prompt is active, or the queue is full. | Retry once the active prompt settles. |
| `WALLET_SIGN_CANCELLED` | The caller aborted the request before its prompt opened. | Re-issue the signing request if still relevant. |
| `OPERATION_TIMEOUT` | A queued request waited longer than `queueTimeoutMs`. | Retry after confirming the active prompt settled. |

Queue rejections are ordinary typed errors, not thrown exceptions, and they
are never reported as successes.

## Observing the queue

Adapters and hardware sessions expose `getSigningQueueState()`:

```ts
const { mode, activePrompts, queuedRequests, maxQueueSize } =
  freighter.getSigningQueueState();
```

Use it to render UI such as "Waiting for another signature request…" or to
disable a sign button while `activePrompts > 0`.

## Relation to `SigningRateLimiter`

`signTransaction(adapter, input, historyStore, rateLimiter)` optionally throttles
how often signing is *initiated*. Prompt serialization is orthogonal: the
adapter boundary guarantees that the wallet itself is only ever asked to show
one prompt, regardless of whether a rate limiter is configured. When both are
used, the rate limiter spaces out initiations and the adapter queue preserves
FIFO execution and per-caller results.

## Runtime assumptions

- The queue is in-memory and per JavaScript realm; coordinating prompts across
  browser tabs or iframes remains the wallet extension's own responsibility.
- No timers are created unless `queueTimeoutMs` is set, and no network access is
  performed by the queue itself.
