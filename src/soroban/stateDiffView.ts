/**
 * Readable contract state diff view (#345).
 *
 * Converts raw XDR-level {@link ContractStateDiff} results from
 * `diffContractState()` into a structured, developer-readable presentation
 * that clearly indicates added, removed, and changed entries while always
 * retaining original base64 XDR values and handling undecodable payloads
 * safely without silently omitting any data.
 */

import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type {
  ContractStateChange,
  ContractStateDiff,
  ContractStateEntry,
  StateChangeKind,
} from "./stateSnapshots";

// ─── Types ────────────────────────────────────────────────────────────────────

export type DecodedValueStatus = "decoded" | "undecodable";

/** Decoded representation of a single XDR key or value, always retaining raw XDR. */
export interface ReadableXdrValue {
  /** Original encoded XDR string — never modified or omitted. */
  rawXdr: string;
  /** Whether XDR decoding succeeded or fell back safely. */
  status: DecodedValueStatus;
  /** Native JS representation when decoding succeeded. */
  decoded?: unknown;
  /** Human-readable, JSON/BigInt-safe formatted display string. */
  display: string;
  /** ScVal switch type name (e.g. "scvU32", "scvSymbol", "scvMap") when decoded. */
  scValType?: string;
  /** Explicit error message when decoding failed. */
  decodeError?: string;
  /** Optional ledger sequence where this state entry was last modified. */
  lastModifiedLedger?: number;
}

/** A single structured entry in the readable contract state diff view. */
export interface ReadableContractStateDiffEntry {
  kind: StateChangeKind;
  /** Accessible non-color change prefix: "+" (added), "-" (removed), "~" (changed). */
  changeSymbol: "+" | "-" | "~";
  /** Accessible label summarizing the change for screen readers and keyboard lists. */
  ariaLabel: string;
  /** Decoded key with original raw XDR retained. */
  key: ReadableXdrValue;
  /** Previous value (present for "removed" and "changed" entries). */
  before?: ReadableXdrValue;
  /** New value (present for "added" and "changed" entries). */
  after?: ReadableXdrValue;
  /** True when the key, before value, or after value could not be decoded as ScVal XDR. */
  hasUndecodableData: boolean;
  /** True when only `lastModifiedLedger` changed while raw encoded `value` stayed identical. */
  metadataOnlyChange: boolean;
  /** Optional ledger sequence transition for this entry. */
  ledgerChange?: {
    from?: number;
    to?: number;
  };
}

export interface ReadableContractStateDiffSummary {
  /** Total number of changes in the input diff. */
  totalChanges: number;
  /** Number of entries included in `entries` (matches `totalChanges` unless explicitly filtered). */
  displayedChanges: number;
  added: number;
  removed: number;
  changed: number;
  /** Count of displayed entries containing at least one undecodable XDR key or value. */
  undecodableEntries: number;
  /** Human-readable summary headline suitable for UI headers and aria-live announcements. */
  headline: string;
}

/** Complete structured diff view ready for devtools panels, CLI output, or web UIs. */
export interface ReadableContractStateDiff {
  contractId: string;
  beforeDigest: string;
  afterDigest: string;
  summary: ReadableContractStateDiffSummary;
  entries: readonly ReadableContractStateDiffEntry[];
  /** Explicit list of active filters when `filterKinds` was passed; undefined when unfiltered. */
  appliedKindFilter?: readonly StateChangeKind[];
  /** Plain-text diff rendering with raw XDR preserved for copy/paste and terminal inspection. */
  textReport: string;
}

export interface ContractStateDiffViewOptions {
  /**
   * Optional explicit filter by change kind. When provided, `summary.totalChanges`
   * still reports the full unfiltered count so callers always know if entries were filtered.
   */
  filterKinds?: readonly StateChangeKind[];
  /** Include original base64 XDR lines in `textReport`. Default: `true`. */
  includeRawXdrInText?: boolean;
  /**
   * Optional custom XDR decoder override (useful for custom contract types or tests).
   * Throwing or returning `{ ok: false, error }` falls back safely to `"undecodable"`.
   */
  decodeXdr?: (rawXdr: string) => { value: unknown; scValType?: string };
}

// ─── Safe Decoding & Formatting Helpers ───────────────────────────────────────

function serializeDisplayValue(value: unknown): string {
  if (typeof value === "bigint") {
    return `${value.toString()}n`;
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (value === undefined) {
    return "undefined";
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `0x${Buffer.from(value).toString("hex")}`;
  }

  try {
    return JSON.stringify(value, (_key, nested) => {
      if (typeof nested === "bigint") return `${nested.toString()}n`;
      if (nested instanceof Uint8Array || Buffer.isBuffer(nested)) {
        return `0x${Buffer.from(nested).toString("hex")}`;
      }
      if (nested instanceof Map) {
        return Object.fromEntries(nested.entries());
      }
      return nested;
    });
  } catch {
    return String(value);
  }
}

function defaultDecodeScValXdr(rawXdr: string): { value: unknown; scValType: string } {
  if (typeof rawXdr !== "string" || rawXdr.trim().length === 0) {
    throw new Error("Empty XDR payload");
  }
  // Reject non-base64 strings before handing to XDR reader to avoid misleading partial parses.
  const trimmed = rawXdr.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) || trimmed.length % 4 !== 0) {
    throw new Error("Value is not valid base64-encoded ScVal XDR");
  }
  const scVal = xdr.ScVal.fromXDR(trimmed, "base64");
  const scValType = scVal.switch().name;
  const decoded = scValToNative(scVal);
  return { value: decoded, scValType };
}

/**
 * Decode a single base64 XDR string safely, always preserving `rawXdr`.
 * Never throws and never omits data on decode failure.
 */
export function decodeXdrStateValue(
  rawXdr: string,
  options?: {
    lastModifiedLedger?: number;
    decodeXdr?: (raw: string) => { value: unknown; scValType?: string };
  },
): ReadableXdrValue {
  const decoder = options?.decodeXdr ?? defaultDecodeScValXdr;
  try {
    const result = decoder(rawXdr);
    return {
      rawXdr,
      status: "decoded",
      decoded: result.value,
      display: serializeDisplayValue(result.value),
      ...(result.scValType !== undefined ? { scValType: result.scValType } : {}),
      ...(options?.lastModifiedLedger !== undefined
        ? { lastModifiedLedger: options.lastModifiedLedger }
        : {}),
    };
  } catch (cause) {
    const decodeError = cause instanceof Error ? cause.message : String(cause);
    return {
      rawXdr,
      status: "undecodable",
      display: `[undecodable XDR] ${rawXdr}`,
      decodeError,
      ...(options?.lastModifiedLedger !== undefined
        ? { lastModifiedLedger: options.lastModifiedLedger }
        : {}),
    };
  }
}

function decodeEntryValue(
  entry: ContractStateEntry | undefined,
  decodeXdr?: (raw: string) => { value: unknown; scValType?: string },
): ReadableXdrValue | undefined {
  if (!entry) return undefined;
  return decodeXdrStateValue(entry.value, {
    ...(entry.lastModifiedLedger !== undefined
      ? { lastModifiedLedger: entry.lastModifiedLedger }
      : {}),
    ...(decodeXdr !== undefined ? { decodeXdr } : {}),
  });
}

function symbolForKind(kind: StateChangeKind): "+" | "-" | "~" {
  if (kind === "added") return "+";
  if (kind === "removed") return "-";
  return "~";
}

function buildEntryAriaLabel(
  kind: StateChangeKind,
  key: ReadableXdrValue,
  before: ReadableXdrValue | undefined,
  after: ReadableXdrValue | undefined,
  metadataOnlyChange: boolean,
): string {
  const keyText = key.status === "decoded" ? key.display : `undecodable key ${key.rawXdr}`;
  if (kind === "added") {
    return `Added entry ${keyText} with value ${after?.display ?? "missing"}`;
  }
  if (kind === "removed") {
    return `Removed entry ${keyText} (previous value ${before?.display ?? "missing"})`;
  }
  if (metadataOnlyChange) {
    return `Changed metadata for entry ${keyText} (ledger ${before?.lastModifiedLedger ?? "unknown"} to ${after?.lastModifiedLedger ?? "unknown"})`;
  }
  return `Changed entry ${keyText} from ${before?.display ?? "missing"} to ${after?.display ?? "missing"}`;
}

function transformChange(
  change: ContractStateChange,
  decodeXdr?: (raw: string) => { value: unknown; scValType?: string },
): ReadableContractStateDiffEntry {
  const key = decodeXdrStateValue(
    change.key,
    decodeXdr !== undefined ? { decodeXdr } : undefined,
  );
  const before = decodeEntryValue(change.before, decodeXdr);
  const after = decodeEntryValue(change.after, decodeXdr);

  const hasUndecodableData =
    key.status === "undecodable" ||
    before?.status === "undecodable" ||
    after?.status === "undecodable";

  const metadataOnlyChange =
    change.kind === "changed" &&
    change.before !== undefined &&
    change.after !== undefined &&
    change.before.value === change.after.value &&
    change.before.lastModifiedLedger !== change.after.lastModifiedLedger;

  const hasLedgerInfo =
    change.before?.lastModifiedLedger !== undefined ||
    change.after?.lastModifiedLedger !== undefined;

  return {
    kind: change.kind,
    changeSymbol: symbolForKind(change.kind),
    ariaLabel: buildEntryAriaLabel(
      change.kind,
      key,
      before,
      after,
      metadataOnlyChange,
    ),
    key,
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
    hasUndecodableData,
    metadataOnlyChange,
    ...(hasLedgerInfo
      ? {
          ledgerChange: {
            ...(change.before?.lastModifiedLedger !== undefined
              ? { from: change.before.lastModifiedLedger }
              : {}),
            ...(change.after?.lastModifiedLedger !== undefined
              ? { to: change.after.lastModifiedLedger }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * Render a {@link ReadableContractStateDiff} as an accessible plain-text diff report.
 * Always retains raw XDR values when `includeRawXdr` is true (default).
 */
export function formatContractStateDiffText(
  view: Omit<ReadableContractStateDiff, "textReport">,
  options: { includeRawXdr?: boolean } = {},
): string {
  const includeRawXdr = options.includeRawXdr ?? true;
  const lines: string[] = [
    `Contract: ${view.contractId}`,
    `Snapshots: ${view.beforeDigest} -> ${view.afterDigest}`,
    `Summary: ${view.summary.headline}`,
  ];

  if (view.appliedKindFilter && view.appliedKindFilter.length > 0) {
    lines.push(
      `Filter: showing ${view.summary.displayedChanges} of ${view.summary.totalChanges} changes (${view.appliedKindFilter.join(", ")})`,
    );
  }

  if (view.entries.length === 0) {
    lines.push("No state entries to display.");
    return lines.join("\n");
  }

  lines.push("");
  for (const entry of view.entries) {
    lines.push(`${entry.changeSymbol} [${entry.kind.toUpperCase()}] key: ${entry.key.display}`);
    if (includeRawXdr) {
      lines.push(`    key.rawXdr: ${entry.key.rawXdr}`);
    }
    if (entry.key.status === "undecodable" && entry.key.decodeError) {
      lines.push(`    key.decodeError: ${entry.key.decodeError}`);
    }
    if (entry.before) {
      lines.push(`    before: ${entry.before.display}`);
      if (includeRawXdr) {
        lines.push(`    before.rawXdr: ${entry.before.rawXdr}`);
      }
      if (entry.before.status === "undecodable" && entry.before.decodeError) {
        lines.push(`    before.decodeError: ${entry.before.decodeError}`);
      }
    }
    if (entry.after) {
      lines.push(`    after:  ${entry.after.display}`);
      if (includeRawXdr) {
        lines.push(`    after.rawXdr: ${entry.after.rawXdr}`);
      }
      if (entry.after.status === "undecodable" && entry.after.decodeError) {
        lines.push(`    after.decodeError: ${entry.after.decodeError}`);
      }
    }
    if (entry.ledgerChange) {
      lines.push(
        `    ledger: ${entry.ledgerChange.from ?? "none"} -> ${entry.ledgerChange.to ?? "none"}`,
      );
    }
  }

  return lines.join("\n");
}

const VALID_KINDS = new Set<StateChangeKind>(["added", "removed", "changed"]);

/**
 * Build a developer-readable diff presentation from a raw {@link ContractStateDiff} (#345).
 *
 * - Indicates added (`+`), removed (`-`), and changed (`~`) entries.
 * - Decodes ScVal XDR values while retaining original encoded XDR strings.
 * - Handles undecodable values safely without throwing or silently omitting entries.
 * - Fails explicitly with `SorokitErrorCode.VALIDATION` if the input diff is malformed.
 */
export function buildContractStateDiffView(
  diff: ContractStateDiff,
  options: ContractStateDiffViewOptions = {},
): SorokitResult<ReadableContractStateDiff> {
  if (!diff || typeof diff !== "object") {
    return err(
      SorokitErrorCode.VALIDATION,
      "Contract state diff must be an object.",
    );
  }
  if (typeof diff.contractId !== "string" || diff.contractId.trim().length === 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "Contract state diff must include a non-empty contractId.",
    );
  }
  if (!Array.isArray(diff.changes)) {
    return err(
      SorokitErrorCode.VALIDATION,
      "Contract state diff must include a changes array.",
    );
  }

  let kindFilterSet: Set<StateChangeKind> | undefined;
  if (options.filterKinds !== undefined) {
    for (const kind of options.filterKinds) {
      if (!VALID_KINDS.has(kind)) {
        return err(
          SorokitErrorCode.VALIDATION,
          `Unsupported diff change kind filter "${String(kind)}". Expected "added", "removed", or "changed".`,
        );
      }
    }
    kindFilterSet = new Set(options.filterKinds);
  }

  const allEntries: ReadableContractStateDiffEntry[] = [];
  for (const change of diff.changes) {
    if (!change || typeof change !== "object" || !VALID_KINDS.has(change.kind)) {
      return err(
        SorokitErrorCode.VALIDATION,
        "Contract state diff contains an invalid change entry.",
      );
    }
    allEntries.push(transformChange(change, options.decodeXdr));
  }

  const entries = kindFilterSet
    ? allEntries.filter((entry) => kindFilterSet.has(entry.kind))
    : allEntries;

  const added = allEntries.filter((e) => e.kind === "added").length;
  const removed = allEntries.filter((e) => e.kind === "removed").length;
  const changed = allEntries.filter((e) => e.kind === "changed").length;
  const undecodableEntries = entries.filter((e) => e.hasUndecodableData).length;

  const headline =
    allEntries.length === 0
      ? "No contract state changes detected."
      : `${allEntries.length} state change${allEntries.length === 1 ? "" : "s"} (+${added} added, -${removed} removed, ~${changed} changed${
          undecodableEntries > 0
            ? `, ${undecodableEntries} with undecodable XDR`
            : ""
        })`;

  const baseView: Omit<ReadableContractStateDiff, "textReport"> = {
    contractId: diff.contractId,
    beforeDigest: diff.beforeDigest,
    afterDigest: diff.afterDigest,
    summary: {
      totalChanges: allEntries.length,
      displayedChanges: entries.length,
      added,
      removed,
      changed,
      undecodableEntries,
      headline,
    },
    entries,
    ...(options.filterKinds !== undefined
      ? { appliedKindFilter: [...options.filterKinds] }
      : {}),
  };

  const textReport = formatContractStateDiffText(baseView, {
    includeRawXdr: options.includeRawXdrInText ?? true,
  });

  return ok({
    ...baseView,
    textReport,
  });
}
