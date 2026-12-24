/**
 * WebSocket client example using the generated Sorokit API types.
 *
 * Demonstrates how to use the typed HTTP client alongside a WebSocket
 * connection for streaming account updates.
 *
 * Uses the generated types from examples/api-clients/generated/api.d.ts
 * so the fetch-based calls remain in sync with the server schema.
 */

import { createSorokitApiClient } from "./sorokit-api-client.js";
import type { components } from "./generated/api.js";

type AccountResponse = components["schemas"]["AccountResponse"];

export interface AccountStreamOptions {
  /** Base URL of the Sorokit HTTP server */
  serverBaseUrl: string;
  /** WebSocket URL for the streaming endpoint */
  wsUrl: string;
  /** Stellar public key to subscribe to */
  publicKey: string;
  /** Called when an account update arrives */
  onUpdate: (account: AccountResponse) => void;
  /** Called on stream error */
  onError?: (error: Event) => void;
}

/**
 * Fetches initial account state via the typed HTTP client, then subscribes
 * to live updates over WebSocket.
 *
 * Returns a cleanup function that closes the WebSocket.
 */
export async function subscribeToAccountUpdates(
  options: AccountStreamOptions,
): Promise<() => void> {
  const { serverBaseUrl, wsUrl, publicKey, onUpdate, onError } = options;

  // Use the generated typed client for the initial HTTP fetch.
  const client = createSorokitApiClient({ baseUrl: serverBaseUrl });
  const initial = await client.getAccount(publicKey);
  onUpdate(initial);

  // Subscribe to streaming updates over WebSocket.
  const ws = new WebSocket(`${wsUrl}/account/${encodeURIComponent(publicKey)}`);

  ws.addEventListener("message", (event: MessageEvent) => {
    try {
      const update = JSON.parse(event.data as string) as AccountResponse;
      onUpdate(update);
    } catch {
      // Ignore malformed frames.
    }
  });

  if (onError) {
    ws.addEventListener("error", onError);
  }

  return () => {
    ws.close();
  };
}
