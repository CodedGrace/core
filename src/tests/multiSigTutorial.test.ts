/**
 * Tests for the multi-signature integration tutorial (docs/multisig-tutorial.md).
 *
 * Covers threshold tracking and the partial-failure paths described in the tutorial.
 * No network calls are made — signing is mocked with a deterministic stub.
 */
import {
  Account,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  buildMultiSigEnvelope,
  collectSignature,
  validateMultiSigThreshold,
} from "../transaction/multiSig";
import type { SorokitResult } from "../shared/response";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

// Deterministic keypairs — seed bytes 0x01 / 0x02 — never use in production.
const ALICE = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x01));
const BOB   = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x02));
const CAROL = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x03));

function buildUnsignedXdr(): string {
  const source = new Account(ALICE.publicKey(), "1");
  return new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(0)
    .build()
    .toXDR();
}

/** Signing stub — appends a deterministic suffix rather than a real signature. */
function mockSign(keypair: Keypair) {
  return async (xdr: string, _pub: string): Promise<SorokitResult<string>> => ({
    status: "ok",
    data: `${xdr}:signed-by-${keypair.publicKey().slice(0, 8)}`,
  });
}

describe("multisig tutorial — threshold and partial-failure", () => {
  const unsignedXdr = buildUnsignedXdr();

  it("threshold is not met when only one of two required signers has signed", async () => {
    const env = buildMultiSigEnvelope(unsignedXdr, NETWORK_PASSPHRASE, {
      signers: [
        { publicKey: ALICE.publicKey(), weight: 1 },
        { publicKey: BOB.publicKey(),   weight: 1 },
      ],
      threshold: 2,
    });
    expect(env.status).toBe("ok");

    const step1 = await collectSignature(env.data!, ALICE.publicKey(), mockSign(ALICE));
    expect(step1.status).toBe("ok");
    expect(step1.data!.collectedWeight).toBe(1);
    expect(step1.data!.thresholdMet).toBe(false);

    const validated = validateMultiSigThreshold(step1.data!);
    expect(validated.status).toBe("error");
    expect(validated.error!.message).toContain("threshold not met");
    expect(validated.error!.message).toContain("1 more weight");
  });

  it("threshold is met after both signers have signed", async () => {
    const env = buildMultiSigEnvelope(unsignedXdr, NETWORK_PASSPHRASE, {
      signers: [
        { publicKey: ALICE.publicKey(), weight: 1 },
        { publicKey: BOB.publicKey(),   weight: 1 },
      ],
      threshold: 2,
    });
    expect(env.status).toBe("ok");

    const step1 = await collectSignature(env.data!, ALICE.publicKey(), mockSign(ALICE));
    expect(step1.status).toBe("ok");

    const step2 = await collectSignature(step1.data!, BOB.publicKey(), mockSign(BOB));
    expect(step2.status).toBe("ok");
    expect(step2.data!.collectedWeight).toBe(2);
    expect(step2.data!.thresholdMet).toBe(true);

    const validated = validateMultiSigThreshold(step2.data!);
    expect(validated.status).toBe("ok");
    expect(typeof validated.data).toBe("string");
  });

  it("collectSignature returns an error when the signer is not in the declared list", async () => {
    const env = buildMultiSigEnvelope(unsignedXdr, NETWORK_PASSPHRASE, {
      signers: [{ publicKey: ALICE.publicKey(), weight: 1 }],
      threshold: 1,
    });
    expect(env.status).toBe("ok");

    // CAROL is not in the signers list.
    const result = await collectSignature(env.data!, CAROL.publicKey(), mockSign(CAROL));
    expect(result.status).toBe("error");
    expect(result.error!.message).toContain("not declared in this envelope");
  });

  it("collectSignature returns an error when the same signer tries to sign twice", async () => {
    const env = buildMultiSigEnvelope(unsignedXdr, NETWORK_PASSPHRASE, {
      signers: [
        { publicKey: ALICE.publicKey(), weight: 1 },
        { publicKey: BOB.publicKey(),   weight: 1 },
      ],
      threshold: 2,
    });
    expect(env.status).toBe("ok");

    const step1 = await collectSignature(env.data!, ALICE.publicKey(), mockSign(ALICE));
    expect(step1.status).toBe("ok");

    // ALICE attempts to sign again.
    const duplicate = await collectSignature(step1.data!, ALICE.publicKey(), mockSign(ALICE));
    expect(duplicate.status).toBe("error");
    expect(duplicate.error!.message).toContain("already signed this envelope");
  });
});
