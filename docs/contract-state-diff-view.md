# Readable Contract State Diff View

Comparing two Soroban contract snapshots (`diffContractState`) produces raw base64 XDR strings for keys and values. `buildContractStateDiffView` converts a `ContractStateDiff` into a structured, developer-friendly view that highlights added, removed, and changed entries while always preserving original encoded XDR and surfacing undecodable payloads honestly.

## Usage

```ts
import {
  captureContractState,
  diffContractState,
  buildContractStateDiffView,
} from "sorokit-core";

const before = await captureContractState(contractId, reader);
// ... invoke contract ...
const after = await captureContractState(contractId, reader);

const rawDiff = diffContractState(before, after);
const viewResult = buildContractStateDiffView(rawDiff);

if (viewResult.status === "error") {
  console.error(viewResult.error.code, viewResult.error.message);
} else {
  const view = viewResult.data;
  console.log(view.summary.headline);
  // e.g. "3 state changes (+1 added, -1 removed, ~1 changed)"

  for (const entry of view.entries) {
    // Accessible change symbol ("+" | "-" | "~") + screen-reader ariaLabel
    console.log(entry.changeSymbol, entry.key.display, "raw:", entry.key.rawXdr);
    if (entry.before) console.log("  before:", entry.before.display, entry.before.rawXdr);
    if (entry.after) console.log("  after: ", entry.after.display, entry.after.rawXdr);
  }

  // Copyable plain-text report with raw XDR preserved
  console.log(view.textReport);
}
```

## Key Guarantees

- **Added, removed, and changed classification:** Every entry carries `kind` (`"added" | "removed" | "changed"`), a non-color text prefix `changeSymbol` (`"+" | "-" | "~"`), and an accessible `ariaLabel`.
- **Original XDR always retained:** Every decoded key, `before`, and `after` value keeps its exact `rawXdr` string alongside `decoded`, `display`, and `scValType`.
- **Safe handling of undecodable XDR:** Malformed base64, non-`ScVal` XDR, or unsupported payloads never throw or vanish. They produce `status: "undecodable"`, an explicit `decodeError`, the original `rawXdr`, and increment `summary.undecodableEntries`.
- **Zero silent omission:** By default `summary.displayedChanges === summary.totalChanges` and every change entry is returned. If the caller passes `filterKinds`, `summary.totalChanges` still reports the full unfiltered count alongside `appliedKindFilter`.
- **BigInt & binary safety:** `u64`, `i64`, `u128`, `i128`, `Map`, and `Uint8Array`/`Buffer` values format deterministically without `JSON.stringify` crashes.
- **Explicit validation errors:** Passing a malformed or non-object diff returns `err(SorokitErrorCode.VALIDATION, ...)` instead of a success-shaped empty fallback.

## Configuration Options

| Option | Default | Description |
|---|---|---|
| `filterKinds` | `undefined` (all) | Explicit subset of `["added", "removed", "changed"]` to display while preserving `summary.totalChanges`. |
| `includeRawXdrInText` | `true` | Include `rawXdr` lines in `textReport`. |
| `decodeXdr` | `xdr.ScVal.fromXDR` + `scValToNative` | Optional custom decoder hook; errors are caught and surfaced as `status: "undecodable"`. |

## Runtime Assumptions

- Pure synchronous helper with no network calls; runs in Node.js 18+ and browsers.
- Default decoding expects base64-encoded Soroban `xdr.ScVal` strings (matching `ContractStateEntry.key` and `ContractStateEntry.value`). Non-`ScVal` ledger keys or opaque binary blobs are safely surfaced as `status: "undecodable"` with raw payloads intact.
