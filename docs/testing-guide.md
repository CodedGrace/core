# Testing Guide: Isolating Wallet, RPC, and Contract Behavior

This guide shows how to build fast, isolated tests for code that depends on `sorokit-core` — without real wallets, live RPC endpoints, or network calls.

All test utilities come from `"sorokit-core/testing"`. Never import them in production code; they depend on a test runner.

---

## Contents

1. [Importing test utilities](#1-importing-test-utilities)
2. [Minimal mock setup](#2-minimal-mock-setup)
3. [Deterministic fixtures](#3-deterministic-fixtures)
4. [Failure simulation](#4-failure-simulation)
5. [Partial overrides](#5-partial-overrides)
6. [Mock server for HTTP-layer tests](#6-mock-server-for-http-layer-tests)
7. [createMockWalletAdapter](#7-createmockwalletadapter)
8. [Cleanup and test isolation](#8-cleanup-and-test-isolation)
9. [Runner-neutral helpers](#9-runner-neutral-helpers)

---

## 1. Importing test utilities

```ts
import {
  // Client and wallet mocks
  createMockClient,
  createMockWalletAdapter,
  // HTTP-layer mock server
  setupMockServer,
  setupMockServerScenario,
  teardownMockServer,
  // Named fixtures
  MOCK_PUBLIC_KEY,
  MOCK_NETWORK_CONFIG,
  MOCK_WALLET_STATE,
  MOCK_CONNECTED_WALLET_STATE,
  MOCK_ACCOUNT_INFO,
  MOCK_ASSET_BALANCE,
  MOCK_TX_RESULT,
  MOCK_PREPARED_CALL,
  MOCK_SIMULATE_RESULT,
  MOCK_CONTRACT_CALL_RESULT,
  // Runner-neutral helpers
  createMockFunction,
  spyOn,
} from "sorokit-core/testing";

import { ok, err, SorokitErrorCode } from "sorokit-core";
```

---

## 2. Minimal mock setup

`createMockClient()` takes no required arguments. Every method on every namespace is a `vi.fn()` stub that returns a happy-path `SorokitResult` by default. You can use the client immediately without any configuration:

```ts
import { describe, it, expect } from "vitest";
import { createMockClient } from "sorokit-core/testing";

describe("MyComponent", () => {
  it("calls account.get and handles the response", async () => {
    const client = createMockClient();

    // All namespaces (account, wallet, transaction, soroban, network) are ready.
    const result = await client.account.get();

    expect(result.status).toBe("ok");
  });
});
```

The stubs also work for synchronous methods:

```ts
const client = createMockClient();
const networkId = client.network.getId(); // returns "testnet" — no await needed
expect(networkId).toBe("testnet");
```

---

## 3. Deterministic fixtures

The testing package exports named constants for every default return value. Using them in assertions makes tests stable — they don't break if an internal default changes, and they communicate intent clearly.

```ts
import {
  MOCK_PUBLIC_KEY,
  MOCK_NETWORK_CONFIG,
  MOCK_ACCOUNT_INFO,
  MOCK_ASSET_BALANCE,
  MOCK_TX_RESULT,
  MOCK_PREPARED_CALL,
  MOCK_SIMULATE_RESULT,
  MOCK_CONTRACT_CALL_RESULT,
  MOCK_CONNECTED_WALLET_STATE,
  MOCK_WALLET_STATE,
  createMockClient,
} from "sorokit-core/testing";

it("account.get returns the deterministic fixture", async () => {
  const client = createMockClient();
  const result = await client.account.get();

  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    // Assert against the named fixture, not a hand-typed string.
    expect(result.data.publicKey).toBe(MOCK_PUBLIC_KEY);
    expect(result.data).toEqual(MOCK_ACCOUNT_INFO);
  }
});

it("transaction.submit returns the deterministic tx fixture", async () => {
  const client = createMockClient();
  const result = await client.transaction.submit({ xdr: "AAAAAQAAAA==" });

  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    expect(result.data).toEqual(MOCK_TX_RESULT);
    expect(result.data.status).toBe("success");
    expect(result.data.ledger).toBe(1000);
  }
});

it("network.getConfig returns the deterministic network fixture", () => {
  const client = createMockClient();
  const config = client.network.getConfig();
  expect(config).toEqual(MOCK_NETWORK_CONFIG);
  expect(config.network).toBe("testnet");
});
```

**Available fixtures and their shapes:**

| Export | Type | Notable fields |
|---|---|---|
| `MOCK_PUBLIC_KEY` | `string` | `"GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR"` |
| `MOCK_NETWORK_CONFIG` | `ResolvedNetworkConfig` | `network: "testnet"`, Horizon + RPC URLs |
| `MOCK_WALLET_STATE` | `WalletState` | `connected: false` |
| `MOCK_CONNECTED_WALLET_STATE` | `WalletState` | `connected: true`, `publicKey: MOCK_PUBLIC_KEY` |
| `MOCK_ACCOUNT_INFO` | `AccountInfo` | `publicKey`, `sequence`, `balances` |
| `MOCK_ASSET_BALANCE` | `AssetBalance` | `assetCode: "XLM"`, `balance: "100.0000000"` |
| `MOCK_TX_RESULT` | `TransactionResult` | `status: "success"`, `ledger: 1000` |
| `MOCK_PREPARED_CALL` | `PreparedContractCall` | `transactionXdr: "AAAAAQAAAA=="` |
| `MOCK_SIMULATE_RESULT` | `SimulateTransactionResult` | `success: true` |
| `MOCK_CONTRACT_CALL_RESULT` | `ContractCallResult` | `result`, `value: null` |

---

## 4. Failure simulation

Every stub is a `vi.fn()`, so you can inject a failure for a single call with `mockResolvedValueOnce`. After that one call the stub reverts to its happy-path default, which keeps other tests in the suite unaffected.

Use `err(SorokitErrorCode.X, "...")` from `"sorokit-core"` to build a typed error result:

```ts
import { describe, it, expect, vi } from "vitest";
import { createMockClient } from "sorokit-core/testing";
import { err, SorokitErrorCode } from "sorokit-core";

describe("failure scenarios", () => {
  it("handles CONTRACT_SIMULATE_FAILED", async () => {
    const client = createMockClient();
    client.soroban.simulate.mockResolvedValueOnce(
      err(SorokitErrorCode.CONTRACT_SIMULATE_FAILED, "Contract reverted")
    );

    const result = await client.soroban.simulate({ contractId: "C...", method: "transfer", args: [] });

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.CONTRACT_SIMULATE_FAILED);
    }
  });

  it("handles WALLET_SIGN_REJECTED", async () => {
    const client = createMockClient();
    client.wallet.signTransaction.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_SIGN_REJECTED, "User cancelled")
    );

    const result = await client.wallet.signTransaction({ transactionXdr: "AAAA...", networkPassphrase: "..." });

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.WALLET_SIGN_REJECTED);
    }
  });

  it("handles ACCOUNT_NOT_FOUND", async () => {
    const client = createMockClient();
    client.account.get.mockResolvedValueOnce(
      err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "Account does not exist on network")
    );

    const result = await client.account.get();

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.ACCOUNT_NOT_FOUND);
    }
  });

  it("handles TX_SUBMIT_FAILED", async () => {
    const client = createMockClient();
    client.transaction.submit.mockResolvedValueOnce(
      err(SorokitErrorCode.TX_SUBMIT_FAILED, "Ledger rejected the transaction")
    );

    const result = await client.transaction.submit({ xdr: "AAAA..." });

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.TX_SUBMIT_FAILED);
    }
  });
});
```

**Common error codes for failure simulation:**

| Scenario | Code |
|---|---|
| Contract simulation reverts | `CONTRACT_SIMULATE_FAILED` |
| User cancels wallet signature prompt | `WALLET_SIGN_REJECTED` |
| Wallet not installed or not connected | `WALLET_NOT_CONNECTED` |
| Wallet connection popup fails | `WALLET_CONNECT_FAILED` |
| Account does not exist on-chain | `ACCOUNT_NOT_FOUND` |
| Transaction rejected by the ledger | `TX_SUBMIT_FAILED` |
| Fee too low for the current base fee | `INSUFFICIENT_FEE` |
| RPC node unreachable | `NETWORK_ERROR` |
| Request timed out | `OPERATION_TIMEOUT` |

---

## 5. Partial overrides

Pass `overrides` to replace one method on one namespace. Every other method on that namespace keeps its default happy-path stub, and all other namespaces are untouched.

```ts
import { describe, it, expect, vi } from "vitest";
import { createMockClient, MOCK_ACCOUNT_INFO } from "sorokit-core/testing";
import { err, ok, SorokitErrorCode } from "sorokit-core";

describe("partial overrides", () => {
  it("overrides account.get while leaving account.getBalances at its default", async () => {
    const client = createMockClient({
      overrides: {
        account: {
          get: vi.fn().mockResolvedValue(
            err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "not found")
          ),
        },
      },
    });

    // The overridden method returns the error.
    const getResult = await client.account.get();
    expect(getResult.status).toBe("error");

    // The sibling method keeps its happy-path default.
    const balanceResult = await client.account.getBalances();
    expect(balanceResult.status).toBe("ok");
  });

  it("overrides methods on two namespaces independently", async () => {
    const client = createMockClient({
      overrides: {
        account: {
          get: vi.fn().mockResolvedValue(
            err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "not found")
          ),
        },
        network: {
          getId: vi.fn().mockReturnValue("mainnet"),
        },
      },
    });

    expect(client.network.getId()).toBe("mainnet");
    // network.getConfig was not overridden.
    expect(client.network.getConfig()).toBeDefined();

    const result = await client.account.get();
    expect(result.status).toBe("error");
  });
});
```

You can also pass top-level config keys to seed the fixtures used by the defaults:

```ts
// All default stubs for account.* will return data based on customAccountInfo.
const client = createMockClient({
  accountInfo: { ...MOCK_ACCOUNT_INFO, publicKey: "GCUSTOM..." },
});
```

---

## 6. Mock server for HTTP-layer tests

Use `setupMockServer` / `setupMockServerScenario` when you need to test code that makes real HTTP calls to Horizon or the Soroban RPC — middleware, interceptors, retry logic, or integration-level tests.

The server intercepts matching requests using [MSW](https://mswjs.io/) and never reaches a live network.

**Always call `teardownMockServer()` in `afterEach`** — without it, the server stays active and leaks state into subsequent tests.

### Starting and stopping

```ts
import { describe, it, afterEach } from "vitest";
import { setupMockServer, teardownMockServer } from "sorokit-core/testing";

describe("HTTP-layer tests", () => {
  afterEach(() => {
    teardownMockServer(); // reset scenario, delay, and overrides
  });

  it("sets up a success scenario", () => {
    setupMockServer({ scenario: "success" });
    // Any HTTP call to Horizon or RPC will return a 200 with mock data.
  });
});
```

### All five scenarios

```ts
import {
  setupMockServer,
  setupMockServerScenario,
  teardownMockServer,
} from "sorokit-core/testing";

afterEach(() => teardownMockServer());

it("success — 200 with mock response bodies", () => {
  setupMockServer({ scenario: "success" });
});

it("error — 500 with { error: 'Mock server error' }", () => {
  setupMockServer({ scenario: "error" });
});

it("rate-limit — 429 with { error: 'Rate limit exceeded' }", () => {
  setupMockServer({ scenario: "rate-limit" });
});

it("malformed — 200 with an unparseable JSON body", () => {
  setupMockServer({ scenario: "malformed" });
});

it("timeout — delays the response by 5 s (or a custom delay)", () => {
  setupMockServer({ scenario: "timeout", delay: 100 }); // 100 ms for fast tests
});
```

### Switching scenario mid-suite

Call `setupMockServerScenario` after the initial `setupMockServer` to change the active scenario without restarting the server:

```ts
setupMockServer({ scenario: "success" });

// Later in the same suite:
setupMockServerScenario("rate-limit");
```

### Overriding individual endpoint responses

```ts
setupMockServer({
  scenario: "success",
  overrides: {
    sendTransaction: { status: "PENDING", hash: "my-custom-hash" },
  },
});
```

### Full example: retry logic under rate-limiting

```ts
// requires network access
import { describe, it, expect, afterEach } from "vitest";
import { setupMockServer, teardownMockServer } from "sorokit-core/testing";

describe("retry middleware", () => {
  afterEach(() => teardownMockServer());

  it("retries on 429 and succeeds on the second attempt", async () => {
    setupMockServer({ scenario: "rate-limit" });

    // ... call your retry wrapper here and assert it retried
  });
});
```

---

## 7. createMockWalletAdapter

Use `createMockWalletAdapter()` to test components and services that accept a `WalletAdapter` without opening a real browser wallet popup.

```ts
import { describe, it, expect } from "vitest";
import { createMockWalletAdapter, MOCK_PUBLIC_KEY } from "sorokit-core/testing";
import { err, SorokitErrorCode } from "sorokit-core";

describe("wallet adapter", () => {
  it("connects and returns the mock public key by default", async () => {
    const adapter = createMockWalletAdapter();

    const result = await adapter.connect();

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toBe(MOCK_PUBLIC_KEY);
    }
  });

  it("simulates connection failure", async () => {
    const adapter = createMockWalletAdapter();
    adapter.connect.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_CONNECT_FAILED, "Extension not responding")
    );

    const result = await adapter.connect();

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.WALLET_CONNECT_FAILED);
    }
  });

  it("simulates sign rejection", async () => {
    const adapter = createMockWalletAdapter();
    adapter.signTransaction.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_SIGN_REJECTED, "User cancelled")
    );

    const result = await adapter.signTransaction({
      transactionXdr: "AAAAAQAAAA==",
      networkPassphrase: "Test SDF Network ; September 2015",
    });

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.WALLET_SIGN_REJECTED);
    }
  });

  it("reports whether the extension is available", () => {
    const adapter = createMockWalletAdapter();
    expect(adapter.isAvailable()).toBe(true);

    // Simulate the extension being absent:
    adapter.isAvailable.mockReturnValueOnce(false);
    expect(adapter.isAvailable()).toBe(false);
  });
});
```

---

## 8. Cleanup and test isolation

Poor cleanup causes "mystery failures" — tests that pass alone but fail when the full suite runs. Two rules keep the suite clean:

**Rule 1: Tear down the mock server after every test that starts it.**

```ts
afterEach(() => {
  teardownMockServer();
});
```

**Rule 2: Clear mock state between tests when stubs are shared.**

If you create the client once in `beforeEach` and share it across tests, clear mock history between tests so call-count assertions don't bleed over:

```ts
import { afterEach, beforeEach, vi } from "vitest";
import { createMockClient } from "sorokit-core/testing";

let client: ReturnType<typeof createMockClient>;

beforeEach(() => {
  client = createMockClient();
});

afterEach(() => {
  vi.clearAllMocks(); // resets call history and queued return values
});
```

Use `vi.restoreAllMocks()` instead when you are using `vi.spyOn` on real objects — it restores the original implementation in addition to clearing state.

| Call | What it clears |
|---|---|
| `vi.clearAllMocks()` | Call history, instances, results, and queued `mockReturnValueOnce` values |
| `vi.resetAllMocks()` | Everything above plus the default implementation (resets to `undefined`) |
| `vi.restoreAllMocks()` | Everything above plus restores `spyOn` spies to their original implementations |

Creating a fresh `createMockClient()` in `beforeEach` is usually cleaner than sharing and clearing — each test starts from a known state with no leftover `mockResolvedValueOnce` calls to worry about.

---

## 9. Runner-neutral helpers

`createMockFunction` and `spyOn` wrap the underlying test runner's mock primitives. They work with both Vitest and Jest, which is useful in monorepos or when writing utilities that must not import from a specific runner.

```ts
import { createMockFunction, spyOn } from "sorokit-core/testing";

// Works in both Vitest and Jest:
const mockFn = createMockFunction((x: number) => x * 2);
mockFn(3); // → 6
console.log(mockFn.mock.calls); // [[3]]

// Spy on an object method:
const service = { getBalance: () => "100" };
const spy = spyOn(service, "getBalance");
spy.mockReturnValue("999");
service.getBalance(); // → "999"
```

If neither Vitest nor Jest is detected at runtime, `createMockFunction` throws with a clear message so the missing dependency is immediately obvious.

Use these helpers when writing shared test utilities in a package that multiple projects consume with different runners. For tests within a single project, use `vi.fn()` / `vi.spyOn()` directly — the named import is clearer and statically typed without ceremony.
