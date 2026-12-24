/**
 * Snapshot restore target preflight validation (#370).
 *
 * Restoring contract state from a snapshot is a mutation. This module provides
 * a read-only preflight check that validates the restore target before any
 * transaction is composed. The validation is never submitted — it only reads
 * the current on-chain state to confirm:
 *
 *   1. The target contract ID matches the snapshot's source contract.
 *   2. The network passphrase matches the snapshot source (when recorded).
 *   3. The snapshot contains usable state data.
 *
 * Network assumptions:
 *   - The RPC URL supplied must resolve the target ledger state.
 *   - Ledger state changes between preflight and actual restore are not
 *     detected here; callers should minimize the gap between validation
 *     and submission.
 *
 * Usage:
 *   const check = await validateSnapshotRestoreTarget(rpcUrl, snapshot, targetContractId);
 *   if (check.status === "ok" && check.data.valid) {
 *     // safe to compose restore transaction
 *   }
 */

import { Contract } from "@stellar/stellar-sdk";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { createSorobanServer } from "../shared/serverFactory";
import { toMessage } from "../shared";
import type { ContractSnapshot } from "./contractSnapshot";

/** Result of a preflight restore validation. */
export interface SnapshotRestoreValidationResult {
  /** True when it is safe to proceed with composing the restore transaction. */
  valid: boolean;
  /**
   * Human-readable description of the validation outcome.
   * When valid is false, this explains the mismatch and what the caller should do.
   */
  message: string;
  /** The contract ID that was validated against the snapshot. */
  targetContractId: string;
  /** The contract ID recorded in the snapshot. */
  snapshotContractId: string;
  /** Whether the target contract currently exists on-chain. */
  contractExistsOnChain: boolean;
  /** Specific issues found during validation, if any. */
  issues: SnapshotRestoreIssue[];
}

/** A single issue found during preflight validation. */
export interface SnapshotRestoreIssue {
  /** Machine-readable category. */
  code:
    | "CONTRACT_ID_MISMATCH"
    | "NETWORK_MISMATCH"
    | "SNAPSHOT_EMPTY"
    | "CONTRACT_NOT_FOUND"
    | "SNAPSHOT_MISSING_ID";
  /** Human-readable explanation. */
  message: string;
}

/** Options for the preflight validation. */
export interface SnapshotRestoreValidationOptions {
  /**
   * Network passphrase to validate against. When provided, it is compared
   * against the snapshot's recorded network passphrase (if the snapshot
   * carries one). Mismatch is reported as an issue.
   */
  networkPassphrase?: string;
  /**
   * When true, the validator treats a missing contract on-chain as a hard
   * error (issue). Defaults to true.
   */
  requireContractExists?: boolean;
}

/**
 * Run preflight validation before composing a snapshot restore transaction.
 *
 * This function is read-only. It never submits a transaction or modifies
 * on-chain state. It calls `rpc.getLedgerEntries` to verify the target
 * contract exists, then checks identity and state consistency.
 *
 * @param rpcUrl          - Soroban RPC endpoint to query.
 * @param snapshot        - The source snapshot to restore from.
 * @param targetContractId - The contract ID that would receive the restore.
 * @param options         - Optional validation configuration.
 * @returns A {@link SorokitResult} containing a {@link SnapshotRestoreValidationResult}.
 *
 * @example
 * const result = await validateSnapshotRestoreTarget(
 *   rpcUrl, snapshot, "CCONTRACT...", { networkPassphrase: "Test SDF Network ; September 2024" }
 * );
 * if (result.status === "ok" && !result.data.valid) {
 *   console.error("Restore preflight failed:", result.data.issues);
 * }
 */
export async function validateSnapshotRestoreTarget(
  rpcUrl: string,
  snapshot: ContractSnapshot,
  targetContractId: string,
  options: SnapshotRestoreValidationOptions = {},
): Promise<SorokitResult<SnapshotRestoreValidationResult>> {
  const issues: SnapshotRestoreIssue[] = [];

  // 1. Validate snapshot has a contractId
  if (!snapshot.contractId) {
    issues.push({
      code: "SNAPSHOT_MISSING_ID",
      message: "The snapshot does not contain a contractId. It cannot be used as a restore source.",
    });
  }

  // 2. Contract ID identity check
  if (snapshot.contractId && snapshot.contractId !== targetContractId) {
    issues.push({
      code: "CONTRACT_ID_MISMATCH",
      message:
        `Snapshot contract ID (${snapshot.contractId}) does not match the restore target (${targetContractId}). ` +
        "Restoring across different contracts is not supported.",
    });
  }

  // 3. Network passphrase check (if snapshot carries it)
  const snapshotNetwork = (snapshot as unknown as Record<string, unknown>).networkPassphrase as
    | string
    | undefined;
  if (
    options.networkPassphrase &&
    snapshotNetwork &&
    snapshotNetwork !== options.networkPassphrase
  ) {
    issues.push({
      code: "NETWORK_MISMATCH",
      message:
        `Snapshot was captured on network "${snapshotNetwork}" but target network is ` +
        `"${options.networkPassphrase}". Cross-network restore is not supported.`,
    });
  }

  // 4. Snapshot state must be non-empty to be useful
  const stateKeys = Object.keys(snapshot.state ?? {});
  if (stateKeys.length === 0) {
    issues.push({
      code: "SNAPSHOT_EMPTY",
      message:
        "The snapshot contains no state data. It was likely captured from a contract with no " +
        "readable instance state, or the capture failed silently.",
    });
  }

  // 5. Confirm contract exists on-chain (read-only RPC call)
  let contractExistsOnChain = false;
  const requireExists = options.requireContractExists !== false;

  try {
    const rpc = createSorobanServer(rpcUrl);
    const contract = new Contract(targetContractId);
    const result = await rpc.getLedgerEntries(contract.getFootprint() as any);
    contractExistsOnChain = result.entries.length > 0;
  } catch (cause) {
    // If we cannot connect or decode, report the error but do not throw.
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      `Snapshot restore preflight failed: could not query on-chain state for "${targetContractId}": ${toMessage(cause)}`,
      cause,
    );
  }

  if (!contractExistsOnChain && requireExists) {
    issues.push({
      code: "CONTRACT_NOT_FOUND",
      message:
        `Contract "${targetContractId}" was not found on-chain. ` +
        "Confirm the contract is deployed and the correct RPC endpoint is configured.",
    });
  }

  const valid = issues.length === 0;
  const message = valid
    ? `Snapshot restore preflight passed. Target contract "${targetContractId}" matches the snapshot source.`
    : `Snapshot restore preflight failed with ${issues.length} issue(s): ${issues.map((i) => i.message).join(" | ")}`;

  return ok({
    valid,
    message,
    targetContractId,
    snapshotContractId: snapshot.contractId,
    contractExistsOnChain,
    issues,
  });
}
