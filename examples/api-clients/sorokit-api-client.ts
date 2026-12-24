/**
 * Typed Sorokit server API client.
 *
 * Uses the generated types from examples/api-clients/generated/api.d.ts
 * to provide compile-time safety for all HTTP calls.
 *
 * Usage:
 *   import { createSorokitApiClient } from './sorokit-api-client';
 *   const client = createSorokitApiClient({ baseUrl: 'http://localhost:3000' });
 *   const account = await client.getAccount('GABC...');
 */

import type { components, operations } from "./generated/api.js";

type HealthResponse = components["schemas"]["HealthResponse"];
type AccountResponse = components["schemas"]["AccountResponse"];
type SubmitTransactionRequest = components["schemas"]["SubmitTransactionRequest"];
type SubmitTransactionResponse = components["schemas"]["SubmitTransactionResponse"];

export interface SorokitApiClientOptions {
  /** Base URL of the Sorokit server, e.g. http://localhost:3000 */
  baseUrl: string;
  /** Optional fetch implementation (defaults to global fetch) */
  fetch?: typeof fetch;
}

export interface SorokitApiClient {
  getHealth(): Promise<HealthResponse>;
  getAccount(publicKey: string): Promise<AccountResponse>;
  submitTransaction(request: SubmitTransactionRequest): Promise<SubmitTransactionResponse>;
}

/**
 * Creates a typed client for the Sorokit server API.
 *
 * All methods throw on non-2xx responses.
 */
export function createSorokitApiClient(options: SorokitApiClientOptions): SorokitApiClient {
  const { baseUrl, fetch: fetchImpl = globalThis.fetch } = options;

  async function request<T>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    const url = `${baseUrl.replace(/\/$/, "")}${path}`;
    const res = await fetchImpl(url, {
      headers: { "Content-Type": "application/json", ...init?.headers },
      ...init,
    });

    if (!res.ok) {
      throw new Error(
        `Sorokit API error: ${res.status} ${res.statusText} – ${path}`,
      );
    }

    return res.json() as Promise<T>;
  }

  return {
    getHealth(): Promise<HealthResponse> {
      return request<HealthResponse>("/health");
    },

    getAccount(publicKey: string): Promise<AccountResponse> {
      const encoded = encodeURIComponent(publicKey);
      return request<AccountResponse>(`/account/${encoded}`);
    },

    submitTransaction(body: SubmitTransactionRequest): Promise<SubmitTransactionResponse> {
      return request<SubmitTransactionResponse>("/transaction/submit", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },
  };
}
