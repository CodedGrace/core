# Privacy-Safe Labels for Backend Metrics

Using raw account IDs, contract addresses, or query parameters as metric label values
creates two problems in production server deployments:

1. **High cardinality.** One time-series per unique account address makes storage
   explode within hours and makes dashboards unusable.
2. **Data exposure.** Prometheus scrape endpoints, Datadog dashboards, and Grafana
   panels are often visible across an organisation. Labels carrying account IDs or
   contract arguments leak user identity to anyone with read access to the metrics
   backend.

This guide shows how to use the safe label helpers and how to prevent raw identifiers
from becoming metric dimensions.

## Runtime assumptions

- Server-side Node.js deployment (or any environment that ships metrics to a backend).
- Using the SDK's `recordOperationDuration`, `recordOperationError`, or `recordCacheHit`
  helpers, or a custom metrics client that accepts label maps.

## The pattern: use bounded, enumerated dimensions only

Metric labels should distinguish observations by **category**, not by **identity**:

| Dimension   | Type            | Safe? | Notes                                               |
|-------------|-----------------|-------|-----------------------------------------------------|
| `operation` | Enumerated      | ✅    | Small fixed vocabulary (`account.fetch`, …)         |
| `network`   | Enumerated      | ✅    | `"mainnet"` / `"testnet"` / `"futurenet"`           |
| `outcome`   | Enumerated      | ✅    | `"success"` / `"error"`                             |
| `error_code`| Enumerated      | ✅    | SDK error codes — never the free-form message       |
| `account_id`| Unbounded PII   | ❌    | Leaks user identity, creates one series per account |
| `contract_address` | Unbounded | ❌  | High cardinality, no operational value              |
| `function_name` | Unbounded   | ❌    | Contract-specific, unbounded                        |
| `args`/`argument_data` | PII / sensitive | ❌ | May contain amounts, secrets, or account IDs  |
| Full URL    | Unbounded PII   | ❌    | Query params can carry tokens and account IDs       |

## buildOperationLabels

The simplest path to a safe label set:

```ts
import { buildOperationLabels, recordOperationDuration } from "sorokit-core";

const start = Date.now();
try {
  await fetchAccount(accountId);
  recordOperationDuration(
    "account.fetch",
    Date.now() - start,
    buildOperationLabels("account.fetch", "mainnet", "success"),
  );
} catch (err) {
  const code = err instanceof SorokitError ? err.code : "UNKNOWN";
  recordOperationDuration(
    "account.fetch",
    Date.now() - start,
    buildOperationLabels("account.fetch", "mainnet", "error", code),
  );
}
```

`buildOperationLabels` returns exactly `{ operation, network, outcome }` (plus
`error_code` on errors). It never includes account IDs, contract addresses, or
argument data.

## sanitizeMetricLabels

If you aggregate labels from multiple sources, sanitize the combined map before
recording:

```ts
import { sanitizeMetricLabels } from "sorokit-core";

// Raw labels collected from various internal modules:
const raw = {
  operation:  "transaction.submit",
  network:    "mainnet",
  account_id: accountId,  // ← will be excluded
  args:       serializedArgs, // ← will be excluded
};

const safe = sanitizeMetricLabels(raw);
// safe === { operation: "transaction.submit", network: "mainnet",
//            account_id: "[excluded]", args: "[excluded]" }
```

Excluded keys are replaced with `"[excluded]"` rather than removed entirely.
Keeping the key with a sentinel value makes it visible in dashboards that an
exclusion rule fired, without leaking the original value.

## Preventing raw identifiers in CI

Use `findUnsafeLabels` in tests to assert that no raw identifiers reach your
metrics backend:

```ts
import { findUnsafeLabels } from "sorokit-core";
import { describe, expect, it } from "vitest";

describe("metrics labels", () => {
  it("transaction submit labels contain no raw identifiers", () => {
    const labels = buildLabelsForTransactionSubmit(tx);
    expect(findUnsafeLabels(labels)).toEqual([]);
  });
});
```

`findUnsafeLabels` returns the list of offending keys (empty on a safe set). Run
this check against every label-building function to catch regressions before they
reach production.

## Failure behavior

`sanitizeMetricLabels` never throws. If a value cannot be stringified it falls back
to `String(value)`. Excluded keys are always replaced — the function does not
silently pass them through.

`buildOperationLabels` always returns a valid bounded object. It does not validate
that `operation` or `network` belong to a known vocabulary, so callers should use
constants (e.g. `"mainnet"` not an arbitrary string) to keep cardinality bounded.

## Configuration

Both helpers accept only their documented arguments; there are no global switches.
If your deployment needs a custom exclusion list, extend `EXCLUDED_LABEL_KEYS` in
a wrapper:

```ts
import { EXCLUDED_LABEL_KEYS, sanitizeMetricLabels } from "sorokit-core";

const MY_EXCLUDED = [...EXCLUDED_LABEL_KEYS, "ledger_sequence", "fee_payer"] as const;

export function mySanitize(labels: Record<string, unknown>) {
  // Pre-filter your custom keys, then pass the rest to sanitizeMetricLabels.
  const filtered = Object.fromEntries(
    Object.entries(labels).filter(([k]) => !(MY_EXCLUDED as readonly string[]).includes(k)),
  );
  return sanitizeMetricLabels(filtered);
}
```

## See also

- [Server memory guidance](./server-subscription-memory.md) — keeping subscription state bounded
- [Telemetry configuration](../src/performance/telemetry.ts) — `initTelemetry()` and metric recording helpers
