# Snapshot Restore Target Preflight Validation (#370)

## Problem

Restoring contract state from a snapshot writes ledger data. If the snapshot was captured from a
different contract or a different network than the restore target, the result is undefined behavior:
state keys may not map correctly, Wasm hashes will be wrong, and the contract may be left in an
inconsistent state.

Before this feature, nothing prevented a caller from accidentally passing a snapshot from contract A
to a restore operation targeting contract B, or from restoring a testnet snapshot onto mainnet.
The first indication of a mistake was a failed or silently corrupt restore transaction.

## Solution: read-only preflight validation

`validateSnapshotRestoreTarget()` runs a structured preflight check before any restore transaction
is composed. It is strictly read-only: it queries `getLedgerEntries` once to verify on-chain
existence and never submits, signs, or simulates a transaction.

Each mismatch is returned as a typed `SnapshotRestoreIssue` so callers can handle specific
conditions programmatically.

## API

```typescript
import { validateSnapshotRestoreTarget } from "sorokit-core/soroban";

const result = await validateSnapshotRestoreTarget(
  rpcUrl,
  snapshot,
  targetContractId,
  { networkPassphrase: "Test SDF Network ; September 2024" },
);

if (result.status === "error") {
  // RPC connectivity failed — the preflight itself could not complete
  console.error(result.error.message);
  return;
}

if (!result.data.valid) {
  // Preflight completed but found one or more issues
  for (const issue of result.data.issues) {
    console.error(`[${issue.code}] ${issue.message}`);
  }
  return;
}

// Safe to compose restore transaction
```

### Function signature

```typescript
function validateSnapshotRestoreTarget(
  rpcUrl: string,
  snapshot: ContractSnapshot,
  targetContractId: string,
  options?: SnapshotRestoreValidationOptions,
): Promise<SorokitResult<SnapshotRestoreValidationResult>>;
```

### `SnapshotRestoreValidationOptions`

| Field | Type | Default | Description |
|---|---|---|---|
| `networkPassphrase` | `string` | — | Compared against the passphrase recorded in the snapshot, if present. Omitting it skips the network check. |
| `requireContractExists` | `boolean` | `true` | When true, a missing on-chain contract is reported as an issue. Set to false when validating restore targets that may not yet be deployed. |

### `SnapshotRestoreValidationResult`

| Field | Type | Description |
|---|---|---|
| `valid` | `boolean` | True when no issues were found and it is safe to compose the restore transaction. |
| `message` | `string` | Human-readable summary of the outcome. |
| `targetContractId` | `string` | The contract ID passed as the restore target. |
| `snapshotContractId` | `string` | The contract ID recorded in the snapshot. |
| `contractExistsOnChain` | `boolean` | Whether the target contract was found via `getLedgerEntries`. |
| `issues` | `SnapshotRestoreIssue[]` | Structured list of every problem found, empty when valid is true. |

## Issue codes

Each issue in `result.data.issues` has a machine-readable `code` field.

### `CONTRACT_ID_MISMATCH`

The snapshot's `contractId` and the supplied `targetContractId` are different. Cross-contract
restore is not supported — a snapshot from contract A cannot be applied to contract B.

**Resolution:** confirm you are passing the correct snapshot for this target, or update the
`targetContractId` to match the snapshot source.

### `NETWORK_MISMATCH`

The snapshot carries a `networkPassphrase` that differs from the `networkPassphrase` supplied in
options. For example, the snapshot was captured on testnet but the restore targets mainnet.

**Resolution:** use a snapshot that was captured on the same network as the restore target.

### `SNAPSHOT_EMPTY`

The snapshot's `state` object contains no keys. This can happen when the contract had no readable
instance state at capture time, or when the capture failed silently and stored an empty object.

**Resolution:** re-capture the snapshot and verify the contract has accessible instance state before
restoring.

### `CONTRACT_NOT_FOUND`

The `getLedgerEntries` call returned no entries for `targetContractId`. The contract does not exist
on-chain at the queried RPC endpoint.

**Resolution:** confirm the contract is deployed and that the RPC URL points to the correct network
and ledger state.

### `SNAPSHOT_MISSING_ID`

The snapshot object has no `contractId` set. Without a source identity, the validator cannot
perform the identity check and the snapshot cannot be used as a restore source.

**Resolution:** ensure snapshots are captured through `snapshotContractState`, which always
records the `contractId`.

## Read-only guarantee

`validateSnapshotRestoreTarget` only calls `rpc.getLedgerEntries`. It does not:

- Build a transaction
- Simulate a transaction (`simulateTransaction`)
- Sign anything
- Submit anything (`sendTransaction`)

The function is safe to call before any user confirmation dialog. If the RPC call itself fails
(network down, bad URL, rate-limited), the function returns a `SorokitResult` with
`status: "error"` and `error.code === "CONTRACT_READ_FAILED"` rather than throwing.

## Network assumptions

- The `rpcUrl` must point to the same network and ledger horizon as the intended restore target.
- Ledger state can change between the preflight call and when the restore transaction is eventually
  submitted. The `CONTRACT_NOT_FOUND` check is best-effort: a contract could be deployed after
  preflight, or (more dangerously) could be deleted. Minimize the gap between validation and
  submission.
- The validator does not check ledger sequence numbers or TTL expiry of the contract instance. Use
  `calculateStorageRent` and `renewContractStorage` from `sorokit-core/soroban` for storage TTL
  concerns before submitting.
