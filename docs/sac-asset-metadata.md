# Validating SAC Asset Metadata Before Invocation (#373)

The Stellar Asset Contract (SAC) helpers compose contract calls from asset metadata: asset
type, code, issuer, and the network the invocation targets. When that metadata is incomplete
or inconsistent — a native asset that also declares an issuer, an issued asset without an
issuer, a lowercase code, or a passphrase that contradicts the declared network — the failure
used to surface late, from inside `@stellar/stellar-sdk`, as an opaque invocation error.

`sorokit-core` now validates the metadata first and reports every problem with a field name
and an actionable fix, then derives the SAC contract address deterministically from the
validated identity.

## Validation API

```ts
import {
  resolveSacAssetMetadata,
  validateSacAssetMetadata,
  sacAssetContractId,
  describeSacAssetMetadata,
  SAC_NETWORK_PASSPHRASES,
} from "sorokit-core";

const validation = validateSacAssetMetadata({
  assetType: "issued",
  code: "USDC",
  issuer: "GAAZ…CCWNA",
  network: "testnet",
});
if (!validation.valid) {
  for (const issue of validation.issues) {
    console.error(issue.field, issue.message); // e.g. issuer — …required for issued assets
  }
}

const resolved = resolveSacAssetMetadata({ assetType: "issued", code: "usdc", issuer });
if (resolved.status === "ok") {
  console.log(describeSacAssetMetadata(resolved.data)); // log-safe identity summary
  const contractId = sacAssetContractId({
    ...resolved.data,
    networkPassphrase: SAC_NETWORK_PASSPHRASES.testnet,
  });
}
```

`resolveSacAssetMetadata` returns `error(VALIDATION)` whose message enumerates every
field-level problem (`assetType`, `code`, `issuer`, `network`, `networkPassphrase`), so callers
can fix all of them in one pass instead of discovering them one late failure at a time.

## Metadata-driven SAC calls

The SAC wrappers validate the asset metadata before composing any invocation:

```ts
import { buildSacAssetTransfer } from "sorokit-core";

const result = await buildSacAssetTransfer({
  rpcUrl,
  horizonUrl,
  networkConfig,          // resolved config for the target network
  asset: { assetType: "issued", code: "USDC", issuer },
  from: sourceAccount,
  to: destinationAccount,
  amount: "10.5",
});
```

`getSacAssetBalance` and `buildSacAssetApprove` take the same shape for balance reads and
spending approvals. Invalid metadata returns `error(VALIDATION)` before any SDK object is
constructed or any network call is made. A passphrase declared on the asset that disagrees
with `networkConfig.networkPassphrase` is rejected as a field-level
`networkPassphrase` inconsistency rather than silently targeting another network.

## Validation rules

| Field | `assetType: "native"` | `assetType: "issued"` |
| --- | --- | --- |
| `code` | optional; must be `XLM` when supplied | required; 1–12 alphanumeric characters, normalized to uppercase |
| `issuer` | must be omitted | required; valid G-prefixed issuer public key |
| `network` | optional; `mainnet`, `testnet`, or `futurenet` | same |
| `networkPassphrase` | optional; cross-checked against the declared network label | same |

Non-object payloads, unsupported asset types, and non-string field values are reported as
`assetType` issues.

## Network and ledger assumptions

- Validation is offline and synchronous. A valid result describes the metadata only; it never
  implies the issuer exists, a trustline is present, or the SAC is deployed on the target
  ledger — none of that on-chain state is inferred.
- The SAC contract address is derived from the network passphrase, so the same asset resolves
  to different addresses on mainnet, testnet, and futurenet. Supplying the passphrase (or a
  known network label) is required for derivation; omitting it returns a field-level
  `networkPassphrase` error instead of a success-shaped fallback.
- Derived addresses are inputs to invocation, not authorization: contract-level permission
  still has to be granted on-chain, and diagnostics never replace contract authorization or
  audit review.
