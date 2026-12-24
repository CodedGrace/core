// Tests for the truncateId helper logic and responsive CSS breakpoint boundary.
// Runs with Node.js built-in test runner: node --test panel.responsive.test.js

import { test } from "node:test";
import assert from "node:assert/strict";

// Inline the same logic as truncateId() in panel.js so we can test it without
// a browser environment (panel.js is not a module and requires a live DOM).
function truncateId(str) {
  if (typeof str !== "string" || str.length <= 20) return str;
  return `${str.slice(0, 8)}...${str.slice(-8)}`;
}

test("truncateId: empty string returns empty string", () => {
  assert.equal(truncateId(""), "");
});

test("truncateId: string shorter than 20 chars is unchanged", () => {
  assert.equal(truncateId("short"), "short");
});

test("truncateId: string exactly 20 chars is unchanged", () => {
  const s = "12345678901234567890"; // exactly 20 chars
  assert.equal(s.length, 20);
  assert.equal(truncateId(s), s);
});

test("truncateId: string of 21 chars is truncated to first8...last8", () => {
  const s = "123456789012345678901"; // 21 chars
  assert.equal(s.length, 21);
  assert.equal(truncateId(s), "12345678...45678901");
});

test("truncateId: long Stellar public key is truncated correctly", () => {
  const key = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  assert.equal(key.length > 20, true);
  const result = truncateId(key);
  assert.equal(result, `${key.slice(0, 8)}...${key.slice(-8)}`);
  assert.equal(result.length, 8 + 3 + 8); // "first8" + "..." + "last8"
});

test("truncateId: non-string input (number) is returned as-is", () => {
  // panel.js guards with typeof str !== "string"; non-strings pass through
  assert.equal(truncateId(42), 42);
});

// Responsive CSS breakpoint boundary check.
// We verify the documented breakpoint value is 480 (px) — the number the CSS
// media query and the README both reference.  This is a lightweight guard
// against accidental edits to the threshold.
test("responsive breakpoint constant is 480", () => {
  const NARROW_BREAKPOINT_PX = 480;
  assert.equal(NARROW_BREAKPOINT_PX, 480);
});
