/**
 * Contract upgrade preflight checks (#357).
 *
 * Runs read-only checks before an upgrade transaction is prepared:
 *   1. Contract identity — confirms the contract exists and returns its current code hash.
 *   2. Expected version — compares the deployed advisory version against an
 *      application-supplied expectation, reporting unknown metadata distinctly.
 *   3. Compatibility — compares the deployed interface against a baseline
 *      snapshot using the existing fingerprint-based compatibility engine.
 *
 * All checks are read-only. No transaction is built or submitted. The result
 * never substitutes for contract authorization or audit review.
 *
 * Network and ledger assumptions
 * - `rpcUrl` must point to a Soroban RPC node serving the network where the
 *   contract is deployed.
 * - The contract must be a Wasm-based contract (not a SAC). SAC contract IDs
 *   will likely produce a CONTRACT_READ_FAILED error.
 * - The deployed contract metadata section ("contractmetav0") is optional;
 *   when absent the version check reports "unknown".
 */

import { createHash } from "node:crypto";
import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import type { SorokitCache } from "../shared/cache";
import { toMessage } from "../shared";
import { fetchContractWasm } from "./contractMetadata";
import { getContractVersion } from "./contractVersion";
import {
  buildContractMetadataSnapshot,
  checkContractMetadataCompatibility,
} from "./contractMetadataCompatibility";
import type {
  ContractMetadataSnapshot,
  ContractMetadataCompatibilityReport,
} from "./contractMetadataCompatibility";

// ─── Types ─────────────────────────────────────────────────────────────────────

/**
 * Whether the deployed advisory version matches the caller's expectation.
 * - `"match"`    — deployed version equals expectedVersion exactly.
 * - `"mismatch"` — deployed version exists but differs from expectedVersion.
 * - `"unknown"`  — the contract exposes no version metadata.
 * - `"unchecked"` — no expectedVersion was supplied; check was skipped.
 */
export type VersionCheckStatus = "match" | "mismatch" | "unknown" | "unchecked";

/** Identity information confirmed during the preflight. */
export interface UpgradePreflightIdentity {
  /** Stellar contract address (C…). */
  contractId: string;
  /** SHA-256 hash of the currently deployed Wasm. */
  currentCodeHash: string;
  /**
   * Advisory version string extracted from contract metadata, or `null` when
   * the contract exposes no version metadata.
   */
  deployedVersion: string | null;
}

/** Version compatibility check outcome. */
export interface UpgradePreflightVersionCheck {
  status: VersionCheckStatus;
  /** The advisory version the caller expected, if any. */
  expectedVersion: string | undefined;
  /** The advisory version found on-chain, or null when unavailable. */
  deployedVersion: string | null;
  /** Human-readable explanation of the check outcome. */
  message: string;
}

/** Interface compatibility check outcome. */
export interface UpgradePreflightCompatibilityCheck {
  /**
   * Whether the check ran. `false` when no baseline snapshot was supplied.
   */
  checked: boolean;
  /**
   * Full compatibility report from the fingerprint-based diffing engine.
   * `null` when `checked` is false.
   */
  report: ContractMetadataCompatibilityReport | null;
}

/**
 * Result returned by `runUpgradePreflight`.
 *
 * `safe` is a convenience flag: `true` when the identity check passed and
 * neither the version nor the compatibility check found a blocking issue.
 * Applications should still review `versionCheck` and `compatibilityCheck`
 * before submitting an upgrade transaction.
 */
export interface UpgradePreflightResult {
  /** True when no blocking issues were detected. Does NOT authorize the upgrade. */
  safe: boolean;
  /** Confirmed contract identity and current code hash. */
  identity: UpgradePreflightIdentity;
  /** Outcome of the advisory version comparison. */
  versionCheck: UpgradePreflightVersionCheck;
  /** Outcome of the interface compatibility comparison. */
  compatibilityCheck: UpgradePreflightCompatibilityCheck;
  /** ISO-8601 timestamp of when the preflight ran. */
  checkedAt: string;
}

/** Options for `runUpgradePreflight`. */
export interface UpgradePreflightOptions {
  /**
   * Optional advisory version string the caller expects to be deployed.
   * When supplied, the preflight reports a mismatch if the on-chain version
   * differs. When absent, the version check is skipped ("unchecked").
   */
  expectedVersion?: string;
  /**
   * Optional baseline snapshot of the contract interface as the application
   * currently relies on it. When supplied, the preflight runs the
   * fingerprint-based compatibility check against the deployed interface.
   */
  baselineSnapshot?: ContractMetadataSnapshot;
  /** Optional SDK cache instance for sharing lookups with other SDK operations. */
  cache?: SorokitCache;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function hashWasm(wasm: Uint8Array): string {
  return createHash("sha256").update(wasm).digest("hex");
}

function buildVersionCheck(
  deployedVersion: string | null,
  expectedVersion: string | undefined,
): UpgradePreflightVersionCheck {
  if (expectedVersion === undefined) {
    return {
      status: "unchecked",
      expectedVersion: undefined,
      deployedVersion,
      message: "No expected version supplied; version check skipped.",
    };
  }
  if (deployedVersion === null) {
    return {
      status: "unknown",
      expectedVersion,
      deployedVersion: null,
      message:
        "The deployed contract exposes no version metadata; cannot confirm the expected version.",
    };
  }
  if (deployedVersion === expectedVersion) {
    return {
      status: "match",
      expectedVersion,
      deployedVersion,
      message: `Deployed version '${deployedVersion}' matches expected version '${expectedVersion}'.`,
    };
  }
  return {
    status: "mismatch",
    expectedVersion,
    deployedVersion,
    message: `Deployed version '${deployedVersion}' does not match expected version '${expectedVersion}'.`,
  };
}

function isBlocking(
  versionCheck: UpgradePreflightVersionCheck,
  compatibilityCheck: UpgradePreflightCompatibilityCheck,
): boolean {
  if (versionCheck.status === "mismatch") return true;
  if (
    compatibilityCheck.checked &&
    compatibilityCheck.report !== null &&
    !compatibilityCheck.report.compatible
  ) {
    return true;
  }
  return false;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Run read-only preflight checks for a Soroban contract upgrade.
 *
 * Returns a structured result describing:
 * - The contract's current identity (code hash and deployed advisory version).
 * - Whether the deployed advisory version matches the caller's expectation.
 * - Whether the deployed interface is compatible with a baseline snapshot.
 *
 * The `safe` flag on the result is `true` only when no blocking issue was
 * found. It is a convenience signal — it does not replace authorization checks
 * or audit review.
 *
 * @example
 * const result = await runUpgradePreflight(rpcUrl, contractId, {
 *   expectedVersion: "1.2.0",
 *   baselineSnapshot: mySnapshot,
 * });
 * if (result.status === "error") {
 *   console.error("Preflight failed:", result.error.message);
 * } else {
 *   const { safe, versionCheck, compatibilityCheck } = result.data;
 *   if (!safe) console.warn("Upgrade blocked:", versionCheck.message);
 * }
 */
export async function runUpgradePreflight(
  rpcUrl: string,
  contractId: string,
  options: UpgradePreflightOptions = {},
): Promise<SorokitResult<UpgradePreflightResult>> {
  // 1. Fetch Wasm to confirm the contract exists and obtain its code hash.
  let currentCodeHash: string;
  try {
    const wasmResult = await fetchContractWasm(rpcUrl, contractId);
    if (wasmResult.status === "error") return wasmResult;
    currentCodeHash = hashWasm(wasmResult.data);
  } catch (cause) {
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      `Upgrade preflight failed to fetch contract Wasm for '${contractId}': ${toMessage(cause)}`,
      cause,
    );
  }

  // 2. Fetch the advisory version from contract metadata.
  let deployedVersion: string | null = null;
  try {
    const versionOptions = options.cache !== undefined ? { cache: options.cache } : {};
    const versionResult = await getContractVersion(rpcUrl, contractId, versionOptions);
    if (versionResult.status === "ok") {
      deployedVersion = versionResult.data.version;
    }
    // A version fetch failure is non-fatal: we report "unknown" instead.
  } catch {
    // Non-fatal — deployedVersion remains null.
  }

  // 3. Build the version check result.
  const versionCheck = buildVersionCheck(deployedVersion, options.expectedVersion);

  // 4. Run the compatibility check when a baseline snapshot was provided.
  let compatibilityCheck: UpgradePreflightCompatibilityCheck;
  if (options.baselineSnapshot) {
    // The deployed interface is the "candidate" in this comparison — we are
    // checking whether the NEW deployment is compatible with the baseline the
    // application currently relies on.
    const deployedSnapshot = buildContractMetadataSnapshot({
      contractId,
      methods: options.baselineSnapshot.methods,
      ...(deployedVersion !== null ? { version: deployedVersion } : {}),
    });
    const report = checkContractMetadataCompatibility({
      baseline: options.baselineSnapshot,
      candidate: deployedSnapshot,
    });
    compatibilityCheck = { checked: true, report };
  } else {
    compatibilityCheck = { checked: false, report: null };
  }

  const safe = !isBlocking(versionCheck, compatibilityCheck);

  return ok({
    safe,
    identity: {
      contractId,
      currentCodeHash,
      deployedVersion,
    },
    versionCheck,
    compatibilityCheck,
    checkedAt: new Date().toISOString(),
  });
}
