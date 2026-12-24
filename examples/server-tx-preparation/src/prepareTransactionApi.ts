/**
 * Server API example for safe unsigned transaction preparation (#379).
 *
 * Prepares an unsigned Stellar payment transaction on the backend for a
 * separate client signer (wallet extension, hardware wallet, or external
 * signing service) WITHOUT exposing server signing keys or treating unsigned
 * client data as trusted.
 *
 * Trust boundaries:
 * - Server NEVER holds or requires the client's secret key and NEVER signs the
 *   prepared transaction.
 * - Server treats all incoming HTTP fields as untrusted input and validates
 *   them strictly before making any Horizon call.
 * - Client signer MUST independently decode `unsignedXdr` against the expected
 *   network passphrase, verify operations/amounts/expiry, and confirm
 *   `signatures.length === 0` before signing — never trust the JSON `summary`
 *   blindly.
 *
 * In your own application, replace `"../../../src"` with `"sorokit-core"`.
 */

import { FeeBumpTransaction, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  createSorokitClient,
  err,
  ok,
  SorokitErrorCode,
  validateAssetIssuer,
  validatePublicKey,
  validateStellarAddress,
} from "../../../src";
import type {
  MemoType,
  NetworkType,
  PaymentParams,
  SorokitClient,
  SorokitResult,
} from "../../../src";

// ─── Request / Response Contracts ─────────────────────────────────────────────

export interface PreparePaymentRequest {
  sourcePublicKey: string;
  destination: string;
  amount: string;
  assetCode?: string;
  assetIssuer?: string;
  memo?: string;
  memoType?: MemoType;
}

export interface HttpLikeRequest {
  method: string;
  body: unknown;
}

export interface TransactionExpiryContext {
  /** UTC ISO-8601 timestamp when the server prepared this payload. */
  issuedAt: string;
  /** UTC ISO-8601 timestamp derived from the transaction's `maxTime` bound. */
  expiresAt: string;
  /** Effective validity window in seconds from `issuedAt` to `expiresAt`. */
  timeoutSeconds: number;
  /** Unix epoch seconds string from transaction `timeBounds.minTime`. */
  minTime: string;
  /** Unix epoch seconds string from transaction `timeBounds.maxTime`. */
  maxTime: string;
}

export interface PreparedTransactionSummary {
  sourcePublicKey: string;
  destination: string;
  amount: string;
  assetCode: string;
  assetIssuer: string | null;
  feeStroops: string;
  sequence: string;
  memoPresent: boolean;
}

export interface PreparedUnsignedTransactionResponse {
  /** Explicitly indicates the payload is unsigned and must be verified & signed by the client. */
  signed: false;
  /** Base64-encoded unsigned Stellar TransactionEnvelope XDR. */
  unsignedXdr: string;
  /** Network identifier this transaction was built for. */
  network: NetworkType;
  /** Exact Stellar network passphrase binding the transaction hash. */
  networkPassphrase: string;
  /** Hex-encoded SHA-256 transaction hash for cross-checking before signing. */
  transactionHash: string;
  /** Explicit expiry context derived from the envelope's timebounds. */
  expiry: TransactionExpiryContext;
  /** Informational summary — clients MUST decode `unsignedXdr` directly before signing. */
  summary: PreparedTransactionSummary;
  /** Explicit reminder of the server/client trust boundary. */
  trustNotice: string;
}

export interface PrepareErrorBody {
  error: {
    code: string;
    message: string;
    category?: string;
    retryable?: boolean;
  };
}

export interface HttpLikeResponse<T = PreparedUnsignedTransactionResponse | PrepareErrorBody> {
  statusCode: number;
  headers: Record<string, string>;
  body: T;
}

export interface SafeAuditEvent {
  action: "prepare_payment";
  outcome: "ok" | "error";
  network: NetworkType;
  statusCode: number;
  errorCode?: string;
  transactionHash?: string;
}

export interface PrepareTransactionApiConfig {
  /** Target Stellar network ("testnet" | "mainnet" | "futurenet"). Required and explicit. */
  network: NetworkType;
  /** Optional Horizon endpoint override. */
  horizonUrl?: string;
  /** Optional Soroban RPC endpoint override. */
  rpcUrl?: string;
  /** Optional network passphrase override. */
  networkPassphrase?: string;
  /** Optional allowlist of trusted non-native asset issuers. */
  trustedIssuers?: string[];
  /** Optional upper limit per prepared payment in stroops (1 XLM = 10_000_000 stroops). */
  maxAmountStroops?: bigint;
  /** Optional per-call Horizon timeout override in milliseconds. */
  timeoutMs?: number;
  /** Optional pre-configured SorokitClient (recommended for deterministic tests or container reuse). */
  client?: SorokitClient;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
  /** Optional structured audit hook receiving only redacted non-sensitive metadata. */
  onAudit?: (event: SafeAuditEvent) => void;
}

// ─── Constants & Validation Helpers ───────────────────────────────────────────

const FORBIDDEN_SECRET_KEYS = new Set([
  "secret",
  "secretkey",
  "signingsecret",
  "signingsecretkey",
  "privatekey",
  "seed",
  "mnemonic",
  "passphrase",
  "authorization",
]);

const VALID_MEMO_TYPES = new Set<MemoType>(["text", "id", "hash", "return"]);
const MAX_STELLAR_DECIMALS = 7;
const STROOPS_PER_UNIT = 10_000_000n;
const MAX_INT64_STROOPS = 9_223_372_036_854_775_807n;

const TRUST_NOTICE =
  "This transaction is unsigned and untrusted. Decode unsignedXdr independently against your expected networkPassphrase, verify every operation, destination, amount, fee, and expiry bound, and confirm zero existing signatures before signing.";

function looksLikeSecretSeed(value: unknown): boolean {
  return typeof value === "string" && /^S[A-Z2-7]{20,}$/.test(value.trim());
}

function parseAmountToStroops(raw: unknown): SorokitResult<{ normalized: string; stroops: bigint }> {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      'amount must be a positive decimal string (e.g. "10" or "0.5").',
    );
  }
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return err(
      SorokitErrorCode.VALIDATION,
      "amount must be a plain positive decimal number string without exponent notation.",
    );
  }
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx !== -1 && trimmed.length - dotIdx - 1 > MAX_STELLAR_DECIMALS) {
    return err(
      SorokitErrorCode.VALIDATION,
      `amount exceeds Stellar maximum precision of ${MAX_STELLAR_DECIMALS} decimal places.`,
    );
  }
  const parts = trimmed.split(".");
  const whole = parts[0] ?? "0";
  const frac = (parts[1] ?? "").padEnd(MAX_STELLAR_DECIMALS, "0").slice(0, MAX_STELLAR_DECIMALS);
  const stroops = BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac);
  if (stroops <= 0n) {
    return err(SorokitErrorCode.VALIDATION, "amount must be greater than zero.");
  }
  if (stroops > MAX_INT64_STROOPS) {
    return err(
      SorokitErrorCode.VALIDATION,
      "amount exceeds the maximum representable Stellar amount.",
    );
  }
  return ok({ normalized: trimmed, stroops });
}

function validateAssetCodeFormat(code: string): SorokitResult<string> {
  if (code.length < 1 || code.length > 12 || !/^[A-Za-z0-9]+$/.test(code)) {
    return err(
      SorokitErrorCode.VALIDATION,
      "assetCode must be 1 to 12 alphanumeric characters.",
    );
  }
  return ok(code);
}

/**
 * Strictly validate an untrusted incoming prepare-payment request body.
 * Never echoes secret-like values in error messages.
 */
export function validatePreparePaymentRequest(
  rawBody: unknown,
  config: Pick<PrepareTransactionApiConfig, "maxAmountStroops" | "trustedIssuers"> = {},
): SorokitResult<PreparePaymentRequest> {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return err(
      SorokitErrorCode.VALIDATION,
      "Request body must be a JSON object.",
    );
  }

  const record = rawBody as Record<string, unknown>;

  // Reject any request that attempts to transmit secret material to this preparation endpoint.
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase().replace(/[-_]/g, ""))) {
      return err(
        SorokitErrorCode.VALIDATION,
        `Forbidden secret-bearing field "${key}" rejected. Never send secret keys or seeds to a transaction preparation endpoint.`,
      );
    }
  }

  for (const field of ["sourcePublicKey", "destination", "assetIssuer"] as const) {
    if (looksLikeSecretSeed(record[field])) {
      return err(
        SorokitErrorCode.INVALID_ADDRESS,
        `${field} appears to be a Stellar secret seed (S...). Provide a G-prefixed public key only.`,
      );
    }
  }

  if (typeof record["sourcePublicKey"] !== "string") {
    return err(
      SorokitErrorCode.INVALID_ADDRESS,
      "sourcePublicKey is required and must be a valid Stellar public key.",
    );
  }
  const sourceCheck = validatePublicKey(record["sourcePublicKey"]);
  if (sourceCheck.status === "error") return sourceCheck;

  if (typeof record["destination"] !== "string") {
    return err(
      SorokitErrorCode.INVALID_ADDRESS,
      "destination is required and must be a valid Stellar address.",
    );
  }
  const destCheck = validateStellarAddress(record["destination"]);
  if (destCheck.status === "error") return destCheck;

  const amountCheck = parseAmountToStroops(record["amount"]);
  if (amountCheck.status === "error") return amountCheck;

  if (
    config.maxAmountStroops !== undefined &&
    amountCheck.data.stroops > config.maxAmountStroops
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      `Requested amount exceeds server policy limit of ${config.maxAmountStroops.toString()} stroops.`,
    );
  }

  const rawAssetCode = record["assetCode"];
  const rawAssetIssuer = record["assetIssuer"];
  let assetCode: string | undefined;
  let assetIssuer: string | undefined;

  if (rawAssetCode !== undefined) {
    if (typeof rawAssetCode !== "string") {
      return err(SorokitErrorCode.VALIDATION, "assetCode must be a string when provided.");
    }
    const codeCheck = validateAssetCodeFormat(rawAssetCode.trim());
    if (codeCheck.status === "error") return codeCheck;
    assetCode = codeCheck.data;
  }

  const isNative = !assetCode || assetCode.toUpperCase() === "XLM";
  if (isNative) {
    if (rawAssetIssuer !== undefined && rawAssetIssuer !== null && rawAssetIssuer !== "") {
      return err(
        SorokitErrorCode.VALIDATION,
        "assetIssuer must not be provided for native XLM payments.",
      );
    }
  } else {
    if (typeof rawAssetIssuer !== "string" || rawAssetIssuer.trim().length === 0) {
      return err(
        SorokitErrorCode.VALIDATION,
        `assetIssuer is required for non-native asset "${assetCode}".`,
      );
    }
    const issuerCheck = validateAssetIssuer(rawAssetIssuer.trim());
    if (issuerCheck.status === "error") return issuerCheck;
    assetIssuer = issuerCheck.data;

    if (
      config.trustedIssuers &&
      config.trustedIssuers.length > 0 &&
      !config.trustedIssuers.includes(assetIssuer)
    ) {
      return err(
        SorokitErrorCode.VALIDATION,
        `assetIssuer "${assetIssuer}" is not in the server's trustedIssuers policy.`,
      );
    }
  }

  const rawMemo = record["memo"];
  const rawMemoType = record["memoType"];
  let memo: string | undefined;
  let memoType: MemoType | undefined;

  if (rawMemo !== undefined) {
    if (typeof rawMemo !== "string" || rawMemo.trim().length === 0) {
      return err(
        SorokitErrorCode.VALIDATION,
        "memo must be a non-empty string when provided.",
      );
    }
    memo = rawMemo;
  }

  if (rawMemoType !== undefined) {
    if (typeof rawMemoType !== "string" || !VALID_MEMO_TYPES.has(rawMemoType as MemoType)) {
      return err(
        SorokitErrorCode.VALIDATION,
        'memoType must be one of "text", "id", "hash", or "return".',
      );
    }
    memoType = rawMemoType as MemoType;
  }

  return ok({
    sourcePublicKey: sourceCheck.data,
    destination: destCheck.data,
    amount: amountCheck.data.normalized,
    ...(assetCode !== undefined ? { assetCode } : {}),
    ...(assetIssuer !== undefined ? { assetIssuer } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(memoType !== undefined ? { memoType } : {}),
  });
}

function mapErrorCodeToHttpStatus(code: SorokitErrorCode): number {
  switch (code) {
    case SorokitErrorCode.VALIDATION:
    case SorokitErrorCode.INVALID_ADDRESS:
    case SorokitErrorCode.INVALID_CONFIG:
    case SorokitErrorCode.INVALID_NETWORK:
    case SorokitErrorCode.XDR_INVALID:
      return 400;
    case SorokitErrorCode.ACCOUNT_NOT_FOUND:
      return 404;
    case SorokitErrorCode.RATE_LIMITED:
      return 429;
    case SorokitErrorCode.OPERATION_TIMEOUT:
      return 504;
    default:
      return 502;
  }
}

function jsonResponse<T>(
  statusCode: number,
  body: T,
  extraHeaders: Record<string, string> = {},
): HttpLikeResponse<T> {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
    body,
  };
}

/**
 * Framework-agnostic server API handler for safe unsigned payment preparation.
 *
 * Validates untrusted request fields, builds an unsigned transaction via
 * `SorokitClient`, verifies the resulting XDR has zero signatures and finite
 * expiry timebounds, and returns the unsigned payload with explicit expiry and
 * trust-boundary metadata.
 */
export async function handlePreparePaymentRequest(
  request: HttpLikeRequest,
  config: PrepareTransactionApiConfig,
): Promise<HttpLikeResponse> {
  const audit = (event: Omit<SafeAuditEvent, "action" | "network">): void => {
    config.onAudit?.({
      action: "prepare_payment",
      network: config.network,
      ...event,
    });
  };

  if (request.method.toUpperCase() !== "POST") {
    audit({ outcome: "error", statusCode: 405, errorCode: "METHOD_NOT_ALLOWED" });
    return jsonResponse<PrepareErrorBody>(
      405,
      {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Only POST is supported for transaction preparation.",
        },
      },
      { Allow: "POST" },
    );
  }

  const validated = validatePreparePaymentRequest(request.body, {
    ...(config.maxAmountStroops !== undefined
      ? { maxAmountStroops: config.maxAmountStroops }
      : {}),
    ...(config.trustedIssuers !== undefined
      ? { trustedIssuers: config.trustedIssuers }
      : {}),
  });

  if (validated.status === "error") {
    const statusCode = mapErrorCodeToHttpStatus(validated.error.code);
    audit({
      outcome: "error",
      statusCode,
      errorCode: validated.error.code,
    });
    return jsonResponse<PrepareErrorBody>(statusCode, {
      error: {
        code: validated.error.code,
        message: validated.error.message,
        category: validated.error.category,
        ...(validated.error.recovery !== undefined
          ? { retryable: validated.error.recovery.retryable }
          : {}),
      },
    });
  }

  let client: SorokitClient;
  if (config.client) {
    client = config.client;
  } else {
    const created = createSorokitClient({
      network: config.network,
      ...(config.horizonUrl !== undefined ? { horizonUrl: config.horizonUrl } : {}),
      ...(config.rpcUrl !== undefined ? { rpcUrl: config.rpcUrl } : {}),
      ...(config.networkPassphrase !== undefined
        ? { networkPassphrase: config.networkPassphrase }
        : {}),
      ...(config.trustedIssuers !== undefined
        ? { trustedIssuers: config.trustedIssuers }
        : {}),
    });
    if (created.status === "error") {
      audit({
        outcome: "error",
        statusCode: 500,
        errorCode: created.error.code,
      });
      return jsonResponse<PrepareErrorBody>(500, {
        error: {
          code: created.error.code,
          message: created.error.message,
          category: created.error.category,
        },
      });
    }
    client = created.data;
  }

  const input = validated.data;
  const paymentParams: PaymentParams = {
    destination: input.destination,
    amount: input.amount,
    ...(input.assetCode !== undefined ? { assetCode: input.assetCode } : {}),
    ...(input.assetIssuer !== undefined ? { assetIssuer: input.assetIssuer } : {}),
    ...(input.memo !== undefined ? { memo: input.memo } : {}),
    ...(input.memoType !== undefined ? { memoType: input.memoType } : {}),
  };

  const built = await client.transaction.buildPayment(
    input.sourcePublicKey,
    paymentParams,
    config.timeoutMs,
  );

  if (built.status === "error") {
    const statusCode = mapErrorCodeToHttpStatus(built.error.code);
    audit({
      outcome: "error",
      statusCode,
      errorCode: built.error.code,
    });
    return jsonResponse<PrepareErrorBody>(statusCode, {
      error: {
        code: built.error.code,
        message: built.error.message,
        category: built.error.category,
        ...(built.error.recovery !== undefined
          ? { retryable: built.error.recovery.retryable }
          : {}),
      },
    });
  }

  const networkPassphrase = client.networkConfig.networkPassphrase;
  const unsignedXdr = built.data;

  // Fail-closed post-build verification: ensure the payload is a valid, unsigned
  // Transaction with an explicit finite expiry bound before returning it.
  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase);
  } catch {
    audit({
      outcome: "error",
      statusCode: 502,
      errorCode: SorokitErrorCode.XDR_INVALID,
    });
    return jsonResponse<PrepareErrorBody>(502, {
      error: {
        code: SorokitErrorCode.XDR_INVALID,
        message: "Prepared transaction XDR could not be decoded for verification.",
      },
    });
  }

  if (!(parsed instanceof Transaction)) {
    audit({
      outcome: "error",
      statusCode: 502,
      errorCode: SorokitErrorCode.INVALID_TRANSACTION,
    });
    return jsonResponse<PrepareErrorBody>(502, {
      error: {
        code: SorokitErrorCode.INVALID_TRANSACTION,
        message: "Expected a standard unsigned Transaction envelope.",
      },
    });
  }

  if (parsed.signatures.length !== 0) {
    audit({
      outcome: "error",
      statusCode: 500,
      errorCode: SorokitErrorCode.INVALID_TRANSACTION,
    });
    return jsonResponse<PrepareErrorBody>(500, {
      error: {
        code: SorokitErrorCode.INVALID_TRANSACTION,
        message:
          "Refusing to return a pre-signed envelope from the unsigned preparation endpoint.",
      },
    });
  }

  const maxTimeStr = parsed.timeBounds?.maxTime;
  const minTimeStr = parsed.timeBounds?.minTime ?? "0";
  const maxTimeSec = maxTimeStr !== undefined ? Number(maxTimeStr) : 0;
  if (!Number.isFinite(maxTimeSec) || maxTimeSec <= 0) {
    audit({
      outcome: "error",
      statusCode: 500,
      errorCode: SorokitErrorCode.INVALID_TRANSACTION,
    });
    return jsonResponse<PrepareErrorBody>(500, {
      error: {
        code: SorokitErrorCode.INVALID_TRANSACTION,
        message:
          "Prepared transaction is missing a finite maxTime expiry bound.",
      },
    });
  }

  const nowDate = (config.now ?? (() => new Date()))();
  const expiresAtDate = new Date(maxTimeSec * 1000);
  const timeoutSeconds = Math.max(
    0,
    Math.round((expiresAtDate.getTime() - nowDate.getTime()) / 1000),
  );
  const transactionHash = parsed.hash().toString("hex");
  const normalizedAssetCode =
    !input.assetCode || input.assetCode.toUpperCase() === "XLM"
      ? "XLM"
      : input.assetCode;

  const responseBody: PreparedUnsignedTransactionResponse = {
    signed: false,
    unsignedXdr,
    network: config.network,
    networkPassphrase,
    transactionHash,
    expiry: {
      issuedAt: nowDate.toISOString(),
      expiresAt: expiresAtDate.toISOString(),
      timeoutSeconds,
      minTime: minTimeStr,
      maxTime: maxTimeStr!,
    },
    summary: {
      sourcePublicKey: input.sourcePublicKey,
      destination: input.destination,
      amount: input.amount,
      assetCode: normalizedAssetCode,
      assetIssuer: input.assetIssuer ?? null,
      feeStroops: String(parsed.fee),
      sequence: String(parsed.sequence),
      memoPresent: input.memo !== undefined,
    },
    trustNotice: TRUST_NOTICE,
  };

  audit({
    outcome: "ok",
    statusCode: 200,
    transactionHash,
  });

  return jsonResponse(200, responseBody);
}

// ─── Client-Side Trust Boundary Verification Helper ───────────────────────────

export interface ExpectedPaymentTerms {
  networkPassphrase: string;
  sourcePublicKey: string;
  destination: string;
  amount: string;
  assetCode?: string;
  assetIssuer?: string | null;
  /** Optional clock override (Unix epoch seconds) for deterministic expiry checks. */
  nowEpochSeconds?: number;
}

/**
 * Reference client-side verifier illustrating how a separate signer validates
 * an untrusted server-prepared payload BEFORE prompting the user to sign.
 *
 * Independently decodes `unsignedXdr` rather than trusting `payload.summary`.
 */
export function verifyUnsignedPayloadBeforeSigning(
  payload: PreparedUnsignedTransactionResponse,
  expected: ExpectedPaymentTerms,
): SorokitResult<{ transactionHash: string; feeStroops: string; expiresAt: string }> {
  if (payload.signed !== false) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Expected payload.signed to be false.",
    );
  }
  if (payload.networkPassphrase !== expected.networkPassphrase) {
    return err(
      SorokitErrorCode.INVALID_NETWORK,
      "Server response networkPassphrase does not match expected network.",
    );
  }

  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(
      payload.unsignedXdr,
      expected.networkPassphrase,
    );
  } catch (cause) {
    return err(
      SorokitErrorCode.XDR_INVALID,
      "Failed to decode unsignedXdr against expected networkPassphrase.",
      cause,
    );
  }

  if (!(parsed instanceof Transaction)) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Expected a standard Transaction, not a FeeBumpTransaction.",
    );
  }
  if (parsed.signatures.length !== 0) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Refusing to sign a transaction that already contains signatures.",
    );
  }

  const decodedHash = parsed.hash().toString("hex");
  if (decodedHash !== payload.transactionHash) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Decoded transaction hash does not match payload.transactionHash.",
    );
  }

  const maxTimeSec = Number(parsed.timeBounds?.maxTime ?? "0");
  const nowSec = expected.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(maxTimeSec) || maxTimeSec <= nowSec) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Prepared transaction has already expired or has no finite expiry bound.",
    );
  }

  if (parsed.source !== expected.sourcePublicKey) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Decoded source account does not match expected sourcePublicKey.",
    );
  }

  if (parsed.operations.length !== 1) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      `Expected exactly 1 payment operation, found ${parsed.operations.length}.`,
    );
  }

  const op = parsed.operations[0];
  if (!op || op.type !== "payment") {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      `Expected payment operation, found "${op?.type ?? "none"}".`,
    );
  }

  if (op.destination !== expected.destination) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Decoded payment destination does not match expected destination.",
    );
  }

  // Compare amounts using exact fixed-point stroop integers.
  const decodedAmt = parseAmountToStroops(op.amount);
  const expectedAmt = parseAmountToStroops(expected.amount);
  if (
    decodedAmt.status === "error" ||
    expectedAmt.status === "error" ||
    decodedAmt.data.stroops !== expectedAmt.data.stroops
  ) {
    return err(
      SorokitErrorCode.INVALID_TRANSACTION,
      "Decoded payment amount does not match expected amount.",
    );
  }

  const expectedCode = (expected.assetCode ?? "XLM").toUpperCase();
  if (expectedCode === "XLM") {
    if (!op.asset.isNative()) {
      return err(
        SorokitErrorCode.INVALID_TRANSACTION,
        "Decoded asset is not native XLM as expected.",
      );
    }
  } else {
    if (
      op.asset.isNative() ||
      op.asset.getCode() !== expected.assetCode ||
      op.asset.getIssuer() !== (expected.assetIssuer ?? null)
    ) {
      return err(
        SorokitErrorCode.INVALID_TRANSACTION,
        "Decoded payment asset code or issuer does not match expected asset.",
      );
    }
  }

  return ok({
    transactionHash: decodedHash,
    feeStroops: String(parsed.fee),
    expiresAt: new Date(maxTimeSec * 1000).toISOString(),
  });
}
