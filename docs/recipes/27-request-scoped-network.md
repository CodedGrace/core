# Request-Scoped Network Configuration for Multi-Tenant Servers

A shared server process handling traffic for multiple Stellar networks faces a subtle hazard: any module-level mutable network setting is shared across every concurrent request. If one request changes that setting, another request running at the same moment picks up the wrong network — testnet config reaching a mainnet operation, or vice versa.

`resolveRequestNetwork` and `withNetworkScope` solve this by creating a fresh, frozen `NetworkScope` for each request, with no global state involved.

---

## Why global mutable config leaks

Consider a naive pattern:

```typescript
// ❌ Dangerous in concurrent servers
import { setNetwork, getNetwork } from "@sorokit/core";

app.post("/transfer", async (req, res) => {
  setNetwork(req.body.network); // mutates global state
  const config = getNetwork();  // another request may have changed this already
  // ...
});
```

Two requests arriving simultaneously will race. Node.js is single-threaded, but `await` points let other work run between `setNetwork` and `getNetwork`. The result is non-deterministic network selection.

---

## Resolving a scope per request

`resolveRequestNetwork` takes options and returns a `SorokitResult<NetworkScope>`. The scope holds a frozen `NetworkConfig` and the resolved `NetworkType`. Nothing is written to any shared variable.

### Express example

```typescript
import { resolveRequestNetwork } from "@sorokit/core/network";

app.get("/balance", async (req, res) => {
  // Read the network from a trusted source — authenticated session, server
  // config, or a validated allow-list. Never pass raw user input directly.
  const network = req.session.stellarNetwork; // "mainnet" | "testnet" | "futurenet"

  const result = resolveRequestNetwork({ network });
  if (result.status === "error") {
    return res.status(400).json({ error: result.error.message });
  }

  const { config } = result.data;
  // config.horizonUrl, config.rpcUrl, config.networkPassphrase are all set
  const balance = await fetchBalance(config, req.query.address as string);
  res.json({ balance });
});
```

### With URL overrides

```typescript
const result = resolveRequestNetwork({
  network: "testnet",
  horizonUrl: process.env.CUSTOM_HORIZON_URL,
  rpcUrl: process.env.CUSTOM_RPC_URL,
});
```

URL overrides are validated (must be HTTPS, or HTTP on localhost). An invalid URL returns an error result rather than throwing.

---

## Using `withNetworkScope` for clean handler wrapping

`withNetworkScope` resolves the scope and passes it directly to your handler function. It throws on invalid configuration, so use it when the network parameter comes from a source you already trust and validate upstream.

### Fastify example

```typescript
import { withNetworkScope } from "@sorokit/core/network";

fastify.get("/account/:id", async (request, reply) => {
  return withNetworkScope(
    { network: request.session.network, defaultNetwork: "testnet" },
    async (scope) => {
      const account = await loadAccount(scope.config, request.params.id);
      return { account, network: scope.network };
    },
  );
});
```

If the network is invalid, `withNetworkScope` throws an `Error` with the validation message. Fastify's default error handler will catch it and return a 500. For structured error responses, call `resolveRequestNetwork` directly instead and handle the result explicitly.

---

## Concurrent requests stay isolated

Each call to `resolveRequestNetwork` returns a completely independent object. Running two requests simultaneously produces two separate frozen scopes with no shared references:

```typescript
const [mainnetResult, testnetResult] = await Promise.all([
  Promise.resolve(resolveRequestNetwork({ network: "mainnet" })),
  Promise.resolve(resolveRequestNetwork({ network: "testnet" })),
]);

// Both succeed independently.
console.log(mainnetResult.data?.network);  // "mainnet"
console.log(testnetResult.data?.network);  // "testnet"

// Different config objects — no shared state.
console.log(mainnetResult.data?.config === testnetResult.data?.config); // false
```

---

## Immutability guarantee

The `config` object inside every `NetworkScope` is frozen with `Object.freeze`. Attempting to mutate it at runtime has no effect in sloppy mode and throws in strict mode:

```typescript
const result = resolveRequestNetwork({ network: "mainnet" });
if (result.status === "ok") {
  console.log(Object.isFrozen(result.data.config)); // true

  // This silently fails (or throws in strict mode) — the config is immutable.
  (result.data.config as any).horizonUrl = "https://attacker.example.com";
  console.log(result.data.config.horizonUrl); // unchanged
}
```

---

## Security note: validate the network parameter

The `network` option should come from a trusted source. A session token, server-side configuration, or an authenticated request attribute are good choices. Do not read it directly from an unvalidated request header or query string without first checking it against an allow-list of accepted values:

```typescript
const ALLOWED_NETWORKS = new Set(["mainnet", "testnet", "futurenet"] as const);
type AllowedNetwork = "mainnet" | "testnet" | "futurenet";

function getNetworkFromHeader(header: string | undefined): AllowedNetwork {
  if (header && ALLOWED_NETWORKS.has(header as AllowedNetwork)) {
    return header as AllowedNetwork;
  }
  return "testnet"; // safe default
}

app.get("/info", async (req, res) => {
  const network = getNetworkFromHeader(req.headers["x-stellar-network"] as string);
  const result = resolveRequestNetwork({ network });
  // ...
});
```

`resolveRequestNetwork` will reject unknown network names with an error result, but validating before calling keeps error handling clean and prevents log noise from bad inputs.
