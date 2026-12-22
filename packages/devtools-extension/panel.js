// Panel logic: connects to background.js for this inspected tab, receives
// forwarded sorokit-core log records, and renders a timeline + detail view.
//
// Each SDK operation produces two records from withLogging() in
// src/shared/logger.ts: one with context.status === "start", and a matching
// completion record (context.status === "ok" or "error") with the same
// context.operation name. We pair them by (operation, nearest unmatched
// start) to compute a duration, since records don't carry a shared call id.
//
// A health bar above the toolbar shows the selected Stellar network and
// the RPC endpoint health (healthy / degraded / down / unknown) as separate
// labelled items. Health is conveyed via text and CSS class — never color
// alone. Unknown health is never presented as a success state.

const events = [];
let selectedSeq = null;
let paused = false;

const timelineEl = document.getElementById("timeline");
const detailsEl = document.getElementById("details");
const countEl = document.getElementById("count");
const filterEl = document.getElementById("filter");
const pauseEl = document.getElementById("pause");
const clearEl = document.getElementById("clear");

const pendingStarts = new Map(); // operation -> array of { seq, timestamp }

// ── Health indicator ──────────────────────────────────────────────────────────
// Tracks Stellar network and RPC endpoint health separately.
// Network and endpoint are always labelled distinctly.
// Unknown health is never presented as a success state.

const EndpointHealth = {
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  DOWN: "down",
  UNKNOWN: "unknown",
};

const HEALTH_LABEL = {
  healthy: "Healthy",
  degraded: "Degraded",
  down: "Down",
  unknown: "Unknown",
};

const HEALTH_DESC = {
  healthy: "RPC endpoint is responding normally.",
  degraded: "RPC endpoint is responding slowly or returning partial errors.",
  down: "RPC endpoint is not reachable.",
  unknown: "Endpoint health has not been confirmed yet.",
};

let healthState = {
  network: "unknown",
  endpointUrl: "",
  endpointHealth: EndpointHealth.UNKNOWN,
  lastChecked: null,
  lastError: null,
};

function escHealth(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncateHealth(str, max) {
  if (!str || str.length <= max) return str ?? "";
  return str.slice(0, max) + "\u2026";
}

function renderHealthBar() {
  const healthContainer = document.getElementById("health-container");
  if (!healthContainer) return;
  const { network, endpointUrl, endpointHealth, lastChecked, lastError } = healthState;
  const healthLabel = HEALTH_LABEL[endpointHealth] ?? "Unknown";
  const healthDesc = HEALTH_DESC[endpointHealth] ?? "Endpoint health status is not available.";
  const healthClass = "health-" + endpointHealth;
  const checkedText = lastChecked
    ? "Last checked: " + new Date(lastChecked).toLocaleTimeString()
    : "Not yet checked";
  const errorHtml = lastError
    ? "<span class=\"health-error-text\" title=\"" + escHealth(lastError) + "\">\u26A0 " + escHealth(truncateHealth(lastError, 60)) + "</span>"
    : "";
  healthContainer.innerHTML =
    "<div class=\"health-bar\" role=\"status\" aria-label=\"Network and endpoint health\">" +
    "<span class=\"health-network-label\">Network:</span>" +
    "<span class=\"health-network-value\">" + escHealth(network) + "</span>" +
    "<span class=\"health-sep\" aria-hidden=\"true\">|</span>" +
    "<span class=\"health-endpoint-label\">Endpoint:</span>" +
    "<span class=\"health-endpoint-badge " + healthClass + "\" title=\"" + escHealth(healthDesc) + "\" aria-label=\"Endpoint health: " + escHealth(healthLabel) + "\">" + escHealth(healthLabel) + "</span>" +
    "<span class=\"health-endpoint-url\" title=\"" + escHealth(endpointUrl) + "\">" + escHealth(truncateHealth(endpointUrl, 40)) + "</span>" +
    "<span class=\"health-checked\">" + escHealth(checkedText) + "</span>" +
    errorHtml +
    "</div>";
}

function updateHealthFromRecord(record) {
  const ctx = record.context ?? {};
  if (typeof ctx.network === "string" && ctx.network) healthState.network = ctx.network;
  if (typeof ctx.rpcUrl === "string" && ctx.rpcUrl) healthState.endpointUrl = ctx.rpcUrl;
  if (typeof ctx.endpointUrl === "string" && ctx.endpointUrl) healthState.endpointUrl = ctx.endpointUrl;

  const errorCode = typeof ctx.errorCode === "string" ? ctx.errorCode : "";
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

// Initial render — starts at unknown, never at healthy
renderHealthBar();

// ── Timeline event handling ───────────────────────────────────────────────────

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

  let durationMs = null;
  if (status === "start") {
    const stack = pendingStarts.get(operation) ?? [];
    stack.push({ seq, timestamp: record.timestamp });
    pendingStarts.set(operation, stack);
  } else {
    durationMs = pairWithStart(operation, record.timestamp);
  }

  events.push({ seq, record, status, operation, durationMs });
  updateHealthFromRecord(record);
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
    if (event.seq === selectedSeq) li.classList.add("selected");

    const badge = document.createElement("span");
    badge.className = `badge ${event.status}`;
    badge.textContent = event.status;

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

    li.addEventListener("click", () => {
      selectedSeq = event.seq;
      showDetails(event);
      render();
    });

    timelineEl.appendChild(li);
  }
}

function showDetails(event) {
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
