/**
 * Normalized Soroban error identifiers across RPC providers (#374).
 *
 * Providers describe equivalent Soroban failures with different message text,
 * which makes consumer-side `switch`/`includes` handling brittle. This module
 * assigns every observed failure a *stable identifier* drawn from a closed set,
 * while retaining the original provider payload so nothing is discarded.
 *
 * Classification precedence (most authoritative first):
 *
 *  1. HTTP transport status (e.g. `429`) and JSON-RPC provider `error.code`.
 *  2. stellar-sdk `HostError#codes()` output and structured `code`/`errorCode`
 *     fields — including the bundled factory/router contract error maps.
 *  3. Message text, marked as low-confidence evidence. A match derived from
 *     message text alone is reported with `messageTextOnly: true` and is never
 *     presented as authoritative proof; callers must keep branching on
 *     `identifier` plus `matched`, not on substring presence.
 *
 * Unknown failures keep their original payload and resolve to
 * `"UNKNOWN"` rather than being forced into a success-shaped or guessed
 * identifier.
 */

import { SorokitErrorCode } from "../shared/response";
import type { SorokitError } from "../shared/response";

import {
  DEFAULT_CONTRACT_ERROR_MAP,
  FACTORY_CONTRACT_ERRORS,
  ROUTER_CONTRACT_ERRORS,
  decodeContractError,
} from "./contractErrors";

import type { DecodedContractError } from "./contractErrors";

/** Closed set of stable identifiers for observed Soroban failures. */
export type SorobanErrorIdentifier =
  | "SOROBAN_RATE_LIMITED"
  | "SOROBAN_INVALID_AUTH"
  | "SOROBAN_INSUFFICIENT_FEE"
  | "SOROBAN_RESOURCE_LIMIT_EXCEEDED"
  | "SOROBAN_XDR_INVALID"
  | "SOROBAN_SIMULATION_FAILED"
  | "SOROBAN_CONTRACT_ERROR"
  | "SOROBAN_UNKNOWN";

/** Every identifier the normalizer can report, in a stable order. */
export const SOROBAN_ERROR_IDENTIFIERS: readonly SorobanErrorIdentifier[] = [
  "SOROBAN_RATE_LIMITED",
  "SOROBAN_INVALID_AUTH",
  "SOROBAN_INSUFFICIENT_FEE",
  "SOROBAN_RESOURCE_LIMIT_EXCEEDED",
  "SOROBAN_XDR_INVALID",
  "SOROBAN_SIMULATION_FAILED",
  "SOROBAN_CONTRACT_ERROR",
  "SOROBAN_UNKNOWN",
];

/** Identifier used when no known mapping applies. */
export const UNKNOWN_SOROBAN_ERROR_IDENTIFIER: SorobanErrorIdentifier =
  "SOROBAN_UNKNOWN";

/** Identifier used for a decoded contract-level error code. */
export const CONTRACT_ERROR_IDENTIFIER: SorobanErrorIdentifier =
  "SOROBAN_CONTRACT_ERROR";

/** Where a piece of classification evidence came from. */
export type SorobanErrorEvidenceKind =
  | "http-status"
  | "provider-code"
  | "host-error-code"
  | "error-field"
  | "message-text";

/** One classification signal that was actually observed. */
export interface SorobanErrorEvidence {
  /** Origin of the signal. */
  kind: SorobanErrorEvidenceKind;
  /** Raw signal value as a string, never a secret-bearing payload. */
  value: string;
}

/** Original provider data retained verbatim for downstream diagnostics. */
export interface SorobanErrorProviderData {
  /** HTTP status when the failure carried one. */
  status?: number;
  /** Provider/JSON-RPC error code when present. */
  code?: string;
  /** Provider message when present. */
  message?: string;
}

/** Result of normalizing an arbitrary Soroban failure. */
export interface NormalizedSorobanError {
  /** Stable identifier; `SOROBAN_UNKNOWN` when nothing known matched. */
  identifier: SorobanErrorIdentifier;
  /** `true` only when a known identifier was resolved. */
  matched: boolean;
  /**
   * `true` when the identifier was derived from message text alone. Such a
   * match is a hint, not proof — keep the original payload for confirmation.
   */
  messageTextOnly: boolean;
  /** Every observed signal, in precedence order. */
  evidence: SorobanErrorEvidence[];
  /** Soroban error code that maps 1:1 onto the identifier. */
  sorokitCode: SorokitErrorCode;
  /** Original provider data, preserved untouched. */
  provider: SorobanErrorProviderData;
  /** The original failure value, preserved untouched. */
  raw: unknown;
}

/** JSON-RPC / transport codes that identify a failure without message text. */
const PROVIDER_CODE_IDENTIFIER: Record<string, SorobanErrorIdentifier> = {
  "-32700": "SOROBAN_XDR_INVALID", // parse error: unparsable request/XDR
  "-32600": "SOROBAN_XDR_INVALID", // invalid request payload
  "-32601": "SOROBAN_UNKNOWN", // method not found — provider capability gap
  "-32602": "SOROBAN_XDR_INVALID", // invalid params (malformed arguments/XDR)
  "-32603": "SOROBAN_UNKNOWN", // internal error — provider-specific
  "429": "SOROBAN_RATE_LIMITED",
  "RATE_LIMITED": "SOROBAN_RATE_LIMITED",
  "ERR_RATE_LIMIT": "SOROBAN_RATE_LIMITED",
  "TOO_MANY_REQUESTS": "SOROBAN_RATE_LIMITED",
  "INSUFFICIENT_FEE": "SOROBAN_INSUFFICIENT_FEE",
  "fee_insufficient": "SOROBAN_INSUFFICIENT_FEE",
  "ERR_EXCEEDED_ENTRY_LIMIT": "SOROBAN_RESOURCE_LIMIT_EXCEEDED",
  "RESOURCE_EXHAUSTED": "SOROBAN_RESOURCE_LIMIT_EXCEEDED",
  "ERR_AUTH": "SOROBAN_INVALID_AUTH",
  "UNAUTHORIZED": "SOROBAN_INVALID_AUTH",
  "tx_malformed": "SOROBAN_XDR_INVALID",
  "xdr_invalid": "SOROBAN_XDR_INVALID",
};

/** HTTP transport statuses that identify a failure without message text. */
const HTTP_STATUS_IDENTIFIER: Record<number, SorobanErrorIdentifier> = {
  400: "SOROBAN_XDR_INVALID",
  401: "SOROBAN_INVALID_AUTH",
  402: "SOROBAN_INSUFFICIENT_FEE",
  413: "SOROBAN_RESOURCE_LIMIT_EXCEEDED",
  429: "SOROBAN_RATE_LIMITED",
  503: "SOROBAN_UNKNOWN",
  504: "SOROBAN_UNKNOWN",
};

const IDENTIFIER_TO_SOROKIT_CODE: Record<
  SorobanErrorIdentifier,
  SorokitErrorCode
> = {
  SOROBAN_RATE_LIMITED: SorokitErrorCode.RATE_LIMITED,
  SOROBAN_INVALID_AUTH: SorokitErrorCode.INVALID_AUTH,
  SOROBAN_INSUFFICIENT_FEE: SorokitErrorCode.INSUFFICIENT_FEE,
  SOROBAN_RESOURCE_LIMIT_EXCEEDED: SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED,
  SOROBAN_XDR_INVALID: SorokitErrorCode.XDR_INVALID,
  SOROBAN_SIMULATION_FAILED: SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
  SOROBAN_CONTRACT_ERROR: SorokitErrorCode.CONTRACT_INVOKE_FAILED,
  SOROBAN_UNKNOWN: SorokitErrorCode.CONTRACT_INVOKE_FAILED,
};

function identifierForSorokitCode(code: SorokitErrorCode): SorobanErrorIdentifier {
  switch (code) {
    case SorokitErrorCode.RATE_LIMITED:
      return "SOROBAN_RATE_LIMITED";
    case SorokitErrorCode.INVALID_AUTH:
      return "SOROBAN_INVALID_AUTH";
    case SorokitErrorCode.INSUFFICIENT_FEE:
      return "SOROBAN_INSUFFICIENT_FEE";
    case SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED:
      return "SOROBAN_RESOURCE_LIMIT_EXCEEDED";
    case SorokitErrorCode.XDR_INVALID:
      return "SOROBAN_XDR_INVALID";
    case SorokitErrorCode.SOROBAN_SIMULATION_FAILED:
    case SorokitErrorCode.CONTRACT_SIMULATE_FAILED:
    case SorokitErrorCode.TX_SIMULATE_FAILED:
      return "SOROBAN_SIMULATION_FAILED";
    default:
      return UNKNOWN_SOROBAN_ERROR_IDENTIFIER;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function readDeepCode(value: unknown, depth = 0): string | undefined {
  try {
    const record = asRecord(value);
    if (!record || depth > 4) return undefined;
    const direct =
      record.code ?? record.errorCode ?? record.errorCodeString ?? undefined;
    if (typeof direct === "number" && Number.isFinite(direct)) {
      return String(direct);
    }
    if (typeof direct === "string" && direct.trim().length > 0) {
      return direct.trim();
    }
    const inner = record.error ?? record.data ?? record.result;
    return readDeepCode(inner, depth + 1);
  } catch {
    return undefined;
  }
}

function readHttpStatus(value: unknown): number | undefined {
  try {
    const record = asRecord(value);
    if (!record) return undefined;
    if (typeof record.status === "number") return record.status;
    const response = asRecord(record.response);
    if (response && typeof response.status === "number") return response.status;
    const error = asRecord(record.error);
    if (error && typeof error.status === "number") return error.status;
    return undefined;
  } catch {
    return undefined;
  }
}

function readProviderMessage(value: unknown): string | undefined {
  try {
    const record = asRecord(value);
    if (!record) return undefined;
    if (typeof record.message === "string") return record.message;
    const error = asRecord(record.error);
    if (error) {
      if (typeof error.message === "string") return error.message;
      if (typeof error.detail === "string") return error.detail;
    }
    if (typeof record.detail === "string") return record.detail;
    return undefined;
  } catch {
    return undefined;
  }
}

function readHostErrorCodes(value: unknown): string[] {
  const record = asRecord(value);
  const codesFn = record && typeof record.codes === "function" ? record.codes : null;
  if (!codesFn) return [];
  try {
    const hostCodes = (codesFn as () => unknown).call(value);
    if (!Array.isArray(hostCodes)) return [];
    return hostCodes
      .map((entry) => (typeof entry === "number" ? String(entry) : undefined))
      .filter((entry): entry is string => entry !== undefined);
  } catch {
    return [];
  }
}

function isKnownContractErrorCode(code: string): boolean {
  return (
    DEFAULT_CONTRACT_ERROR_MAP[code] !== undefined ||
    FACTORY_CONTRACT_ERRORS[code] !== undefined ||
    ROUTER_CONTRACT_ERRORS[code] !== undefined
  );
}

/**
 * Normalize an arbitrary Soroban failure into a stable identifier while
 * preserving the original provider data.
 *
 * The function never throws and never mutates its input. Failures that carry
 * no recognizable signal resolve to `SOROBAN_UNKNOWN` with `matched: false`;
 * they are not mapped onto a success-shaped or guessed identifier.
 */
export function normalizeSorobanError(cause: unknown): NormalizedSorobanError {
  const evidence: SorobanErrorEvidence[] = [];
  const provider: SorobanErrorProviderData = {};

  const status = readHttpStatus(cause);
  if (status !== undefined) {
    provider.status = status;
    evidence.push({ kind: "http-status", value: String(status) });
  }

  const providerCode = readDeepCode(cause);
  if (providerCode !== undefined) {
    provider.code = providerCode;
    evidence.push({ kind: "provider-code", value: providerCode });
  }

  const providerMessage =
    typeof cause === "string"
      ? cause
      : cause instanceof Error
        ? cause.message
        : readProviderMessage(cause);
  if (providerMessage !== undefined && providerMessage.length > 0) {
    provider.message = providerMessage;
  }

  const hostCodes = readHostErrorCodes(cause);
  for (const code of hostCodes) {
    evidence.push({ kind: "host-error-code", value: code });
  }

  const record = asRecord(cause);
  if (record) {
    try {
      for (const field of ["code", "errorCode"] as const) {
        const value = record[field];
        if (typeof value === "string" && value.trim().length > 0) {
          evidence.push({ kind: "error-field", value: value.trim() });
        }
      }
      const inner = asRecord(record.error);
      if (inner) {
        for (const field of ["code", "errorCode"] as const) {
          const value = inner[field];
          if (typeof value === "string" && value.trim().length > 0) {
            evidence.push({ kind: "error-field", value: value.trim() });
          }
        }
      }
    } catch {
      // Hostile inputs may throw on property access; evidence stays partial.
    }
  }

  // ── Structured precedence ──────────────────────────────────────────────────
  if (status !== undefined) {
    const byStatus = HTTP_STATUS_IDENTIFIER[status];
    if (byStatus && byStatus !== UNKNOWN_SOROBAN_ERROR_IDENTIFIER) {
      return finish(cause, provider, evidence, byStatus, false);
    }
  }

  if (providerCode !== undefined) {
    const byCode = PROVIDER_CODE_IDENTIFIER[providerCode];
    if (byCode && byCode !== UNKNOWN_SOROBAN_ERROR_IDENTIFIER) {
      return finish(cause, provider, evidence, byCode, false);
    }
    if (isKnownContractErrorCode(providerCode)) {
      return finish(
        cause,
        provider,
        evidence,
        CONTRACT_ERROR_IDENTIFIER,
        false,
      );
    }
  }

  for (const code of hostCodes) {
    if (isKnownContractErrorCode(code)) {
      return finish(
        cause,
        provider,
        evidence,
        CONTRACT_ERROR_IDENTIFIER,
        false,
      );
    }
  }

  for (const item of evidence) {
    if (item.kind !== "error-field") continue;
    const byField = PROVIDER_CODE_IDENTIFIER[item.value];
    if (byField && byField !== UNKNOWN_SOROBAN_ERROR_IDENTIFIER) {
      return finish(cause, provider, evidence, byField, false);
    }
    if (isKnownContractErrorCode(item.value)) {
      return finish(
        cause,
        provider,
        evidence,
        CONTRACT_ERROR_IDENTIFIER,
        false,
      );
    }
  }

  // ── Contract error decoding (structured payload shapes) ────────────────────
  const decoded = decodeContractError(cause);
  if (decoded.code !== null && provider.code === undefined) {
    // Even when the code is unmapped, keep it as provider data so unknown
    // failures (for example a bare numeric code) stay inspectable.
    provider.code = decoded.code;
  }
  if (decoded.decoded && decoded.code !== null) {
    return finish(
      cause,
      provider,
      [...evidence, { kind: "error-field", value: decoded.code }],
      CONTRACT_ERROR_IDENTIFIER,
      false,
      decoded,
    );
  }

  // ── Message text: lowest-confidence fallback ───────────────────────────────
  // Only text that the provider actually emitted is inspected; the mapper's
  // generic fallback string is never treated as evidence, so truly opaque
  // failures stay `SOROBAN_UNKNOWN` with empty evidence.
  const text = (provider.message ?? "").toLowerCase();
  if (text.trim().length > 0) {
    evidence.push({ kind: "message-text", value: text.slice(0, 64) });
    const messageIdentifier = identifierFromMessageText(text);
    if (messageIdentifier !== null) {
      return finish(cause, provider, evidence, messageIdentifier, true);
    }
  }

  return {
    identifier: UNKNOWN_SOROBAN_ERROR_IDENTIFIER,
    matched: false,
    messageTextOnly: false,
    evidence,
    sorokitCode: IDENTIFIER_TO_SOROKIT_CODE[UNKNOWN_SOROBAN_ERROR_IDENTIFIER],
    provider,
    raw: cause,
  };
}

function identifierFromMessageText(text: string): SorobanErrorIdentifier | null {
  if (/rate.?limit|too many requests|429/.test(text)) {
    return "SOROBAN_RATE_LIMITED";
  }
  if (/invalid auth|auth.*invalid|signature.*invalid|authorization/.test(text)) {
    return "SOROBAN_INVALID_AUTH";
  }
  if (/insufficient fee|fee.*insufficient|insufficient.*base fee|fee bid/.test(text)) {
    return "SOROBAN_INSUFFICIENT_FEE";
  }
  if (/resource exhausted|resource limit|budget exceeded|cpu.*limit|memory.*limit|limit exceeded/.test(text)) {
    return "SOROBAN_RESOURCE_LIMIT_EXCEEDED";
  }
  if (/xdr|invalid transaction|malformed.*transaction|decode/.test(text)) {
    return "SOROBAN_XDR_INVALID";
  }
  if (/simulation failed|simulate.*fail|simulated.*failure|hosterror|contract.*failed/.test(text)) {
    return "SOROBAN_SIMULATION_FAILED";
  }
  return null;
}

function finish(
  raw: unknown,
  provider: SorobanErrorProviderData,
  evidence: SorobanErrorEvidence[],
  identifier: SorobanErrorIdentifier,
  messageTextOnly: boolean,
  decoded?: DecodedContractError,
): NormalizedSorobanError {
  const enrichedProvider: SorobanErrorProviderData = { ...provider };
  if (
    decoded?.code !== undefined &&
    decoded.code !== null &&
    enrichedProvider.code === undefined
  ) {
    enrichedProvider.code = decoded.code;
  }
  return {
    identifier,
    matched: true,
    messageTextOnly,
    evidence,
    sorokitCode: IDENTIFIER_TO_SOROKIT_CODE[identifier],
    provider: enrichedProvider,
    raw,
  };
}

/**
 * Normalize a failure that was already decoded by `decodeContractError`.
 *
 * Contract-level codes resolve to `SOROBAN_CONTRACT_ERROR` while the decoded
 * message, remediation, and raw payload remain available on `raw`.
 */
export function normalizeDecodedContractError(
  decoded: DecodedContractError,
): NormalizedSorobanError {
  const code = decoded.code ?? undefined;
  const known = code !== undefined && isKnownContractErrorCode(code);
  const identifier = decoded.decoded && known
    ? CONTRACT_ERROR_IDENTIFIER
    : UNKNOWN_SOROBAN_ERROR_IDENTIFIER;
  return {
    identifier,
    matched: decoded.decoded && known,
    messageTextOnly: false,
    evidence:
      code !== undefined
        ? [{ kind: "error-field", value: code }]
        : [],
    sorokitCode: IDENTIFIER_TO_SOROKIT_CODE[identifier],
    provider: {
      ...(code !== undefined ? { code } : {}),
      ...(typeof decoded.message === "string"
        ? { message: decoded.message }
        : {}),
    },
    raw: decoded.raw,
  };
}

/**
 * Normalize a `SorokitError` produced by this SDK.
 *
 * Stable SDK codes map onto the same identifier set so consumers can branch
 * uniformly over SDK errors and raw provider failures.
 */
export function normalizeSorokitError(
  error: SorokitError,
): NormalizedSorobanError {
  const identifier = identifierForSorokitCode(error.code);
  return {
    identifier,
    matched: identifier !== UNKNOWN_SOROBAN_ERROR_IDENTIFIER,
    messageTextOnly: false,
    evidence: [{ kind: "error-field", value: error.code }],
    sorokitCode: error.code,
    provider: { code: error.code, message: error.message },
    raw: error,
  };
}

/**
 * Render a normalized identifier as a log-safe summary line.
 *
 * Only the identifier, match provenance, and non-payload evidence values are
 * included; the original provider payload is intentionally left out of logs.
 */
export function describeSorobanErrorIdentifier(
  normalized: NormalizedSorobanError,
): string {
  const provenance = normalized.messageTextOnly
    ? "matched via message text (advisory)"
    : normalized.matched
      ? "matched via structured provider signal"
      : "no known identifier matched";
  return `soroban error ${normalized.identifier} (${provenance}); sorokit code ${normalized.sorokitCode}`;
}
