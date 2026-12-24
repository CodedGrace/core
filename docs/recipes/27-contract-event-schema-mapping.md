# Recipe 27 – Mapping Contract Event Topics to Validated Schemas

Decoding a Soroban event's topics is easy; knowing *which contract schema* those
topics belong to is the hard part. After a contract upgrade, yesterday's topic
layout silently mislabels today's payloads. This recipe shows the opt-in schema
mapping path: declare a schema per contract event, bind it to the deployed
contract's metadata, and decode every topic with an explicit per-topic outcome.

## Prerequisites

```ts
import {
  mapContractEventTopics,
  validateContractEventSchema,
  getContractVersion,
} from "sorokit-core";
```

---

## 1. Declare a schema for the contract's events

A schema is a plain, serializable object — generate it from the contract's spec
and keep it in version control next to the contract bindings it was produced
from:

```ts
const schema = {
  version: "1.4.2", // the contract's version metadata label
  contractId: "CCONTRACT",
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
  ],
};

const check = validateContractEventSchema(schema); // reusable in CI
if (check.status === "error") {
  throw new Error(check.error.message); // field-naming INVALID_CONFIG error
}
```

Supported topic kinds: `symbol`, `string`, `u32`, `u64`, `i128`, `bool`,
`address`, `bytes`, and `raw` (passthrough).

## 2. Bind the schema to the deployed contract before decoding

The mapping path validates the schema against contract metadata you supply —
typically the version read from the contract's `contractmetav0` section:

```ts
const version = await getContractVersion(rpcUrl, "CCONTRACT");

const result = mapContractEventTopics(rawEvent, schema, {
  contractId: "CCONTRACT",
  contractVersion: version.status === "ok" ? version.data.version : null,
});
```

Binding failures are typed `INVALID_CONFIG` errors, never silent fallbacks:

- schema `version` ≠ contract metadata version → regenerate the schema;
- contract exposes **no** version metadata (`contractVersion: null`) → the
  schema version cannot be validated, so mapping refuses to run;
- schema `contractId` ≠ binding or emitting contract id → the schema belongs to
  another contract and is rejected.

## 3. Decode topics and branch on per-topic outcomes

```ts
if (result.status === "error") {
  console.error(result.error.code, result.error.message);
  return;
}

const mapped = result.data;
switch (mapped.status) {
  case "mapped":   // every schema-described topic decoded
    break;
  case "partial":  // matched the schema, but inspect per-topic outcomes
    break;
  case "unmapped": // schema has no entry for this event name
    break;
}

for (const topic of mapped.topics) {
  // `topic.raw` is always present — undecodable topics stay inspectable.
  if (topic.status === "decoded") {
    console.log(topic.name, topic.declaredType, topic.value);
  } else if (topic.status === "undecodable") {
    console.warn(topic.index, topic.reason, topic.raw);
  } else if (topic.status === "missing") {
    console.warn(topic.reason); // schema expects a position the event lacked
  }
}
```

The payload gets the same treatment: `valueStatus` is `decoded`, `raw` (no
`valueType` declared), or `undecodable`, and `value` keeps the original payload
when decoding fails. The untouched event record is always available as
`mapped.raw`.

## Fallback behavior

Opting in changes nothing else: `decodeContractEvent`, event subscriptions, and
streaming paths keep their existing behavior. Unmapped events are returned with
`status: "unmapped"` and their raw topics (`status: "raw"`) so unknown or
newly added contract events remain fully inspectable instead of being dropped.

## Runtime and network assumptions

`mapContractEventTopics` and `validateContractEventSchema` perform no I/O —
no RPC, Horizon, or ledger access. The network/ledger linkage is yours: fetch
`getContractVersion` (one RPC read of contract metadata, cached for an hour by
default) before mapping when you want deployed-contract validation, and pin the
network passphrase your event stream is sourced from. Schema-assisted decoding
complements, and never replaces, contract authorization or audit review.
