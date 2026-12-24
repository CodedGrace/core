/**
 * Redactable diagnostics export panel (#346).
 *
 * Provides a user-visible flow for reviewing, selectively redacting, and
 * exporting a DiagnosticsReport as JSON. Sensitive fields are detected
 * automatically and pre-selected for redaction. The serializer performs a
 * final secret-pattern check before the JSON is handed to the caller.
 */

import React, { useState } from "react";
import type { DiagnosticsReport } from "../../../src/shared/diagnostics";
import { containsSecret } from "./diagnosticsUtils";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RedactableField {
  key: string;
  label: string;
  value: string;
  isSensitive: boolean;
  redacted: boolean;
}

export interface DiagnosticsExportState {
  fields: RedactableField[];
  exportReady: boolean;
  exportJson: string | null;
}

// ─── Pure functions ───────────────────────────────────────────────────────────

/**
 * Flattens a DiagnosticsReport into a flat list of labelled, redactable fields.
 * Any field whose value matches a secret-like pattern is marked isSensitive.
 */
export function extractExportFields(report: DiagnosticsReport): RedactableField[] {
  const makeField = (
    key: string,
    label: string,
    value: string,
  ): RedactableField => ({
    key,
    label,
    value,
    isSensitive: containsSecret(value),
    redacted: false,
  });

  const fields: RedactableField[] = [
    makeField("version", "SDK Version", report.version),
    makeField("timestamp", "Timestamp", report.timestamp),
    makeField("status", "Overall Status", report.status),
  ];

  for (const check of report.checks) {
    fields.push(
      makeField(
        `check.${check.id}`,
        `${check.name} (${check.status})`,
        check.message,
      ),
    );
  }

  fields.push(
    makeField("issues", "Issues", report.issues.join("; ") || "none"),
  );

  return fields;
}

/**
 * Returns a new array where every field with `redacted: true` has its value
 * replaced with "[REDACTED]". Does not mutate the input.
 */
export function applyRedactions(fields: RedactableField[]): RedactableField[] {
  return fields.map((field) =>
    field.redacted ? { ...field, value: "[REDACTED]" } : { ...field },
  );
}

/**
 * Serializes the fields to a JSON string for export.
 *
 * Applies redactions first, then builds a plain object from non-redacted fields
 * only. Throws if the resulting JSON still contains a secret-like pattern.
 */
export function serializeForExport(fields: RedactableField[]): string {
  const redacted = applyRedactions(fields);
  const obj: Record<string, string> = {};
  for (const field of redacted) {
    if (!field.redacted) {
      obj[field.key] = field.value;
    }
  }
  const json = JSON.stringify(obj);
  if (containsSecret(json)) {
    throw new Error(
      "Export aborted: the serialized output still contains a sensitive value. " +
        "Redact the highlighted field(s) before exporting.",
    );
  }
  return json;
}

/**
 * Returns true if at least one field has isSensitive set.
 */
export function hasSensitiveFields(fields: RedactableField[]): boolean {
  return fields.some((f) => f.isSensitive);
}

// ─── Component ────────────────────────────────────────────────────────────────

export interface DiagnosticsExportPanelProps {
  report: DiagnosticsReport;
  onExport?: (json: string) => void;
}

export function DiagnosticsExportPanel({
  report,
  onExport,
}: DiagnosticsExportPanelProps) {
  const [fields, setFields] = useState<RedactableField[]>(() => {
    const extracted = extractExportFields(report);
    // Pre-check sensitive fields for redaction.
    return extracted.map((f) => (f.isSensitive ? { ...f, redacted: true } : f));
  });
  const [exportError, setExportError] = useState<string | null>(null);

  const sensitive = hasSensitiveFields(fields);
  // Export is disabled while any sensitive field is not yet redacted.
  const exportBlocked = fields.some((f) => f.isSensitive && !f.redacted);

  function toggleRedaction(key: string) {
    setFields((prev) =>
      prev.map((f) => (f.key === key ? { ...f, redacted: !f.redacted } : f)),
    );
    setExportError(null);
  }

  function handleExport() {
    setExportError(null);
    try {
      const json = serializeForExport(fields);
      onExport?.(json);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "Export failed.");
    }
  }

  return (
    <div
      style={{
        marginTop: "1rem",
        border: "1px solid #d1d5db",
        borderRadius: 6,
        padding: "0.75rem 1rem",
        background: "#f9fafb",
        fontFamily: "monospace",
        fontSize: 13,
        color: "#374151",
      }}
    >
      {/* Heading */}
      <h3 style={{ margin: "0 0 0.25rem", fontSize: 14, fontWeight: "bold" }}>
        Export Diagnostics
      </h3>
      <p style={{ margin: "0 0 0.75rem", fontSize: 12, color: "#6b7280" }}>
        Review the fields below. Toggle any field to redact it before exporting.
      </p>

      {/* Sensitive notice */}
      {sensitive && (
        <div
          role="alert"
          style={{
            marginBottom: "0.75rem",
            padding: "6px 10px",
            background: "#fef3c7",
            border: "1px solid #fbbf24",
            borderRadius: 4,
            fontSize: 12,
            color: "#92400e",
          }}
        >
          This report contains potentially sensitive fields. They are
          pre-selected for redaction.
        </div>
      )}

      {/* Field list */}
      <div style={{ marginBottom: "0.75rem" }}>
        {fields.map((field) => (
          <div
            key={field.key}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              padding: "4px 0",
              borderBottom: "1px solid #e5e7eb",
              fontSize: 12,
            }}
          >
            <input
              type="checkbox"
              id={`redact-${field.key}`}
              checked={field.redacted}
              onChange={() => toggleRedaction(field.key)}
              aria-label={`Redact ${field.label}`}
              style={{ marginTop: 2, flexShrink: 0 }}
            />
            <label
              htmlFor={`redact-${field.key}`}
              style={{ minWidth: 160, color: "#374151", cursor: "pointer" }}
            >
              {field.label}
              {field.isSensitive && (
                <span
                  style={{
                    marginLeft: 6,
                    fontSize: 11,
                    color: "#b45309",
                    fontWeight: "bold",
                  }}
                >
                  ⚠ Sensitive
                </span>
              )}
            </label>
            <span
              style={{
                flex: 1,
                color: field.redacted ? "#9ca3af" : "#1f2937",
                fontStyle: field.redacted ? "italic" : "normal",
                wordBreak: "break-all",
              }}
            >
              {field.redacted ? "[REDACTED]" : field.value}
            </span>
          </div>
        ))}
      </div>

      {/* Export error */}
      {exportError && (
        <div
          role="alert"
          style={{
            marginBottom: "0.5rem",
            padding: "6px 10px",
            background: "#fee2e2",
            border: "1px solid #f87171",
            borderRadius: 4,
            fontSize: 12,
            color: "#7f1d1d",
          }}
        >
          {exportError}
        </div>
      )}

      {/* Export button */}
      <button
        onClick={handleExport}
        disabled={exportBlocked}
        aria-label="Export redacted diagnostics as JSON"
        style={{
          fontSize: 12,
          padding: "4px 12px",
          background: exportBlocked ? "#e5e7eb" : "#2563eb",
          color: exportBlocked ? "#9ca3af" : "#ffffff",
          border: "1px solid " + (exportBlocked ? "#d1d5db" : "#1d4ed8"),
          borderRadius: 4,
          cursor: exportBlocked ? "not-allowed" : "pointer",
        }}
      >
        Export
      </button>
    </div>
  );
}
