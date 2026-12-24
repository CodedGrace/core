# Recipe: Offline Transaction Signing Workflow

## Problem

You need to sign a Stellar transaction on a machine that has no network access — an air-gapped hardware security module, a cold-storage workstation, or a signing service isolated from the internet. The transaction must be constructed on a connected machine, exported as XDR, signed offline, then submitted from a connected machine. At each handoff you need confidence that the payload was not tampered with.

## Network access requirements at a glance

| Step | Needs network? | Why |
|------|---------------|-----|
| Fetch source account sequence number | **Yes** | Horizon provides the current ledger sequence |
| Estimate fee | **Yes** | Horizon fee statistics |
| Construct the unsigned transaction | No | Pure XDR encoding |
| Export XDR envelope to file or clipboard | No | String serialization |
| Verify payload hash before signing | No | SHA-256 over the raw bytes |
| Sign the XDR | No | Cryptographic operation on bytes |
| Verify the payload hash after signing | No | Confirm nothing changed |
| Submit the signed XDR | **Yes** | Horizon transaction ingestion |

## Solution

Use `buildPaymentTransaction` (or any other builder) on the online machine, export the XDR, carry it to the signing machine, sign with a local key, verify integrity, and submit from the online machine.

## Code

### Step 1 — Online: construct the unsigned transaction

```ts
// online-machine.ts
import {
  resolveNetwork,
  buildPaymentTransaction,
} from "sorokit-core";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

// ── 1a. Resolve network config (needs Horizon URL) ───────────────────────────

const network = resolveNetwork("testnet");
if (network.status === "error") throw new Error(network.error.message);

const { horizonUrl, networkPassphrase } = network.data;

// ── 1b. Build the unsigned transaction (fetches sequence number from Horizon) ─

const SOURCE_PUBLIC_KEY = "GABC…SOURCE";   // never the secret key
const DESTINATION       = "GDST…RECIP";

const built = await buildPaymentTransaction(
  horizonUrl,
  network.data,
  SOURCE_PUBLIC_KEY,
  {
    destination: DESTINATION,
    amount: "100",          // XLM
  },
);

if (built.status === "error") {
  // Surface the full error; never swallow it
  console.error("Build failed:", built.error.code, built.error.message);
  process.exit(1);
}

const unsignedXdr = built.data;

// ── 1c. Compute a SHA-256 hash of the XDR for integrity verification ──────────
// This hash travels alongside the XDR (e.g. printed on paper, sent in a
// separate channel) so the signer can confirm the payload was not altered in
// transit.

const payloadHash = createHash("sha256").update(unsignedXdr, "utf8").digest("hex");

console.log("Unsigned XDR:");
console.log(unsignedXdr);
console.log("\nSHA-256 hash (share via separate channel):");
console.log(payloadHash);

// Write to a file for transfer to the air-gapped machine
writeFileSync("unsigned-tx.xdr", unsignedXdr, "utf8");
writeFileSync("unsigned-tx.hash", payloadHash, "utf8");
```

### Step 2 — Offline: validate the XDR and sign it

```ts
// air-gapped-machine.ts  (no network, no imports that touch Horizon)
import {
  validateTransactionXdr,
  createSigningRequest,
  addSignature,
  isComplete,
  serializeSigningRequest,
} from "sorokit-core/transaction";
import { Keypair, Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const NETWORK_PASSPHRASE = Networks.TESTNET;

// ── 2a. Load the XDR and expected hash ───────────────────────────────────────

const unsignedXdr  = readFileSync("unsigned-tx.xdr",  "utf8").trim();
const expectedHash = readFileSync("unsigned-tx.hash", "utf8").trim();

// ── 2b. Payload integrity check: recompute and compare ───────────────────────
// This confirms the bytes on this machine match what the online machine sent.

const actualHash = createHash("sha256").update(unsignedXdr, "utf8").digest("hex");

if (actualHash !== expectedHash) {
  console.error("INTEGRITY FAILURE — XDR hash does not match.");
  console.error("  Expected:", expectedHash);
  console.error("  Actual:  ", actualHash);
  process.exit(1);
}

console.log("Integrity check passed ✓");

// ── 2c. Structural validation (no network required) ──────────────────────────
// Confirm the XDR decodes correctly and meets minimum policy rules before
// touching the signing key.

const validation = validateTransactionXdr(unsignedXdr, {
  networkPassphrase: NETWORK_PASSPHRASE,
  minFeeStroops: 100,
  maxFeePerOpStroops: 1_000_000,
});

if (validation.status === "error") {
  console.error("Validation error:", validation.error.message);
  process.exit(1);
}

const report = validation.data;

if (!report.valid) {
  console.error("Transaction failed validation:");
  for (const finding of report.errors) {
    console.error(" ", finding.code, finding.message);
  }
  process.exit(1);
}

// Log any warnings without aborting (e.g. FEE_TOO_HIGH)
for (const warning of report.warnings) {
  console.warn("Warning:", warning.code, warning.message);
}

// ── 2d. Human review checkpoint ──────────────────────────────────────────────
// Before signing, decode and display the transaction for a human operator to
// approve. This example prints the operation count and fee; a real
// implementation should render every operation field.

const decoded = TransactionBuilder.fromXDR(unsignedXdr, NETWORK_PASSPHRASE);
console.log(`Operations : ${report.operationCount}`);
console.log(`Fee (stroops): ${report.fee}`);
// In production, display destination, amount, memo, time bounds, etc.

// ── 2e. Sign offline using a local keypair ───────────────────────────────────
// The secret key never leaves this machine. Load it from wherever your
// security policy stores it (env var, HSM, encrypted file, etc.).
// Do NOT hardcode secret keys in source code.

const SIGNER_PUBLIC_KEY = "GSIG…SIGNER"; // the G-address corresponding to the secret

const signingRequest = createSigningRequest(unsignedXdr, [SIGNER_PUBLIC_KEY]);
if (signingRequest.status === "error") {
  console.error("Failed to create signing request:", signingRequest.error.message);
  process.exit(1);
}

const request = signingRequest.data;

// Obtain the keypair from your secure storage; never log or embed it.
const signerKeypair = Keypair.fromSecret(process.env.SIGNER_SECRET_KEY!);

// Compute the transaction hash and sign it directly
const tx = TransactionBuilder.fromXDR(unsignedXdr, NETWORK_PASSPHRASE);
const txHash = tx.hash();
const rawSignature = signerKeypair.sign(txHash);

// Encode the signature as a hex string to store in the signing request
const signatureHex = rawSignature.toString("hex");

const addResult = addSignature(request, signatureHex, SIGNER_PUBLIC_KEY);
if (addResult.status === "error") {
  console.error("Failed to add signature:", addResult.error.message);
  process.exit(1);
}

const complete = isComplete(request);
if (complete.status === "error" || !complete.data) {
  console.warn("Signing request threshold not yet met; additional signers required.");
  // Serialize and hand off to the next signer
}

// ── 2f. Apply the signature to the XDR envelope ──────────────────────────────
// Add the decorated signature to the transaction envelope so it carries the
// full Ed25519 hint + bytes that Horizon expects.

const decoratedSig = new xdr.DecoratedSignature({
  hint:      signerKeypair.signatureHint(),
  signature: rawSignature,
});

const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, "base64");

// V1 envelope
if (envelope.switch().name === "envelopeTypeTx") {
  envelope.v1().signatures().push(decoratedSig);
} else {
  // Legacy V0 envelope
  envelope.v0().signatures().push(decoratedSig);
}

const signedXdr = envelope.toXDR("base64");

// ── 2g. Recompute payload hash after signing ──────────────────────────────────
// The signed envelope XDR is different from the unsigned one (it has the
// signature appended). Compute a fresh hash to accompany the signed XDR back
// to the online machine.

const signedHash = createHash("sha256").update(signedXdr, "utf8").digest("hex");
console.log("\nSigned XDR:");
console.log(signedXdr);
console.log("\nSHA-256 of signed XDR (send alongside the XDR):");
console.log(signedHash);

writeFileSync("signed-tx.xdr",  signedXdr,   "utf8");
writeFileSync("signed-tx.hash", signedHash,  "utf8");
writeFileSync("signing-request.json", serializeSigningRequest(request), "utf8");
```

### Step 3 — Online: verify integrity and submit

```ts
// online-machine.ts  (continued after transfer of signed-tx.xdr and signed-tx.hash)
import {
  submitTransaction,
  validateTransactionXdr,
} from "sorokit-core/transaction";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const { horizonUrl, networkPassphrase } = network.data; // from Step 1

// ── 3a. Load and verify the signed XDR ───────────────────────────────────────

const signedXdr      = readFileSync("signed-tx.xdr",  "utf8").trim();
const expectedSigned = readFileSync("signed-tx.hash", "utf8").trim();

const actualSigned = createHash("sha256").update(signedXdr, "utf8").digest("hex");

if (actualSigned !== expectedSigned) {
  console.error("INTEGRITY FAILURE — signed XDR hash does not match.");
  process.exit(1);
}

// ── 3b. Final structural validation before submission ────────────────────────

const preSubmitCheck = validateTransactionXdr(signedXdr, {
  networkPassphrase,
  minFeeStroops: 100,
});

if (preSubmitCheck.status === "error") {
  console.error("Pre-submit validation error:", preSubmitCheck.error.message);
  process.exit(1);
}

if (!preSubmitCheck.data.valid) {
  for (const finding of preSubmitCheck.data.errors) {
    console.error("Validation error:", finding.code, finding.message);
  }
  process.exit(1);
}

// ── 3c. Submit ────────────────────────────────────────────────────────────────
// submitTransaction returns an error result on network passphrase mismatch,
// replay detection, and Horizon rejections — it never throws.

const submitted = await submitTransaction(
  horizonUrl,
  networkPassphrase,
  signedXdr,
);

if (submitted.status === "error") {
  console.error("Submission failed:", submitted.error.code, submitted.error.message);
  process.exit(1);
}

console.log("Transaction confirmed in ledger:", submitted.data.ledger);
console.log("Transaction hash:", submitted.data.hash);
```

## Error handling at each step

| Step | What can go wrong | How the SDK signals it |
|------|-------------------|------------------------|
| `buildPaymentTransaction` | Horizon unreachable, invalid address, insufficient balance | `result.status === "error"` with `error.code` |
| `validateTransactionXdr` | Malformed XDR, wrong network passphrase, oversized payload | Returns `ok(report)` where `report.valid === false`; `report.errors` lists findings. Never throws. |
| `createSigningRequest` | Empty XDR, invalid signer address, threshold out of range | `result.status === "error"` |
| `addSignature` | Duplicate signature, signer not in list | `result.status === "error"` |
| `submitTransaction` | Network mismatch, replay detection, Horizon rejection | `result.status === "error"` with descriptive message. Never throws. |

**Rule:** check every result. Never swallow errors — either surface them to the operator or fail loudly.

## Payload integrity: why it matters

XDR is binary-encoded. Any byte flip in the destination address, amount, or sequence number will silently produce a different transaction. The SHA-256 hash of the XDR string ties the bytes to a known value that travels over a separate channel (email, printed QR code, verbal readout). The signer recomputes the hash and aborts if it differs.

For stronger guarantees in automated systems, sign the hash itself with an audit key and verify that audit signature on the submitting machine before calling `submitTransaction`.

## Wrong-network XDR

If the XDR was signed with the mainnet network passphrase but submitted to testnet (or vice versa), `submitTransaction` detects the mismatch client-side before hitting Horizon and returns `err(TX_SUBMIT_FAILED, "Network passphrase mismatch: …")`. Catching this early avoids burning a sequence number on a Horizon call that would fail anyway.

You can also catch this offline with `validateTransactionXdr` — a passphrase mismatch prevents the XDR from decoding, which produces an `XDR_INVALID` finding with `valid: false`.

## Testing tips

- Use `Keypair.random()` and `Networks.TESTNET` in unit tests — no Friendbot required.
- Mock `createHorizonServer` from `sorokit-core/shared/serverFactory` to simulate Horizon responses without network access.
- Test hash mismatch by flipping one character in the XDR before comparison.
- Test wrong-network rejection by signing with `Networks.MAINNET` and submitting with `Networks.TESTNET`.

## See also

- [Multi-sig approval](./01-multisig-approval.md) — coordinate signatures from multiple parties
- [Key rotation](./08-key-rotation.md) — replace signing keys on an account
- [Fee estimation](./15-fee-estimation.md) — choose an appropriate fee before building
- [Transaction validation](../architecture.md) — overall validation pipeline
