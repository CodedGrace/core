/**
 * Locally-checkable validation of a contract WASM module before deployment (#44).
 *
 * Deployment failures caused by malformed WASM are costly to diagnose after an
 * upload attempt reaches the network. This validator performs every check that
 * does not require I/O — buffer presence, size, the WASM magic and version
 * headers, and a structural walk of the section table — so a corrupt or
 * truncated module is rejected with an actionable, field-named error before
 * any RPC or Horizon call.
 *
 * `buildContractDeploy` runs these same checks; call this directly from a
 * deployment script to fail before you spend a build:
 *
 * ```ts
 * import { validateContractWasm } from "sorokit-core";
 * const wasm = fs.readFileSync("contract.wasm");
 * const check = validateContractWasm(wasm);
 * if (check.status === "error") {
 *   console.error(check.error.message);
 *   process.exit(1);
 * }
 * ```
 *
 * The validator never throws and never performs I/O; it is safe to call from a
 * synchronous pre-flight step.
 */

import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

/** Maximum accepted WASM byte length (Stellar's 256 KB deploy limit). */
export const MAX_WASM_SIZE = 256 * 1024;

// WASM magic number: 0x00 0x61 0x73 0x6d ("\0asm").
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
// WASM version 1 — the only version the binary format defines (0x01 0x00 0x00 0x00).
const WASM_VERSION = [0x01, 0x00, 0x00, 0x00];
const WASM_HEADER_LENGTH = 8;
// Highest section id defined by the WebAssembly binary format. Section 0 is
// the custom section (may repeat); sections 1-12 are the known sections.
const MAX_KNOWN_SECTION_ID = 12;

/** Outcome of a successful WASM validation. */
export interface ValidatedContractWasm {
  /** Byte length of the validated buffer. */
  byteLength: number;
  /** Number of sections found in the module (custom sections included). */
  sectionCount: number;
}

/**
 * Read an unsigned LEB128 u32 starting at `offset`.
 *
 * @throws when the encoding is truncated or encodes a value outside the u32 range.
 * @returns the decoded value and the offset immediately after the final byte.
 */
function readU32Leb128(
  bytes: Uint8Array,
  offset: number,
): { value: number; nextOffset: number } {
  let result = 0;
  let shift = 0;
  let cursor = offset;
  for (let i = 0; i < 5; i++) {
    const byte = bytes[cursor];
    if (byte === undefined) {
      throw new Error("truncated section length encoding");
    }
    cursor += 1;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      // Final byte. On the 5th byte only the low 4 bits are valid for a u32.
      if (i === 4 && (byte & 0xf0) !== 0) {
        throw new Error("section length exceeds the 32-bit range");
      }
      return { value: result >>> 0, nextOffset: cursor };
    }
    shift += 7;
  }
  // Five continuation bytes means the value does not fit in a u32.
  throw new Error("section length exceeds the 32-bit range");
}

/**
 * Validate that a buffer is a structurally well-formed WebAssembly module small
 * enough to deploy, without performing any I/O.
 *
 * Checks, in order: that the input is a `Buffer`; that it is non-empty; that it
 * is within {@link MAX_WASM_SIZE}; that it begins with the WASM magic and
 * version-1 header; and that every section declares an id in the valid range
 * and a length that fits inside the remaining buffer, that no known section
 * repeats, and that the buffer ends exactly after the last section (no trailing
 * garbage). Each failure returns a `TX_BUILD_FAILED` error whose message names
 * the specific problem and how to interpret it.
 *
 * @param contractCode - Compiled contract WASM (e.g. `fs.readFileSync(path)`)
 * @returns The validated module metadata, or a typed error
 */
export function validateContractWasm(
  contractCode: Buffer,
): SorokitResult<ValidatedContractWasm> {
  if (!Buffer.isBuffer(contractCode)) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      `Contract WASM must be a Buffer, received ${typeof contractCode}. Pass the compiled .wasm file contents (e.g. fs.readFileSync(wasmPath)).`,
    );
  }
  if (contractCode.length === 0) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      "Contract WASM is missing or empty. Pass the compiled .wasm file contents as a Buffer (e.g. fs.readFileSync(wasmPath)).",
    );
  }
  if (contractCode.length > MAX_WASM_SIZE) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      `WASM code exceeds max size of ${MAX_WASM_SIZE} bytes (received ${contractCode.length}).`,
    );
  }
  if (contractCode.length < WASM_HEADER_LENGTH) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      `Invalid WASM format: file is too short to contain the magic and version header (${contractCode.length} bytes).`,
    );
  }

  for (let i = 0; i < 4; i++) {
    if (contractCode[i] !== WASM_MAGIC[i]) {
      return err(
        SorokitErrorCode.TX_BUILD_FAILED,
        "Invalid WASM format: missing magic bytes (expected 0x00 0x61 0x73 0x6d).",
      );
    }
  }
  for (let i = 0; i < 4; i++) {
    if (contractCode[4 + i] !== WASM_VERSION[i]) {
      return err(
        SorokitErrorCode.TX_BUILD_FAILED,
        "Invalid WASM format: unsupported version. Only WASM version 1 (0x01 0x00 0x00 0x00) is supported.",
      );
    }
  }

  // Walk the section table. A Buffer is a Uint8Array, so it indexes directly.
  let offset = WASM_HEADER_LENGTH;
  let sectionCount = 0;
  const seenKnownSections = new Set<number>();
  while (offset < contractCode.length) {
    const sectionId = contractCode[offset];
    offset += 1;
    if (sectionId === undefined) {
      return err(
        SorokitErrorCode.TX_BUILD_FAILED,
        "Invalid WASM format: truncated section header (missing section id).",
      );
    }
    if (sectionId > MAX_KNOWN_SECTION_ID) {
      return err(
        SorokitErrorCode.TX_BUILD_FAILED,
        `Invalid WASM format: unknown section id ${sectionId} (valid ids are 0-12).`,
      );
    }

    let length: number;
    try {
      const read = readU32Leb128(contractCode, offset);
      length = read.value;
      offset = read.nextOffset;
    } catch (cause) {
      return err(
        SorokitErrorCode.TX_BUILD_FAILED,
        `Invalid WASM format: ${(cause as Error).message}.`,
      );
    }

    const remaining = contractCode.length - offset;
    if (length > remaining) {
      return err(
        SorokitErrorCode.TX_BUILD_FAILED,
        `Invalid WASM format: section ${sectionId} declares ${length} bytes but only ${remaining} remain (truncated module).`,
      );
    }

    if (sectionId !== 0) {
      if (seenKnownSections.has(sectionId)) {
        return err(
          SorokitErrorCode.TX_BUILD_FAILED,
          `Invalid WASM format: duplicate section id ${sectionId} (each known section must appear at most once).`,
        );
      }
      seenKnownSections.add(sectionId);
    }

    offset += length;
    sectionCount += 1;
  }

  return ok({ byteLength: contractCode.length, sectionCount });
}

// ─── Validation provenance (#365) ──────────────────────────────────────────────

/**
 * Digest algorithm used by {@link computeContractWasmDigest} and recorded in
 * every validation report. SHA-256 is available through the platform's
 * WebCrypto subsystem on every supported runtime (Node 18+, browsers).
 */
export const CONTRACT_WASM_DIGEST_ALGORITHM = "sha256";

/**
 * Structural checks performed by {@link validateContractWasm}, in evaluation
 * order. Recorded in each report so a reader can tell exactly which rules the
 * recorded digest passed — and, when a report was produced by an older SDK
 * version, which checks were missing.
 */
export const CONTRACT_WASM_VALIDATION_CHECKS: readonly string[] = Object.freeze([
  "buffer-type",
  "non-empty",
  "max-size",
  "magic-header",
  "version-header",
  "section-table",
]);

/**
 * Limitations recorded verbatim in every validation report. A digest proves
 * only which bytes were checked; it is not a substitute for source provenance,
 * reproducible builds, contract authorization, or audit review.
 */
export const CONTRACT_WASM_PROVENANCE_LIMITATIONS: readonly string[] = Object.freeze([
  "The digest identifies the exact WASM bytes that were validated; it does not prove those bytes were produced from a specific source tree.",
  "A matching digest does not establish that the contract source is correct, authorized, or audited.",
  "Artifact labels, contract ids, and build metadata recorded in the report are caller-supplied and are not verified against the artifact or the network.",
]);

/** Caller-supplied context recorded alongside the validation result (#365). */
export interface ContractWasmValidationReportInput {
  /**
   * Free-form artifact label (e.g. the CI artifact name or the path the WASM
   * was read from). Recorded verbatim; never verified against the filesystem.
   */
  artifactLabel?: string;
  /**
   * Contract id the artifact is intended for, when known at validation time.
   * Recorded verbatim; never verified against the network.
   */
  contractId?: string;
  /**
   * Build metadata to attach to the report (e.g. toolchain version, source
   * commit). Recorded verbatim and treated as untrusted descriptive input —
   * the SDK cannot verify how the artifact was built.
   */
  buildMetadata?: Record<string, string>;
}

/** The validation configuration a report was produced under (#365). */
export interface ContractWasmValidationConfig {
  /** Digest algorithm used for {@link ContractWasmValidationReport.digest}. */
  digestAlgorithm: string;
  /** Maximum accepted WASM byte length for the run that produced the report. */
  maxWasmSizeBytes: number;
  /** Structural checks applied to the artifact, in evaluation order. */
  checks: readonly string[];
}

/**
 * Deterministic provenance record for one validated WASM artifact (#365).
 *
 * The report contains no timestamps and no ambient state: the same buffer and
 * the same report input always produce a byte-identical report, which makes it
 * safe to store next to validation results and compare across CI runs.
 */
export interface ContractWasmValidationReport {
  /** SHA-256 digest of the validated bytes, lowercase hex. */
  digest: string;
  /** Algorithm that produced {@link digest} (always "sha256"). */
  digestAlgorithm: string;
  /** Byte length of the validated buffer. */
  byteLength: number;
  /** Number of sections found in the module (custom sections included). */
  sectionCount: number;
  /** The configuration the validation ran under. */
  validationConfig: ContractWasmValidationConfig;
  /** Caller-supplied artifact label, present only when provided. */
  artifactLabel?: string;
  /** Caller-supplied contract id, present only when provided. */
  contractId?: string;
  /** Caller-supplied build metadata, present only when provided. */
  buildMetadata?: Record<string, string>;
  /** Provenance limitations that apply to every report. */
  limitations: readonly string[];
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Compute the SHA-256 digest of a contract WASM artifact (#365).
 *
 * Pure function of the input bytes: no I/O, no network access, no ledger
 * assumptions. Use it on its own when only the digest is needed.
 *
 * @param contractCode - Compiled contract WASM
 * @returns The lowercase hex digest, or a typed error when the input is not a
 *   Buffer or the runtime's WebCrypto subsystem cannot produce a SHA-256 digest
 */
export async function computeContractWasmDigest(
  contractCode: Buffer,
): Promise<SorokitResult<string>> {
  if (!Buffer.isBuffer(contractCode)) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      `Contract WASM digest input must be a Buffer, received ${typeof contractCode}. Pass the compiled .wasm file contents (e.g. fs.readFileSync(wasmPath)).`,
    );
  }
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined || subtle === null) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      "SHA-256 digests are unavailable in this runtime because the WebCrypto subsystem is missing. Run validation in Node 18+ or a browser-like environment to produce a provenance report.",
    );
  }
  try {
    const digest = await subtle.digest(
      "SHA-256",
      new Uint8Array(
        contractCode.buffer.slice(
          contractCode.byteOffset,
          contractCode.byteOffset + contractCode.byteLength,
        ),
      ) as unknown as BufferSource,
    );
    return ok(toHex(new Uint8Array(digest)));
  } catch (cause) {
    return err(
      SorokitErrorCode.TX_BUILD_FAILED,
      `Failed to compute the contract WASM digest: ${(cause as Error).message}.`,
    );
  }
}

/**
 * Validate a contract WASM artifact and produce a deterministic provenance
 * report linking the validation outcome to the exact artifact bytes (#365).
 *
 * The report records the SHA-256 digest of the validated buffer, the byte
 * length and section count, and the validation configuration (size limit, digest
 * algorithm, and the list of structural checks). Caller-supplied labels and
 * build metadata are recorded verbatim under the documented limitation that the
 * SDK cannot verify how an artifact was built: a digest proves which bytes were
 * checked, never that the source was correct or audited.
 *
 * Failures are explicit: an invalid artifact returns the same typed error as
 * {@link validateContractWasm} (no success-shaped report is produced), and a
 * missing WebCrypto subsystem returns a distinct error naming the runtime gap.
 *
 * @param contractCode - Compiled contract WASM
 * @param input - Optional caller-supplied artifact label, contract id, and
 *   build metadata recorded alongside the result
 * @returns The validation report, or a typed error
 */
export async function buildContractWasmValidationReport(
  contractCode: Buffer,
  input?: ContractWasmValidationReportInput,
): Promise<SorokitResult<ContractWasmValidationReport>> {
  const validated = validateContractWasm(contractCode);
  if (validated.status === "error") {
    return validated;
  }

  const digest = await computeContractWasmDigest(contractCode);
  if (digest.status === "error") {
    return digest;
  }

  return ok({
    digest: digest.data,
    digestAlgorithm: CONTRACT_WASM_DIGEST_ALGORITHM,
    byteLength: validated.data.byteLength,
    sectionCount: validated.data.sectionCount,
    validationConfig: {
      digestAlgorithm: CONTRACT_WASM_DIGEST_ALGORITHM,
      maxWasmSizeBytes: MAX_WASM_SIZE,
      checks: CONTRACT_WASM_VALIDATION_CHECKS,
    },
    ...(input?.artifactLabel !== undefined ? { artifactLabel: input.artifactLabel } : {}),
    ...(input?.contractId !== undefined ? { contractId: input.contractId } : {}),
    ...(input?.buildMetadata !== undefined
      ? { buildMetadata: { ...input.buildMetadata } }
      : {}),
    limitations: CONTRACT_WASM_PROVENANCE_LIMITATIONS,
  });
}
