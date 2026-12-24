/**
 * SorokitResult — the single response format for every public function.
 *
 * All public operations return a discriminated result. Error metadata is
 * intentionally structured so applications can choose a recovery path without
 * parsing human-readable messages.
 */

export type SorokitResult<T> =
  | { status: "ok"; data: T; error: null }
  | { status: "error"; data: null; error: SorokitError };

/**
 * Assert that a discriminated-union switch handled every case.
 * With strict TypeScript settings, adding a new result status makes the call
 * site fail to compile until its branch is handled.
 */
export function assertNever(value: never, context = "Unexpected result status"): never {
  throw new Error(`${context}: ${String(value)}`);
}

export interface RecoveryAttempt {
  endpoint: string;
  error: string;
  timestamp: number;
}

export enum SorokitErrorCategory {
  VALIDATION = "validation",
  NETWORK = "network",
  TIMEOUT = "timeout",
  CONTRACT = "contract",
  WALLET = "wallet",
  TRANSACTION = "transaction",
  INTERNAL = "internal",
  UNKNOWN = "unknown",
}

export interface SorokitErrorContext {
  operation?: string;
  parameters?: Record<string, unknown>;
}

export interface RecoveryGuidance {
  retryable: boolean;
  action: string;
  retryAfterMs?: number;
}

export interface SorokitError {
  code: SorokitErrorCode;
  message: string;
  category: SorokitErrorCategory;
  cause?: unknown;
  context?: SorokitErrorContext;
  recovery?: RecoveryGuidance;
  traceId?: string;
  recoveryAttempts?: RecoveryAttempt[];
  degradedMode?: boolean;
}

export interface SorokitErrorOptions {
  context?: SorokitErrorContext;
  recovery?: RecoveryGuidance;
}

export enum SorokitErrorCode {
  WALLET_NOT_FOUND = "WALLET_NOT_FOUND",
  WALLET_NOT_CONNECTED = "WALLET_NOT_CONNECTED",
  WALLET_CONNECT_FAILED = "WALLET_CONNECT_FAILED",
  WALLET_SIGN_REJECTED = "WALLET_SIGN_REJECTED",
  WALLET_SIGN_FAILED = "WALLET_SIGN_FAILED",
  WALLET_SIGN_BUSY = "WALLET_SIGN_BUSY",
  WALLET_SIGN_CANCELLED = "WALLET_SIGN_CANCELLED",
  WALLET_BROWSER_ONLY = "WALLET_BROWSER_ONLY",
  ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND",
  ACCOUNT_FETCH_FAILED = "ACCOUNT_FETCH_FAILED",
  TX_BUILD_FAILED = "TX_BUILD_FAILED",
  BATCH_INVOCATION_FAILED = "BATCH_INVOCATION_FAILED",
  TX_SIMULATE_FAILED = "TX_SIMULATE_FAILED",
  TX_SUBMIT_FAILED = "TX_SUBMIT_FAILED",
  INVALID_TRANSACTION = "INVALID_TRANSACTION",
  TX_FETCH_FAILED = "TX_FETCH_FAILED",
  TX_NOT_FOUND = "TX_NOT_FOUND",
  TX_SEQUENCE_CONFLICT = "TX_SEQUENCE_CONFLICT",
  TX_DUPLICATE_SUBMISSION = "TX_DUPLICATE_SUBMISSION",
  ROUTER_INVALID_PATH = "ROUTER_INVALID_PATH",
  ROUTER_INSUFFICIENT_LIQUIDITY = "ROUTER_INSUFFICIENT_LIQUIDITY",
  ROUTER_SLIPPAGE_EXCEEDED = "ROUTER_SLIPPAGE_EXCEEDED",
  ROUTER_SWAP_FAILED = "ROUTER_SWAP_FAILED",
  CONTRACT_INVOKE_FAILED = "CONTRACT_INVOKE_FAILED",
  CONTRACT_READ_FAILED = "CONTRACT_READ_FAILED",
  CONTRACT_PREPARE_FAILED = "CONTRACT_PREPARE_FAILED",
  CONTRACT_SIMULATE_FAILED = "CONTRACT_SIMULATE_FAILED",
  SOROBAN_SIMULATION_FAILED = "SOROBAN_SIMULATION_FAILED",
  INSUFFICIENT_FEE = "INSUFFICIENT_FEE",
  INVALID_AUTH = "INVALID_AUTH",
  RESOURCE_LIMIT_EXCEEDED = "RESOURCE_LIMIT_EXCEEDED",
  XDR_INVALID = "XDR_INVALID",
  RATE_LIMITED = "RATE_LIMITED",
  NETWORK_ERROR = "NETWORK_ERROR",
  INVALID_NETWORK = "INVALID_NETWORK",
  UNSUPPORTED_NETWORK = "UNSUPPORTED_NETWORK",
  SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE",
  OPERATION_TIMEOUT = "OPERATION_TIMEOUT",
  /** The caller aborted the operation before it completed (#282). */
  OPERATION_ABORTED = "OPERATION_ABORTED",
  INVALID_CONFIG = "INVALID_CONFIG",
  INVALID_ADDRESS = "INVALID_ADDRESS",
  MAINNET_SAFETY_LIMIT = "MAINNET_SAFETY_LIMIT",
  VALIDATION = "VALIDATION",
  INTERNAL = "INTERNAL",
  UNKNOWN = "UNKNOWN",
}

const SENSITIVE_KEY =
  /(secret|password|token|mnemonic|private|seed|authorization|api[-_]?key)/i;

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
      key,
      SENSITIVE_KEY.test(key) ? "[REDACTED]" : sanitizeValue(entry),
    ]),
  );
}

export function sanitizeErrorContext(
  context?: SorokitErrorContext,
): SorokitErrorContext | undefined {
  if (!context) return undefined;
  return {
    ...(context.operation !== undefined
      ? { operation: context.operation }
      : {}),
    ...(context.parameters !== undefined
      ? {
          parameters: sanitizeValue(context.parameters) as Record<
            string,
            unknown
          >,
        }
      : {}),
  };
}

export function classifyError(code: SorokitErrorCode): SorokitErrorCategory {
  if (
    code === SorokitErrorCode.INVALID_CONFIG ||
    code === SorokitErrorCode.INVALID_ADDRESS ||
    code === SorokitErrorCode.MAINNET_SAFETY_LIMIT ||
    code === SorokitErrorCode.VALIDATION
  ) {
    return SorokitErrorCategory.VALIDATION;
  }
  if (
    code === SorokitErrorCode.OPERATION_TIMEOUT ||
    code === SorokitErrorCode.OPERATION_ABORTED
  )
    return SorokitErrorCategory.TIMEOUT;
  if (
    [
      SorokitErrorCode.NETWORK_ERROR,
      SorokitErrorCode.INVALID_NETWORK,
      SorokitErrorCode.UNSUPPORTED_NETWORK,
      SorokitErrorCode.SERVICE_UNAVAILABLE,
    ].includes(code)
  ) {
    return SorokitErrorCategory.NETWORK;
  }
  if (
    code.startsWith("CONTRACT") ||
    code === SorokitErrorCode.SOROBAN_SIMULATION_FAILED ||
    code === SorokitErrorCode.INSUFFICIENT_FEE ||
    code === SorokitErrorCode.INVALID_AUTH ||
    code === SorokitErrorCode.RESOURCE_LIMIT_EXCEEDED ||
    code === SorokitErrorCode.XDR_INVALID
  ) return SorokitErrorCategory.CONTRACT;
  if (code === SorokitErrorCode.RATE_LIMITED) return SorokitErrorCategory.NETWORK;
  if (code.startsWith("WALLET")) return SorokitErrorCategory.WALLET;
  if (
    code === SorokitErrorCode.INVALID_TRANSACTION ||
    code === SorokitErrorCode.BATCH_INVOCATION_FAILED ||
    code.startsWith("TX_") ||
    code.startsWith("ROUTER_")
  )
    return SorokitErrorCategory.TRANSACTION;
  if (code.startsWith("ACCOUNT")) return SorokitErrorCategory.INTERNAL;
  return SorokitErrorCategory.UNKNOWN;
}

export function defaultRecoveryGuidance(
  category: SorokitErrorCategory,
): RecoveryGuidance {
  switch (category) {
    case SorokitErrorCategory.NETWORK:
      return {
        retryable: true,
        action:
          "Check connectivity and endpoint health, then retry with backoff.",
      };
    case SorokitErrorCategory.TIMEOUT:
      return {
        retryable: true,
        action:
          "Retry after confirming the operation has not already been submitted.",
      };
    case SorokitErrorCategory.VALIDATION:
      return {
        retryable: false,
        action: "Correct the reported input and submit the operation again.",
      };
    case SorokitErrorCategory.WALLET:
      return {
        retryable: false,
        action:
          "Reconnect or select an approved wallet and request authorization again.",
      };
    case SorokitErrorCategory.CONTRACT:
      return {
        retryable: false,
        action:
          "Inspect the contract error and simulation inputs before retrying.",
      };
    default:
      return {
        retryable: false,
        action:
          "Inspect the operation context and underlying cause before retrying.",
      };
  }
}

export function ok<T>(data: T): SorokitResult<T> {
  return Object.freeze({ status: "ok", data, error: null }) as SorokitResult<T>;
}

export function err<T>(
  code: SorokitErrorCode,
  message: string,
  cause?: unknown,
  traceId?: string,
  options?: SorokitErrorOptions,
): SorokitResult<T> {
  const category = classifyError(code);
  const error: SorokitError = {
    code,
    message,
    category,
    ...(cause !== undefined ? { cause } : {}),
    ...(options?.context
      ? { context: sanitizeErrorContext(options.context)! }
      : {}),
    recovery: options?.recovery ?? defaultRecoveryGuidance(category),
    ...(traceId !== undefined ? { traceId } : {}),
  };
  return Object.freeze({
    status: "error",
    data: null,
    error,
  }) as SorokitResult<T>;
}

/**
 * Normalize a synchronous or asynchronous operation to the SDK result
 * contract. Use this at integration boundaries where a third-party callback
 * or legacy helper may throw; public SDK operations should return the
 * resulting `SorokitResult` instead of leaking the exception to callers.
 */
export async function toSorokitResult<T>(
  operation: () => T | Promise<T>,
  code: SorokitErrorCode = SorokitErrorCode.INTERNAL,
): Promise<SorokitResult<T>> {
  try {
    return ok(await operation());
  } catch (cause) {
    return err(
      code,
      cause instanceof Error ? cause.message : String(cause),
      cause,
    );
  }
}

export function attachTraceId<T>(
  result: SorokitResult<T>,
  traceId: string,
): SorokitResult<T> {
  if (result.status === "error" && result.error.traceId === undefined) {
    return { ...result, error: { ...result.error, traceId } };
  }
  return result;
}

export function isOk<T>(
  result: SorokitResult<T>,
): result is { status: "ok"; data: T; error: null } {
  return result.status === "ok";
}

export function isErr<T>(
  result: SorokitResult<T>,
): result is { status: "error"; data: null; error: SorokitError } {
  return result.status === "error";
}

export function isErrorCode<T, C extends SorokitErrorCode>(
  result: SorokitResult<T>,
  code: C,
): result is {
  status: "error";
  data: null;
  error: SorokitError & { code: C };
} {
  return result.status === "error" && result.error.code === code;
}

export function assertOk<T>(
  result: SorokitResult<T>,
): asserts result is { status: "ok"; data: T; error: null } {
  if (result.status === "error") {
    throw new Error(
      `Expected ok result but got error: [${result.error.code}] ${result.error.message}`,
    );
  }
}

/**
 * High-level error failure domains (#59).
 *
 * Developers need to distinguish invalid input, wallet rejection, network failure,
 * simulation failure, and ledger execution failure to select the safe recovery path.
 */
export type SorokitErrorDomain =
  | "invalid_input"
  | "wallet_rejection"
  | "network_failure"
  | "simulation_failure"
  | "ledger_execution_failure"
  | "unknown";

/**
 * Check if the error was caused by invalid input or malformed arguments.
 * Recovery: Safe — do not retry automatically; fix inputs and resubmit.
 */
export function isInvalidInputError(error: SorokitError): boolean {
  return (
    error.category === SorokitErrorCategory.VALIDATION ||
    error.code === SorokitErrorCode.INVALID_CONFIG ||
    error.code === SorokitErrorCode.INVALID_ADDRESS ||
    error.code === SorokitErrorCode.VALIDATION ||
    error.code === SorokitErrorCode.XDR_INVALID ||
    error.code === SorokitErrorCode.MAINNET_SAFETY_LIMIT
  );
}

/**
 * Check if the error was caused by wallet connection or signature rejection.
 * Recovery: Safe — do not retry automatically; prompt user to approve or reconnect.
 */
export function isWalletRejectionError(error: SorokitError): boolean {
  return (
    error.code === SorokitErrorCode.WALLET_SIGN_REJECTED ||
    error.code === SorokitErrorCode.WALLET_NOT_CONNECTED ||
    (error.category === SorokitErrorCategory.WALLET &&
      /reject|declined|cancel/i.test(error.message))
  );
}

/**
 * Check if the error was caused by transport or endpoint network failure.
 * Recovery: Safe to retry with exponential backoff and jitter.
 */
export function isNetworkFailureError(error: SorokitError): boolean {
  return (
    error.category === SorokitErrorCategory.NETWORK ||
    error.category === SorokitErrorCategory.TIMEOUT ||
    error.code === SorokitErrorCode.NETWORK_ERROR ||
    error.code === SorokitErrorCode.SERVICE_UNAVAILABLE ||
    error.code === SorokitErrorCode.RATE_LIMITED ||
    error.code === SorokitErrorCode.OPERATION_TIMEOUT
  );
}

/**
 * Check if the error occurred during contract or transaction simulation.
 * Recovery: Safe — inspect simulation return value / diagnostic events; do not submit.
 */
export function isSimulationFailureError(error: SorokitError): boolean {
  return (
    error.code === SorokitErrorCode.CONTRACT_SIMULATE_FAILED ||
    error.code === SorokitErrorCode.SOROBAN_SIMULATION_FAILED ||
    error.code === SorokitErrorCode.TX_SIMULATE_FAILED ||
    error.code === SorokitErrorCode.CONTRACT_READ_FAILED
  );
}

/**
 * Check if the error occurred during ledger consensus and transaction execution.
 * Recovery: Safe — refresh account sequence number, adjust fees, and re-sign.
 */
export function isLedgerExecutionError(error: SorokitError): boolean {
  return (
    error.code === SorokitErrorCode.TX_SUBMIT_FAILED ||
    error.code === SorokitErrorCode.TX_SEQUENCE_CONFLICT ||
    error.code === SorokitErrorCode.INSUFFICIENT_FEE
  );
}

/**
 * Classify a structured SorokitError into its operational failure domain.
 */
export function classifyErrorDomain(error: SorokitError): SorokitErrorDomain {
  if (isInvalidInputError(error)) return "invalid_input";
  if (isWalletRejectionError(error)) return "wallet_rejection";
  if (isNetworkFailureError(error)) return "network_failure";
  if (isSimulationFailureError(error)) return "simulation_failure";
  if (isLedgerExecutionError(error)) return "ledger_execution_failure";
  return "unknown";
}
