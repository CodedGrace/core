# Multi-Signature Transaction Integration Tutorial

Multi-signature (multi-sig) transactions require multiple parties to approve an
operation before it is accepted by the Stellar network. This tutorial walks
through threshold configuration, incremental signature collection, and
submission using `sorokit-core`.

## Concepts

### Account thresholds

Every Stellar account carries three threshold levels: low, medium, and high.
Each operation type maps to one of those levels. Payments default to medium
threshold. `setOptions` defaults to high threshold.

The account must hold enough signer weight across collected signatures to meet
or exceed the operation's threshold before the transaction is accepted.

### Signer weights

Each signer on an account is assigned a weight between 1 and 255. The
thresholds and weights are set by calling `setOptions` with `signer` entries.
The SDK does not modify thresholds or weights — your application policy decides
who the signers are and what weights they carry.

### What the SDK provides

| Responsibility | SDK | Application |
|---|---|---|
| Parse and validate the transaction XDR | ✓ | |
| Validate signer list and threshold | ✓ | |
| Track which signers have signed | ✓ | |
| Accumulate signature weight | ✓ | |
| Confirm threshold is met before submission | ✓ | |
| Decide who the signers are | | ✓ |
| Assign signer weights | | ✓ |
| Implement the signing function | | ✓ |
| Coordinate off-chain signature exchange | | ✓ |

## Step 1 — Build the transaction XDR

Build the transaction with the account's current sequence number before
involving any signers. A stale sequence number will cause the network to reject
the transaction on submission, so fetch the sequence number immediately before
building.

```ts
// Requires: live Horizon endpoint (testnet or mainnet)
import { buildPaymentTransaction, resolveNetwork } from "sorokit-core";

const network = resolveNetwork("testnet");
if (network.status === "error") throw new Error(network.error.message);

const built = await buildPaymentTransaction(
  network.data.horizonUrl,
  network.data,
  sourcePublicKey,
  {
    destination: destinationPublicKey,
    amount: "100",
    sequenceNumber: currentSequenceNumber, // fetch from Horizon immediately before build
    estimatedFee: "100",
  },
);
if (built.status === "error") throw new Error(built.error.message);

const unsignedXdr = built.data;
```

## Step 2 — Build the multi-sig envelope

Declare the signers and the threshold. The sum of all signer weights must be
greater than or equal to the threshold.

```ts
import { buildMultiSigEnvelope } from "sorokit-core";

const envelope = buildMultiSigEnvelope(
  unsignedXdr,
  network.data.networkPassphrase,
  {
    signers: [
      { publicKey: alicePublicKey, weight: 1 },
      { publicKey: bobPublicKey,   weight: 1 },
    ],
    threshold: 2, // both signers must approve
  },
);

if (envelope.status === "error") throw new Error(envelope.error.message);
```

Error conditions `buildMultiSigEnvelope` catches:

- Malformed or unparseable transaction XDR
- Empty signers list
- Any signer with `weight < 1`
- `threshold < 1`
- `threshold > total declared weight`

## Step 3 — Collect signatures

Each call to `collectSignature` takes the current envelope, a signer's public
key, and a signing function. The signing function receives the envelope XDR and
the signer's public key and must return the XDR with that signer's signature
appended.

```ts
import { collectSignature } from "sorokit-core";
import type { SorokitResult } from "sorokit-core";

// Your signing function — replace with a real wallet adapter in production.
// Requires: access to the signer's private key (never expose in client code).
async function signWithAlice(xdr: string, _publicKey: string): Promise<SorokitResult<string>> {
  const signed = aliceKeypair.sign(xdr); // placeholder — use adapter.signTransaction
  return { status: "ok", data: signed };
}

const afterAlice = await collectSignature(
  envelope.data,
  alicePublicKey,
  signWithAlice,
);
if (afterAlice.status === "error") {
  // Surface the error — do NOT proceed with a partial envelope.
  throw new Error(afterAlice.error.message);
}

const afterBob = await collectSignature(
  afterAlice.data,
  bobPublicKey,
  signWithBob, // same pattern as signWithAlice
);
if (afterBob.status === "error") throw new Error(afterBob.error.message);
```

Pass the updated envelope from each `collectSignature` result into the next
call. The envelope is immutable — each call returns a new value with updated
`collectedWeight`, `collectedSigners`, and `thresholdMet`.

### Partial-signature failure paths

`collectSignature` returns `status: "error"` in three cases:

| Condition | Error message excerpt |
|---|---|
| Signer is not in the declared signers list | `"not declared in this envelope's signers list"` |
| Signer has already signed | `"has already signed this envelope"` |
| The signing function itself returns an error | Propagated from your `signFn` |

Handle every error explicitly. Do not silently continue with a partially-signed
envelope if one signer's step fails:

```ts
const result = await collectSignature(envelope, signerKey, signFn);
if (result.status === "error") {
  // Log and surface — the signer must retry or the transaction must be rebuilt.
  console.error("Signature collection failed:", result.error.message);
  return; // do not proceed
}
```

## Step 4 — Validate threshold and submit

Before submitting, confirm the threshold is met. `validateMultiSigThreshold`
returns the fully-signed XDR on success or an error describing how much weight
is still missing.

```ts
import { validateMultiSigThreshold, submitTransaction } from "sorokit-core";

const validated = validateMultiSigThreshold(afterBob.data);
if (validated.status === "error") {
  // Threshold not yet met — wait for more signatures.
  throw new Error(validated.error.message);
}

// Requires: live Horizon endpoint
const submission = await submitTransaction(
  network.data.horizonUrl,
  network.data,
  validated.data, // fully-signed XDR
);
if (submission.status === "error") throw new Error(submission.error.message);
console.log("Transaction hash:", submission.data.hash);
```

## Complete testnet-safe example with mocked signing

The snippet below requires no live credentials — `mockSign` stubs the signing
function. To run against testnet, replace `mockSign` with a real wallet adapter
and provide live keypairs and a Horizon URL.

```ts
import {
  buildMultiSigEnvelope,
  collectSignature,
  validateMultiSigThreshold,
} from "sorokit-core";
import {
  Account,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import type { SorokitResult } from "sorokit-core";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

// Deterministic test keypairs — never use in production.
const alice = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x01));
const bob   = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x02));

// Build a minimal unsigned transaction.
const source = new Account(alice.publicKey(), "100");
const unsignedXdr = new TransactionBuilder(source, {
  fee: BASE_FEE,
  networkPassphrase: NETWORK_PASSPHRASE,
})
  .addOperation(Operation.bumpSequence({ bumpTo: "101" }))
  .setTimeout(0)
  .build()
  .toXDR();

// Mock signing function — appends a fake suffix instead of a real signature.
function mockSign(keypair: Keypair) {
  return async (xdr: string, _pub: string): Promise<SorokitResult<string>> => ({
    status: "ok",
    data: xdr + ":signed-by-" + keypair.publicKey().slice(0, 8),
  });
}

// Build envelope
const env = buildMultiSigEnvelope(unsignedXdr, NETWORK_PASSPHRASE, {
  signers: [
    { publicKey: alice.publicKey(), weight: 1 },
    { publicKey: bob.publicKey(),   weight: 1 },
  ],
  threshold: 2,
});
if (env.status === "error") throw new Error(env.error.message);

// Collect signatures
const step1 = await collectSignature(env.data,   alice.publicKey(), mockSign(alice));
if (step1.status === "error") throw new Error(step1.error.message);

const step2 = await collectSignature(step1.data, bob.publicKey(),   mockSign(bob));
if (step2.status === "error") throw new Error(step2.error.message);

console.log("thresholdMet:", step2.data.thresholdMet);   // true
console.log("collectedWeight:", step2.data.collectedWeight); // 2

// Validate threshold
const validated = validateMultiSigThreshold(step2.data);
if (validated.status === "error") throw new Error(validated.error.message);

// validated.data is the signed XDR — pass to submitTransaction() with live credentials.
console.log("Ready to submit:", validated.data.slice(0, 40) + "…");
```

## Sequence sensitivity

The transaction XDR encodes the source account's sequence number. If the
sequence number becomes stale between building the transaction and submitting it
(for example, because another transaction was submitted from the same account
while signatures were being collected), the network rejects the submission with
a `tx_bad_seq` error.

Mitigation strategies:

- Collect all signatures in a single session before submitting.
- Fetch the sequence number immediately before building, not at application
  startup.
- If `tx_bad_seq` is returned, rebuild the transaction from the new sequence
  number and restart the signature collection. Do not reuse an envelope with a
  stale sequence.
