// Tests for focus management additions in panel.html and panel.js.
// Plain Node.js tests using node:test and node:assert — no browser required.

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

const html = readFileSync(join(__dirname, "panel.html"), "utf8");
const js = readFileSync(join(__dirname, "panel.js"), "utf8");

// panel.html assertions

test("panel.html contains close-detail button", () => {
  assert.ok(html.includes('id="close-detail"'), 'Expected id="close-detail" in panel.html');
});

test("panel.html close button has correct aria-label", () => {
  assert.ok(
    html.includes('aria-label="Close event detail"'),
    'Expected aria-label="Close event detail" on close button'
  );
});

test("panel.html wraps details in a section with aria-label", () => {
  assert.ok(
    html.includes('aria-label="Event detail"'),
    'Expected aria-label="Event detail" on the section wrapper'
  );
});

test("panel.html pre#details has tabindex", () => {
  assert.ok(html.includes('tabindex="0"'), 'Expected tabindex="0" on #details pre element');
});

test("panel.html uses aria-live on the detail section", () => {
  assert.ok(html.includes('aria-live="polite"'), 'Expected aria-live="polite" on the detail section');
});

// panel.js assertions

test("panel.js sets tabindex on li elements", () => {
  assert.ok(
    js.includes("setAttribute") && js.includes("tabindex"),
    'Expected li.setAttribute("tabindex", ...) in panel.js'
  );
});

test("panel.js calls .focus() after showDetails", () => {
  assert.ok(js.includes("detailsEl.focus()"), "Expected detailsEl.focus() call in panel.js");
});

test("panel.js declares lastFocusedItem variable", () => {
  assert.ok(js.includes("lastFocusedItem"), 'Expected lastFocusedItem variable in panel.js');
});

test("panel.js tracks lastFocusedItem before showDetails", () => {
  assert.ok(
    js.includes("lastFocusedItem = li"),
    "Expected lastFocusedItem to be set to the clicked li element"
  );
});

test("panel.js handles Enter/Space keydown on timeline items", () => {
  assert.ok(
    js.includes('"Enter"') && js.includes('" "'),
    'Expected Enter and Space key handling in panel.js keydown listener'
  );
});

test("panel.js shows close button when detail is opened", () => {
  assert.ok(
    js.includes("closeDetailEl.hidden = false"),
    "Expected closeDetailEl.hidden = false in showDetails"
  );
});

test("panel.js hides close button and clears lastFocusedItem in clear handler", () => {
  assert.ok(
    js.includes("closeDetailEl.hidden = true"),
    "Expected close button to be hidden in clear handler"
  );
  assert.ok(
    js.includes("lastFocusedItem = null"),
    "Expected lastFocusedItem to be cleared in clear handler"
  );
});

test("panel.js returns focus to lastFocusedItem on close", () => {
  assert.ok(
    js.includes("lastFocusedItem.focus()"),
    "Expected lastFocusedItem.focus() in close-detail click handler"
  );
});
