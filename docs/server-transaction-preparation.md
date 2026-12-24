# Server API Pattern: Safe Unsigned Transaction Preparation

Backend services often need to construct Stellar transactions for users — applying business rules, asset allowlists, fee policies, or Horizon sequence lookups — while keeping private signing keys strictly on a separate client signer (browser wallet adapter, mobile enclave, or hardware wallet).

This guide documents the reference example in [`examples/server-tx-preparation/src/prepareTransactionApi.ts`](../examples/server-tx-preparation/src/prepareTransactionApi.ts) and the trust boundaries both sides must enforce.

---

## 1. Server / Client Trust Boundaries

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Client Signer (Browser Wallet / Mobile App / Hardware Signer)           │
│ • Owns the signing key — NEVER sends secret seeds (S...) to the server  │
│ • Treats server-returned unsignedXdr and summary as UNTRUSTED           │
│ • Independently decodes unsignedXdr against expected networkPassphrase  │
│ • Verifies source, destination, amount, asset, fee, expiry, 0 sigs      │
└───────────────────────────────┬─────────────────────────────────────────┘
             POST payment fields│  ▲ 200 { signed: false, unsignedXdr,
             (untrusted input)  │  │       expiry, transactionHash, ... }
                                ▼  │
┌─────────────────────────────────────────────────────────────────────────┐
│ Backend Preparation API (No Signing Keys)                               │
│ • Holds ZERO client signing keys (does not read SIGNING_SECRET_KEY)     │
│ • Validates all request fields and server policies before Horizon I/O   │
│ • Rejects secret-bearing fields without echoing or logging them         │
│ • Verifies built XDR has 0 signatures and a finite maxTime bound        │
│ • Preserves original SDK errors; never returns success-shaped fallbacks │
└─────────────────────────────────────────────────────────────────────────┘
```

### Why Neither Side Trusts the Other

1. **The server never trusts client request data as authorization:** Preparing an unsigned transaction only fetches the account sequence number and constructs an XDR envelope. It does **not** prove account ownership, move funds, or authorize execution.
2. **The client signer never trusts the server's JSON summary blindly:** A compromised API, proxy, or bug could return a `summary` showing `10 XLM` while `unsignedXdr` encodes `10,000 XLM` to another address. The signer **must** decode `unsignedXdr` itself (`verifyUnsignedPayloadBeforeSigning`) before requesting a signature.
3. **No server signing keys in this path:** Unlike custodial relayers (which use `signTransactionOffline`), this endpoint has zero access to secret keys (`S...`), minimizing blast radius if the API tier is compromised.

---

## 2. Request Validation and Secret Rejection

`validatePreparePaymentRequest` runs synchronously before any network call:

- Requires `POST` (other HTTP methods return `405` with `Allow: POST`).
- Rejects non-object bodies with `400`.
- **Rejects secret-bearing fields:** Any field matching `secret`, `secretKey`, `signingSecretKey`, `privateKey`, `seed`, `mnemonic`, `passphrase`, or `authorization` — or any `S...` Stellar secret seed passed in an address field — is rejected with `400` **without echoing or logging the secret value**.
- Validates `sourcePublicKey` (Ed25519 `G...` checksum), `destination` (`G...` checksum), `amount` (positive plain decimal string, ≤ 7 decimal places, ≤ Stellar `MAX_INT64` stroops, and optional `maxAmountStroops` server cap), `assetCode` / `assetIssuer` (optional `trustedIssuers` allowlist), and `memo` / `memoType`.

---

## 3. Explicit Unsigned Payload and Expiry Context

A successful `200` response includes `Cache-Control: no-store` and returns:

```json
{
  "signed": false,
  "unsignedXdr": "AAAAAgAAA...",
  "network": "testnet",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "transactionHash": "9f86d081...",
  "expiry": {
    "issuedAt": "2026-06-01T12:00:00.000Z",
    "expiresAt": "2026-06-01T12:00:30.000Z",
    "timeoutSeconds": 30,
    "minTime": "0",
    "maxTime": "1780315230"
  },
  "summary": {
    "sourcePublicKey": "G...",
    "destination": "G...",
    "amount": "25.5",
    "assetCode": "XLM",
    "assetIssuer": null,
    "feeStroops": "100",
    "sequence": "101",
    "memoPresent": false
  },
  "trustNotice": "This transaction is unsigned and untrusted. Decode unsignedXdr independently..."
}
```

Before returning `200`, the handler decodes the built XDR and **fails closed** if:
- The XDR cannot be parsed against `client.networkConfig.networkPassphrase` (`502`, `XDR_INVALID`)
- The envelope already contains any signature (`500`, `INVALID_TRANSACTION`)
- The transaction lacks a finite positive `timeBounds.maxTime` (`500`, `INVALID_TRANSACTION`)

---

## 4. Client-Side Verification Before Signing

```ts
import { verifyUnsignedPayloadBeforeSigning } from "../examples/server-tx-preparation/src/prepareTransactionApi";

const verified = verifyUnsignedPayloadBeforeSigning(serverResponse, {
  networkPassphrase: client.networkConfig.networkPassphrase,
  sourcePublicKey: wallet.publicKey,
  destination: userEnteredDestination,
  amount: userEnteredAmount,
});

if (verified.status === "error") {
  // Refuse to prompt the wallet — surface verification failure to the user.
  throw new Error(verified.error.message);
}

// Safe to hand serverResponse.unsignedXdr to the user's wallet adapter.
const signed = await client.wallet.signTransaction(adapter, {
  transactionXdr: serverResponse.unsignedXdr,
  networkPassphrase: client.networkConfig.networkPassphrase,
});
```

---

## 5. Configuration, Failure Behavior, and Safe Logging

- **Explicit configuration:** `network` (`"testnet"` | `"mainnet"` | `"futurenet"`) is required. Optional `maxAmountStroops`, `trustedIssuers`, `horizonUrl`, and `timeoutMs` control server-side guardrails.
- **Original error preservation:** SDK errors from `client.transaction.buildPayment` are preserved (`code`, `message`, `category`, `retryable`) and mapped explicitly to HTTP status codes (`400` validation/address, `404` `ACCOUNT_NOT_FOUND`, `429` `RATE_LIMITED`, `504` `OPERATION_TIMEOUT`, `502` upstream/build errors). The handler never swallows errors or returns a `200` fallback.
- **Redacted audit logs:** The optional `onAudit` hook emits only `{ action, outcome, network, statusCode, errorCode?, transactionHash? }` — never raw request bodies, memos, headers, or secret keys.

---

## 6. Runtime and Network Assumptions

- **Horizon sequence freshness:** The prepared XDR captures the source account's sequence number at preparation time. If the account submits another transaction before this XDR is signed and broadcast, submission will fail with `tx_bad_seq` and the client must request a freshly prepared transaction.
- **Expiry & clock skew:** `buildPaymentTransaction` sets a 30-second transaction timeout (`DEFAULT_TX_TIMEOUT_SECONDS`). Both server and client clocks should be NTP-synchronized so `expiry.maxTime` checks do not falsely reject valid payloads.
- **Network binding:** Stellar transaction hashes include the SHA-256 hash of `networkPassphrase`, so a Testnet-prepared envelope cannot be replayed on Mainnet.
