// Panel logic: connects to background.js for this inspected tab, receives
// forwarded sorokit-core log records, and renders a timeline + detail view.
//
// Each SDK operation produces two records from withLogging() in
// src/shared/logger.ts: one with context.status === "start", and a matching
// completion record (context.status === "ok" or "error") with the same
// context.operation name. We pair them by (operation, nearest unmatched
// start) to compute a duration, since records don't carry a shared call id.
//
// Stream timeline mode (#340):
// When "Stream timeline" is checked, events that carry streaming context
// (cursor / pagingToken / ledger fields) are rendered with:
//   - Received-order sequence number.
//   - Ledger sequence (when present).
//   - Cursor value (marked MISSING or DUPLICATE when applicable).
//   - Reconnect gap banners between events separated by a reconnect.
//   - A sticky summary bar showing latest cursor, gap count, and
//     out-of-order count.

const events = [];
let selectedSeq = null;
let paused = false;

const timelineEl = document.getElementById("timeline");
const detailsEl = document.getElementById("details");
const countEl = document.getElementById("count");
const filterEl = document.getElementById("filter");
const pauseEl = document.getElementById("pause");
const clearEl = document.getElementById("clear");
const showStreamEl = document.getElementById("show-stream-timeline");
const streamSummaryEl = document.getElementById("stream-summary");

const pendingStarts = new Map(); // operation -> array of { seq, timestamp }

// ─── Stream timeline helpers (mirrors src/streaming/eventTimeline.ts) ─────────

function extractCursor(record) {
  const ctx = record.context ?? {};
  // Check top-level and context fields used by Horizon event shape and
  // sorokit-core log records.
  for (const key of ["pagingToken", "paging_token", "cursor", "id"]) {
    if (typeof ctx[key] === "string" && ctx[key].trim().length > 0)
      return ctx[key].trim();
    if (typeof record[key] === "string" && record[key].trim().length > 0)
      return record[key].trim();
  }
  return null;
}

function extractLedger(record) {
  const ctx = record.context ?? {};
  for (const key of ["ledger", "ledgerSequence", "ledger_sequence"]) {
    const v = ctx[key] ?? record[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    if (typeof v === "string") {
      const n = parseInt(v, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

function isStreamEvent(record) {
  // A record is a stream event when it carries cursor or ledger data, or when
  // its operation name suggests event streaming.
  if (extractCursor(record) !== null) return true;
  if (extractLedger(record) !== null) return true;
  const op = (record.context?.operation ?? record.module ?? "").toLowerCase();
  return op.includes("stream") || op.includes("event") || op.includes("cursor");
}

function isReconnect(record) {
  return (
    record.context?.reconnect === true ||
    record.reconnect === true
  );
}

// ─── Stream timeline state ─────────────────────────────────────────────────────

const streamState = {
  seenCursors: new Set(),
  lastLedger: null,
  lastCursor: null,
  latestCursor: null,
  gapCount: 0,
  outOfOrderCount: 0,
  missingCursorCount: 0,
  duplicateCursorCount: 0,
};

function resetStreamState() {
  streamState.seenCursors.clear();
  streamState.lastLedger = null;
  streamState.lastCursor = null;
  streamState.latestCursor = null;
  streamState.gapCount = 0;
  streamState.outOfOrderCount = 0;
  streamState.missingCursorCount = 0;
  streamState.duplicateCursorCount = 0;
}

// Annotate a stream event record with timeline metadata.
// Returns a plain object added to the event entry.
function annotateStreamEvent(record, receivedSeq) {
  const rawCursor = extractCursor(record);
  const ledger = extractLedger(record);

  let cursorStatus = null; // 'ok' | 'missing' | 'duplicate'
  if (rawCursor === null) {
    cursorStatus = "missing";
    streamState.missingCursorCount++;
  } else if (streamState.seenCursors.has(rawCursor)) {
    cursorStatus = "duplicate";
    streamState.duplicateCursorCount++;
  } else {
    cursorStatus = "ok";
    streamState.seenCursors.add(rawCursor);
    streamState.latestCursor = rawCursor;
  }

  let outOfOrder = false;
  if (ledger !== null && streamState.lastLedger !== null && ledger < streamState.lastLedger) {
    outOfOrder = true;
    streamState.outOfOrderCount++;
  }

  let gap = null;
  if (receivedSeq > 1 && isReconnect(record)) {
    const before = streamState.lastCursor;
    const after = rawCursor;
    let estimatedMissing = null;
    if (before !== null && after !== null) {
      const a = parseInt(before, 10);
      const b = parseInt(after, 10);
      if (Number.isFinite(a) && Number.isFinite(b) && b - a - 1 > 0) {
        estimatedMissing = b - a - 1;
      }
    }
    gap = { lastCursorBefore: before, firstCursorAfter: after, estimatedMissing };
    streamState.gapCount++;
  }

  if (ledger !== null) streamState.lastLedger = ledger;
  if (rawCursor !== null && cursorStatus !== "duplicate") streamState.lastCursor = rawCursor;

  return { receivedSeq, cursor: rawCursor, cursorStatus, ledger, outOfOrder, gap };
}

// ─── Existing panel logic ─────────────────────────────────────────────────────

function pairWithStart(operation, timestamp) {
  const stack = pendingStarts.get(operation);
  if (!stack || stack.length === 0) return null;
  const start = stack.shift();
  return new Date(timestamp).getTime() - new Date(start.timestamp).getTime();
}

function statusOf(record) {
  const status = record.context?.status;
  if (status === "start" || status === "ok" || status === "error") return status;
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

  let durationMs = null;
  if (status === "start") {
    const stack = pendingStarts.get(operation) ?? [];
    stack.push({ seq, timestamp: record.timestamp });
    pendingStarts.set(operation, stack);
  } else {
    durationMs = pairWithStart(operation, record.timestamp);
  }

  // Stream timeline annotation.
  const streamAnnotation = isStreamEvent(record)
    ? annotateStreamEvent(record, events.length + 1)
    : null;

  events.push({ seq, record, status, operation, durationMs, streamAnnotation });
  if (!paused) render();
}

function matchesFilter(event, query) {
  if (!query) return true;
  const haystack = `${event.operation} ${event.record.module} ${event.record.context?.errorCode ?? ""}`.toLowerCase();
  return haystack.includes(query.toLowerCase());
}

// ─── Rendering ────────────────────────────────────────────────────────────────

function renderStreamSummary() {
  if (!showStreamEl.checked) {
    streamSummaryEl.style.display = "none";
    return;
  }
  streamSummaryEl.style.display = "flex";
  const parts = [
    `Latest cursor: ${streamState.latestCursor ?? "—"}`,
    `Gaps: ${streamState.gapCount}`,
    `Out-of-order: ${streamState.outOfOrderCount}`,
    `Missing cursor: ${streamState.missingCursorCount}`,
    `Duplicate cursor: ${streamState.duplicateCursorCount}`,
  ];
  streamSummaryEl.textContent = parts.join("  |  ");
}

function renderGapBanner(gap) {
  const li = document.createElement("li");
  li.className = "stream-gap";
  li.setAttribute("role", "separator");
  li.setAttribute("aria-label", "Stream reconnect gap");
  let text = "⟳ Reconnect gap";
  if (gap.lastCursorBefore) text += ` — cursor before: ${gap.lastCursorBefore}`;
  if (gap.firstCursorAfter) text += ` → after: ${gap.firstCursorAfter}`;
  if (gap.estimatedMissing !== null) text += ` (≈${gap.estimatedMissing} events potentially missed)`;
  li.textContent = text;
  return li;
}

function renderStreamAnnotation(ann) {
  const row = document.createElement("span");
  row.className = "stream-meta";

  const seq = document.createElement("span");
  seq.className = "stream-seq";
  seq.textContent = `#${ann.receivedSeq}`;
  seq.setAttribute("aria-label", `Received sequence ${ann.receivedSeq}`);
  row.appendChild(seq);

  if (ann.ledger !== null) {
    const ledger = document.createElement("span");
    ledger.className = "stream-ledger";
    ledger.textContent = `ledger:${ann.ledger}`;
    ledger.setAttribute("aria-label", `Ledger sequence ${ann.ledger}`);
    row.appendChild(ledger);
  }

  const cursorEl = document.createElement("span");
  cursorEl.setAttribute("aria-label",
    ann.cursorStatus === "missing" ? "Cursor missing" :
    ann.cursorStatus === "duplicate" ? `Duplicate cursor ${ann.cursor}` :
    `Cursor ${ann.cursor}`
  );
  if (ann.cursorStatus === "missing") {
    cursorEl.className = "stream-cursor cursor-missing";
    cursorEl.textContent = "cursor:MISSING";
  } else if (ann.cursorStatus === "duplicate") {
    cursorEl.className = "stream-cursor cursor-duplicate";
    cursorEl.textContent = `cursor:DUP(${ann.cursor})`;
  } else {
    cursorEl.className = "stream-cursor cursor-ok";
    cursorEl.textContent = `cursor:${ann.cursor}`;
  }
  row.appendChild(cursorEl);

  if (ann.outOfOrder) {
    const oo = document.createElement("span");
    oo.className = "stream-out-of-order";
    oo.textContent = "⚠ out-of-order";
    oo.setAttribute("aria-label", "Out of ledger order");
    row.appendChild(oo);
  }

  return row;
}

function render() {
  const query = filterEl.value.trim();
  const streamMode = showStreamEl.checked;
  const visible = events.filter((e) => matchesFilter(e, query));
  countEl.textContent = `${visible.length} event${visible.length === 1 ? "" : "s"}`;

  renderStreamSummary();

  timelineEl.innerHTML = "";
  for (const event of visible) {
    // Inject gap banner before this entry when in stream mode.
    if (streamMode && event.streamAnnotation?.gap) {
      timelineEl.appendChild(renderGapBanner(event.streamAnnotation.gap));
    }

    const li = document.createElement("li");
    li.dataset.seq = String(event.seq);
    if (event.seq === selectedSeq) li.classList.add("selected");

    const badge = document.createElement("span");
    badge.className = `badge ${event.status}`;
    badge.textContent = event.status;
    badge.setAttribute("aria-label", `Status: ${event.status}`);

    const label = document.createElement("span");
    label.textContent = event.operation;

    li.appendChild(badge);
    li.appendChild(label);

    if (event.durationMs !== null) {
      const duration = document.createElement("span");
      duration.className = "duration";
      duration.textContent = `${event.durationMs}ms`;
      li.appendChild(duration);
    }

    // Append stream annotation when in stream mode and event carries stream data.
    if (streamMode && event.streamAnnotation) {
      li.appendChild(renderStreamAnnotation(event.streamAnnotation));
    }

    li.addEventListener("click", () => {
      selectedSeq = event.seq;
      showDetails(event);
      render();
    });

    timelineEl.appendChild(li);
  }
}

function showDetails(event) {
  const { record, durationMs, streamAnnotation } = event;
  const lines = [
    `operation: ${event.operation}`,
    `status:    ${event.status}`,
    `module:    ${record.module}`,
    `level:     ${record.level}`,
    `timestamp: ${record.timestamp}`,
  ];
  if (durationMs !== null) lines.push(`duration:  ${durationMs}ms`);
  if (record.context?.errorCode) lines.push(`errorCode: ${record.context.errorCode}`);
  if (record.context?.errorMessage) lines.push(`errorMessage: ${record.context.errorMessage}`);

  // Stream timeline detail section.
  if (streamAnnotation) {
    lines.push("");
    lines.push("── stream timeline ──");
    lines.push(`receivedSeq:   ${streamAnnotation.receivedSeq}`);
    lines.push(`ledger:        ${streamAnnotation.ledger ?? "—"}`);
    lines.push(`cursor:        ${streamAnnotation.cursor ?? "—"}`);
    lines.push(`cursorStatus:  ${streamAnnotation.cursorStatus}`);
    lines.push(`outOfOrder:    ${streamAnnotation.outOfOrder}`);
    if (streamAnnotation.gap) {
      lines.push("");
      lines.push("── reconnect gap ──");
      lines.push(`lastCursorBefore:  ${streamAnnotation.gap.lastCursorBefore ?? "—"}`);
      lines.push(`firstCursorAfter:  ${streamAnnotation.gap.firstCursorAfter ?? "—"}`);
      lines.push(`estimatedMissing:  ${streamAnnotation.gap.estimatedMissing ?? "unknown"}`);
    }
  }

  lines.push("", "context:", JSON.stringify(record.context ?? {}, null, 2));
  detailsEl.textContent = lines.join("\n");
}

// ─── Event listeners ─────────────────────────────────────────────────────────

filterEl.addEventListener("input", render);
pauseEl.addEventListener("change", () => {
  paused = pauseEl.checked;
});
showStreamEl.addEventListener("change", render);
clearEl.addEventListener("click", () => {
  events.length = 0;
  pendingStarts.clear();
  resetStreamState();
  selectedSeq = null;
  detailsEl.textContent = "Select an event to see full context.";
  render();
});

const port = chrome.runtime.connect({ name: "sorokit-devtools-panel" });
port.postMessage({ type: "init", tabId: chrome.devtools.inspectedWindow.tabId });
port.onMessage.addListener((message) => {
  if (message?.type === "sorokit-devtools-record") {
    handleRecord(message.detail);
  }
});

render();
