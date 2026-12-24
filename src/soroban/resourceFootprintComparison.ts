/**
 * Resource footprint comparison across simulation or snapshot reports (#360).
 *
 * Developers changing a contract need to know whether the change made it more
 * expensive to run: more CPU instructions, more bytes read or written, more
 * ledger entries touched, or a higher fee. This module compares two compatible
 * resource reports and reports every metric with its unit, its source labels,
 * and an explicit status for measurements that are missing on either side.
 *
 * Inputs are plain data — a simulation result captured through
 * `simulateTransaction`, or a stored snapshot resource report shaped the same
 * way. The comparison itself is a deterministic pure function: no I/O, no RPC,
 * no ledger access, no timestamps.
 *
 * Missing measurements are never interpolated or defaulted to zero: each metric
 * reports `missing-before`, `missing-after`, or `missing`, and the comparison
 * lists them in `missingMeasurements` so callers can re-run the affected
 * simulation instead of trusting an invented delta.
 */

import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type {
  SimulateTransactionResult,
  SorobanSimulationResourceUsage,
} from "./types";

/** Metrics compared between two footprints, in reporting order. */
export type ResourceFootprintMetricKey =
  | "instructions"
  | "readBytes"
  | "writeBytes"
  | "readLedgerEntries"
  | "writeLedgerEntries"
  | "fee";

/** Unit reported for each compared metric. */
export type ResourceFootprintMetricUnit =
  | "cpu-instructions"
  | "bytes"
  | "ledger-entries"
  | "stroops";

/** Per-metric availability, relative to the two compared samples. */
export type ResourceFootprintMetricStatus =
  | "measured"
  | "missing-before"
  | "missing-after"
  | "missing";

/** Comparison outcome for one metric. */
export interface ResourceFootprintMetricComparison {
  key: ResourceFootprintMetricKey;
  /** Human-readable metric name. */
  label: string;
  /** Unit the before/after values are expressed in. */
  unit: ResourceFootprintMetricUnit;
  /** Availability of the measurement on both sides. */
  status: ResourceFootprintMetricStatus;
  /** Canonical numeric string of the `before` sample, when measured. */
  before?: string;
  /** Canonical numeric string of the `after` sample, when measured. */
  after?: string;
  /** Signed numeric delta (`after - before`), when both sides are measured. */
  delta?: string;
  /** Percentage change with two decimals, when both sides are measured and `before` is non-zero. */
  deltaPercent?: string;
}

/** Source context recorded for one footprint sample (#360). */
export interface ResourceFootprintSampleContext {
  /** Contract id the sample was captured for, when known. */
  contractId?: string;
  /** Ledger sequence the sample was simulated or captured against, when known. */
  ledger?: number;
  /** Network label or passphrase the sample was captured on, when known. */
  network?: string;
}

/** One resource footprint sample: simulation output or stored snapshot report. */
export interface ResourceFootprintSample {
  /** Caller-chosen label identifying the source (e.g. "before-refactor"). */
  label: string;
  /** Ledger resource usage reported by Soroban RPC. */
  resourceUsage: SorobanSimulationResourceUsage;
  /** Estimated fee in stroops, when the source reported one. */
  fee?: string;
  /** Source context: contract, ledger, and network linkage. */
  context?: ResourceFootprintSampleContext;
}

/** Result of comparing two compatible resource footprints (#360). */
export interface ResourceFootprintComparison {
  /** Identification of the `before` sample. */
  before: {
    label: string;
    contractId?: string;
    ledger?: number;
    network?: string;
  };
  /** Identification of the `after` sample. */
  after: {
    label: string;
    contractId?: string;
    ledger?: number;
    network?: string;
  };
  /** Per-metric comparisons, in a fixed reporting order. */
  metrics: ResourceFootprintMetricComparison[];
  /** Metric keys lacking a measurement on at least one side. */
  missingMeasurements: ResourceFootprintMetricKey[];
  /** Metric keys that increased between the two samples. */
  increased: ResourceFootprintMetricKey[];
  /** Metric keys that decreased between the two samples. */
  decreased: ResourceFootprintMetricKey[];
  /** True when any compute or storage metric increased (fee excluded). */
  resourceUseIncreased: boolean;
}

interface MetricDescriptor {
  key: ResourceFootprintMetricKey;
  label: string;
  unit: ResourceFootprintMetricUnit;
  read(sample: ResourceFootprintSample): number | undefined;
}

function parseFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

const METRIC_DESCRIPTORS: readonly MetricDescriptor[] = [
  {
    key: "instructions",
    label: "CPU instructions",
    unit: "cpu-instructions",
    read: (sample) =>
      parseFiniteNumber(sample.resourceUsage?.instructions ?? undefined),
  },
  {
    key: "readBytes",
    label: "Ledger bytes read",
    unit: "bytes",
    read: (sample) => parseFiniteNumber(sample.resourceUsage?.readBytes ?? undefined),
  },
  {
    key: "writeBytes",
    label: "Ledger bytes written",
    unit: "bytes",
    read: (sample) => parseFiniteNumber(sample.resourceUsage?.writeBytes ?? undefined),
  },
  {
    key: "readLedgerEntries",
    label: "Ledger entries read",
    unit: "ledger-entries",
    read: (sample) =>
      parseFiniteNumber(sample.resourceUsage?.readLedgerEntries ?? undefined),
  },
  {
    key: "writeLedgerEntries",
    label: "Ledger entries written",
    unit: "ledger-entries",
    read: (sample) =>
      parseFiniteNumber(sample.resourceUsage?.writeLedgerEntries ?? undefined),
  },
  {
    key: "fee",
    label: "Estimated fee",
    unit: "stroops",
    read: (sample) => parseFiniteNumber(sample.fee ?? undefined),
  },
];

const COMPUTE_AND_STORAGE_KEYS: readonly ResourceFootprintMetricKey[] = [
  "instructions",
  "readBytes",
  "writeBytes",
  "readLedgerEntries",
  "writeLedgerEntries",
];

function isResourceFootprintSample(value: unknown): value is ResourceFootprintSample {
  if (typeof value !== "object" || value === null) return false;
  const sample = value as Partial<ResourceFootprintSample>;
  return (
    typeof sample.label === "string" &&
    sample.label.trim() !== "" &&
    typeof sample.resourceUsage === "object" &&
    sample.resourceUsage !== null
  );
}

function sampleIdentity(
  sample: ResourceFootprintSample,
): ResourceFootprintComparison["before"] {
  return {
    label: sample.label,
    ...(sample.context?.contractId !== undefined
      ? { contractId: sample.context.contractId }
      : {}),
    ...(sample.context?.ledger !== undefined
      ? { ledger: sample.context.ledger }
      : {}),
    ...(sample.context?.network !== undefined
      ? { network: sample.context.network }
      : {}),
  };
}

/**
 * Build a footprint sample from a `simulateTransaction` result (#360).
 *
 * The simulation's ledger sequence and the network it ran against are recorded
 * when supplied, so the comparison can state which ledger state produced each
 * side. Failed simulations and successful simulations that carried no resource
 * usage both return typed errors — a footprint without measurements cannot be
 * compared honestly.
 */
export function footprintFromSimulation(
  label: string,
  simResult: SimulateTransactionResult,
  context?: ResourceFootprintSampleContext,
): SorokitResult<ResourceFootprintSample> {
  if (typeof label !== "string" || label.trim() === "") {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Footprint sample label must be a non-empty string identifying the source (e.g. \"before-refactor\").",
    );
  }
  if (typeof simResult !== "object" || simResult === null) {
    return err(
      SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
      "Cannot build a resource footprint from a missing simulation result.",
    );
  }
  if (simResult.success !== true) {
    return err(
      SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
      `Cannot build a resource footprint from a failed simulation${simResult.error !== undefined ? `: ${simResult.error}` : "."} Fix the failing invocation before comparing footprints.`,
    );
  }
  if (simResult.resourceUsage === undefined) {
    return err(
      SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
      "Simulation succeeded but reported no resource usage; re-run it with resource extraction enabled (or strict resource validation) before comparing footprints.",
    );
  }
  return ok({
    label,
    resourceUsage: simResult.resourceUsage,
    ...(simResult.fee !== undefined ? { fee: simResult.fee } : {}),
    ...(context !== undefined ? { context } : {}),
  });
}

/**
 * Compare two compatible resource footprint samples (#360).
 *
 * Every compared metric identifies its source (the two sample labels plus each
 * side's contract, ledger, and network when supplied), its unit, and its
 * availability. Measurements missing on either side are reported as
 * `missing-before` / `missing-after` / `missing` and listed in
 * `missingMeasurements`; they are never defaulted to zero. Metrics measured on
 * both sides get a signed `delta` and, when the `before` value is non-zero, a
 * `deltaPercent` with two decimals.
 *
 * Compatibility is enforced: both samples must carry a non-empty label, and when
 * both declare a contract id the ids must match — comparing footprints of two
 * different contracts produces a typed error instead of a meaningless delta.
 *
 * @returns The comparison, or a typed `INVALID_CONFIG` error
 */
export function compareResourceFootprints(
  before: ResourceFootprintSample,
  after: ResourceFootprintSample,
): SorokitResult<ResourceFootprintComparison> {
  if (!isResourceFootprintSample(before) || !isResourceFootprintSample(after)) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Both footprint samples must be objects with a non-empty `label` and a `resourceUsage` record; build them with footprintFromSimulation or an equivalent snapshot report.",
    );
  }
  if (
    before.context?.contractId !== undefined &&
    after.context?.contractId !== undefined &&
    before.context.contractId !== after.context.contractId
  ) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Cannot compare resource footprints for different contracts (before: ${before.context.contractId}, after: ${after.context.contractId}). Compare samples captured for the same contract.`,
    );
  }

  const metrics: ResourceFootprintMetricComparison[] = [];
  const missingMeasurements: ResourceFootprintMetricKey[] = [];
  const increased: ResourceFootprintMetricKey[] = [];
  const decreased: ResourceFootprintMetricKey[] = [];

  for (const descriptor of METRIC_DESCRIPTORS) {
    const beforeValue = descriptor.read(before);
    const afterValue = descriptor.read(after);

    if (beforeValue === undefined || afterValue === undefined) {
      const status: ResourceFootprintMetricStatus =
        beforeValue === undefined && afterValue === undefined
          ? "missing"
          : beforeValue === undefined
            ? "missing-before"
            : "missing-after";
      missingMeasurements.push(descriptor.key);
      metrics.push({
        key: descriptor.key,
        label: descriptor.label,
        unit: descriptor.unit,
        status,
      });
      continue;
    }

    const delta = afterValue - beforeValue;
    if (delta > 0) increased.push(descriptor.key);
    if (delta < 0) decreased.push(descriptor.key);

    const deltaPercent =
      beforeValue !== 0
        ? Number(((delta / beforeValue) * 100).toFixed(2)).toString()
        : undefined;

    metrics.push({
      key: descriptor.key,
      label: descriptor.label,
      unit: descriptor.unit,
      status: "measured",
      before: String(beforeValue),
      after: String(afterValue),
      delta: String(delta),
      ...(deltaPercent !== undefined ? { deltaPercent } : {}),
    });
  }

  return ok({
    before: sampleIdentity(before),
    after: sampleIdentity(after),
    metrics,
    missingMeasurements,
    increased,
    decreased,
    resourceUseIncreased: COMPUTE_AND_STORAGE_KEYS.some((key) =>
      increased.includes(key),
    ),
  });
}
