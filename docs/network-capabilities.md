# Soroban Network Capability Preflight

## Context & Motivation

A deployment or smart contract invocation flow can fail late and unhelpfully if the target network endpoint does not support Soroban operations (requires Stellar Protocol 20+) or if the endpoint's network passphrase mismatches the local client configuration.

`sorokit-core` provides dedicated capability preflight utilities (`checkNetworkCapabilities` and `preflightDeploymentCapabilities`) and automatically checks capabilities before contract deployment in `buildContractDeploy`.

---

## Capability Status & Error Classification

| Scenario | Response Status | Error Code | Description / Recovery |
| :--- | :--- | :--- | :--- |
| **Supported** | `ok(NetworkCapabilities)` | `null` | RPC supports Protocol 20+ and passphrase matches expectation. |
| **Unsupported (Protocol < 20)** | `err(SorokitError)` | `UNSUPPORTED_NETWORK` | The endpoint runs an older protocol version without Soroban support. Switch to an updated RPC node. |
| **Unsupported (Passphrase Mismatch)** | `err(SorokitError)` | `UNSUPPORTED_NETWORK` | Endpoint reported a different network passphrase than expected (e.g. Testnet vs Mainnet mix-up). |
| **Unavailable** | `err(SorokitError)` | `SERVICE_UNAVAILABLE` | Endpoint is down, times out, or cannot be reached. Retry with exponential backoff or use a fallback endpoint. |

---

## Standalone Usage

Check endpoint capabilities prior to deploying or submitting transactions:

```ts
import { checkNetworkCapabilities, SorokitErrorCode } from "sorokit-core";

const capabilities = await checkNetworkCapabilities({
  rpcUrl: "https://soroban-testnet.stellar.org",
  expectedPassphrase: "Test SDF Network ; September 2015",
  minProtocolVersion: 20, // Soroban minimum protocol
});

if (capabilities.status === "ok") {
  console.log("Protocol version:", capabilities.data.protocolVersion);
  console.log("Friendbot faucet:", capabilities.data.friendbotUrl);
} else {
  if (capabilities.error.code === SorokitErrorCode.UNSUPPORTED_NETWORK) {
    console.error("Endpoint does not support Soroban:", capabilities.error.message);
  } else if (capabilities.error.code === SorokitErrorCode.SERVICE_UNAVAILABLE) {
    console.error("Endpoint is unreachable:", capabilities.error.message);
  }
}
```

---

## Deployment Preflight Integration

`buildContractDeploy` automatically executes a capability preflight before initiating WASM upload and transaction assembly:

```ts
import { buildContractDeploy, SorokitErrorCode } from "sorokit-core";

const deployTx = await buildContractDeploy(wasmBuffer, deployerPublicKey, {
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  networkConfig,
  // skipCapabilityPreflight: false (default: preflight check is active)
});

if (deployTx.status === "error") {
  if (deployTx.error.code === SorokitErrorCode.UNSUPPORTED_NETWORK) {
    console.error("Deployment aborted: network endpoint lacks Soroban capability.");
  }
}
```

---

## Capability caching (#366)

Calling `checkNetworkCapabilities` on every operation is wasteful.
`NetworkCapabilityCache` caches results keyed by both the RPC URL and the
expected network passphrase so switching endpoints or networks always produces
a fresh check while repeated calls to the same endpoint are served from memory.

```ts
import { NetworkCapabilityCache } from "sorokit-core";

const cache = new NetworkCapabilityCache({ ttlMs: 300_000 }); // 5-minute TTL

// First call — hits the network
const result = await cache.get({
  rpcUrl: "https://soroban-testnet.stellar.org",
  expectedPassphrase: "Test SDF Network ; September 2015",
});

// Second call — served from cache (same endpoint)
const cached = await cache.get({
  rpcUrl: "https://soroban-testnet.stellar.org",
  expectedPassphrase: "Test SDF Network ; September 2015",
});

// Different endpoint — triggers a fresh check; testnet entry is unaffected
const mainnet = await cache.get({
  rpcUrl: "https://soroban-mainnet.stellar.org",
  expectedPassphrase: "Public Global Stellar Network ; September 2015",
});
```

### Cache key scope

The cache key includes:

| Component | Why |
|---|---|
| RPC URL (normalised) | Distinguishes different provider endpoints |
| Expected passphrase (normalised) | Distinguishes testnet vs. mainnet on the same host |

### Manual invalidation

```ts
// Invalidate a single entry (e.g. after detecting an endpoint rotation)
cache.invalidate(rpcUrl, passphrase);

// Invalidate all entries under a provider domain
cache.invalidateByUrlPrefix("https://rpc.example.com");

// Invalidate everything
cache.invalidateAll();
```

### Shared instance

A module-level shared cache is available for applications with a single RPC
configuration. Applications managing multiple independent clients should
construct separate instances.

```ts
import { sharedNetworkCapabilityCache } from "sorokit-core";

const result = await sharedNetworkCapabilityCache.get({ rpcUrl });
```

### Configuration

| Option | Default | Description |
|---|---|---|
| `ttlMs` | `300000` (5 min) | Maximum age of a cached entry before re-fetch |
