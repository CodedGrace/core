# Inspecting Soroban Authorization Entries

When a Soroban invocation fails with an authorization error, the useful question
is not "did the SDK authorize this?" but "which invocation tree entries still
need a credential, and when do the credentials they already have expire?" This
guide shows how to answer that with the public inspection APIs.

## Diagnostics, not authorization policy

`inspectAuthEntry` and `diagnoseAuthorizationFailure` are diagnostics. They read
the authorization entries a Soroban RPC simulation produced and report which
invocations carry which credential requirements. They do not decide whether an
invocation is authorized — that decision is enforced by the contract and the
network when the transaction executes, and the SDK never fabricates or bypasses
credentials. Use these helpers to explain a failure to a developer or a user;
do not use them as an authorization check that gates access.

## Where authorization entries come from

Authorization entries appear in Soroban RPC simulation responses. Producing
them therefore requires network access to an RPC endpoint; the inspection
helpers themselves require none. Nothing in this workflow signs or submits a
transaction, and no secret key material is involved — a simulation of an
unsigned envelope is enough.

## Inspecting an entry

```ts
import { inspectAuthEntry } from "sorokit-core";

// authEntry is a SorobanAuthorizationEntry from the simulation response, or any
// object with compatible credentials/rootInvocation accessors.
const inspection = inspectAuthEntry(authEntry);

for (const credential of inspection.credentials) {
  console.log(credential.contractId, credential.functionName);
  console.log("credential type:", credential.credentialType);
  console.log("nonce:", credential.nonce);
  console.log("expires after ledger:", credential.expirationLedger);
}

for (const nested of inspection.nestedInvocations) {
  console.log("also requires a credential:", nested.functionName);
}

if (inspection.missingCredentials.length > 0) {
  console.warn("Unresolved credential shapes:", inspection.missingCredentials);
}
```

### Reading the credential fields

- `credentialType` — the raw credential switch name, for example
  `scCredentialsSourceAccount` for source-account credentials or
  `scCredentialsSoroban` for signed Soroban credentials. A source-account
  credential is satisfied by the transaction signature; a Soroban credential
  must be signed separately.
- `nonce` — the credential nonce when present, `null` for source-account
  credentials or when it cannot be read. Nonces are single-use: a credential
  already consumed by a submitted transaction cannot be replayed.
- `expirationLedger` — the ledger sequence after which the credential expires,
  or `null` when unavailable. Treat `null` as "unknown", not "never expires":
  an entry with no readable expiration cannot be cached as indefinitely valid.
- Nested sub-invocations (depth ≥ 1) are listed separately in
  `nestedInvocations`. They inherit the credential type but carry `nonce: null`
  and `expirationLedger: null`, because the expiration applies to the
  authorization entry as a whole — compare it against the ledger the entry came
  from, not against wall-clock time.
- `raw` preserves the original entry so downstream tooling can re-inspect it.

### Comparing expiration against the ledger

`expirationLedger` is a ledger sequence. To decide whether a credential is still
usable, compare it with the current ledger sequence from the same RPC context.
Ledger cadence varies, so convert it to time only as an estimate, and re-simulate
when the remaining margin is small rather than reusing a credential that may
have expired.

## Presenting entries to a user

```ts
import { inspectAuthEntry } from "sorokit-core";

function describeAuthorization(entry: unknown): string {
  const inspection = inspectAuthEntry(entry);
  const roots = inspection.credentials.map(
    (credential) => `${credential.functionName}(${credential.args.length} args)`,
  );
  const nested = inspection.nestedInvocations.map(
    (credential) => credential.functionName,
  );
  const parts = [`Requires signatures for: ${roots.join(", ") || "none"}`];
  if (nested.length > 0) {
    parts.push(`Nested invocations also requiring credentials: ${nested.join(", ")}`);
  }
  if (inspection.missingCredentials.length > 0) {
    parts.push(
      `Could not resolve credential details for: ${inspection.missingCredentials.join(", ")}`,
    );
  }
  return parts.join("\n");
}
```

Never render `raw` or decoded arguments directly in user-facing UI: entry
arguments are contract data and may contain addresses or amounts you do not
want to display verbatim.

## Diagnosing an authorization failure

`diagnoseAuthorizationFailure` accepts any error value plus the auth entries
from the failed simulation and returns a structured diagnostic — never an
exception, and never a success-shaped fallback.

```ts
import { diagnoseAuthorizationFailure } from "sorokit-core";

const diagnostic = diagnoseAuthorizationFailure(invocationError, authEntries);
console.log(diagnostic.message);
console.warn(diagnostic.missingCredentials);
console.info(diagnostic.hint);
```

- When the entries resolve, `message` names every function that still needs a
  credential and `missingCredentials` lists those function names.
- When the error looks like an authorization failure but no entries were
  supplied (or none resolved), the `hint` directs you to inspect the simulation
  response's auth entries with `inspectAuthEntry`.
- When the error is not authorization-shaped, the original message is passed
  through so unrelated failures are not relabelled as auth problems.

## Deterministic fixture example

The inspectors accept duck-typed entries, so a fixture reproduces the XDR shape
without any network or SDK runtime dependency:

```ts
import { inspectAuthEntry } from "sorokit-core";

const contractIdBytes = Buffer.from("aaaabbbbccccdddd", "hex");

const fixtureEntry = {
  credentials: {
    type: () => ({ name: "scCredentialsSoroban" }),
    sorobanCredentials: () => ({
      nonce: () => "42",
      signatureExpirationLedger: () => 1000,
    }),
  },
  rootInvocation: {
    contractAddress: { contractId: () => contractIdBytes },
    functionName: "transfer",
    args: () => ["GABC", 100],
    subInvocations: () => [
      {
        contractAddress: { contractId: () => contractIdBytes },
        functionName: "mint",
        args: () => [],
        subInvocations: () => [],
      },
    ],
  },
};

const inspection = inspectAuthEntry(fixtureEntry);
// inspection.credentials[0].functionName === "transfer"
// inspection.credentials[0].nonce === 42n
// inspection.credentials[0].expirationLedger === 1000
// inspection.nestedInvocations[0].functionName === "mint"
// inspection.nestedInvocations[0].nonce === null
```

A malformed fixture — an object with `credentials` but no readable
`rootInvocation` — is reported through `missingCredentials` rather than thrown,
which is the boundary case to assert in tests.

See `src/tests/auth-entry-inspection-guide.test.ts` for the fixture-based checks
this guide is validated with, and the
[Soroban invocation cookbook](./recipes/soroban-invocation-cookbook.md) for the
surrounding simulate-then-sign workflow.
