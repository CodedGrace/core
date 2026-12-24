/**
 * Multi-signature collection progress presenter (#342).
 *
 * Transforms multi-signature approval state into an accessible, explicit
 * progress view showing collected, required/pending, and failed signers,
 * threshold completion, cancellation, expiry, and unreachable-threshold
 * ("blocked") states — without ever exposing secret keys or raw signature blobs.
 */

import { StrKey } from "@stellar/stellar-sdk";
import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { formatAddress } from "../shared/utils";
import type { SigningRequest } from "./signingCoordinator";

// ─── Types ────────────────────────────────────────────────────────────────────

export type MultiSigSignerStatus = "collected" | "pending" | "failed" | "skipped";

export type MultiSigCollectionStatus =
  | "collecting"
  | "threshold_met"
  | "executed"
  | "cancelled"
  | "expired"
  | "blocked";

export interface MultiSigSignerDescriptor {
  /** Stellar Ed25519 public key (G...). Secret seeds (S...) are rejected. */
  publicKey: string;
  /** Signing weight contributed by this signer. Defaults to 1. */
  weight?: number;
  /** Optional human-friendly role or label (e.g. "Treasury CFO"). */
  label?: string;
}

export interface MultiSigSignerFailure {
  /** Human-readable reason the signer failed or declined to sign. */
  reason: string;
  /** Optional machine-readable error code (e.g. "WALLET_SIGN_REJECTED"). */
  code?: string;
  /** Optional epoch timestamp (ms) when the failure occurred. */
  failedAt?: number;
}

export interface MultiSigProgressInput {
  /** Optional stable identifier for the signing operation. */
  requestId?: string;
  /** Declared authorized signers (public keys only). */
  signers: readonly MultiSigSignerDescriptor[];
  /** Cumulative weight required to satisfy the multi-sig threshold. */
  threshold: number;
  /** Public keys of signers whose signatures have been collected. */
  collectedPublicKeys: readonly string[];
  /** Optional map of signer public key -> failure details. */
  failedSigners?: Readonly<Record<string, MultiSigSignerFailure>>;
  /** Set true when the signing operation was cancelled. */
  cancelled?: boolean;
  /** Optional reason explaining why collection was cancelled. */
  cancellationReason?: string;
  /** Set true when the signing request expired before completion. */
  expired?: boolean;
  /** Set true after the assembled multi-sig transaction was executed. */
  executed?: boolean;
}

/** Accessible presentation row for one declared signer. */
export interface MultiSigSignerProgressItem {
  /** Explicit tag confirming the identifier is public-key data, never a secret. */
  identifierType: "public_key";
  /** Full Stellar G... public key. */
  publicKey: string;
  /** Shortened display representation (e.g. "GABCD...WXYZ"). */
  displayPublicKey: string;
  /** Optional friendly role/name label. */
  label?: string;
  weight: number;
  status: MultiSigSignerStatus;
  /** Non-color text status label suitable for visual badges and screen readers. */
  statusLabel: string;
  /** Sanitized failure reason when `status === "failed"`. */
  failureReason?: string;
  /** Optional error code when `status === "failed"`. */
  failureCode?: string;
  /** Complete screen-reader description for this signer row. */
  ariaLabel: string;
}

/** Assistive-technology attributes for progressbar and live announcements. */
export interface MultiSigProgressA11y {
  role: "region";
  regionLabel: string;
  progressRole: "progressbar";
  ariaValueMin: 0;
  ariaValueMax: number;
  ariaValueNow: number;
  ariaValueText: string;
  liveRegionPoliteness: "polite" | "assertive";
  announcement: string;
}

/** Complete multi-signature collection progress model. */
export interface MultiSigProgressView {
  requestId?: string;
  status: MultiSigCollectionStatus;
  statusLabel: string;
  /** Explicit explanation of the current state (or why collection stopped). */
  statusDescription: string;
  threshold: number;
  collectedWeight: number;
  remainingWeight: number;
  totalPossibleWeight: number;
  /** Percentage of required threshold met (0–100). */
  percentComplete: number;
  thresholdMet: boolean;
  /** True when remaining pending signers can still satisfy the threshold. */
  canReachThreshold: boolean;
  counts: {
    total: number;
    collected: number;
    pending: number;
    failed: number;
    skipped: number;
  };
  signers: readonly MultiSigSignerProgressItem[];
  a11y: MultiSigProgressA11y;
}

export interface SigningRequestProgressOptions {
  requestId?: string;
  signerLabels?: Readonly<Record<string, string>>;
  failedSigners?: Readonly<Record<string, MultiSigSignerFailure>>;
  cancelled?: boolean;
  cancellationReason?: string;
  expired?: boolean;
  executed?: boolean;
}

// ─── Secret Redaction & Validation Helpers ────────────────────────────────────

const SECRET_SEED_PATTERN = /\bS[A-Z2-7]{20,}\b/g;

function looksLikeSecretSeed(value: string): boolean {
  return /^S[A-Z2-7]{20,}$/.test(value.trim());
}

function sanitizeText(text: string): string {
  return text.replace(SECRET_SEED_PATTERN, "[REDACTED_SECRET]");
}

function statusLabelForSigner(status: MultiSigSignerStatus): string {
  switch (status) {
    case "collected":
      return "Signed";
    case "pending":
      return "Awaiting signature";
    case "failed":
      return "Failed";
    case "skipped":
      return "Not required";
  }
}

function statusLabelForCollection(status: MultiSigCollectionStatus): string {
  switch (status) {
    case "collecting":
      return "Collecting signatures";
    case "threshold_met":
      return "Threshold met — ready to submit";
    case "executed":
      return "Executed";
    case "cancelled":
      return "Cancelled";
    case "expired":
      return "Expired";
    case "blocked":
      return "Blocked — threshold unreachable";
  }
}

// ─── Builders ─────────────────────────────────────────────────────────────────

/**
 * Build an accessible, secret-safe multi-signature collection progress view (#342).
 *
 * Validates all signer public keys, explicitly rejects secret seeds without
 * echoing them, computes threshold reachability, and produces ARIA progressbar
 * and live-region metadata for assistive technology.
 */
export function buildMultiSigProgressView(
  input: MultiSigProgressInput,
): SorokitResult<MultiSigProgressView> {
  if (!input || typeof input !== "object") {
    return err(
      SorokitErrorCode.VALIDATION,
      "Multi-signature progress input must be an object.",
    );
  }
  if (!Array.isArray(input.signers) || input.signers.length === 0) {
    return err(
      SorokitErrorCode.VALIDATION,
      "At least one declared signer public key is required.",
    );
  }
  if (!Array.isArray(input.collectedPublicKeys)) {
    return err(
      SorokitErrorCode.VALIDATION,
      "collectedPublicKeys must be an array of public keys.",
    );
  }

  const seenSigners = new Set<string>();
  const normalizedSigners: Array<{
    publicKey: string;
    weight: number;
    label?: string;
  }> = [];

  for (const signer of input.signers) {
    if (!signer || typeof signer.publicKey !== "string") {
      return err(
        SorokitErrorCode.INVALID_ADDRESS,
        "Each signer must include a publicKey string.",
      );
    }
    if (looksLikeSecretSeed(signer.publicKey)) {
      return err(
        SorokitErrorCode.INVALID_ADDRESS,
        "Secret seed (S...) rejected. Signer identifiers must be G-prefixed public keys only.",
      );
    }
    if (!StrKey.isValidEd25519PublicKey(signer.publicKey)) {
      return err(
        SorokitErrorCode.INVALID_ADDRESS,
        `Invalid signer public key "${signer.publicKey}". Expected a valid G-prefixed Ed25519 public key.`,
      );
    }
    if (seenSigners.has(signer.publicKey)) {
      return err(
        SorokitErrorCode.VALIDATION,
        `Duplicate signer public key "${signer.publicKey}" in signer list.`,
      );
    }
    seenSigners.add(signer.publicKey);

    const weight = signer.weight ?? 1;
    if (!Number.isInteger(weight) || weight < 1) {
      return err(
        SorokitErrorCode.VALIDATION,
        `Signer "${signer.publicKey}" weight must be a positive integer.`,
      );
    }

    normalizedSigners.push({
      publicKey: signer.publicKey,
      weight,
      ...(signer.label !== undefined && signer.label.trim().length > 0
        ? { label: sanitizeText(signer.label.trim()) }
        : {}),
    });
  }

  const totalPossibleWeight = normalizedSigners.reduce(
    (sum, s) => sum + s.weight,
    0,
  );

  if (
    !Number.isInteger(input.threshold) ||
    input.threshold < 1 ||
    input.threshold > totalPossibleWeight
  ) {
    return err(
      SorokitErrorCode.VALIDATION,
      `threshold must be an integer between 1 and total signer weight (${totalPossibleWeight}).`,
    );
  }

  const collectedSet = new Set<string>();
  for (const pk of input.collectedPublicKeys) {
    if (typeof pk !== "string" || looksLikeSecretSeed(pk)) {
      return err(
        SorokitErrorCode.INVALID_ADDRESS,
        "collectedPublicKeys must contain valid G-prefixed public keys only (never secret seeds).",
      );
    }
    if (!seenSigners.has(pk)) {
      return err(
        SorokitErrorCode.VALIDATION,
        `Collected signer "${pk}" is not in the declared signers list.`,
      );
    }
    collectedSet.add(pk);
  }

  const failedMap = input.failedSigners ?? {};
  for (const pk of Object.keys(failedMap)) {
    if (looksLikeSecretSeed(pk)) {
      return err(
        SorokitErrorCode.INVALID_ADDRESS,
        "failedSigners keys must be public keys (G...), never secret seeds.",
      );
    }
    if (!seenSigners.has(pk)) {
      return err(
        SorokitErrorCode.VALIDATION,
        `Failed signer "${pk}" is not in the declared signers list.`,
      );
    }
  }

  const collectedWeight = normalizedSigners.reduce(
    (sum, s) => (collectedSet.has(s.publicKey) ? sum + s.weight : sum),
    0,
  );
  const thresholdMet = collectedWeight >= input.threshold;
  const remainingWeight = Math.max(0, input.threshold - collectedWeight);

  // Pending weight only counts signers that have neither signed nor failed.
  const remainingPendingWeight = normalizedSigners.reduce((sum, s) => {
    if (collectedSet.has(s.publicKey)) return sum;
    if (Object.prototype.hasOwnProperty.call(failedMap, s.publicKey)) return sum;
    return sum + s.weight;
  }, 0);

  const canReachThreshold =
    !input.cancelled &&
    !input.expired &&
    (thresholdMet || collectedWeight + remainingPendingWeight >= input.threshold);

  let status: MultiSigCollectionStatus;
  if (input.executed) {
    status = "executed";
  } else if (input.cancelled) {
    status = "cancelled";
  } else if (input.expired) {
    status = "expired";
  } else if (thresholdMet) {
    status = "threshold_met";
  } else if (!canReachThreshold) {
    status = "blocked";
  } else {
    status = "collecting";
  }

  const isTerminal =
    status === "executed" ||
    status === "threshold_met" ||
    status === "cancelled" ||
    status === "expired";

  const items: MultiSigSignerProgressItem[] = normalizedSigners.map((signer) => {
    const displayPublicKey = formatAddress(signer.publicKey);
    const failedEntry = failedMap[signer.publicKey];
    let signerStatus: MultiSigSignerStatus;

    if (collectedSet.has(signer.publicKey)) {
      signerStatus = "collected";
    } else if (failedEntry !== undefined) {
      signerStatus = "failed";
    } else if (isTerminal) {
      signerStatus = "skipped";
    } else {
      signerStatus = "pending";
    }

    const statusLabel = statusLabelForSigner(signerStatus);
    const sanitizedFailure =
      failedEntry !== undefined ? sanitizeText(failedEntry.reason) : undefined;
    const identityPhrase = signer.label
      ? `${signer.label} (public key ${displayPublicKey})`
      : `Public key ${displayPublicKey}`;
    const weightPhrase = `weight ${signer.weight}`;
    const ariaLabel =
      signerStatus === "failed" && sanitizedFailure
        ? `${identityPhrase}, ${weightPhrase}: ${statusLabel} — ${sanitizedFailure}`
        : `${identityPhrase}, ${weightPhrase}: ${statusLabel}`;

    return {
      identifierType: "public_key",
      publicKey: signer.publicKey,
      displayPublicKey,
      ...(signer.label !== undefined ? { label: signer.label } : {}),
      weight: signer.weight,
      status: signerStatus,
      statusLabel,
      ...(signerStatus === "failed" && sanitizedFailure !== undefined
        ? { failureReason: sanitizedFailure }
        : {}),
      ...(signerStatus === "failed" && failedEntry?.code !== undefined
        ? { failureCode: failedEntry.code }
        : {}),
      ariaLabel,
    };
  });

  const counts = {
    total: items.length,
    collected: items.filter((i) => i.status === "collected").length,
    pending: items.filter((i) => i.status === "pending").length,
    failed: items.filter((i) => i.status === "failed").length,
    skipped: items.filter((i) => i.status === "skipped").length,
  };

  const percentComplete = Math.min(
    100,
    Math.round((collectedWeight / input.threshold) * 100),
  );
  const statusLabel = statusLabelForCollection(status);

  let statusDescription: string;
  if (status === "executed") {
    statusDescription = `Executed with ${collectedWeight} of ${input.threshold} required signature weight.`;
  } else if (status === "threshold_met") {
    statusDescription = `Required threshold met (${collectedWeight} of ${input.threshold} weight collected from ${counts.collected} signer${counts.collected === 1 ? "" : "s"}). Ready to submit.`;
  } else if (status === "cancelled") {
    const reason = input.cancellationReason
      ? ` Reason: ${sanitizeText(input.cancellationReason)}.`
      : "";
    statusDescription = `Multi-signature collection cancelled with ${collectedWeight} of ${input.threshold} weight collected.${reason}`;
  } else if (status === "expired") {
    statusDescription = `Multi-signature request expired with ${collectedWeight} of ${input.threshold} weight collected (${remainingWeight} still required).`;
  } else if (status === "blocked") {
    statusDescription = `Cannot reach required threshold of ${input.threshold}: ${collectedWeight} collected, ${counts.failed} signer${counts.failed === 1 ? "" : "s"} failed, only ${remainingPendingWeight} pending weight remains.`;
  } else {
    statusDescription = `Collected ${collectedWeight} of ${input.threshold} required signature weight (${remainingWeight} remaining across ${counts.pending} pending signer${counts.pending === 1 ? "" : "s"}${
      counts.failed > 0 ? `, ${counts.failed} failed` : ""
    }).`;
  }

  const ariaValueNow = Math.min(collectedWeight, input.threshold);
  const liveRegionPoliteness: "polite" | "assertive" =
    status === "cancelled" ||
    status === "expired" ||
    status === "blocked" ||
    counts.failed > 0
      ? "assertive"
      : "polite";

  const a11y: MultiSigProgressA11y = {
    role: "region",
    regionLabel: "Multi-signature collection progress",
    progressRole: "progressbar",
    ariaValueMin: 0,
    ariaValueMax: input.threshold,
    ariaValueNow,
    ariaValueText: `${ariaValueNow} of ${input.threshold} required signature weight collected — ${statusLabel}`,
    liveRegionPoliteness,
    announcement: `${statusLabel}. ${statusDescription}`,
  };

  return ok({
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    status,
    statusLabel,
    statusDescription,
    threshold: input.threshold,
    collectedWeight,
    remainingWeight,
    totalPossibleWeight,
    percentComplete,
    thresholdMet,
    canReachThreshold,
    counts,
    signers: items,
    a11y,
  });
}

/**
 * Convenience adapter building a {@link MultiSigProgressView} directly from a
 * `SigningRequest` created by `createSigningRequest()`.
 */
export function buildMultiSigProgressFromSigningRequest(
  request: SigningRequest,
  options: SigningRequestProgressOptions = {},
): SorokitResult<MultiSigProgressView> {
  if (!request || typeof request !== "object") {
    return err(
      SorokitErrorCode.VALIDATION,
      "SigningRequest must be a valid object.",
    );
  }
  const labels = options.signerLabels ?? {};
  return buildMultiSigProgressView({
    ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
    signers: request.requiredSigners.map((publicKey) => ({
      publicKey,
      weight: 1,
      ...(labels[publicKey] !== undefined ? { label: labels[publicKey] } : {}),
    })),
    threshold: request.threshold,
    collectedPublicKeys: Object.keys(request.collectedSignatures ?? {}),
    ...(options.failedSigners !== undefined
      ? { failedSigners: options.failedSigners }
      : {}),
    ...(options.cancelled !== undefined ? { cancelled: options.cancelled } : {}),
    ...(options.cancellationReason !== undefined
      ? { cancellationReason: options.cancellationReason }
      : {}),
    ...(options.expired !== undefined ? { expired: options.expired } : {}),
    ...(options.executed !== undefined ? { executed: options.executed } : {}),
  });
}
