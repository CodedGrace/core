# Node.js Worker Threads

This guide covers using sorokit-core from Node.js worker threads for CPU-heavy transaction preparation. It distinguishes transferable data from state that must stay in the main process, documents the supported Node.js range, and shows how errors propagate across the worker boundary.

**Node.js version requirement:** Worker threads are supported on Node.js 18 and later. The `worker_threads` built-in module is available from Node.js 12, but sorokit-core requires Node.js 18+ for its ESM entry points and async behaviour.

## What can cross the worker boundary

Only plain, serialisable values can be posted between a main thread and a worker via `postMessage`. The structured-clone algorithm copies these safely:

| Type | Transferable? | Notes |
|------|---------------|-------|
| `SorokitResult<T>` where `T` is plain data | ✅ Yes | `status`, `data`, and `error` are all plain objects |
| XDR strings (`string`) | ✅ Yes | Encoded transaction envelopes |
| Transaction parameter objects | ✅ Yes | Plain `PaymentParams`, fee numbers, addresses |
| `SorokitError` (the `.error` field) | ✅ Yes | All fields are strings, enums, and plain objects |
| `Horizon.Server` / `SorobanRpc.Server` | ❌ No | Class instances with internal state and closures |
| Wallet adapter objects | ❌ No | Hold browser extension references or TCP sockets |
| Signing keys / secret seeds | ❌ No | Never pass raw key material across any boundary |
| Callback functions | ❌ No | Functions cannot be cloned |
| `AbortController` / `AbortSignal` | ❌ No | Not structured-clone compatible |

**Rule of thumb:** pass plain configuration objects and addresses into the worker, receive plain result objects and XDR strings back. Everything that touches the network or holds a key stays in the main process.

## Worker-safe example

This example offloads transaction building (CPU-bound XDR assembly) to a worker while keeping the wallet signing step in the main process.

> **Network requirement:** the worker calls Horizon to fetch the source account sequence. Set `horizonUrl` to a reachable endpoint. For testnet use `https://horizon-testnet.stellar.org`.

### worker.ts

```typescript
import { parentPort, workerData } from "node:worker_threads";
import { buildTransaction } from "sorokit-core/transaction";
import type { SorokitResult } from "sorokit-core/shared";

// workerData carries plain serialisable params posted from the main thread.
interface WorkerInput {
  source: string;
  destination: string;
  amount: string;
  horizonUrl: string;
  networkPassphrase: string;
  network: "mainnet" | "testnet" | "futurenet";
}

async function run(): Promise<void> {
  const { source, destination, amount, horizonUrl, networkPassphrase, network } =
    workerData as WorkerInput;

  const result: SorokitResult<{ xdr: string }> = await buildTransaction({
    type: "payment",
    source,
    destination,
    asset: "native",
    amount,
    network: { horizonUrl, networkPassphrase, network, rpcUrl: "" },
  });

  // Post the plain SorokitResult back — it clones cleanly.
  parentPort!.postMessage(result);
}

run().catch((cause: unknown) => {
  // Unhandled throws become a structured-clone error result so the main
  // thread always receives a SorokitResult rather than a raw exception.
  parentPort!.postMessage({
    status: "error",
    data: null,
    error: {
      code: "INTERNAL",
      message: cause instanceof Error ? cause.message : String(cause),
      category: "internal",
      recovery: { retryable: false, action: "Inspect the worker error cause." },
    },
  });
});
```

### main.ts

```typescript
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { SorokitResult } from "sorokit-core/shared";

// Wallet signing stays in the main process — never pass keys to a worker.
import { signTransaction } from "sorokit-core/wallet";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function prepareAndSign(
  source: string,
  destination: string,
  amount: string,
): Promise<SorokitResult<string>> {
  return new Promise((resolve) => {
    const worker = new Worker(join(__dirname, "worker.js"), {
      workerData: {
        source,
        destination,
        amount,
        // Network config is plain data — safe to clone.
        horizonUrl: "https://horizon-testnet.stellar.org",
        networkPassphrase: "Test SDF Network ; September 2015",
        network: "testnet",
      },
    });

    worker.once("message", async (buildResult: SorokitResult<{ xdr: string }>) => {
      if (buildResult.status === "error") {
        // Error propagated from the worker — inspect it without re-throwing.
        resolve(buildResult);
        return;
      }

      // Sign in the main process where the wallet adapter lives.
      const signResult = await signTransaction({
        xdr: buildResult.data.xdr,
        network: "testnet",
        // walletAdapter provided by your wallet connection flow
      });

      resolve(signResult);
    });

    worker.once("error", (cause) => {
      // Worker process-level crash — wrap in a SorokitResult.
      resolve({
        status: "error",
        data: null,
        error: {
          code: "INTERNAL",
          message: `Worker crashed: ${cause.message}`,
          category: "internal",
          recovery: { retryable: false, action: "Restart the worker." },
        },
      });
    });
  });
}
```

## Error propagation

Errors cross the worker boundary as plain `SorokitError` objects inside a `SorokitResult`. The pattern above ensures:

1. **SDK errors** (`status: "error"`) are posted via `parentPort.postMessage` and cloned intact. The main thread receives a fully inspectable `SorokitError` with `code`, `message`, `category`, and `recovery`.
2. **Unhandled throws** in the worker are caught by the top-level `.catch` handler, which converts them to a `SorokitResult` before posting. The main thread never receives a raw exception.
3. **Worker process crashes** (the `"error"` event on the `Worker` instance) are caught in the main thread and wrapped in the same `SorokitResult` shape.

No error is silently discarded. All three paths produce an inspectable result.

## What must stay in the main process

- **Wallet adapters** (`connectWallet`, `signTransaction`, `disconnectWallet`) — these hold browser extension bridges, WebSocket connections, or hardware device handles that cannot be cloned.
- **Secret keys and seed phrases** — never pass raw key material across any thread or process boundary.
- **`Horizon.Server` and `SorobanRpc.Server` instances** — these hold internal HTTP client state. Create them per-worker if needed, using the plain `horizonUrl` / `rpcUrl` strings passed via `workerData`.
- **Subscription handles** (from `subscribeContractEvents`, `streamAccount`) — SSE streams are tied to their originating thread's event loop.

## Multiple workers

For concurrent builds, create one `Worker` per task. Each worker constructs its own SDK functions from the plain config you pass in `workerData`. There is no shared mutable state to co-ordinate.

```typescript
const results = await Promise.all(
  transactions.map((tx) =>
    new Promise<SorokitResult<{ xdr: string }>>((resolve) => {
      const w = new Worker(join(__dirname, "worker.js"), { workerData: tx });
      w.once("message", resolve);
      w.once("error", (e) =>
        resolve({
          status: "error",
          data: null,
          error: { code: "INTERNAL", message: e.message, category: "internal", recovery: { retryable: false, action: "Restart the worker." } },
        }),
      );
    }),
  ),
);
```
