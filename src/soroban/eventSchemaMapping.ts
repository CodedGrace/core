/**
 * Opt-in mapping of contract event topics to validated contract schemas (#363).
 *
 * Event consumers typically decode topic values with hand-written assumptions
 * about the emitting contract. This module adds an explicit, opt-in schema
 * mapping path: callers supply a declarative schema for the contract's events,
 * optionally bound to contract metadata (contract id and the contract's
 * version), and every topic is decoded against that schema with a per-topic
 * outcome. Events that do not match a schema entry, or whose topics cannot be
 * decoded, remain fully inspectable — the raw event is always preserved and
 * nothing is silently dropped or coerced into a success shape.
 *
 * The mapper performs no I/O: it never contacts RPC, Horizon, or the ledger.
 * Binding metadata (contract id and contract version) is supplied by the caller,
 * typically from `getContractVersion`, so the network and ledger assumptions
 * stay in the caller's hands.
 *
 * Schema validation is strict on purpose: a schema whose version does not match
 * the deployed contract's metadata version fails the mapping with a typed error
 * instead of decoding against a schema the contract may have outgrown.
 */

import { err, ok, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

/** Topic value kinds supported by the declarative schema. */
export type ContractEventTopicType =
  | "symbol"
  | "string"
  | "u32"
  | "u64"
  | "i128"
  | "bool"
  | "address"
  | "bytes"
  | "raw";

/** Schema description of one positional event topic. */
export interface ContractEventTopicSchema {
  /** Zero-based topic position this entry describes. */
  index: number;
  /** Optional field name, recorded on the mapped topic for readability. */
  name?: string;
  /** Declared topic kind used to decode the raw topic string. */
  type: ContractEventTopicType;
}

/** Schema description of one contract event. */
export interface ContractEventSchemaEntry {
  /** Event name (e.g. "transfer"), matched against the emitted event name. */
  name: string;
  /** Positional topic schemas, matched by `index`. */
  topics: ContractEventTopicSchema[];
  /** Optional declared kind for the event payload value. */
  valueType?: ContractEventTopicType;
}

/**
 * Declarative event schema for one contract. `version` should carry the
 * contract's version metadata label (for example `"1.4.2"`) so the schema can
 * be validated against the deployed contract before any topic is decoded.
 */
export interface ContractEventSchema {
  /** Schema version; compared against the contract's metadata version. */
  version: string;
  /** Contract id the schema was generated for, when known. */
  contractId?: string;
  /** Event entries keyed by event name. */
  events: ContractEventSchemaEntry[];
}

/**
 * Contract metadata the schema is validated against (#363). Both fields are
 * caller-supplied — fetch them with `getContractVersion` / your contract
 * registry before mapping when you want the deployed-contract linkage.
 */
export interface ContractEventSchemaBinding {
  /** Deployed contract id the events are expected to come from. */
  contractId?: string;
  /**
   * Contract version observed in metadata. `null` means the contract exposes no
   * version metadata, which fails schema validation explicitly rather than
   * decoding against an unverifiable schema.
   */
  contractVersion?: string | null;
}

/** Outcome of decoding a single mapped topic. */
export type MappedContractEventTopicStatus =
  | "decoded"
  | "raw"
  | "undecodable"
  | "missing";

/** One mapped topic: the raw value is always preserved. */
export interface MappedContractEventTopic {
  index: number;
  name?: string;
  /** Raw topic value exactly as received. */
  raw?: string;
  /** Decoded value, present only when the topic was decoded. */
  value?: unknown;
  status: MappedContractEventTopicStatus;
  /** Declared schema type for this position, when the schema described one. */
  declaredType?: ContractEventTopicType;
  /** Reason the topic could not be decoded, when status is "undecodable". */
  reason?: string;
}

/** Outcome of mapping one event against a schema. */
export type ContractEventSchemaMappingStatus =
  | "mapped"
  | "partial"
  | "unmapped";

/** Result of mapping a single raw contract event against a schema (#363). */
export interface MappedContractEvent {
  contractId: string;
  name: string;
  /**
   * - "mapped": every schema-described topic decoded;
   * - "partial": the event matched a schema entry but at least one topic was
   *   undecodable, missing, or present without a schema description;
   * - "unmapped": the schema has no entry for this event name — the raw event
   *   and its topics are still returned for inspection.
   */
  status: ContractEventSchemaMappingStatus;
  topics: MappedContractEventTopic[];
  /** Event payload value, decoded when the schema declared a value type. */
  value?: unknown;
  /** Outcome of the payload decoding: "decoded", "raw", or "undecodable". */
  valueStatus: "decoded" | "raw" | "undecodable";
  /** Schema version the mapping ran against, or null when unmapped. */
  schemaVersion: string | null;
  /** The untouched raw event record. */
  raw: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TOPIC_TYPES: readonly ContractEventTopicType[] = [
  "symbol",
  "string",
  "u32",
  "u64",
  "i128",
  "bool",
  "address",
  "bytes",
  "raw",
];

function isTopicType(value: unknown): value is ContractEventTopicType {
  return typeof value === "string" && (TOPIC_TYPES as readonly string[]).includes(value);
}

/**
 * Validate a declarative event schema without mapping anything (#363).
 *
 * Returns the schema unchanged when every entry declares a name and a topic
 * list of `{ index, type }` entries with known topic kinds, and fails with a
 * field-naming `INVALID_CONFIG` error otherwise. Exposed so CI or a contract
 * registry can reject malformed schemas before they reach event consumers.
 */
export function validateContractEventSchema(
  schema: unknown,
): SorokitResult<ContractEventSchema> {
  if (!isRecord(schema)) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Event schema must be an object with a `version` string and an `events` array.",
    );
  }
  if (typeof schema.version !== "string" || schema.version.trim() === "") {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Event schema is missing a non-empty `version` string; set it to the contract's version metadata so mappings can be validated against the deployed contract.",
    );
  }
  if (!Array.isArray(schema.events)) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Event schema is missing an `events` array; declare one entry per event name the contract emits.",
    );
  }
  if (
    schema.contractId !== undefined &&
    typeof schema.contractId !== "string"
  ) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      "Event schema `contractId` must be a string when provided.",
    );
  }
  for (let entryIndex = 0; entryIndex < schema.events.length; entryIndex++) {
    const entry = schema.events[entryIndex];
    if (!isRecord(entry)) {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Event schema entry ${entryIndex} must be an object with a \`name\` string and a \`topics\` array.`,
      );
    }
    if (typeof entry.name !== "string" || entry.name === "") {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Event schema entry ${entryIndex} is missing a non-empty \`name\` string.`,
      );
    }
    if (!Array.isArray(entry.topics)) {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Event schema entry ${entryIndex} (${entry.name}) is missing a \`topics\` array.`,
      );
    }
    if (
      entry.valueType !== undefined &&
      !isTopicType(entry.valueType)
    ) {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Event schema entry ${entryIndex} (${entry.name}) declares an unknown \`valueType\`; supported kinds are ${TOPIC_TYPES.join(", ")}.`,
      );
    }
    for (let topicIndex = 0; topicIndex < entry.topics.length; topicIndex++) {
      const topic = entry.topics[topicIndex];
      if (!isRecord(topic)) {
        return err(
          SorokitErrorCode.INVALID_CONFIG,
          `Event schema entry ${entryIndex} (${entry.name}) has a malformed topic at position ${topicIndex}; expected \`{ index, type }\`.`,
        );
      }
      if (typeof topic.index !== "number" || !Number.isInteger(topic.index) || topic.index < 0) {
        return err(
          SorokitErrorCode.INVALID_CONFIG,
          `Event schema entry ${entryIndex} (${entry.name}) has a topic at position ${topicIndex} whose \`index\` is not a non-negative integer.`,
        );
      }
      if (!isTopicType(topic.type)) {
        return err(
          SorokitErrorCode.INVALID_CONFIG,
          `Event schema entry ${entryIndex} (${entry.name}) has a topic at position ${topicIndex} with an unknown \`type\`; supported kinds are ${TOPIC_TYPES.join(", ")}.`,
        );
      }
      if (topic.name !== undefined && typeof topic.name !== "string") {
        return err(
          SorokitErrorCode.INVALID_CONFIG,
          `Event schema entry ${entryIndex} (${entry.name}) has a topic at position ${topicIndex} whose \`name\` is not a string.`,
        );
      }
    }
  }
  return ok(schema as unknown as ContractEventSchema);
}

/**
 * Validate a schema against the deployed contract's metadata (#363).
 *
 * - A schema `contractId` must match the binding's contract id.
 * - A schema `contractId` must match the emitting event's contract id.
 * - When the binding carries a contract version, the schema `version` must
 *   equal it; a `null` version (contract exposes no version metadata) fails
 *   validation instead of decoding against an unverifiable schema.
 */
function validateSchemaBinding(
  schema: ContractEventSchema,
  eventContractId: string,
  binding?: ContractEventSchemaBinding,
): SorokitResult<true> {
  if (binding?.contractId !== undefined && schema.contractId !== undefined) {
    if (schema.contractId !== binding.contractId) {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Event schema was generated for contract ${schema.contractId} but the binding targets contract ${binding.contractId}. Regenerate the schema for the deployed contract before decoding events.`,
      );
    }
  }
  if (schema.contractId !== undefined && schema.contractId !== eventContractId) {
    return err(
      SorokitErrorCode.INVALID_CONFIG,
      `Event schema was generated for contract ${schema.contractId} but the event was emitted by contract ${eventContractId}. Refusing to decode topics against another contract's schema.`,
    );
  }
  if (binding?.contractVersion !== undefined) {
    if (binding.contractVersion === null) {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Contract ${eventContractId} exposes no version metadata, so the event schema version (${schema.version}) cannot be validated against the deployed contract. Record a version in the contract's contractmetav0 section, or decode events without a schema binding.`,
      );
    }
    if (binding.contractVersion !== schema.version) {
      return err(
        SorokitErrorCode.INVALID_CONFIG,
        `Event schema version ${schema.version} does not match the deployed contract's metadata version ${binding.contractVersion}. Regenerate the schema from the deployed contract before decoding events.`,
      );
    }
  }
  return ok(true);
}

function decodeTopicValue(
  raw: string,
  type: ContractEventTopicType,
): { status: "decoded" | "raw" | "undecodable"; value?: unknown; reason?: string } {
  switch (type) {
    case "raw":
      return { status: "raw", value: raw };
    case "symbol":
    case "string":
    case "bytes":
      if (raw.length === 0) {
        return {
          status: "undecodable",
          reason: `expected a non-empty ${type} topic, received an empty value`,
        };
      }
      return { status: "decoded", value: raw };
    case "u32": {
      if (!/^\d+$/.test(raw)) {
        return {
          status: "undecodable",
          reason: `expected a u32 topic, received "${raw}"`,
        };
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 0xffff_ffff) {
        return {
          status: "undecodable",
          reason: `u32 topic "${raw}" is outside the 32-bit unsigned range`,
        };
      }
      return { status: "decoded", value: parsed };
    }
    case "u64":
    case "i128":
      try {
        return { status: "decoded", value: BigInt(raw) };
      } catch {
        return {
          status: "undecodable",
          reason: `expected a ${type} topic, received "${raw}"`,
        };
      }
    case "bool":
      if (raw === "true") return { status: "decoded", value: true };
      if (raw === "false") return { status: "decoded", value: false };
      return {
        status: "undecodable",
        reason: `expected a bool topic ("true"|"false"), received "${raw}"`,
      };
    case "address":
      if (!/^[CG][A-Z2-7]{55}$/.test(raw)) {
        return {
          status: "undecodable",
          reason: `expected a strkey address topic (C…/G…), received "${raw}"`,
        };
      }
      return { status: "decoded", value: raw };
    default:
      return {
        status: "undecodable",
        reason: `unsupported topic type "${String(type)}"`,
      };
  }
}

/**
 * Map a raw contract event's topics against a validated schema (#363).
 *
 * Opt-in: `decodeContractEvent` and the streaming paths keep their existing
 * behavior; call this when you have a schema for the emitting contract.
 *
 * Outcomes:
 * - `status: "mapped"` — the event matched a schema entry and every
 *   schema-described topic decoded;
 * - `status: "partial"` — the event matched a schema entry but a topic was
 *   undecodable, expected-but-missing, or present without a schema
 *   description; each topic reports its own outcome and raw value;
 * - `status: "unmapped"` — the schema has no entry for the event name; topics
 *   are returned with status "raw" and the raw event is preserved.
 *
 * Failures are explicit typed errors: malformed events return
 * `CONTRACT_READ_FAILED`, and malformed schemas or metadata/version mismatches
 * return `INVALID_CONFIG` with a field-naming message. Undecodable topics are
 * per-topic outcomes, never a swallowed error.
 */
export function mapContractEventTopics(
  rawEvent: unknown,
  schema: ContractEventSchema,
  binding?: ContractEventSchemaBinding,
): SorokitResult<MappedContractEvent> {
  const validatedSchema = validateContractEventSchema(schema);
  if (validatedSchema.status === "error") {
    return validatedSchema;
  }

  if (!isRecord(rawEvent)) {
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      "malformed event: expected an object",
    );
  }

  const contractId = String(rawEvent.contractId ?? rawEvent.contract_id ?? "");
  const name = String(rawEvent.name ?? rawEvent.event_type ?? "");
  if (contractId === "" || name === "") {
    return err(
      SorokitErrorCode.CONTRACT_READ_FAILED,
      "malformed event: expected non-empty `contractId` and `name` fields so the event can be matched to a schema entry.",
    );
  }

  const bindingCheck = validateSchemaBinding(validatedSchema.data, contractId, binding);
  if (bindingCheck.status === "error") {
    return bindingCheck;
  }

  const rawTopics = rawEvent.topics;
  const topics: string[] = Array.isArray(rawTopics)
    ? rawTopics
        .filter((topic): topic is string | number | boolean => topic != null)
        .map(String)
    : [];

  const entry = validatedSchema.data.events.find(
    (candidate) => candidate.name === name,
  );

  if (entry === undefined) {
    return ok({
      contractId,
      name,
      status: "unmapped",
      topics: topics.map((raw, index) => ({
        index,
        raw,
        status: "raw" as const,
      })),
      value: rawEvent.value,
      valueStatus: "raw",
      schemaVersion: validatedSchema.data.version,
      raw: rawEvent,
    });
  }

  const byIndex = new Map<number, (typeof entry.topics)[number]>();
  for (const topic of entry.topics) {
    byIndex.set(topic.index, topic);
  }

  const mapped: MappedContractEventTopic[] = [];
  let fullyDecoded = true;

  for (let index = 0; index < topics.length; index++) {
    const raw = topics[index] as string;
    const described = byIndex.get(index);
    if (described === undefined) {
      fullyDecoded = false;
      mapped.push({ index, raw, status: "raw" });
      continue;
    }
    byIndex.delete(index);
    const decoded = decodeTopicValue(raw, described.type);
    if (decoded.status !== "decoded") {
      fullyDecoded = false;
    }
    mapped.push({
      index,
      ...(described.name !== undefined ? { name: described.name } : {}),
      raw,
      ...(decoded.status === "decoded" ? { value: decoded.value } : {}),
      status: decoded.status,
      declaredType: described.type,
      ...(decoded.reason !== undefined ? { reason: decoded.reason } : {}),
    });
  }

  // Schema-described positions the event did not carry.
  for (const described of [...byIndex.values()].sort((a, b) => a.index - b.index)) {
    fullyDecoded = false;
    mapped.push({
      index: described.index,
      ...(described.name !== undefined ? { name: described.name } : {}),
      status: "missing",
      declaredType: described.type,
      reason: `schema expects a topic at position ${described.index} but the event did not carry one`,
    });
  }

  mapped.sort((left, right) => left.index - right.index);

  let value: unknown = rawEvent.value;
  let valueStatus: "decoded" | "raw" | "undecodable" = "raw";
  if (entry.valueType !== undefined) {
    const rawValue = rawEvent.value;
    const decodedValue =
      rawValue === undefined || rawValue === null
        ? { status: "undecodable" as const, reason: "event carried no payload value" }
        : decodeTopicValue(String(rawValue), entry.valueType);
    valueStatus = decodedValue.status;
    value = decodedValue.status === "decoded" ? decodedValue.value : rawValue;
    if (decodedValue.status !== "decoded") {
      fullyDecoded = false;
    }
  }

  return ok({
    contractId,
    name,
    status: fullyDecoded ? "mapped" : "partial",
    topics: mapped,
    ...(value !== undefined ? { value } : {}),
    valueStatus,
    schemaVersion: validatedSchema.data.version,
    raw: rawEvent,
  });
}
