// health-indicator.js
// Tracks the selected Stellar network and Soroban RPC endpoint health
// separately and renders a health bar in the devtools panel.
//
// Network and endpoint are labelled distinctly:
//   - Network: which Stellar network (mainnet / testnet / futurenet / custom)
//   - Endpoint: health of the configured RPC URL (healthy / degraded / down / unknown)
//
// Health is conveyed via both text and CSS class (never color alone) so the
// indicator remains usable in high-contrast and color-blind contexts.
//
// Design rule: unknown health must never render as a false success state.
// The initial state is "unknown", not "healthy".

export const EndpointHealth = {
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  DOWN: "down",
  UNKNOWN: "unknown",
};

const HEALTH_LABEL = {
  [EndpointHealth.HEALTHY]: "Healthy",
  [EndpointHealth.DEGRADED]: "Degraded",
  [EndpointHealth.DOWN]: "Down",
  [EndpointHealth.UNKNOWN]: "Unknown",
};

const HEALTH_DESC = {
  [EndpointHealth.HEALTHY]: "RPC endpoint is responding normally.",
  [EndpointHealth.DEGRADED]: "RPC endpoint is responding slowly or returning partial errors.",
  [EndpointHealth.DOWN]: "RPC endpoint is not reachable.",
  [EndpointHealth.UNKNOWN]: "Endpoint health has not been confirmed yet.",
};

/**
 * @typedef {Object} HealthState
 * @property {string} network - Stellar network name (e.g. "testnet")
 * @property {string} endpointUrl - RPC endpoint URL
 * @property {string} endpointHealth - One of EndpointHealth values
 * @property {string|null} lastChecked - ISO timestamp of last health check, or null
 * @property {string|null} lastError - Most recent error message, or null
 */

/** @returns {HealthState} */
function initialState() {
  return {
    network: "unknown",
    endpointUrl: "",
    endpointHealth: EndpointHealth.UNKNOWN,
    lastChecked: null,
    lastError: null,
  };
}

/**
 * Creates a health indicator controller that manages state and renders into
 * a provided container element.
 *
 * @param {HTMLElement} containerEl - Element to render the health bar into.
 * @returns {{ update: (patch: Partial<HealthState>) => void, getState: () => HealthState }}
 */
export function createHealthIndicator(containerEl) {
  let state = initialState();

  function render() {
    const { network, endpointUrl, endpointHealth, lastChecked, lastError } = state;
    const healthLabel = HEALTH_LABEL[endpointHealth] ?? "Unknown";
    const healthDesc = HEALTH_DESC[endpointHealth] ?? "Endpoint health status is not available.";
    const healthClass = `health-${endpointHealth}`;

    const checkedText = lastChecked
      ? `Last checked: ${new Date(lastChecked).toLocaleTimeString()}`
      : "Not yet checked";

    const errorHtml = lastError
      ? `<span class="health-error-text" title="${escHtml(lastError)}">⚠ ${escHtml(truncate(lastError, 60))}</span>`
      : "";

    containerEl.innerHTML = `
      <div class="health-bar" role="status" aria-label="Network and endpoint health">
        <span class="health-network-label">Network:</span>
        <span class="health-network-value" aria-label="Selected network: ${escHtml(network)}">${escHtml(network)}</span>
        <span class="health-sep" aria-hidden="true">|</span>
        <span class="health-endpoint-label">Endpoint:</span>
        <span class="health-endpoint-badge ${healthClass}" title="${escHtml(healthDesc)}" aria-label="Endpoint health: ${escHtml(healthLabel)}">${escHtml(healthLabel)}</span>
        <span class="health-endpoint-url" title="${escHtml(endpointUrl)}">${escHtml(truncate(endpointUrl, 40))}</span>
        <span class="health-checked" aria-label="${escHtml(checkedText)}">${escHtml(checkedText)}</span>
        ${errorHtml}
      </div>
    `.trim();
  }

  /**
   * Update health state with a partial patch and re-render.
   * @param {Partial<HealthState>} patch
   */
  function update(patch) {
    state = { ...state, ...patch };
    render();
  }

  /** @returns {HealthState} */
  function getState() {
    return { ...state };
  }

  // Render initial (unknown) state immediately — never starts as healthy.
  render();

  return { update, getState };
}

/**
 * Infer endpoint health from an SDK log record context.
 * Returns null when the record does not carry health-relevant data.
 *
 * @param {Record<string, unknown>} context
 * @returns {{ health: string, error: string|null } | null}
 */
export function inferHealthFromRecord(context) {
  if (!context || typeof context !== "object") return null;

  const status = context.status;
  const errorCode = context.errorCode;
  const errorMessage = typeof context.errorMessage === "string" ? context.errorMessage : null;

  // Explicit network-related operations
  const operation = typeof context.operation === "string" ? context.operation.toLowerCase() : "";
  const isNetworkOp = operation.includes("network") || operation.includes("rpc") || operation.includes("endpoint");

  if (status === "error" && isNetworkOp) {
    if (typeof errorMessage === "string" && /timeout|timed out/i.test(errorMessage)) {
      return { health: EndpointHealth.DEGRADED, error: errorMessage };
    }
    return { health: EndpointHealth.DOWN, error: errorMessage };
  }

  if (status === "ok" && isNetworkOp) {
    return { health: EndpointHealth.HEALTHY, error: null };
  }

  // Infer from error codes that suggest RPC issues
  if (typeof errorCode === "string") {
    if (/TIMEOUT|RATE_LIMITED/.test(errorCode)) {
      return { health: EndpointHealth.DEGRADED, error: errorMessage };
    }
    if (/NETWORK|RPC|CONNECT|ENDPOINT/.test(errorCode)) {
      return { health: EndpointHealth.DOWN, error: errorMessage };
    }
  }

  // Infer from error messages
  if (typeof errorMessage === "string") {
    if (/timeout|timed out/i.test(errorMessage)) {
      return { health: EndpointHealth.DEGRADED, error: errorMessage };
    }
    if (/network|connect|unreachable|ECONNREFUSED/i.test(errorMessage)) {
      return { health: EndpointHealth.DOWN, error: errorMessage };
    }
  }

  // If a successful network-adjacent operation occurs, mark as recovered
  if (status === "ok" && (operation.includes("account") || operation.includes("soroban") || operation.includes("wallet"))) {
    return { health: EndpointHealth.HEALTHY, error: null };
  }

  return null;
}

/**
 * Extract the network name and endpoint URL from a log record context.
 * Returns null when neither is present.
 *
 * @param {Record<string, unknown>} context
 * @returns {{ network?: string, endpointUrl?: string } | null}
 */
export function extractNetworkInfo(context) {
  if (!context || typeof context !== "object") return null;
  const result = {};
  if (typeof context.network === "string" && context.network) result.network = context.network;
  if (typeof context.rpcUrl === "string" && context.rpcUrl) result.endpointUrl = context.rpcUrl;
  if (typeof context.endpointUrl === "string" && context.endpointUrl) result.endpointUrl = context.endpointUrl;
  return Object.keys(result).length > 0 ? result : null;
}

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncate(str, max) {
  if (!str || str.length <= max) return str ?? "";
  return str.slice(0, max) + "…";
}
