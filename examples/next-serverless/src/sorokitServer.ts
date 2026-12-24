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
import { signTransactionOffline } from "../../../src/wallet/signTransactionOffline";
import type { SorokitClient } from "../../../src/client/createSorokitClient";
import type { NetworkType } from "../../../src/network/config";
import type { TransactionResult } from "../../../src/transaction/types";
import type { AccountInfo } from "../../../src/account/types";
import { err, ok, SorokitErrorCode } from "../../../src/shared/response";
import type { SorokitResult } from "../../../src/shared/response";
import { validatePublicKey } from "../../../src/shared/validation";
import { validateSecretKey } from "../../../src/shared/keyManagement";

export interface ServerConfig {
  network: NetworkType;
  sourcePublicKey: string;
  secretKey: string;
  horizonUrl?: string;
  rpcUrl?: string;
  defaultTimeoutMs?: number;
}

type ServerEnvironment = Record<string, string | undefined>;

function invalidField(field: string, detail: string): SorokitResult<ServerConfig> {
  return err(
    SorokitErrorCode.INVALID_CONFIG,
    `${field} — ${detail}`,
  );
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validate server settings before the handler creates a client or serves a
 * request. Error messages identify the field but never include credential
 * values.
 */
export function validateServerConfig(
  env: ServerEnvironment,
): SorokitResult<ServerConfig> {
  const secretKey = env["SIGNING_SECRET_KEY"];
  if (!secretKey) {
    return invalidField("SIGNING_SECRET_KEY", "is required");
  }
  if (validateSecretKey(secretKey).status === "error") {
    return invalidField("SIGNING_SECRET_KEY", "is malformed");
  }

  const sourcePublicKey = env["SOURCE_PUBLIC_KEY"];
  if (!sourcePublicKey) {
    return invalidField("SOURCE_PUBLIC_KEY", "is required");
  }
  if (validatePublicKey(sourcePublicKey).status === "error") {
    return invalidField("SOURCE_PUBLIC_KEY", "is malformed");
  }

  const networkValue = env["STELLAR_NETWORK"] ?? "testnet";
  if (
    networkValue !== "mainnet" &&
    networkValue !== "testnet" &&
    networkValue !== "futurenet"
  ) {
    return invalidField(
      "STELLAR_NETWORK",
      "must be mainnet, testnet, or futurenet",
    );
  }

  const horizonUrl = env["HORIZON_URL"];
  if (horizonUrl && !isValidHttpUrl(horizonUrl)) {
    return invalidField("HORIZON_URL", "must be a valid HTTP(S) URL");
  }

  const rpcUrl = env["RPC_URL"];
  if (rpcUrl && !isValidHttpUrl(rpcUrl)) {
    return invalidField("RPC_URL", "must be a valid HTTP(S) URL");
  }

  const timeoutValue = env["DEFAULT_TIMEOUT_MS"];
  let defaultTimeoutMs: number | undefined;
  if (timeoutValue !== undefined) {
    defaultTimeoutMs = Number(timeoutValue);
    if (
      !Number.isInteger(defaultTimeoutMs) ||
      defaultTimeoutMs <= 0
    ) {
      return invalidField(
        "DEFAULT_TIMEOUT_MS",
        "must be a positive integer",
      );
    }
  }

  return ok({
    network: networkValue,
    sourcePublicKey,
    secretKey,
    ...(horizonUrl ? { horizonUrl } : {}),
    ...(rpcUrl ? { rpcUrl } : {}),
    ...(defaultTimeoutMs !== undefined ? { defaultTimeoutMs } : {}),
  });
}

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

export function getServerClient(config: ServerConfig): SorokitClient;
export function getServerClient(network?: NetworkType): SorokitClient;
export function getServerClient(
  configOrNetwork: ServerConfig | NetworkType = "testnet",
): SorokitClient {
  const config: Pick<ServerConfig, "network"> &
    Partial<Omit<ServerConfig, "network">> =
    typeof configOrNetwork === "string"
      ? { network: configOrNetwork }
      : configOrNetwork;
  const result = createSorokitClient({
    network: config.network,
    ...(config.horizonUrl ? { horizonUrl: config.horizonUrl } : {}),
    ...(config.rpcUrl ? { rpcUrl: config.rpcUrl } : {}),
    ...(config.defaultTimeoutMs !== undefined
      ? { defaultTimeoutMs: config.defaultTimeoutMs }
      : {}),
  });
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
