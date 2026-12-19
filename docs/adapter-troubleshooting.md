# Adapter troubleshooting decision tree

This guide maps wallet adapter failure symptoms to the diagnostic check to run, the error code to inspect, and the fix. Work through the steps in order — each step rules out a class of failure before moving to the next.

> **Security note**: none of the examples here ask you to expose private keys, secret seeds, or mnemonics. All code uses public keys or mock data only. Never share secrets when reporting an issue.

---

## Step 1 — Is the adapter available?

**Symptom**: `client.wallet.connect(adapter)` returns `status: "error"` immediately, before any popup appears.

**Diagnostic check**:

```ts
import { checkWalletAdapterStatus } from "sorokit-core";

const health = await checkWalletAdapterStatus(adapter);
// { status: "unavailable", issues: ["FreighterAdapter is not available in this environment"] }
```

Look for `status: "unavailable"` with "not available" in `issues`.

**Error code**: `SorokitErrorCode.WALLET_CONNECT_FAILED`

**Causes**:
- The browser extension is not installed.
- The code is running outside a browser (Node.js, server-side rendering, a worker).
- The adapter was constructed before the DOM was ready.

**Fix**:

```ts
import { FreighterAdapter } from "sorokit-core";

// Guard against non-browser environments
if (typeof window === "undefined") {
  throw new Error("Wallet adapters require a browser environment.");
}

// Construct the adapter only after the DOM is ready
document.addEventListener("DOMContentLoaded", () => {
  const adapter = new FreighterAdapter();
  // safe to connect here
});
```

Install the Freighter extension from [freighter.app](https://freighter.app) if it is missing.

→ See [wallet-adapter-selection-guide.md](./wallet-adapter-selection-guide.md) for choosing the right adapter.

---

## Step 2 — Is the adapter connected to the right network?

**Symptom**: `connect` returns `status: "ok"` but signing fails with error code `INVALID_NETWORK`.

**Diagnostic check**: compare the network passphrase your client was initialized with against the network selected in the wallet extension.

```ts
import { createSorokitClient, SorokitErrorCode } from "sorokit-core";

const clientResult = await createSorokitClient({ network: "testnet" });
if (clientResult.status === "error") throw new Error(clientResult.error.message);

const client = clientResult.data;
const signResult = await client.wallet.signTransaction(xdr, { adapter });

if (
  signResult.status === "error" &&
  signResult.error.code === SorokitErrorCode.INVALID_NETWORK
) {
  // The wallet is on a different network than the client
  showNetworkMismatchMessage();
}
```

**Error code**: `SorokitErrorCode.INVALID_NETWORK`

**For Freighter**: the user must switch networks manually inside the extension (Settings → Network). Your app cannot do this programmatically.

**Fix**: surface a clear UI message such as:

> "Your wallet is connected to the wrong network. Please open Freighter and switch to Testnet before continuing."

---

## Step 3 — Did the user reject the connection request?

**Symptom**: `client.wallet.connect(adapter)` returns `status: "error"` after the wallet popup closes — the user dismissed it.

**Error code**: `SorokitErrorCode.WALLET_CONNECT_FAILED`

**Fix**:

```ts
import { SorokitErrorCode } from "sorokit-core";

const connectResult = await client.wallet.connect(adapter);

if (connectResult.status === "error") {
  if (connectResult.error.code === SorokitErrorCode.WALLET_CONNECT_FAILED) {
    // Do NOT retry automatically — the user made a deliberate choice.
    // Show a "Connect wallet" button so they can try again on their own terms.
    setWalletState("disconnected");
    showConnectButton();
  }
}
```

Do not loop or retry the connection call automatically. Show the user a button they can click when ready.

→ See [wallet-authentication.md](./wallet-authentication.md) for connection flow patterns.

---

## Step 4 — Did the user reject the signing request?

**Symptom**: `client.wallet.signTransaction(xdr, { adapter })` returns `status: "error"` after the signing popup closes.

**Error codes**: `SorokitErrorCode.WALLET_SIGN_REJECTED`, `SorokitErrorCode.WALLET_SIGN_FAILED`

**Fix**:

```ts
import { SorokitErrorCode } from "sorokit-core";

const signResult = await client.wallet.signTransaction(xdr, { adapter });

if (signResult.status === "error") {
  const { code } = signResult.error;
  if (
    code === SorokitErrorCode.WALLET_SIGN_REJECTED ||
    code === SorokitErrorCode.WALLET_SIGN_FAILED
  ) {
    // Do NOT retry automatically — present the unsigned transaction
    // again only if the user explicitly asks to re-sign.
    showSignRejectedMessage();
  }
}
```

Do not resubmit the transaction or re-invoke signing without explicit user action.

---

## Step 5 — Is the adapter connected before signing?

**Symptom**: `client.wallet.signTransaction` returns error code `WALLET_NOT_CONNECTED`.

**Fix**: always check the connection state before attempting to sign.

```ts
import { SorokitErrorCode } from "sorokit-core";

// Connect first, check the result
const connectResult = await client.wallet.connect(adapter);
if (connectResult.status !== "ok") {
  // Handle connection failure (see Steps 1–3 above)
  return;
}

// Only sign after a confirmed ok connection
const signResult = await client.wallet.signTransaction(xdr, { adapter });

if (
  signResult.status === "error" &&
  signResult.error.code === SorokitErrorCode.WALLET_NOT_CONNECTED
) {
  // The session was lost between connect and sign (e.g. extension was closed).
  // Reconnect, then prompt the user to sign again.
  await client.wallet.connect(adapter);
}
```

---

## Step 6 — Is the adapter throwing unexpectedly?

**Symptom**: `client.wallet.signTransaction` returns error code `WALLET_SIGN_FAILED`, or the adapter throws an unhandled error.

**Diagnostic check**: if the adapter exposes a `sdkVersionCompatibility` field, inspect it.

```ts
import { checkWalletAdapterStatus } from "sorokit-core";

const health = await checkWalletAdapterStatus(adapter);
console.log(health);
// { status: "degraded", issues: ["Adapter version 1.2.0 may not be compatible with sorokit-core 2.x"] }
```

**Error code**: `SorokitErrorCode.WALLET_SIGN_FAILED`

**Fix**:
1. Update the adapter package to its latest version.
2. Check the adapter's own changelog for breaking changes around your installed version.
3. If the adapter was pinned, unpin it and re-install:
   ```bash
   yarn add freighter-api@latest
   # or
   npm install freighter-api@latest
   ```

---

## Mock adapter patterns for tests

Use `createMockWalletAdapter()` from `sorokit-core/testing` to simulate any of the above failures without a real browser or extension.

```ts
import { createMockWalletAdapter } from "sorokit-core/testing";
import { err, SorokitErrorCode } from "sorokit-core";

// --- Simulate Step 1: adapter not available ---
const unavailableAdapter = createMockWalletAdapter();
unavailableAdapter.isAvailable.mockReturnValueOnce(false);

// --- Simulate Step 3: user rejected the connection popup ---
const connectRejectedAdapter = createMockWalletAdapter();
connectRejectedAdapter.connect.mockResolvedValueOnce(
  err(SorokitErrorCode.WALLET_CONNECT_FAILED, "User dismissed the connection request.")
);

// --- Simulate Step 4: user rejected the signing request ---
const signRejectedAdapter = createMockWalletAdapter();
signRejectedAdapter.signTransaction.mockResolvedValueOnce(
  err(SorokitErrorCode.WALLET_SIGN_REJECTED, "User rejected signing.")
);

// --- Simulate Step 5: signing before connecting ---
const notConnectedAdapter = createMockWalletAdapter();
notConnectedAdapter.signTransaction.mockResolvedValueOnce(
  err(SorokitErrorCode.WALLET_NOT_CONNECTED, "No wallet connected.")
);

// --- Simulate Step 6: unexpected adapter error ---
const faultyAdapter = createMockWalletAdapter();
faultyAdapter.signTransaction.mockResolvedValueOnce(
  err(SorokitErrorCode.WALLET_SIGN_FAILED, "Adapter threw an internal error.")
);
```

The mock adapter's methods are `vi.fn()` stubs, so the full vitest mock API (`mockResolvedValueOnce`, `mockReturnValueOnce`, `mockRejectedValueOnce`, etc.) is available on every method.

→ See [wallet-adapter-selection-guide.md](./wallet-adapter-selection-guide.md) for adapter selection criteria.  
→ See [wallet-authentication.md](./wallet-authentication.md) for full connection and signing flow reference.
