# Endpoint Failover — Browser Integration Example

This example shows how a browser application can communicate to users when
Horizon endpoint degrades and the SDK transparently moves traffic to a
backup, without interrupting any in-progress wallet connection.

## Concepts

| Concept | What it means here |
|---|---|
| **Network identity** | The Stellar network (testnet / mainnet) and its `networkPassphrase`. This never changes during a failover. |
| **Endpoint identity** | The specific Horizon HTTP URL being used. This *does* change during a failover. |
| **Stale reads** | When a backup endpoint is behind the primary in ledger sequence, account data fetched from the backup may lag by one or more ledgers. The example surfaces this risk so the UI can warn the user. |
| **Recovery** | Once the primary endpoint's recovery window elapses, `EndpointPool` automatically re-admits it into the selection pool. No re-connection prompt is needed. |

## Files

- `failoverBanner.ts` — framework-agnostic state manager for a non-blocking
  status banner. Contains no DOM globals at module initialisation time.
- `index.ts` — wires `EndpointPool`, `createFailoverFetch`, and
  `FailoverBannerController` together.

## Runtime assumptions

- Requires a browser `fetch` implementation (or a compatible polyfill in
  Node.js ≥ 18).
- `localStorage` is used to persist the last-known endpoint selection via
  `NetworkSwitcher`. If unavailable (e.g. private browsing), the pool falls
  back to its configured order.
- The example uses testnet URLs. Swap `resolveNetwork("testnet")` for
  `resolveNetwork("mainnet")` in production.
- `recoveryIntervalMs` defaults to 30 s. Tune it to match your Horizon
  provider's expected restart time.
