/**
 * Next.js serverless example — server-side helpers (#next-serverless).
 *
 * This module runs only on the server. It holds the client factory, offline
 * signing, and batch operations. Nothing here should ever be imported from
 * browser-side code — keep it inside `pages/api/` or a server component.
 *
 * In your own app the SDK imports below become:
 *   import { createSorokitClient, signTransactionOffline, ... } from "sorokit-core";
 */

import { createSorokitClient } from "../../../src/client/createSorokitClient";
import { signTransactionOffline } from "../../../src/wallet/signTransaction";
import type { SorokitClient } from "../../../src/client/createSorokitClient";
import type { NetworkType } from "../../../src/network/config";
import type { SorokitResult } from "../../../src/shared/response";
import type { TransactionResult } from "../../../src/transaction/types";
import type { AccountInfo } from "../../../src/account/types";

// ── client factory ────────────────────────────────────────────────────────────
//
// Client Resource Ownership & Reuse:
// `createSorokitClient` produces a lightweight, stateless facade that holds
// configuration and delegates RPC/Horizon requests. It does NOT own persistent
// sockets or timers. Applications may safely reuse a single singleton instance
// across serverless container warm starts or create one per invocation.
//
// If you configure custom ConnectionPools or EndpointPool monitors, your application
// owns their lifecycle and is responsible for calling `pool.close()` or
// `pool.stopHealthMonitoring()` during container shutdown.

export function getServerClient(network: NetworkType = "testnet"): SorokitClient {
  const result = createSorokitClient({ network });
  if (result.status === "error") {
    // Misconfigured network is a deployment-time problem, not a request-time
    // one. Throwing here surfaces it in logs immediately.
    throw new Error(`sorokit-core client init failed: ${result.error.message}`);
  }
  return result.data;
}

// ── sign and submit ───────────────────────────────────────────────────────────

export interface SendPaymentParams {
  sourcePublicKey: string;
  destination: string;
  amount: string;
  /** Signing secret key — must come from an environment variable, never hardcoded */
  secretKey: string;
  /** Optional AbortSignal to cancel in-flight payment work when the caller disconnects (#382) */
  signal?: AbortSignal | undefined;
}

/**
 * Build a payment transaction on the server, sign it with a secret key, and
 * submit it — all in one call.
 *
 * Used by API routes and Lambda handlers where there is no browser wallet.
 */
export async function serverSendPayment(
  client: SorokitClient,
  params: SendPaymentParams,
): Promise<SorokitResult<TransactionResult>> {
  // 1. Build the unsigned XDR
  const built = await client.transaction.buildPayment(params.sourcePublicKey, {
    destination: params.destination,
    amount: params.amount,
  });
  if (built.status === "error") return built;

  // 2. Sign with the secret key — this runs in-process, no wallet extension
  const signed = signTransactionOffline(
    built.data,
    params.secretKey,
    client.networkConfig.networkPassphrase,
  );
  if (signed.status === "error") return signed;

  // 3. Submit
  return client.transaction.submit(signed.data);
}

// ── batch account fetch ───────────────────────────────────────────────────────

/**
 * Fetch balances for multiple accounts in parallel. Useful for dashboards or
 * batch reporting where you need the state of many accounts at once.
 */
export async function batchGetAccounts(
  client: SorokitClient,
  publicKeys: string[],
  options?: { signal?: AbortSignal | undefined; concurrency?: number | undefined },
): Promise<SorokitResult<AccountInfo[]>> {
  return client.account.getAccountsBatch(publicKeys, options) as unknown as Promise<
    SorokitResult<AccountInfo[]>
  >;
}
