import { describe, it, expect } from "vitest";
import { resolveRequestNetwork, withNetworkScope } from "./requestScopedNetwork";
import type { NetworkScope } from "./requestScopedNetwork";

describe("resolveRequestNetwork", () => {
  it("returns scope with 'mainnet' when explicitly requested", () => {
    const result = resolveRequestNetwork({ network: "mainnet" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.network).toBe("mainnet");
    expect(result.data.config.network).toBe("mainnet");
    expect(result.data.config.horizonUrl).toBe("https://horizon.stellar.org");
  });

  it("returns scope with 'testnet' when no options are provided", () => {
    const result = resolveRequestNetwork();
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.network).toBe("testnet");
    expect(result.data.config.network).toBe("testnet");
  });

  it("returns scope with 'testnet' when options are empty", () => {
    const result = resolveRequestNetwork({});
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.network).toBe("testnet");
  });

  it("uses defaultNetwork as fallback when no explicit network is given", () => {
    const result = resolveRequestNetwork({ defaultNetwork: "futurenet" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.network).toBe("futurenet");
  });

  it("explicit network takes priority over defaultNetwork", () => {
    const result = resolveRequestNetwork({
      network: "mainnet",
      defaultNetwork: "testnet",
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.network).toBe("mainnet");
  });

  it("applies a custom horizonUrl override", () => {
    const customUrl = "https://my-horizon.example.com";
    const result = resolveRequestNetwork({
      network: "testnet",
      horizonUrl: customUrl,
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.config.horizonUrl).toBe(customUrl);
  });

  it("applies a custom rpcUrl override", () => {
    const customRpcUrl = "https://my-rpc.example.com";
    const result = resolveRequestNetwork({
      network: "mainnet",
      rpcUrl: customRpcUrl,
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.config.rpcUrl).toBe(customRpcUrl);
  });

  it("returns an error result for an invalid network type", () => {
    // Cast to bypass TypeScript — simulates a runtime value from an untrusted source.
    const result = resolveRequestNetwork({ network: "invalidnet" as never });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.message).toMatch(/invalidnet/);
  });

  it("returns an error result for an invalid horizonUrl", () => {
    const result = resolveRequestNetwork({
      network: "testnet",
      horizonUrl: "not-a-url",
    });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.message).toMatch(/horizonUrl/);
  });

  it("returns a frozen config object", () => {
    const result = resolveRequestNetwork({ network: "mainnet" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(Object.isFrozen(result.data.config)).toBe(true);
  });

  it("returns a frozen scope object", () => {
    const result = resolveRequestNetwork({ network: "testnet" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(Object.isFrozen(result.data)).toBe(true);
  });

  it("concurrent calls with different networks return independent scopes", async () => {
    const [mainnetResult, testnetResult] = await Promise.all([
      Promise.resolve(resolveRequestNetwork({ network: "mainnet" })),
      Promise.resolve(resolveRequestNetwork({ network: "testnet" })),
    ]);

    expect(mainnetResult.status).toBe("ok");
    expect(testnetResult.status).toBe("ok");

    if (mainnetResult.status !== "ok" || testnetResult.status !== "ok") return;

    // Each scope is independent.
    expect(mainnetResult.data.network).toBe("mainnet");
    expect(testnetResult.data.network).toBe("testnet");

    // Configs do not overlap.
    expect(mainnetResult.data.config.horizonUrl).not.toBe(
      testnetResult.data.config.horizonUrl,
    );
    expect(mainnetResult.data.config.networkPassphrase).not.toBe(
      testnetResult.data.config.networkPassphrase,
    );

    // The two scope objects are distinct references.
    expect(mainnetResult.data).not.toBe(testnetResult.data);
    expect(mainnetResult.data.config).not.toBe(testnetResult.data.config);
  });
});

describe("withNetworkScope", () => {
  it("calls the handler with the resolved scope", async () => {
    let captured: NetworkScope | undefined;

    await withNetworkScope({ network: "testnet" }, async (scope) => {
      captured = scope;
    });

    expect(captured).toBeDefined();
    expect(captured!.network).toBe("testnet");
    expect(captured!.config.network).toBe("testnet");
  });

  it("returns the value produced by the handler", async () => {
    const result = await withNetworkScope(
      { network: "mainnet" },
      async (scope) => scope.config.horizonUrl,
    );
    expect(result).toBe("https://horizon.stellar.org");
  });

  it("passes a frozen config to the handler", async () => {
    let frozen: boolean | undefined;

    await withNetworkScope({ network: "futurenet" }, async (scope) => {
      frozen = Object.isFrozen(scope.config);
    });

    expect(frozen).toBe(true);
  });

  it("throws when the network is invalid", async () => {
    await expect(
      withNetworkScope({ network: "badnet" as never }, async () => null),
    ).rejects.toThrow(/badnet/);
  });

  it("concurrent handlers for different networks receive independent scopes", async () => {
    const [mainnetScope, testnetScope] = await Promise.all([
      withNetworkScope({ network: "mainnet" }, async (scope) => scope),
      withNetworkScope({ network: "testnet" }, async (scope) => scope),
    ]);

    expect(mainnetScope.network).toBe("mainnet");
    expect(testnetScope.network).toBe("testnet");
    expect(mainnetScope.config).not.toBe(testnetScope.config);
  });
});
