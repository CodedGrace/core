/**
 * React wallet-connect example — custom hook (#react-wallet-connect).
 *
 * All sorokit-core calls live here: wallet connection, balance fetching, and
 * payment submission. The hook returns plain values and callbacks so App.tsx
 * stays purely presentational and easy to swap for another UI framework.
 *
 * In your own app the SDK imports below become:
 *   import { createSorokitClient, FreighterAdapter, ... } from "sorokit-core";
 */

import { useState, useEffect, useCallback } from "react";
import { createSorokitClient } from "../../../src/client/createSorokitClient";
import { FreighterAdapter } from "../../../src/wallet/adapters/freighter";
import {
  onTransactionLifecycle,
  emitLifecycleEvent,
  generateSubmissionId,
} from "../../../src/transaction/lifecycleCallbacks";
import type { SorokitClient } from "../../../src/client/createSorokitClient";
import type { WalletState, SWKInstance } from "../../../src/wallet/types";
import type { AssetBalance } from "../../../src/account/types";
import type { NetworkType } from "../../../src/network/config";
import type { TransactionLifecycleEvent } from "../../../src/transaction/lifecycleCallbacks";

export interface PaymentParams {
  destination: string;
  amount: string;
  /** Asset code — defaults to native XLM */
  assetCode?: string;
  assetIssuer?: string;
}

/**
 * Human-readable label for each lifecycle stage, suitable for a progress
 * indicator or status bar.
 */
export type TxLifecycleStatus =
  | "idle"
  | "building"
  | "signing"
  | "submitting"
  | "confirmed"
  | "failed"
  | "rejected"
  | "timeout";

export interface UseSorokitReturn {
  /** null until the client is ready */
  client: SorokitClient | null;
  walletState: WalletState | null;
  balances: AssetBalance[];
  /** True while any async op is in flight */
  loading: boolean;
  /** Last error message to show in the UI */
  error: string | null;
  /** Last success message */
  status: string | null;
  /**
   * Fine-grained transaction lifecycle status for rendering a step indicator.
   * Transitions: idle → building → signing → submitting → confirmed | failed | rejected | timeout
   */
  txLifecycle: TxLifecycleStatus;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  refreshBalances: () => Promise<void>;
  sendPayment: (params: PaymentParams) => Promise<void>;
}

export function useSorokit(
  swkInstance: SWKInstance,
  network: NetworkType = "testnet",
): UseSorokitReturn {
  const [client, setClient] = useState<SorokitClient | null>(null);
  const [adapter] = useState(() => new FreighterAdapter(swkInstance));
  const [walletState, setWalletState] = useState<WalletState | null>(null);
  const [balances, setBalances] = useState<AssetBalance[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [txLifecycle, setTxLifecycle] = useState<TxLifecycleStatus>("idle");

  // Build the client once on mount. createSorokitClient is synchronous and
  // cheap — it just validates config and resolves the network endpoints.
  useEffect(() => {
    const result = createSorokitClient({ network });
    if (result.status === "error") {
      setError(result.error.message);
      return;
    }
    setClient(result.data);
  }, [network]);

  const connect = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setError(null);

    const result = await client.wallet.connect(adapter);
    if (result.status === "error") {
      setError(result.error.message);
    } else {
      setWalletState(result.data);
      setStatus("Wallet connected");

      // Fetch balances right after connecting so the UI populates immediately.
      if (result.data.publicKey) {
        const balResult = await client.account.getBalances(result.data.publicKey);
        if (balResult.status === "ok") setBalances(balResult.data);
      }
    }
    setLoading(false);
  }, [client, adapter]);

  const disconnect = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    const result = await client.wallet.disconnect(adapter);
    if (result.status === "ok") {
      setWalletState(null);
      setBalances([]);
      setStatus("Wallet disconnected");
    } else {
      setError(result.error.message);
    }
    setLoading(false);
  }, [client, adapter]);

  const refreshBalances = useCallback(async () => {
    if (!client || !walletState?.publicKey) return;
    setLoading(true);
    setError(null);

    const result = await client.account.getBalances(walletState.publicKey);
    if (result.status === "ok") {
      setBalances(result.data);
    } else {
      setError(result.error.message);
    }
    setLoading(false);
  }, [client, walletState]);

  const sendPayment = useCallback(
    async (params: PaymentParams) => {
      if (!client || !walletState?.publicKey) {
        setError("Connect a wallet first");
        return;
      }
      setLoading(true);
      setError(null);
      setStatus(null);

      // Generate one submissionId that ties together all lifecycle events for
      // this payment: building, signing, submitting, and the final outcome.
      const submissionId = generateSubmissionId();

      // Subscribe to lifecycle events for this specific submission only.
      // The unsubscribe function is called in the cleanup at the end of the
      // callback so the listener is never left registered past this call.
      const unsub = onTransactionLifecycle((e: TransactionLifecycleEvent) => {
        if (e.submissionId !== submissionId) return;
        setTxLifecycle(e.event === "timeout" ? "timeout" : e.event);
      });

      try {
        // 1. Build the unsigned transaction XDR
        emitLifecycleEvent({ event: "building", submissionId, timestamp: new Date().toISOString() });
        const built = await client.transaction.buildPayment(walletState.publicKey, {
          destination: params.destination,
          amount: params.amount,
          ...(params.assetCode && params.assetCode !== "XLM"
            ? { assetCode: params.assetCode, assetIssuer: params.assetIssuer }
            : {}),
        });
        if (built.status === "error") {
          setError(built.error.message);
          emitLifecycleEvent({
            event: "failed",
            submissionId,
            error: built.error,
            timestamp: new Date().toISOString(),
          });
          return;
        }

        // 2. Prompt the wallet to sign
        emitLifecycleEvent({ event: "signing", submissionId, timestamp: new Date().toISOString() });
        const signed = await client.wallet.signTransaction(adapter, {
          transactionXdr: built.data,
          networkPassphrase: client.networkConfig.networkPassphrase,
        });
        if (signed.status === "error") {
          setError(signed.error.message);
          // Distinguish wallet rejection from other signing errors.
          const isRejection = signed.error.code === "WALLET_SIGN_REJECTED";
          if (isRejection) {
            emitLifecycleEvent({
              event: "rejected",
              submissionId,
              error: signed.error,
              timestamp: new Date().toISOString(),
            });
          } else {
            emitLifecycleEvent({
              event: "failed",
              submissionId,
              error: signed.error,
              timestamp: new Date().toISOString(),
            });
          }
          return;
        }

        // 3. Submit to Horizon — submitTransaction emits submitting + confirmed/failed/timeout
        const submitted = await client.transaction.submit(signed.data, { submissionId });
        if (submitted.status === "error") {
          setError(submitted.error.message);
        } else {
          setStatus(`Payment sent — tx ${submitted.data.hash}`);
          // Refresh so the balance reflects the outgoing amount.
          const balResult = await client.account.getBalances(walletState.publicKey);
          if (balResult.status === "ok") setBalances(balResult.data);
        }
      } finally {
        unsub();
        setLoading(false);
      }
    },
    [client, adapter, walletState],
  );

  return {
    client,
    walletState,
    balances,
    loading,
    error,
    status,
    txLifecycle,
    connect,
    disconnect,
    refreshBalances,
    sendPayment,
  };
}
