// @vitest-environment jsdom
/**
 * Accessibility and keyboard navigation tests for the DevTools extension panel (#336).
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it, expect, vi, beforeEach } from "vitest";

const require = createRequire(import.meta.url);
const panelHtmlPath = path.resolve(
  __dirname,
  "../../packages/devtools-extension/panel.html",
);
const panelCssPath = path.resolve(
  __dirname,
  "../../packages/devtools-extension/panel.css",
);
const { initDevtoolsPanel, classifyCategory } = require(
  "../../packages/devtools-extension/panel.js",
) as {
  initDevtoolsPanel: (
    doc: Document,
    options?: {
      clipboard?: { writeText: (text: string) => Promise<void> };
    },
  ) => {
    handleRecord: (detail: {
      seq: number;
      record: {
        level: string;
        module: string;
        message: string;
        timestamp: string;
        context?: Record<string, unknown>;
      };
    }) => void;
    getState: () => {
      activeCategory: string;
      selectedSeq: number | null;
      paused: boolean;
      totalEvents: number;
      visibleCount: number;
    };
  };
  classifyCategory: (operation: string, moduleName?: string) => string;
};

function mountPanel(clipboard?: { writeText: (text: string) => Promise<void> }) {
  const html = fs.readFileSync(panelHtmlPath, "utf8");
  document.documentElement.innerHTML = html;
  return initDevtoolsPanel(document, clipboard ? { clipboard } : undefined);
}

function keydown(target: EventTarget, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function makeRecord(
  seq: number,
  operation: string,
  moduleName: string,
  status: "start" | "ok" | "error" = "ok",
  extraContext: Record<string, unknown> = {},
) {
  return {
    seq,
    record: {
      level: status === "error" ? "error" : "info",
      module: moduleName,
      message: operation,
      timestamp: `2026-06-01T12:00:0${seq}.000Z`,
      context: {
        operation,
        status,
        ...extraContext,
      },
    },
  };
}

describe("DevTools extension panel keyboard navigation & accessibility (#336)", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = "";
  });

  it("exposes semantic landmarks, logical focusable toolbar controls, and visible :focus-visible styles", () => {
    mountPanel();

    expect(document.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(document.querySelector('[role="tablist"]')).not.toBeNull();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    expect(document.querySelector('[role="region"]')).not.toBeNull();
    expect(document.getElementById("skip-to-timeline")).not.toBeNull();

    // All primary controls are reachable by keyboard.
    const clearBtn = document.getElementById("clear") as HTMLButtonElement;
    const pauseCheckbox = document.getElementById("pause") as HTMLInputElement;
    const filterInput = document.getElementById("filter") as HTMLInputElement;
    const detailsPre = document.getElementById("details") as HTMLElement;

    expect(clearBtn.tabIndex).toBeGreaterThanOrEqual(0);
    expect(pauseCheckbox.tabIndex).toBeGreaterThanOrEqual(0);
    expect(filterInput.tabIndex).toBeGreaterThanOrEqual(0);
    expect(detailsPre.tabIndex).toBe(0);

    // CSS defines explicit :focus-visible styling and forced-colors fallback.
    const css = fs.readFileSync(panelCssPath, "utf8");
    expect(css).toContain(":focus-visible");
    expect(css).toContain("forced-colors: active");
  });

  it("navigates category tabs via ArrowRight/ArrowLeft/Home/End and filters network, transaction, and contract events", () => {
    const panel = mountPanel();
    panel.handleRecord(makeRecord(1, "account.get", "account"));
    panel.handleRecord(makeRecord(2, "transaction.submit", "transaction"));
    panel.handleRecord(makeRecord(3, "soroban.simulate", "soroban"));
    panel.handleRecord(makeRecord(4, "wallet.connect", "wallet"));

    const tablist = document.getElementById("category-tabs")!;
    expect(panel.getState().visibleCount).toBe(4);

    // ArrowRight: All -> Network
    keydown(tablist, "ArrowRight");
    expect(panel.getState().activeCategory).toBe("network");
    expect(panel.getState().visibleCount).toBe(1);
    expect((document.activeElement as HTMLElement)?.dataset.category).toBe("network");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");

    // ArrowRight: Network -> Transaction
    keydown(tablist, "ArrowRight");
    expect(panel.getState().activeCategory).toBe("transaction");
    expect(panel.getState().visibleCount).toBe(1);

    // ArrowRight: Transaction -> Contract
    keydown(tablist, "ArrowRight");
    expect(panel.getState().activeCategory).toBe("contract");
    expect(panel.getState().visibleCount).toBe(1);

    // Home returns to All
    keydown(tablist, "Home");
    expect(panel.getState().activeCategory).toBe("all");
    expect(panel.getState().visibleCount).toBe(4);

    // End jumps to Wallet
    keydown(tablist, "End");
    expect(panel.getState().activeCategory).toBe("wallet");
    expect(panel.getState().visibleCount).toBe(1);

    // ArrowLeft moves back to Contract
    keydown(tablist, "ArrowLeft");
    expect(panel.getState().activeCategory).toBe("contract");
  });

  it("navigates the timeline listbox with ArrowDown/ArrowUp/Home/End/Enter and restores focus on Escape", () => {
    const panel = mountPanel();
    panel.handleRecord(makeRecord(1, "account.get", "account", "ok"));
    panel.handleRecord(
      makeRecord(2, "soroban.simulate", "soroban", "error", {
        errorCode: "SOROBAN_SIMULATION_FAILED",
        errorMessage: "HostError: trap",
      }),
    );
    panel.handleRecord(makeRecord(3, "transaction.submit", "transaction", "ok"));

    const timeline = document.getElementById("timeline")!;
    const details = document.getElementById("details")!;

    timeline.focus();
    keydown(timeline, "ArrowDown");
    expect(panel.getState().selectedSeq).toBe(1);
    expect((document.activeElement as HTMLElement)?.dataset.seq).toBe("1");

    // Move down to error event #2 and verify honest error details render.
    keydown(timeline, "ArrowDown");
    expect(panel.getState().selectedSeq).toBe(2);
    expect((document.activeElement as HTMLElement)?.dataset.seq).toBe("2");
    expect(details.textContent).toContain("SOROBAN_SIMULATION_FAILED");
    expect(details.textContent).toContain("HostError: trap");

    // Press Enter to move focus into the details pane for keyboard scrolling.
    keydown(timeline, "Enter");
    expect(document.activeElement).toBe(details);

    // Press Escape inside details to return focus predictably to event #2 in the timeline.
    keydown(details, "Escape");
    expect((document.activeElement as HTMLElement)?.dataset.seq).toBe("2");

    // End jumps to last item; Home jumps to first item.
    keydown(timeline, "End");
    expect(panel.getState().selectedSeq).toBe(3);
    keydown(timeline, "Home");
    expect(panel.getState().selectedSeq).toBe(1);
  });

  it("preserves keyboard focus on the focused timeline option when new events arrive", () => {
    const panel = mountPanel();
    panel.handleRecord(makeRecord(1, "account.get", "account"));
    panel.handleRecord(makeRecord(2, "transaction.submit", "transaction"));

    const timeline = document.getElementById("timeline")!;
    keydown(timeline, "ArrowDown");
    expect((document.activeElement as HTMLElement)?.dataset.seq).toBe("1");

    // Incoming live record must not drop keyboard focus from option #1.
    panel.handleRecord(makeRecord(3, "soroban.read", "soroban"));
    expect((document.activeElement as HTMLElement)?.dataset.seq).toBe("1");
  });

  it("supports `/` filter focus shortcut, `Escape` filter clear, and honest clipboard failure handling", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
    const panel = mountPanel({ writeText });
    panel.handleRecord(makeRecord(1, "soroban.read", "soroban"));

    const filterInput = document.getElementById("filter") as HTMLInputElement;
    const announcer = document.getElementById("sr-announcer")!;
    const timeline = document.getElementById("timeline")!;
    const copyBtn = document.getElementById("copy-details") as HTMLButtonElement;

    // `/` outside input focuses filter
    keydown(document.body, "/");
    expect(document.activeElement).toBe(filterInput);

    // Typing and pressing Escape clears the filter
    filterInput.value = "soroban";
    filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    keydown(filterInput, "Escape");
    expect(filterInput.value).toBe("");
    expect(announcer.textContent).toContain("Filter cleared");

    // Select an event and trigger copy failure -> surfaces honest error in live region
    keydown(timeline, "ArrowDown");
    expect(copyBtn.disabled).toBe(false);
    copyBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(announcer.textContent).toContain("Copy failed: permission denied");
  });

  it("handles keyboard navigation safely on an empty timeline without throwing (boundary case)", () => {
    mountPanel();
    const timeline = document.getElementById("timeline")!;
    const details = document.getElementById("details")!;

    expect(() => {
      keydown(timeline, "ArrowDown");
      keydown(timeline, "ArrowUp");
      keydown(timeline, "Home");
      keydown(timeline, "End");
      keydown(timeline, "Enter");
      keydown(details, "Escape");
    }).not.toThrow();

    expect(document.activeElement).toBe(timeline);
    expect(classifyCategory("custom.op", "other")).toBe("other");
  });
});
