/**
 * Invocation tree authorization diagnostics (#359).
 *
 * Maps the authorization entries from a Soroban simulation response into a
 * structured tree, surfacing which invocations are missing credentials or
 * have mismatched credential data before the user is asked to sign.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { inspectAuthEntry } from "./authEntryInspector";
import type { AuthEntryCredential } from "./authEntryInspector";

// ─── Types ────────────────────────────────────────────────────────────────────

/** Relationship of a node within the invocation tree. */
export type InvocationNodeRelationship = "root" | "nested";

/** Authorization status for one node in the invocation tree. */
export type InvocationAuthStatus = "signed" | "missing" | "mismatched" | "source_account";

/** A single node in the invocation authorization tree. */
export interface InvocationTreeNode {
  /** Stable relationship path from the root invocation. */
  id: string;
  /** Parent invocation id, or null for the root. */
  parentId: string | null;
  /** Diagnostic path, for example "root.0". */
  path: string;
  /** Contract address (hex or C-strkey). */
  contractId: string;
  /** Function name being invoked. */
  functionName: string;
  /** Public argument values surfaced by the auth entry, if available. */
  args: unknown[];
  /** Depth from the root invocation (0 = root). */
  depth: number;
  /** Whether this is the root or a nested invocation. */
  relationship: InvocationNodeRelationship;
  /** Authorization status for this node. */
  authStatus: InvocationAuthStatus;
  /** Nonce for Soroban credential nodes; null for source-account or missing. */
  nonce: bigint | null;
  /** Expiration ledger for this node's credential; null when not available. */
  expirationLedger: number | null;
  /** Credential type string (e.g. "scCredentialsSoroban", "scCredentialsSourceAccount"). */
  credentialType: string;
}

/** Full diagnostic result for an invocation authorization tree. */
export interface InvocationTreeDiagnostic {
  /** All nodes in the tree, root first (depth-first order). */
  nodes: InvocationTreeNode[];
  /** Nodes that are missing authorization credentials. */
  missingAuth: InvocationTreeNode[];
  /** Nodes that have mismatched credential data. */
  mismatchedAuth: InvocationTreeNode[];
  /** Whether all nodes have acceptable authorization. */
  fullyAuthorized: boolean;
  /** Total node count (root + all nested). */
  totalInvocations: number;
  /** Summary message describing the authorization state. */
  summary: string;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function determineAuthStatus(
  credential: AuthEntryCredential,
  missingCredentials: string[],
): InvocationAuthStatus {
  const { credentialType, nonce, functionName } = credential;

  if (credentialType.includes("SourceAccount")) {
    return "source_account";
  }

  if (missingCredentials.includes(functionName) || !credentialType || credentialType === "unknown") {
    return "missing";
  }

  if (credentialType.includes("Soroban")) {
    return nonce !== null ? "signed" : "mismatched";
  }

  // Unknown credential type with no nonce — treat as missing
  return "missing";
}

function credentialToNode(
  credential: AuthEntryCredential,
  relationship: InvocationNodeRelationship,
  depth: number,
  missingCredentials: string[],
  id: string,
  parentId: string | null,
  path: string,
): InvocationTreeNode {
  return {
    id,
    parentId,
    path,
    contractId: credential.contractId,
    functionName: credential.functionName,
    args: credential.args,
    depth,
    relationship,
    authStatus: determineAuthStatus(credential, missingCredentials),
    nonce: credential.nonce,
    expirationLedger: credential.expirationLedger,
    credentialType: credential.credentialType,
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Build a structured authorization tree diagnostic from simulation auth entries.
 *
 * Accepts the array of auth entries returned by a Soroban simulation response
 * and maps each one into a typed tree node, classifying each invocation's
 * authorization status. Never throws.
 *
 * ```ts
 * const diag = buildInvocationTreeDiagnostic(sim.data.authEntries ?? []);
 * if (diag.status === "error") throw new Error(diag.error.message);
 *
 * const { fullyAuthorized, missingAuth, summary } = diag.data;
 * console.log(summary);
 * for (const node of missingAuth) {
 *   console.warn(`Missing: ${node.contractId}::${node.functionName}`);
 * }
 * ```
 *
 * @param authEntries - Auth entries from a simulation response.
 * @returns A {@link SorokitResult} wrapping an {@link InvocationTreeDiagnostic}.
 */
export function buildInvocationTreeDiagnostic(
  authEntries: unknown[],
): SorokitResult<InvocationTreeDiagnostic> {
  try {
    if (!Array.isArray(authEntries)) {
      return err(SorokitErrorCode.INVALID_CONFIG, "authEntries must be an array");
    }

    const nodes: InvocationTreeNode[] = [];

    for (let entryIndex = 0; entryIndex < authEntries.length; entryIndex += 1) {
      const entry = authEntries[entryIndex];
      try {
        const inspection = inspectAuthEntry(entry);
        const { credentials, nestedInvocations, missingCredentials } = inspection;

        for (const credential of credentials) {
          const id = `${entryIndex}:root`;
          nodes.push(
            credentialToNode(
              credential,
              "root",
              0,
              missingCredentials,
              id,
              null,
              "root",
            ),
          );
        }

        for (let nestedIndex = 0; nestedIndex < nestedInvocations.length; nestedIndex += 1) {
          const nested = nestedInvocations[nestedIndex]!;
          const rootId = `${entryIndex}:root`;
          const path = `root.${nestedIndex}`;
          nodes.push(
            credentialToNode(
              nested,
              "nested",
              1,
              missingCredentials,
              `${entryIndex}:${path}`,
              rootId,
              path,
            ),
          );
        }

        // Surface any entries that could not be resolved at all
        for (const missing of missingCredentials) {
          if (missing === "rootInvocation" || missing === "unknown") {
            // Only add a synthetic missing node if no credentials were collected
            // from this entry (avoids double-counting)
            if (credentials.length === 0) {
              nodes.push({
                id: `${entryIndex}:${missing}`,
                parentId: null,
                path: "root",
                contractId: "",
                functionName: missing === "rootInvocation" ? "" : "",
                args: [],
                depth: 0,
                relationship: "root",
                authStatus: "missing",
                nonce: null,
                expirationLedger: null,
                credentialType: "unknown",
              });
            }
          }
        }
      } catch {
        // Per-entry errors degrade gracefully; skip this entry
      }
    }

    const missingAuth = nodes.filter(n => n.authStatus === "missing");
    const mismatchedAuth = nodes.filter(n => n.authStatus === "mismatched");
    const fullyAuthorized = missingAuth.length === 0 && mismatchedAuth.length === 0;
    const totalInvocations = nodes.length;

    const summary = fullyAuthorized
      ? `All ${totalInvocations} invocation(s) are authorized.`
      : `Authorization incomplete: ${missingAuth.length} missing, ${mismatchedAuth.length} mismatched across ${totalInvocations} invocation(s).`;

    return ok({
      nodes,
      missingAuth,
      mismatchedAuth,
      fullyAuthorized,
      totalInvocations,
      summary,
    });
  } catch {
    return err(SorokitErrorCode.INVALID_CONFIG, "authEntries must be an array");
  }
}

/**
 * Format an invocation tree diagnostic as a human-readable multi-line string.
 *
 * Useful for logging during development and debugging. Never throws.
 *
 * ```ts
 * console.log(formatInvocationTreeDiagnostic(diag.data));
 * ```
 *
 * @param diagnostic - A result from {@link buildInvocationTreeDiagnostic}.
 * @returns A multi-line string representation of the tree.
 */
export function formatInvocationTreeDiagnostic(
  diagnostic: InvocationTreeDiagnostic,
): string {
  try {
    const lines: string[] = [];

    for (const node of diagnostic.nodes) {
      const indent = "  ".repeat(node.depth);
      const contract = node.contractId || "(unknown)";
      const fn = node.functionName || "(unknown)";
      lines.push(`${indent}[${node.relationship}] ${contract}::${fn} — ${node.authStatus}`);
    }

    lines.push(diagnostic.summary);
    return lines.join("\n");
  } catch {
    return diagnostic.summary ?? "";
  }
}
