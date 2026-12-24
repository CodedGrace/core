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

## 6. Redactable Export UI (`DiagnosticsExportPanel`)

The `DiagnosticsExportPanel` React component (available in `examples/react-wallet-connect/src/DiagnosticsExport.tsx`) provides a user-visible, field-by-field redaction flow on top of the programmatic `exportSafeDiagnostics` API.

### Fields included by default

The panel flattens a `DiagnosticsReport` into the following categories:

| Field key | Label | Contents |
|-----------|-------|----------|
| `version` | SDK Version | Installed SDK version string |
| `timestamp` | Timestamp | ISO-8601 time the report was generated |
| `status` | Overall Status | Aggregated health status |
| `check.<id>` | `<check name> (<status>)` | One-line message from each check |
| `issues` | Issues | All check issues joined by `"; "` |

### How to redact a field before export

Each field row shows a checkbox. Checking the checkbox marks the field for redaction. The field's value is immediately replaced with `[REDACTED]` in the preview. Only unchecked (non-redacted) fields are written to the exported JSON.

```
☑ SDK Version          [REDACTED]
☐ Timestamp            2024-01-01T00:00:00Z
☐ Overall Status       healthy
```

### Sensitive fields are pre-selected

Any field whose value matches the secret pattern (`/secret|privatekey|private_key|seed|mnemonic/i`) is automatically flagged with a **⚠ Sensitive** badge and its checkbox is checked by default. A `role="alert"` notice is shown at the top of the panel when at least one sensitive field is present. The Export button remains disabled until every sensitive field is redacted, preventing accidental leakage.

### Serializer safety check

`serializeForExport` applies redactions, builds a plain object from non-redacted fields only, and then runs `containsSecret` on the resulting JSON string. If a secret pattern is still present in the output — for example because a non-sensitive field unexpectedly contained one — the function throws and the export is aborted. The error is surfaced to the user in a `role="alert"` element inside the panel.

### Triggering a download

`DiagnosticsExportPanel` accepts an `onExport` callback that receives the final JSON string. The `DiagnosticsPanel` integration in `examples/react-wallet-connect/src/DiagnosticsPanel.tsx` creates a temporary `<a download="sorokit-diagnostics.json">` element and programmatically clicks it, triggering a browser file download. A server-side rendering guard (`typeof document === "undefined"`) prevents this from running outside browser environments.
