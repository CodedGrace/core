# Recipe: Endpoint Failover State in a Browser Application

## Problem

Network switching examples show how to configure multiple Horizon endpoints,
but not how the frontend should tell the user that one of them has degraded and
traffic has moved to a backup. Without a notification the user sees slow
requests and has no idea why.

## Solution

Use `EndpointPool` with the `onFailover` callback and pair it with a lightweight
`FailoverBannerController` that converts raw failover events into UI-ready state.
The wallet connection is never interrupted — only the outgoing HTTP host changes.

## Key concepts

| Concept | What it means |
|---|---|
| **Network identity** | The Stellar network (testnet / mainnet) and its `networkPassphrase`. This never changes during a failover. |
| **Endpoint identity** | The specific Horizon HTTP URL being used. This *does* change. |
| **Stale reads** | A backup endpoint may lag the primary by one or more ledgers. Surface `staleReadRisk` in the UI when `usingPrimary` is `false`. |
| **Recovery** | Once `recoveryIntervalMs` elapses, the pool re-admits the primary automatically — no second wallet connection prompt. |

## Code

### 1. Configure the pool

```ts
import {
  configureEndpointFailover,
  createFailoverFetch,
} from "sorokit-core/network";
import type { EndpointFailoverEvent } from "sorokit-core/network";
import { resolveNetwork } from "sorokit-core/network";

const networkResult = resolveNetwork("mainnet");
if (networkResult.status === "error") throw new Error(networkResult.error.message);
const { horizonUrl, networkPassphrase } = networkResult.data;
// networkPassphrase is your network identity — it never changes on failover.

function onFailover(event: EndpointFailoverEvent) {
  // Update your UI state here.
  console.warn(
    `Endpoint degraded: ${event.failedEndpoint}. ` +
    `Now using: ${event.activeEndpoint}. ` +
    `Primary? ${event.usingPrimary}. ` +
    `Stale-read risk: ${!event.usingPrimary}`,
  );
}

const pool = configureEndpointFailover(
  horizonUrl,
  ["https://horizon-backup-1.example.com"],
  {
    failureThreshold: 2,        // unhealthy after 2 consecutive failures
    recoveryIntervalMs: 30_000, // re-admit primary after 30 s
    onFailover,
  },
);

// Pass to Stellar SDK's Horizon.Server
const failoverFetch = createFailoverFetch(pool);
// const server = new Horizon.Server(horizonUrl, { fetch: failoverFetch });
```

### 2. Surface failover state in the UI

The `onFailover` callback fires **once per healthy→degraded transition** so you
do not need to poll `pool.getHealth()`. Wrap your state management:

```ts
// Plain-object state — framework-agnostic
interface BannerState {
  visible: boolean;
  message: string;
  staleReadRisk: boolean;
  recoveryRemainingMs: number;
}

let bannerState: BannerState = {
  visible: false, message: "", staleReadRisk: false, recoveryRemainingMs: 0,
};

function renderBanner(state: BannerState) {
  // React: setBannerState(state)
  // Vue: bannerRef.value = state
  // Svelte: bannerState = state
  // Vanilla JS: document.getElementById("banner").textContent = state.message;
}

function onFailover(event: EndpointFailoverEvent) {
  bannerState = {
    visible: true,
    message: event.usingPrimary
      ? `Endpoint issue on ${event.failedEndpoint}. Requests continuing normally.`
      : `Primary endpoint degraded. Using backup ${event.activeEndpoint}. ` +
        `Retrying primary in ~${Math.round(event.recoveryIntervalMs / 1_000)} s.`,
    staleReadRisk: !event.usingPrimary,
    recoveryRemainingMs: event.recoveryIntervalMs,
  };
  renderBanner(bannerState);
}
```

### 3. Detect recovery and clear the banner

`EndpointPool.markSuccess` does not emit an event. Check `pool.getHealth()`
after each successful fetch and call your recovery handler on the transition:

```ts
let primaryWasHealthy = true;

async function fetchWithRecovery(url: string): Promise<Response> {
  const response = await failoverFetch(url);

  const primaryIsHealthy = pool.getHealth()[0]?.healthy ?? false;
  if (!primaryWasHealthy && primaryIsHealthy) {
    // Primary just recovered — show a brief notice and clear the banner
    bannerState = {
      visible: true,
      message: `Primary endpoint ${pool.primary} has recovered.`,
      staleReadRisk: false,
      recoveryRemainingMs: 0,
    };
    renderBanner(bannerState);
    setTimeout(() => renderBanner({ ...bannerState, visible: false }), 5_000);
  }
  primaryWasHealthy = primaryIsHealthy;
  return response;
}
```

### 4. Using the ready-made FailoverBannerController

For the full implementation with countdown timers, auto-dismiss, and severity
levels see
[`examples/endpoint-failover-browser/`](../../examples/endpoint-failover-browser/).

```ts
import { FailoverBannerController } from "sorokit-core/examples/endpoint-failover-browser/failoverBanner";

const banner = new FailoverBannerController({
  onStateChange: (state) => renderBanner(state),
  recoveryNoticeMs: 5_000,
});

const pool = configureEndpointFailover(
  horizonUrl,
  ["https://backup.example"],
  { failureThreshold: 2, recoveryIntervalMs: 30_000, onFailover: banner.handleFailover },
);
```

## Failure behavior

| Scenario | Outcome |
|---|---|
| Primary fails ≥ `failureThreshold` times | `onFailover` fires once; backup takes over |
| Backup also fails | Next backup tried; `onFailover` fires again for the second failure |
| All endpoints fail | `createFailoverFetch` throws; wrap in try/catch or `SorokitResult` |
| Primary window elapses | Primary re-enters the pool automatically on the next request |

## Testing tips

```ts
import { EndpointPool } from "sorokit-core/network";

const events = [];
const pool = new EndpointPool(
  ["https://primary.example", "https://backup.example"],
  { failureThreshold: 2, onFailover: (e) => events.push(e) },
);

pool.markFailure("https://primary.example");
pool.markFailure("https://primary.example");

assert(events.length === 1);
assert(events[0].usingPrimary === false);
assert(events[0].activeEndpoint === "https://backup.example");
```

No real network required — `markFailure` and `markSuccess` drive all state
transitions in tests.
