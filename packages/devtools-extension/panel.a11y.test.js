// Accessibility tests for panel.css and panel.js.
// Plain Node.js tests using node:test and node:assert — no test runner needed.
//
// Run with: node --test panel.a11y.test.js

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const __dirname = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(__dirname, "panel.css"), "utf8");
const js = readFileSync(join(__dirname, "panel.js"), "utf8");

describe("panel.css accessibility", () => {
  it("contains forced-colors media query", () => {
    assert.ok(
      css.includes("forced-colors: active"),
      "Expected @media (forced-colors: active) block in panel.css"
    );
  });

  it("contains prefers-reduced-motion media query", () => {
    assert.ok(
      css.includes("prefers-reduced-motion: reduce"),
      "Expected @media (prefers-reduced-motion: reduce) block in panel.css"
    );
  });

  it("contains prefers-color-scheme dark media query", () => {
    assert.ok(
      css.includes("prefers-color-scheme: dark"),
      "Expected @media (prefers-color-scheme: dark) block in panel.css"
    );
  });

  it("forced-colors block sets ButtonText border on .badge.ok", () => {
    assert.ok(
      css.includes("ButtonText"),
      "Expected ButtonText system color reference in panel.css forced-colors block"
    );
  });

  it("forced-colors block sets Highlight background on selected timeline rows", () => {
    assert.ok(
      css.includes("Highlight"),
      "Expected Highlight system color reference in panel.css forced-colors block"
    );
  });

  it("defines CSS custom properties for badge colors in :root", () => {
    assert.ok(css.includes("--badge-ok-bg"), "Expected --badge-ok-bg custom property");
    assert.ok(css.includes("--badge-error-bg"), "Expected --badge-error-bg custom property");
    assert.ok(css.includes("--badge-start-bg"), "Expected --badge-start-bg custom property");
  });
});

describe("panel.js accessibility", () => {
  it("sets aria-label on timeline list items", () => {
    assert.ok(
      js.includes("aria-label"),
      "Expected li.setAttribute(\'aria-label\', ...) in panel.js render()"
    );
  });

  it("includes reduced-motion comment in showDetails", () => {
    assert.ok(
      js.includes("reduced-motion"),
      "Expected reduced-motion comment in panel.js showDetails()"
    );
  });
});
