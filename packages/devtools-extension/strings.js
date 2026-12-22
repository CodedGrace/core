/**
 * Localization-ready string resource for the sorokit-core DevTools extension (#355).
 *
 * All user-facing text in the extension is sourced from this module.
 * Keys are stable English identifiers. Values are English strings by default.
 *
 * To add a locale, provide an object with the same keys and import it here,
 * then call `setStrings(myLocale)` before the panel initializes.
 *
 * Fallback behavior:
 * - `t(key)` returns the default English string when the key exists in
 *   DEFAULTS but is absent from the active locale object.
 * - `t(key)` returns `"[missing: <key>]"` when the key is absent from BOTH
 *   the active locale and DEFAULTS. This makes missing keys visible during
 *   development without throwing.
 *
 * Technical identifiers (operation names, error codes, module names) are NOT
 * sourced from this file — they are passed through verbatim from SDK records.
 */

// ─── Default strings (English) ────────────────────────────────────────────────

/** @type {Record<string, string>} */
const DEFAULTS = {
  // Toolbar
  "toolbar.button.clear": "Clear",
  "toolbar.label.pause": "Pause",
  "toolbar.filter.placeholder": "Filter by operation, module, or error code…",
  "toolbar.count.singular": "{count} event",
  "toolbar.count.plural": "{count} events",

  // Timeline item badges
  "badge.start": "start",
  "badge.ok": "ok",
  "badge.error": "error",

  // Detail panel
  "details.placeholder": "Select an event to see full context.",
  "details.field.operation": "operation",
  "details.field.status": "status",
  "details.field.module": "module",
  "details.field.level": "level",
  "details.field.timestamp": "timestamp",
  "details.field.duration": "duration",
  "details.field.errorCode": "errorCode",
  "details.field.errorMessage": "errorMessage",
  "details.field.context": "context",
  "details.field.duration.unit": "ms",

  // Connection / status messages
  "panel.connecting": "Connecting to inspected page…",
  "panel.disconnected": "DevTools panel disconnected.",
  "panel.no_records": "No SDK events captured yet.",
};

// ─── Active locale ────────────────────────────────────────────────────────────

/** @type {Record<string, string>} */
let activeStrings = { ...DEFAULTS };

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Override the active string table with a locale object.
 * Keys missing from `locale` fall back to the DEFAULTS table.
 *
 * @param {Record<string, string>} locale - Locale-specific overrides.
 */
function setStrings(locale) {
  if (!locale || typeof locale !== "object") {
    throw new Error("[sorokit devtools] setStrings() requires a plain object.");
  }
  activeStrings = { ...DEFAULTS, ...locale };
}

/**
 * Translate a key to its current locale string, with optional interpolation.
 *
 * Interpolation: replace `{placeholder}` tokens using the `params` object.
 * Unknown keys return `"[missing: <key>]"` so gaps are visible in development.
 *
 * @param {string} key - Resource key (e.g. "toolbar.button.clear").
 * @param {Record<string, string | number>} [params] - Interpolation values.
 * @returns {string}
 */
function t(key, params) {
  let value = activeStrings[key];
  if (value === undefined) {
    return `[missing: ${key}]`;
  }
  if (params) {
    for (const [name, replacement] of Object.entries(params)) {
      value = value.replaceAll(`{${name}}`, String(replacement));
    }
  }
  return value;
}

/**
 * Return a copy of the full active string table.
 * Useful for testing that all DEFAULTS keys are present in a locale.
 *
 * @returns {Record<string, string>}
 */
function getActiveStrings() {
  return { ...activeStrings };
}

/**
 * Return the set of all known default string keys.
 *
 * @returns {string[]}
 */
function getDefaultKeys() {
  return Object.keys(DEFAULTS);
}

// ─── Exports (CommonJS-compatible for MV3 service workers) ───────────────────
// The extension runs as plain scripts loaded by Chrome — no bundler/module
// system. We attach exports to `globalThis` so panel.js and tests can consume
// them without an import statement.

if (typeof module !== "undefined" && module.exports) {
  // Node.js / test environment
  module.exports = { t, setStrings, getActiveStrings, getDefaultKeys, DEFAULTS };
} else {
  // Browser extension context
  globalThis.SorokitStrings = { t, setStrings, getActiveStrings, getDefaultKeys, DEFAULTS };
}
