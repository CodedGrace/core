# Strict Contract Argument Decoding (#372)

## Problem

The default `encodeContractArgs` and `decodeContractValue` functions are intentionally permissive. When a value doesn't match its declared type, they attempt a best-effort conversion via `nativeToScVal` rather than raising an error. This is useful for quick prototyping but can silently mask malformed or ambiguous values before they reach a Soroban contract.

For example, passing a negative number for a `u32` argument or a 300-character string for a `symbol` will not cause an error at the encoding step — the issue only surfaces (if at all) during simulation or on-chain execution, where error messages are harder to attribute back to the original call site.

Strict mode addresses this by validating JS values against their declared types **before** any XDR is produced.

---

## APIs

### `validateArgsStrict(method, jsValues)`

Validates a list of JS values against the declared argument types of a contract method. Returns a `StrictArgValidationResult` with a `valid` flag and an array of `StrictArgIssue` objects describing every problem found.

This runs no encoding — it is a pure validation step you can call before constructing a transaction, to show user-facing errors early.

```typescript
import { validateArgsStrict } from "@sorokit/core";

const { valid, issues } = validateArgsStrict(method, [100n, "transfer"]);
if (!valid) {
  for (const issue of issues) {
    console.error(`[arg ${issue.argIndex}] ${issue.argName}: ${issue.message}`);
  }
}
```

### `encodeContractArgsStrict(method, jsValues, options)`

Combines strict validation and encoding in one call. When `options.strict` is `true`, all arguments are validated before encoding. If any argument fails, a `SorokitResult` error is returned — no XDR is produced.

When `options.strict` is `false` or the option is omitted, it delegates directly to `encodeContractArgs` with no extra overhead.

```typescript
import { encodeContractArgsStrict } from "@sorokit/core";

const result = encodeContractArgsStrict(method, [100n], { strict: true });

if (result.status === "error") {
  console.error(result.error.message);
  // "Strict argument validation failed for method "transfer": ..."
} else {
  // result.data is xdr.ScVal[] ready for prepareContractCall
}
```

---

## Opt-in behavior

Strict mode is **never activated by default**. The existing `encodeContractArgs` and `decodeContractValue` functions are completely unchanged. Callers opt in by:

1. Calling `validateArgsStrict` explicitly before encoding, or
2. Passing `{ strict: true }` to `encodeContractArgsStrict`.

---

## What strict mode validates

| Declared type | Accepted JS types | Additional checks |
|---|---|---|
| `bool` | `boolean` | — |
| `u32` | `number` (integer), `bigint` | Range: 0 – 4,294,967,295 |
| `i32` | `number` (integer), `bigint` | Range: −2,147,483,648 – 2,147,483,647 |
| `u64` | `number`, `bigint` | Range: 0 – 2⁶⁴−1 |
| `i64` | `number`, `bigint` | Range: −2⁶³ – 2⁶³−1 |
| `u128` | `number`, `bigint` | Range: 0 – 2¹²⁸−1 |
| `i128` | `number`, `bigint` | Range: −2¹²⁷ – 2¹²⁷−1 |
| `string` | `string` | Valid UTF-8 (round-trip check) |
| `symbol` | `string` | Length 1–32 characters |
| `bytes` | `Uint8Array`, `Buffer` | — |
| `address` | `string` | 56 uppercase alphanumeric characters |
| `vec` / `array` | `Array` | — |
| `map` | plain `object` (non-array) | — |
| `struct` / `custom` | plain `object` (non-array) | All declared `fields` must be present |
| `void` | `undefined`, `null` | No other value accepted |
| *(unknown type)* | — | Always rejected with "unrecognized type" |

In addition:

- **Argument count mismatch** — if the number of values provided doesn't match `method.inputs.length`, strict mode reports a single issue with `argIndex: -1` and returns immediately without checking individual arguments.
- **Null/undefined for non-void types** — `null` and `undefined` are always rejected for any type other than `void`.

---

## Types

```typescript
interface StrictArgIssue {
  argIndex: number;       // zero-based; -1 for count mismatch
  argName: string;        // name from method.inputs
  declaredType: string;   // normalized type name
  message: string;        // human-readable description
}

interface StrictArgValidationResult {
  valid: boolean;
  issues: StrictArgIssue[];
}

interface StrictArgOptions {
  strict: boolean;
}
```

---

## Default behavior is unchanged

Existing code that calls `encodeContractArgs` or `decodeContractValue` directly is unaffected. No configuration changes are required to keep the current permissive behavior. Strict mode is an additive, opt-in feature only.
