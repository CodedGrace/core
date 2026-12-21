/**
 * Event schema mapping tests (#363).
 *
 * Fixtures are representative Soroban contract event records (contractId, name,
 * positional topics, payload value). Every case is offline: no RPC, Horizon, or
 * ledger access is required.
 */
import { describe, expect, it } from "vitest";
import { SorokitErrorCode } from "../shared/response";
import {
  mapContractEventTopics,
  validateContractEventSchema,
} from "./eventSchemaMapping";
import type { ContractEventSchema } from "./eventSchemaMapping";

const CONTRACT_ID = "CCONTRACT";
const OTHER_CONTRACT_ID = "COTHERCONTRACT";
const ADDRESS_TOPIC = `C${"A".repeat(55)}`;

const schema: ContractEventSchema = {
  version: "1.4.2",
  contractId: CONTRACT_ID,
  events: [
    {
      name: "transfer",
      topics: [
        { index: 0, name: "event", type: "symbol" },
        { index: 1, name: "sequence", type: "u32" },
        { index: 2, name: "amount", type: "u64" },
        { index: 3, name: "flag", type: "bool" },
        { index: 4, name: "to", type: "address" },
      ],
      valueType: "u32",
    },
    {
      name: "burn",
      topics: [{ index: 0, name: "event", type: "symbol" }],
    },
  ],
};

const matchingEvent = {
  contractId: CONTRACT_ID,
  name: "transfer",
  topics: ["transfer", "42", "1000", "true", ADDRESS_TOPIC],
  value: "7",
};

describe("validateContractEventSchema", () => {
  it("accepts a well-formed schema", () => {
    const result = validateContractEventSchema(schema);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.version).toBe("1.4.2");
    }
  });

  it("rejects a schema without a version", () => {
    const result = validateContractEventSchema({ events: [] });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain("version");
    }
  });

  it("rejects a schema with an unknown topic type", () => {
    const result = validateContractEventSchema({
      version: "1.4.2",
      events: [
        {
          name: "transfer",
          topics: [{ index: 0, type: "float" as never }],
        },
      ],
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toContain("unknown `type`");
    }
  });
});

describe("mapContractEventTopics", () => {
  it("decodes topics against a matching schema", () => {
    const result = mapContractEventTopics(matchingEvent, schema, {
      contractId: CONTRACT_ID,
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.status).toBe("mapped");
      expect(result.data.schemaVersion).toBe("1.4.2");
      expect(result.data.topics).toHaveLength(5);

      const [symbol, sequence, amount, flag, to] = result.data.topics;
      expect(symbol).toMatchObject({
        index: 0,
        name: "event",
        raw: "transfer",
        status: "decoded",
        value: "transfer",
        declaredType: "symbol",
      });
      expect(sequence).toMatchObject({ status: "decoded", value: 42 });
      expect(amount).toMatchObject({ status: "decoded", value: 1000n });
      expect(flag).toMatchObject({ status: "decoded", value: true });
      expect(to).toMatchObject({
        status: "decoded",
        value: ADDRESS_TOPIC,
        declaredType: "address",
      });
      expect(result.data.valueStatus).toBe("decoded");
      expect(result.data.value).toBe(7);
      expect(result.data.raw).toBe(matchingEvent);
    }
  });

  it("is deterministic for the same event and schema", () => {
    const first = mapContractEventTopics(matchingEvent, schema, {
      contractVersion: "1.4.2",
    });
    const second = mapContractEventTopics(matchingEvent, schema, {
      contractVersion: "1.4.2",
    });
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    if (first.status === "ok" && second.status === "ok") {
      expect(JSON.stringify(second.data)).toBe(JSON.stringify(first.data));
    }
  });

  it("fails schema validation when the version does not match contract metadata", () => {
    const result = mapContractEventTopics(matchingEvent, schema, {
      contractId: CONTRACT_ID,
      contractVersion: "2.0.0",
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain("1.4.2");
      expect(result.error.message).toContain("2.0.0");
    }
  });

  it("fails schema validation when the contract exposes no version metadata", () => {
    const result = mapContractEventTopics(matchingEvent, schema, {
      contractId: CONTRACT_ID,
      contractVersion: null,
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain("no version metadata");
    }
  });

  it("refuses to decode events emitted by a different contract", () => {
    const foreignEvent = { ...matchingEvent, contractId: OTHER_CONTRACT_ID };
    const result = mapContractEventTopics(foreignEvent, schema);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain(OTHER_CONTRACT_ID);
    }
  });

  it("refuses a schema bound to a different contract id than the metadata binding", () => {
    const result = mapContractEventTopics(matchingEvent, schema, {
      contractId: OTHER_CONTRACT_ID,
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.message).toContain(OTHER_CONTRACT_ID);
    }
  });

  it("keeps unmapped events inspectable instead of failing", () => {
    const unknownEvent = {
      contractId: CONTRACT_ID,
      name: "pause",
      topics: ["admin"],
      value: "x",
    };
    const result = mapContractEventTopics(unknownEvent, schema, {
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.status).toBe("unmapped");
      expect(result.data.topics).toEqual([
        { index: 0, raw: "admin", status: "raw" },
      ]);
      expect(result.data.raw).toBe(unknownEvent);
      expect(result.data.schemaVersion).toBe("1.4.2");
    }
  });

  it("marks undecodable topics as partial while preserving raw values", () => {
    const badNumberEvent = {
      contractId: CONTRACT_ID,
      name: "transfer",
      topics: ["transfer", "not-a-number", "1000", "true", ADDRESS_TOPIC],
      value: "7",
    };
    const result = mapContractEventTopics(badNumberEvent, schema, {
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.status).toBe("partial");
      expect(result.data.topics[1]).toMatchObject({
        index: 1,
        raw: "not-a-number",
        status: "undecodable",
        declaredType: "u32",
      });
      expect(result.data.topics[1]?.reason).toContain("u32");
      // Sibling topics still decode.
      expect(result.data.topics[2]).toMatchObject({ status: "decoded", value: 1000n });
    }
  });

  it("reports schema-described topics the event did not carry", () => {
    const shortEvent = {
      contractId: CONTRACT_ID,
      name: "transfer",
      topics: ["transfer"],
      value: "7",
    };
    const result = mapContractEventTopics(shortEvent, schema, {
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.status).toBe("partial");
      expect(result.data.topics[1]).toMatchObject({
        index: 1,
        status: "missing",
        declaredType: "u32",
      });
      expect(result.data.topics[1]?.reason).toContain("position 1");
    }
  });

  it("reports extra topics the schema does not describe", () => {
    const extraEvent = {
      contractId: CONTRACT_ID,
      name: "burn",
      topics: ["burn", "surplus"],
      value: undefined,
    };
    const result = mapContractEventTopics(extraEvent, schema, {
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.status).toBe("partial");
      expect(result.data.topics[0]).toMatchObject({ status: "decoded", value: "burn" });
      expect(result.data.topics[1]).toMatchObject({ index: 1, raw: "surplus", status: "raw" });
      // No valueType declared for burn: the payload stays raw, not decoded.
      expect(result.data.valueStatus).toBe("raw");
    }
  });

  it("marks an undecodable payload value explicitly", () => {
    const badValueEvent = {
      contractId: CONTRACT_ID,
      name: "transfer",
      topics: ["transfer", "42", "1000", "true", ADDRESS_TOPIC],
      value: "NaN-ish",
    };
    const result = mapContractEventTopics(badValueEvent, schema, {
      contractVersion: "1.4.2",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.status).toBe("partial");
      expect(result.data.valueStatus).toBe("undecodable");
      expect(result.data.value).toBe("NaN-ish");
    }
  });

  it("rejects malformed events with a typed error", () => {
    expect(mapContractEventTopics(null, schema).status).toBe("error");
    const unnamed = mapContractEventTopics(
      { contractId: CONTRACT_ID, topics: [] },
      schema,
    );
    expect(unnamed.status).toBe("error");
    if (unnamed.status === "error") {
      expect(unnamed.error.code).toBe(SorokitErrorCode.CONTRACT_READ_FAILED);
      expect(unnamed.error.message).toContain("contractId");
    }
  });

  it("rejects a malformed schema instead of mapping with it", () => {
    const result = mapContractEventTopics(matchingEvent, {
      version: "",
      events: [],
    });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
      expect(result.error.message).toContain("version");
    }
  });
});
