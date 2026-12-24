import { NETWORK_DEFAULTS } from "./config";
import type { NetworkConfig, NetworkType } from "./config";
import { ok, err, SorokitErrorCode } from "../shared/response";
import type { SorokitResult } from "../shared/response";

export interface NetworkOverrides {
  /** Override the default Horizon URL */
  horizonUrl?: string | undefined;
  /** Override the default Soroban RPC URL */
  rpcUrl?: string | undefined;
}

const LOCALHOST_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);

const URL_RULE_DESCRIPTION =
  "Expected a valid HTTPS URL (e.g. https://horizon.example.com), " +
  "or an HTTP URL pointing at localhost or 127.0.0.1 for local development " +
  "(e.g. http://localhost:8000). Plain HTTP on public hosts, non-HTTP(S) " +
  "protocols, and malformed strings are not accepted.";

/**
 * Return a safe representation of a URL for use in error messages.
 * Strips query parameters to avoid echoing API keys or auth tokens that may
 * appear as `?apiKey=…` or `?token=…` in provider-specific endpoint URLs.
 * Falls back to the scheme+host portion when the value is not a parseable URL.
 */
export function sanitizeUrlForError(value: string): string {
  try {
    const u = new URL(value);
    // Keep scheme, host, port, and path — drop query and fragment.
    return `${u.protocol}//${u.host}${u.pathname}`.replace(/\/$/, "") || value;
  } catch {
    // Not a valid URL — truncate to avoid leaking long opaque strings.
    const truncated = value.length > 60 ? `${value.slice(0, 60)}…` : value;
    return `"${truncated}"`;
  }
}

/**
 * Validate that a value is a well-formed HTTPS URL, or an HTTP URL pointing
 * at localhost (common for local Horizon/RPC nodes during development).
 * Purely structural — never performs a DNS lookup or reachability check.
 */
function isValidUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol === "https:") return true;
  if (parsed.protocol === "http:" && LOCALHOST_HOSTNAMES.has(parsed.hostname)) {
    return true;
  }
  return false;
}

/**
 * Resolve a NetworkConfig from a network type and optional overrides.
 *
 * This is the single config-driven entry point for the network layer.
 * It replaces the previous getNetwork() + setNetwork() split.
 *
 * - With no overrides: returns the canonical defaults for the network
 * - With overrides: merges them on top of the defaults
 *
 * @example
 * resolveNetwork('testnet')
 * resolveNetwork('testnet', { horizonUrl: 'https://my-horizon.example.com' })
 */
export function resolveNetwork(
  network: NetworkType,
  overrides?: NetworkOverrides,
): SorokitResult<NetworkConfig> {
  const base = NETWORK_DEFAULTS[network];
  if (!base) {
    return err(
      SorokitErrorCode.INVALID_NETWORK,
      `Unknown network identifier: "${String(network)}". ` +
        `Valid values are: mainnet, testnet, futurenet.`,
    );
  }
  if (!overrides) return ok(base);

  if (
    overrides.horizonUrl !== undefined &&
    !isValidUrl(overrides.horizonUrl)
  ) {
    return err(
      SorokitErrorCode.INVALID_NETWORK,
      `Invalid horizonUrl (${sanitizeUrlForError(overrides.horizonUrl)}). ` +
        URL_RULE_DESCRIPTION,
    );
  }

  if (overrides.rpcUrl !== undefined && !isValidUrl(overrides.rpcUrl)) {
    return err(
      SorokitErrorCode.INVALID_NETWORK,
      `Invalid rpcUrl (${sanitizeUrlForError(overrides.rpcUrl)}). ` +
        URL_RULE_DESCRIPTION,
    );
  }

  return ok({
    ...base,
    ...(overrides.horizonUrl !== undefined && {
      horizonUrl: overrides.horizonUrl,
    }),
    ...(overrides.rpcUrl !== undefined && { rpcUrl: overrides.rpcUrl }),
  });
}
