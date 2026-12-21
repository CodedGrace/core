# Recipe 25 – WASM Validation Provenance Reports

`validateContractWasm` answers "is this artifact structurally deployable?".
Once you have that answer, the next question in any post-incident review or CI
audit is "which exact bytes were checked, and under which rules?" This recipe
shows how to record that linkage with a deterministic provenance report.

## Prerequisites

```ts
import {
  buildContractWasmValidationReport,
  computeContractWasmDigest,
} from "sorokit-core";
```

---

## 1. Validate the artifact and record its provenance

`buildContractWasmValidationReport` runs the same structural validation as
`validateContractWasm` and, only when the artifact is valid, produces a report
that ties the outcome to the artifact bytes.

```ts
import fs from "node:fs/promises";

const wasm = await fs.readFile("target/wasm32-unknown-unknown/release/contract.wasm");

const result = await buildContractWasmValidationReport(wasm, {
  artifactLabel: "ci/contract.wasm",
  contractId: "CCONTRACT",
  buildMetadata: {
    toolchain: "rustc 1.77.0",
    sourceCommit: process.env.GIT_SHA ?? "uncommitted",
  },
});

if (result.status === "error") {
  // Validation failed — no report is produced, and the error names the exact
  // structural problem (missing magic bytes, truncated section, size limit, …).
  console.error(result.error.message);
  process.exit(1);
}

console.log(result.data.digest);            // sha-256 hex of the validated bytes
console.log(result.data.digestAlgorithm);   // "sha256"
console.log(result.data.byteLength);        // validated byte count
console.log(result.data.sectionCount);       // sections walked in the module
console.log(result.data.validationConfig);  // size limit + checks that ran
```

Store the report next to your validation results — in a CI artifact, a release
manifest, or a deployment log entry.

---

## 2. Determinism: assert the same artifact always yields the same report

The report contains no timestamps and no ambient state, so the same buffer plus
the same report input produces a byte-identical report. This makes digest
comparison across CI runs meaningful:

```ts
const expectedDigest = "a3f1…"; // recorded by the previous CI run

const digest = await computeContractWasmDigest(wasm);
if (digest.status === "error") {
  throw new Error(digest.error.message);
}
if (digest.data !== expectedDigest) {
  throw new Error(
    `WASM artifact changed: expected ${expectedDigest}, got ${digest.data}. ` +
      "Re-run the full validation suite against the new artifact before deploying.",
  );
}
```

---

## Failure behavior

- Malformed, empty, oversized, or non-Buffer input returns the same typed
  error as `validateContractWasm`. No success-shaped report is ever produced for
  an artifact that failed validation.
- If the runtime has no WebCrypto subsystem, `computeContractWasmDigest` and
  the report builder return an error naming the missing SHA-256 capability
  instead of silently omitting the digest.

## What a digest does and does not prove

The report's `limitations` field states this verbatim; repeat it in your own
runbooks. The digest identifies the exact bytes that were validated. It does
not prove those bytes were built from a specific source tree, that the contract
is authorized for the action it performs, or that its source has been audited.
Use the recorded `buildMetadata` to link the artifact to your build pipeline,
and treat that metadata as descriptive — the SDK does not verify how the
artifact was produced.

## Runtime and network assumptions

Neither `validateContractWasm` nor the report builder performs I/O: no RPC, no
Horizon, no ledger reads. The only runtime requirement is a SHA-256 digest
capability (WebCrypto), available in Node 18+ and browsers. Any network or
ledger assumption lives in the caller's deployment flow, not in this report.
