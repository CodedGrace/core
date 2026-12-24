/**
 * Sanitized shareable transaction diagnostic summary (#356).
 *
 * Produces a minimal, stripped-down summary of a transaction failure that is
 * safe to share with teammates. The summary:
 *   - Includes relevant error context, operation types, fee, and network.
 *   - Strips fields designated sensitive (signing keys, XDR payload, raw signatures).
 *   - Marks omitted fields explicitly so the recipient knows data was removed.
 *   - Serializes to a plain JSON string for clipboard or log sharing.
 *
 * The clipboard write helper degrades gracefully when the Clipboard API is
 * unavailable (e.g. in non-browser environments or secure-context restrictions)
 * and returns a typed error result instead of throwing.
 *
 * Network and runtime assumptions
 * - `buildTransactionDiagnosticSummary` is synchronous and works in any
 *   environment (Node, browser, edge).
 * - `copyDiagnosticSummaryToClipboard` requires the browser Clipboard API
 *   (`navigator.clipboard`). It returns `INTERNAL` when unavailable.
 * - Sensitive field detection is based on key name pattern matching, not
 *   content inspection. Callers should not embed secrets in non-sensitive keys.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { toMessage } from "../shared/errors";
import type { SorokitError } from "../shared/response";

// ─── Sensitive field detection ────────────────────────────────────────────────

const SENSITIVE_KEY_PATTERN =
  /(secret|seed|mnemonic|private|password|token|authorization|signature|sig|xdr|envelope)/i;

const OMITTED_PLACEHOLDER = "[omitted]";

/** Fields that are always stripped from the diagnostic output, regardless of nesting. */
const ALWAYS_STRIP: ReadonlySet<string> = new Set([
  "xdr",
  "envelope",
  "transactionXdr",
  "signatures",
  "sig",
  "privateKey",
  "secretKey",
  "seed",
  "mnemonic",
  "password",
  "token",
  "authorization",
]);

function isSensitiveKey(key: string): boolean {
  return ALWAYS_STRIP.has(key) || SENSITIVE_KEY_PATTERN.test(key);
}

function sanitizeValue(value: unknown, depth: number = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => sanitizeValue(v, depth + 1));
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      result[key] = isSensitiveKey(key) ? OMITTED_PLACEHOLDER : sanitizeValue(entry, depth + 1);
    }
    return result;
  }
  return String(value);
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** Minimal parsed operation descriptor included in the summary. */
export interface DiagnosticOperation {
  type: string;
  destination?: string;
  amount?: string;
}

/**
 * Sanitized diagnostic summary suitable for sharing with teammates.
 *
 * Sensitive fields (XDR, keys, signatures) are replaced with `"[omitted]"`.
 * Fields that were present but stripped are listed in `omittedFields` so the
 * recipient understands the summary is intentionally incomplete.
 */
export interface TransactionDiagnosticSummary {
  /** ISO-8601 timestamp when the summary was produced. */
  capturedAt: string;
  /** Network name ("mainnet", "testnet", "futurenet") or the passphrase when unrecognized. */
  network: string;
  /** Transaction fee in stroops. */
  fee: string | null;
  /** Number of operations in the transaction. */
  operationCount: number | null;
  /** Stripped operation descriptors — no source accounts or authorization entries. */
  operations: DiagnosticOperation[];
  /** Error code from the SDK result, when available. */
  errorCode: string | null;
  /** Error message from the SDK result, when available. */
  errorMessage: string | null;
  /** Error category from the SDK result, when available. */
  errorCategory: string | null;
  /** Sanitized error context — sensitive sub-keys replaced with "[omitted]". */
  errorContext: Record<string, unknown> | null;
  /** Explicit list of field names that were stripped from this summary. */
  omittedFields: string[];
  /**
   * Optional key-value pairs supplied by the caller — sanitized before inclusion.
   * Use for network URL, operation name, or other non-sensitive context.
   */
  extra: Record<string, unknown>;
}

/** Input for `buildTransactionDiagnosticSummary`. */
export interface DiagnosticSummaryInput {
  /**
   * The failed SDK result. When provided, error code, message, category, and
   * context are extracted from it.
   */
  error?: SorokitError | null;
  /**
   * Network passphrase used to identify the network. Recognized values map to
   * "mainnet", "testnet", or "futurenet"; others are included verbatim.
   */
  networkPassphrase?: string;
  /** Transaction fee in stroops as reported by the transaction builder. */
  fee?: string | number | null;
  /** Number of operations in the transaction. */
  operationCount?: number | null;
  /**
   * Minimal operation descriptors. Source accounts and authorization entries
   * are stripped; only `type`, `destination`, and `amount` are retained.
   */
  operations?: Array<{ type: string; destination?: string; amount?: string; [key: string]: unknown }>;
  /**
   * Optional additional context — sanitized before inclusion.
   * Do not include secrets, keys, or XDR here.
   */
  extra?: Record<string, unknown>;
}

// ─── Network name resolution ──────────────────────────────────────────────────

const KNOWN_PASSPHRASES: Record<string, string> = {
  "Public Global Stellar Network ; September 2015": "mainnet",
  "Test SDF Network ; September 2015": "testnet",
  "Test SDF Future Network ; October 2022": "futurenet",
};

function resolveNetworkName(passphrase: string | undefined): string {
  if (!passphrase) return "unknown";
  return KNOWN_PASSPHRASES[passphrase] ?? passphrase;
}

// ─── Summary builder ─────────────────────────────────────────────────────────

/**
 * Build a sanitized, shareable diagnostic summary from a transaction failure.
 *
 * The result is a plain object — call `JSON.stringify(summary, null, 2)` or
 * `serializeDiagnosticSummary(summary)` to get a shareable string.
 *
 * @example
 * const summary = buildTransactionDiagnosticSummary({
 *   error: result.error,
 *   networkPassphrase: "Test SDF Network ; September 2015",
 *   fee: "1000",
 *   operationCount: 1,
 *   operations: [{ type: "payment", destination: "GDST…", amount: "10" }],
 *   extra: { rpcUrl: "https://soroban-testnet.stellar.org" },
 * });
 */
export function buildTransactionDiagnosticSummary(
  input: DiagnosticSummaryInput,
): TransactionDiagnosticSummary {
  const omittedFields: string[] = [];

  // Extract error fields
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let errorCategory: string | null = null;
  let errorContext: Record<string, unknown> | null = null;

  if (input.error) {
    errorCode = input.error.code ?? null;
    errorMessage = input.error.message ?? null;
    errorCategory = input.error.category ?? null;

    if (input.error.context) {
      const rawContext = input.error.context as Record<string, unknown>;
      const sanitized: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(rawContext)) {
        if (isSensitiveKey(key)) {
          sanitized[key] = OMITTED_PLACEHOLDER;
          omittedFields.push(`error.context.${key}`);
        } else {
          sanitized[key] = sanitizeValue(value);
        }
      }
      errorContext = sanitized;
    }

    // Note stripped fields from the error object itself
    for (const field of ["cause", "recovery", "traceId", "recoveryAttempts"]) {
      if ((input.error as unknown as Record<string, unknown>)[field] !== undefined) {
        omittedFields.push(`error.${field}`);
      }
    }
  }

  // Strip sensitive fields from operations
  const operations: DiagnosticOperation[] = (input.operations ?? []).map((op) => {
    const stripped: DiagnosticOperation = { type: op.type };
    if (op.destination !== undefined) stripped.destination = op.destination;
    if (op.amount !== undefined) stripped.amount = op.amount;
    // Everything else (source, auth, etc.) is omitted
    const omitted = Object.keys(op).filter(
      (k) => k !== "type" && k !== "destination" && k !== "amount",
    );
    if (omitted.length > 0) omittedFields.push(`operations[].${omitted.join(", ")}`);
    return stripped;
  });

  // Sanitize extra context
  const sanitizedExtra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input.extra ?? {})) {
    if (isSensitiveKey(key)) {
      sanitizedExtra[key] = OMITTED_PLACEHOLDER;
      omittedFields.push(`extra.${key}`);
    } else {
      sanitizedExtra[key] = sanitizeValue(value);
    }
  }

  return {
    capturedAt: new Date().toISOString(),
    network: resolveNetworkName(input.networkPassphrase),
    fee: input.fee !== null && input.fee !== undefined ? String(input.fee) : null,
    operationCount: input.operationCount ?? null,
    operations,
    errorCode,
    errorMessage,
    errorCategory,
    errorContext,
    omittedFields: Array.from(new Set(omittedFields)),
    extra: sanitizedExtra,
  };
}

/**
 * Serialize a diagnostic summary to a formatted JSON string for sharing.
 */
export function serializeDiagnosticSummary(
  summary: TransactionDiagnosticSummary,
): string {
  return JSON.stringify(summary, null, 2);
}

/**
 * Copy a serialized diagnostic summary to the clipboard.
 *
 * Returns an error result when:
 * - The Clipboard API is unavailable (non-browser or missing secure context).
 * - The clipboard write is rejected by the browser.
 *
 * Never throws.
 *
 * @example
 * const copyResult = await copyDiagnosticSummaryToClipboard(summary);
 * if (copyResult.status === "error") {
 *   // Show the text in a <textarea> for manual copy instead.
 *   showFallbackCopy(serializeDiagnosticSummary(summary));
 * }
 */
export async function copyDiagnosticSummaryToClipboard(
  summary: TransactionDiagnosticSummary,
): Promise<SorokitResult<void>> {
  const text = serializeDiagnosticSummary(summary);

  const clipboard =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined;

  if (!clipboard || typeof clipboard.writeText !== "function") {
    return err(
      SorokitErrorCode.INTERNAL,
      "Clipboard API is not available in this environment. " +
        "Use serializeDiagnosticSummary() and copy the text manually.",
    );
  }

  try {
    await clipboard.writeText(text);
    return ok(undefined);
  } catch (cause) {
    return err(
      SorokitErrorCode.INTERNAL,
      `Clipboard write failed: ${toMessage(cause)}`,
      cause,
    );
  }
}
