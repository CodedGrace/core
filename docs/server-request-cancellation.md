# Propagating Request Cancellation to RPC and Horizon Work

When an HTTP client disconnects mid-request, leaving expensive Soroban contract reads, simulations, or Horizon account lookups running wastes server CPU, connection slots, and upstream RPC quota. `sorokit-core` allows server handlers to thread an explicit `AbortSignal` through supported operations with deterministic cleanup.

## Supported Operations

Pass `{ signal }` (and optional `timeoutMs`) via the per-call options argument on `SorokitClient` or directly to standalone SDK functions:

| Client method | Standalone function | Signal forwarded to |
|---|---|---|
| `client.soroban.read(params, { signal })` | `readContract(..., { ...params, signal })` | Horizon `loadAccount` + Soroban RPC `simulateTransaction` |
| `client.soroban.simulate(xdr, { signal })` | `simulateTransaction(..., { signal })` | Soroban RPC `simulateTransaction` |
| `client.soroban.prepare(params, { signal })` | `prepareContractCall(..., { ...params, signal })` | Horizon `loadAccount` + Soroban RPC `simulateTransaction` (and retry backoff) |
| `client.account.get(publicKey, { signal })` | `getAccount(..., { signal })` | Horizon `loadAccount` (and retry backoff) |
| `client.account.getAccountsBatch(keys, { signal, concurrency })` | `getAccountsBatch(..., { signal, concurrency })` | Each Horizon account fetch + concurrency chunk boundaries |
| `client.account.getBalances(publicKey, { signal })` | `getBalances(..., { signal })` | Horizon `loadAccount` |
| `client.account.getAssetBalances(publicKey, filter, { signal })` | `getAssetBalances(..., { signal })` | Horizon `loadAccount` |

Existing callers that pass a numeric `timeoutMs` remain fully compatible.

## Binding an HTTP Handler to an `AbortSignal`

Use `createRequestCancellation` from [`examples/next-serverless/src/requestCancellation.ts`](../examples/next-serverless/src/requestCancellation.ts) (or build an equivalent `AbortController` in your framework):

### Next.js App Router / Web Fetch (`Request.signal`)

```ts
import { createSorokitClient } from "sorokit-core";
import { createRequestCancellation } from "./requestCancellation";

export async function POST(request: Request) {
  const clientRes = createSorokitClient({ network: "testnet" });
  if (clientRes.status === "error") {
    return Response.json({ error: clientRes.error.message }, { status: 500 });
  }

  const { transactionXdr } = (await request.json()) as { transactionXdr: string };
  const cancellation = createRequestCancellation(
    { signal: request.signal },
    { timeoutMs: 8_000 },
  );

  try {
    const result = await clientRes.data.soroban.simulate(transactionXdr, {
      signal: cancellation.signal,
    });

    if (result.status === "error") {
      const status = cancellation.signal.aborted
        ? cancellation.reason === "timeout"
          ? 504
          : 499
        : 502;
      return Response.json(
        { code: result.error.code, error: result.error.message },
        { status },
      );
    }

    return Response.json(result.data, { status: 200 });
  } finally {
    // Always detach listeners and clear the deadline timer.
    cancellation.cleanup();
  }
}
```

### Node.js / Next.js Pages API (`req` / `res` events)

```ts
import type { NextApiRequest, NextApiResponse } from "next";
import { createRequestCancellation } from "./requestCancellation";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const cancellation = createRequestCancellation(
    { req, res },
    { timeoutMs: 8_000 },
  );

  try {
    const result = await client.soroban.read(readParams, {
      signal: cancellation.signal,
    });

    if (res.writableEnded) return;
    if (result.status === "error") {
      const status = cancellation.signal.aborted ? 499 : 502;
      return res.status(status).json({ error: result.error.message });
    }
    return res.status(200).json(result.data);
  } finally {
    cancellation.cleanup();
  }
}
```

## Failure Behavior & Guarantees

- **No success-shaped fallbacks**: A cancelled read, simulation, preparation, or batch fetch always returns `{ status: "error", data: null, error }`. Even if a cache entry exists or partial batch chunks completed before cancellation, an aborted call does **not** return `status: "ok"`.
- **Original errors preserved**: The underlying `AbortError` or custom abort reason is preserved on `result.error.cause`.
- **Distinct from SDK operation timeouts**: Client-initiated cancellation is not relabeled as `SorokitErrorCode.OPERATION_TIMEOUT`. Timeouts triggered by the SDK's own timeout budget continue to report `OPERATION_TIMEOUT`.
- **No retries after cancellation**: `retryWithBackoff` checks the signal before each attempt and during backoff sleeps, stopping immediately when cancelled.
- **Deterministic cleanup**: `runWithTimeout`, `composeSignals`, and `createRequestCancellation` remove all `abort` / `close` listeners and clear timers in `finally` blocks, preventing listener and timer leaks on long-lived servers.
- **Safe diagnostics**: Cancellation paths do not log request bodies, authorization headers, or secret keys.

## Runtime and Network Assumptions

- Requires Node.js 18+ (or a Web Fetch runtime) with native `AbortController` and `AbortSignal`.
- Underlying HTTP cancellation requires a `fetch` implementation that honors `RequestInit.signal` (standard in Node 18+, Undici, and Edge runtimes).
- `res.on("close", ...)` in Node.js fires both on early disconnect and after normal response completion; handlers **must** check `!res.writableEnded` so completed responses do not trigger spurious aborts.
- Cancelling a read or simulation aborts in-flight HTTP work, but if a caller already broadcast a signed transaction to the network, aborting the HTTP connection does **not** roll back an on-chain transaction.
