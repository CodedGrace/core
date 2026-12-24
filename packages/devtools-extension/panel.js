// Panel logic: connects to background.js for this inspected tab, receives
// forwarded sorokit-core log records, and renders a keyboard-accessible
// category-filtered timeline + detail view (#336).
//
// Each SDK operation produces two records from withLogging() in
// src/shared/logger.ts: one with context.status === "start", and a matching
// completion record (context.status === "ok" or "error") with the same
// context.operation name. We pair them by (operation, nearest unmatched
// start) to compute a duration, since records don't carry a shared call id.

function classifyCategory(operation, moduleName) {
  const combined = `${operation || ""} ${moduleName || ""}`.toLowerCase();
  if (/(^|[.\s])(soroban|contract)/.test(combined)) return "contract";
  if (/(^|[.\s])(transaction|tx|fee)/.test(combined)) return "transaction";
  if (/(^|[.\s])wallet/.test(combined)) return "wallet";
  if (/(^|[.\s])(network|account|horizon|rpc|client)/.test(combined)) {
    return "network";
  }
  return "other";
}

function initDevtoolsPanel(doc, options) {
  const opts = options || {};
  const events = [];
  let selectedSeq = null;
  let activeCategory = "all";
  let paused = false;

  const timelineEl = doc.getElementById("timeline");
  const detailsEl = doc.getElementById("details");
  const detailsPanelEl = doc.getElementById("details-panel");
  const detailsTitleEl = doc.getElementById("details-title");
  const copyDetailsEl = doc.getElementById("copy-details");
  const countEl = doc.getElementById("count");
  const filterEl = doc.getElementById("filter");
  const pauseEl = doc.getElementById("pause");
  const clearEl = doc.getElementById("clear");
  const skipLinkEl = doc.getElementById("skip-to-timeline");
  const announcerEl = doc.getElementById("sr-announcer");
  const tablistEl = doc.getElementById("category-tabs");
  const tabButtons = tablistEl
    ? Array.from(tablistEl.querySelectorAll('[role="tab"]'))
    : [];

  const pendingStarts = new Map(); // operation -> array of { seq, timestamp }

  function announce(message) {
    if (announcerEl) {
      announcerEl.textContent = message;
    }
  }

  function pairWithStart(operation, timestamp) {
    const stack = pendingStarts.get(operation);
    if (!stack || stack.length === 0) return null;
    const start = stack.shift();
    return new Date(timestamp).getTime() - new Date(start.timestamp).getTime();
  }

  function statusOf(record) {
    const status = record.context?.status;
    if (status === "start" || status === "ok" || status === "error") return status;
    // Fallback for records logged outside withLogging (no explicit status).
    return record.level === "error" ? "error" : "ok";
  }

  function operationOf(record) {
    return (
      (typeof record.context?.operation === "string" && record.context.operation) ||
      record.module ||
      record.message
    );
  }

  function handleRecord(detail) {
    const { seq, record } = detail;
    const status = statusOf(record);
    const operation = operationOf(record);
    const category = classifyCategory(operation, record.module);

    let durationMs = null;
    if (status === "start") {
      const stack = pendingStarts.get(operation) ?? [];
      stack.push({ seq, timestamp: record.timestamp });
      pendingStarts.set(operation, stack);
    } else {
      durationMs = pairWithStart(operation, record.timestamp);
    }

    events.push({ seq, record, status, operation, category, durationMs });
    if (!paused) render();
  }

  function matchesFilter(event, query) {
    if (activeCategory !== "all" && event.category !== activeCategory) {
      return false;
    }
    if (!query) return true;
    const haystack = `${event.operation} ${event.record.module} ${event.category} ${event.record.context?.errorCode ?? ""}`.toLowerCase();
    return haystack.includes(query.toLowerCase());
  }

  function getVisibleEvents() {
    const query = filterEl.value.trim();
    return events.filter((e) => matchesFilter(e, query));
  }

  function showDetails(event) {
    if (!event) {
      if (detailsTitleEl) detailsTitleEl.textContent = "Event details";
      if (copyDetailsEl) copyDetailsEl.disabled = true;
      detailsEl.textContent = "Select an event to see full context.";
      return;
    }
    const { record, durationMs } = event;
    const lines = [
      `operation: ${event.operation}`,
      `category:  ${event.category}`,
      `status:    ${event.status}`,
      `module:    ${record.module}`,
      `level:     ${record.level}`,
      `timestamp: ${record.timestamp}`,
    ];
    if (durationMs !== null) lines.push(`duration:  ${durationMs}ms`);
    if (record.context?.errorCode) lines.push(`errorCode: ${record.context.errorCode}`);
    if (record.context?.errorMessage) lines.push(`errorMessage: ${record.context.errorMessage}`);
    lines.push("", "context:", JSON.stringify(record.context ?? {}, null, 2));
    if (detailsTitleEl) detailsTitleEl.textContent = `Event details: ${event.operation}`;
    if (copyDetailsEl) copyDetailsEl.disabled = false;
    detailsEl.textContent = lines.join("\n");
  }

  function selectEvent(event, focusOptions) {
    const optsFocus = focusOptions || {};
    selectedSeq = event ? event.seq : null;
    showDetails(event);
    render({ restoreTimelineFocusSeq: optsFocus.focusOption ? selectedSeq : null });
    if (optsFocus.focusDetails && detailsEl) {
      detailsEl.focus();
    }
  }

  function setActiveCategory(nextCategory, moveFocus) {
    activeCategory = nextCategory;
    for (const tab of tabButtons) {
      const isSelected = tab.dataset.category === activeCategory;
      tab.setAttribute("aria-selected", String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      if (isSelected && moveFocus) {
        tab.focus();
      }
    }
    const visible = getVisibleEvents();
    if (selectedSeq !== null && !visible.some((e) => e.seq === selectedSeq)) {
      selectedSeq = visible[0] ? visible[0].seq : null;
      showDetails(visible[0] || null);
    }
    render();
    announce(
      `Showing ${activeCategory} category: ${visible.length} event${visible.length === 1 ? "" : "s"}`,
    );
  }

  function focusTimelineOptionByIndex(index, visible, moveFocus) {
    if (!visible.length) return;
    const clamped = Math.max(0, Math.min(visible.length - 1, index));
    const targetEvent = visible[clamped];
    if (!targetEvent) return;
    selectEvent(targetEvent, { focusOption: moveFocus !== false });
  }

  function render(renderOptions) {
    const rOpts = renderOptions || {};
    const activeEl = doc.activeElement;
    const focusedSeqBefore =
      rOpts.restoreTimelineFocusSeq !== undefined
        ? rOpts.restoreTimelineFocusSeq
        : activeEl && timelineEl.contains(activeEl) && activeEl.dataset?.seq
          ? Number(activeEl.dataset.seq)
          : null;

    const visible = getVisibleEvents();
    countEl.textContent = `${visible.length} event${visible.length === 1 ? "" : "s"}`;

    timelineEl.innerHTML = "";
    const activeRowSeq =
      selectedSeq !== null && visible.some((e) => e.seq === selectedSeq)
        ? selectedSeq
        : visible[0]
          ? visible[0].seq
          : null;

    let optionToFocus = null;

    for (const event of visible) {
      const li = doc.createElement("li");
      li.id = `event-opt-${event.seq}`;
      li.dataset.seq = String(event.seq);
      li.setAttribute("role", "option");
      const isSelected = event.seq === selectedSeq;
      li.setAttribute("aria-selected", String(isSelected));
      li.tabIndex = event.seq === activeRowSeq ? 0 : -1;
      if (isSelected) li.classList.add("selected");

      const badge = doc.createElement("span");
      badge.className = `badge ${event.status}`;
      badge.textContent = event.status;

      const label = doc.createElement("span");
      label.textContent = event.operation;

      li.appendChild(badge);
      li.appendChild(label);

      if (event.durationMs !== null) {
        const duration = doc.createElement("span");
        duration.className = "duration";
        duration.textContent = `${event.durationMs}ms`;
        li.appendChild(duration);
      }

      li.addEventListener("click", () => {
        selectEvent(event, { focusOption: true });
      });

      timelineEl.appendChild(li);

      if (focusedSeqBefore !== null && event.seq === focusedSeqBefore) {
        optionToFocus = li;
      }
    }

    if (activeRowSeq !== null) {
      timelineEl.setAttribute("aria-activedescendant", `event-opt-${activeRowSeq}`);
    } else {
      timelineEl.removeAttribute("aria-activedescendant");
    }

    if (optionToFocus) {
      optionToFocus.focus();
    }
  }

  // ── Keyboard navigation: category tabs (roving tabindex) ────────────────────
  if (tablistEl) {
    tablistEl.addEventListener("click", (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[role="tab"]') : null;
      if (target && target.dataset.category) {
        setActiveCategory(target.dataset.category, true);
      }
    });

    tablistEl.addEventListener("keydown", (ev) => {
      if (!tabButtons.length) return;
      const currentIdx = Math.max(
        0,
        tabButtons.findIndex((btn) => btn.dataset.category === activeCategory),
      );
      let nextIdx = null;
      if (ev.key === "ArrowRight") {
        nextIdx = (currentIdx + 1) % tabButtons.length;
      } else if (ev.key === "ArrowLeft") {
        nextIdx = (currentIdx - 1 + tabButtons.length) % tabButtons.length;
      } else if (ev.key === "Home") {
        nextIdx = 0;
      } else if (ev.key === "End") {
        nextIdx = tabButtons.length - 1;
      }
      if (nextIdx !== null) {
        ev.preventDefault();
        const nextTab = tabButtons[nextIdx];
        if (nextTab && nextTab.dataset.category) {
          setActiveCategory(nextTab.dataset.category, true);
        }
      }
    });
  }

  // ── Keyboard navigation: timeline listbox ───────────────────────────────────
  timelineEl.addEventListener("keydown", (ev) => {
    const visible = getVisibleEvents();
    if (!visible.length) return;

    const currentIdx = visible.findIndex((e) => e.seq === selectedSeq);

    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      focusTimelineOptionByIndex(currentIdx < 0 ? 0 : currentIdx + 1, visible, true);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      focusTimelineOptionByIndex(
        currentIdx < 0 ? visible.length - 1 : currentIdx - 1,
        visible,
        true,
      );
    } else if (ev.key === "Home") {
      ev.preventDefault();
      focusTimelineOptionByIndex(0, visible, true);
    } else if (ev.key === "End") {
      ev.preventDefault();
      focusTimelineOptionByIndex(visible.length - 1, visible, true);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const targetEvent = visible[currentIdx >= 0 ? currentIdx : 0];
      if (targetEvent) {
        selectEvent(targetEvent, { focusDetails: true });
      }
    } else if (ev.key === " ") {
      ev.preventDefault();
      const targetEvent = visible[currentIdx >= 0 ? currentIdx : 0];
      if (targetEvent) {
        selectEvent(targetEvent, { focusOption: true });
      }
    }
  });

  // ── Keyboard navigation: details region Escape returns focus to timeline ────
  if (detailsPanelEl) {
    detailsPanelEl.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      const activeOption =
        selectedSeq !== null
          ? timelineEl.querySelector(`li[data-seq="${selectedSeq}"]`)
          : timelineEl.querySelector('li[role="option"]');
      if (activeOption && typeof activeOption.focus === "function") {
        activeOption.focus();
      } else {
        timelineEl.focus();
      }
    });
  }

  // ── Skip link moves focus to active timeline option or listbox ──────────────
  if (skipLinkEl) {
    skipLinkEl.addEventListener("click", (ev) => {
      ev.preventDefault();
      const target =
        timelineEl.querySelector('li[tabindex="0"]') || timelineEl;
      if (target && typeof target.focus === "function") {
        target.focus();
      }
    });
  }

  // ── Copy details button (preserves honest failure feedback) ─────────────────
  if (copyDetailsEl) {
    copyDetailsEl.addEventListener("click", async () => {
      const clipboard = opts.clipboard ?? doc.defaultView?.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        announce("Copy failed: clipboard API unavailable.");
        return;
      }
      try {
        await clipboard.writeText(detailsEl.textContent || "");
        announce("Event details copied to clipboard.");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        announce(`Copy failed: ${msg}`);
      }
    });
  }

  // ── Filter input & global `/` shortcut ──────────────────────────────────────
  filterEl.addEventListener("input", () => render());
  filterEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && filterEl.value.length > 0) {
      ev.preventDefault();
      filterEl.value = "";
      render();
      announce("Filter cleared.");
    }
  });

  doc.addEventListener("keydown", (ev) => {
    if (ev.key !== "/") return;
    const tag = doc.activeElement?.tagName?.toLowerCase();
    if (tag === "input" || tag === "textarea" || doc.activeElement?.isContentEditable) {
      return;
    }
    ev.preventDefault();
    filterEl.focus();
  });

  pauseEl.addEventListener("change", () => {
    paused = pauseEl.checked;
    announce(paused ? "Event capture paused." : "Event capture resumed.");
  });

  clearEl.addEventListener("click", () => {
    events.length = 0;
    pendingStarts.clear();
    selectedSeq = null;
    showDetails(null);
    render();
    announce("Cleared all captured events.");
  });

  if (opts.port && opts.port.onMessage) {
    opts.port.onMessage.addListener((message) => {
      if (message?.type === "sorokit-devtools-record") {
        handleRecord(message.detail);
      }
    });
  }

  render();

  return {
    handleRecord,
    render,
    setActiveCategory,
    getState: () => ({
      activeCategory,
      selectedSeq,
      paused,
      totalEvents: events.length,
      visibleCount: getVisibleEvents().length,
    }),
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { initDevtoolsPanel, classifyCategory };
}

if (
  typeof document !== "undefined" &&
  typeof chrome !== "undefined" &&
  chrome.runtime &&
  typeof chrome.runtime.connect === "function" &&
  chrome.devtools &&
  chrome.devtools.inspectedWindow
) {
  const port = chrome.runtime.connect({ name: "sorokit-devtools-panel" });
  port.postMessage({ type: "init", tabId: chrome.devtools.inspectedWindow.tabId });
  initDevtoolsPanel(document, { port });
}
