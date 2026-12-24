/**
 * offline-queue.test.ts
 *
 * Focused tests for the offline-queue example's exported types and functions.
 * We import directly from the source file — no bundling required because
 * Vitest handles TSX via the project's existing transform config.
 */

import { describe, it, expect } from "vitest";
import {
  isDuplicateSubmissionRisk,
  isTerminalState,
  OfflineTxStateLabel,
  OfflineTxStateDescription,
  type OfflineTxState,
} from "../examples/transaction-dashboard/offline-queue.example";

// All six states defined in the spec
const ALL_STATES: OfflineTxState[] = [
  "prepared",
  "signed",
  "queued",
  "submitted",
  "confirmed",
  "failed",
];

const NON_TERMINAL_STATES: OfflineTxState[] = [
  "prepared",
  "signed",
  "queued",
  "submitted",
];

// Keywords that signal incompleteness — at least one must appear in every
// non-terminal description so users cannot mistake the state for a done payment.
const INCOMPLETENESS_KEYWORDS = [
  "not yet",
  "awaiting",
  "pending",
  "in-flight",
  "held",
];

// ---------------------------------------------------------------------------
// isDuplicateSubmissionRisk
// ---------------------------------------------------------------------------

describe("isDuplicateSubmissionRisk", () => {
  it("returns true for 'submitted'", () => {
    expect(isDuplicateSubmissionRisk("submitted")).toBe(true);
  });

  it("returns true for 'queued'", () => {
    expect(isDuplicateSubmissionRisk("queued")).toBe(true);
  });

  it.each(["prepared", "signed", "confirmed", "failed"] as OfflineTxState[])(
    "returns false for '%s'",
    (state) => {
      expect(isDuplicateSubmissionRisk(state)).toBe(false);
    },
  );
});

// ---------------------------------------------------------------------------
// isTerminalState
// ---------------------------------------------------------------------------

describe("isTerminalState", () => {
  it("returns true for 'confirmed'", () => {
    expect(isTerminalState("confirmed")).toBe(true);
  });

  it("returns true for 'failed'", () => {
    expect(isTerminalState("failed")).toBe(true);
  });

  it.each(["prepared", "signed", "queued", "submitted"] as OfflineTxState[])(
    "returns false for '%s'",
    (state) => {
      expect(isTerminalState(state)).toBe(false);
    },
  );
});

// ---------------------------------------------------------------------------
// OfflineTxStateLabel
// ---------------------------------------------------------------------------

describe("OfflineTxStateLabel", () => {
  it("has an entry for all 6 states", () => {
    for (const state of ALL_STATES) {
      expect(OfflineTxStateLabel).toHaveProperty(state);
      expect(typeof OfflineTxStateLabel[state]).toBe("string");
      expect(OfflineTxStateLabel[state].length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// OfflineTxStateDescription
// ---------------------------------------------------------------------------

describe("OfflineTxStateDescription", () => {
  it("has an entry for all 6 states", () => {
    for (const state of ALL_STATES) {
      expect(OfflineTxStateDescription).toHaveProperty(state);
      expect(typeof OfflineTxStateDescription[state]).toBe("string");
      expect(OfflineTxStateDescription[state].length).toBeGreaterThan(0);
    }
  });

  it("'queued' description does NOT contain the word 'confirmed'", () => {
    expect(OfflineTxStateDescription.queued.toLowerCase()).not.toContain(
      "confirmed",
    );
  });

  it.each(NON_TERMINAL_STATES)(
    "'%s' description signals incompleteness",
    (state) => {
      const desc = OfflineTxStateDescription[state].toLowerCase();
      const hasKeyword = INCOMPLETENESS_KEYWORDS.some((kw) =>
        desc.includes(kw),
      );
      expect(
        hasKeyword,
        `Description for "${state}" must contain one of: ${INCOMPLETENESS_KEYWORDS.join(", ")}.\nActual: "${OfflineTxStateDescription[state]}"`,
      ).toBe(true);
    },
  );
});
