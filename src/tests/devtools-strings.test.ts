/**
 * Tests for the devtools extension string resource module (#355).
 *
 * Covers:
 * - t() returns the default English string for every known key.
 * - t() returns a "[missing: <key>]" sentinel for unknown keys.
 * - Interpolation replaces {placeholder} tokens correctly.
 * - setStrings() overrides specific keys and falls back to DEFAULTS for the rest.
 * - getDefaultKeys() returns all DEFAULTS keys.
 * - After setStrings(), missing keys from the locale fall back to DEFAULTS.
 */
import { describe, it, expect, beforeEach } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

// The strings module is plain JS in packages/devtools-extension/strings.js.
// We require() it directly so the test does not need a bundler.
const requireModule = createRequire(import.meta.url);
const stringsPath = path.resolve(
  __dirname,
  "../../packages/devtools-extension/strings.js",
);

function loadFreshStrings() {
  // Clear module cache so each test suite gets a clean state.
  delete requireModule.cache[requireModule.resolve(stringsPath)];
  return requireModule(stringsPath) as {
    t: (key: string, params?: Record<string, string | number>) => string;
    setStrings: (locale: Record<string, string>) => void;
    getActiveStrings: () => Record<string, string>;
    getDefaultKeys: () => string[];
    DEFAULTS: Record<string, string>;
  };
}

describe("devtools strings module — t()", () => {
  let strings: ReturnType<typeof loadFreshStrings>;

  beforeEach(() => {
    strings = loadFreshStrings();
  });

  it("returns the English string for every default key", () => {
    const { t, getDefaultKeys } = strings;
    const missing: string[] = [];
    for (const key of getDefaultKeys()) {
      const result = t(key);
      if (result.startsWith("[missing:")) missing.push(key);
    }
    expect(missing).toHaveLength(0);
  });

  it("returns '[missing: <key>]' for unknown keys", () => {
    const { t } = strings;
    expect(t("completely.unknown.key")).toBe("[missing: completely.unknown.key]");
  });

  it("interpolates {placeholder} tokens", () => {
    const { t } = strings;
    expect(t("toolbar.count.singular", { count: 1 })).toBe("1 event");
    expect(t("toolbar.count.plural", { count: 42 })).toBe("42 events");
  });

  it("returns the Clear button label", () => {
    const { t } = strings;
    expect(t("toolbar.button.clear")).toBe("Clear");
  });

  it("returns the details placeholder", () => {
    const { t } = strings;
    expect(t("details.placeholder")).toContain("Select an event");
  });
});

describe("devtools strings module — setStrings()", () => {
  let strings: ReturnType<typeof loadFreshStrings>;

  beforeEach(() => {
    strings = loadFreshStrings();
  });

  it("overrides specific keys and falls back to DEFAULTS for the rest", () => {
    const { t, setStrings } = strings;

    setStrings({
      "toolbar.button.clear": "Effacer",
    });

    expect(t("toolbar.button.clear")).toBe("Effacer");
    // Unoveridden key falls back to DEFAULTS
    expect(t("details.placeholder")).toContain("Select an event");
  });

  it("throws when called with a non-object", () => {
    const { setStrings } = strings;
    // @ts-expect-error intentional wrong type
    expect(() => setStrings(null)).toThrow();
    // @ts-expect-error intentional wrong type
    expect(() => setStrings("string")).toThrow();
  });

  it("supports replacing all keys with a full locale", () => {
    const { t, setStrings, getDefaultKeys, DEFAULTS } = strings;

    // Build a locale that upper-cases every default value
    const upperLocale: Record<string, string> = {};
    for (const key of getDefaultKeys()) {
      upperLocale[key] = DEFAULTS[key].toUpperCase();
    }
    setStrings(upperLocale);

    expect(t("toolbar.button.clear")).toBe("CLEAR");
    expect(t("details.placeholder")).toBe(
      DEFAULTS["details.placeholder"].toUpperCase(),
    );
  });
});

describe("devtools strings module — getDefaultKeys()", () => {
  it("returns a non-empty array of string keys", () => {
    const { getDefaultKeys } = loadFreshStrings();
    const keys = getDefaultKeys();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => typeof k === "string")).toBe(true);
  });

  it("includes expected UI keys", () => {
    const { getDefaultKeys } = loadFreshStrings();
    const keys = new Set(getDefaultKeys());
    expect(keys.has("toolbar.button.clear")).toBe(true);
    expect(keys.has("details.placeholder")).toBe(true);
    expect(keys.has("badge.ok")).toBe(true);
    expect(keys.has("badge.error")).toBe(true);
    expect(keys.has("toolbar.count.plural")).toBe(true);
  });
});

describe("devtools strings module — locale coverage check", () => {
  it("detects missing resource keys when a partial locale is provided", () => {
    const { setStrings, t, getDefaultKeys } = loadFreshStrings();

    // Simulate a partial locale (translator forgot half the keys)
    setStrings({ "toolbar.button.clear": "Löschen" });

    // All keys that were NOT overridden should still resolve (fallback to DEFAULTS)
    const missingAfterFallback = getDefaultKeys().filter((key) =>
      t(key).startsWith("[missing:"),
    );
    expect(missingAfterFallback).toHaveLength(0);
  });
});
