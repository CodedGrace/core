// Panel logic: connects to background.js for this inspected tab, receives
// forwarded sorokit-core log records, and renders a timeline + detail view.
//
// Each SDK operation produces two records from withLogging() in
// src/shared/logger.ts: one with context.status === "start", and a matching
// completion record (context.status === "ok" or "error") with the same
// context.operation name. We pair them by (operation, nearest unmatched
// start) to compute a duration, since records don't carry a shared call id.
//
// Simulation events (operation name contains "simulat") get a structured
// detail pane that breaks the result into Status / Diagnostics /
// Resource Estimates / Required Action sections. All other events use
// the existing raw-context pre element.

const events = [];
let selectedSeq = null;
let paused = false;

const timelineEl = document.getElementById("timeline");
const detailsEl = document.getElementById("details");
const detailsPaneEl = document.getElementById("details-pane");
const simulationDetailEl = document.getElementById("simulation-detail");
const countEl = document.getElementById("count");
const filterEl = document.getElementById("filter");
const pauseEl = document.getElementById("pause");
const clearEl = document.getElementById("clear");

// Simulation detail sub-elements
const simStatusBody = document.getElementById("sim-status-body");
const simDiagnosticsBody = document.getElementById("sim-diagnostics-body");
const simResourcesBody = document.getElementById("sim-resources-body");
const simActionBody = document.getElementById("sim-action-body");
const simRawPre = document.getElementById("sim-raw-pre");

const pendingStarts = new Map(); // operation -> array of { seq, timestamp }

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

function isSimulationEvent(event) {
  const op = (event.operation || "").toLowerCase();
  return op.includes("simulat");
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

  events.push({ seq, record, status, operation, durationMs });
  if (!paused) render();
}

function matchesFilter(event, query) {
  if (!query) return true;
  const haystack = `${event.operation} ${event.record.module} ${event.record.context?.errorCode ?? ""}`.toLowerCase();
  return haystack.includes(query.toLowerCase());
}

function render() {
  const query = filterEl.value.trim();
  const visible = events.filter((e) => matchesFilter(e, query));
  countEl.textContent = `${visible.length} event${visible.length === 1 ? "" : "s"}`;

  timelineEl.innerHTML = "";
  for (const event of visible) {
    const li = document.createElement("li");
    li.dataset.seq = String(event.seq);
    li.setAttribute("tabindex", "0");
    li.setAttribute("role", "listitem");
    if (event.seq === selectedSeq) {
      li.classList.add("selected");
      li.setAttribute("aria-selected", "true");
    } else {
      li.setAttribute("aria-selected", "false");
    }

    const badge = document.createElement("span");
    badge.className = `badge ${event.status}`;
    badge.textContent = event.status;
    badge.setAttribute("aria-label", `status: ${event.status}`);

    const label = document.createElement("span");
    label.textContent = event.operation;

    li.appendChild(badge);
    li.appendChild(label);

    if (isSimulationEvent(event)) {
      const tag = document.createElement("span");
      tag.className = "sim-tag";
      tag.textContent = "sim";
      tag.setAttribute("aria-label", "simulation event");
      li.appendChild(tag);
    }

    if (event.durationMs !== null) {
      const duration = document.createElement("span");
      duration.className = "duration";
      duration.textContent = `${event.durationMs}ms`;
      li.appendChild(duration);
    }

    const selectEvent = () => {
      selectedSeq = event.seq;
      showDetails(event);
      render();
    };

    li.addEventListener("click", selectEvent);
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectEvent();
      }
    });

    timelineEl.appendChild(li);
  }
}

// ── Simulation structured detail ─────────────────────────────────────────────

function esc(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderSimulationDetail(event) {
  const ctx = event.record.context ?? {};
  const simResult = ctx.result ?? ctx.simulationResult ?? ctx.data ?? {};
  const status = event.status;

  // ── Status section ────────────────────────────────────────────────────────
  const succeeded = simResult.success === true;
  const statusClass = status === "error" ? "sim-status-error"
    : (simResult.success === false ? "sim-status-error"
    : (simResult.warning ? "sim-status-warning" : "sim-status-ok"));
  const statusText = status === "error"
    ? "Simulation failed (RPC/network error)"
    : (simResult.success === false
      ? "Simulation returned a contract error"
      : (simResult.warning ? "Simulation succeeded with warnings" : "Simulation succeeded"));

  simStatusBody.innerHTML = `<span class="${statusClass}">${esc(statusText)}</span>`;
  if (simResult.fee !== undefined) {
    simStatusBody.innerHTML += `<br><span style="color:#555;font-size:11px;">Estimated fee: <code>${esc(simResult.fee)}</code> stroops (pre-flight estimate only)</span>`;
  }

  // ── Diagnostics section ───────────────────────────────────────────────────
  const diagLines = [];
  if (simResult.error) {
    diagLines.push({ text: simResult.error, cls: "error" });
  }
  if (ctx.errorCode) {
    diagLines.push({ text: `Error code: ${ctx.errorCode}`, cls: "error" });
  }
  if (ctx.errorMessage && ctx.errorMessage !== simResult.error) {
    diagLines.push({ text: ctx.errorMessage, cls: "error" });
  }
  if (simResult.warning) {
    diagLines.push({ text: simResult.warning, cls: "warn" });
  }
  if (simResult.resourceUsage?.warning) {
    diagLines.push({ text: simResult.resourceUsage.warning, cls: "warn" });
  }
  if (simResult.resourceUsage?.error) {
    diagLines.push({ text: simResult.resourceUsage.error, cls: "error" });
  }
  if (simResult.resourceUsage?.missingFields?.length) {
    diagLines.push({
      text: `Missing resource fields: ${simResult.resourceUsage.missingFields.join(", ")}`,
      cls: "warn",
    });
  }

  if (diagLines.length === 0) {
    simDiagnosticsBody.innerHTML = `<span class="sim-diag-message" style="color:#888">No diagnostics.</span>`;
  } else {
    simDiagnosticsBody.innerHTML = diagLines
      .map((d) => `<div class="sim-diag-message ${d.cls}">${esc(d.text)}</div>`)
      .join("");
  }

  // ── Resource estimates section ────────────────────────────────────────────
  const ru = simResult.resourceUsage;
  const fb = simResult.feeBreakdown;
  const rows = [];

  if (ru) {
    if (ru.instructions !== undefined) rows.push(["CPU instructions", ru.instructions]);
    if (ru.readBytes !== undefined) rows.push(["Read bytes", ru.readBytes]);
    if (ru.writeBytes !== undefined) rows.push(["Write bytes", ru.writeBytes]);
    if (ru.readLedgerEntries !== undefined) rows.push(["Read ledger entries", ru.readLedgerEntries]);
    if (ru.writeLedgerEntries !== undefined) rows.push(["Write ledger entries", ru.writeLedgerEntries]);
  }
  if (fb) {
    if (fb.minResourceFee !== undefined) rows.push(["Min resource fee (stroops)", fb.minResourceFee]);
    if (fb.refundableFee !== undefined) rows.push(["Refundable fee (stroops)", fb.refundableFee]);
    if (fb.nonRefundableFee !== undefined) rows.push(["Non-refundable fee (stroops)", fb.nonRefundableFee]);
    if (fb.total !== undefined) rows.push(["Fee total (stroops)", fb.total]);
  }

  if (rows.length === 0) {
    simResourcesBody.innerHTML = `<span style="color:#888;font-size:11px;">No resource data in this record.</span>`;
  } else {
    const trs = rows.map(([label, val]) =>
      `<tr><td>${esc(label)}</td><td>${esc(String(val))}</td></tr>`
    ).join("");
    simResourcesBody.innerHTML = `<table class="sim-resource-table"><tbody>${trs}</tbody></table>`;
  }

  // ── Required action section ───────────────────────────────────────────────
  const actions = [];
  if (status === "error" || simResult.success === false) {
    const errText = ctx.errorMessage || simResult.error || "";
    if (/xdr|malformed/i.test(errText)) {
      actions.push({ text: "Transaction XDR is malformed — check argument encoding before retrying.", cls: "error" });
    } else if (/timeout/i.test(errText)) {
      actions.push({ text: "RPC request timed out — verify the endpoint is reachable and retry.", cls: "" });
    } else if (/network|connect/i.test(errText)) {
      actions.push({ text: "Network connectivity issue — check your RPC endpoint URL and network access.", cls: "" });
    } else if (simResult.success === false) {
      actions.push({ text: "Contract returned an error — inspect the diagnostics above and fix the call arguments or contract state before retrying.", cls: "error" });
    } else {
      actions.push({ text: "Simulation failed — inspect the diagnostics above. Do not submit this transaction.", cls: "error" });
    }
  } else if (simResult.warning || (simResult.resourceUsage?.missingFields?.length)) {
    actions.push({ text: "Simulation succeeded but resource data is incomplete — fee estimates may be inaccurate. Proceed with caution.", cls: "" });
  } else if (succeeded) {
    actions.push({ text: "Simulation succeeded. The fee shown is a pre-flight estimate. Actual fees are determined at submission.", cls: "" });
  }

  if (actions.length === 0) {
    simActionBody.innerHTML = `<span style="color:#888;font-size:11px;">No action required.</span>`;
  } else {
    simActionBody.innerHTML = actions
      .map((a) => `<div class="sim-action-item ${a.cls}">${esc(a.text)}</div>`)
      .join("");
  }

  // ── Raw context ───────────────────────────────────────────────────────────
  simRawPre.textContent = JSON.stringify(ctx, null, 2);
}

// ── Generic detail renderer ──────────────────────────────────────────────────

function showDetails(event) {
  if (isSimulationEvent(event) && event.status !== "start") {
    detailsEl.hidden = true;
    simulationDetailEl.hidden = false;
    renderSimulationDetail(event);
    return;
  }

  simulationDetailEl.hidden = true;
  detailsEl.hidden = false;

  const { record, durationMs } = event;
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
  lines.push("", "context:", JSON.stringify(record.context ?? {}, null, 2));
  detailsEl.textContent = lines.join("\n");
}

filterEl.addEventListener("input", render);
pauseEl.addEventListener("change", () => {
  paused = pauseEl.checked;
});
clearEl.addEventListener("click", () => {
  events.length = 0;
  pendingStarts.clear();
  selectedSeq = null;
  simulationDetailEl.hidden = true;
  detailsEl.hidden = false;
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
