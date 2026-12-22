/**
 * Multi-endpoint Soroban simulation comparison utility (#377).
 *
 * Runs the same transaction simulation against multiple RPC endpoints and
 * returns a structured comparison report. This is an opt-in troubleshooting
 * tool — provider agreement is NOT a security or correctness guarantee.
 *
 * Usage:
 *   const report = await compareSimulationEndpoints(transactionXdr, networkPassphrase, [
 *     { label: "mainnet-rpc-1", url: "https://rpc1.example.com" },
 *     { label: "mainnet-rpc-2", url: "https://rpc2.example.com" },
 *   ]);
 *
 * Runtime assumptions:
 *   - Each endpoint is an independent Soroban RPC node.
 *   - Ledger state may differ between nodes at the moment of simulation.
 *   - Disagreement on resource estimates does not indicate a contract bug.
 */

import { simulateTransaction } from "./simulateTransaction";
import { err, SorokitErrorCode } from "../shared/response";
import type { SimulateTransactionResult } from "./types";
import type { SorokitResult } from "../shared/response";

/** A single configured RPC endpoint for comparison. */
export interface SimulationEndpoint {
  /** Human-readable label for this provider in the report. */
  label: string;
  /** Soroban RPC URL. */
  url: string;
}

/** Result for one endpoint in the comparison. */
export interface EndpointSimulationResult {
  /** Label from the SimulationEndpoint config. */
  label: string;
  /** RPC URL that was queried. */
  url: string;
  /** The simulation result or error from this endpoint. */
  result: SorokitResult<SimulateTransactionResult>;
}

/** A field that differs between at least two endpoints. */
export interface SimulationMismatch {
  /** The result field path that differs (e.g. "fee", "resourceUsage.instructions"). */
  field: string;
  /** Values keyed by endpoint label. */
  values: Record<string, unknown>;
}

/** Full comparison report. */
export interface SimulationComparisonReport {
  /** The transaction XDR that was simulated. */
  transactionXdr: string;
  /** Network passphrase used for all simulations. */
  networkPassphrase: string;
  /** Per-endpoint results, in the same order as the input endpoints array. */
  endpointResults: EndpointSimulationResult[];
  /** Fields where at least two endpoints returned different values. */
  mismatches: SimulationMismatch[];
  /** True when every endpoint returned a successful simulation. */
  allSucceeded: boolean;
  /** True when at least one endpoint returned an error. */
  anyFailed: boolean;
  /**
   * IMPORTANT: Agreement between providers is NOT a security or correctness
   * guarantee. Providers may share the same underlying data source or be
   * subject to the same errors. Use this report for troubleshooting only.
   */
  disclaimer: string;
}

const DISCLAIMER =
  "Provider agreement is not a security or correctness guarantee. " +
  "Providers may share data sources or exhibit correlated failures. " +
  "Use this comparison for troubleshooting only.";

function extractComparableFields(
  result: SorokitResult<SimulateTransactionResult>,
): Record<string, unknown> {
  if (result.status === "error") {
    return {
      status: "error",
      errorCode: result.error.code,
      errorMessage: result.error.message,
    };
  }
  const data = result.data;
  return {
    status: data.success ? "success" : "simulation_error",
    fee: data.fee,
    "resourceUsage.instructions": data.resourceUsage?.instructions ?? null,
    "resourceUsage.readBytes": data.resourceUsage?.readBytes ?? null,
    "resourceUsage.writeBytes": data.resourceUsage?.writeBytes ?? null,
    "resourceUsage.readLedgerEntries": data.resourceUsage?.readLedgerEntries ?? null,
    "resourceUsage.writeLedgerEntries": data.resourceUsage?.writeLedgerEntries ?? null,
    "feeBreakdown.minResourceFee": data.feeBreakdown?.minResourceFee ?? null,
    error: data.error ?? null,
  };
}

function detectMismatches(
  endpointResults: EndpointSimulationResult[],
): SimulationMismatch[] {
  if (endpointResults.length < 2) return [];

  const fieldMaps = endpointResults.map((r) => extractComparableFields(r.result));

  const allFields = new Set(fieldMaps.flatMap((m) => Object.keys(m)));
  const mismatches: SimulationMismatch[] = [];

  for (const field of allFields) {
    const values: Record<string, unknown> = {};
    for (let i = 0; i < endpointResults.length; i++) {
      const result = endpointResults[i];
      const fieldMap = fieldMaps[i];
      if (result !== undefined && fieldMap !== undefined) {
        values[result.label] = fieldMap[field] ?? null;
      }
    }
    const unique = new Set(Object.values(values).map((v) => JSON.stringify(v)));
    if (unique.size > 1) {
      mismatches.push({ field, values });
    }
  }

  return mismatches;
}

/**
 * Run the same transaction simulation against multiple Soroban RPC endpoints
 * and return a structured comparison report.
 *
 * All endpoints are queried concurrently via Promise.allSettled. A failure on
 * one endpoint does not prevent results from others from being reported.
 *
 * @param transactionXdr    - XDR-encoded transaction to simulate.
 * @param networkPassphrase - Network passphrase (e.g. "Test SDF Network ; September 2024").
 * @param endpoints         - Array of labeled RPC endpoints to query.
 * @returns A {@link SimulationComparisonReport} with per-endpoint results and mismatch details.
 *
 * @example
 * const report = await compareSimulationEndpoints(txXdr, networkPassphrase, [
 *   { label: "Provider A", url: "https://rpc-a.example.com" },
 *   { label: "Provider B", url: "https://rpc-b.example.com" },
 * ]);
 * if (report.mismatches.length > 0) {
 *   console.warn("Simulation mismatch detected:", report.mismatches);
 * }
 */
export async function compareSimulationEndpoints(
  transactionXdr: string,
  networkPassphrase: string,
  endpoints: SimulationEndpoint[],
): Promise<SimulationComparisonReport> {
  if (endpoints.length === 0) {
    return {
      transactionXdr,
      networkPassphrase,
      endpointResults: [],
      mismatches: [],
      allSucceeded: true,
      anyFailed: false,
      disclaimer: DISCLAIMER,
    };
  }

  const settled = await Promise.allSettled(
    endpoints.map((endpoint) =>
      simulateTransaction(endpoint.url, networkPassphrase, transactionXdr),
    ),
  );

  const endpointResults: EndpointSimulationResult[] = settled.map(
    (outcome, i) => {
      const endpoint = endpoints[i];
      // endpoints has the same length as settled, so this is always defined,
      // but we guard to satisfy TypeScript's noUncheckedIndexedAccess.
      const label = endpoint?.label ?? `endpoint-${i}`;
      const url = endpoint?.url ?? "";
      if (outcome.status === "fulfilled") {
        return { label, url, result: outcome.value };
      }
      // Promise rejection means an unexpected throw (not a Sorokit error result).
      // Wrap in a structured error so callers always see a consistent shape.
      return {
        label,
        url,
        result: err<SimulateTransactionResult>(
          SorokitErrorCode.TX_SIMULATE_FAILED,
          `Unexpected error from endpoint "${label}": ${String(outcome.reason)}`,
          outcome.reason,
        ),
      };
    },
  );

  const mismatches = detectMismatches(endpointResults);
  const allSucceeded = endpointResults.every(
    (r) => r.result.status === "ok" && r.result.data.success,
  );
  const anyFailed = endpointResults.some((r) => r.result.status === "error");

  return {
    transactionXdr,
    networkPassphrase,
    endpointResults,
    mismatches,
    allSucceeded,
    anyFailed,
    disclaimer: DISCLAIMER,
  };
}
