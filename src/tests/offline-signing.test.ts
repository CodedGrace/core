/**
 * Tests for the offline transaction signing workflow (issue #316).
 *
 * Covers:
 *  - Payload integrity check: SHA-256 hash comparison before/after XDR transfer
 *  - Submitting an unsigned or tampered XDR returns an error result (no throw)
 *  - Wrong-network XDR is rejected before hitting Horizon
 *  - Happy-path end-to-end using mocks (no real network calls)
 */

import { createHash } from "node:crypto";
import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSigningRequest,
  addSignature,
  isComplete,
  getSigningStatus,
  serializeSigningRequest,
  deserializeSigningRequest,
} from "../transaction/signingCoordinator";
import { validateTransactionXdr } from "../transaction/validateTransactionXdr";

// ── Test constants ────────────────────────────────────────────────────────────

const TESTNET_PASSPHRASE = Networks.TESTNET;
const MAINNET_PASSPHRASE = Networks.PUBLIC;

const SIGNER_KEYPAIR = Keypair.random();
const SOURCE_KEYPAIR = Keypair.random();

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Build a minimal unsigned transaction XDR signed for a given network passphrase.
 * Uses bumpSequence as a lightweight single-operation placeholder.
 */
function buildUnsignedXdr(passphrase: string = TESTNET_PASSPHRASE): string {
  const source = new Account(SOURCE_KEYPAIR.publicKey(), "100");
  return new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "101" }))
    .setTimeout(30)
    .build()
    .toXDR();
}

/**
 * Sign an unsigned XDR with the given keypair for the given network passphrase
 * and return the signed envelope XDR.
 */
function signXdr(unsignedXdr: string, keypair: Keypair, passphrase: string = TESTNET_PASSPHRASE): string {
  const tx = TransactionBuilder.fromXDR(unsignedXdr, passphrase);
  const txHash = tx.hash();
  const rawSignature = keypair.sign(txHash);

  const decoratedSig = new xdr.DecoratedSignature({
    hint:      keypair.signatureHint(),
    signature: rawSignature,
  });

  const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, "base64");
  if (envelope.switch().name === "envelopeTypeTx") {
    envelope.v1().signatures().push(decoratedSig);
  } else {
    envelope.v0().signatures().push(decoratedSig);
  }

  return envelope.toXDR("base64");
}

/**
 * Compute a SHA-256 hex digest of an XDR string — the same approach shown in
 * the offline signing guide.
 */
function hashXdr(xdrString: string): string {
  return createHash("sha256").update(xdrString, "utf8").digest("hex");
}

// ── Mock Horizon so submitTransaction never touches the network ───────────────

const mockTxHash = SOURCE_KEYPAIR.publicKey().slice(0, 64); // stable fake hash

vi.mock("../shared/serverFactory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/serverFactory")>();
  return {
    ...actual,
    createHorizonServer: vi.fn(() => ({
      submitTransaction: vi.fn().mockImplementation(async () => ({
        hash: mockTxHash,
        ledger: 999,
        envelope_xdr: "",
        result_xdr: "",
      })),
    })),
  };
});

import {
  submitTransaction,
  clearReplayProtection,
} from "../transaction/submitTransaction";

afterEach(() => {
  clearReplayProtection();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("offline signing — payload integrity checks", () => {
  it("hash matches when the XDR is transferred without modification", () => {
    const unsignedXdr = buildUnsignedXdr();
    const hashBefore = hashXdr(unsignedXdr);
    // Simulate transfer (copy the string as a file transport would)
    const received = String(unsignedXdr);
    const hashAfter = hashXdr(received);

    expect(hashAfter).toBe(hashBefore);
  });

  it("hash changes when even one character is flipped", () => {
    const unsignedXdr = buildUnsignedXdr();
    const hashBefore = hashXdr(unsignedXdr);

    // Flip one character near the end to simulate a byte-level tamper
    const tampered =
      unsignedXdr.slice(0, -3) +
      (unsignedXdr.slice(-3)[0] === "A" ? "B" : "A") +
      unsignedXdr.slice(-2);

    const hashAfter = hashXdr(tampered);

    expect(hashAfter).not.toBe(hashBefore);
  });

  it("hash of signed XDR differs from hash of unsigned XDR", () => {
    const unsignedXdr = buildUnsignedXdr();
    const signedXdr   = signXdr(unsignedXdr, SIGNER_KEYPAIR);

    expect(hashXdr(signedXdr)).not.toBe(hashXdr(unsignedXdr));
  });

  it("signed XDR hash is stable across recomputations", () => {
    const signedXdr = signXdr(buildUnsignedXdr(), SIGNER_KEYPAIR);

    expect(hashXdr(signedXdr)).toBe(hashXdr(signedXdr));
  });
});

describe("offline signing — submitting unsigned or tampered XDR returns error", () => {
  it("submitting a completely invalid XDR string returns an error result, not a throw", async () => {
    const result = await submitTransaction(
      "https://horizon-testnet.stellar.org",
      TESTNET_PASSPHRASE,
      "this-is-not-valid-xdr",
    );

    expect(result.status).toBe("error");
    expect(result.error).toBeDefined();
  });

  it("submitting an empty string returns an error result", async () => {
    const result = await submitTransaction(
      "https://horizon-testnet.stellar.org",
      TESTNET_PASSPHRASE,
      "",
    );

    expect(result.status).toBe("error");
    expect(result.error).toBeDefined();
  });

  it("validateTransactionXdr reports XDR_INVALID for a tampered XDR", () => {
    const unsignedXdr = buildUnsignedXdr();
    // Corrupt the last few base64 characters to produce an unparsable envelope
    const corrupted = unsignedXdr.slice(0, -8) + "ZZZZZZZZ";

    const result = validateTransactionXdr(corrupted, {
      networkPassphrase: TESTNET_PASSPHRASE,
    });

    // validateTransactionXdr never throws — it always returns ok(report)
    expect(result.status).toBe("ok");
    expect(result.data.valid).toBe(false);
    expect(result.data.errors.some((e) => e.code === "XDR_INVALID")).toBe(true);
  });
});

describe("offline signing — wrong-network XDR is rejected", () => {
  it("submitTransaction returns an error when XDR is signed for a different network", async () => {
    // Sign with mainnet passphrase, attempt submission against testnet
    const unsignedXdr = buildUnsignedXdr(MAINNET_PASSPHRASE);
    const signedXdr   = signXdr(unsignedXdr, SIGNER_KEYPAIR, MAINNET_PASSPHRASE);

    const result = await submitTransaction(
      "https://horizon-testnet.stellar.org",
      TESTNET_PASSPHRASE, // wrong passphrase for the signed XDR
      signedXdr,
    );

    expect(result.status).toBe("error");
    expect(result.error!.message).toMatch(/network passphrase mismatch/i);
  });

  it("validateTransactionXdr reports XDR_INVALID for wrong-network passphrase", () => {
    // XDR encoded with mainnet passphrase, validated with testnet passphrase
    const mainnetXdr = buildUnsignedXdr(MAINNET_PASSPHRASE);

    const result = validateTransactionXdr(mainnetXdr, {
      networkPassphrase: TESTNET_PASSPHRASE,
    });

    expect(result.status).toBe("ok");
    expect(result.data.valid).toBe(false);
    expect(result.data.errors.some((e) => e.code === "XDR_INVALID")).toBe(true);
  });
});

describe("offline signing — happy-path end-to-end (mocked network)", () => {
  it("constructs, signs offline, and submits successfully", async () => {
    // ── Step 1: build unsigned XDR (normally done online) ─────────────────
    const unsignedXdr = buildUnsignedXdr();
    const hashBefore  = hashXdr(unsignedXdr);

    // ── Step 2: integrity check on the "air-gapped" machine ───────────────
    const receivedXdr  = String(unsignedXdr);
    const receivedHash = hashXdr(receivedXdr);
    expect(receivedHash).toBe(hashBefore); // no tampering

    // ── Step 3: validate XDR structure offline ────────────────────────────
    const validation = validateTransactionXdr(receivedXdr, {
      networkPassphrase: TESTNET_PASSPHRASE,
    });
    expect(validation.status).toBe("ok");
    expect(validation.data.valid).toBe(true);
    expect(validation.data.errors).toHaveLength(0);

    // ── Step 4: create a signing request and sign ─────────────────────────
    const signerPublicKey = SIGNER_KEYPAIR.publicKey();
    const sigRequestResult = createSigningRequest(receivedXdr, [signerPublicKey]);
    expect(sigRequestResult.status).toBe("ok");
    const sigRequest = sigRequestResult.data!;

    const tx     = TransactionBuilder.fromXDR(receivedXdr, TESTNET_PASSPHRASE);
    const txHash = tx.hash();
    const rawSig = SIGNER_KEYPAIR.sign(txHash);
    const sigHex = rawSig.toString("hex");

    const addResult = addSignature(sigRequest, sigHex, signerPublicKey);
    expect(addResult.status).toBe("ok");

    const completeResult = isComplete(sigRequest);
    expect(completeResult.status).toBe("ok");
    expect(completeResult.data).toBe(true);

    const statusResult = getSigningStatus(sigRequest);
    expect(statusResult.status).toBe("ok");
    expect(statusResult.data!.signed).toContain(signerPublicKey);
    expect(statusResult.data!.pending).toHaveLength(0);

    // ── Step 5: apply signature to envelope ──────────────────────────────
    const signedXdr = signXdr(receivedXdr, SIGNER_KEYPAIR);

    // ── Step 6: integrity check of signed XDR on the submitting machine ──
    const signedHashBefore = hashXdr(signedXdr);
    const transferredXdr   = String(signedXdr);
    expect(hashXdr(transferredXdr)).toBe(signedHashBefore);

    // ── Step 7: pre-submit validation ────────────────────────────────────
    const preSubmit = validateTransactionXdr(signedXdr, {
      networkPassphrase: TESTNET_PASSPHRASE,
    });
    expect(preSubmit.status).toBe("ok");
    expect(preSubmit.data.valid).toBe(true);

    // ── Step 8: submit (Horizon mocked) ───────────────────────────────────
    const submitted = await submitTransaction(
      "https://horizon-testnet.stellar.org",
      TESTNET_PASSPHRASE,
      signedXdr,
    );

    expect(submitted.status).toBe("ok");
    expect(submitted.data!.ledger).toBe(999);
  });

  it("signing request serializes and deserializes losslessly across machine boundary", () => {
    const unsignedXdr = buildUnsignedXdr();
    const signerKey   = SIGNER_KEYPAIR.publicKey();

    const created = createSigningRequest(unsignedXdr, [signerKey]);
    expect(created.status).toBe("ok");

    const tx     = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
    const rawSig = SIGNER_KEYPAIR.sign(tx.hash());
    addSignature(created.data!, rawSig.toString("hex"), signerKey);

    // Serialize (as if writing to a file for transfer)
    const json = serializeSigningRequest(created.data!);
    expect(typeof json).toBe("string");

    // Deserialize on the other side
    const revived = deserializeSigningRequest(json);
    expect(revived.status).toBe("ok");
    expect(revived.data!.xdr).toBe(unsignedXdr);
    expect(revived.data!.collectedSignatures[signerKey]).toBe(rawSig.toString("hex"));
  });

  it("two-of-two signing: both signatures required before threshold is met", () => {
    const unsignedXdr = buildUnsignedXdr();
    const signerA     = Keypair.random();
    const signerB     = Keypair.random();

    const request = createSigningRequest(unsignedXdr, [signerA.publicKey(), signerB.publicKey()], 2);
    expect(request.status).toBe("ok");
    const req = request.data!;

    // After one signature: not complete
    const tx     = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
    const txHash = tx.hash();
    addSignature(req, signerA.sign(txHash).toString("hex"), signerA.publicKey());

    expect(isComplete(req).data).toBe(false);

    // After second signature: complete
    addSignature(req, signerB.sign(txHash).toString("hex"), signerB.publicKey());

    expect(isComplete(req).data).toBe(true);
  });
});
