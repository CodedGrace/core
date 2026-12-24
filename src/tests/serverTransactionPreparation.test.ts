/**
 * Deterministic tests for the safe server transaction preparation API example (#379).
 *
 * Uses mocked SorokitClient providers — no live Horizon or RPC calls are made.
 */

import fs from "node:fs";
import path from "node:path";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { describe, it, expect, vi } from "vitest";
import { err, ok, SorokitErrorCode } from "../shared/response";
import { createMockClient } from "../testing/mockClient";
import {
  handlePreparePaymentRequest,
  validatePreparePaymentRequest,
  verifyUnsignedPayloadBeforeSigning,
} from "../../examples/server-tx-preparation/src/prepareTransactionApi";
import type {
  PrepareErrorBody,
  PreparedUnsignedTransactionResponse,
  SafeAuditEvent,
} from "../../examples/server-tx-preparation/src/prepareTransactionApi";

const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const MAINNET_PASSPHRASE = "Public Global Stellar Network ; July 2015";

function buildTestPaymentXdr(options: {
  sourcePublicKey: string;
  destination: string;
  amount: string;
  networkPassphrase?: string;
  maxTime?: number;
  signWith?: Keypair;
  asset?: Asset;
}): string {
  const account = new Account(options.sourcePublicKey, "100");
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: options.networkPassphrase ?? TESTNET_PASSPHRASE,
    ...(options.maxTime !== undefined
      ? { timebounds: { minTime: 0, maxTime: options.maxTime } }
      : {}),
  }).addOperation(
    Operation.payment({
      destination: options.destination,
      asset: options.asset ?? Asset.native(),
      amount: options.amount,
    }),
  );

  if (options.maxTime === undefined) {
    builder.setTimeout(30);
  }

  const tx = builder.build();
  if (options.signWith) {
    tx.sign(options.signWith);
  }
  return tx.toXDR();
}

describe("Server API safe transaction preparation example (#379)", () => {
  const sourceKeypair = Keypair.random();
  const destKeypair = Keypair.random();
  const issuerKeypair = Keypair.random();
  const sourcePublicKey = sourceKeypair.publicKey();
  const destination = destKeypair.publicKey();
  const issuerPublicKey = issuerKeypair.publicKey();

  it("validates fields, returns explicit unsigned payload with expiry context, and emits redacted audit metadata", async () => {
    const fixedNow = new Date("2026-06-01T12:00:00.000Z");
    const maxTime = Math.floor(fixedNow.getTime() / 1000) + 30;
    const unsignedXdr = buildTestPaymentXdr({
      sourcePublicKey,
      destination,
      amount: "25.5",
      maxTime,
    });

    const mockClient = createMockClient({
      overrides: {
        transaction: {
          buildPayment: vi.fn().mockResolvedValue(ok(unsignedXdr)),
        },
      },
    });

    const auditEvents: SafeAuditEvent[] = [];
    const response = await handlePreparePaymentRequest(
      {
        method: "POST",
        body: {
          sourcePublicKey,
          destination,
          amount: "25.5",
          memo: "order-123",
          memoType: "text",
        },
      },
      {
        network: "testnet",
        client: mockClient,
        now: () => fixedNow,
        onAudit: (ev) => auditEvents.push(ev),
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.headers["Cache-Control"]).toBe("no-store");

    const body = response.body as PreparedUnsignedTransactionResponse;
    expect(body.signed).toBe(false);
    expect(body.unsignedXdr).toBe(unsignedXdr);
    expect(body.network).toBe("testnet");
    expect(body.networkPassphrase).toBe(TESTNET_PASSPHRASE);
    expect(body.transactionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(body.expiry).toEqual({
      issuedAt: "2026-06-01T12:00:00.000Z",
      expiresAt: new Date(maxTime * 1000).toISOString(),
      timeoutSeconds: 30,
      minTime: "0",
      maxTime: String(maxTime),
    });
    expect(body.summary).toEqual({
      sourcePublicKey,
      destination,
      amount: "25.5",
      assetCode: "XLM",
      assetIssuer: null,
      feeStroops: BASE_FEE,
      sequence: "101",
      memoPresent: true,
    });
    expect(body.trustNotice).toMatch(/unsigned and untrusted/i);

    // Audit log contains only safe metadata — never memo values or secrets.
    expect(auditEvents).toHaveLength(1);
    expect(JSON.stringify(auditEvents[0])).not.toContain("order-123");
    expect(auditEvents[0]?.transactionHash).toBe(body.transactionHash);
  });

  it("rejects non-POST methods with 405 and Allow header", async () => {
    const res = await handlePreparePaymentRequest(
      { method: "GET", body: {} },
      { network: "testnet" },
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("POST");
  });

  it("rejects forbidden secret-bearing fields and secret seeds without echoing sensitive values", async () => {
    const leakedSecret = sourceKeypair.secret();
    const resWithField = await handlePreparePaymentRequest(
      {
        method: "POST",
        body: {
          sourcePublicKey,
          destination,
          amount: "10",
          secretKey: leakedSecret,
        },
      },
      { network: "testnet" },
    );

    expect(resWithField.statusCode).toBe(400);
    const body1 = resWithField.body as PrepareErrorBody;
    expect(body1.error.code).toBe(SorokitErrorCode.VALIDATION);
    expect(JSON.stringify(body1)).not.toContain(leakedSecret);

    const resWithSeedInSource = await handlePreparePaymentRequest(
      {
        method: "POST",
        body: {
          sourcePublicKey: leakedSecret,
          destination,
          amount: "10",
        },
      },
      { network: "testnet" },
    );
    expect(resWithSeedInSource.statusCode).toBe(400);
    expect(JSON.stringify(resWithSeedInSource.body)).not.toContain(leakedSecret);
  });

  it("enforces amount precision, server maxAmountStroops policy, and trustedIssuers policy", () => {
    const tooManyDecimals = validatePreparePaymentRequest({
      sourcePublicKey,
      destination,
      amount: "1.12345678",
    });
    expect(tooManyDecimals.status).toBe("error");

    const overCap = validatePreparePaymentRequest(
      { sourcePublicKey, destination, amount: "100" },
      { maxAmountStroops: 500_000_000n /* 50 XLM */ },
    );
    expect(overCap.status).toBe("error");

    const untrustedIssuer = validatePreparePaymentRequest(
      {
        sourcePublicKey,
        destination,
        amount: "10",
        assetCode: "USDC",
        assetIssuer: issuerPublicKey,
      },
      { trustedIssuers: [Keypair.random().publicKey()] },
    );
    expect(untrustedIssuer.status).toBe("error");

    const nativeWithIssuer = validatePreparePaymentRequest({
      sourcePublicKey,
      destination,
      amount: "10",
      assetCode: "XLM",
      assetIssuer: issuerPublicKey,
    });
    expect(nativeWithIssuer.status).toBe("error");
  });

  it("preserves original SDK errors and never returns a success-shaped fallback", async () => {
    const mockClient = createMockClient({
      overrides: {
        transaction: {
          buildPayment: vi
            .fn()
            .mockResolvedValue(
              err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "Source account not funded"),
            ),
        },
      },
    });

    const res = await handlePreparePaymentRequest(
      {
        method: "POST",
        body: { sourcePublicKey, destination, amount: "5" },
      },
      { network: "testnet", client: mockClient },
    );

    expect(res.statusCode).toBe(404);
    const body = res.body as PrepareErrorBody;
    expect(body.error.code).toBe(SorokitErrorCode.ACCOUNT_NOT_FOUND);
    expect(body.error.message).toContain("Source account not funded");
    expect("unsignedXdr" in body).toBe(false);
  });

  it("fails closed if the builder unexpectedly produces a pre-signed transaction or missing expiry", async () => {
    const signedXdr = buildTestPaymentXdr({
      sourcePublicKey,
      destination,
      amount: "10",
      maxTime: Math.floor(Date.now() / 1000) + 60,
      signWith: sourceKeypair,
    });

    const signedClient = createMockClient({
      overrides: {
        transaction: {
          buildPayment: vi.fn().mockResolvedValue(ok(signedXdr)),
        },
      },
    });

    const signedRes = await handlePreparePaymentRequest(
      { method: "POST", body: { sourcePublicKey, destination, amount: "10" } },
      { network: "testnet", client: signedClient },
    );
    expect(signedRes.statusCode).toBe(500);
    expect((signedRes.body as PrepareErrorBody).error.code).toBe(
      SorokitErrorCode.INVALID_TRANSACTION,
    );

    // Transaction with infinite/zero maxTime (no finite expiry)
    const unboundedXdr = buildTestPaymentXdr({
      sourcePublicKey,
      destination,
      amount: "10",
      maxTime: 0,
    });
    const unboundedClient = createMockClient({
      overrides: {
        transaction: {
          buildPayment: vi.fn().mockResolvedValue(ok(unboundedXdr)),
        },
      },
    });

    const unboundedRes = await handlePreparePaymentRequest(
      { method: "POST", body: { sourcePublicKey, destination, amount: "10" } },
      { network: "testnet", client: unboundedClient },
    );
    expect(unboundedRes.statusCode).toBe(500);
  });

  it("client verifier independently decodes unsignedXdr and rejects tampered, expired, or wrong-network payloads", async () => {
    const fixedNow = new Date("2026-06-01T12:00:00.000Z");
    const nowSec = Math.floor(fixedNow.getTime() / 1000);
    const maxTime = nowSec + 30;
    const xdr = buildTestPaymentXdr({
      sourcePublicKey,
      destination,
      amount: "15",
      maxTime,
    });

    const mockClient = createMockClient({
      overrides: {
        transaction: {
          buildPayment: vi.fn().mockResolvedValue(ok(xdr)),
        },
      },
    });

    const prepared = await handlePreparePaymentRequest(
      { method: "POST", body: { sourcePublicKey, destination, amount: "15" } },
      { network: "testnet", client: mockClient, now: () => fixedNow },
    );
    const payload = prepared.body as PreparedUnsignedTransactionResponse;

    // Valid verification passes.
    const verified = verifyUnsignedPayloadBeforeSigning(payload, {
      networkPassphrase: TESTNET_PASSPHRASE,
      sourcePublicKey,
      destination,
      amount: "15",
      nowEpochSeconds: nowSec + 5,
    });
    expect(verified.status).toBe("ok");

    // Expired payload is rejected.
    const expired = verifyUnsignedPayloadBeforeSigning(payload, {
      networkPassphrase: TESTNET_PASSPHRASE,
      sourcePublicKey,
      destination,
      amount: "15",
      nowEpochSeconds: maxTime + 1,
    });
    expect(expired.status).toBe("error");

    // Wrong network passphrase is rejected.
    const wrongNet = verifyUnsignedPayloadBeforeSigning(payload, {
      networkPassphrase: MAINNET_PASSPHRASE,
      sourcePublicKey,
      destination,
      amount: "15",
      nowEpochSeconds: nowSec,
    });
    expect(wrongNet.status).toBe("error");

    // Tampered destination (summary lies, XDR points elsewhere) is rejected.
    const tampered = verifyUnsignedPayloadBeforeSigning(payload, {
      networkPassphrase: TESTNET_PASSPHRASE,
      sourcePublicKey,
      destination: Keypair.random().publicKey(),
      amount: "15",
      nowEpochSeconds: nowSec,
    });
    expect(tampered.status).toBe("error");
  });

  it("documentation describes request validation, unsigned payload + expiry context, and server/client trust boundaries", () => {
    const docPath = path.resolve(
      __dirname,
      "../../docs/server-transaction-preparation.md",
    );
    const content = fs.readFileSync(docPath, "utf8");

    expect(content).toMatch(/Trust Boundaries/i);
    expect(content).toMatch(/unsignedXdr/);
    expect(content).toMatch(/expiresAt/);
    expect(content).toMatch(/Request Validation/i);
  });
});
