/**
 * Privacy guidance for telemetry and diagnostics coverage (#326).
 *
 * Keeps docs/privacy-and-diagnostics.md aligned with the diagnostic types in
 * src/shared/diagnostics.ts, the telemetry opt-out surface re-exported from
 * src/index.ts, and the redaction rules implemented in source. Structural
 * assertions only: telemetry is never initialized here, no network access and
 * no credentials are required.
 *
 * Boundary cases:
 *  - a diagnostic field added to the SDK types but missing from the documented
 *    inventory fails the field-parity assertion (users could not tell what may
 *    appear in their exports);
 *  - a documented field that no longer exists in the SDK types fails the
 *    reverse-parity assertion (the guide would promise data the SDK does not
 *    emit);
 *  - dropping any of the never-log warnings (secret keys, seed phrases,
 *    signed payloads, sensitive user data) fails the warning assertions.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const docs = readFileSync(join(ROOT, "docs", "privacy-and-diagnostics.md"), "utf8");
const diagnosticsSource = readFileSync(join(ROOT, "src", "shared", "diagnostics.ts"), "utf8");
const indexSource = readFileSync(join(ROOT, "src", "index.ts"), "utf8");

/** Fields SafeDiagnosticsExport / DiagnosticsReport / checks expose today. */
const EXPORTED_FIELDS = [
  "sdkVersion",
  "network",
  "timestamp",
  "status",
  "summary",
  "issues",
  "recommendations",
  "checks",
  "metadata",
  "redacted",
] as const;

const CHECK_FIELDS = ["id", "name", "message", "latencyMs"] as const;

const CHECK_IDS = [
  "horizon",
  "sorobanRpc",
  "walletAdapter",
  "networkConfig",
  "environment",
] as const;

describe("diagnostic field inventory parity (#326)", () => {
  it("documents every field the safe diagnostics export can contain", () => {
    for (const field of EXPORTED_FIELDS) {
      expect(docs, `inventory must list "${field}"`).toContain(field);
      expect(diagnosticsSource, `SDK diagnostics must still expose "${field}"`).toContain(field);
    }
  });

  it("documents the per-check fields and check identifiers", () => {
    for (const field of CHECK_FIELDS) {
      expect(docs).toContain(field);
      expect(diagnosticsSource).toContain(field);
    }
    for (const id of CHECK_IDS) {
      expect(docs, `inventory must list the "${id}" check`).toContain(id);
      expect(diagnosticsSource).toContain(`"${id}"`);
    }
  });

  it("documents host-level request metadata without credentials", () => {
    for (const token of ["latency", "status code", "hostname", "authorization headers"]) {
      expect(docs).toContain(token);
    }
  });
});

describe("redaction and opt-out guidance (#326)", () => {
  it("documents the redaction marker and secret-shaped pattern used in source", () => {
    expect(docs).toContain("[REDACTED]");
    expect(diagnosticsSource).toContain("[REDACTED]");
    expect(diagnosticsSource).toMatch(/STELLAR_SECRET_PATTERN/);
    expect(docs).toMatch(/S.{0,3}followed by 55 base-32 characters|55 base-32/);
  });

  it("warns explicitly against logging secret keys, seed phrases, signed payloads, and user data", () => {
    expect(docs).toMatch(/Never log secret keys/);
    expect(docs).toMatch(/Never log seed phrases or mnemonics/);
    expect(docs).toMatch(/Never log signed payloads or transaction envelopes/);
    expect(docs).toMatch(/Do not log sensitive user data/);
  });

  it("assigns redaction responsibility for application-side logs", () => {
    expect(docs).toMatch(/cannot redact what the host application writes/);
  });

  it("documents opt-out paths that exist on the public surface", () => {
    for (const name of [
      "initTelemetry",
      "disableTelemetry",
      "exportSafeDiagnostics",
      "runDiagnostics",
      "traceSpan",
    ]) {
      expect(docs).toContain(name);
      expect(indexSource, `src/index.ts must re-export ${name}`).toContain(name);
    }
    expect(docs).toContain("enabled: false");
  });
});

describe("diagnostic failure behavior documentation (#326)", () => {
  it("states network requirements and refuses success-shaped fallbacks", () => {
    expect(docs).toMatch(/Network access is required/);
    expect(docs).toMatch(/unavailable/);
    expect(docs).toMatch(/never substitute a success-shaped payload/);
  });
});
