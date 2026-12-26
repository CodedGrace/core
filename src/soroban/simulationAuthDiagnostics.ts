/**
 * Actionable authorization diagnostics for simulation failures (#361).
 *
 * Classifies simulation failures — distinguishing authorization failures from
 * other contract errors — and provides actionable guidance. The original error
 * is always preserved verbatim in `originalError`.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { inspectAuthEntry } from "./authEntryInspector";
import type { AuthEntryCredential } from "./authEntryInspector";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Classification of a simulation failure.
 * - "auth_missing"       — the simulation failed because required auth entries are missing
 * - "auth_mismatched"    — auth entries are present but credentials are wrong or expired
 * - "contract_error"     — a contract-level error unrelated to authorization
 * - "network_error"      — could not reach the RPC node
 * - "unknown"            — could not classify
 */
export type SimulationFailureKind =
  | "auth_missing"
  | "auth_mismatched"
  | "contract_error"
  | "network_error"
  | "unknown";

/**
 * Actionable diagnostic for a simulation failure.
 */
export interface SimulationAuthDiagnostic {
  /** Classification of the failure. */
  kind: SimulationFailureKind;
  /** Human-readable explanation, safe for display. */
  message: string;
  /** Actionable guidance for the caller. */
  hint: string;
  /**
   * Function names whose authorization appears to be missing or mismatched.
   * Empty when the failure is unrelated to authorization.
   */
  affectedFunctions: string[];
  /**
   * The original error value, preserved verbatim.
   * Callers must have access to the original cause for debugging.
   */
  originalError: unknown;
  /**
   * Auth entry credentials surfaced from the simulation, when available.
   * Never manufactured — only populated when the simulation returned them.
   */
  authCredentials: AuthEntryCredential[];
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function extractRawMessage(error: unknown): string {
  try {
    if (typeof error === "string") return error;
    if (error instanceof Error) return error.message;
    if (error !== null && typeof error === "object") {
      const o = error as Record<string, unknown>;
      if (typeof o["message"] === "string") return o["message"];
      if (o["error"] !== null && typeof o["error"] === "object") {
        const inner = o["error"] as Record<string, unknown>;
        if (typeof inner["message"] === "string") return inner["message"];
      }
    }
  } catch {
    // ignore
  }
  return "";
}

function classifyKind(rawMessage: string): SimulationFailureKind {
  if (rawMessage.length === 0) return "unknown";
  if (/network|connection|timeout|fetch|econnrefused/i.test(rawMessage)) {
    return "network_error";
  }
  if (/invalid.*credential|expired.*credential|bad.*credential|mismatch/i.test(rawMessage)) {
    return "auth_mismatched";
  }
  if (/auth|unauthorized|missing.*credential|require.*sign/i.test(rawMessage)) {
    return "auth_missing";
  }
  return "contract_error";
}

function collectAffectedFunctions(authEntries: unknown[]): string[] {
  const names: string[] = [];
  for (const entry of authEntries) {
    try {
      const inspection = inspectAuthEntry(entry);
      for (const c of inspection.credentials) {
        if (c.functionName && !names.includes(c.functionName)) {
          names.push(c.functionName);
        }
      }
      for (const c of inspection.nestedInvocations) {
        if (c.functionName && !names.includes(c.functionName)) {
          names.push(c.functionName);
        }
      }
    } catch {
      // ignore malformed entries
    }
  }
  return names;
}

function collectAllCredentials(authEntries: unknown[]): AuthEntryCredential[] {
  const credentials: AuthEntryCredential[] = [];
  for (const entry of authEntries) {
    try {
      const inspection = inspectAuthEntry(entry);
      credentials.push(...inspection.credentials);
      credentials.push(...inspection.nestedInvocations);
    } catch {
      // ignore malformed entries
    }
  }
  return credentials;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Classify a simulation failure and return actionable diagnostic information.
 *
 * Never throws. Extracts the error message from strings, Errors, and common
 * object shapes, then classifies the failure kind and provides a human-readable
 * message and hint. The `originalError` field is always the raw value passed in.
 *
 * ```ts
 * const diag = classifySimulationFailure(error, authEntries);
 * console.log(diag.kind);          // "auth_missing"
 * console.log(diag.hint);          // actionable guidance
 * console.log(diag.originalError); // the raw error, never discarded
 * ```
 *
 * @param error       - The error from a failed simulation (any type).
 * @param authEntries - Optional auth entries from the simulation response.
 * @returns A {@link SimulationAuthDiagnostic} with classification and guidance.
 */
export function classifySimulationFailure(
  error: unknown,
  authEntries?: unknown[],
): SimulationAuthDiagnostic {
  const rawMessage = extractRawMessage(error);
  const kind = classifyKind(rawMessage);

  const entries = Array.isArray(authEntries) ? authEntries : [];

  const affectedFunctions =
    kind === "auth_missing" || kind === "auth_mismatched"
      ? collectAffectedFunctions(entries)
      : [];

  const authCredentials = collectAllCredentials(entries);

  let message: string;
  let hint: string;

  switch (kind) {
    case "auth_missing":
      message =
        "Authorization required. The simulation could not proceed without signing entries.";
      hint =
        "Inspect the auth entries returned by simulation and sign each required credential before submitting.";
      break;
    case "auth_mismatched":
      message = "One or more authorization credentials are invalid or expired.";
      hint =
        "Re-fetch auth entries from a fresh simulation and re-sign with updated credentials.";
      break;
    case "contract_error":
      message = `The contract returned an error: ${rawMessage}`;
      hint =
        "Review the contract invocation arguments and the contract's error codes.";
      break;
    case "network_error":
      message = `The simulation could not reach the RPC node: ${rawMessage}`;
      hint =
        "Check network connectivity and RPC endpoint health, then retry.";
      break;
    case "unknown":
      message = "The simulation failed for an unknown reason.";
      hint = "Inspect the originalError field for details.";
      break;
  }

  return {
    kind,
    message,
    hint,
    affectedFunctions,
    originalError: error,
    authCredentials,
  };
}

/**
 * Wrap `classifySimulationFailure` for direct use with simulation result objects.
 *
 * Returns `err` when called on a successful simulation, and `ok` with a
 * diagnostic otherwise. Never throws.
 *
 * ```ts
 * const result = await diagnoseSimulationResult(simulationResult);
 * if (result.status === "ok") {
 *   console.log(result.data.kind, result.data.hint);
 * }
 * ```
 *
 * @param simulationResult - Object with `success`, optional `error`, and optional `authEntries`.
 * @returns A {@link SorokitResult} wrapping a {@link SimulationAuthDiagnostic}.
 */
export function diagnoseSimulationResult(simulationResult: {
  success: boolean;
  error?: string;
  authEntries?: unknown[];
}): SorokitResult<SimulationAuthDiagnostic> {
  if (simulationResult.success === true) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "diagnoseSimulationResult called on a successful simulation",
    );
  }
  const diagnostic = classifySimulationFailure(
    simulationResult.error,
    simulationResult.authEntries,
  );
  return ok(diagnostic);
}
