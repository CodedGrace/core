/**
 * Lobstr wallet adapter.
 *
 * Lobstr is a popular Stellar wallet available as a mobile app and
 * browser extension. Wraps the SWK instance — same pattern as FreighterAdapter.
 */

import { WalletType } from "../types";
import type {
  WalletAdapter,
  SignTransactionInput,
  SWKInstance,
} from "../types";
import { ok, err, SorokitErrorCode } from "../../shared/response";
import type { SorokitResult } from "../../shared/response";
import { isBrowser, isNetworkConnectivityError, isTimeoutError, toMessage } from "../../shared";
import { swkSignTransaction, describeSignFailure } from "./swkSign";
import { getSharedSigningPromptQueue } from "./signingPromptQueue";
import type { SigningPromptQueue, SigningPromptQueueConfig, SigningPromptQueueState } from "./signingPromptQueue";

function describeLobstrFailure(action: "connection" | "signing", cause: unknown): string {
  return describeSignFailure("Lobstr", action, cause);
}

export class LobstrAdapter implements WalletAdapter {
  readonly walletType = WalletType.LOBSTR;

  /**
   * Serializes concurrent signing prompts behind a single FIFO queue shared
   * with every LobstrAdapter instance (#279).
   */
  private readonly _signingQueue: SigningPromptQueue;

  constructor(
    private readonly kit: SWKInstance,
    signingQueueConfig?: SigningPromptQueueConfig,
  ) {
    this._signingQueue = getSharedSigningPromptQueue(WalletType.LOBSTR, signingQueueConfig);
  }


  isAvailable(): boolean {
    return isBrowser();
  }

  async connect(): Promise<SorokitResult<string>> {
    if (!this.isAvailable()) {
      return err(
        SorokitErrorCode.WALLET_BROWSER_ONLY,
        "Lobstr requires a browser environment.",
      );
    }
    try {
      const { address } = await this.kit.getAddress();
      return ok(address);
    } catch (cause) {
      return err(
        SorokitErrorCode.WALLET_CONNECT_FAILED,
        describeLobstrFailure("connection", cause),
        cause,
      );
    }
  }

  async disconnect(): Promise<SorokitResult<undefined>> {
    return ok(undefined);
  }

  async signTransaction(
    input: SignTransactionInput,
  ): Promise<SorokitResult<string>> {
    if (!this.isAvailable()) {
      return err(
        SorokitErrorCode.WALLET_BROWSER_ONLY,
        "Lobstr requires a browser environment.",
      );
    }
    return this._signingQueue.run(
      "Lobstr",
      () => swkSignTransaction(this.kit, "Lobstr", input),
      { signal: input.signal },
    );
  }

  /** Snapshot of the shared Lobstr signing prompt queue (#279). */
  getSigningQueueState(): SigningPromptQueueState {
    return this._signingQueue.getState();
  }
}
