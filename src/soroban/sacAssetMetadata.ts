/**
 * Early SAC asset metadata validation (#373).
 *
 * Asset metadata passed to the Stellar Asset Contract helpers can be incomplete
 * or internally inconsistent (a native asset that also declares an issuer, an
 * issued asset whose code is lowercase, or a network label that contradicts the
 * supplied passphrase). Today those mistakes surface as late invocation
 * failures deep inside `@stellar/stellar-sdk`. This module validates the
 * metadata first and reports field-level issues, then derives the SAC contract
 * id deterministically from the validated identity.
 *
 * Design rules:
 *  - Validation is offline and synchronous: it never reads on-chain state, so
 *    a valid result is a statement about the metadata, not about the ledger.
 *  - Every failure names the offending field (`assetType`, `code`, `issuer`,
 *    `network`, `networkPassphrase`) with an actionable fix message.
 *  - The SAC contract id is derived from the network passphrase, which is the
 *    only network-dependent input; no RPC or Horizon call is implied.
 */

import { Asset } from "@stellar/stellar-sdk";
import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";
import { MAINNET_NETWORK_PASSPHRASE } from "../shared/mainnetSafety";
import { validateAssetCode, validateAssetIssuer } from "../shared/validation";

/** SAC asset families: the network's native XLM asset or an issued credit asset. */
export type SacAssetKind = "native" | "issued";

/** Network labels whose canonical passphrases are known offline. */
export type SacNetworkLabel = "mainnet" | "testnet" | "futurenet";

/** Canonical code of the native Stellar asset as exposed by the SAC. */
export const NATIVE_SAC_ASSET_CODE = "XLM";

/**
 * Canonical passphrases keyed by network label. The SAC contract id is derived
 * from the passphrase, so "the same asset" on two networks resolves to two
 * different contract addresses.
 */
export const SAC_NETWORK_PASSPHRASES: Record<SacNetworkLabel, string> = {
  mainnet: MAINNET_NETWORK_PASSPHRASE,
  testnet: "Test SDF Network ; September 2015",
  futurenet: "Test SDF Future Network ; October 2022",
};

/** Strkey shape of a deployed contract address (C…). */
const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;

/** Metadata a caller hands to the SAC helpers before any invocation happens. */
export interface SacAssetMetadataInput {
  /** `native` for XLM, `issued` for a credit asset. */
  assetType: SacAssetKind;
  /** Asset code. Optional for `native`; required for `issued`. */
  code?: string;
  /** Issuer account. Required for `issued`; must be omitted for `native`. */
  issuer?: string;
  /** Optional network label cross-checked against the passphrase. */
  network?: SacNetworkLabel;
  /** Optional network passphrase; required later to derive the contract id. */
  networkPassphrase?: string;
}

/** Validated SAC asset identity, normalized and ready for helper composition. */
export interface SacAssetMetadata {
  /** `native` or `issued`. */
  assetType: SacAssetKind;
  /** Canonical asset code (`XLM` for native assets). */
  code: string;
  /** Issuer account for issued assets, `null` for native assets. */
  issuer: string | null;
  /** Declared network label, when one was supplied. */
  network: SacNetworkLabel | null;
  /** Declared network passphrase, when one was supplied. */
  networkPassphrase: string | null;
}

/** Field of the metadata object an issue is attached to. */
export type SacAssetMetadataField =
  | "assetType"
  | "code"
  | "issuer"
  | "network"
  | "networkPassphrase";

/** One field-level validation problem. */
export interface SacAssetMetadataIssue {
  /** Field the problem belongs to. */
  field: SacAssetMetadataField;
  /** Actionable description of the problem and how to fix it. */
  message: string;
}

/** Result of validating SAC asset metadata. */
export type SacAssetMetadataValidationResult =
  | { valid: true; metadata: SacAssetMetadata }
  | { valid: false; issues: SacAssetMetadataIssue[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function readString(record: Record<string, unknown>, field: string): unknown {
  return record[field];
}

function declaredValue(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function pushResultIssue(
  issues: SacAssetMetadataIssue[],
  field: SacAssetMetadataField,
  result: SorokitResult<unknown>,
): void {
  if (result.status === "error") {
    issues.push({ field, message: result.error.message });
  }
}

/**
 * Collect every field-level problem with the supplied SAC asset metadata.
 *
 * Pure and offline: the returned issues describe the metadata only, and no
 * on-chain state (trustlines, issuer existence, SAC deployment) is inferred.
 */
export function collectSacAssetMetadataIssues(
  input: unknown,
): SacAssetMetadataIssue[] {
  const issues: SacAssetMetadataIssue[] = [];

  if (!isRecord(input)) {
    issues.push({
      field: "assetType",
      message:
        "asset metadata must be an object with an assetType of \"native\" or \"issued\". Fix: pass { assetType, code, issuer } describing the asset.",
    });
    return issues;
  }

  const assetType = readString(input, "assetType");
  const kind: SacAssetKind | null =
    assetType === "native" || assetType === "issued" ? assetType : null;

  if (kind === null) {
    issues.push({
      field: "assetType",
      message:
        `assetType — ${String(assetType)} is not a supported SAC asset type. Fix: use "native" for XLM or "issued" for credit assets.`,
    });
  }

  const code = declaredValue(readString(input, "code"));
  const issuer = declaredValue(readString(input, "issuer"));
  const network = declaredValue(readString(input, "network"));
  const passphrase = declaredValue(readString(input, "networkPassphrase"));

  if (code === undefined || issuer === undefined || network === undefined || passphrase === undefined) {
    issues.push({
      field: "assetType",
      message:
        "asset metadata fields must be strings when present. Fix: provide code, issuer, network, and networkPassphrase as strings (or omit them).",
    });
    return issues;
  }

  if (kind === "native") {
    if (code !== null && code.toUpperCase() !== NATIVE_SAC_ASSET_CODE) {
      issues.push({
        field: "code",
        message:
          `code — "${code}" is not valid for a native asset. Fix: native assets always use the code "${NATIVE_SAC_ASSET_CODE}"; use assetType "issued" for credit assets.`,
      });
    }
    if (issuer !== null) {
      issues.push({
        field: "issuer",
        message:
          `issuer — "${issuer}" must be omitted for native assets. Fix: remove the issuer field; only issued (credit) assets have an issuer.`,
      });
    }
  }

  if (kind === "issued") {
    if (code === null) {
      issues.push({
        field: "code",
        message:
          "code — asset code is required for issued assets. Fix: provide the 1–12 character uppercase alphanumeric code issued by the issuer.",
      });
    } else {
      // Length/charset rules come from the shared asset-code validator; a
      // lowercase code is accepted here and normalized below.
      pushResultIssue(issues, "code", validateAssetCode(code));
    }

    if (issuer === null) {
      issues.push({
        field: "issuer",
        message:
          "issuer — issuer address is required for issued assets. Fix: provide the G-prefixed public key of the issuing account.",
      });
    } else {
      pushResultIssue(issues, "issuer", validateAssetIssuer(issuer));
    }
  }

  if (network !== null) {
    const known = (Object.keys(SAC_NETWORK_PASSPHRASES) as SacNetworkLabel[]).find(
      (label) => label === network,
    );
    if (known === undefined) {
      issues.push({
        field: "network",
        message:
          `network — "${network}" is not a known network label. Fix: use one of mainnet, testnet, or futurenet.`,
      });
    } else if (
      passphrase !== null &&
      passphrase !== SAC_NETWORK_PASSPHRASES[known]
    ) {
      issues.push({
        field: "networkPassphrase",
        message:
          `networkPassphrase — the passphrase does not match the declared network "${known}". Fix: use the canonical passphrase "${SAC_NETWORK_PASSPHRASES[known]}".`,
      });
    }
  }

  return issues;
}

/**
 * Validate SAC asset metadata and return the normalized identity.
 *
 * Always check `valid` before consuming `metadata`; the invalid variant carries
 * every field-level issue that was detected, not just the first one.
 */
export function validateSacAssetMetadata(
  input: unknown,
): SacAssetMetadataValidationResult {
  const issues = collectSacAssetMetadataIssues(input);
  if (issues.length > 0) {
    return { valid: false, issues };
  }

  const record = input as Record<string, unknown>;
  const kind = record.assetType as SacAssetKind;
  const issuer = declaredValue(readString(record, "issuer")) as string | null;
  const code = declaredValue(readString(record, "code")) as string | null;
  const network = declaredValue(readString(record, "network")) as
    | SacNetworkLabel
    | null;
  const passphrase = declaredValue(readString(record, "networkPassphrase")) as
    | string
    | null;

  const metadata: SacAssetMetadata = {
    assetType: kind,
    code:
      kind === "native"
        ? NATIVE_SAC_ASSET_CODE
        : ((code ?? "") as string).toUpperCase(),
    issuer: kind === "issued" ? issuer : null,
    network,
    networkPassphrase: passphrase,
  };

  return { valid: true, metadata };
}

function formatIssues(issues: SacAssetMetadataIssue[]): string {
  return issues
    .map((issue) => `${issue.field} — ${issue.message}`)
    .join("; ");
}

/**
 * Validate SAC asset metadata as a `SorokitResult`.
 *
 * Returns `ok(SacAssetMetadata)` for complete, consistent metadata, or
 * `error(VALIDATION)` whose message enumerates every field-level problem.
 */
export function resolveSacAssetMetadata(
  input: unknown,
): SorokitResult<SacAssetMetadata> {
  const validation = validateSacAssetMetadata(input);
  if (!validation.valid) {
    return err<SacAssetMetadata>(
      SorokitErrorCode.VALIDATION,
      `Invalid SAC asset metadata: ${formatIssues(validation.issues)}.`,
    );
  }
  return ok(validation.metadata);
}

/**
 * Derive the SAC contract address for validated asset metadata.
 *
 * The derivation is offline and network-dependent: the SAC contract id is a
 * hash over the asset identity and the network passphrase, so the same asset
 * resolves to different addresses on different networks. No on-chain state is
 * consulted, so this never asserts that the SAC exists on the target ledger.
 */
export function sacAssetContractId(
  metadata: SacAssetMetadata,
): SorokitResult<string> {
  const passphrase =
    metadata.networkPassphrase ??
    (metadata.network !== null
      ? SAC_NETWORK_PASSPHRASES[metadata.network]
      : null);

  if (passphrase === null) {
    return err<string>(
      SorokitErrorCode.VALIDATION,
      "networkPassphrase — a network passphrase is required to derive the SAC contract id. Fix: pass networkPassphrase (or a known network label) with the asset metadata.",
    );
  }

  try {
    const asset =
      metadata.assetType === "native"
        ? Asset.native()
        : new Asset(metadata.code, metadata.issuer ?? undefined);
    const contractId = asset.contractId(passphrase);
    if (!CONTRACT_ID_PATTERN.test(contractId)) {
      return err<string>(
        SorokitErrorCode.INTERNAL,
        "Derived SAC contract id is not a valid contract address; check the asset metadata and passphrase.",
      );
    }
    return ok(contractId);
  } catch (cause) {
    return err<string>(
      SorokitErrorCode.CONTRACT_PREPARE_FAILED,
      `Failed to derive SAC contract id for asset ${metadata.code}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      cause,
    );
  }
}

/**
 * Render validated metadata as a log-safe summary line.
 *
 * Includes only identity fields (asset type, code, issuer, network); no
 * transaction payloads or secrets are included.
 */
export function describeSacAssetMetadata(metadata: SacAssetMetadata): string {
  const issuer =
    metadata.issuer === null ? "no issuer" : `issuer ${metadata.issuer}`;
  const network =
    metadata.network ?? (metadata.networkPassphrase !== null ? "declared passphrase" : "undeclared network");
  return `sac asset ${metadata.assetType} ${metadata.code} (${issuer}; network ${network})`;
}
