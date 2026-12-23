# Nested Contract Failure Decoding

When a Soroban contract call fails, the error may contain nested sub-invocation failures
from inner contract calls. `decodeNestedContractFailure` traverses the full failure tree
so you can see exactly which invocation failed at which depth.

## Usage

```ts
import {
  decodeNestedContractFailure,
  formatNestedContractFailure,
} from "sorokit-core";

// simulationError may come from simulateTransaction or invokeContract
const tree = decodeNestedContractFailure(simulationError);

// Print a readable indented summary
console.log(formatNestedContractFailure(tree));
// [0] ROUTER_SLIPPAGE_EXCEEDED: The realized swap price exceeded the allowed slippage tolerance.
//   [1] ROUTER_INSUFFICIENT_LIQUIDITY: Insufficient liquidity in one or more pools along the route.

// Access the full tree programmatically
console.log(`Total failures: ${tree.totalFailures}`);
for (const node of tree.flat) {
  console.log(`${"  ".repeat(node.depth)}[${node.depth}] ${node.decoded.message}`);
  if (node.decoded.remediation) {
    console.log(`${"  ".repeat(node.depth)}  → ${node.decoded.remediation}`);
  }
}
```

## Invocation path trace

Every node carries a full `invocationPath` array — an ordered list of
`InvocationTraceEntry` objects from the root invocation down to that node.
This lets you inspect the exact call chain that led to any failure without
traversing the tree manually.

```ts
const tree = decodeNestedContractFailure(simulationError);

for (const node of tree.flat) {
  if (node.children.length === 0) {
    // Leaf node — the innermost failure
    console.log("Call chain to deepest failure:");
    for (const entry of node.invocationPath) {
      console.log(`  [${ entry.depth }] ${ entry.code ?? "(unknown)" }: ${ entry.message }`);
    }
  }
}
```

Each `InvocationTraceEntry` has:

| Field | Type | Description |
|---|---|---|
| `depth` | `number` | Call depth (0 = root invocation) |
| `code` | `string \| null` | Error code at this level, or `null` if unavailable |
| `message` | `string` | Human-readable message at this level |

## Tree structure

| Property | Description |
|---|---|
| `tree.root` | Root failure node (depth 0) |
| `tree.totalFailures` | Count of all nodes including children |
| `tree.flat` | Depth-first flat list, root first |
| `node.depth` | Call depth (0 = top-level invocation) |
| `node.decoded` | `DecodedContractError` from `decodeContractError` |
| `node.decoded.raw` | Original error value — never dropped |
| `node.children` | Direct sub-call failures |
| `node.invocationPath` | Full ancestor chain from root to this node |

## Custom error maps

Pass your own error map to decode application-specific contract errors. Use
`createContractErrorMap` for a typed, entry-based API or `mergeContractErrorMaps`
to combine maps:

```ts
import {
  createContractErrorMap,
  mergeContractErrorMaps,
  FACTORY_CONTRACT_ERRORS,
  decodeNestedContractFailure,
} from "sorokit-core";

const myMap = createContractErrorMap([
  { code: "POOL_LOCKED", message: "Pool is locked for settlement.", remediation: "Wait for settlement to complete." },
  { code: 42, message: "Custom numeric error." },
]);

// Merge with an existing built-in map so both are decoded
const combined = mergeContractErrorMaps(FACTORY_CONTRACT_ERRORS, myMap);

const tree = decodeNestedContractFailure(error, combined);
```

You may also pass a plain object map directly (backward-compatible):

```ts
const myMap = {
  POOL_LOCKED: { message: "Pool is locked for settlement." },
};
const tree = decodeNestedContractFailure(error, myMap);
```

## Safe decoding

`decodeContractErrorSafe` wraps `decodeContractError` and is guaranteed never
to throw, even on circular references or other hostile input:

```ts
import { decodeContractErrorSafe } from "sorokit-core";

// Safe to call from catch blocks
const decoded = decodeContractErrorSafe(error, { errorMap: myMap });
```

## Notes

- The original RPC response is preserved at every node via `decoded.raw`. Nothing is dropped.
- `causes` arrays inside error objects are traversed automatically.
- The function never throws on malformed or null input.
- `invocationPath` is always present. For the root node it contains exactly one entry.
