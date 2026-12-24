// Panel logic: connects to background.js for this inspected tab, receives
// forwarded sorokit-core log records, and renders a keyboard-accessible
// category-filtered timeline + detail view (#336).
//
// Features:
//   - Category tabs (All / Network / Transaction / Contract / Wallet) (#336)
//   - Stream timeline mode: cursor ordering, gap banners, duplicate detection (#340)
//   - RPC error grouping: actionable category buckets (#339)
//   - Endpoint health indicator (#337)
//   - Simulation structured detail panel (#338)
//   - Localization-ready strings via strings.js (#355)
//
// User-facing text is sourced from strings.js (SorokitStrings) when available.

// ─── Category classification ───────────────────────────────────────────────────

function classifyCategory(operation, moduleName) {
  const combined = `${operation || ""} ${moduleName || ""}`.toLowerCase();
  if (/(^|[.\s])(soroban|contract)/.test(combined)) return "contract";
  if (/(^|[.\s])(transaction|tx|fee)/.test(combined)) return "transaction";
  if (/(^|[.\s])wallet/.test(combined)) return "wallet";
  if (/(^|[.\s])(network|account|horizon|rpc|client)/.test(combined)) return "network";
  return "other";
}

// ─── Stream timeline helpers (#340) ───────────────────────────────────────────

function extractCursor(record) {
  const ctx = record.context ?? {};
  for (const key of ["pagingToken", "paging_token", "cursor", "id"]) {
    if (typeof ctx[key] === "string" && ctx[key].trim().length > 0) return ctx[key].trim();
    if (typeof record[key] === "string" && record[key].trim().length > 0) return record[key].trim();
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
  if (extractCursor(record) !== null) return true;
  if (extractLedger(record) !== null) return true;
  const op = (record.context?.operation ?? record.module ?? "").toLowerCase();
  return op.includes("stream") || op.includes("event") || op.includes("cursor");
}

function isReconnect(record) {
  return record.context?.reconnect === true || record.reconnect === true;
}

function isSimulationEvent(event) {
  return (event.operation || "").toLowerCase().includes("simulat");
}

// ─── RPC error grouping (#339) ────────────────────────────────────────────────

const RETRY_CODES = new Set([
  "NETWORK_ERROR", "SERVICE_UNAVAILABLE", "OPERATION_TIMEOUT", "RATE_LIMITED",
  "TX_SUBMIT_FAILED", "TX_SIMULATE_FAILED", "ACCOUNT_FETCH_FAILED", "TX_FETCH_FAILED",
]);
const RECONFIGURE_CODES = new Set([
  "INVALID_NETWORK", "INVALID_CONFIG", "MAINNET_SAFETY_LIMIT",
]);
const CONTRACT_CODES = new Set([
  "CONTRACT_INVOKE_FAILED", "CONTRACT_READ_FAILED", "CONTRACT_PREPARE_FAILED",
  "CONTRACT_SIMULATE_FAILED", "SOROBAN_SIMULATION_FAILED", "INSUFFICIENT_FEE",
  "INVALID_AUTH", "RESOURCE_LIMIT_EXCEEDED", "XDR_INVALID",
]);
const WALLET_CODES = new Set([
  "WALLET_NOT_FOUND", "WALLET_NOT_CONNECTED", "WALLET_CONNECT_FAILED",
  "WALLET_SIGN_REJECTED", "WALLET_SIGN_FAILED", "WALLET_BROWSER_ONLY",
]);
const VALIDATION_CODES = new Set([
  "INVALID_ADDRESS", "INVALID_TRANSACTION", "TX_BUILD_FAILED", "TX_SEQUENCE_CONFLICT",
  "ROUTER_INVALID_PATH", "ROUTER_INSUFFICIENT_LIQUIDITY", "ROUTER_SLIPPAGE_EXCEEDED",
  "ROUTER_SWAP_FAILED", "VALIDATION",
]);

const CATEGORY_META = {
  retry:              { label: "Retry",                   nextAction: "Transient error — wait and retry. Check your connection if it persists." },
  reconfigure:        { label: "Reconfigure",             nextAction: "Configuration problem — verify your RPC endpoint, network passphrase, or SDK client options." },
  "inspect-contract": { label: "Inspect contract",        nextAction: "Contract execution or simulation failed — review the contract address, arguments, auth entries, and resource limits." },
  "wallet-action":    { label: "Wallet action required",  nextAction: "The wallet rejected or failed to respond — ensure the extension is installed, unlocked, and the user approved the prompt." },
  validation:         { label: "Fix input",               nextAction: "Invalid request data — check the transaction XDR, address format, and other parameters." },
  unknown:            { label: "Unknown",                 nextAction: "Could not categorise automatically — expand each entry for the full error code and message." },
};

const CATEGORY_ORDER = ["retry", "reconfigure", "inspect-contract", "wallet-action", "validation", "unknown"];

function classifyErrorCode(code) {
  if (RETRY_CODES.has(code)) return "retry";
  if (RECONFIGURE_CODES.has(code)) return "reconfigure";
  if (CONTRACT_CODES.has(code)) return "inspect-contract";
  if (WALLET_CODES.has(code)) return "wallet-action";
  if (VALIDATION_CODES.has(code)) return "validation";
  if (code && code.startsWith("WALLET_")) return "wallet-action";
  if (code && (code.startsWith("CONTRACT_") || code.startsWith("SOROBAN_"))) return "inspect-contract";
  if (code && (code.startsWith("TX_") || code.startsWith("ROUTER_"))) return "validation";
  return "unknown";
}

function groupErrors(errorEvents) {
  const buckets = {};
  for (const cat of CATEGORY_ORDER) buckets[cat] = [];
  for (const ev of errorEvents) {
    const code = ev.record.context?.errorCode ?? "";
    const cat = classifyErrorCode(code);
    buckets[cat].push(ev);
  }
  return buckets;
}

// ─── Endpoint health indicator (#337) ─────────────────────────────────────────

const EndpointHealth = { HEALTHY: "healthy", DEGRADED: "degraded", DOWN: "down", UNKNOWN: "unknown" };
const HEALTH_LABEL = { healthy: "Healthy", degraded: "Degraded", down: "Down", unknown: "Unknown" };
const HEALTH_DESC  = {
  healthy:  "RPC endpoint is responding normally.",
  degraded: "RPC endpoint is responding slowly or returning partial errors.",
  down:     "RPC endpoint is not reachable.",
  unknown:  "Endpoint health has not been confirmed yet.",
};

function escHealth(str) {
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function truncateHealth(str, max) {
  if (!str || str.length <= max) return str ?? "";
  return str.slice(0, max) + "\u2026";
}

function esc(str) {
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ─── Main panel factory ────────────────────────────────────────────────────────

function initDevtoolsPanel(doc, options) {
  const opts = options || {};
  const events = [];
  let selectedSeq = null;
  let activeCategory = "all";
  let paused = false;

  // Stream state
  const streamState = {
    seenCursors: new Set(), lastLedger: null, lastCursor: null, latestCursor: null,
    gapCount: 0, outOfOrderCount: 0, missingCursorCount: 0, duplicateCursorCount: 0,
  };

  // Health state
  let healthState = {
    network: "unknown", endpointUrl: "", endpointHealth: EndpointHealth.UNKNOWN,
    lastChecked: null, lastError: null,
  };

  // DOM refs
  const timelineEl       = doc.getElementById("timeline");
  const detailsEl        = doc.getElementById("details");
  const detailsPanelEl   = doc.getElementById("details-panel");
  const detailsPaneEl    = doc.getElementById("details-pane");
  const simulationDetailEl = doc.getElementById("simulation-detail");
  const detailsTitleEl   = doc.getElementById("details-title");
  const copyDetailsEl    = doc.getElementById("copy-details");
  const countEl          = doc.getElementById("count");
  const filterEl         = doc.getElementById("filter");
  const pauseEl          = doc.getElementById("pause");
  const clearEl          = doc.getElementById("clear");
  const closeDetailEl    = doc.getElementById("close-detail");
  const showStreamEl     = doc.getElementById("show-stream-timeline");
  const streamSummaryEl  = doc.getElementById("stream-summary");
  const showErrorGroupsEl = doc.getElementById("show-error-groups");
  const errorGroupsEl    = doc.getElementById("error-groups");
  const healthContainer  = doc.getElementById("health-container");
  const skipLinkEl       = doc.getElementById("skip-to-timeline");
  const announcerEl      = doc.getElementById("sr-announcer");
  const tablistEl        = doc.getElementById("category-tabs");
  const tabButtons       = tablistEl ? Array.from(tablistEl.querySelectorAll('[role="tab"]')) : [];

  // Sim detail DOM refs
  const simStatusBody      = doc.getElementById("sim-status-body");
  const simDiagnosticsBody = doc.getElementById("sim-diagnostics-body");
  const simResourcesBody   = doc.getElementById("sim-resources-body");
  const simActionBody      = doc.getElementById("sim-action-body");
  const simRawPre          = doc.getElementById("sim-raw-pre");

  // Localization
  const t = (typeof SorokitStrings !== "undefined" && SorokitStrings.t)
    ? SorokitStrings.t.bind(SorokitStrings)
    : (key, fallback) => fallback ?? key;

  // Apply localized pause label if available
  const pauseLabelEl = pauseEl && pauseEl.closest("label");
  if (pauseLabelEl) {
    const pauseCheckbox = pauseLabelEl.querySelector("input");
    pauseLabelEl.textContent = "";
    if (pauseCheckbox) pauseLabelEl.appendChild(pauseCheckbox);
    pauseLabelEl.appendChild(doc.createTextNode(` ${t("toolbar.label.pause", "Pause")}`));
  }

  const pendingStarts = new Map();

  // ── Utilities ────────────────────────────────────────────────────────────────

  function announce(message) {
    if (announcerEl) announcerEl.textContent = message;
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
    return record.level === "error" ? "error" : "ok";
  }

  function operationOf(record) {
    return (
      (typeof record.context?.operation === "string" && record.context.operation) ||
      record.module ||
      record.message
    );
  }

  // ── Stream annotation ─────────────────────────────────────────────────────────

  function annotateStreamEvent(record, receivedSeq) {
    const rawCursor = extractCursor(record);
    const ledger    = extractLedger(record);
    let cursorStatus = null;
    if (rawCursor === null) {
      cursorStatus = "missing"; streamState.missingCursorCount++;
    } else if (streamState.seenCursors.has(rawCursor)) {
      cursorStatus = "duplicate"; streamState.duplicateCursorCount++;
    } else {
      cursorStatus = "ok";
      streamState.seenCursors.add(rawCursor);
      streamState.latestCursor = rawCursor;
    }
    let outOfOrder = false;
    if (ledger !== null && streamState.lastLedger !== null && ledger < streamState.lastLedger) {
      outOfOrder = true; streamState.outOfOrderCount++;
    }
    let gap = null;
    if (receivedSeq > 1 && isReconnect(record)) {
      const before = streamState.lastCursor, after = rawCursor;
      let estimatedMissing = null;
      if (before !== null && after !== null) {
        const a = parseInt(before, 10), b = parseInt(after, 10);
        if (Number.isFinite(a) && Number.isFinite(b) && b - a - 1 > 0) estimatedMissing = b - a - 1;
      }
      gap = { lastCursorBefore: before, firstCursorAfter: after, estimatedMissing };
      streamState.gapCount++;
    }
    if (ledger !== null) streamState.lastLedger = ledger;
    if (rawCursor !== null && cursorStatus !== "duplicate") streamState.lastCursor = rawCursor;
    return { receivedSeq, cursor: rawCursor, cursorStatus, ledger, outOfOrder, gap };
  }

  function resetStreamState() {
    streamState.seenCursors.clear();
    Object.assign(streamState, { lastLedger: null, lastCursor: null, latestCursor: null,
      gapCount: 0, outOfOrderCount: 0, missingCursorCount: 0, duplicateCursorCount: 0 });
  }

  // ── Health indicator ──────────────────────────────────────────────────────────

  function renderHealthBar() {
    if (!healthContainer) return;
    const { network, endpointUrl, endpointHealth, lastChecked, lastError } = healthState;
    const label = HEALTH_LABEL[endpointHealth] ?? "Unknown";
    const desc  = HEALTH_DESC[endpointHealth] ?? "";
    const cls   = "health-" + endpointHealth;
    const checkedText = lastChecked
      ? "Last checked: " + new Date(lastChecked).toLocaleTimeString()
      : "Not yet checked";
    const errorHtml = lastError
      ? `<span class="health-error-text" title="${escHealth(lastError)}">&#9888; ${escHealth(truncateHealth(lastError, 60))}</span>`
      : "";
    healthContainer.innerHTML =
      `<div class="health-bar" role="status" aria-label="Network and endpoint health">` +
      `<span class="health-network-label">Network:</span>` +
      `<span class="health-network-value">${escHealth(network)}</span>` +
      `<span class="health-sep" aria-hidden="true">|</span>` +
      `<span class="health-endpoint-label">Endpoint:</span>` +
      `<span class="health-endpoint-badge ${cls}" title="${escHealth(desc)}" aria-label="Endpoint health: ${escHealth(label)}">${escHealth(label)}</span>` +
      `<span class="health-endpoint-url" title="${escHealth(endpointUrl)}">${escHealth(truncateHealth(endpointUrl, 40))}</span>` +
      `<span class="health-checked">${escHealth(checkedText)}</span>` +
      errorHtml + `</div>`;
  }

  function updateHealthFromRecord(record) {
    const ctx = record.context ?? {};
    if (typeof ctx.network === "string" && ctx.network) healthState.network = ctx.network;
    if (typeof ctx.rpcUrl === "string" && ctx.rpcUrl) healthState.endpointUrl = ctx.rpcUrl;
    if (typeof ctx.endpointUrl === "string" && ctx.endpointUrl) healthState.endpointUrl = ctx.endpointUrl;
    const errorCode    = typeof ctx.errorCode === "string" ? ctx.errorCode : "";
    const errorMessage = typeof ctx.errorMessage === "string" ? ctx.errorMessage : "";
    const status = ctx.status;
    let inferredHealth = null;
    if (status === "error") {
      if (/timeout|timed out/i.test(errorMessage) || /TIMEOUT|RATE_LIMITED/.test(errorCode)) {
        inferredHealth = EndpointHealth.DEGRADED;
        healthState.lastError = errorMessage || errorCode || "Degraded endpoint";
      } else if (/network|connect|unreachable|ECONNREFUSED/i.test(errorMessage) || /NETWORK|RPC|CONNECT|ENDPOINT/.test(errorCode)) {
        inferredHealth = EndpointHealth.DOWN;
        healthState.lastError = errorMessage || errorCode || "Endpoint unreachable";
      }
    } else if (status === "ok") {
      inferredHealth = EndpointHealth.HEALTHY;
      healthState.lastError = null;
    }
    if (inferredHealth !== null) {
      healthState.endpointHealth = inferredHealth;
      healthState.lastChecked = record.timestamp ?? new Date().toISOString();
    }
    renderHealthBar();
  }

  renderHealthBar();

  // ── Simulation detail renderer (#338) ────────────────────────────────────────

  function renderSimulationDetail(event) {
    if (!simStatusBody) return;
    const ctx = event.record.context ?? {};
    const simResult = ctx.result ?? ctx.simulationResult ?? ctx.data ?? {};
    const status = event.status;
    const succeeded = simResult.success === true;
    const statusClass = status === "error" ? "sim-status-error"
      : simResult.success === false ? "sim-status-error"
      : simResult.warning ? "sim-status-warning" : "sim-status-ok";
    const statusText = status === "error"
      ? "Simulation failed (RPC/network error)"
      : simResult.success === false ? "Simulation returned a contract error"
      : simResult.warning ? "Simulation succeeded with warnings" : "Simulation succeeded";
    simStatusBody.innerHTML = `<span class="${statusClass}">${esc(statusText)}</span>`;
    if (simResult.fee !== undefined) {
      simStatusBody.innerHTML += `<br><span style="color:#555;font-size:11px;">Estimated fee: <code>${esc(simResult.fee)}</code> stroops (pre-flight estimate only)</span>`;
    }
    const diagLines = [];
    if (simResult.error) diagLines.push({ text: simResult.error, cls: "error" });
    if (ctx.errorCode) diagLines.push({ text: `Error code: ${ctx.errorCode}`, cls: "error" });
    if (ctx.errorMessage && ctx.errorMessage !== simResult.error) diagLines.push({ text: ctx.errorMessage, cls: "error" });
    if (simResult.warning) diagLines.push({ text: simResult.warning, cls: "warn" });
    if (simResult.resourceUsage?.warning) diagLines.push({ text: simResult.resourceUsage.warning, cls: "warn" });
    if (simResult.resourceUsage?.error)   diagLines.push({ text: simResult.resourceUsage.error,   cls: "error" });
    if (simResult.resourceUsage?.missingFields?.length) {
      diagLines.push({ text: `Missing resource fields: ${simResult.resourceUsage.missingFields.join(", ")}`, cls: "warn" });
    }
    simDiagnosticsBody.innerHTML = diagLines.length === 0
      ? `<span class="sim-diag-message" style="color:#888">No diagnostics.</span>`
      : diagLines.map((d) => `<div class="sim-diag-message ${d.cls}">${esc(d.text)}</div>`).join("");
    const ru = simResult.resourceUsage, fb = simResult.feeBreakdown, rows = [];
    if (ru) {
      if (ru.instructions      !== undefined) rows.push(["CPU instructions",          ru.instructions]);
      if (ru.readBytes          !== undefined) rows.push(["Read bytes",                ru.readBytes]);
      if (ru.writeBytes         !== undefined) rows.push(["Write bytes",               ru.writeBytes]);
      if (ru.readLedgerEntries  !== undefined) rows.push(["Read ledger entries",       ru.readLedgerEntries]);
      if (ru.writeLedgerEntries !== undefined) rows.push(["Write ledger entries",      ru.writeLedgerEntries]);
    }
    if (fb) {
      if (fb.minResourceFee  !== undefined) rows.push(["Min resource fee (stroops)",  fb.minResourceFee]);
      if (fb.refundableFee   !== undefined) rows.push(["Refundable fee (stroops)",    fb.refundableFee]);
      if (fb.nonRefundableFee !== undefined) rows.push(["Non-refundable fee (stroops)", fb.nonRefundableFee]);
      if (fb.total           !== undefined) rows.push(["Fee total (stroops)",         fb.total]);
    }
    simResourcesBody.innerHTML = rows.length === 0
      ? `<span style="color:#888;font-size:11px;">No resource data in this record.</span>`
      : `<table class="sim-resource-table"><tbody>${rows.map(([l, v]) => `<tr><td>${esc(l)}</td><td>${esc(String(v))}</td></tr>`).join("")}</tbody></table>`;
    const actions = [];
    if (status === "error" || simResult.success === false) {
      const errText = ctx.errorMessage || simResult.error || "";
      if (/xdr|malformed/i.test(errText)) actions.push({ text: "Transaction XDR is malformed — check argument encoding before retrying.", cls: "error" });
      else if (/timeout/i.test(errText))  actions.push({ text: "RPC request timed out — verify the endpoint is reachable and retry.", cls: "" });
      else if (/network|connect/i.test(errText)) actions.push({ text: "Network connectivity issue — check your RPC endpoint URL and network access.", cls: "" });
      else if (simResult.success === false) actions.push({ text: "Contract returned an error — inspect the diagnostics above and fix the call arguments or contract state before retrying.", cls: "error" });
      else actions.push({ text: "Simulation failed — inspect the diagnostics above. Do not submit this transaction.", cls: "error" });
    } else if (simResult.warning || simResult.resourceUsage?.missingFields?.length) {
      actions.push({ text: "Simulation succeeded but resource data is incomplete — fee estimates may be inaccurate. Proceed with caution.", cls: "" });
    } else if (succeeded) {
      actions.push({ text: "Simulation succeeded. The fee shown is a pre-flight estimate. Actual fees are determined at submission.", cls: "" });
    }
    simActionBody.innerHTML = actions.length === 0
      ? `<span style="color:#888;font-size:11px;">No action required.</span>`
      : actions.map((a) => `<div class="sim-action-item ${a.cls}">${esc(a.text)}</div>`).join("");
    if (simRawPre) simRawPre.textContent = JSON.stringify(ctx, null, 2);
  }

  // ── Error groups renderer ─────────────────────────────────────────────────────

  function renderErrorGroups() {
    if (!errorGroupsEl) return;
    if (!showErrorGroupsEl || !showErrorGroupsEl.checked) {
      errorGroupsEl.style.display = "none";
      return;
    }
    const errorEvents = events.filter((e) => e.status === "error");
    if (!errorEvents.length) {
      errorGroupsEl.style.display = "none";
      return;
    }
    errorGroupsEl.style.display = "block";
    const buckets = groupErrors(errorEvents);
    errorGroupsEl.innerHTML = "";
    for (const cat of CATEGORY_ORDER) {
      if (!buckets[cat].length) continue;
      const meta = CATEGORY_META[cat];
      const details = doc.createElement("details");
      details.className = "error-group";
      const summary = doc.createElement("summary");
      summary.textContent = `${meta.label} (${buckets[cat].length})`;
      details.appendChild(summary);
      const advice = doc.createElement("p");
      advice.className = "error-group-action";
      advice.textContent = meta.nextAction;
      details.appendChild(advice);
      const ul = doc.createElement("ul");
      for (const ev of buckets[cat]) {
        const li = doc.createElement("li");
        li.textContent = `[${ev.record.context?.errorCode ?? "—"}] ${ev.operation}`;
        li.style.cursor = "pointer";
        li.addEventListener("click", () => { selectEvent(ev, { focusOption: true }); });
        ul.appendChild(li);
      }
      details.appendChild(ul);
      errorGroupsEl.appendChild(details);
    }
  }

  // ── Stream summary renderer ───────────────────────────────────────────────────

  function renderStreamSummary() {
    if (!streamSummaryEl) return;
    if (!showStreamEl || !showStreamEl.checked) { streamSummaryEl.style.display = "none"; return; }
    streamSummaryEl.style.display = "flex";
    streamSummaryEl.textContent = [
      `Latest cursor: ${streamState.latestCursor ?? "—"}`,
      `Gaps: ${streamState.gapCount}`,
      `Out-of-order: ${streamState.outOfOrderCount}`,
      `Missing cursor: ${streamState.missingCursorCount}`,
      `Duplicate cursor: ${streamState.duplicateCursorCount}`,
    ].join("  |  ");
  }

  // ── Core event handling ───────────────────────────────────────────────────────

  function handleRecord(detail) {
    const { seq, record } = detail;
    const status    = statusOf(record);
    const operation = operationOf(record);
    const category  = classifyCategory(operation, record.module);
    let durationMs  = null;
    if (status === "start") {
      const stack = pendingStarts.get(operation) ?? [];
      stack.push({ seq, timestamp: record.timestamp });
      pendingStarts.set(operation, stack);
    } else {
      durationMs = pairWithStart(operation, record.timestamp);
    }
    const streamAnnotation = isStreamEvent(record) ? annotateStreamEvent(record, events.length + 1) : null;
    updateHealthFromRecord(record);
    events.push({ seq, record, status, operation, category, durationMs, streamAnnotation });
    if (!paused) render();
  }

  // ── Filter / visibility ───────────────────────────────────────────────────────

  function matchesFilter(event, query) {
    if (activeCategory !== "all" && event.category !== activeCategory) return false;
    if (!query) return true;
    const haystack = `${event.operation} ${event.record.module} ${event.category} ${event.record.context?.errorCode ?? ""}`.toLowerCase();
    return haystack.includes(query.toLowerCase());
  }

  function getVisibleEvents() {
    return events.filter((e) => matchesFilter(e, filterEl.value.trim()));
  }

  // ── Detail panel ──────────────────────────────────────────────────────────────

  function showDetails(event) {
    if (!event) {
      if (detailsTitleEl) detailsTitleEl.textContent = "Event details";
      if (copyDetailsEl) copyDetailsEl.disabled = true;
      if (closeDetailEl) closeDetailEl.hidden = true;
      if (simulationDetailEl) simulationDetailEl.hidden = true;
      if (detailsEl) detailsEl.textContent = "Select an event to see full context.";
      return;
    }
    if (closeDetailEl) closeDetailEl.hidden = false;
    // Simulation events get the structured panel.
    if (isSimulationEvent(event) && event.status !== "start" && simulationDetailEl && detailsEl) {
      detailsEl.hidden = true;
      simulationDetailEl.hidden = false;
      renderSimulationDetail(event);
      if (detailsTitleEl) detailsTitleEl.textContent = `Simulation: ${event.operation}`;
      if (copyDetailsEl) copyDetailsEl.disabled = false;
      return;
    }
    if (simulationDetailEl) simulationDetailEl.hidden = true;
    if (detailsEl) detailsEl.hidden = false;
    const { record, durationMs, streamAnnotation } = event;
    const lines = [
      `operation: ${event.operation}`,
      `category:  ${event.category}`,
      `status:    ${event.status}`,
      `module:    ${record.module}`,
      `level:     ${record.level}`,
      `timestamp: ${record.timestamp}`,
    ];
    if (durationMs !== null) lines.push(`duration:  ${durationMs}ms`);
    if (record.context?.errorCode)    lines.push(`errorCode: ${record.context.errorCode}`);
    if (record.context?.errorMessage) lines.push(`errorMessage: ${record.context.errorMessage}`);
    if (streamAnnotation) {
      lines.push("", "── stream timeline ──",
        `receivedSeq:  ${streamAnnotation.receivedSeq}`,
        `ledger:       ${streamAnnotation.ledger ?? "—"}`,
        `cursor:       ${streamAnnotation.cursor ?? "—"}`,
        `cursorStatus: ${streamAnnotation.cursorStatus}`,
        `outOfOrder:   ${streamAnnotation.outOfOrder}`);
      if (streamAnnotation.gap) {
        lines.push("", "── reconnect gap ──",
          `lastCursorBefore: ${streamAnnotation.gap.lastCursorBefore ?? "—"}`,
          `firstCursorAfter: ${streamAnnotation.gap.firstCursorAfter ?? "—"}`,
          `estimatedMissing: ${streamAnnotation.gap.estimatedMissing ?? "unknown"}`);
      }
    }
    lines.push("", "context:", JSON.stringify(record.context ?? {}, null, 2));
    if (detailsTitleEl) detailsTitleEl.textContent = `Event details: ${event.operation}`;
    if (copyDetailsEl) copyDetailsEl.disabled = false;
    if (detailsEl) detailsEl.textContent = lines.join("\n");
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  function selectEvent(event, focusOptions) {
    const optsFocus = focusOptions || {};
    selectedSeq = event ? event.seq : null;
    showDetails(event);
    render({ restoreTimelineFocusSeq: optsFocus.focusOption ? selectedSeq : null });
    if (optsFocus.focusDetails && detailsEl) detailsEl.focus();
  }

  function setActiveCategory(nextCategory, moveFocus) {
    activeCategory = nextCategory;
    for (const tab of tabButtons) {
      const isSelected = tab.dataset.category === activeCategory;
      tab.setAttribute("aria-selected", String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      if (isSelected && moveFocus) tab.focus();
    }
    const visible = getVisibleEvents();
    if (selectedSeq !== null && !visible.some((e) => e.seq === selectedSeq)) {
      selectedSeq = visible[0] ? visible[0].seq : null;
      showDetails(visible[0] || null);
    }
    render();
    announce(`Showing ${activeCategory} category: ${visible.length} event${visible.length === 1 ? "" : "s"}`);
  }

  function focusTimelineOptionByIndex(index, visible, moveFocus) {
    if (!visible.length) return;
    const clamped = Math.max(0, Math.min(visible.length - 1, index));
    const targetEvent = visible[clamped];
    if (targetEvent) selectEvent(targetEvent, { focusOption: moveFocus !== false });
  }

  function render(renderOptions) {
    const rOpts = renderOptions || {};
    const activeEl = doc.activeElement;
    const focusedSeqBefore =
      rOpts.restoreTimelineFocusSeq !== undefined
        ? rOpts.restoreTimelineFocusSeq
        : activeEl && timelineEl.contains(activeEl) && activeEl.dataset?.seq
          ? Number(activeEl.dataset.seq) : null;

    renderStreamSummary();
    renderErrorGroups();

    const streamMode = showStreamEl ? showStreamEl.checked : false;
    const visible = getVisibleEvents();
    countEl.textContent = `${visible.length} event${visible.length === 1 ? "" : "s"}`;

    timelineEl.innerHTML = "";
    const activeRowSeq = selectedSeq !== null && visible.some((e) => e.seq === selectedSeq)
      ? selectedSeq : visible[0] ? visible[0].seq : null;

    let optionToFocus = null;

    for (const event of visible) {
      if (streamMode && event.streamAnnotation?.gap) {
        const gapLi = doc.createElement("li");
        gapLi.className = "stream-gap";
        gapLi.setAttribute("role", "separator");
        gapLi.setAttribute("aria-label", "Stream reconnect gap");
        let text = "⟳ Reconnect gap";
        if (event.streamAnnotation.gap.lastCursorBefore) text += ` — cursor before: ${event.streamAnnotation.gap.lastCursorBefore}`;
        if (event.streamAnnotation.gap.firstCursorAfter) text += ` → after: ${event.streamAnnotation.gap.firstCursorAfter}`;
        if (event.streamAnnotation.gap.estimatedMissing !== null) text += ` (≈${event.streamAnnotation.gap.estimatedMissing} events potentially missed)`;
        gapLi.textContent = text;
        timelineEl.appendChild(gapLi);
      }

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

      if (streamMode && event.streamAnnotation) {
        const ann = event.streamAnnotation;
        const meta = doc.createElement("span");
        meta.className = "stream-meta";
        const seqSpan = doc.createElement("span");
        seqSpan.className = "stream-seq";
        seqSpan.textContent = `#${ann.receivedSeq}`;
        meta.appendChild(seqSpan);
        if (ann.ledger !== null) {
          const ledgerSpan = doc.createElement("span");
          ledgerSpan.className = "stream-ledger";
          ledgerSpan.textContent = `ledger:${ann.ledger}`;
          meta.appendChild(ledgerSpan);
        }
        const cursorSpan = doc.createElement("span");
        cursorSpan.className = `stream-cursor cursor-${ann.cursorStatus}`;
        cursorSpan.textContent = ann.cursorStatus === "missing" ? "cursor:MISSING"
          : ann.cursorStatus === "duplicate" ? `cursor:DUP(${ann.cursor})`
          : `cursor:${ann.cursor}`;
        meta.appendChild(cursorSpan);
        if (ann.outOfOrder) {
          const ooSpan = doc.createElement("span");
          ooSpan.className = "stream-out-of-order";
          ooSpan.textContent = "⚠ out-of-order";
          meta.appendChild(ooSpan);
        }
        li.appendChild(meta);
      }

      li.addEventListener("click", () => selectEvent(event, { focusOption: true }));
      timelineEl.appendChild(li);
      if (focusedSeqBefore !== null && event.seq === focusedSeqBefore) optionToFocus = li;
    }

    if (activeRowSeq !== null) {
      timelineEl.setAttribute("aria-activedescendant", `event-opt-${activeRowSeq}`);
    } else {
      timelineEl.removeAttribute("aria-activedescendant");
    }
    if (optionToFocus) optionToFocus.focus();
  }

  // ── Keyboard: category tabs ───────────────────────────────────────────────────

  if (tablistEl) {
    tablistEl.addEventListener("click", (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[role="tab"]') : null;
      if (target && target.dataset.category) setActiveCategory(target.dataset.category, true);
    });
    tablistEl.addEventListener("keydown", (ev) => {
      if (!tabButtons.length) return;
      const idx = Math.max(0, tabButtons.findIndex((btn) => btn.dataset.category === activeCategory));
      let next = null;
      if (ev.key === "ArrowRight") next = (idx + 1) % tabButtons.length;
      else if (ev.key === "ArrowLeft") next = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (ev.key === "Home") next = 0;
      else if (ev.key === "End") next = tabButtons.length - 1;
      if (next !== null) {
        ev.preventDefault();
        const btn = tabButtons[next];
        if (btn && btn.dataset.category) setActiveCategory(btn.dataset.category, true);
      }
    });
  }

  // ── Keyboard: timeline listbox ────────────────────────────────────────────────

  timelineEl.addEventListener("keydown", (ev) => {
    const visible = getVisibleEvents();
    if (!visible.length) return;
    const curIdx = visible.findIndex((e) => e.seq === selectedSeq);
    if (ev.key === "ArrowDown") { ev.preventDefault(); focusTimelineOptionByIndex(curIdx < 0 ? 0 : curIdx + 1, visible, true); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); focusTimelineOptionByIndex(curIdx < 0 ? visible.length - 1 : curIdx - 1, visible, true); }
    else if (ev.key === "Home") { ev.preventDefault(); focusTimelineOptionByIndex(0, visible, true); }
    else if (ev.key === "End") { ev.preventDefault(); focusTimelineOptionByIndex(visible.length - 1, visible, true); }
    else if (ev.key === "Enter") { ev.preventDefault(); const t = visible[curIdx >= 0 ? curIdx : 0]; if (t) selectEvent(t, { focusDetails: true }); }
    else if (ev.key === " ") { ev.preventDefault(); const t = visible[curIdx >= 0 ? curIdx : 0]; if (t) selectEvent(t, { focusOption: true }); }
  });

  // ── Keyboard: details Escape → back to timeline ────────────────────────────

  if (detailsPanelEl) {
    detailsPanelEl.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      const opt = selectedSeq !== null
        ? timelineEl.querySelector(`li[data-seq="${selectedSeq}"]`)
        : timelineEl.querySelector('li[role="option"]');
      (opt || timelineEl).focus();
    });
  }

  if (closeDetailEl) {
    closeDetailEl.addEventListener("click", () => {
      selectEvent(null);
      timelineEl.focus();
    });
  }

  // ── Skip link ─────────────────────────────────────────────────────────────────

  if (skipLinkEl) {
    skipLinkEl.addEventListener("click", (ev) => {
      ev.preventDefault();
      (timelineEl.querySelector('li[tabindex="0"]') || timelineEl).focus();
    });
  }

  // ── Copy details ──────────────────────────────────────────────────────────────

  if (copyDetailsEl) {
    copyDetailsEl.addEventListener("click", async () => {
      const clipboard = opts.clipboard ?? doc.defaultView?.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        announce("Copy failed: clipboard API unavailable.");
        return;
      }
      try {
        await clipboard.writeText(detailsEl ? (detailsEl.textContent || "") : "");
        announce("Event details copied to clipboard.");
      } catch (err) {
        announce(`Copy failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  // ── Controls ──────────────────────────────────────────────────────────────────

  filterEl.addEventListener("input", () => render());
  filterEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && filterEl.value.length > 0) {
      ev.preventDefault(); filterEl.value = ""; render(); announce("Filter cleared.");
    }
  });

  doc.addEventListener("keydown", (ev) => {
    if (ev.key !== "/") return;
    const tag = doc.activeElement?.tagName?.toLowerCase();
    if (tag === "input" || tag === "textarea" || doc.activeElement?.isContentEditable) return;
    ev.preventDefault(); filterEl.focus();
  });

  if (showStreamEl) showStreamEl.addEventListener("change", () => render());
  if (showErrorGroupsEl) showErrorGroupsEl.addEventListener("change", () => render());

  pauseEl.addEventListener("change", () => {
    paused = pauseEl.checked;
    announce(paused ? "Event capture paused." : "Event capture resumed.");
  });

  clearEl.addEventListener("click", () => {
    events.length = 0;
    pendingStarts.clear();
    resetStreamState();
    selectedSeq = null;
    healthState = { network: "unknown", endpointUrl: "", endpointHealth: EndpointHealth.UNKNOWN, lastChecked: null, lastError: null };
    renderHealthBar();
    showDetails(null);
    render();
    announce("Cleared all captured events.");
  });

  if (opts.port && opts.port.onMessage) {
    opts.port.onMessage.addListener((message) => {
      if (message?.type === "sorokit-devtools-record") handleRecord(message.detail);
    });
  }

  render();

  return {
    handleRecord,
    render,
    setActiveCategory,
    getState: () => ({
      activeCategory, selectedSeq, paused,
      totalEvents: events.length,
      visibleCount: getVisibleEvents().length,
    }),
  };
}

// ─── Module / browser entry point ─────────────────────────────────────────────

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
