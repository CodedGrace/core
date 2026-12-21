# Privacy Guidance for Telemetry and Diagnostics

Sorokit Core provides observability and health instrumentation to help operators monitor latency, success rates, and RPC connectivity. This guide defines the data collection boundaries, configuration and disable mechanisms, automated redaction guarantees, and safe diagnostics export procedures.

---

## 1. Privacy Principles

1. **Privacy by Default**: No private keys, seed phrases, mnemonics, passwords, or transaction payload envelopes are ever captured.
2. **Zero-Overhead When Unconfigured**: If `initTelemetry()` is not called, tracing and metric collection are complete no-ops. No background tasks or network traffic are generated.
3. **Automated Redaction**: Sensitive attributes, secret keys, and authorization tokens are automatically redacted to `"[REDACTED]"` before reaching export sinks.
4. **Explicit Operator Control**: Operators can disable telemetry at runtime with a single function call.

---

## 2. Collected Data Reference

When telemetry is explicitly initialized via `initTelemetry()`, the SDK records high-level operational metadata:

| Category | Collected Fields | Example | Never Collected |
|----------|-----------------|---------|-----------------|
| **Spans** | Operation name, duration (ms), status code | `wallet.connect`, `24ms`, `ok` | Secret keys (`S...`), seed phrases, PINs |
| **Metrics** | Operation duration histograms, error counters, cache hit/miss | `transaction.submit.duration_ms`, `cache_hit` | Account balances, amounts, raw XDR envelopes |
| **Wallet** | Wallet adapter identifier, availability | `freighter`, `lobstr` | Keypair secret keys, mnemonic words |
| **Network** | Network identifier, RPC latency | `testnet`, `mainnet`, `45ms` | Passwords, authorization headers, private tokens |

---

## 3. Configuration and Disable Behavior

### Initialization

```ts
import { initTelemetry } from "sorokit-core";

const result = initTelemetry({
  serviceName: "payment-service",
  exporter: "otlp", // "jaeger" | "datadog" | "otlp" | "console" | "memory" | "none"
  samplingRate: 0.1, // Sample 10% of requests
});

if (result.status === "ok") {
  console.log("Telemetry initialized:", result.data.instanceId);
}
```

### Complete Disable & Opt-Out

Telemetry can be disabled in three ways:

1. **Default Unconfigured**: Simply do not call `initTelemetry()`. Spans and metrics will no-op with zero runtime overhead.
2. **Configuration Flag**: Pass `enabled: false`:
   ```ts
   initTelemetry({
     serviceName: "payment-service",
     enabled: false,
   });
   ```
3. **Runtime Teardown**: Call `disableTelemetry()` (or `shutdownTelemetry()`):
   ```ts
   import { disableTelemetry } from "sorokit-core";

   await disableTelemetry();
   ```

---

## 4. Automated Redaction Expectations

Sorokit Core enforces automated redaction across all telemetry spans and logging transports:

- **Sensitive Key Patterns**: Any attribute key matching `/(secret|password|token|mnemonic|private|seed|authorization|api[-_]?key|payload|envelope[-_]?xdr|signature)/i` is automatically replaced with `"[REDACTED]"`.
- **Stellar Secret Key Pattern**: Any string matching the Stellar Ed25519 secret key format (`^S[A-Z2-7]{55}$`) is immediately replaced with `"[REDACTED]"` regardless of the attribute key name.
- **Recursive Sanitization**: Nested objects and arrays within span attributes are traversed and sanitized recursively.

```ts
import { traceSpan } from "sorokit-core";

await traceSpan("transaction.execute", (span) => {
  // Safe: preserved
  span?.setAttribute("network", "testnet");

  // Sensitive: automatically redacted to "[REDACTED]"
  span?.setAttribute("secretKey", "SB2W...");
  span?.setAttribute("transaction.envelope_xdr", "AAAA...");
});
```

---

## 5. Safe Diagnostics Export Workflow

When generating diagnostic bundles for support tickets, bug reports, or error monitoring systems (e.g. Sentry), use `exportSafeDiagnostics` to ensure no sensitive credentials or keys leak into external systems:

```ts
import { runDiagnostics, exportSafeDiagnostics } from "sorokit-core";

// 1. Run local health and runtime diagnostics
const report = await runDiagnostics();

// 2. Export a sanitized diagnostic bundle
const safeBundle = exportSafeDiagnostics(report, {
  environment: "production",
  appVersion: "1.0.0",
  // Even if application metadata accidentally contains sensitive fields:
  apiSecret: "super-secret-token", // Sanitized to "[REDACTED]"
});

// 3. Output or transmit the safe bundle
console.log("Safe diagnostics:", JSON.stringify(safeBundle, null, 2));
```

The exported bundle includes:
- `sdkVersion`: Installed SDK version
- `network`: Active Stellar network
- `status`: Aggregated health status (`healthy`, `degraded`, `unavailable`)
- `checks`: List of endpoint connectivity, wallet adapter availability, and runtime checks
- `redacted`: Hardcoded to `true` confirming automated sanitization was executed

---

## 6. Diagnostic Field Inventory (#326)

This is the complete set of values the SDK can emit through `runDiagnostics()`, `exportSafeDiagnostics()`, and the telemetry pipeline. Anything not listed here is not collected.

### `runDiagnostics()` / `DiagnosticsReport`

| Field | Example / values | Sensitivity |
|---|---|---|
| `status` | `healthy`, `degraded`, `unavailable`, `skipped` | None |
| `version` | `0.1.0` (SDK version) | None |
| `network` | `testnet`, `mainnet`, `null` | None — network name only, no passphrase |
| `timestamp` | ISO-8601 report time | None |
| `issues`, `recommendations` | Aggregated strings from all checks | Error text; see "Error details" below |
| `summary` | Counts by status | None |
| `checks[]` | Per-check results (below) | See rows below |

Each `checks[]` entry contains: `id` (`horizon`, `sorobanRpc`, `walletAdapter`, `networkConfig`, `environment`), `name`, `status`, `message`, `latencyMs` (or `null` for local checks), `issues[]`, and `recommendations[]`.

### `exportSafeDiagnostics()` / `SafeDiagnosticsExport`

| Field | Contents | Sanitization |
|---|---|---|
| `sdkVersion` | SDK version string | None needed |
| `network` | Network name | None needed |
| `timestamp` | Export time | None needed |
| `status` | Aggregated status | None needed |
| `summary` | Status counts | None needed |
| `issues`, `recommendations` | Sanitized strings | Message text is passed through `sanitizeDiagnosticsMetadata` |
| `checks[]` | `name`, `status`, `message`, `latencyMs`, `issues[]`, `recommendations[]` | Same sanitization as above |
| `metadata` | Optional caller-supplied application metadata | Sensitive keys and Stellar secret-shaped strings replaced with `"[REDACTED]"` |
| `redacted` | Literal `true` | Marks that sanitization ran |

### Telemetry spans and metrics (`initTelemetry()`)

Operation name, duration, status code, wallet adapter identifier (for example `freighter`), network identifier, and cache hit/miss counters. When an application attaches span attributes, only attributes it sets are recorded — the SDK does not add account data on its own.

### What may appear in logs or exported diagnostics

- **Request metadata**: endpoint hostnames for Horizon and Soroban RPC, HTTP status codes, round-trip latency, retry and circuit-breaker state. No authorization headers, cookies, or URL credentials are recorded.
- **Public identifiers**: the Stellar network name and wallet adapter identifier by default. Public account addresses (`G...`) appear only when the caller passes them into an operation or attaches them as span attributes; treat them as pseudonymous identifiers under your own data policy.
- **Error details**: stable `SorokitErrorCode` values, human-readable messages, and host-level endpoint context from checks. Raw transaction envelopes, signatures, and key material are never included.

---

## 7. Redaction Responsibilities

### What the SDK redacts

- Telemetry span attributes: keys matching secret/password/token/mnemonic/private/seed/authorization/API-key/payload/envelope-XDR/signature patterns, plus any string shaped like a Stellar secret key (`S` followed by 55 base-32 characters), are replaced with `"[REDACTED]"` recursively before export.
- Diagnostics exports: every `issues`/`recommendations`/`checks` string and any caller-supplied `metadata` pass through `sanitizeDiagnosticsMetadata`, which applies the same key-pattern and secret-string rules.
- Endpoint URLs are reported at host level; query strings that could carry credentials are not emitted.

### What the application must redact

The SDK can only sanitize the data that flows through its telemetry and diagnostics APIs. It cannot redact what the host application writes to its own logs, error trackers, or request logs. Before shipping logs or exported diagnostics:

1. **Never log secret keys** — Stellar secret keys (`S...`) or `SC...` seeds. If a key reaches a log line, treat it as compromised and rotate it.
2. **Never log seed phrases or mnemonics.** Key-management helpers accept them as inputs; they must not be recorded on success or failure paths.
3. **Never log signed payloads or transaction envelopes** (`envelope_xdr`, signature bytes). They can disclose balances, counterparties, and authorization structure.
4. **Do not log sensitive user data** — personal identifiers, off-chain account data, or user-provided amounts the SDK did not already classify as operational metadata.
5. Apply the same rules to third-party sinks (Sentry, OTLP collectors, log shippers) — configure their scrubbers, since ingestion often logs payloads verbatim before any SDK-side sanitization applies.

### Opting out

- Do not call `initTelemetry()` — spans and metrics are no-ops by default.
- Call `initTelemetry({ enabled: false })`, or `disableTelemetry()` (also available as `shutdownTelemetry()`) to stop collection at runtime.
- Prefer `exporter: "none"` or `"memory"` unless you have reviewed where the exporter sends data.
- For diagnostics, either skip `runDiagnostics()` entirely or export only the fields you need from `exportSafeDiagnostics()` rather than logging the raw report.

---

## 8. Failure Behavior of Diagnostic Collection

- Connectivity checks (`horizon`, `sorobanRpc`) issue real HTTP requests to the configured endpoints. **Network access is required** for those checks; offline runs report them as `unavailable`, not as healthy.
- Check results always carry an explicit status — `healthy`, `degraded`, `unavailable`, or `skipped` — and never substitute a success-shaped payload for a failed check.
- Timeouts, refused connections, and slow endpoints (>1500 ms by default) surface as `degraded`/`unavailable` with actionable `recommendations`; nothing is silently swallowed.
- No credentials are required or transmitted by any diagnostic path; checks target public network endpoints only.

