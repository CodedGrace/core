# Invocation Tree Authorization Diagnostics

Nested Soroban contract calls can require authorization entries at multiple levels.
`buildInvocationTreeDiagnostic` maps the auth entries from a simulation response into a
structured tree so you can identify which invocations are missing credentials before
requesting user signatures.

## Basic usage

```ts
import { simulateTransaction, buildInvocationTreeDiagnostic } from "sorokit-core";

const sim = await simulateTransaction(rpcUrl, passphrase, transactionXdr);
if (sim.status === "error") throw new Error(sim.error.message);

// authEntries comes from the raw RPC simulation response
const authEntries = sim.data.authEntries ?? [];
const diag = buildInvocationTreeDiagnostic(authEntries);

if (diag.status === "error") {
  console.error(diag.error.message);
} else {
  const { fullyAuthorized, missingAuth, nodes, summary } = diag.data;
  console.log(summary);
  for (const node of missingAuth) {
    console.warn(`Missing auth: ${node.contractId}::${node.functionName} (depth ${node.depth})`);
  }
}
```

## Understanding the tree

Each node in the result corresponds to one contract function invocation:

| Field | Meaning |
|---|---|
| `depth` | 0 = root call, 1+ = nested sub-invocation |
| `relationship` | `"root"` or `"nested"` |
| `authStatus` | `"signed"`, `"source_account"`, `"missing"`, or `"mismatched"` |
| `expirationLedger` | Ledger after which the credential expires; `null` when unavailable |

## Authorization statuses

- **`signed`** — a Soroban credential with a nonce is present; the entry is ready to be signed.
- **`source_account`** — authorized by the transaction source account; no separate signing needed.
- **`missing`** — no credential was found for this invocation; request a signature before submitting.
- **`mismatched`** — a Soroban credential type is present but nonce data could not be read; inspect the raw auth entry.

## Limitations

- This diagnostic reads the auth entries returned by simulation. It does not verify signatures or validate credential values.
- Nested invocations beyond depth 1 are reported at depth 1 in the current implementation — depth reflects what the simulation surfaces, not the full call stack.
- Use `formatInvocationTreeDiagnostic(diag.data)` for a human-readable tree suitable for logging.
