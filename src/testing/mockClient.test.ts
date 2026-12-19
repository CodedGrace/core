import { describe, expect, it, vi } from "vitest";
import { createMockClient, MOCK_ACCOUNT_INFO, MOCK_PUBLIC_KEY } from "./mockClient";
import { err, ok, SorokitErrorCode } from "../shared/response";

describe("createMockClient", () => {
  it("returns happy-path defaults for every namespace when no overrides are given", async () => {
    const client = createMockClient();

    await expect(client.account.get()).resolves.toEqual(ok(MOCK_ACCOUNT_INFO));
    expect(client.network.getId()).toBe("testnet");
  });

  it("allows overriding a single method on a single namespace without touching its siblings", async () => {
    const client = createMockClient({
      overrides: {
        account: {
          get: vi.fn().mockResolvedValue(err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "nope")),
        },
      },
    });

    const result = await client.account.get();
    expect(result).toEqual(err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "nope"));

    // Sibling methods on the same namespace keep their defaults.
    await expect(client.account.getBalances()).resolves.toEqual(
      ok(MOCK_ACCOUNT_INFO.balances),
    );

    // Other namespaces are entirely untouched.
    expect(client.wallet.emptyState()).toBeDefined();
  });

  it("allows overriding methods on multiple namespaces independently", async () => {
    const client = createMockClient({
      overrides: {
        account: {
          get: vi.fn().mockResolvedValue(err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "nope")),
        },
        network: {
          getId: vi.fn().mockReturnValue("mainnet"),
        },
      },
    });

    await expect(client.account.get()).resolves.toEqual(
      err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "nope"),
    );
    expect(client.network.getId()).toBe("mainnet");
    // network.getConfig was not overridden, so it keeps its default stub.
    expect(client.network.getConfig()).toBeDefined();
  });

  it("still supports whole-config overrides (walletState, networkConfig, accountInfo)", async () => {
    const customAccountInfo = { ...MOCK_ACCOUNT_INFO, publicKey: "GCUSTOM" };
    const client = createMockClient({ accountInfo: customAccountInfo });

    await expect(client.account.get()).resolves.toEqual(ok(customAccountInfo));
  });
});

describe("fixture stability and failure simulation", () => {
  it("MOCK_PUBLIC_KEY is the expected Stellar G-address", () => {
    expect(MOCK_PUBLIC_KEY).toBe("GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR");
  });

  it("MOCK_ACCOUNT_INFO references MOCK_PUBLIC_KEY", () => {
    expect(MOCK_ACCOUNT_INFO.publicKey).toBe(MOCK_PUBLIC_KEY);
  });

  it("MOCK_ACCOUNT_INFO.balances contains a native XLM balance of 100", () => {
    const xlm = MOCK_ACCOUNT_INFO.balances.find((b) => b.assetCode === "XLM");
    expect(xlm).toBeDefined();
    expect(xlm!.balance).toBe("100.0000000");
    expect(xlm!.assetType).toBe("native");
  });

  it("createMockClient() with no config resolves every namespace method without throwing", async () => {
    const client = createMockClient();

    // account
    await expect(client.account.get()).resolves.toBeDefined();
    await expect(client.account.getBalances()).resolves.toBeDefined();

    // wallet
    await expect(client.wallet.connect(undefined as any)).resolves.toBeDefined();
    await expect(client.wallet.disconnect()).resolves.toBeDefined();
    await expect(client.wallet.signTransaction(undefined as any)).resolves.toBeDefined();

    // transaction
    await expect(client.transaction.submit(undefined as any)).resolves.toBeDefined();

    // soroban
    await expect(client.soroban.simulate(undefined as any)).resolves.toBeDefined();

    // network (synchronous)
    expect(() => client.network.getId()).not.toThrow();
    expect(() => client.network.getConfig()).not.toThrow();
  });

  it("simulating CONTRACT_SIMULATE_FAILED via mockResolvedValueOnce returns status error with the right code", async () => {
    const client = createMockClient();
    client.soroban.simulate.mockResolvedValueOnce(
      err(SorokitErrorCode.CONTRACT_SIMULATE_FAILED, "Contract reverted"),
    );

    const result = await client.soroban.simulate(undefined as any);

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.CONTRACT_SIMULATE_FAILED);
      expect(result.error.message).toBe("Contract reverted");
    }
  });

  it("simulating WALLET_SIGN_REJECTED via mockResolvedValueOnce returns status error with the right code", async () => {
    const client = createMockClient();
    client.wallet.signTransaction.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_SIGN_REJECTED, "User cancelled"),
    );

    const result = await client.wallet.signTransaction(undefined as any);

    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.error.code).toBe(SorokitErrorCode.WALLET_SIGN_REJECTED);
    }
  });

  it("stub reverts to happy-path default after a mockResolvedValueOnce failure", async () => {
    const client = createMockClient();
    client.account.get.mockResolvedValueOnce(
      err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "not found"),
    );

    const first = await client.account.get();
    const second = await client.account.get();

    expect(first.status).toBe("error");
    expect(second.status).toBe("ok");
    if (second.status === "ok") {
      expect(second.data).toEqual(MOCK_ACCOUNT_INFO);
    }
  });
});
