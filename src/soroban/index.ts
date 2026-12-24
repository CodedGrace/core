import { StrKey, xdr } from "@stellar/stellar-sdk";
import type { ContractResultType } from "./types";

export type ContractDataType = ContractResultType;

export interface ContractDataValidationIssue {
  field: "contractId" | "key" | "value" | "type";
  message: string;
}

export interface ContractDataValidationResult {
  valid: boolean;
  issues: ContractDataValidationIssue[];
  type?: ContractDataType;
}

export { readContract } from "./readContract";
export {
  serializeContractDataKey,
  equalContractDataKeys,
} from "./contractData";
export type { ContractDataKey } from "./contractData";
export {
  createContractReadCacheKey,
  invalidateContractReadCache,
} from "./contractCallIdentity";
export {
  decodeAbiValue,
  decodeContractValue,
  encodeAbiValue,
  encodeContractArgs,
  serializeCustomType,
} from "./contractEncoding";
export { parseContractResult } from "./parseContractResult";
export { prepareContractCall } from "./prepareCall";
export {
  simulateTransaction,
  simulateTransactionBatch,
  extractResourceUsage,
  validateResourceUsageResponse,
} from "./simulateTransaction";
export type {
  BatchSimulationResult,
  SimulateTransactionOptions,
  ExtractResourceUsageOptions,
  ResourceUsageValidationResult,
} from "./simulateTransaction";
export { simulateContractSafe } from "./simulateContractSafe";
export type {
  SimulateContractSafeOptions,
  SafeSimulationResult,
} from "./simulateContractSafe";
export {
  summarizeSimulationDiagnostics,
  SIMULATION_RESOURCE_FIELDS,
  SIMULATION_FEE_FIELDS,
  SIMULATION_DIAGNOSTIC_FIELDS,
} from "./simulationDiagnostics";
export type {
  SimulationDiagnostics,
  SimulationResourceDiagnostics,
  SimulationFeeDiagnostics,
  SimulationDiagnosticsCompleteness,
  SimulationDiagnosticField,
  SimulationResourceField,
  SimulationFeeField,
} from "./simulationDiagnostics";
export { executeContract } from "./executeContract";
export { invokeContract } from "./invokeContract";
export type { InvokeContractOptions } from "./invokeContract";
export {
  invokeBatchContracts,
  summarizeBatchContractResults,
} from "./invokeBatchContracts";
export {
  andEventFilters,
  calculateRate,
  countByType,
  filterContractEvents,
  groupByTime,
  orEventFilters,
  subscribeContractEvents,
  queryContractEvents,
  streamContractEvents,
  DEFAULT_RECOVERY_WINDOW_MS,
} from "./subscribeContractEvents";
// Re-export the event, filter, and subscription-option types so consumers
// importing the `sorokit-core/soroban` subpath can type their callbacks and
// options the same way they can from the root barrel (#82). The root entry
// already re-exported these; the subpath is now consistent with it.
export type {
  ContractEvent,
  ContractEventFilter,
  EventFilterPredicate,
  ContractEventSubscriptionOptions,
} from "./subscribeContractEvents";
export { streamContractEventsRealTime } from "./streamContractEventsRealTime";
export {
  EventIndex,
} from "./eventIndex";
export {
  getContractMethods,
  parseContractSchema,
  validateContractArgs,
  preloadContractMetadata,
  setMetadataCacheCapacity,
} from "./contractMetadata";
export type {
  ContractSchema,
  ContractMethodSchema,
  ContractMethodParam,
  ContractMetadataOptions,
} from "./contractMetadata";
export {
  getContractVersion,
  invalidateContractVersionCache,
  resetContractVersionTracking,
  parseVersionFromMeta,
} from "./contractVersion";
export type {
  ContractVersionInfo,
  ContractUpgradeEvent,
  OnContractUpgrade,
  ContractVersionOptions,
} from "./contractVersion";
export {
  computeContractMetadataFingerprint,
  buildContractMetadataSnapshot,
  checkContractMetadataCompatibility,
  checkStaleContractMetadata,
  applyContractMetadataMigration,
  invalidateContractMetadataForIncompatibility,
  invalidateCachedContractMetadata,
} from "./contractMetadataCompatibility";
export type {
  ContractMetadataVersion,
  ContractMetadataSnapshot,
  ContractMetadataChange,
  ContractMetadataChangeKind,
  ContractMetadataCompatibilityStatus,
  ContractMetadataCompatibilityReport,
  ContractMetadataMigration,
  ContractMetadataMigrationHook,
  ContractMetadataMigrationResult,
  BuildMetadataSnapshotInput,
  CheckCompatibilityInput,
  StaleMetadataCheckInput,
  StaleMetadataCheckResult,
  InvalidateMetadataInput,
} from "./contractMetadataCompatibility";
// ─── Structured migration advisories from declared versions (#371) ───────────
export {
  parseDeclaredContractVersion,
  compareDeclaredContractVersions,
  recommendContractMigrationAdvisory,
  contractMigrationAdvisoryFromSnapshots,
  formatContractMigrationAdvisory,
} from "./contractMigrationAdvisory";
export type {
  DeclaredContractMigrationStep,
  DeclaredContractVersion,
  ContractMigrationAdvisoryStatus,
  ContractMigrationAdvisory,
  ContractMigrationAdvisoryInput,
} from "./contractMigrationAdvisory";
export {
  decodeContractError,
  decodeContractErrorSafe,
  createContractErrorMap,
  mergeContractErrorMaps,
  decodeNestedContractFailure,
  formatNestedContractFailure,
  DEFAULT_CONTRACT_ERROR_MAP,
  FACTORY_CONTRACT_ERRORS,
  ROUTER_CONTRACT_ERRORS,
  FACTORY_ERROR_CODES,
  ROUTER_ERROR_CODES,
} from "./contractErrors";
export {
  MockHostError,
  SANITIZED_KNOWN_ERROR_FIXTURES,
  SANITIZED_UNKNOWN_ERROR_FIXTURES,
  SANITIZED_PARTIAL_ERROR_FIXTURES,
  SANITIZED_MALFORMED_ERROR_FIXTURES,
} from "./contractErrorFixtures";
export type {
  ContractErrorInfo,
  ContractErrorMap,
  ContractErrorMapEntry,
  ContractErrorDecodeOptions,
  DecodedContractError,
  InvocationTraceEntry,
  NestedContractFailureNode,
  NestedContractFailureTree,
} from "./contractErrors";
// ─── Normalized Soroban error identifiers (#374) ─────────────────────────────
export {
  SOROBAN_ERROR_IDENTIFIERS,
  UNKNOWN_SOROBAN_ERROR_IDENTIFIER,
  CONTRACT_ERROR_IDENTIFIER,
  normalizeSorobanError,
  normalizeDecodedContractError,
  normalizeSorokitError,
  describeSorobanErrorIdentifier,
} from "./errorIdentifiers";
export type {
  SorobanErrorIdentifier,
  SorobanErrorEvidenceKind,
  SorobanErrorEvidence,
  SorobanErrorProviderData,
  NormalizedSorobanError,
} from "./errorIdentifiers";
export { ContractInteractionBuilder, createContractInteractionBuilder } from "./contractInteractionBuilder";
export type {
  ContractInteractionBuilderConfig,
  ArgumentField,
  MethodSelection,
  GeneratedCallCode,
  BuilderState,
  BuilderStateListener,
  BuilderStateUnsubscribe,
} from "./contractInteractionBuilder";
export { validateContractAbi } from "./validateContractAbi";

// ─── Early SAC asset metadata validation (#373) ──────────────────────────────
export {
  NATIVE_SAC_ASSET_CODE,
  SAC_NETWORK_PASSPHRASES,
  collectSacAssetMetadataIssues,
  validateSacAssetMetadata,
  resolveSacAssetMetadata,
  sacAssetContractId,
  describeSacAssetMetadata,
} from "./sacAssetMetadata";
export type {
  SacAssetKind,
  SacNetworkLabel,
  SacAssetMetadataInput,
  SacAssetMetadata,
  SacAssetMetadataField,
  SacAssetMetadataIssue,
  SacAssetMetadataValidationResult,
} from "./sacAssetMetadata";
export {
  getSacAssetBalance,
  buildSacAssetTransfer,
  buildSacAssetApprove,
} from "./sacHelpers";
export type { SacAssetCallContext } from "./sacHelpers";

// ─── Simulation failure display (#137) ────────────────────────────────────────
export { buildSimulationFailureDisplay } from "./simulationErrorDisplay";
export type {
  SimulationFailureDisplay,
  SimulationFailureArg,
} from "./simulationErrorDisplay";
export { SorobanSimulator } from "./simulator";
export type {
  SimulatedMethodResult,
  SorobanSimulatorOptions,
} from "./simulator";
export { buildContractDeploy } from "./deployContract";
export {
  validateContractWasm,
  computeContractWasmDigest,
  buildContractWasmValidationReport,
  MAX_WASM_SIZE,
  CONTRACT_WASM_DIGEST_ALGORITHM,
  CONTRACT_WASM_VALIDATION_CHECKS,
  CONTRACT_WASM_PROVENANCE_LIMITATIONS,
} from "./validateContractWasm";
export type {
  ValidatedContractWasm,
  ContractWasmValidationReport,
  ContractWasmValidationReportInput,
  ContractWasmValidationConfig,
} from "./validateContractWasm";
export {
  validateDeployConfig,
  collectDeployConfigIssues,
  formatDeployConfigIssues,
  DEPLOY_SALT_BYTES,
} from "./validateDeployConfig";
export type {
  DeployConfigInput,
  DeployConfigIssue,
  ValidatedDeployConfig,
} from "./validateDeployConfig";
export { getFactoryStatistics } from "./factoryStatistics";
export type {
  FactoryStatistics,
  FactoryStatisticsSource,
} from "./factoryStatistics";
export {
  decodeContractEvent,
} from "./decodeContractEvent";
export {
  mapContractEventTopics,
  validateContractEventSchema,
} from "./eventSchemaMapping";
export type {
  ContractEventSchema,
  ContractEventSchemaEntry,
  ContractEventSchemaBinding,
  ContractEventTopicSchema,
  ContractEventTopicType,
  ContractEventSchemaMappingStatus,
  MappedContractEvent,
  MappedContractEventTopic,
  MappedContractEventTopicStatus,
} from "./eventSchemaMapping";
export {
  snapshotContractState,
  compareSnapshots,
  listSnapshots,
  clearSnapshots,
  MAX_SNAPSHOT_STATE_BYTES,
  SnapshotSizeError,
} from "./contractSnapshot";
export {
  buildContractStateDiffView,
  decodeXdrStateValue,
  formatContractStateDiffText,
} from "./stateDiffView";
export type {
  DecodedValueStatus,
  ReadableXdrValue,
  ReadableContractStateDiffEntry,
  ReadableContractStateDiffSummary,
  ReadableContractStateDiff,
  ContractStateDiffViewOptions,
} from "./stateDiffView";
export { calculateStorageRent, renewContractStorage } from "./storageExpiration";
export {
  classifyContractDataTtl,
  buildContractDataTtlResult,
  readContractDataWithTtl,
  shouldRenewContractData,
} from "./contractDataTtl";
export type {
  ContractDataTtlState,
  ContractDataTtlResult,
  ReadContractDataWithTtlOptions,
} from "./contractDataTtl";
export type { ContractSnapshot, SnapshotDiff, SnapshotRedactOptions } from "./contractSnapshot";
export { analyzeCallOptimization } from "./callOptimization";
export type {
  CallOptimizationReport,
  CallOptimizationSuggestion,
  OptimizationPriority,
  OptimizationSuggestionType,
} from "./callOptimization";
export {
  AssetMappingRegistry,
  assetMappingRegistry,
  unwrapAssetFromSoroban,
  wrapAssetForSoroban,
} from "./assetBridge";
export type {
  AssetBridgeAdapter,
  AssetBridgeOperationOptions,
  AssetIdentifier,
  AssetMapping,
} from "./assetBridge";
export type {
  ContractMethod,
  ContractMethodInput,
  ContractAbi,
  ContractAbiMethod,
  ContractInvokeParams,
  ContractReadParams,
  ContractCallResult,
  PreparedContractCall,
  ContractResultType,
  ParsedContractResult,
  SorobanPollConfig,
  SimulateTransactionResult,
  BatchContractInvocation,
  BatchContractResult,
  BatchContractCallError,
  BatchContractFailureStage,
  BatchContractSummary,
  DecodedContractEvent,
  StreamContractEventsOptions,
  EventIndexFilter,
  StorageEntry,
  StorageRentResult,
  RenewContractStorageResult,
  ContractAbiField,
  ContractAbiTypeDescriptor,
  SorobanSimulationFeeBreakdown,
  SorobanSimulationResourceUsage,
} from "./types";

const CONTRACT_DATA_TYPES = new Set<ContractDataType>([
  "address",
  "bool",
  "bytes",
  "i128",
  "i32",
  "i64",
  "map",
  "string",
  "symbol",
  "u128",
  "u32",
  "u64",
  "vec",
  "void",
]);

const SCV_NAME_TO_CONTRACT_DATA_TYPE: Record<string, ContractDataType> = {
  scvAddress: "address",
  scvBool: "bool",
  scvBytes: "bytes",
  scvI128: "i128",
  scvI32: "i32",
  scvI64: "i64",
  scvMap: "map",
  scvString: "string",
  scvSymbol: "symbol",
  scvU128: "u128",
  scvU32: "u32",
  scvU64: "u64",
  scvVec: "vec",
  scvVoid: "void",
};

export function validateContractData(
  contractId: string,
  key: unknown,
  value: unknown,
  type?: ContractDataType | string,
): ContractDataValidationResult {
  const issues: ContractDataValidationIssue[] = [];

  if (!isValidContractId(contractId)) {
    issues.push({
      field: "contractId",
      message: "contractId must be a valid Soroban contract address",
    });
  }

  const keyResult = validateUntypedContractValue(key, "key");
  issues.push(...keyResult.issues);

  let resolvedType: ContractDataType | undefined;
  if (type !== undefined) {
    const normalizedType = normalizeContractDataType(type);
    if (normalizedType === undefined) {
      issues.push({
        field: "type",
        message: `Unsupported contract data type "${type}"`,
      });
    } else {
      resolvedType = normalizedType;
      issues.push(
        ...validateTypedContractValue(value, normalizedType, "value"),
      );
    }
  } else {
    const valueResult = validateUntypedContractValue(value, "value");
    resolvedType = valueResult.type;
    issues.push(...valueResult.issues);
  }

  return {
    valid: issues.length === 0,
    issues,
    ...(resolvedType !== undefined ? { type: resolvedType } : {}),
  };
}

function validateUntypedContractValue(
  value: unknown,
  field: "key" | "value",
): { type?: ContractDataType; issues: ContractDataValidationIssue[] } {
  const type = inferContractDataType(value);
  if (type === undefined) {
    return {
      issues: [
        {
          field,
          message: `${field} must be a valid Soroban contract data value`,
        },
      ],
    };
  }
  if (field === "key" && type === "void") {
    return {
      type,
      issues: [
        {
          field,
          message: "key must not be void",
        },
      ],
    };
  }
  return { type, issues: validateTypedContractValue(value, type, field) };
}

function validateTypedContractValue(
  value: unknown,
  type: ContractDataType,
  field: "key" | "value",
): ContractDataValidationIssue[] {
  if (isScVal(value)) {
    const actualType = scValContractDataType(value);
    return actualType === type
      ? []
      : [
          {
            field,
            message: `${field} must be ${type}, got ${actualType ?? "unknown"}`,
          },
        ];
  }

  switch (type) {
    case "address":
      return typeof value === "string" && isValidSorobanAddress(value)
        ? []
        : [
            {
              field,
              message: `${field} must be a valid Stellar account or contract address`,
            },
          ];
    case "bool":
      return typeof value === "boolean"
        ? []
        : [{ field, message: `${field} must be a boolean` }];
    case "bytes":
      return isBytesLike(value)
        ? []
        : [
            {
              field,
              message: `${field} must be bytes as Uint8Array, Buffer, or base64 string`,
            },
          ];
    case "i32":
      return isIntegerInRange(value, -2147483648n, 2147483647n)
        ? []
        : [{ field, message: `${field} must be an i32 integer` }];
    case "u32":
      return isIntegerInRange(value, 0n, 4294967295n)
        ? []
        : [{ field, message: `${field} must be a u32 integer` }];
    case "i64":
      return isIntegerInRange(value, -(1n << 63n), (1n << 63n) - 1n)
        ? []
        : [{ field, message: `${field} must be an i64 integer` }];
    case "u64":
      return isIntegerInRange(value, 0n, (1n << 64n) - 1n)
        ? []
        : [{ field, message: `${field} must be a u64 integer` }];
    case "i128":
      return isIntegerInRange(value, -(1n << 127n), (1n << 127n) - 1n)
        ? []
        : [{ field, message: `${field} must be an i128 integer` }];
    case "u128":
      return isIntegerInRange(value, 0n, (1n << 128n) - 1n)
        ? []
        : [{ field, message: `${field} must be a u128 integer` }];
    case "map":
      return isPlainObject(value) || value instanceof Map
        ? []
        : [{ field, message: `${field} must be a map object` }];
    case "string":
      return typeof value === "string"
        ? []
        : [{ field, message: `${field} must be a string` }];
    case "symbol":
      return typeof value === "string" && value.length > 0 && value.length <= 32
        ? []
        : [
            {
              field,
              message: `${field} must be a non-empty Soroban symbol up to 32 characters`,
            },
          ];
    case "vec":
      return Array.isArray(value)
        ? []
        : [{ field, message: `${field} must be an array` }];
    case "void":
      return value === undefined || value === null
        ? []
        : [{ field, message: `${field} must be undefined or null for void` }];
  }
}

function inferContractDataType(value: unknown): ContractDataType | undefined {
  if (isScVal(value)) return scValContractDataType(value);
  if (typeof value === "boolean") return "bool";
  if (typeof value === "bigint") return value >= 0n ? "u128" : "i128";
  if (typeof value === "number" && Number.isInteger(value)) {
    return value >= 0 && value <= 0xffffffff ? "u32" : "i128";
  }
  if (typeof value === "string") {
    if (isValidSorobanAddress(value)) return "address";
    return "string";
  }
  if (isBytesLike(value)) return "bytes";
  if (Array.isArray(value)) return "vec";
  if (isPlainObject(value) || value instanceof Map) return "map";
  if (value === undefined || value === null) return "void";
  return undefined;
}

function scValContractDataType(value: xdr.ScVal): ContractDataType | undefined {
  return SCV_NAME_TO_CONTRACT_DATA_TYPE[value.switch().name];
}

function normalizeContractDataType(type: string): ContractDataType | undefined {
  const normalized = type.toLowerCase().trim() as ContractDataType;
  return CONTRACT_DATA_TYPES.has(normalized) ? normalized : undefined;
}

function isValidContractId(contractId: string): boolean {
  if (typeof contractId !== "string" || contractId.length === 0) return false;
  try {
    StrKey.decodeContract(contractId);
    return true;
  } catch {
    return false;
  }
}

function isValidSorobanAddress(value: string): boolean {
  try {
    StrKey.decodeContract(value);
    return true;
  } catch {
    try {
      StrKey.decodeEd25519PublicKey(value);
      return true;
    } catch {
      return false;
    }
  }
}

function isScVal(value: unknown): value is xdr.ScVal {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { switch?: unknown }).switch === "function"
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array)
  );
}

function isBytesLike(value: unknown): boolean {
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) return true;
  return typeof value === "string" && isBase64(value);
}

function isBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function isIntegerInRange(value: unknown, min: bigint, max: bigint): boolean {
  const parsed = parseInteger(value);
  return parsed !== undefined && parsed >= min && parsed <= max;
}

function parseInteger(value: unknown): bigint | undefined {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value))
    return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  return undefined;
}

export { BATCH_INVOCATION_LIMIT } from "./types";
export { analyzeContractStorage } from "./storageAnalysis";
export type {
  ContractStorageEntry,
  StorageAnalysisOptions,
  StorageEntryReport,
  StorageRecommendation,
  StorageAnalysisReport,
} from "./storageAnalysis";

export {
  ContractStateHistory,
  createContractStateHistory,
  fingerprintState,
} from "./contractStateHistory";
export type {
  ContractStateSnapshotRecord,
  CaptureSnapshotInput,
  ContractStatePin,
  StateEntryChangeKind,
  StateEntryChange,
  ContractStateComparison,
  SnapshotIntegrityReport,
  SnapshotQuery,
} from "./contractStateHistory";

// ─── Contract state optimization (#514) ───────────────────────────────────────
export {
  compressContractState,
  decompressContractState,
  measureContractState,
  benchmarkContractState,
} from "./contractStateOptimization";
export type {
  StateEncoding,
  StateCompression,
  ContractStateOptimizeOptions,
  ContractStateMetadata,
  OptimizedContractState,
  ContractStateSizeReport,
  CompressionBenchmark,
} from "./contractStateOptimization";

export {
  MultiSigContractExecution,
  createMultiSigContractExecution,
} from "./multiSigExecution";
export type {
  ContractExecutionSigner,
  CreateSigningRequestInput,
  CollectedSignature,
  SigningRequestStatus,
  ContractSigningRequest,
  SigningRequestState,
} from "./multiSigExecution";

export {
  withExecutionPolicy,
  cleanupAllExecutionPolicies,
} from "./contractCallExecutionPolicy";
export type {
  ContractCallExecutionPolicy,
  TimeoutRecoveryStrategy,
} from "./contractCallExecutionPolicy";

export {
  recordContractInvocation,
  queryContractAuditLog,
  exportAuditLogAsJson,
  exportAuditLogAsCsv,
  clearContractAuditLog,
} from "./contractAuditTrail";
export type {
  ContractAuditEntry,
  ContractAuditFilter,
  ContractAuditStatus,
} from "./contractAuditTrail";

// ─── Contract upgrade detection ───────────────────────────────────────────────
export { detectContractUpgrade } from "./upgradeDetection";
export type {
  UpgradeEvent,
  ContractUpgradeDetectionOptions,
} from "./upgradeDetection";

// ─── Contract spec compatibility (#40) ────────────────────────────────────────
export {
  compareContractSpecs,
  validateContractSpec,
} from "./contractSpecCompatibility";
export type {
  ContractSpec,
  ContractSpecFunction,
  SpecCompatibilityReport,
  SpecCompatibilityChange,
  SpecCompatibilityStatus,
} from "./contractSpecCompatibility";

// ─── Authorization entry inspection (#319 guide) ──────────────────────────────
export {
  inspectAuthEntry,
  diagnoseAuthorizationFailure,
} from "./authEntryInspector";
export type {
  AuthEntryCredential,
  AuthEntryInspection,
  AuthorizationDiagnostic,
} from "./authEntryInspector";

// ─── Resource footprint comparison (#360) ─────────────────────────────────────
export {
  compareResourceFootprints,
  footprintFromSimulation,
} from "./resourceFootprintComparison";
export type {
  ResourceFootprintSample,
  ResourceFootprintSampleContext,
  ResourceFootprintComparison,
  ResourceFootprintMetricComparison,
  ResourceFootprintMetricKey,
  ResourceFootprintMetricUnit,
  ResourceFootprintMetricStatus,
} from "./resourceFootprintComparison";

// ─── Strict XDR argument validation (#372) ────────────────────────────────────
export { validateArgsStrict, encodeContractArgsStrict } from "./strictArgDecoding";
export type {
  StrictArgIssue,
  StrictArgValidationResult,
  StrictArgOptions,
} from "./strictArgDecoding";

// ─── Multi-endpoint simulation comparison (#377) ──────────────────────────────
export { compareSimulationEndpoints } from "./simulationComparison";
export type {
  SimulationEndpoint,
  EndpointSimulationResult,
  SimulationMismatch,
  SimulationComparisonReport,
} from "./simulationComparison";

// ─── Snapshot restore target preflight validation (#370) ──────────────────────
export { validateSnapshotRestoreTarget } from "./snapshotRestoreValidation";

// ─── Contract upgrade preflight checks (#357) ─────────────────────────────────
export { runUpgradePreflight } from "./upgradePreflight";
export type {
  UpgradePreflightOptions,
  UpgradePreflightResult,
  UpgradePreflightIdentity,
  UpgradePreflightVersionCheck,
  UpgradePreflightCompatibilityCheck,
  VersionCheckStatus,
} from "./upgradePreflight";

// ─── Network capability cache (#366) ──────────────────────────────────────────
export {
  NetworkCapabilityCache,
  buildCapabilityCacheKey,
  sharedNetworkCapabilityCache,
} from "./networkCapabilityCache";
export type {
  NetworkCapabilityCacheOptions,
} from "./networkCapabilityCache";

// ─── Ledger-aware TTL projection (#362) ───────────────────────────────────────
export {
  projectTtlExpiry,
  projectTtlFromMissing,
  TTL_PROJECTION_ASSUMPTIONS,
} from "./ttlProjection";
export type {
  TtlProjectionInput,
  TtlProjectionResult,
  ProjectTtlOptions,
} from "./ttlProjection";

// ─── Invocation tree authorization diagnostics (#359) ─────────────────────────
export {
  buildInvocationTreeDiagnostic,
  formatInvocationTreeDiagnostic,
} from "./invocationTreeDiagnostics";
export type {
  InvocationTreeNode,
  InvocationTreeDiagnostic,
  InvocationNodeRelationship,
  InvocationAuthStatus,
} from "./invocationTreeDiagnostics";

// ─── Simulation auth diagnostics (#361) ───────────────────────────────────────
export { classifySimulationFailure, diagnoseSimulationResult } from "./simulationAuthDiagnostics";
export type {
  SimulationFailureKind,
  SimulationAuthDiagnostic,
} from "./simulationAuthDiagnostics";

// ─── Contract client interface generator (#358) ───────────────────────────────
export {
  generateClientInterface,
  mapSpecTypeTsType,
} from "./contractClientGenerator";
export type {
  GeneratedClientInterface,
  GeneratedFunction,
  GeneratedParam,
  SpecFunctionInput,
  GenerateClientInterfaceOptions,
} from "./contractClientGenerator";

// ─── TTL extension policy (#510) ──────────────────────────────────────────────
export {
  evaluateTtlExtensionPolicy,
  evaluateTtlExtensionFee,
} from "./contractDataTtl";
export type {
  ContractStorageDurability,
  TtlExtensionAction,
  TtlExtensionPolicy,
  TtlExtensionDecision,
  TtlFeeEvaluation,
} from "./contractDataTtl";

// ─── Normalized Soroban error identifiers (#374) ─────────────────────────────
export {
  SOROBAN_ERROR_IDENTIFIERS,
  UNKNOWN_SOROBAN_ERROR_IDENTIFIER,
  CONTRACT_ERROR_IDENTIFIER,
  normalizeSorobanError,
  normalizeDecodedContractError,
  normalizeSorokitError,
  describeSorobanErrorIdentifier,
} from "./errorIdentifiers";
export type {
  SorobanErrorIdentifier,
  SorobanErrorEvidenceKind,
  SorobanErrorEvidence,
  SorobanErrorProviderData,
  NormalizedSorobanError,
} from "./errorIdentifiers";

// ─── Structured migration advisories from declared versions (#371) ───────────
export {
  parseDeclaredContractVersion,
  compareDeclaredContractVersions,
  recommendContractMigrationAdvisory,
  contractMigrationAdvisoryFromSnapshots,
  formatContractMigrationAdvisory,
} from "./contractMigrationAdvisory";
export type {
  DeclaredContractMigrationStep,
  DeclaredContractVersion,
  ContractMigrationAdvisoryStatus,
  ContractMigrationAdvisory,
  ContractMigrationAdvisoryInput,
} from "./contractMigrationAdvisory";

// ─── Readable contract state diff view (#345) ─────────────────────────────────
export {
  buildContractStateDiffView,
  decodeXdrStateValue,
  formatContractStateDiffText,
} from "./stateDiffView";
export type {
  DecodedValueStatus,
  ReadableXdrValue,
  ReadableContractStateDiffEntry,
  ReadableContractStateDiffSummary,
  ReadableContractStateDiff,
  ContractStateDiffViewOptions,
} from "./stateDiffView";
