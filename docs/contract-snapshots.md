# Contract Snapshot Testing

`snapshotContractState` captures a contract's on-chain instance state for comparison and audit.
This guide covers what a snapshot contains, how to author deterministic test fixtures, how to
compare snapshots reliably, and how to integrate snapshot checks into CI without depending on
live network state.

---

## What a snapshot captures

A snapshot records the in-memory state extracted from a Soroban contract's on-chain **instance
ledger entry**. For a Wasm contract that includes:

- `executable` — the executable type (`"contractExecutableWasm"` or `"contractExecutableStellarAsset"`)
- `wasmHash` — the hex-encoded WASM hash identifying the deployed bytecode

These fields come from the `contractData` → `instance` → `executable` path in the XDR returned
by `getLedgerEntries`. Additional keys depend on the contract's storage schema.

**The in-memory store is not persisted.** Snapshots live only in the current process. A process
restart, a serverless cold start, or a new test runner process starts with an empty store. If
you need durable snapshots across runs, serialize the `result.data.state` object yourself and
re-seed the store in test setup.

---

## Fixture provenance

Snapshots taken against a live Soroban RPC endpoint depend on actual chain state at the moment
of the call. Chain state changes with every block — upgrades, migrations, and third-party
transactions all mutate it. That makes live-network snapshots non-deterministic in CI.

**Rule of thumb:**
- During development: snapshot against testnet to understand real state.
- In CI: use a mock server with known, fixed overrides. Never snapshot against live mutable
  mainnet or testnet state inside automated tests.

---

## Authoring deterministic fixtures

The recommended CI pattern seeds the snapshot store via `snapshotContractState` backed by a
mock `getLedgerEntries`, then calls `compareSnapshots` on the two seeded labels. No network
traffic occurs.

The existing test infrastructure already wires this up — `mockGetLedgerEntries` controls what
the mock Soroban server returns:

```ts
// requires: vitest + sorokit mock setup
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  snapshotContractState,
  compareSnapshots,
  clearSnapshots,
} from "sorokit-core";

// Mock the server so no real RPC call is made
const { mockGetLedgerEntries } = vi.hoisted(() => ({
  mockGetLedgerEntries: vi.fn(),
}));

vi.mock("../shared/serverFactory", () => ({
  createSorobanServer: vi.fn(() => ({
    getLedgerEntries: mockGetLedgerEntries,
  })),
}));

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  return {
    ...actual,
    Contract: vi.fn().mockImplementation(() => ({
      getFootprint: vi.fn().mockReturnValue({}),
    })),
  };
});

const RPC_URL = "https://soroban-testnet.stellar.org"; // value is irrelevant — requests are mocked
const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

function makeLedgerEntry(wasmHash: string) {
  return {
    entries: [{
      val: {
        contractData: () => ({
          val: () => ({
            instance: () => ({
              executable: () => ({
                switch: () => ({ name: "contractExecutableWasm" }),
                wasmHash: () => Buffer.from(wasmHash, "hex"),
              }),
            }),
          }),
        }),
      },
    }],
  };
}

beforeEach(() => {
  clearSnapshots(); // prevent cross-test contamination
  mockGetLedgerEntries.mockReset();
});

it("captures a baseline snapshot", async () => {
  mockGetLedgerEntries.mockResolvedValue(makeLedgerEntry("deadbeef"));
  const result = await snapshotContractState(RPC_URL, CONTRACT_ID, "baseline");
  expect(result.status).toBe("ok");
});
```

For upgrade-safety checks, snapshot before and after a simulated upgrade by returning different
`wasmHash` values from the mock:

```ts
it("detects wasm hash change after upgrade", async () => {
  mockGetLedgerEntries.mockResolvedValue(makeLedgerEntry("deadbeef"));
  await snapshotContractState(RPC_URL, CONTRACT_ID, "pre-upgrade");

  mockGetLedgerEntries.mockResolvedValue(makeLedgerEntry("cafebabe"));
  await snapshotContractState(RPC_URL, CONTRACT_ID, "post-upgrade");

  const diff = compareSnapshots("pre-upgrade", "post-upgrade");
  expect(diff.status).toBe("ok");
  if (diff.status === "ok") {
    expect(diff.data.changed).toHaveProperty("wasmHash");
  }
});
```

For a live-network workflow during development (not suitable for CI):

```ts
// requires network access — do not use in CI
const result = await snapshotContractState(
  "https://soroban-testnet.stellar.org",
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
  "pre-upgrade",
);
```

---

## Stable comparisons

`compareSnapshots(label1, label2)` performs a deep JSON equality check per top-level key. It
returns a `SorokitResult<SnapshotDiff>`:

```ts
import { compareSnapshots } from "sorokit-core";

const diff = compareSnapshots("pre-upgrade", "post-upgrade");
if (diff.status === "error") {
  console.error(diff.error.message); // e.g. snapshot not found
}
if (diff.status === "ok") {
  console.log(diff.data.added);    // keys present in post but not pre
  console.log(diff.data.removed);  // keys present in pre but not post
  console.log(diff.data.changed);  // keys present in both with different values
  // { wasmHash: { from: "deadbeef...", to: "cafebabe..." } }
}
```

The comparison is deterministic given the same state input — there are no timestamps or random
values in the diff output.

**Label reuse overwrites.** If you call `snapshotContractState` twice with the same label, the
second call replaces the first. Use distinct labels for each test phase:

```ts
// Good — distinct labels per phase
await snapshotContractState(rpcUrl, contractId, "phase-1-baseline");
await snapshotContractState(rpcUrl, contractId, "phase-2-post-migration");
compareSnapshots("phase-1-baseline", "phase-2-post-migration");

// Avoid — second call silently overwrites the first
await snapshotContractState(rpcUrl, contractId, "snapshot");
await snapshotContractState(rpcUrl, contractId, "snapshot"); // overwrites!
compareSnapshots("snapshot", "snapshot"); // always empty diff
```

---

## Cleanup and test isolation

Call `clearSnapshots()` in `beforeEach` or `afterEach` to prevent snapshots from one test
leaking into another:

```ts
import { clearSnapshots, getContractSnapshotCount } from "sorokit-core";

beforeEach(() => {
  clearSnapshots();
});

afterEach(() => {
  // Optional: assert the store was left clean
  expect(getContractSnapshotCount()).toBe(0);
});
```

In serverless or edge runtimes, call `clearSnapshots()` between requests to prevent
cross-request state leakage, since the in-memory store persists for the lifetime of the worker
process.

---

## CI usage

A safe CI snapshot test follows this pattern:

1. Call `clearSnapshots()` in `beforeEach`.
2. Seed snapshots using `snapshotContractState` backed by a mock server (see
   [Authoring deterministic fixtures](#authoring-deterministic-fixtures)).
3. Call `compareSnapshots` and assert on `diff.data.added`, `.removed`, and `.changed`.
4. Log the diff as JSON for the audit trail.

```ts
it("CI upgrade-safety check", async () => {
  // Seed pre-upgrade state
  mockGetLedgerEntries.mockResolvedValue(makeLedgerEntry("deadbeef"));
  await snapshotContractState(RPC_URL, CONTRACT_ID, "ci-pre");

  // Seed post-upgrade state
  mockGetLedgerEntries.mockResolvedValue(makeLedgerEntry("cafebabe"));
  await snapshotContractState(RPC_URL, CONTRACT_ID, "ci-post");

  const diff = compareSnapshots("ci-pre", "ci-post");
  expect(diff.status).toBe("ok");
  if (diff.status === "ok") {
    // Log for CI audit trail
    console.log(JSON.stringify(diff.data, null, 2));
    // Assert only the expected key changed
    expect(Object.keys(diff.data.added)).toHaveLength(0);
    expect(Object.keys(diff.data.removed)).toHaveLength(0);
    expect(diff.data.changed).toHaveProperty("wasmHash");
  }
});
```

**Never** call `snapshotContractState` against live mutable mainnet or testnet in automated CI
tests. Chain state changes between runs, making assertions non-deterministic and flaky.

---

## Size limits

Every snapshot is size-checked before it is stored. If the serialized state exceeds the limit,
`snapshotContractState` returns an error and nothing is written to the store.

```ts
import {
  snapshotContractState,
  MAX_SNAPSHOT_STATE_BYTES,
} from "sorokit-core";

// Default limit is MAX_SNAPSHOT_STATE_BYTES (2 MiB)
const result = await snapshotContractState(rpcUrl, contractId, "pre-upgrade");
if (result.status === "error") {
  console.error(result.error.message); // "Snapshot state exceeds size limit: …"
}

// Set a tighter limit per call
const bounded = await snapshotContractState(rpcUrl, contractId, "pre-upgrade", {
  maxStateBytesPerSnapshot: 512 * 1024, // 512 KiB
});
```

The default is `MAX_SNAPSHOT_STATE_BYTES` (2,097,152 bytes). Lower it for memory-constrained
environments. The estimate uses `JSON.stringify(state).length * 2` (UTF-16 approximation).

---

## Key redaction

Omit sensitive fields from the stored snapshot before it is persisted or compared:

```ts
const result = await snapshotContractState(rpcUrl, contractId, "baseline", {
  redactKeys: ["wasmHash", "adminKey"],
});
```

Redacted keys are removed from `state` before the size check and before storage. They will not
appear in diffs produced by `compareSnapshots`.

---

## Retention policy

The in-memory store is bounded. Without a policy, it defaults to 200 snapshots. Configure it
globally:

```ts
import { setContractSnapshotRetention, pruneContractSnapshots } from "sorokit-core";

setContractSnapshotRetention({
  maxSnapshots: 50,
  maxAgeMs: 60 * 60 * 1000, // 1 hour
});

// Prune explicitly (also called automatically on every write)
pruneContractSnapshots();
```

---

## Error handling

All snapshot functions return `SorokitResult<T>`. Always check `result.status` before reading
`result.data`:

```ts
import { snapshotContractState, compareSnapshots, SorokitErrorCode } from "sorokit-core";

const result = await snapshotContractState(rpcUrl, contractId, "label");
if (result.status === "error") {
  // result.error.code is SorokitErrorCode.CONTRACT_READ_FAILED for:
  //   - RPC network failure (getLedgerEntries threw or returned an unexpected shape)
  //   - State size exceeds maxStateBytesPerSnapshot
  //   - Bad or unresolvable contract ID
  console.error(result.error.code, result.error.message);
  return;
}
// Safe to access result.data here
console.log(result.data.contractId, result.data.state);

const diff = compareSnapshots("label-a", "label-b");
if (diff.status === "error") {
  // Returns error when either label is not found in the store
  console.error(diff.error.message);
  return;
}
console.log(diff.data.changed);
```

`SorokitErrorCode.CONTRACT_READ_FAILED` is returned for all three failure modes:
- RPC failure (network error or unexpected response shape)
- State size limit exceeded (`maxStateBytesPerSnapshot`)
- Bad or unresolvable contract ID

---

## Security considerations

- Snapshots may include WASM hashes that identify contract code. Do not log or transmit
  snapshots without redaction in multi-tenant environments.
- Use `redactKeys` for any field that could reveal operational secrets.
- In serverless or edge environments, call `clearSnapshots()` between requests to prevent
  cross-request state leakage.
