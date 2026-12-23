# Typed Contract Client Generation

`generateClientInterface` turns a contract spec into a TypeScript interface. Unsupported
spec types fail explicitly rather than silently mapping to `any`.

## Basic usage

```ts
import { generateClientInterface } from "sorokit-core";

const result = generateClientInterface([
  { name: "transfer", params: ["address", "address", "u128"], returns: "bool" },
  { name: "balance",  params: ["address"],                    returns: "u128" },
]);

if (result.status === "error") {
  console.error(result.error.message);
} else {
  const { source, fullyTyped, unsupportedFunctions } = result.data;
  console.log(source);
  // export interface ContractClient {
  //   transfer(param0: string, param1: string, param2: bigint): boolean;
  //   balance(param0: string): bigint;
  // }
}
```

## Supported spec types

| Spec type | TypeScript type |
|---|---|
| `u32`, `u64`, `u128`, `u256`, `i32`, `i64`, `i128`, `i256` | `bigint` |
| `bool` | `boolean` |
| `string`, `symbol` | `string` |
| `bytes`, `bytes_n` | `Uint8Array` |
| `address` | `string` |
| `void` | `void` |
| `map` | `Map<unknown, unknown>` |
| `vec` | `unknown[]` |

Any type not in this table is **unsupported**. By default it maps to `unknown` and the
function is listed in `unsupportedFunctions`. Use `strict: true` to fail instead.

## Strict mode

```ts
const result = generateClientInterface(functions, { strict: true });
// Returns error if any function uses an unsupported spec type
```

## XDR conversion

This module generates TypeScript type signatures only. It does not perform XDR
serialization or deserialization. Use `encodeContractArgs` and `decodeContractValue`
from the same package to handle XDR at invocation time.

## Limitations

- Parameter names are generated as `param0`, `param1`, etc. Contract specs do not
  always carry parameter names.
- Complex or custom struct types are not currently mapped — they appear as `unknown`
  with an explicit warning comment in the generated source.
- The generated interface is a TypeScript source string; it is not compiled or validated
  beyond string formatting.
